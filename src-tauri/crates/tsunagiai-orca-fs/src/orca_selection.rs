//! The last selected project (none when the tabs are open and none is selected), and the projects open as tabs, on the Orca development screen (A-8, #1786, A-57).
//!
//! Kept in `orca-selection.json` in the app config directory via `write_atomic`, so restarting the app restores the last chosen project when it still exists, and the project tabs of the upper row with it.
//! A file that an older version wrote has no list of open projects: it is read as an empty one.
//! A file that is missing, cannot be read, or does not hold a valid selection gives `None`, and the next save replaces it. A file that an older version wrote for a running plugin (`"kind": "plugin"`, A-51, retired) is not a valid selection: it gives `None` too.

use std::{
    path::Path,
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(any(test, feature = "test-helpers"))]
use ts_rs::TS;

use crate::{accounts::write_atomic, auth::config_dir};

const FILE: &str = "orca-selection.json";
/// Characters of an environment name or a project key.
const NAME_LIMIT: usize = 256;
/// Projects that can be open as tabs at once.
const OPEN_LIMIT: usize = 64;

/// A project with its place: `None` for this machine, `Some(name)` for a saved environment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(any(test, feature = "test-helpers"), derive(TS))]
#[cfg_attr(any(test, feature = "test-helpers"), ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaProjectRef {
    pub environment: Option<String>,
    pub project_key: String,
}

/// What was last selected on the development screen (A-8): a project (with its place; none when no tab is selected), and the projects open as tabs of the upper row (A-57), in their order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(any(test, feature = "test-helpers"), derive(TS))]
#[cfg_attr(any(test, feature = "test-helpers"), ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrcaSelection {
    Project {
        environment: Option<String>,
        /// The project selected; `None` when the tabs are open and none is selected.
        #[serde(default)]
        project_key: Option<String>,
        /// The tabs of the upper row (A-57). A file of an older version has none.
        #[serde(default)]
        open_projects: Vec<OrcaProjectRef>,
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

fn check_project(environment: &Option<String>, project_key: &str) -> Result<(), String> {
    if let Some(env) = environment {
        check_name("接続先", env)?;
    }
    check_name("プロジェクト", project_key)
}

fn check_selection(selection: &OrcaSelection) -> Result<(), String> {
    let OrcaSelection::Project {
        environment,
        project_key,
        open_projects,
    } = selection;
    match project_key {
        Some(key) => check_project(environment, key)?,
        None => {
            if let Some(env) = environment {
                check_name("接続先", env)?;
            }
        }
    }
    if open_projects.len() > OPEN_LIMIT {
        return Err("開いているプロジェクトが多すぎます".to_owned());
    }
    open_projects
        .iter()
        .try_for_each(|open| check_project(&open.environment, &open.project_key))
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

    fn project(
        environment: Option<&str>,
        key: &str,
        open: &[(Option<&str>, &str)],
    ) -> OrcaSelection {
        OrcaSelection::Project {
            environment: environment.map(str::to_owned),
            project_key: Some(key.to_owned()),
            open_projects: open
                .iter()
                .map(|(environment, key)| OrcaProjectRef {
                    environment: environment.map(str::to_owned),
                    project_key: (*key).to_owned(),
                })
                .collect(),
        }
    }

    #[test]
    fn saves_and_loads_project_selections() {
        let dir = temp_dir("save-load");
        assert_eq!(load(&dir), None);

        let local = project(None, "proj_alpha", &[]);
        set(&dir, Some(local.clone())).unwrap();
        assert_eq!(load(&dir), Some(local));
        assert!(!dir.join("orca-selection.json.tmp").exists());

        let remote = project(Some("dev"), "proj_beta", &[]);
        set(&dir, Some(remote.clone())).unwrap();
        assert_eq!(load(&dir), Some(remote));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_and_loads_open_tabs_with_no_project_selected() {
        let dir = temp_dir("no-selected");
        let tabs = OrcaSelection::Project {
            environment: None,
            project_key: None,
            open_projects: vec![OrcaProjectRef {
                environment: Some("dev".to_owned()),
                project_key: "proj_a".to_owned(),
            }],
        };
        set(&dir, Some(tabs.clone())).unwrap();
        assert_eq!(load(&dir), Some(tabs));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saves_and_loads_the_open_project_tabs_in_order() {
        let dir = temp_dir("open-tabs");
        let open = project(
            Some("dev"),
            "proj_b",
            &[(None, "proj_a"), (Some("dev"), "proj_b"), (None, "proj_c")],
        );
        set(&dir, Some(open.clone())).unwrap();
        assert_eq!(load(&dir), Some(open));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_of_an_older_version_has_no_open_tabs() {
        let dir = temp_dir("older");
        std::fs::write(
            dir.join(FILE),
            r#"{"kind": "project", "environment": null, "projectKey": "proj_old"}"#,
        )
        .unwrap();
        assert_eq!(load(&dir), Some(project(None, "proj_old", &[])));

        std::fs::write(
            dir.join(FILE),
            r#"{"kind": "project", "environment": "dev", "projectKey": "proj_old"}"#,
        )
        .unwrap();
        assert_eq!(load(&dir), Some(project(Some("dev"), "proj_old", &[])));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn setting_none_clears_the_saved_selection() {
        let dir = temp_dir("clear");
        // Clearing when no file exists is a no-op.
        set(&dir, None).unwrap();
        assert_eq!(load(&dir), None);

        set(&dir, Some(project(None, "alpha", &[]))).unwrap();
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
            r#"{"kind": "project", "environment": null, "projectKey": "ok", "openProjects": [{"environment": null, "projectKey": ""}]}"#,
            r#"{"kind": "plugin", "folder": "../evil"}"#,
            r#"{"kind": "plugin", "folder": "my-plugin"}"#,
        ] {
            std::fs::write(dir.join(FILE), bad).unwrap();
            assert_eq!(load(&dir), None, "expected None for {bad}");
        }

        let valid = project(None, "proj_ok", &[]);
        set(&dir, Some(valid.clone())).unwrap();
        assert_eq!(load(&dir), Some(valid));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn invalid_inputs_are_refused_without_changing_saved_file() {
        let dir = temp_dir("invalid");
        let saved = project(None, "proj_keep", &[(None, "proj_keep")]);
        set(&dir, Some(saved.clone())).unwrap();

        let too_many: Vec<(Option<&str>, &str)> = vec![(None, "proj"); OPEN_LIMIT + 1];
        let bad_cases = [
            project(None, "", &[]),
            project(None, "   ", &[]),
            project(None, "a\nb", &[]),
            project(None, &"a".repeat(NAME_LIMIT + 1), &[]),
            project(Some(""), "proj_ok", &[]),
            project(Some("env\t1"), "proj_ok", &[]),
            project(None, "proj_ok", &[(None, "")]),
            project(None, "proj_ok", &[(Some("env\t1"), "proj_ok")]),
            project(None, "proj_ok", &[(None, "a\nb")]),
            project(None, "proj_ok", &too_many),
        ];
        for bad in bad_cases {
            assert!(
                set(&dir, Some(bad.clone())).is_err(),
                "expected err for {bad:?}"
            );
        }
        assert_eq!(load(&dir), Some(saved));

        let limit: Vec<(Option<&str>, &str)> = vec![(None, "proj"); OPEN_LIMIT];
        assert!(set(&dir, Some(project(None, "proj", &limit))).is_ok());

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
