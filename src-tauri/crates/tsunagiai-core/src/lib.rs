pub mod api_error;
pub mod fs;
pub mod identity;
pub mod keychain;

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

pub fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}
