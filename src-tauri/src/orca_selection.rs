//! The last selected project on the Orca development screen (A-8, #1786).
//!
//! Kept in `orca-selection.json` in the app config directory via `write_atomic`, so restarting the app restores the last chosen project when it still exists.
//! A file that is missing, cannot be read, or does not hold a valid selection gives `None`, and the next save replaces it. A file that an older version wrote for a running plugin (`"kind": "plugin"`, A-51, retired) is not a valid selection: it gives `None` too.

use std::{
    path::Path,
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(test)]
use ts_rs::TS;

use crate::{accounts::write_atomic, auth::config_dir};

const FILE: &str = "orca-selection.json";
/// Characters of an environment name or a project key.
const NAME_LIMIT: usize = 256;

/// What was last selected on the development screen (A-8): a project (with its place: `None` for this machine, `Some(name)` for a saved environment).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrcaSelection {
    Project {
        environment: Option<String>,
        project_key: String,
    },
}

fn check_name(what: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty()
        || value.chars().count() > NAME_LIMIT
        || value.chars().any(char::is_control)
    {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

fn check_selection(selection: &OrcaSelection) -> Result<(), String> {
    let OrcaSelection::Project {
        environment,
        project_key,
    } = selection;
    if let Some(env) = environment {
        check_name("接続先", env)?;
    }
    check_name("プロジェクト", project_key)
}

fn parse(text: &str) -> Option<OrcaSelection> {
    let selection = serde_json::from_str::<OrcaSelection>(text).ok()?;
    check_selection(&selection).ok()?;
    Some(selection)
}

fn load(dir: &Path) -> Option<OrcaSelection> {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|text| parse(&text))
}

static WRITING: Mutex<()> = Mutex::new(());

fn set(dir: &Path, selection: Option<OrcaSelection>) -> Result<(), String> {
    if let Some(ref sel) = selection {
        check_selection(sel)?;
    }
    let _one_at_a_time = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    match selection {
        Some(sel) => {
            let text = serde_json::to_string_pretty(&sel).map_err(|e| e.to_string())?;
            write_atomic(dir, FILE, &text)?;
        }
        None => match std::fs::remove_file(dir.join(FILE)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{FILE} を消せません: {e}")),
        },
    }
    Ok(())
}

/// The last selected project on the Orca development screen (A-8, #1786).
#[tauri::command]
pub async fn orca_selection_get(app: AppHandle) -> Result<Option<OrcaSelection>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || load(&dir))
        .await
        .map_err(|e| e.to_string())
}

/// Saves the last selected project on the Orca development screen, or clears it when `selection` is `None` (A-8, #1786).
#[tauri::command]
pub async fn orca_selection_set(
    app: AppHandle,
    selection: Option<OrcaSelection>,
) -> Result<(), String> {
    if let Some(ref sel) = selection {
        check_selection(sel)?;
    }
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || set(&dir, selection))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-selection-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saves_and_loads_project_selections() {
        let dir = temp_dir("save-load");
        assert_eq!(load(&dir), None);

        let local = OrcaSelection::Project {
            environment: None,
            project_key: "proj_alpha".to_owned(),
        };
        set(&dir, Some(local.clone())).unwrap();
        assert_eq!(load(&dir), Some(local));
        assert!(!dir.join("orca-selection.json.tmp").exists());

        let remote = OrcaSelection::Project {
            environment: Some("dev".to_owned()),
            project_key: "proj_beta".to_owned(),
        };
        set(&dir, Some(remote.clone())).unwrap();
        assert_eq!(load(&dir), Some(remote));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn setting_none_clears_the_saved_selection() {
        let dir = temp_dir("clear");
        // Clearing when no file exists is a no-op.
        set(&dir, None).unwrap();
        assert_eq!(load(&dir), None);

        let saved = OrcaSelection::Project {
            environment: None,
            project_key: "alpha".to_owned(),
        };
        set(&dir, Some(saved)).unwrap();
        assert!(dir.join(FILE).exists());

        set(&dir, None).unwrap();
        assert!(!dir.join(FILE).exists());
        assert_eq!(load(&dir), None);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn broken_or_invalid_json_returns_none_and_next_set_replaces_it() {
        let dir = temp_dir("broken");
        for bad in [
            "",
            "{",
            "[]",
            r#"{"kind": "unknown"}"#,
            r#"{"kind": "project", "environment": null, "projectKey": ""}"#,
            r#"{"kind": "plugin", "folder": "../evil"}"#,
            r#"{"kind": "plugin", "folder": "my-plugin"}"#,
        ] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(load(&dir), None, "expected None for {bad}");
        }

        let valid = OrcaSelection::Project {
            environment: None,
            project_key: "proj_ok".to_owned(),
        };
        set(&dir, Some(valid.clone())).unwrap();
        assert_eq!(load(&dir), Some(valid));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn invalid_inputs_are_refused_without_changing_saved_file() {
        let dir = temp_dir("invalid");
        let saved = OrcaSelection::Project {
            environment: None,
            project_key: "proj_keep".to_owned(),
        };
        set(&dir, Some(saved.clone())).unwrap();

        let bad_cases = [
            OrcaSelection::Project {
                environment: None,
                project_key: "".to_owned(),
            },
            OrcaSelection::Project {
                environment: None,
                project_key: "   ".to_owned(),
            },
            OrcaSelection::Project {
                environment: None,
                project_key: "a\nb".to_owned(),
            },
            OrcaSelection::Project {
                environment: None,
                project_key: "a".repeat(NAME_LIMIT + 1),
            },
            OrcaSelection::Project {
                environment: Some("".to_owned()),
                project_key: "proj_ok".to_owned(),
            },
            OrcaSelection::Project {
                environment: Some("env\t1".to_owned()),
                project_key: "proj_ok".to_owned(),
            },
        ];
        for bad in bad_cases {
            assert!(
                set(&dir, Some(bad.clone())).is_err(),
                "expected err for {bad:?}"
            );
        }
        assert_eq!(load(&dir), Some(saved));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
