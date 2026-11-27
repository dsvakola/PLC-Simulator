//! Rung text: one rung written as one line of mnemonics, for example
//! `XIC I:0/0 BST XIC O:0/0 NXB XIC B3:0/0 BND XIO I:0/1 OTE O:0/0`.
//! BST starts a branch, NXB starts its next path and BND ends it. Each
//! instruction is followed by its operands; a missing operand is written `?`.

use super::{instruction_set, Element};

fn write(elems: &[Element], out: &mut Vec<String>) {
    for e in elems {
        match e {
            Element::Ins { op, args } => {
                out.push(op.trim().to_ascii_uppercase());
                for a in args {
                    let a = a.trim();
                    out.push(if a.is_empty() || a.contains(char::is_whitespace) {
                        "?".to_string()
                    } else {
                        a.to_string()
                    });
                }
            }
            Element::Branch { paths } => {
                for (k, p) in paths.iter().enumerate() {
                    out.push(if k == 0 { "BST" } else { "NXB" }.to_string());
                    write(p, out);
                }
                out.push("BND".to_string());
            }
        }
    }
}

/// Writes a rung as one line of text.
pub fn rung_to_text(elems: &[Element]) -> String {
    let mut out = Vec::new();
    write(elems, &mut out);
    out.join(" ")
}

/// Reads one line of rung text. The operands are not checked here; that
/// happens when the program is loaded, with the same messages as always.
pub fn rung_from_text(text: &str) -> Result<Vec<Element>, String> {
    let set = instruction_set();
    let mut tokens = text.split_whitespace().peekable();
    // Stack of open branches: the paths so far and the current path.
    let mut stack: Vec<(Vec<Vec<Element>>, Vec<Element>)> = Vec::new();
    let mut current: Vec<Element> = Vec::new();
    while let Some(tok) = tokens.next() {
        let up = tok.to_ascii_uppercase();
        match up.as_str() {
            "BST" => {
                stack.push((Vec::new(), std::mem::take(&mut current)));
            }
            "NXB" => {
                let top = stack
                    .last_mut()
                    .ok_or("NXB (next branch) stands outside a branch: a BST is missing.")?;
                top.0.push(std::mem::take(&mut current));
            }
            "BND" => {
                let (mut paths, before) =
                    stack.pop().ok_or("BND (branch end) has no matching BST.")?;
                paths.push(std::mem::take(&mut current));
                current = before;
                current.push(Element::Branch { paths });
            }
            _ => {
                let d = set.iter().find(|d| d.op == up).ok_or_else(|| {
                    format!("\"{tok}\" is not an instruction this controller knows.")
                })?;
                let mut args = Vec::new();
                for (name, _) in &d.args {
                    let a = tokens
                        .next()
                        .ok_or_else(|| format!("{up} is missing its operand \"{name}\"."))?;
                    args.push(if a == "?" {
                        String::new()
                    } else {
                        a.to_string()
                    });
                }
                current.push(Element::Ins {
                    op: up.clone(),
                    args,
                });
            }
        }
    }
    if !stack.is_empty() {
        return Err("A branch is not closed: a BND is missing.".to_string());
    }
    Ok(current)
}
