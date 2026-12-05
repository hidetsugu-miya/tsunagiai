pub mod accounts;
pub mod api_error;
pub mod auth;
pub mod fs;
pub mod identity;
pub mod images;
pub mod keychain;
pub mod markdown_patch;
pub mod side_menu;

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};
#[cfg(test)]
use ts_rs::TS;

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");

/// What a message is turned into: the task's name, its description, when it is due (`YYYY-MM-DD` or `YYYY-MM-DD HH:MM` as the schema asks; the model may still break it),
/// and the ID of the project that fits it best. `summarize` keeps `project_id` only when it is one of the projects it was given.
/// `omitted` is how many messages of the thread the summary does not reflect (unread, left out, or in a chunk that failed), and `target_cut` is whether the linked message was cut because it is long;
/// and `target_text` is the linked message as one line of plain text, for the header of the draft page; only `summarize` sets them, never the model's answer.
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

/// A Slack thread shaped for Claude (`claude::Thread`).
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
