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

use tauri::{AppHandle, Manager};

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");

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
