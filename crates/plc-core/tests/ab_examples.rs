//! The Allen-Bradley-style examples do what their comments promise.

use std::path::Path;

use plc_core::fbd::Clock;
use plc_core::sim::Simulator;

fn open(name: &str) -> Simulator {
    open_in("ab", name)
}

fn open_in(dir: &str, name: &str) -> Simulator {
    let f =
        Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("../../examples/{dir}/{name}.vsaplc"));
    let p = plc_core::storage::open_project(&f).expect("example opens");
    assert_eq!(p.family, "ab");
    Simulator::new_ab(&p.ab, &p.panel, Clock::default()).expect("runs")
}

fn tap(s: &mut Simulator, sw: &str) {
    s.press(sw, true);
    s.advance(50.0);
    s.press(sw, false);
    s.advance(50.0);
}

#[test]
fn motor_seal_in() {
    let mut s = open("motor-seal-in");
    s.advance(50.0);
    assert!(!s.frame().outputs[0]);
    tap(&mut s, "swI1");
    let f = s.frame();
    assert!(
        f.outputs[0] && f.outputs[1],
        "the motor keeps running after Start is let go"
    );
    tap(&mut s, "swI2");
    assert!(!s.frame().outputs[0], "Stop stops it");
    assert!(!s.frame().tripped);
}

#[test]
fn traffic_light_cycles() {
    let mut s = open("traffic-light");
    s.press("swI1", true);
    s.press("swI1", false);
    s.advance(1000.0);
    let lamps = |s: &Simulator| {
        let o = s.frame().outputs;
        (o[0], o[1], o[3])
    };
    assert_eq!(lamps(&s), (true, false, false), "red");
    for _ in 0..5 {
        s.advance(1000.0);
    }
    assert_eq!(lamps(&s), (false, true, false), "green after 5 s");
    for _ in 0..4 {
        s.advance(1000.0);
    }
    assert_eq!(lamps(&s), (false, false, true), "amber after 4 s more");
    for _ in 0..2 {
        s.advance(1000.0);
    }
    s.advance(200.0);
    assert_eq!(lamps(&s), (true, false, false), "red again");
}

#[test]
fn bottle_counter() {
    let mut s = open("bottle-counter");
    for _ in 0..3 {
        tap(&mut s, "swI1");
    }
    let f = s.frame();
    assert!(f.outputs[2] && !f.outputs[1], "half full at 3");
    for _ in 0..3 {
        tap(&mut s, "swI1");
    }
    let f = s.frame();
    assert!(f.outputs[1] && !f.outputs[2], "full at 6");
    tap(&mut s, "swI2");
    let f = s.frame();
    let v = f.ab.expect("data");
    assert!(!f.outputs[1]);
    assert_eq!(v.counters[0].acc, 0);
    assert_eq!(v.integers[0], 1, "one full box counted, once");
}

#[test]
fn scada_motor_start_stop() {
    let mut s = open_in("ab-scada", "motor-start-stop");
    s.advance(50.0);
    assert!(!s.frame().outputs[0]);
    s.set_marker(1, true); // Start button on the screen
    s.advance(50.0);
    s.set_marker(1, false);
    s.advance(50.0);
    assert!(
        s.frame().outputs[0],
        "the motor keeps running after Start is released"
    );
    s.set_marker(2, true); // Stop
    s.advance(50.0);
    s.set_marker(2, false);
    s.advance(50.0);
    assert!(!s.frame().outputs[0], "Stop stops it");
    assert!(!s.frame().tripped);
}

#[test]
fn scada_tank_level() {
    let mut s = open_in("ab-scada", "tank-level");
    s.set_value("d1", 10.0);
    s.advance(50.0);
    assert!(s.frame().outputs[0], "an empty tank is filled");
    s.set_value("d1", 50.0);
    s.advance(50.0);
    let f = s.frame();
    assert!(f.outputs[0], "the pump keeps filling between 20 % and 80 %");
    assert!(!f.outputs[1]);
    s.set_value("d1", 85.0);
    s.advance(50.0);
    assert!(!s.frame().outputs[0], "above 80 % the pump stops");
    s.set_value("d1", 92.0);
    s.advance(50.0);
    assert!(s.frame().outputs[1], "the alarm lights at 90 % or more");
    s.set_value("d1", 87.0);
    s.advance(50.0);
    assert!(s.frame().outputs[1], "the alarm holds until 85 %");
    s.set_value("d1", 80.0);
    s.advance(50.0);
    assert!(!s.frame().outputs[1]);
}

#[test]
fn scada_temperature_control() {
    let mut s = open_in("ab-scada", "temperature-control");
    s.set_analog_marker(2, 600); // wanted 60.0 degrees
    s.set_value("d1", 20.0);
    s.advance(50.0);
    assert!(s.frame().outputs[0], "a cold oven is heated");
    s.set_value("d1", 60.0);
    s.advance(50.0);
    assert!(!s.frame().outputs[0], "the heater stops at the setting");
    s.set_value("d1", 59.8);
    s.advance(50.0);
    assert!(
        !s.frame().outputs[0],
        "less than 0.5 degrees below: still off"
    );
    s.set_value("d1", 59.0);
    s.advance(50.0);
    assert!(s.frame().outputs[0], "0.5 degrees or more below: on again");
}

#[test]
fn tags_motor_works_like_the_seal_in_example() {
    let mut s = open("tags-motor");
    s.advance(50.0);
    assert!(!s.frame().outputs[0]);
    tap(&mut s, "swI1");
    let f = s.frame();
    assert!(f.outputs[0] && f.outputs[1]);
    tap(&mut s, "swI2");
    assert!(!s.frame().outputs[0]);
}
