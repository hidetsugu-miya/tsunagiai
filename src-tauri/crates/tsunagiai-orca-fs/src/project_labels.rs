//! The labels of the projects of the development screen (A-56, #1899, #1900): a short text and a color that the owner puts next to a project's name, so that projects with the same folder name can be told apart.
//!
//! They are in `project-labels.json` (version 1) in the app config directory, written through `write_atomic`, under the place of the project (`None` for this machine, else the name of the saved environment) and its key in Orca's list, the key that `lsp-settings.json` (A-34) and `database-favorites.json` (A-52) use.
//! A project has one label. The label of a project that is no longer in the list stays in the file. A text that is empty after the white space at its ends is cut means "no label": the label is taken away.
//! A text that is too long or has a control character, a color that is not one of `COLORS`, and a key that is empty, too long or has a control character are refused with a message, and nothing is written then. A file that cannot be read is an error and is never replaced, so a save does not wipe it.

use std::{path::Path, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(test)]
use ts_rs::TS;

use crate::{accounts::write_atomic, auth::config_dir};

const FILE: &str = "project-labels.json";
const VERSION: u32 = 1;
/// The longest label, in characters.
const MAX_TEXT: usize = 20;
/// The longest environment or project key, in characters (the same limit as the other files keyed by project).
const MAX_PLACE: usize = 4096;
/// The colors a label can have, by the name the screen draws them with.
const COLORS: [&str; 6] = ["green", "blue", "orange", "purple", "red", "gray"];
/// The file is read and written in turn by the commands of the screen, which may overlap.
static LOCK: Mutex<()> = Mutex::new(());

/// The label of the project `project` of `environment` (`None`: this machine); never saved with an empty `text`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ProjectLabel {
    pub environment: Option<String>,
    pub project: String,
    pub text: String,
    pub color: String,
}

impl ProjectLabel {
    fn is_at(&self, environment: Option<&str>, project: &str) -> bool {
        self.environment.as_deref() == environment && self.project == project
    }
}

/// What `project-labels.json` holds.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Store {
    version: u32,
    labels: Vec<ProjectLabel>,
}

fn load(dir: &Path) -> Result<Store, String> {
    let path = dir.join(FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Store {
                version: VERSION,
                labels: Vec::new(),
            })
        }
        Err(e) => return Err(format!("{} を読めません: {e}", path.display())),
    };
    let store: Store = serde_json::from_str(&text)
        .map_err(|e| format!("{} の形式が不正です: {e}", path.display()))?;
    if store.version != VERSION {
        return Err(format!(
            "{} の版 {} は読めません",
            path.display(),
            store.version
        ));
    }
    Ok(store)
}

fn store(dir: &Path, store: &Store) -> Result<(), String> {
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    write_atomic(dir, FILE, &text)
}

/// A key: not empty, not longer than `MAX_PLACE` characters, with no control character.
fn check_key(what: &str, text: &str) -> Result<(), String> {
    if text.is_empty() || text.chars().count() > MAX_PLACE || text.chars().any(char::is_control) {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

/// The key of a project as a command is given it.
fn check_place(environment: Option<&str>, project: &str) -> Result<(), String> {
    if let Some(environment) = environment {
        check_key("接続先", environment)?;
    }
    check_key("プロジェクト", project)
}

/// All the labels, in the order they were first saved.
fn labels_of(dir: &Path) -> Result<Vec<ProjectLabel>, String> {
    Ok(load(dir)?.labels)
}

/// Gives the project `project` of `environment` the label `text` (white space at its ends cut) in `color`, or takes its label away when the text is empty, and answers all the labels as saved. A label that is there already keeps its place in the order. The read and the write are under one lock so that two changes do not lose each other, and nothing is written when the change is refused or changes nothing.
fn set_label(
    dir: &Path,
    environment: Option<&str>,
    project: &str,
    text: &str,
    color: &str,
) -> Result<Vec<ProjectLabel>, String> {
    check_place(environment, project)?;
    let text = text.trim();
    if !text.is_empty() {
        if text.chars().count() > MAX_TEXT || text.chars().any(char::is_control) {
            return Err("ラベルが正しくありません".to_owned());
        }
        if !COLORS.contains(&color) {
            return Err("色が正しくありません".to_owned());
        }
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut saved = load(dir)?;
    let at = saved
        .labels
        .iter()
        .position(|l| l.is_at(environment, project));
    match (at, text.is_empty()) {
        (None, true) => return Ok(saved.labels),
        (Some(at), true) => {
            saved.labels.remove(at);
        }
        (Some(at), false) => {
            let label = &mut saved.labels[at];
            if label.text == text && label.color == color {
                return Ok(saved.labels);
            }
            label.text = text.to_owned();
            label.color = color.to_owned();
        }
        (None, false) => saved.labels.push(ProjectLabel {
            environment: environment.map(str::to_owned),
            project: project.to_owned(),
            text: text.to_owned(),
            color: color.to_owned(),
        }),
    }
    store(dir, &saved)?;
    Ok(saved.labels)
}

/// All the labels of the projects, of this machine and of every saved environment.
#[tauri::command]
pub async fn project_labels(app: AppHandle) -> Result<Vec<ProjectLabel>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        labels_of(&dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Gives a project a label, or takes it away when `text` is empty, and answers all the labels as saved.
#[tauri::command]
pub async fn project_label_set(
    app: AppHandle,
    environment: Option<String>,
    project: String,
    text: String,
    color: String,
) -> Result<Vec<ProjectLabel>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        set_label(&dir, environment.as_deref(), &project, &text, &color)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-project-labels-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn label(environment: Option<&str>, project: &str, text: &str, color: &str) -> ProjectLabel {
        ProjectLabel {
            environment: environment.map(str::to_owned),
            project: project.to_owned(),
            text: text.to_owned(),
            color: color.to_owned(),
        }
    }

    #[test]
    fn nothing_saved_gives_no_labels_and_makes_no_file() {
        let dir = temp_dir("none");
        assert_eq!(labels_of(&dir).unwrap(), vec![]);
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_label_is_added_and_survives_a_reload() {
        let dir = temp_dir("add");
        let answer = set_label(&dir, None, "p", "本番", "red").unwrap();
        assert_eq!(answer, vec![label(None, "p", "本番", "red")]);
        assert_eq!(labels_of(&dir).unwrap(), answer);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn white_space_at_the_ends_is_cut_and_a_text_of_only_white_space_takes_the_label_away() {
        let dir = temp_dir("trim");
        let answer = set_label(&dir, None, "p", "  本番\t", "blue").unwrap();
        assert_eq!(answer, vec![label(None, "p", "本番", "blue")]);
        let answer = set_label(&dir, None, "p", " \u{3000} ", "blue").unwrap();
        assert_eq!(answer, vec![]);
        assert_eq!(labels_of(&dir).unwrap(), vec![]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rewriting_changes_the_text_and_the_color_and_keeps_the_place_in_the_order() {
        let dir = temp_dir("rewrite");
        set_label(&dir, None, "a", "A", "green").unwrap();
        set_label(&dir, None, "b", "B", "blue").unwrap();
        let answer = set_label(&dir, None, "a", "A2", "orange").unwrap();
        assert_eq!(
            answer,
            vec![
                label(None, "a", "A2", "orange"),
                label(None, "b", "B", "blue")
            ]
        );
        assert_eq!(labels_of(&dir).unwrap(), answer);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saving_the_same_label_again_writes_nothing() {
        let dir = temp_dir("again");
        set_label(&dir, None, "p", "本番", "red").unwrap();
        let path = dir.join(FILE);
        let text = std::fs::read_to_string(&path).unwrap();
        let before = std::fs::metadata(&path).unwrap().modified().unwrap();
        let answer = set_label(&dir, None, "p", " 本番 ", "red").unwrap();
        assert_eq!(answer, vec![label(None, "p", "本番", "red")]);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            before
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_empty_text_takes_only_that_label_away_and_keeps_the_others() {
        let dir = temp_dir("remove");
        set_label(&dir, None, "a", "A", "green").unwrap();
        set_label(&dir, None, "b", "B", "blue").unwrap();
        set_label(&dir, None, "c", "C", "gray").unwrap();
        let answer = set_label(&dir, None, "b", "", "blue").unwrap();
        assert_eq!(
            answer,
            vec![
                label(None, "a", "A", "green"),
                label(None, "c", "C", "gray")
            ]
        );
        assert_eq!(labels_of(&dir).unwrap(), answer);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn taking_away_a_label_that_is_not_there_changes_nothing_and_writes_nothing() {
        let dir = temp_dir("remove-missing");
        assert_eq!(set_label(&dir, None, "p", "", "red").unwrap(), vec![]);
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn places_and_projects_keep_their_own_labels_and_the_same_folder_name_is_another_key() {
        let dir = temp_dir("separate");
        set_label(&dir, None, "repo_1", "本番", "red").unwrap();
        set_label(&dir, None, "repo_2", "検証", "blue").unwrap();
        set_label(&dir, Some("pc"), "repo_1", "PC", "green").unwrap();
        set_label(&dir, Some("other"), "repo_1", "他", "gray").unwrap();
        assert_eq!(labels_of(&dir).unwrap().len(), 4);
        // Taking one away leaves the same key of another place and the other keys of the same place.
        let answer = set_label(&dir, None, "repo_1", "", "red").unwrap();
        assert_eq!(
            answer,
            vec![
                label(None, "repo_2", "検証", "blue"),
                label(Some("pc"), "repo_1", "PC", "green"),
                label(Some("other"), "repo_1", "他", "gray"),
            ]
        );
        // Rewriting one leaves the same key of another place.
        let answer = set_label(&dir, Some("pc"), "repo_1", "PC2", "purple").unwrap();
        assert_eq!(answer[1], label(Some("pc"), "repo_1", "PC2", "purple"));
        assert_eq!(answer[2], label(Some("other"), "repo_1", "他", "gray"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_value_that_is_wrong_is_refused_in_japanese_and_writes_nothing() {
        let dir = temp_dir("refuse");
        let long = "あ".repeat(MAX_TEXT + 1);
        let long_key = "k".repeat(MAX_PLACE + 1);
        let bad: [(Option<&str>, &str, &str, &str, &str); 12] = [
            (None, "p", &long, "red", "ラベルが正しくありません"),
            (None, "p", "a\nb", "red", "ラベルが正しくありません"),
            (None, "p", "a\u{0}", "red", "ラベルが正しくありません"),
            (None, "p", "本番", "pink", "色が正しくありません"),
            (None, "p", "本番", "", "色が正しくありません"),
            (None, "p", "本番", "Red", "色が正しくありません"),
            (None, "", "本番", "red", "プロジェクトが正しくありません"),
            (
                None,
                "p\tq",
                "本番",
                "red",
                "プロジェクトが正しくありません",
            ),
            (
                None,
                &long_key,
                "本番",
                "red",
                "プロジェクトが正しくありません",
            ),
            (Some(""), "p", "本番", "red", "接続先が正しくありません"),
            (Some("a\rb"), "p", "本番", "red", "接続先が正しくありません"),
            (Some("pc"), "", "", "red", "プロジェクトが正しくありません"),
        ];
        for (environment, project, text, color, message) in bad {
            let err = set_label(&dir, environment, project, text, color).unwrap_err();
            assert_eq!(err, message);
        }
        assert!(!dir.join(FILE).exists());
        // A text at the limit counts characters, not bytes, and every color is taken.
        let longest = "あ".repeat(MAX_TEXT);
        for color in COLORS {
            set_label(&dir, None, "p", &longest, color).unwrap();
        }
        assert_eq!(labels_of(&dir).unwrap()[0].color, "gray");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_refusal_leaves_the_file_as_it_was() {
        let dir = temp_dir("refuse-keeps");
        set_label(&dir, None, "p", "本番", "red").unwrap();
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(set_label(&dir, None, "p", &"あ".repeat(MAX_TEXT + 1), "red").is_err());
        assert!(set_label(&dir, None, "p", "検証", "pink").is_err());
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_and_a_change_leaves_it_as_it_is() {
        let broken = [
            "not json",
            r#"{"version":2,"labels":[]}"#,
            r#"{"version":1}"#,
            r#"{"version":1,"labels":[{"environment":null,"project":"p","text":"a"}]}"#,
        ];
        for (n, text) in broken.into_iter().enumerate() {
            let dir = temp_dir(&format!("broken{n}"));
            std::fs::write(dir.join(FILE), text).unwrap();
            let err = labels_of(&dir).unwrap_err();
            assert!(err.contains(FILE), "{err}");
            for (label_text, color) in [("本番", "red"), ("", "red")] {
                let err = set_label(&dir, None, "p", label_text, color).unwrap_err();
                assert!(err.contains(FILE), "{err}");
            }
            assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
            assert!(!dir.join(format!("{FILE}.tmp")).exists());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn the_label_of_a_project_that_is_gone_from_the_list_stays_in_the_file() {
        let dir = temp_dir("kept");
        set_label(&dir, None, "gone-project", "旧", "gray").unwrap();
        set_label(&dir, None, "q", "新", "green").unwrap();
        assert_eq!(
            labels_of(&dir).unwrap()[0],
            label(None, "gone-project", "旧", "gray")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_file_is_written_without_a_temporary_one_left() {
        let dir = temp_dir("atomic");
        set_label(&dir, Some("pc"), "p", "本番", "red").unwrap();
        set_label(&dir, None, "q", "検証", "blue").unwrap();
        assert!(!dir.join(format!("{FILE}.tmp")).exists());
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["labels"][0]["environment"], "pc");
        assert_eq!(json["labels"][0]["text"], "本番");
        assert_eq!(json["labels"][0]["color"], "red");
        assert!(json["labels"][1]["environment"].is_null());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
