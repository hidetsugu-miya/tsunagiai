use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use serde::{Deserialize, Serialize};

use tauri::AppHandle;

use crate::{
    formation_server::PushRequest,
    orca_attach::Rpc,
    orca_files,
    orca_link::Connection,
    orca_preview::{self, DocumentBinding},
};

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to place a file of a worktree of that PC in the Documents folder of the app's Mac (A-62).
pub const PUSH_METHOD: &str = "document.place";
/// How long the app works on one file: Orca's reads of it in chunks, over the network when the worktree is on a saved environment's PC.
pub const TIMEOUT: Duration = Duration::from_secs(120);
const FOLDER: &str = "tsunagiai";
const MAX_PART: usize = 100;
/// The longest name a file of macOS holds.
const MAX_FILE_NAME: usize = 255;

const NOT_WORKTREE: &str = "worktree のパスは、制御文字のない / から始まる絶対パスにしてください";
const NO_DOCUMENTS: &str = "この Mac の書類フォルダの場所が分かりません";
const FILE_NAME_TOO_LONG: &str = "ファイルの名前が長すぎます";
const UNREADABLE_REQUEST: &str = "ファイルを置く依頼の形式が正しくありません";
const TOO_SLOW: &str = "時間内にファイルを置けませんでした";

/// What a request to place a file names. The environment is not in it: the app knows it from the connection a push came through, and a request of the app's own socket is this Mac's.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlaceParams {
    pub path: String,
    pub relative: String,
    pub rules: String,
    pub sub_rules: String,
    /// Also shows the placed page in a window of the app of its own (A-62, #2457). The file must then be an HTML file.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub open: bool,
    /// The terminal of the AI that asks (`ORCA_TERMINAL_HANDLE`), which the page opened with `open` answers to. It is on the PC the AI runs on, so it goes with the environment of the request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
}

fn bad_part(what: &str) -> String {
    format!("{what} は、/ と制御文字を含まず、. で始まらない、{MAX_PART} バイトまでの 1 階層の名前にしてください")
}

/// One folder name and no more: a `/` or a leading `.` (so `..` too) would let a name reach outside `Documents/tsunagiai`.
fn check_part(what: &str, name: &str) -> Result<(), String> {
    let bad = name.trim().is_empty()
        || name.len() > MAX_PART
        || name.starts_with('.')
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control);
    if bad {
        Err(bad_part(what))
    } else {
        Ok(())
    }
}

fn file_name(relative: &str) -> &str {
    relative.rsplit('/').next().unwrap_or(relative)
}

/// Validates every value before anything is sent or accepted.
pub fn check_place(p: &PlaceParams) -> Result<(), String> {
    if !p.path.starts_with('/')
        || p.path.len() > orca_files::MAX_PATH
        || p.path.chars().any(char::is_control)
    {
        return Err(NOT_WORKTREE.into());
    }
    orca_files::check_relative(&p.relative, false)?;
    if file_name(&p.relative).len() > MAX_FILE_NAME {
        return Err(FILE_NAME_TOO_LONG.into());
    }
    if let Some(terminal) = &p.terminal {
        orca_preview::check_terminal(terminal)?;
    }
    if p.open {
        orca_preview::check_document_name(file_name(&p.relative))?;
    }
    check_part("rules", &p.rules)?;
    check_part("sub_rules", &p.sub_rules)
}

/// `{documents}/tsunagiai/{rules}/{sub_rules}/{the file's name}`: the file keeps its own name and no folder of the worktree.
pub fn destination(documents: &Path, p: &PlaceParams) -> Result<PathBuf, String> {
    check_place(p)?;
    Ok(documents
        .join(FOLDER)
        .join(&p.rules)
        .join(&p.sub_rules)
        .join(file_name(&p.relative)))
}

impl PlaceParams {
    pub fn to_push(&self) -> Result<PushRequest, String> {
        check_place(self)?;
        Ok(PushRequest {
            method: PUSH_METHOD.into(),
            params: serde_json::to_value(self).map_err(|e| e.to_string())?,
        })
    }

    /// The reason quotes nothing of the request: what the PC sent is data.
    pub fn of_push(request: &PushRequest) -> Option<Result<Self, String>> {
        if request.method != PUSH_METHOD {
            return None;
        }
        Some(
            serde_json::from_value::<Self>(request.params.clone())
                .map_err(|_| UNREADABLE_REQUEST.to_owned()),
        )
    }
}

/// The folder is made first, and the file is written whole or not at all (`orca_files::download`): a file of the same name is replaced.
pub async fn place_with(
    rpc: &mut impl Rpc,
    documents: &Path,
    p: &PlaceParams,
) -> Result<PathBuf, String> {
    let dest = destination(documents, p)?;
    let folder = dest
        .parent()
        .ok_or("保存先の場所が正しくありません")?
        .to_path_buf();
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&folder).map_err(|e| format!("この PC にフォルダを作れません: {e}"))
    })
    .await
    .map_err(|_| "この PC にフォルダを作れません".to_owned())??;
    orca_files::download(rpc, &p.path, &p.relative, &dest).await?;
    Ok(dest)
}

/// The app writes the file, not `tsunagiai-mcp`: macOS asks for the permission of the app (`NSDocumentsFolderUsageDescription`), and the file is read through Orca whichever PC the worktree is on. `environment` is the saved environment of the worktree, `None` for this Mac's. Answers the absolute path of the placed file.
pub async fn place_here(environment: Option<String>, p: PlaceParams) -> Result<String, String> {
    check_place(&p)?;
    let documents = dirs::document_dir().ok_or(NO_DOCUMENTS)?;
    orca_files::host_of(&p.path, environment.as_deref()).await?;
    let placed = async {
        let mut connection = Connection::open(environment).await?;
        place_with(&mut connection, &documents, &p).await
    };
    let dest = tokio::time::timeout(TIMEOUT, placed)
        .await
        .map_err(|_| TOO_SLOW.to_owned())??;
    dest.into_os_string()
        .into_string()
        .map_err(|_| "保存先の場所が正しくありません".to_owned())
}

/// `place_here`, and then the window when the request asks for one. A window that cannot be made leaves the file where it is, and the error says where. The terminal is kept only for a page that is opened.
pub async fn place_and_open(
    app: &AppHandle,
    environment: Option<String>,
    p: PlaceParams,
) -> Result<String, String> {
    let binding = DocumentBinding {
        terminal: p.terminal.clone().filter(|_| p.open),
        environment: environment.clone(),
    };
    let open = p.open;
    let placed = place_here(environment, p).await?;
    if open {
        orca_preview::open_document(app, PathBuf::from(&placed), binding)
            .await
            .map_err(|e| {
                format!("ファイルは {placed} に置きましたが、ウィンドウを開けませんでした: {e}")
            })?;
    }
    Ok(placed)
}

/// Both are fixed words of ours, never what a request held.
pub fn place_failed(reason: &str) -> String {
    format!("つなぎAIにファイルを置くよう頼めませんでした: {reason}。何も置いていません")
}

#[cfg(test)]
mod tests {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};

    use super::*;
    use crate::orca_link::CallError;

    fn params(relative: &str, rules: &str, sub_rules: &str) -> PlaceParams {
        PlaceParams {
            path: "/work/app".into(),
            relative: relative.into(),
            rules: rules.into(),
            sub_rules: sub_rules.into(),
            open: false,
            terminal: None,
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-place-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct File(Vec<u8>);

    impl Rpc for File {
        async fn call(&mut self, method: &str, params: Value) -> Result<Value, CallError> {
            match method {
                "files.stat" => Ok(json!({"size": self.0.len()})),
                "files.readChunk" => {
                    let offset = usize::try_from(params["offset"].as_u64().unwrap()).unwrap();
                    let length = usize::try_from(params["length"].as_u64().unwrap()).unwrap();
                    let start = offset.min(self.0.len());
                    let end = (offset + length).min(self.0.len());
                    let bytes = &self.0[start..end];
                    Ok(json!({
                        "contentBase64": STANDARD.encode(bytes),
                        "bytesRead": bytes.len(),
                        "eof": end >= self.0.len(),
                    }))
                }
                _ => Err(CallError {
                    shown: "no answer".into(),
                    detail: String::new(),
                }),
            }
        }
    }

    #[test]
    fn the_file_goes_to_documents_tsunagiai_rules_sub_rules_under_its_own_name() {
        assert_eq!(
            destination(
                Path::new("/Users/a/Documents"),
                &params("docs/out/report.html", "review", "ABC-12")
            )
            .unwrap(),
            Path::new("/Users/a/Documents/tsunagiai/review/ABC-12/report.html")
        );
        assert_eq!(
            destination(Path::new("/d"), &params("a.html", "session", "2026-12-10")).unwrap(),
            Path::new("/d/tsunagiai/session/2026-12-10/a.html")
        );
    }

    #[test]
    fn a_name_is_one_folder_and_nothing_else_is_taken() {
        for good in [
            "implement-code",
            "ABC-123",
            "2026-12-10",
            "日本語",
            "a b",
            "v1.2",
        ] {
            assert!(check_part("rules", good).is_ok(), "{good}");
        }
        let long = "a".repeat(MAX_PART + 1);
        for bad in [
            "", " ", ".", "..", ".hidden", "a/b", "/a", "a/", "a\\b", "a\0b", "a\nb", "a\x1bb",
            "../x", &long,
        ] {
            assert_eq!(
                check_part("rules", bad).unwrap_err(),
                bad_part("rules"),
                "{bad:?}"
            );
        }
        assert!(check_part("rules", &"a".repeat(MAX_PART)).is_ok());
        assert_eq!(
            check_place(&params("a.html", "ok", "..")).unwrap_err(),
            bad_part("sub_rules")
        );
    }

    #[test]
    fn the_worktree_and_the_file_are_checked_as_the_other_requests_check_them() {
        for bad in ["", "w/app", "/w/a\nb", "/w/a\0b"] {
            let mut p = params("a.html", "r", "s");
            p.path = bad.into();
            assert_eq!(check_place(&p).unwrap_err(), NOT_WORKTREE, "{bad:?}");
        }
        for bad in [
            "",
            "/a.html",
            "a//b.html",
            "../a.html",
            "a/../b.html",
            "a\u{7}b.html",
        ] {
            assert!(check_place(&params(bad, "r", "s")).is_err(), "{bad:?}");
        }
        let long = format!("dir/{}", "a".repeat(MAX_FILE_NAME + 1));
        assert_eq!(
            check_place(&params(&long, "r", "s")).unwrap_err(),
            FILE_NAME_TOO_LONG
        );
        assert!(check_place(&params(
            &format!("dir/{}", "a".repeat(MAX_FILE_NAME)),
            "r",
            "s"
        ))
        .is_ok());
    }

    #[test]
    fn the_push_carries_the_four_values_and_is_read_back() {
        let p = params("docs/a.html", "review", "ABC-12");
        let push = p.to_push().unwrap();
        assert_eq!(push.method, "document.place");
        assert_eq!(
            push.params,
            json!({"path": "/work/app", "relative": "docs/a.html", "rules": "review", "sub_rules": "ABC-12"})
        );
        assert_eq!(PlaceParams::of_push(&push), Some(Ok(p)));
        assert!(params("a.html", "../x", "s").to_push().is_err());
    }

    #[test]
    fn open_and_the_calling_terminal_go_with_the_request_and_a_bad_terminal_or_a_page_that_is_not_html_is_refused(
    ) {
        let mut p = params("docs/a.html", "review", "ABC-12");
        p.open = true;
        p.terminal = Some("term_abc".into());
        let push = p.to_push().unwrap();
        assert_eq!(
            push.params,
            json!({"path": "/work/app", "relative": "docs/a.html", "rules": "review", "sub_rules": "ABC-12", "open": true, "terminal": "term_abc"})
        );
        assert_eq!(PlaceParams::of_push(&push), Some(Ok(p.clone())));

        let mut bad_terminal = p.clone();
        bad_terminal.terminal = Some("not a handle".into());
        assert!(check_place(&bad_terminal).is_err());

        let mut not_html = params("docs/a.md", "review", "ABC-12");
        not_html.open = true;
        assert!(check_place(&not_html).is_err());
        not_html.open = false;
        assert!(check_place(&not_html).is_ok());
    }

    #[test]
    fn a_push_of_another_method_is_not_ours_and_a_bad_shape_is_refused_without_quoting_it() {
        let other = PushRequest {
            method: "preview.open".into(),
            params: Value::Null,
        };
        assert_eq!(PlaceParams::of_push(&other), None);
        for params in [
            Value::Null,
            json!({"path": "/w", "relative": "a", "rules": "r"}),
            json!({"path": "/w", "relative": "a", "rules": "r", "sub_rules": "s", "environment": "x"}),
            json!({"path": "/w", "relative": "a", "rules": "r", "sub_rules": 1}),
        ] {
            let push = PushRequest {
                method: PUSH_METHOD.into(),
                params,
            };
            assert_eq!(
                PlaceParams::of_push(&push),
                Some(Err(UNREADABLE_REQUEST.to_owned()))
            );
        }
    }

    #[tokio::test]
    async fn the_folders_are_made_and_a_file_of_the_same_name_is_replaced() {
        let documents = temp_dir("place");
        let p = params("docs/report.html", "review", "ABC-12");
        let first = place_with(&mut File(b"old".to_vec()), &documents, &p)
            .await
            .unwrap();
        assert_eq!(first, documents.join("tsunagiai/review/ABC-12/report.html"));
        assert_eq!(std::fs::read(&first).unwrap(), b"old");
        let second = place_with(&mut File(b"new page".to_vec()), &documents, &p)
            .await
            .unwrap();
        assert_eq!(second, first);
        assert_eq!(std::fs::read(&second).unwrap(), b"new page");
        let names: Vec<_> = std::fs::read_dir(first.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["report.html"]);
    }

    #[tokio::test]
    async fn a_file_over_the_editor_limit_is_placed_whole() {
        let documents = temp_dir("big");
        let file: Vec<u8> = (0..6 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
        let placed = place_with(
            &mut File(file.clone()),
            &documents,
            &params("a.html", "r", "s"),
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read(placed).unwrap(), file);
    }

    #[tokio::test]
    async fn a_name_that_breaks_a_rule_makes_no_folder() {
        let documents = temp_dir("refused");
        let refused = place_with(
            &mut File(Vec::new()),
            &documents,
            &params("a.html", "..", "s"),
        )
        .await
        .unwrap_err();
        assert_eq!(refused, bad_part("rules"));
        assert_eq!(std::fs::read_dir(&documents).unwrap().count(), 0);
    }
}
