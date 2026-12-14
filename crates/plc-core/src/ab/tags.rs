//! Tags: names the student can use in place of addresses.
//!
//! A tag is a name for a place in the data files. The program may use the
//! tag name wherever it could use the address: `Start` instead of `I:0/0`,
//! `Count.ACC` instead of `C5:0.ACC`. Tags are only a way of writing the
//! program; they are replaced by their addresses before the program is
//! checked, so the controller, the data monitor and the SCADA screen keep
//! working with plain addresses.
//!
//! Three kinds of tag exist:
//! * the built-in I/O tags `DI_00` to `DI_07` (I:0/0 to I:0/7), `DO_00` to
//!   `DO_03` (O:0/0 to O:0/3) and `AI_00`, `AI_01` (I:1.0, I:1.1), also
//!   written `_IO_EM_DI_00` and so on;
//! * tags the student gives an address: `Start` = `I:0/0`;
//! * tags the student gives only a type (`BOOL`, `INT`, `TIMER`, `COUNTER`):
//!   the controller picks the next free B3 bit, N7 word, T4 timer or C5
//!   counter, in the order of the tag names.

use std::collections::{BTreeMap, BTreeSet};

use super::address::{parse_bit, parse_word};
use super::{AbError, Program, B_WORDS, COUNTERS, N_WORDS, TIMERS};

/// Longest tag name.
pub const MAX_TAG_NAME: usize = 40;

/// The address of a built-in I/O tag, if `name` is one.
pub fn builtin(name: &str) -> Option<String> {
    let n = name.trim().to_ascii_uppercase();
    let n = n.strip_prefix("_IO_EM_").unwrap_or(&n);
    let (kind, num) = n.split_once('_')?;
    if num.len() != 2 || !num.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let k: usize = num.parse().ok()?;
    match kind {
        "DI" if k < 8 => Some(format!("I:0/{k}")),
        "DO" if k < 4 => Some(format!("O:0/{k}")),
        "AI" if k < 2 => Some(format!("I:1.{k}")),
        _ => None,
    }
}

/// Why `name` cannot be a tag name, in plain words.
pub fn name_problem(name: &str) -> Option<String> {
    let n = name.trim();
    if n.is_empty() {
        return Some("A tag needs a name.".into());
    }
    if n.len() > MAX_TAG_NAME {
        return Some(format!("Tag names have at most {MAX_TAG_NAME} characters."));
    }
    let mut chars = n.chars();
    let first = chars.next().unwrap_or(' ');
    if !(first.is_ascii_alphabetic() || first == '_')
        || !n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Some(format!(
            "\"{n}\" is not a good tag name. Use letters, digits and underscores, starting with a letter."
        ));
    }
    if builtin(n).is_some() {
        return Some(format!("\"{n}\" is a built-in input/output tag."));
    }
    if super::instruction_set()
        .iter()
        .any(|d| d.op.eq_ignore_ascii_case(n))
    {
        return Some(format!("\"{n}\" is the name of an instruction."));
    }
    None
}

enum Kind {
    Bool,
    Int,
    Timer,
    Counter,
}

fn kind_of(v: &str) -> Option<Kind> {
    match v.trim().to_ascii_uppercase().as_str() {
        "BOOL" => Some(Kind::Bool),
        "INT" => Some(Kind::Int),
        "TIMER" => Some(Kind::Timer),
        "COUNTER" => Some(Kind::Counter),
        _ => None,
    }
}

/// Replaces every tag in the program by its address. The mistakes found in
/// the tag table itself come back as errors; the program is still returned
/// so that it can be checked as far as possible.
pub fn resolve(p: &Program) -> (Program, Vec<AbError>) {
    let (map, problems) = build(p);
    let errors = problems
        .into_iter()
        .map(|(_, m)| AbError {
            rung: 0,
            element: None,
            message: format!("Tags: {m}"),
        })
        .collect();
    let mut out = p.clone();
    for r in &mut out.rungs {
        replace_all(&mut r.elements, &map);
    }
    (out, errors)
}

/// The tag table as the editor shows it: each tag the student defined, the
/// address it stands for, and what is wrong with it (if anything).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagRow {
    pub name: String,
    pub address: Option<String>,
    pub problem: Option<String>,
}

pub fn rows(p: &Program) -> Vec<TagRow> {
    let (map, problems) = build(p);
    p.tags
        .keys()
        .map(|name| TagRow {
            name: name.clone(),
            address: map.get(&name.trim().to_ascii_uppercase()).cloned(),
            problem: problems
                .iter()
                .find(|(n, _)| n == name)
                .map(|(_, m)| m.clone()),
        })
        .collect()
}

/// Tag name (upper case) -> address, and the problems found, each with the
/// tag it belongs to.
fn build(p: &Program) -> (BTreeMap<String, String>, Vec<(String, String)>) {
    let mut problems: Vec<(String, String)> = Vec::new();
    let mut err = |name: &str, m: String| problems.push((name.to_string(), m));
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    let mut used: BTreeSet<String> = BTreeSet::new();
    let mut auto: Vec<(String, Kind)> = Vec::new();
    for (name, value) in &p.tags {
        if let Some(m) = name_problem(name) {
            err(name, m);
            continue;
        }
        let key = name.trim().to_ascii_uppercase();
        if map.contains_key(&key) || auto.iter().any(|(k, _)| *k == key) {
            err(name, format!("\"{}\" is defined twice.", name.trim()));
            continue;
        }
        if let Some(k) = kind_of(value) {
            auto.push((key, k));
            continue;
        }
        let addr = value.trim().to_ascii_uppercase();
        if parse_bit(&addr).is_err() && parse_word(&addr).is_err() {
            err(name, format!(
                "\"{}\" points to \"{}\", which is not an address or a type (BOOL, INT, TIMER, COUNTER).",
                name.trim(),
                value.trim()
            ));
            continue;
        }
        used.insert(addr.clone());
        map.insert(key, addr);
    }
    // Next free place for each type, skipping the ones given explicitly.
    let mut bit = 0usize;
    let mut word = 0usize;
    let mut timer = 0usize;
    let mut counter = 0usize;
    let taken = |a: &str| used.contains(a);
    for (key, kind) in auto {
        let addr = match kind {
            Kind::Bool => loop {
                if bit >= B_WORDS * 16 {
                    break None;
                }
                let a = format!("B3:{}/{}", bit / 16, bit % 16);
                bit += 1;
                if !taken(&a) && !taken(&format!("B3/{}", bit - 1)) {
                    break Some(a);
                }
            },
            Kind::Int => loop {
                if word >= N_WORDS {
                    break None;
                }
                let a = format!("N7:{word}");
                word += 1;
                if !taken(&a) {
                    break Some(a);
                }
            },
            Kind::Timer => loop {
                if timer >= TIMERS {
                    break None;
                }
                let a = format!("T4:{timer}");
                timer += 1;
                if !taken(&a) {
                    break Some(a);
                }
            },
            Kind::Counter => loop {
                if counter >= COUNTERS {
                    break None;
                }
                let a = format!("C5:{counter}");
                counter += 1;
                if !taken(&a) {
                    break Some(a);
                }
            },
        };
        match addr {
            Some(a) => {
                map.insert(key, a);
            }
            None => err(
                &key,
                format!("There is no free place left for the tag \"{key}\"."),
            ),
        }
    }
    (map, problems)
}

fn replace_all(els: &mut [super::Element], map: &BTreeMap<String, String>) {
    for e in els {
        match e {
            super::Element::Ins { args, .. } => {
                for a in args {
                    if let Some(r) = replace(a, map) {
                        *a = r;
                    }
                }
            }
            super::Element::Branch { paths } => {
                for path in paths {
                    replace_all(path, map);
                }
            }
        }
    }
}

/// `Name`, `Name.DN`, `Name/3` -> the address with the same tail.
fn replace(arg: &str, map: &BTreeMap<String, String>) -> Option<String> {
    let t = arg.trim();
    let end = t.find(['.', '/']).unwrap_or(t.len());
    let (head, tail) = t.split_at(end);
    if head.is_empty() || head.contains(':') {
        return None;
    }
    let key = head.to_ascii_uppercase();
    let base = map.get(&key).cloned().or_else(|| builtin(head))?;
    Some(format!("{base}{tail}"))
}

/// The address a tag stands for, for showing in the editor.
pub fn address_of(p: &Program, name: &str) -> Option<String> {
    let (r, _) = resolve(&Program {
        rungs: vec![super::Rung {
            comment: String::new(),
            elements: vec![super::Element::Ins {
                op: "XIC".into(),
                args: vec![name.to_string()],
            }],
        }],
        symbols: BTreeMap::new(),
        tags: p.tags.clone(),
    });
    match r.rungs.first()?.elements.first()? {
        super::Element::Ins { args, .. } => {
            args.first().filter(|a| a.trim() != name.trim()).cloned()
        }
        _ => None,
    }
}
