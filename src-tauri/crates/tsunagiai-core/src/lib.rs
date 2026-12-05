pub mod accounts;
pub mod api_error;
pub mod app_log;
pub mod auth;
pub mod fs;
pub mod identity;
pub mod images;
pub mod keychain;
pub mod markdown_patch;
pub mod push;
pub mod side_menu;

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};
#[cfg(test)]
use ts_rs::TS;

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");

/// `due` is asked of the model as `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, and the model may still break it.
/// `summarize` keeps `project_id` only when it is one of the projects it was given.
/// `omitted`, `target_cut` and `target_text` are set by `summarize` only, never by the model's answer.
#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub content: String,
    pub description: String,
    pub due: Option<String>,
    pub project_id: Option<String>,
    pub omitted: u32,
    pub target_cut: bool,
    pub target_text: String,
}

pub fn known_project(answer: Option<String>, projects: &[(String, String)]) -> Option<String> {
    answer
        .map(|a| a.trim().to_owned())
        .filter(|a| projects.iter().any(|(id, _)| id == a))
}

#[derive(Debug, PartialEq)]
pub struct SlackThread {
    pub lines: Vec<String>,
    pub target: usize,
    pub has_first: bool,
    pub unread: usize,
    pub target_text: String,
}

pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// Taken out before text is quoted or shown.
pub fn is_hidden_char(c: char) -> bool {
    (c < ' ' && c != '\n' && c != '\t')
        || c == '\u{7f}'
        || matches!(c, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}')
        || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        || matches!(c, '\u{e0000}'..='\u{e007f}')
}

pub fn without_hidden(text: &str) -> String {
    text.chars().filter(|c| !is_hidden_char(*c)).collect()
}
