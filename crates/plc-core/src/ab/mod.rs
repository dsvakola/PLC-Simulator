//! The Allen-Bradley-style controller: a ladder program written with
//! file-based addresses (I:0/0, O:0/1, B3:0/0, N7:0, T4:0.DN, C5:0.ACC), as
//! taught in industrial training courses.
//!
//! A program is a list of rungs. A rung is a series of elements from the left
//! power rail to the right one; an element is an instruction or a branch, and
//! a branch holds parallel paths, each a series again. Input instructions
//! (XIC, XIO, ONS, compares) decide the rung condition; output instructions
//! (OTE, OTL, OTU, timers, counters, math) act on it.
//!
//! The controller works in scan cycles like a real one:
//! 1. copy the input terminals into the input file (I),
//! 2. solve the rungs from top to bottom, each from left to right,
//! 3. copy the output file (O) to the output relays,
//! 4. update the status file (first-scan bit, free-running clock).

mod address;
mod tags;
mod text;

#[cfg(test)]
mod tests;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub use address::{parse_bit, parse_word, Bit, Word};
pub use tags::{
    address_of as tag_address, builtin as builtin_tag, name_problem as tag_name_problem,
    rows as tag_rows, TagRow,
};
pub use text::{rung_from_text, rung_to_text};

/// Relay outputs O:0/0 to O:0/3.
pub const OUTPUTS: usize = 4;
/// Digital inputs I:0/0 to I:0/7.
pub const INPUTS: usize = 8;
/// Analog inputs I:1.0 and I:1.1 (0 to 1000 for 0 to 10 V).
pub const ANALOG_INPUTS: usize = 2;
/// Bit file B3: words B3:0 to B3:15 (256 bits).
pub const B_WORDS: usize = 16;
/// Timer file T4: T4:0 to T4:39.
pub const TIMERS: usize = 40;
/// Counter file C5: C5:0 to C5:39.
pub const COUNTERS: usize = 40;
/// Integer file N7: N7:0 to N7:99.
pub const N_WORDS: usize = 100;
/// Most rungs in a program.
pub const MAX_RUNGS: usize = 999;
/// Most instructions in one rung.
pub const MAX_RUNG_ELEMENTS: usize = 200;
/// Branches may be nested this deep.
pub const MAX_NESTING: usize = 4;
/// Length of one scan in milliseconds.
pub const SCAN_MS: f64 = 10.0;

/// The SCADA screen's markers M1 to M27 are B3:0/0 to B3:1/10 here.
pub const SCADA_MARKERS: usize = 27;
/// The SCADA screen's analog markers AM1 to AM16 are N7:0 to N7:15 here.
pub const SCADA_ANALOG: usize = 16;

// ---------- The program as saved ----------

/// One element of a rung, as saved in the project file. Operands are kept as
/// the student typed them and checked when the program is loaded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "k", rename_all = "camelCase")]
pub enum Element {
    /// An instruction, e.g. `XIC` with `["I:0/0"]`.
    Ins { op: String, args: Vec<String> },
    /// Parallel paths between the same two points.
    Branch { paths: Vec<Vec<Element>> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Rung {
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub elements: Vec<Element>,
}

/// The whole program, as saved in the project file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    #[serde(default)]
    pub rungs: Vec<Rung>,
    /// Names for addresses, e.g. "I:0/0" -> "Start button".
    #[serde(default)]
    pub symbols: BTreeMap<String, String>,
    /// Tags: a name and what it stands for, an address ("I:0/0") or a type
    /// ("BOOL", "INT", "TIMER", "COUNTER") the controller allocates for.
    #[serde(default)]
    pub tags: BTreeMap<String, String>,
}

// ---------- The instruction set ----------

/// What kind of operand an instruction field takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ArgKind {
    /// A bit the program reads.
    Bit,
    /// A bit the program writes.
    OutBit,
    /// A timer, e.g. T4:0.
    Timer,
    /// A counter, e.g. C5:0.
    Counter,
    /// A timer or a counter (RES).
    TimerOrCounter,
    /// 0.001, 0.01 or 1.0 seconds.
    TimeBase,
    /// A whole number typed in: preset or accumulated value.
    Constant,
    /// A number the program reads: a constant or a word address.
    Source,
    /// A word the program writes.
    Dest,
}

/// One instruction of the set, for the editor's toolbar and for checking.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstructionDef {
    pub op: &'static str,
    pub group: &'static str,
    pub name: &'static str,
    /// Output instructions stand at the right end of a rung or path.
    pub output: bool,
    pub args: Vec<(&'static str, ArgKind)>,
}

fn def(
    op: &'static str,
    group: &'static str,
    name: &'static str,
    output: bool,
    args: &[(&'static str, ArgKind)],
) -> InstructionDef {
    InstructionDef {
        op,
        group,
        name,
        output,
        args: args.to_vec(),
    }
}

/// Every instruction the Allen-Bradley-style controller knows.
pub fn instruction_set() -> Vec<InstructionDef> {
    use ArgKind::*;
    let cmp = [("Source A", Source), ("Source B", Source)];
    let math = [("Source A", Source), ("Source B", Source), ("Dest", Dest)];
    let timer = [
        ("Timer", Timer),
        ("Time base", TimeBase),
        ("Preset", Constant),
        ("Accum", Constant),
    ];
    let counter = [
        ("Counter", Counter),
        ("Preset", Constant),
        ("Accum", Constant),
    ];
    vec![
        def("XIC", "Bit", "Examine if closed", false, &[("Bit", Bit)]),
        def("XIO", "Bit", "Examine if open", false, &[("Bit", Bit)]),
        def("OTE", "Bit", "Output energize", true, &[("Bit", OutBit)]),
        def("OTL", "Bit", "Output latch", true, &[("Bit", OutBit)]),
        def("OTU", "Bit", "Output unlatch", true, &[("Bit", OutBit)]),
        def("ONS", "Bit", "One shot", false, &[("Storage bit", OutBit)]),
        def("TON", "Timer", "Timer on delay", true, &timer),
        def("TOF", "Timer", "Timer off delay", true, &timer),
        def("RTO", "Timer", "Retentive timer on", true, &timer),
        def("CTU", "Counter", "Count up", true, &counter),
        def("CTD", "Counter", "Count down", true, &counter),
        def(
            "RES",
            "Counter",
            "Reset",
            true,
            &[("Timer or counter", TimerOrCounter)],
        ),
        def("EQU", "Compare", "Equal", false, &cmp),
        def("NEQ", "Compare", "Not equal", false, &cmp),
        def("LES", "Compare", "Less than", false, &cmp),
        def("LEQ", "Compare", "Less than or equal", false, &cmp),
        def("GRT", "Compare", "Greater than", false, &cmp),
        def("GEQ", "Compare", "Greater than or equal", false, &cmp),
        def(
            "LIM",
            "Compare",
            "Limit test",
            false,
            &[
                ("Low limit", Source),
                ("Test", Source),
                ("High limit", Source),
            ],
        ),
        def("ADD", "Math", "Add", true, &math),
        def("SUB", "Math", "Subtract", true, &math),
        def("MUL", "Math", "Multiply", true, &math),
        def("DIV", "Math", "Divide", true, &math),
        def(
            "MOV",
            "Math",
            "Move",
            true,
            &[("Source", Source), ("Dest", Dest)],
        ),
        def("CLR", "Math", "Clear", true, &[("Dest", Dest)]),
    ]
}

// ---------- The checked program ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cmp {
    Equ,
    Neq,
    Les,
    Leq,
    Grt,
    Geq,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MathOp {
    Add,
    Sub,
    Mul,
    Div,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TimerKind {
    On,
    Off,
    Retentive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CounterKind {
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op {
    Xic(Bit),
    Xio(Bit),
    Ote(Bit),
    Otl(Bit),
    Otu(Bit),
    Ons(Bit),
    Timer(TimerKind, u8),
    Counter(CounterKind, u8),
    ResTimer(u8),
    ResCounter(u8),
    Cmp(Cmp, Word, Word),
    Lim(Word, Word, Word),
    Math(MathOp, Word, Word, Word),
    Mov(Word, Word),
    Clr(Word),
}

#[derive(Debug, Clone, PartialEq)]
enum Node {
    /// The instruction and its position in the rung (counted over every
    /// element, branches included, in reading order).
    Ins(Op, usize),
    Branch(Vec<Vec<Node>>, usize),
}

/// A mistake in the program: the rung and the element (counted in reading
/// order over the whole rung, branches included; None for the rung itself).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbError {
    pub rung: usize,
    pub element: Option<usize>,
    pub message: String,
}

/// Presets and starting values the instructions give their timers and counters.
#[derive(Debug, Default)]
struct Setup {
    timers: BTreeMap<u8, (i32, i32, i32)>,
    counters: BTreeMap<u8, (i32, i32)>,
}

fn parse_constant(text: &str, what: &str) -> Result<i32, String> {
    let t = text.trim();
    if t.is_empty() {
        return Err(format!("The {what} is missing."));
    }
    let n: i32 = t
        .parse()
        .map_err(|_| format!("The {what} \"{t}\" is not a whole number."))?;
    if !(-32768..=32767).contains(&n) {
        return Err(format!("The {what} {n} is outside -32768 to 32767."));
    }
    Ok(n)
}

/// Time base in milliseconds.
fn parse_time_base(text: &str) -> Result<i32, String> {
    match text.trim() {
        "0.001" | ".001" => Ok(1),
        "0.01" | ".01" => Ok(10),
        "1.0" | "1" => Ok(1000),
        t => Err(format!(
            "The time base \"{t}\" is not allowed. Use 0.001, 0.01 or 1.0 (seconds)."
        )),
    }
}

fn readable_bit(text: &str) -> Result<Bit, String> {
    parse_bit(text)
}

fn writable_bit(text: &str) -> Result<Bit, String> {
    let b = parse_bit(text)?;
    match b {
        Bit::I(..) | Bit::Analog(..) => Err(format!(
            "{} is an input. The program cannot write an input; use an output (O:0/0 to O:0/3) or a bit (B3).",
            text.trim().to_ascii_uppercase()
        )),
        Bit::S(..) => Err("Status bits (S) are set by the controller itself.".to_string()),
        Bit::Timer(..) | Bit::Counter(..) => Err(
            "Timer and counter status bits are set by the timer or counter itself.".to_string(),
        ),
        _ => Ok(b),
    }
}

fn source(text: &str) -> Result<Word, String> {
    parse_word(text)
}

fn dest(text: &str) -> Result<Word, String> {
    let w = parse_word(text)?;
    match w {
        Word::Const(_) => Err(format!(
            "\"{}\" is a number. The result must go into an address such as N7:0.",
            text.trim()
        )),
        Word::I(_) | Word::S(_) => Err(format!(
            "{} cannot be written by the program. Use an integer (N7) or a bit word (B3).",
            text.trim().to_ascii_uppercase()
        )),
        _ => Ok(w),
    }
}

fn compile_ins(op: &str, args: &[String], setup: &mut Setup) -> Result<Op, String> {
    let op = op.trim().to_ascii_uppercase();
    let set = instruction_set();
    let d = set
        .iter()
        .find(|d| d.op == op)
        .ok_or_else(|| format!("\"{op}\" is not an instruction this controller knows."))?;
    if args.len() != d.args.len() {
        return Err(format!(
            "{op} needs {} operand{}.",
            d.args.len(),
            if d.args.len() == 1 { "" } else { "s" }
        ));
    }
    let a = |i: usize| args[i].as_str();
    let timer = |t: &str| match parse_bit(t) {
        Ok(Bit::Timer(n, None)) => Ok(n),
        _ => Err(format!(
            "\"{}\" is not a timer. Timers are T4:0 to T4:{}.",
            t.trim(),
            TIMERS - 1
        )),
    };
    let counter = |t: &str| match parse_bit(t) {
        Ok(Bit::Counter(n, None)) => Ok(n),
        _ => Err(format!(
            "\"{}\" is not a counter. Counters are C5:0 to C5:{}.",
            t.trim(),
            COUNTERS - 1
        )),
    };
    Ok(match op.as_str() {
        "XIC" => Op::Xic(readable_bit(a(0))?),
        "XIO" => Op::Xio(readable_bit(a(0))?),
        "OTE" => Op::Ote(writable_bit(a(0))?),
        "OTL" => Op::Otl(writable_bit(a(0))?),
        "OTU" => Op::Otu(writable_bit(a(0))?),
        "ONS" => Op::Ons(writable_bit(a(0))?),
        "TON" | "TOF" | "RTO" => {
            let n = timer(a(0))?;
            let base = parse_time_base(a(1))?;
            let pre = parse_constant(a(2), "preset")?;
            let acc = parse_constant(a(3), "accumulated value")?;
            if pre < 0 {
                return Err("A timer preset cannot be below 0.".to_string());
            }
            if let Some(&(b, p, _)) = setup.timers.get(&n) {
                if b != base || p != pre {
                    return Err(format!(
                        "T4:{n} is used by another timer instruction with a different time base or preset."
                    ));
                }
            }
            setup.timers.insert(n, (base, pre, acc.max(0)));
            let kind = match op.as_str() {
                "TON" => TimerKind::On,
                "TOF" => TimerKind::Off,
                _ => TimerKind::Retentive,
            };
            Op::Timer(kind, n)
        }
        "CTU" | "CTD" => {
            let n = counter(a(0))?;
            let pre = parse_constant(a(1), "preset")?;
            let acc = parse_constant(a(2), "accumulated value")?;
            if let Some(&(p, _)) = setup.counters.get(&n) {
                if p != pre {
                    return Err(format!(
                        "C5:{n} is used by another counter instruction with a different preset."
                    ));
                }
            }
            setup.counters.insert(n, (pre, acc));
            Op::Counter(
                if op == "CTU" {
                    CounterKind::Up
                } else {
                    CounterKind::Down
                },
                n,
            )
        }
        "RES" => match parse_bit(a(0)) {
            Ok(Bit::Timer(n, None)) => Op::ResTimer(n),
            Ok(Bit::Counter(n, None)) => Op::ResCounter(n),
            _ => {
                return Err(format!(
                    "RES resets a timer or a counter, such as T4:0 or C5:0, not \"{}\".",
                    a(0).trim()
                ))
            }
        },
        "EQU" | "NEQ" | "LES" | "LEQ" | "GRT" | "GEQ" => {
            let c = match op.as_str() {
                "EQU" => Cmp::Equ,
                "NEQ" => Cmp::Neq,
                "LES" => Cmp::Les,
                "LEQ" => Cmp::Leq,
                "GRT" => Cmp::Grt,
                _ => Cmp::Geq,
            };
            Op::Cmp(c, source(a(0))?, source(a(1))?)
        }
        "LIM" => Op::Lim(source(a(0))?, source(a(1))?, source(a(2))?),
        "ADD" | "SUB" | "MUL" | "DIV" => {
            let m = match op.as_str() {
                "ADD" => MathOp::Add,
                "SUB" => MathOp::Sub,
                "MUL" => MathOp::Mul,
                _ => MathOp::Div,
            };
            Op::Math(m, source(a(0))?, source(a(1))?, dest(a(2))?)
        }
        "MOV" => Op::Mov(source(a(0))?, dest(a(1))?),
        "CLR" => Op::Clr(dest(a(0))?),
        _ => {
            return Err(format!(
                "\"{op}\" is not an instruction this controller knows."
            ))
        }
    })
}

fn is_output(op: &Op) -> bool {
    !matches!(
        op,
        Op::Xic(_) | Op::Xio(_) | Op::Ons(_) | Op::Cmp(..) | Op::Lim(..)
    )
}

struct Compiler<'a> {
    rung: usize,
    next: usize,
    errors: &'a mut Vec<AbError>,
    setup: &'a mut Setup,
}

impl Compiler<'_> {
    fn err(&mut self, element: Option<usize>, message: impl Into<String>) {
        self.errors.push(AbError {
            rung: self.rung,
            element,
            message: message.into(),
        });
    }

    /// Checks a series of elements. Returns the nodes and whether the series
    /// ends in an output (every path of an ending branch included).
    fn series(&mut self, elems: &[Element], depth: usize) -> (Vec<Node>, bool) {
        let mut nodes = Vec::new();
        let mut seen_output = false;
        let mut ends_in_output = false;
        for e in elems {
            let at = self.next;
            self.next += 1;
            match e {
                Element::Ins { op, args } => match compile_ins(op, args, self.setup) {
                    Ok(o) => {
                        let out = is_output(&o);
                        if !out && seen_output {
                            self.err(
                                Some(at),
                                "An input instruction cannot stand to the right of an output. Move it to the left of the outputs.",
                            );
                        }
                        seen_output |= out;
                        ends_in_output = out;
                        nodes.push(Node::Ins(o, at));
                    }
                    Err(m) => {
                        self.err(Some(at), m);
                        // Go on checking the shape as the instruction would be.
                        let op = op.trim().to_ascii_uppercase();
                        let set = instruction_set();
                        let out = !matches!(set.iter().find(|d| d.op == op), Some(d) if !d.output);
                        seen_output |= out;
                        ends_in_output = out;
                    }
                },
                Element::Branch { paths } => {
                    if depth >= MAX_NESTING {
                        self.err(
                            Some(at),
                            format!("Branches may be nested only {MAX_NESTING} deep."),
                        );
                    }
                    if paths.len() < 2 {
                        self.err(Some(at), "A branch needs at least two paths.");
                    }
                    let mut ps = Vec::new();
                    let mut all_out = true;
                    let mut any_out = false;
                    let mut empty = false;
                    for p in paths {
                        empty |= p.is_empty();
                        let (n, out) = self.series(p, depth + 1);
                        all_out &= out;
                        any_out |= out;
                        ps.push(n);
                    }
                    if empty {
                        self.err(
                            Some(at),
                            "A branch has an empty path. An empty path is a short circuit around the branch; delete it or put an instruction in it.",
                        );
                    }
                    if any_out && !all_out {
                        self.err(
                            Some(at),
                            "In a branch with outputs, every path must end in an output.",
                        );
                    }
                    if !any_out && seen_output {
                        self.err(
                            Some(at),
                            "A branch of input instructions cannot stand to the right of an output.",
                        );
                    }
                    seen_output |= any_out;
                    ends_in_output = any_out;
                    nodes.push(Node::Branch(ps, at));
                }
            }
        }
        (nodes, ends_in_output)
    }
}

fn count(elems: &[Element]) -> usize {
    elems
        .iter()
        .map(|e| match e {
            Element::Ins { .. } => 1,
            Element::Branch { paths } => 1 + paths.iter().map(|p| count(p)).sum::<usize>(),
        })
        .sum()
}

type Compiled = (Vec<(Vec<Node>, usize)>, Setup);

fn compile(program: &Program) -> Result<Compiled, Vec<AbError>> {
    let (resolved, tag_errors) = tags::resolve(program);
    let p = &resolved;
    let mut errors = tag_errors;
    let mut setup = Setup::default();
    let mut rungs = Vec::new();
    if p.rungs.len() > MAX_RUNGS {
        errors.push(AbError {
            rung: MAX_RUNGS,
            element: None,
            message: format!("A program may have at most {MAX_RUNGS} rungs."),
        });
        return Err(errors);
    }
    for (ri, r) in p.rungs.iter().enumerate() {
        let size = count(&r.elements);
        if size > MAX_RUNG_ELEMENTS {
            errors.push(AbError {
                rung: ri,
                element: None,
                message: format!(
                    "This rung has {size} elements; at most {MAX_RUNG_ELEMENTS} are allowed. Split it into two rungs."
                ),
            });
            continue;
        }
        let mut c = Compiler {
            rung: ri,
            next: 0,
            errors: &mut errors,
            setup: &mut setup,
        };
        let (nodes, out) = c.series(&r.elements, 0);
        if r.elements.is_empty() {
            c.err(
                None,
                "This rung is empty. Add instructions or delete the rung.",
            );
        } else if !out {
            c.err(
                None,
                "This rung has no output instruction at its right end, so it does nothing.",
            );
        }
        rungs.push((nodes, size));
    }
    if errors.is_empty() {
        Ok((rungs, setup))
    } else {
        Err(errors)
    }
}

/// Checks a program and returns every mistake found (empty when all is well).
pub fn check(p: &Program) -> Vec<AbError> {
    match compile(p) {
        Ok(_) => Vec::new(),
        Err(e) => e,
    }
}

// ---------- The data files ----------

/// Timer element: control bits, preset and accumulated value.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerData {
    pub en: bool,
    pub tt: bool,
    pub dn: bool,
    pub pre: i32,
    pub acc: i32,
    /// Time base in milliseconds.
    pub base: i32,
    #[serde(skip)]
    part_ms: i32,
}

/// Counter element: control bits, preset and accumulated value.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CounterData {
    pub cu: bool,
    pub cd: bool,
    pub dn: bool,
    pub ov: bool,
    pub un: bool,
    pub pre: i32,
    pub acc: i32,
}

/// Everything the window shows of the controller while it runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataView {
    /// O:0 (bits 0 to 3 drive the relays).
    pub output: u16,
    /// I:0.
    pub input: u16,
    /// I:1.0 and I:1.1.
    pub analog: [i32; ANALOG_INPUTS],
    /// S:0, S:1, S:4.
    pub status: [u16; 3],
    pub bits: Vec<u16>,
    pub integers: Vec<i16>,
    pub timers: Vec<TimerData>,
    pub counters: Vec<CounterData>,
    /// Power leaving each element of each rung in the last scan, in reading
    /// order (as counted for `AbError::element`).
    pub flow: Vec<Vec<bool>>,
    /// A plain-language note about the last math problem, if any.
    pub warning: Option<String>,
}

impl DataView {
    /// The same view with the free-running clock left out, to tell whether
    /// the picture on the screen changed.
    pub fn without_clock(&self) -> DataView {
        let mut v = self.clone();
        v.status[2] = 0;
        v
    }
}

/// The controller with its checked program and its data files.
pub struct Controller {
    rungs: Vec<(Vec<Node>, usize)>,
    setup: Setup,
    inputs: [bool; INPUTS],
    analog: [i32; ANALOG_INPUTS],
    o: u16,
    i: u16,
    /// S:0 arithmetic flags, S:1 (bit 15 first scan), S:4 free-running clock.
    s0: u16,
    s1: u16,
    s4: u16,
    b: [u16; B_WORDS],
    n: [i16; N_WORDS],
    t: [TimerData; TIMERS],
    c: [CounterData; COUNTERS],
    /// Elapsed time for the free-running clock, in ms.
    clock_ms: f64,
    pending_ms: f64,
    flow: Vec<Vec<bool>>,
    warning: Option<String>,
    pub scans: u64,
}

/// S:0 bits: carry, overflow, zero, sign.
const S_CARRY: u16 = 1;
const S_OVERFLOW: u16 = 2;
const S_ZERO: u16 = 4;
const S_SIGN: u16 = 8;
/// S:1/15: first scan.
const S_FIRST: u16 = 1 << 15;

fn set_bit(word: &mut u16, bit: u8, on: bool) {
    if on {
        *word |= 1 << bit;
    } else {
        *word &= !(1 << bit);
    }
}

impl Controller {
    /// Checks the program and makes the controller ready to run it.
    pub fn new(p: &Program) -> Result<Self, Vec<AbError>> {
        let (rungs, setup) = compile(p)?;
        let mut c = Controller {
            flow: rungs.iter().map(|(_, n)| vec![false; *n]).collect(),
            rungs,
            setup,
            inputs: [false; INPUTS],
            analog: [0; ANALOG_INPUTS],
            o: 0,
            i: 0,
            s0: 0,
            s1: 0,
            s4: 0,
            b: [0; B_WORDS],
            n: [0; N_WORDS],
            t: [TimerData::default(); TIMERS],
            c: [CounterData::default(); COUNTERS],
            clock_ms: 0.0,
            pending_ms: 0.0,
            warning: None,
            scans: 0,
        };
        c.reset();
        Ok(c)
    }

    /// Power-on state: data files cleared, presets loaded from the program.
    pub fn reset(&mut self) {
        self.o = 0;
        self.i = 0;
        self.s0 = 0;
        self.s1 = S_FIRST;
        self.s4 = 0;
        self.b = [0; B_WORDS];
        self.n = [0; N_WORDS];
        self.t = [TimerData::default(); TIMERS];
        self.c = [CounterData::default(); COUNTERS];
        for t in self.t.iter_mut() {
            t.base = 10;
        }
        for (&k, &(base, pre, acc)) in &self.setup.timers {
            let t = &mut self.t[k as usize];
            t.base = base;
            t.pre = pre;
            t.acc = acc.min(pre);
        }
        for (&k, &(pre, acc)) in &self.setup.counters {
            let c = &mut self.c[k as usize];
            c.pre = pre;
            c.acc = acc;
            c.dn = acc >= pre;
        }
        self.clock_ms = 0.0;
        self.pending_ms = 0.0;
        self.warning = None;
        self.scans = 0;
        self.flow.iter_mut().for_each(|f| f.fill(false));
    }

    // ----- The outside world -----

    /// Input terminal I:0/n (0 to 7), as the panel wiring decides.
    pub fn set_input(&mut self, n: usize, on: bool) {
        if let Some(x) = self.inputs.get_mut(n) {
            *x = on;
        }
    }

    /// Analog input I:1.n (0 to 1000 for 0 to 10 V; a PT100 in tenths of °C).
    pub fn set_analog_input(&mut self, n: usize, v: i32) {
        if let Some(x) = self.analog.get_mut(n) {
            *x = v.clamp(-32768, 32767);
        }
    }

    /// Relay output O:0/n (0 to 3).
    pub fn output(&self, n: usize) -> bool {
        n < OUTPUTS && self.o >> n & 1 != 0
    }

    /// SCADA marker Mn (1 to 27) is bit B3/(n - 1).
    pub fn marker(&self, n: usize) -> bool {
        (1..=SCADA_MARKERS).contains(&n) && self.b[(n - 1) / 16] >> ((n - 1) % 16) & 1 != 0
    }

    pub fn set_marker(&mut self, n: usize, on: bool) {
        if (1..=SCADA_MARKERS).contains(&n) {
            set_bit(&mut self.b[(n - 1) / 16], ((n - 1) % 16) as u8, on);
        }
    }

    /// SCADA analog marker AMn (1 to 16) is N7:(n - 1).
    pub fn analog_flag(&self, n: usize) -> i32 {
        if (1..=SCADA_ANALOG).contains(&n) {
            self.n[n - 1] as i32
        } else {
            0
        }
    }

    pub fn set_analog_flag(&mut self, n: usize, v: i32) {
        if (1..=SCADA_ANALOG).contains(&n) {
            self.n[n - 1] = v.clamp(-32768, 32767) as i16;
        }
    }

    pub fn scan_time(&self) -> f64 {
        SCAN_MS
    }

    /// The data files and the power flow, for the window.
    pub fn view(&self) -> DataView {
        DataView {
            output: self.o,
            input: self.i,
            analog: self.analog,
            status: [self.s0, self.s1, self.s4],
            bits: self.b.to_vec(),
            integers: self.n.to_vec(),
            timers: self.t.to_vec(),
            counters: self.c.to_vec(),
            flow: self.flow.clone(),
            warning: self.warning.clone(),
        }
    }

    // ----- Scan cycle -----

    /// Runs for `ms` milliseconds (whole scans).
    pub fn run(&mut self, ms: f64) {
        self.pending_ms += ms;
        while self.pending_ms >= SCAN_MS {
            self.pending_ms -= SCAN_MS;
            self.scan(SCAN_MS);
        }
    }

    /// One scan cycle of `dt` milliseconds.
    pub fn scan(&mut self, dt: f64) {
        let dt = dt.round() as i32;
        // 1. Input scan.
        self.i = 0;
        for (k, on) in self.inputs.iter().enumerate() {
            set_bit(&mut self.i, k as u8, *on);
        }
        // 2. Program scan.
        let rungs = std::mem::take(&mut self.rungs);
        let mut flow = std::mem::take(&mut self.flow);
        for (k, (nodes, _)) in rungs.iter().enumerate() {
            self.series(nodes, true, dt, &mut flow[k]);
        }
        self.rungs = rungs;
        self.flow = flow;
        // 3. Output scan happens through `output()`. 4. Housekeeping.
        self.s1 &= !S_FIRST;
        self.clock_ms += dt as f64;
        // S:4 counts up every 10 ms.
        while self.clock_ms >= 10.0 {
            self.clock_ms -= 10.0;
            self.s4 = self.s4.wrapping_add(1);
        }
        self.scans += 1;
    }

    fn series(&mut self, nodes: &[Node], mut p: bool, dt: i32, flow: &mut [bool]) -> bool {
        for node in nodes {
            p = match node {
                Node::Ins(op, at) => {
                    let out = self.exec(*op, p, dt);
                    flow[*at] = out;
                    out
                }
                Node::Branch(paths, at) => {
                    let mut any = false;
                    for path in paths {
                        any |= self.series(path, p, dt, flow);
                    }
                    flow[*at] = any;
                    any
                }
            };
        }
        p
    }

    fn get_bit(&self, b: Bit) -> bool {
        match b {
            Bit::O(x) => self.o >> x & 1 != 0,
            Bit::I(x) => self.i >> x & 1 != 0,
            Bit::Analog(w, x) => self.analog[w as usize] >> x & 1 != 0,
            Bit::S(w, x) => self.status_word(w) >> x & 1 != 0,
            Bit::B(w, x) => self.b[w as usize] >> x & 1 != 0,
            Bit::N(w, x) => (self.n[w as usize] as u16) >> x & 1 != 0,
            Bit::Timer(k, sub) => {
                let t = &self.t[k as usize];
                match sub {
                    Some(address::TimerBit::En) => t.en,
                    Some(address::TimerBit::Tt) => t.tt,
                    Some(address::TimerBit::Dn) | None => t.dn,
                }
            }
            Bit::Counter(k, sub) => {
                let c = &self.c[k as usize];
                match sub {
                    Some(address::CounterBit::Cu) => c.cu,
                    Some(address::CounterBit::Cd) => c.cd,
                    Some(address::CounterBit::Ov) => c.ov,
                    Some(address::CounterBit::Un) => c.un,
                    Some(address::CounterBit::Dn) | None => c.dn,
                }
            }
        }
    }

    fn status_word(&self, w: u8) -> u16 {
        match w {
            0 => self.s0,
            1 => self.s1,
            _ => self.s4,
        }
    }

    fn put_bit(&mut self, b: Bit, on: bool) {
        match b {
            Bit::O(x) => set_bit(&mut self.o, x, on),
            Bit::B(w, x) => set_bit(&mut self.b[w as usize], x, on),
            Bit::N(w, x) => {
                let mut v = self.n[w as usize] as u16;
                set_bit(&mut v, x, on);
                self.n[w as usize] = v as i16;
            }
            // Checked when the program was loaded: nothing else is written.
            _ => {}
        }
    }

    fn get_word(&self, w: Word) -> i32 {
        match w {
            Word::Const(v) => v,
            Word::O => self.o as i16 as i32,
            Word::I(None) => self.i as i16 as i32,
            Word::I(Some(k)) => self.analog[k as usize],
            Word::S(k) => self.status_word(k) as i16 as i32,
            Word::B(k) => self.b[k as usize] as i16 as i32,
            Word::N(k) => self.n[k as usize] as i32,
            Word::TimerPre(k) => self.t[k as usize].pre,
            Word::TimerAcc(k) => self.t[k as usize].acc,
            Word::CounterPre(k) => self.c[k as usize].pre,
            Word::CounterAcc(k) => self.c[k as usize].acc,
        }
    }

    fn put_word(&mut self, w: Word, v: i32) {
        let v16 = v.clamp(-32768, 32767);
        match w {
            Word::O => self.o = v16 as i16 as u16,
            Word::B(k) => self.b[k as usize] = v16 as i16 as u16,
            Word::N(k) => self.n[k as usize] = v16 as i16,
            Word::TimerPre(k) => self.t[k as usize].pre = v16.max(0),
            Word::TimerAcc(k) => self.t[k as usize].acc = v16.max(0),
            Word::CounterPre(k) => self.c[k as usize].pre = v16,
            Word::CounterAcc(k) => self.c[k as usize].acc = v16,
            _ => {}
        }
    }

    /// Sets the arithmetic flags in S:0 for a result, and stores it clipped
    /// to 16 bits. Returns the value stored.
    fn math_result(&mut self, dest: Word, v: i64, what: &str) {
        let overflow = !(-32768..=32767).contains(&v);
        let stored = v.clamp(-32768, 32767) as i32;
        self.s0 &= !(S_CARRY | S_OVERFLOW | S_ZERO | S_SIGN);
        if overflow {
            self.s0 |= S_OVERFLOW;
            self.warning = Some(format!(
                "{what}: the result {v} does not fit in 16 bits (-32768 to 32767); {stored} was stored and the overflow bit S:0/1 is on."
            ));
        }
        if stored == 0 {
            self.s0 |= S_ZERO;
        }
        if stored < 0 {
            self.s0 |= S_SIGN;
        }
        self.put_word(dest, stored);
    }

    /// Runs one instruction with rung condition `p`; returns the rung
    /// condition after it.
    fn exec(&mut self, op: Op, p: bool, dt: i32) -> bool {
        match op {
            Op::Xic(b) => p && self.get_bit(b),
            Op::Xio(b) => p && !self.get_bit(b),
            Op::Ote(b) => {
                self.put_bit(b, p);
                p
            }
            Op::Otl(b) => {
                if p {
                    self.put_bit(b, true);
                }
                p
            }
            Op::Otu(b) => {
                if p {
                    self.put_bit(b, false);
                }
                p
            }
            Op::Ons(b) => {
                let stored = self.get_bit(b);
                self.put_bit(b, p);
                p && !stored
            }
            Op::Timer(kind, k) => {
                let t = &mut self.t[k as usize];
                t.en = p;
                let base = t.base.max(1);
                let tick = |t: &mut TimerData| {
                    t.part_ms += dt;
                    while t.part_ms >= base {
                        t.part_ms -= base;
                        if t.acc < t.pre {
                            t.acc += 1;
                        }
                    }
                };
                match kind {
                    TimerKind::On | TimerKind::Retentive => {
                        if p {
                            if t.acc < t.pre {
                                tick(t);
                            }
                            t.dn = t.acc >= t.pre;
                            t.tt = !t.dn;
                        } else {
                            t.tt = false;
                            t.part_ms = 0;
                            if kind == TimerKind::On {
                                t.acc = 0;
                                t.dn = false;
                            }
                        }
                    }
                    TimerKind::Off => {
                        if p {
                            t.dn = true;
                            t.tt = false;
                            t.acc = 0;
                            t.part_ms = 0;
                        } else if t.dn {
                            tick(t);
                            if t.acc >= t.pre {
                                t.dn = false;
                                t.tt = false;
                            } else {
                                t.tt = true;
                            }
                        }
                    }
                }
                p
            }
            Op::Counter(kind, k) => {
                let c = &mut self.c[k as usize];
                match kind {
                    CounterKind::Up => {
                        if p && !c.cu {
                            if c.acc == 32767 {
                                c.acc = -32768;
                                c.ov = true;
                            } else {
                                c.acc += 1;
                            }
                        }
                        c.cu = p;
                    }
                    CounterKind::Down => {
                        if p && !c.cd {
                            if c.acc == -32768 {
                                c.acc = 32767;
                                c.un = true;
                            } else {
                                c.acc -= 1;
                            }
                        }
                        c.cd = p;
                    }
                }
                c.dn = c.acc >= c.pre;
                p
            }
            Op::ResTimer(k) => {
                if p {
                    let t = &mut self.t[k as usize];
                    t.acc = 0;
                    t.part_ms = 0;
                    t.en = false;
                    t.tt = false;
                    t.dn = false;
                }
                p
            }
            Op::ResCounter(k) => {
                if p {
                    let c = &mut self.c[k as usize];
                    c.acc = 0;
                    c.cu = false;
                    c.cd = false;
                    c.ov = false;
                    c.un = false;
                    c.dn = c.acc >= c.pre;
                }
                p
            }
            Op::Cmp(cmp, a, b) => {
                let (a, b) = (self.get_word(a), self.get_word(b));
                p && match cmp {
                    Cmp::Equ => a == b,
                    Cmp::Neq => a != b,
                    Cmp::Les => a < b,
                    Cmp::Leq => a <= b,
                    Cmp::Grt => a > b,
                    Cmp::Geq => a >= b,
                }
            }
            Op::Lim(lo, test, hi) => {
                let (lo, test, hi) = (self.get_word(lo), self.get_word(test), self.get_word(hi));
                p && if lo <= hi {
                    lo <= test && test <= hi
                } else {
                    test >= lo || test <= hi
                }
            }
            Op::Math(m, a, b, d) => {
                if p {
                    let (x, y) = (self.get_word(a) as i64, self.get_word(b) as i64);
                    match m {
                        MathOp::Add => self.math_result(d, x + y, "ADD"),
                        MathOp::Sub => self.math_result(d, x - y, "SUB"),
                        MathOp::Mul => self.math_result(d, x * y, "MUL"),
                        MathOp::Div => {
                            if y == 0 {
                                self.s0 |= S_OVERFLOW;
                                self.warning = Some(
                                    "DIV: division by zero. 32767 was stored and the overflow bit S:0/1 is on."
                                        .to_string(),
                                );
                                self.put_word(d, 32767);
                            } else {
                                // Rounded to the nearest whole number, halves away from zero.
                                let q = (2 * x + y.signum() * x.signum() * y.abs()) / (2 * y);
                                let q = if x == 0 { 0 } else { q };
                                self.math_result(d, q, "DIV");
                            }
                        }
                    }
                }
                p
            }
            Op::Mov(s, d) => {
                if p {
                    let v = self.get_word(s);
                    self.put_word(d, v);
                }
                p
            }
            Op::Clr(d) => {
                if p {
                    self.put_word(d, 0);
                }
                p
            }
        }
    }
}
