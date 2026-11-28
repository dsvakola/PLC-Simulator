use super::*;

fn program(rungs: &[&str]) -> Program {
    Program {
        rungs: rungs
            .iter()
            .map(|t| Rung {
                comment: String::new(),
                elements: rung_from_text(t).expect("rung text"),
            })
            .collect(),
        symbols: BTreeMap::new(),
        tags: BTreeMap::new(),
    }
}

fn ctl(rungs: &[&str]) -> Controller {
    Controller::new(&program(rungs)).expect("program without mistakes")
}

fn errors(rungs: &[&str]) -> Vec<String> {
    check(&program(rungs))
        .into_iter()
        .map(|e| e.message)
        .collect()
}

// ----- Addresses -----

#[test]
fn reads_bit_addresses() {
    assert_eq!(parse_bit("I:0/3"), Ok(Bit::I(3)));
    assert_eq!(parse_bit(" o:0/1 "), Ok(Bit::O(1)));
    assert_eq!(parse_bit("B3:1/4"), Ok(Bit::B(1, 4)));
    assert_eq!(parse_bit("B3/20"), Ok(Bit::B(1, 4)));
    assert_eq!(parse_bit("N7:2/15"), Ok(Bit::N(2, 15)));
    assert_eq!(parse_bit("S:1/15"), Ok(Bit::S(1, 15)));
    assert_eq!(
        parse_bit("T4:0.DN"),
        Ok(Bit::Timer(0, Some(address::TimerBit::Dn)))
    );
    assert_eq!(
        parse_bit("T4:3/TT"),
        Ok(Bit::Timer(3, Some(address::TimerBit::Tt)))
    );
    assert_eq!(
        parse_bit("C5:1.OV"),
        Ok(Bit::Counter(1, Some(address::CounterBit::Ov)))
    );
    assert_eq!(parse_bit("T4:7"), Ok(Bit::Timer(7, None)));
}

#[test]
fn reads_word_addresses() {
    assert_eq!(parse_word("25"), Ok(Word::Const(25)));
    assert_eq!(parse_word("-32768"), Ok(Word::Const(-32768)));
    assert_eq!(parse_word("N7:99"), Ok(Word::N(99)));
    assert_eq!(parse_word("I:1.1"), Ok(Word::I(Some(1))));
    assert_eq!(parse_word("I:0"), Ok(Word::I(None)));
    assert_eq!(parse_word("O:0"), Ok(Word::O));
    assert_eq!(parse_word("T4:2.ACC"), Ok(Word::TimerAcc(2)));
    assert_eq!(parse_word("C5:0.PRE"), Ok(Word::CounterPre(0)));
    assert_eq!(parse_word("S:4"), Ok(Word::S(2)));
}

#[test]
fn explains_bad_addresses() {
    let e = parse_bit("O:0/5").unwrap_err();
    assert!(e.contains("O:0/0 to O:0/3"), "{e}");
    let e = parse_bit("I:0/9").unwrap_err();
    assert!(e.contains("I:0/0 to I:0/7"), "{e}");
    let e = parse_bit("T4:45.DN").unwrap_err();
    assert!(e.contains("T4:0 to T4:39"), "{e}");
    let e = parse_word("N10:0").unwrap_err();
    assert!(e.contains("N7"), "{e}");
    let e = parse_word("40000").unwrap_err();
    assert!(e.contains("-32768"), "{e}");
    let e = parse_word("I:0/1").unwrap_err();
    assert!(e.contains("bit, not a number"), "{e}");
    let e = parse_bit("N7:3").unwrap_err();
    assert!(e.contains("word, not a bit"), "{e}");
    let e = parse_bit("T4:0.XX").unwrap_err();
    assert!(e.contains(".DN"), "{e}");
    assert!(parse_bit("").is_err());
    assert!(parse_bit("hello").is_err());
}

// ----- Rung text -----

#[test]
fn rung_text_round_trip() {
    let t = "XIC I:0/0 BST XIC O:0/0 NXB XIC B3:0/0 BND XIO I:0/1 OTE O:0/0";
    let r = rung_from_text(t).unwrap();
    assert_eq!(r.len(), 4);
    assert_eq!(rung_to_text(&r), t);
    let t2 = "BST XIC I:0/0 NXB BST XIC I:0/1 NXB XIC I:0/2 BND BND TON T4:0 0.01 500 0";
    assert_eq!(rung_to_text(&rung_from_text(t2).unwrap()), t2);
}

#[test]
fn rung_text_errors() {
    assert!(rung_from_text("XIC").unwrap_err().contains("missing"));
    assert!(rung_from_text("BST XIC I:0/0").unwrap_err().contains("BND"));
    assert!(rung_from_text("BND").unwrap_err().contains("BST"));
    assert!(rung_from_text("NXB").unwrap_err().contains("BST"));
    assert!(rung_from_text("FOO I:0/0").unwrap_err().contains("FOO"));
    // Empty operands are kept as "?" and found when checking.
    let r = rung_from_text("XIC ? OTE O:0/0").unwrap();
    assert_eq!(rung_to_text(&r), "XIC ? OTE O:0/0");
}

// ----- Checking -----

#[test]
fn checks_rung_shape() {
    assert!(errors(&["XIC I:0/0"])[0].contains("no output"));
    assert!(errors(&["OTE O:0/0 XIC I:0/0"])[0].contains("right of an output"));
    assert!(errors(&["BST XIC I:0/0 NXB OTE O:0/1 BND OTE O:0/0"])
        .iter()
        .any(|m| m.contains("every path must end in an output")));
    assert!(errors(&["XIC I:0/0 OTE I:0/1"])[0].contains("input"));
    assert!(errors(&["XIC I:0/0 OTE T4:0.DN"])[0].contains("timer"));
    assert!(errors(&["XIC I:0/0 MOV 5 I:1.0"])[0].contains("cannot be written"));
    assert!(errors(&["XIC I:0/0 MOV 5 7"])[0].contains("is a number"));
    assert!(errors(&["XIC I:0/0 TON T4:0 0.5 100 0"])[0].contains("time base"));
    assert!(errors(&["XIC I:0/0 RES N7:0"])[0].contains("RES"));
    let e = errors(&[
        "XIC I:0/0 TON T4:0 0.01 100 0",
        "XIC I:0/1 TON T4:0 0.01 200 0",
    ]);
    assert!(e[0].contains("different"), "{e:?}");
    let p = Program {
        rungs: vec![Rung::default()],
        symbols: BTreeMap::new(),
        tags: BTreeMap::new(),
    };
    assert!(check(&p)[0].message.contains("empty"));
    // Parallel outputs are fine, and so is a branch ending in outputs.
    assert!(errors(&["XIC I:0/0 BST OTE O:0/0 NXB OTE O:0/1 BND"]).is_empty());
}

#[test]
fn error_points_to_the_element() {
    let e = check(&program(&[
        "XIC I:0/0 OTE O:0/0",
        "XIC I:0/0 BST XIC B3:0/0 NXB XIC N7:500/0 BND OTE O:0/1",
    ]));
    assert_eq!(e.len(), 1);
    assert_eq!(e[0].rung, 1);
    // XIC=0, BST=1, XIC B3=2, XIC N7=3.
    assert_eq!(e[0].element, Some(3));
}

// ----- Running -----

#[test]
fn start_stop_with_seal_in() {
    // Start I:0/0 (NO), stop I:0/1 (NC button, so the input is on while not pressed).
    let mut c = ctl(&["BST XIC I:0/0 NXB XIC O:0/0 BND XIC I:0/1 OTE O:0/0"]);
    c.set_input(1, true);
    c.scan(10.0);
    assert!(!c.output(0));
    c.set_input(0, true);
    c.scan(10.0);
    assert!(c.output(0));
    c.set_input(0, false);
    c.scan(10.0);
    assert!(c.output(0), "seal-in holds the motor");
    c.set_input(1, false);
    c.scan(10.0);
    assert!(!c.output(0), "stop drops it");
    c.set_input(1, true);
    c.scan(10.0);
    assert!(!c.output(0));
    // The power flow: rung 0, elements BST=0, XIC=1, XIC=2, XIC=3, OTE=4.
    let v = c.view();
    assert_eq!(v.flow[0], vec![false, false, false, false, false]);
}

#[test]
fn latch_unlatch_and_xio() {
    let mut c = ctl(&[
        "XIC I:0/0 OTL B3:0/0",
        "XIC I:0/1 OTU B3:0/0",
        "XIO B3:0/0 OTE O:0/1",
    ]);
    c.scan(10.0);
    assert!(c.output(1));
    c.set_input(0, true);
    c.scan(10.0);
    c.set_input(0, false);
    c.scan(10.0);
    assert!(!c.output(1));
    assert!(c.marker(1), "B3:0/0 is SCADA marker M1");
    c.set_input(1, true);
    c.scan(10.0);
    assert!(c.output(1));
}

#[test]
fn one_shot_fires_once() {
    let mut c = ctl(&["XIC I:0/0 ONS B3:0/0 ADD N7:0 1 N7:0"]);
    c.set_input(0, true);
    for _ in 0..5 {
        c.scan(10.0);
    }
    assert_eq!(c.analog_flag(1), 1);
    c.set_input(0, false);
    c.scan(10.0);
    c.set_input(0, true);
    c.scan(10.0);
    assert_eq!(c.analog_flag(1), 2);
}

#[test]
fn on_delay_timer() {
    // 0.01 s base, preset 50 = 0.5 s.
    let mut c = ctl(&[
        "XIC I:0/0 TON T4:0 0.01 50 0",
        "XIC T4:0.DN OTE O:0/0",
        "XIC T4:0.TT OTE O:0/1",
    ]);
    c.set_input(0, true);
    c.run(250.0);
    let t = c.view().timers[0];
    assert!(t.en && t.tt && !t.dn);
    assert_eq!(t.acc, 25);
    assert!(!c.output(0) && c.output(1));
    c.run(300.0);
    let t = c.view().timers[0];
    assert!(t.dn && !t.tt);
    assert_eq!(t.acc, 50, "ACC stops at PRE");
    assert!(c.output(0));
    c.set_input(0, false);
    c.scan(10.0);
    let t = c.view().timers[0];
    assert_eq!((t.en, t.tt, t.dn, t.acc), (false, false, false, 0));
}

#[test]
fn time_bases() {
    let mut c = ctl(&[
        "XIC I:0/0 TON T4:0 1.0 2 0",
        "XIC I:0/0 TON T4:1 0.001 1500 0",
    ]);
    c.set_input(0, true);
    c.run(1500.0);
    let v = c.view();
    assert_eq!(v.timers[0].acc, 1);
    assert_eq!(v.timers[1].acc, 1500);
    assert!(v.timers[1].dn && !v.timers[0].dn);
    c.run(500.0);
    assert!(c.view().timers[0].dn);
}

#[test]
fn off_delay_timer() {
    let mut c = ctl(&["XIC I:0/0 TOF T4:1 0.01 30 0", "XIC T4:1.DN OTE O:0/2"]);
    c.scan(10.0);
    assert!(!c.output(2), "a TOF starts with DN off");
    c.set_input(0, true);
    c.scan(10.0);
    assert!(c.output(2));
    c.set_input(0, false);
    c.run(200.0);
    assert!(c.output(2));
    assert!(c.view().timers[1].tt);
    c.run(110.0);
    assert!(!c.output(2));
    let t = c.view().timers[1];
    assert!(!t.tt && t.acc == 30);
}

#[test]
fn retentive_timer_keeps_time_until_reset() {
    let mut c = ctl(&["XIC I:0/0 RTO T4:2 0.01 100 0", "XIC I:0/1 RES T4:2"]);
    c.set_input(0, true);
    c.run(600.0);
    c.set_input(0, false);
    c.run(500.0);
    assert_eq!(c.view().timers[2].acc, 60);
    c.set_input(0, true);
    c.run(400.0);
    assert!(c.view().timers[2].dn);
    c.set_input(0, false);
    c.run(100.0);
    assert!(c.view().timers[2].dn, "RTO stays done");
    c.set_input(1, true);
    c.scan(10.0);
    let t = c.view().timers[2];
    assert_eq!((t.dn, t.acc), (false, 0));
}

#[test]
fn up_down_counter_and_reset() {
    let mut c = ctl(&[
        "XIC I:0/0 CTU C5:0 3 0",
        "XIC I:0/1 CTD C5:0 3 0",
        "XIC I:0/2 RES C5:0",
        "XIC C5:0.DN OTE O:0/0",
    ]);
    for _ in 0..3 {
        c.set_input(0, true);
        c.scan(10.0);
        c.set_input(0, false);
        c.scan(10.0);
    }
    assert_eq!(c.view().counters[0].acc, 3);
    assert!(c.output(0));
    c.set_input(1, true);
    c.scan(10.0);
    assert_eq!(c.view().counters[0].acc, 2);
    assert!(!c.output(0));
    c.set_input(1, false);
    c.set_input(2, true);
    c.scan(10.0);
    assert_eq!(c.view().counters[0].acc, 0);
}

#[test]
fn counter_overflow_and_underflow() {
    let mut c = ctl(&["XIC I:0/0 CTU C5:1 10 32767", "XIC I:0/1 CTD C5:2 0 -32768"]);
    c.set_input(0, true);
    c.set_input(1, true);
    c.scan(10.0);
    let v = c.view();
    assert!(v.counters[1].ov && v.counters[1].acc == -32768);
    assert!(v.counters[2].un && v.counters[2].acc == 32767);
}

#[test]
fn compares_and_limit() {
    let mut c = ctl(&[
        "MOV I:1.0 N7:1",
        "GEQ N7:1 500 OTE O:0/0",
        "LIM 200 N7:1 400 OTE O:0/1",
        "LIM 900 N7:1 100 OTE O:0/2",
        "BST EQU N7:1 0 NXB NEQ N7:1 0 BND OTE O:0/3",
    ]);
    c.set_analog_input(0, 300);
    c.scan(10.0);
    assert!(!c.output(0) && c.output(1) && !c.output(2) && c.output(3));
    c.set_analog_input(0, 950);
    c.scan(10.0);
    assert!(c.output(0) && !c.output(1) && c.output(2));
    c.set_analog_input(0, 50);
    c.scan(10.0);
    assert!(c.output(2), "a reversed LIM is true outside the band");
}

#[test]
fn math_and_flags() {
    let mut c = ctl(&[
        "XIC S:1/15 MOV 7 N7:0",
        "XIC S:1/15 MUL N7:0 3 N7:1",
        "XIC S:1/15 SUB 5 N7:1 N7:2",
        "XIC S:1/15 DIV 7 2 N7:3",
        "XIC S:1/15 DIV -7 2 N7:4",
        "XIC S:1/15 CLR N7:0",
    ]);
    c.scan(10.0);
    let v = c.view();
    assert_eq!(&v.integers[..5], &[0, 21, -16, 4, -4]);
    assert!(v.warning.is_none());
    // S:1/15 is on only in the first scan.
    c.scan(10.0);
    assert_eq!(c.view().integers[1], 21);
    assert!(c.view().status[1] & 0x8000 == 0);
}

#[test]
fn overflow_and_divide_by_zero_warn() {
    let mut c = ctl(&["MUL 300 300 N7:0", "XIC I:0/0 DIV 5 0 N7:1"]);
    c.scan(10.0);
    let v = c.view();
    assert_eq!(v.integers[0], 32767);
    assert!(v.status[0] & 2 != 0);
    assert!(v.warning.as_deref().unwrap().contains("MUL"));
    c.set_input(0, true);
    c.scan(10.0);
    let v = c.view();
    assert_eq!(v.integers[1], 32767);
    assert!(v.warning.as_deref().unwrap().contains("division by zero"));
}

#[test]
fn timer_preset_can_be_changed_by_the_program() {
    let mut c = ctl(&["MOV N7:5 T4:0.PRE", "XIC I:0/0 TON T4:0 0.01 1000 0"]);
    c.set_analog_flag(6, 10); // N7:5 from the SCADA screen.
    c.set_input(0, true);
    c.run(120.0);
    assert!(c.view().timers[0].dn);
}

#[test]
fn free_running_clock_and_word_bits() {
    let mut c = ctl(&["XIC S:4/3 OTE O:0/0", "MOV 5 N7:9", "XIC N7:9/2 OTE O:0/1"]);
    c.run(90.0);
    assert!(c.output(0), "S:4/3 is on after 8 ticks of 10 ms");
    assert!(c.output(1), "5 = 101 binary, bit 2 is on");
}

#[test]
fn whole_output_word() {
    let mut c = ctl(&["MOV 10 O:0"]);
    c.scan(10.0);
    assert!(!c.output(0) && c.output(1) && !c.output(2) && c.output(3));
}

#[test]
fn reset_reloads_presets() {
    let mut c = ctl(&["XIC I:0/0 CTU C5:0 5 2"]);
    assert_eq!(c.view().counters[0].acc, 2);
    c.set_input(0, true);
    c.scan(10.0);
    assert_eq!(c.view().counters[0].acc, 3);
    c.reset();
    let v = c.view();
    assert_eq!((v.counters[0].acc, v.counters[0].pre), (2, 5));
    assert!(v.status[1] & 0x8000 != 0);
}

#[test]
fn every_instruction_has_a_definition_used_by_the_checker() {
    let set = instruction_set();
    assert_eq!(set.len(), 25);
    for d in &set {
        // Every instruction is known to the rung text reader.
        let args: Vec<&str> = d.args.iter().map(|_| "?").collect();
        let t = format!("{} {}", d.op, args.join(" "));
        assert!(rung_from_text(&t).is_ok(), "{t}");
    }
}

#[test]
fn program_saves_and_loads_as_json() {
    let p = program(&["XIC I:0/0 BST XIC B3:0/1 NXB XIO N7:0/0 BND TON T4:0 0.01 100 0"]);
    let j = serde_json::to_string(&p).unwrap();
    let back: Program = serde_json::from_str(&j).unwrap();
    assert_eq!(p, back);
}

// ----- Tags -----

fn tagged(rungs: &[&str], tags: &[(&str, &str)]) -> Program {
    let mut p = program(rungs);
    for (n, v) in tags {
        p.tags.insert((*n).to_string(), (*v).to_string());
    }
    p
}

#[test]
fn built_in_io_tags_work_without_a_table() {
    let mut c = Controller::new(&program(&[
        "XIC DI_00 OTE DO_01",
        "XIC _IO_EM_DI_07 OTE _io_em_do_03",
    ]))
    .expect("tags resolve");
    c.set_input(0, true);
    c.set_input(7, true);
    c.run(30.0);
    assert!(c.output(1));
    assert!(c.output(3));
    assert!(!c.output(0));
}

#[test]
fn a_tag_stands_for_its_address() {
    let p = tagged(
        &["BST XIC Start NXB XIC Lamp NXB XIC Run BND XIO Stop OTE Lamp"],
        &[
            ("Start", "I:0/0"),
            ("Stop", "I:0/1"),
            ("Lamp", "O:0/0"),
            ("Run", "BOOL"),
        ],
    );
    let mut c = Controller::new(&p).expect("ok");
    c.set_input(1, false);
    c.run(30.0);
    assert!(!c.output(0));
    c.set_input(0, true);
    c.run(30.0);
    assert!(c.output(0));
}

#[test]
fn timer_and_counter_tags_keep_their_sub_elements() {
    let p = tagged(
        &["XIC DI_00 TON Delay 1.0 3 0", "XIC Delay.DN OTE DO_00"],
        &[("Delay", "TIMER")],
    );
    let mut c = Controller::new(&p).expect("ok");
    c.set_input(0, true);
    c.run(4500.0);
    assert!(c.output(0), "T4:0.DN should be set after 3 s");
    assert_eq!(tag_address(&p, "Delay.DN").as_deref(), Some("T4:0.DN"));
}

#[test]
fn types_take_the_next_free_place_and_skip_explicit_ones() {
    let p = tagged(
        &[],
        &[
            ("A_bit", "BOOL"),
            ("B_bit", "BOOL"),
            ("Fixed", "B3:0/0"),
            ("Num", "INT"),
        ],
    );
    assert_eq!(tag_address(&p, "A_bit").as_deref(), Some("B3:0/1"));
    assert_eq!(tag_address(&p, "B_bit").as_deref(), Some("B3:0/2"));
    assert_eq!(tag_address(&p, "Num").as_deref(), Some("N7:0"));
}

#[test]
fn bad_tag_tables_are_explained() {
    let msgs = |tags: &[(&str, &str)]| -> Vec<String> {
        check(&tagged(&[], tags))
            .into_iter()
            .map(|e| e.message)
            .collect()
    };
    assert!(msgs(&[("1x", "BOOL")])[0].contains("not a good tag name"));
    assert!(msgs(&[("DI_01", "BOOL")])[0].contains("built-in"));
    assert!(msgs(&[("XIC", "BOOL")])[0].contains("instruction"));
    assert!(msgs(&[("Pump", "Q:9")])[0].contains("not an address or a type"));
    assert!(msgs(&[("Pump", "I:0/0"), ("PUMP", "I:0/1")])[0].contains("twice"));
}

#[test]
fn an_unknown_name_is_still_reported_as_a_bad_address() {
    let e = errors(&["XIC Nothing OTE DO_00"]);
    assert_eq!(e.len(), 1);
}

#[test]
fn tag_rows_show_addresses_and_problems() {
    let p = tagged(
        &[],
        &[
            ("Count", "COUNTER"),
            ("Start", "I:0/0"),
            ("bad name", "BOOL"),
        ],
    );
    let rows = tag_rows(&p);
    assert_eq!(rows.len(), 3);
    let get = |n: &str| rows.iter().find(|r| r.name == n).expect("row");
    assert_eq!(get("Count").address.as_deref(), Some("C5:0"));
    assert_eq!(get("Start").address.as_deref(), Some("I:0/0"));
    assert!(get("bad name").address.is_none());
    assert!(get("bad name").problem.is_some());
}
