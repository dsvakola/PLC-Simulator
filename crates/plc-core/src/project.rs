//! The project file: which CPU the student picked and the program for it.

use serde::{Deserialize, Serialize};

use crate::ab;
use crate::fbd::{self, Diagram};
use crate::panel::{self, Panel};
use crate::plc::Ladder;
use crate::scada::{self, Scada};

/// Version of the project file format written by this program.
/// 1: version 0.0.1 (the first control panel, with supply strips).
/// 2: version 0.0.2 (the academy board, wired inside).
/// 3: version 0.2.0 (the PLC family, and the Allen-Bradley-style program).
pub const FORMAT: u32 = 3;

/// The PLC families: "logo" (LOGO-style, function blocks) and "ab"
/// (Allen-Bradley-style, ladder with file-based addresses).
pub const FAMILIES: [&str; 2] = ["logo", "ab"];

/// The student draws the program as a function block diagram or as a ladder.
pub const LANGUAGES: [&str; 2] = ["fbd", "lad"];

/// Most networks a program may have.
pub const MAX_NETWORKS: usize = 999;
/// Most rows (parallel branches) in one network.
pub const MAX_ROWS: usize = 32;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub format: u32,
    /// The PLC family, "logo" or "ab". Files from before 0.2.0 are "logo".
    #[serde(default = "default_family")]
    pub family: String,
    /// The CPU model, e.g. "c14" (compact CPU, 14 inputs and 10 outputs).
    #[serde(default = "default_cpu")]
    pub cpu: String,
    /// A note about the whole project.
    #[serde(default)]
    pub comment: String,
    /// Which language the program is written in: "fbd" or "lad".
    #[serde(default = "default_language")]
    pub language: String,
    /// The program as a ladder (used when the language is "lad").
    #[serde(default)]
    pub ladder: Ladder,
    /// The program as a function block diagram (used when the language is "fbd").
    #[serde(default)]
    pub fbd: Diagram,
    /// The program of the Allen-Bradley-style controller (family "ab").
    #[serde(default)]
    pub ab: ab::Program,
    /// The control panel: extra devices and the wires between terminals.
    #[serde(default)]
    pub panel: Panel,
    /// The SCADA screen: operator items linked to PLC points.
    #[serde(default)]
    pub scada: Scada,
}

fn default_cpu() -> String {
    "c14".to_string()
}

fn default_family() -> String {
    "logo".to_string()
}

fn default_language() -> String {
    "fbd".to_string()
}

impl Default for Project {
    fn default() -> Self {
        Project {
            format: FORMAT,
            family: default_family(),
            cpu: default_cpu(),
            comment: String::new(),
            language: default_language(),
            ladder: Ladder::default(),
            fbd: Diagram::default(),
            ab: ab::Program::default(),
            panel: Panel::default(),
            scada: Scada::default(),
        }
    }
}

/// Checks that an opened project makes sense before it is used.
pub fn validate(p: &Project) -> Result<(), String> {
    if p.format == 0 {
        return Err("This file is not a PLC & SCADA Simulator project, or it is damaged.".into());
    }
    if p.format > FORMAT {
        return Err(
            "This project was saved by a newer version of PLC & SCADA Simulator. Please update the program to open it."
                .into(),
        );
    }
    if p.ladder.networks.len() > MAX_NETWORKS {
        return Err(format!(
            "This project has more than {MAX_NETWORKS} networks, which is too many."
        ));
    }
    if p.ladder.networks.iter().any(|n| n.rows.len() > MAX_ROWS) {
        return Err(format!(
            "A network in this project has more than {MAX_ROWS} rows, which is too many."
        ));
    }
    if !FAMILIES.contains(&p.family.as_str()) {
        return Err(format!(
            "This project is for a PLC family (\"{}\") this version does not know. Please update the program to open it.",
            p.family
        ));
    }
    if p.ab.rungs.len() > ab::MAX_RUNGS {
        return Err(format!(
            "This project has more than {} rungs, which is too many.",
            ab::MAX_RUNGS
        ));
    }
    if p.fbd.blocks.len() > fbd::MAX_BLOCKS {
        return Err(format!(
            "This project has more than {} blocks, which is too many.",
            fbd::MAX_BLOCKS
        ));
    }
    if p.scada.items.len() > scada::MAX_ITEMS {
        return Err("The SCADA screen of this project has too many items.".into());
    }
    if p.panel.devices.len() > panel::MAX_DEVICES || p.panel.wires.len() > panel::MAX_WIRES {
        return Err("The control panel of this project has too many devices or wires.".into());
    }
    Ok(())
}

/// Brings a project from an older file format up to date.
pub fn upgrade(mut p: Project) -> Project {
    if p.format < 2 {
        panel::upgrade_from_v1(&mut p.panel);
    }
    p.format = FORMAT;
    if !LANGUAGES.contains(&p.language.as_str()) {
        p.language = default_language();
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_files_are_logo_style() {
        let p: Project =
            serde_json::from_str(r#"{"format":2,"cpu":"c14","language":"fbd"}"#).expect("old file");
        assert_eq!(p.family, "logo");
        assert!(p.ab.rungs.is_empty());
        assert!(validate(&p).is_ok());
        assert_eq!(upgrade(p).format, FORMAT);
    }

    #[test]
    fn allen_bradley_style_project_round_trip() {
        let mut p = Project {
            family: "ab".into(),
            ..Project::default()
        };
        p.ab.rungs.push(ab::Rung {
            comment: "Motor".into(),
            elements: ab::rung_from_text("XIC I:0/0 OTE O:0/0").expect("rung"),
        });
        p.ab.symbols.insert("I:0/0".into(), "Start".into());
        let j = serde_json::to_string(&p).expect("json");
        assert!(j.contains("\"family\":\"ab\""));
        let back: Project = serde_json::from_str(&j).expect("back");
        assert_eq!(back, p);
        assert!(validate(&back).is_ok());
    }

    #[test]
    fn unknown_family_is_refused() {
        let p = Project {
            family: "xyz".into(),
            ..Project::default()
        };
        assert!(validate(&p).unwrap_err().contains("update"));
    }
}
