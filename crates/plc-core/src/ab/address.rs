//! File-based addresses: O:0/0, I:0/3, I:1.0, S:1/15, B3:0/5, B3/21,
//! N7:4, N7:4/2, T4:0, T4:0.DN, T4:0/DN, T4:0.ACC, C5:1.PRE.

use super::{ANALOG_INPUTS, B_WORDS, COUNTERS, INPUTS, N_WORDS, OUTPUTS, TIMERS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum TimerBit {
    En,
    Tt,
    Dn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum CounterBit {
    Cu,
    Cd,
    Dn,
    Ov,
    Un,
}

/// A bit the program can read (and some of them write).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Bit {
    /// O:0/n.
    O(u8),
    /// I:0/n.
    I(u8),
    /// A bit of analog word I:1.w.
    Analog(u8, u8),
    /// S:w/n, word 0, 1 or 4 (stored as 0, 1, 2).
    S(u8, u8),
    /// B3:w/n.
    B(u8, u8),
    /// N7:w/n.
    N(u8, u8),
    /// A timer (no sub-element: the timer itself, as RES and TON take it).
    Timer(u8, Option<TimerBit>),
    /// A counter (no sub-element: the counter itself).
    Counter(u8, Option<CounterBit>),
}

/// A whole number the program can read (and some of them write).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Word {
    Const(i32),
    /// O:0.
    O,
    /// I:0 (None) or analog I:1.n.
    I(Option<u8>),
    /// S:0, S:1, S:4 (stored as 0, 1, 2).
    S(u8),
    B(u8),
    N(u8),
    TimerPre(u8),
    TimerAcc(u8),
    CounterPre(u8),
    CounterAcc(u8),
}

fn number(s: &str, max: usize, what: &str, full: &str) -> Result<u8, String> {
    let n: usize = s
        .parse()
        .map_err(|_| format!("\"{full}\" is not a valid address: \"{s}\" should be a number."))?;
    if n >= max {
        return Err(format!("{full} does not exist: {what}."));
    }
    Ok(n as u8)
}

fn bit_no(s: &str, full: &str) -> Result<u8, String> {
    number(s, 16, "bit numbers are 0 to 15", full)
}

/// What an address names, before it is decided to be a bit or a word.
enum Parsed {
    Bit(Bit),
    Word(Word),
    /// A timer or counter element by itself: T4:0, C5:2.
    Timer(u8),
    Counter(u8),
}

const HINT: &str = "Write it like I:0/0, O:0/1, B3:0/0, N7:0, T4:0.DN or C5:0.ACC.";

fn parse(text: &str) -> Result<Parsed, String> {
    let full = text.trim().to_ascii_uppercase();
    if full.is_empty() {
        return Err("An address is missing.".to_string());
    }
    let t = full.as_str();
    // B3/n: bit n of the whole bit file.
    if let Some(n) = t.strip_prefix("B3/") {
        let n: usize = n
            .parse()
            .map_err(|_| format!("\"{full}\" is not a valid address. {HINT}"))?;
        if n >= B_WORDS * 16 {
            return Err(format!(
                "{full} does not exist: bits are B3/0 to B3/{}.",
                B_WORDS * 16 - 1
            ));
        }
        return Ok(Parsed::Bit(Bit::B((n / 16) as u8, (n % 16) as u8)));
    }
    let (file, rest) = t
        .split_once(':')
        .ok_or_else(|| format!("\"{full}\" is not an address. {HINT}"))?;
    // Element, then an optional "/bit" or ".SUB" (or "/SUB" for T and C).
    let (elem, tail) = match rest.find(['/', '.']) {
        Some(k) => (&rest[..k], Some((&rest[k..k + 1], &rest[k + 1..]))),
        None => (rest, None),
    };
    match file {
        "O" | "O0" => {
            number(elem, 1, "the outputs are O:0/0 to O:0/3", &full)?;
            match tail {
                None => Ok(Parsed::Word(Word::O)),
                Some(("/", b)) => {
                    let b = bit_no(b, &full)?;
                    if b as usize >= OUTPUTS {
                        return Err(format!(
                            "{full} does not exist: the outputs are O:0/0 to O:0/{}.",
                            OUTPUTS - 1
                        ));
                    }
                    Ok(Parsed::Bit(Bit::O(b)))
                }
                _ => Err(format!("\"{full}\" is not a valid address. {HINT}")),
            }
        }
        "I" | "I1" => {
            let slot = number(
                elem,
                2,
                "the inputs are I:0/0 to I:0/7, I:1.0 and I:1.1",
                &full,
            )?;
            match (slot, tail) {
                (0, None) => Ok(Parsed::Word(Word::I(None))),
                (0, Some(("/", b))) => {
                    let b = bit_no(b, &full)?;
                    if b as usize >= INPUTS {
                        return Err(format!(
                            "{full} does not exist: the inputs are I:0/0 to I:0/{}.",
                            INPUTS - 1
                        ));
                    }
                    Ok(Parsed::Bit(Bit::I(b)))
                }
                (1, Some((".", w))) => {
                    // I:1.0 or I:1.0/3.
                    let (w, b) = match w.split_once('/') {
                        Some((w, b)) => (w, Some(b)),
                        None => (w, None),
                    };
                    let w = number(
                        w,
                        ANALOG_INPUTS,
                        "the analog inputs are I:1.0 and I:1.1",
                        &full,
                    )?;
                    match b {
                        None => Ok(Parsed::Word(Word::I(Some(w)))),
                        Some(b) => Ok(Parsed::Bit(Bit::Analog(w, bit_no(b, &full)?))),
                    }
                }
                (1, _) => Err(format!(
                    "{full}: the analog inputs are the words I:1.0 and I:1.1."
                )),
                _ => Err(format!("\"{full}\" is not a valid address. {HINT}")),
            }
        }
        "S" | "S2" => {
            let w = match elem {
                "0" => 0,
                "1" => 1,
                "4" => 2,
                _ => {
                    return Err(format!(
                        "{full}: this simulator has the status words S:0 (math flags), S:1 (S:1/15 first scan) and S:4 (free-running clock)."
                    ))
                }
            };
            match tail {
                None => Ok(Parsed::Word(Word::S(w))),
                Some(("/", b)) => Ok(Parsed::Bit(Bit::S(w, bit_no(b, &full)?))),
                _ => Err(format!("\"{full}\" is not a valid address. {HINT}")),
            }
        }
        "B3" | "N7" => {
            let is_b = file == "B3";
            let w = if is_b {
                number(elem, B_WORDS, "the bit words are B3:0 to B3:15", &full)?
            } else {
                number(elem, N_WORDS, "the integers are N7:0 to N7:99", &full)?
            };
            match tail {
                None => Ok(Parsed::Word(if is_b { Word::B(w) } else { Word::N(w) })),
                Some(("/", b)) => {
                    let b = bit_no(b, &full)?;
                    Ok(Parsed::Bit(if is_b { Bit::B(w, b) } else { Bit::N(w, b) }))
                }
                _ => Err(format!("\"{full}\" is not a valid address. {HINT}")),
            }
        }
        "T4" => {
            let k = number(elem, TIMERS, "the timers are T4:0 to T4:39", &full)?;
            match tail.map(|(_, s)| s) {
                None => Ok(Parsed::Timer(k)),
                Some("EN") => Ok(Parsed::Bit(Bit::Timer(k, Some(TimerBit::En)))),
                Some("TT") => Ok(Parsed::Bit(Bit::Timer(k, Some(TimerBit::Tt)))),
                Some("DN") => Ok(Parsed::Bit(Bit::Timer(k, Some(TimerBit::Dn)))),
                Some("PRE") => Ok(Parsed::Word(Word::TimerPre(k))),
                Some("ACC") => Ok(Parsed::Word(Word::TimerAcc(k))),
                Some(s) => Err(format!(
                    "{full}: a timer has .EN, .TT, .DN, .PRE and .ACC, not .{s}."
                )),
            }
        }
        "C5" => {
            let k = number(elem, COUNTERS, "the counters are C5:0 to C5:39", &full)?;
            match tail.map(|(_, s)| s) {
                None => Ok(Parsed::Counter(k)),
                Some("CU") => Ok(Parsed::Bit(Bit::Counter(k, Some(CounterBit::Cu)))),
                Some("CD") => Ok(Parsed::Bit(Bit::Counter(k, Some(CounterBit::Cd)))),
                Some("DN") => Ok(Parsed::Bit(Bit::Counter(k, Some(CounterBit::Dn)))),
                Some("OV") => Ok(Parsed::Bit(Bit::Counter(k, Some(CounterBit::Ov)))),
                Some("UN") => Ok(Parsed::Bit(Bit::Counter(k, Some(CounterBit::Un)))),
                Some("PRE") => Ok(Parsed::Word(Word::CounterPre(k))),
                Some("ACC") => Ok(Parsed::Word(Word::CounterAcc(k))),
                Some(s) => Err(format!(
                    "{full}: a counter has .CU, .CD, .DN, .OV, .UN, .PRE and .ACC, not .{s}."
                )),
            }
        }
        f if f.starts_with('B') => Err(format!(
            "Data file {f} does not exist here: bits are in file B3."
        )),
        f if f.starts_with('N') => Err(format!(
            "Data file {f} does not exist here: integers are in file N7."
        )),
        f if f.starts_with('T') => Err(format!(
            "Data file {f} does not exist here: timers are in file T4."
        )),
        f if f.starts_with('C') => Err(format!(
            "Data file {f} does not exist here: counters are in file C5."
        )),
        _ => Err(format!("\"{full}\" is not an address. {HINT}")),
    }
}

/// Reads a bit address. A timer or counter by itself (T4:0, C5:0) is
/// accepted too, for the instructions that take one.
pub fn parse_bit(text: &str) -> Result<Bit, String> {
    match parse(text)? {
        Parsed::Bit(b) => Ok(b),
        Parsed::Timer(k) => Ok(Bit::Timer(k, None)),
        Parsed::Counter(k) => Ok(Bit::Counter(k, None)),
        Parsed::Word(_) => Err(format!(
            "{} is a word, not a bit. Add the bit number, for example {}/0.",
            text.trim().to_ascii_uppercase(),
            text.trim().to_ascii_uppercase()
        )),
    }
}

/// Reads a number: a constant such as 25 or -3, or a word address.
pub fn parse_word(text: &str) -> Result<Word, String> {
    let t = text.trim();
    if let Ok(n) = t.parse::<i64>() {
        if !(-32768..=32767).contains(&n) {
            return Err(format!("{n} is outside -32768 to 32767."));
        }
        return Ok(Word::Const(n as i32));
    }
    match parse(t)? {
        Parsed::Word(w) => Ok(w),
        Parsed::Bit(_) => Err(format!(
            "{} is a bit, not a number. Use a word such as N7:0.",
            t.to_ascii_uppercase()
        )),
        Parsed::Timer(_) | Parsed::Counter(_) => Err(format!(
            "{0} is a whole timer or counter. Use {0}.ACC or {0}.PRE.",
            t.to_ascii_uppercase()
        )),
    }
}
