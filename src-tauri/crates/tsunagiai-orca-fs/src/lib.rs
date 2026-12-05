pub(crate) use tsunagiai_core::{accounts, auth, keychain};

pub mod fonts;
pub mod formation_assets;
pub mod formation_image;
pub mod mcp_skills;
pub mod orca_diff;
pub mod orca_e2ee;
pub mod orca_handoff;
pub mod orca_icon;
pub mod orca_language;
pub mod orca_link;
pub mod orca_pairing;
pub mod orca_panes;
pub mod orca_selection;
pub mod orca_theme;
pub mod project_labels;
pub mod ssh;

#[cfg(any(test, feature = "test-helpers"))]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");

/// The size of the pane in cells, for a terminal that fits it.
#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(any(test, feature = "test-helpers"), derive(ts_rs::TS))]
#[cfg_attr(any(test, feature = "test-helpers"), ts(export, export_to = crate::BINDINGS))]
pub struct OrcaViewport {
    pub cols: u16,
    pub rows: u16,
}

pub fn text_of<'a>(value: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    value[key].as_str().filter(|s| !s.trim().is_empty())
}

const PROMPT_LIMIT: usize = 20_000;

/// The first instruction as it is sent: 1 to 20,000 characters, not only blanks, and with no NUL (an argument cannot hold one). The characters that are hidden or act as controls in a terminal are taken out first, as A-9 does for a card (`orca_handoff::without_hidden`: C0 controls other than the line break and the tab, DEL, zero-width, bidi and tag characters) and the C1 controls (U+0080 to U+009F) too, so the text typed into a terminal holds no escape or hidden text.
pub fn check_prompt(prompt: &str) -> Result<String, String> {
    if prompt.contains('\0') {
        return Err("最初の指示に NUL は使えません".into());
    }
    let clean: String = crate::orca_handoff::without_hidden(prompt)
        .chars()
        .filter(|c| !('\u{80}'..='\u{9f}').contains(c))
        .collect();
    let count = clean.chars().count();
    if clean.trim().is_empty() {
        return Err("最初の指示を書いてください".into());
    }
    if count > PROMPT_LIMIT {
        return Err(format!(
            "最初の指示は {PROMPT_LIMIT} 文字までです（今は {count} 文字）"
        ));
    }
    Ok(clean)
}
