//! Standalone decision pages opened from an Orca terminal session via MCP (A-55).
//!
//! Records live only in `decision-pages.json` in the app's config directory (`{id, environment, terminal, worktree, file, title, at, answered_at}`).
//! There is no `dpage.answer` RPC on a saved environment's PC: `answered_at` is recorded only here, so the two sides can never disagree.
//! Reading a page checks `worktree` and `file` against the PC's Orca repositories and worktrees (`formation_page::Allowed`), on this Mac directly or on a saved environment's PC via the daemon's `dpage.read` RPC (only when the owner has pinned a key for that PC).

use std::{
    path::{Component, Path},
    sync::{Arc, Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

use crate::{
    accounts,
    auth::config_dir,
    formation::{self, LOCAL},
    formation_image,
    formation_page::{self, Allowed, DecisionPage},
    formation_remote,
    formation_reply::{self, PageAnswer, PageVerdict},
    formation_server::{self, PushRequest},
    orca,
    screen_bridge::Fields,
};

/// `decision-pages.json` in the app's config directory.
const DECISION_PAGES_FILE: &str = "decision-pages.json";
const MAX_ID_LEN: usize = 64;
const MAX_ANSWERED_RECORDS: usize = 200;

/// Push method sent by `tsunagiai-mcp` on a saved environment's PC to open a standalone decision page (A-55).
pub const OPEN_METHOD: &str = "decision_page.open";
/// Screen bridge target on the app's PC for opening a standalone decision page (A-55).
pub const OPEN_TARGET: &str = "decision-page-open";
/// Field carrying the environment to the screen; only the app sets it from the push connection.
pub const OPEN_ENVIRONMENT: &str = "environment";
const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
const SSH_REFUSED: &str = "SSH ホストの判断ページは開けません";

/// Payload of a `decision_page.open` push (A-55). The environment is never taken from here; the app takes it from the push connection.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct OpenParams {
    pub worktree: String,
    pub file: String,
    pub terminal: String,
}

/// One standalone decision page recorded by the app (A-55).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct DecisionPageRecord {
    pub id: String,
    pub environment: String,
    pub terminal: String,
    pub worktree: String,
    pub file: String,
    pub title: String,
    /// When the page was recorded (epoch milliseconds).
    #[cfg_attr(test, ts(type = "number"))]
    pub at: u64,
    /// When the owner's reply was sent to the calling terminal (epoch milliseconds).
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    pub answered_at: Option<u64>,
}

#[derive(Serialize, Deserialize, Default)]
struct DecisionPagesFile {
    #[serde(default)]
    pages: Vec<DecisionPageRecord>,
}

#[derive(Deserialize)]
struct RawDecisionPagesFile {
    #[serde(default)]
    pages: Vec<serde_json::Value>,
}

static DECISION_PAGES: Mutex<()> = Mutex::new(());

/// Validates a standalone decision page id: 1 to 64 ASCII alphanumeric, `-`, or `_` characters.
pub(crate) fn check_id(id: &str) -> Result<(), String> {
    if !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Ok(())
    } else {
        Err("判断ページの ID が正しくありません".to_owned())
    }
}

/// Validates that `worktree` and `file` are absolute paths with no `..` and no control characters.
pub(crate) fn check_worktree_and_file(worktree: &str, file: &str) -> Result<(), String> {
    let wt = Path::new(worktree);
    if worktree.is_empty()
        || worktree.chars().any(char::is_control)
        || !wt.is_absolute()
        || wt.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err("worktree の場所が正しくありません".to_owned());
    }
    let fp = Path::new(file);
    if file.is_empty()
        || file.chars().any(char::is_control)
        || !fp.is_absolute()
        || fp.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err("ページのファイルは絶対パスで、`..` を含められません".to_owned());
    }
    Ok(())
}

/// Validates a calling terminal handle: must pass `formation::check_orca_id` and start with `term_` followed by at least one character.
/// The error text quotes nothing of `terminal`.
pub fn check_terminal_handle(terminal: &str) -> Result<(), String> {
    if formation::check_orca_id(terminal).is_ok()
        && terminal
            .strip_prefix("term_")
            .is_some_and(|rest| !rest.is_empty())
    {
        Ok(())
    } else {
        Err("呼び出し元のターミナル ID が正しくありません".to_owned())
    }
}

/// Validates an environment name for a standalone decision page: non-empty, no control characters, and not an SSH host (`ssh:`).
pub(crate) fn check_environment(environment: &str) -> Result<(), String> {
    if environment.trim().is_empty() || environment.chars().any(char::is_control) {
        return Err("環境の名前が正しくありません".to_owned());
    }
    if environment.starts_with("ssh:") {
        return Err(SSH_REFUSED.to_owned());
    }
    Ok(())
}

/// Builds the `decision_page.open` push for a saved environment's PC (A-55).
pub fn open_push(worktree: &str, file: &str, terminal: &str) -> Result<PushRequest, String> {
    check_worktree_and_file(worktree, file)?;
    check_terminal_handle(terminal)?;
    Ok(PushRequest {
        method: OPEN_METHOD.into(),
        params: serde_json::to_value(OpenParams {
            worktree: worktree.into(),
            file: file.into(),
            terminal: terminal.into(),
        })
        .map_err(|e| e.to_string())?,
    })
}

/// Builds the screen-bridge fields for `decision-page-open` on this PC (A-55).
pub fn open_fields(worktree: &str, file: &str, terminal: &str) -> Result<Fields, String> {
    check_worktree_and_file(worktree, file)?;
    check_terminal_handle(terminal)?;
    Ok(Fields::from([
        ("worktree".to_owned(), worktree.to_owned()),
        ("file".to_owned(), file.to_owned()),
        ("terminal".to_owned(), terminal.to_owned()),
    ]))
}

/// Converts a `decision_page.open` push arriving on the connection for `environment` into `decision-page-open` fields, always using `environment` from the connection and refusing SSH hosts.
/// Error text quotes nothing of the request.
pub fn open_fields_of_push(
    request: &PushRequest,
    environment: &str,
) -> Option<Result<Fields, String>> {
    if request.method != OPEN_METHOD {
        return None;
    }
    Some(check_environment(environment).and_then(|()| {
        let params = serde_json::from_value::<OpenParams>(request.params.clone())
            .map_err(|_| UNREADABLE_REQUEST.to_owned())?;
        let mut fields = open_fields(&params.worktree, &params.file, &params.terminal)?;
        fields.insert(OPEN_ENVIRONMENT.to_owned(), environment.to_owned());
        Ok(fields)
    }))
}

/// Error returned by `decision_page_open` MCP tool when both daemon push and local screen bridge fail.
pub fn open_failed(pushed: &str, local: &str) -> String {
    format!(
        "判断ページを開けませんでした。保存した環境の PC のサーバー: {pushed}。この PC のつなぎAI: {local}"
    )
}

/// Refuses a saved environment that has no pinned key in `formation-remote.json`.
pub(crate) fn check_pinned(config: &Path, environment: &str) -> Result<(), String> {
    if environment == LOCAL {
        return Ok(());
    }
    if !formation_remote::pins(config)?.contains_key(environment) {
        return Err(format!(
            "環境「{environment}」の PC にサーバーを置くことを、まだ許可していません。許可すると、つなぎAI がその PC にサーバーを置いて起動します"
        ));
    }
    Ok(())
}

fn generate_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "乱数を作れません".to_owned())?;
    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    Ok(out)
}

/// Reads `decision-pages.json` strictly: a missing file is empty, a broken file returns an error so writers never overwrite it.
fn read_records_strict(config: &Path) -> Result<Vec<DecisionPageRecord>, String> {
    let path = config.join(DECISION_PAGES_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("{} を読めません: {e}", path.display())),
    };
    serde_json::from_str::<RawDecisionPagesFile>(&text)
        .map(|raw| {
            raw.pages
                .into_iter()
                .filter_map(|page| serde_json::from_value(page).ok())
                .collect()
        })
        .map_err(|_| {
            format!(
                "{} の形式が正しくありません。記録を上書きしないよう、何も書いていません",
                path.display()
            )
        })
}

/// Reads all recorded standalone decision pages; a missing or broken file reads as empty.
pub fn read_records(config: &Path) -> Vec<DecisionPageRecord> {
    read_records_strict(config).unwrap_or_default()
}

/// Returns all unanswered standalone decision pages.
pub fn pending(config: &Path) -> Vec<DecisionPageRecord> {
    read_records(config)
        .into_iter()
        .filter(|r| r.answered_at.is_none())
        .collect()
}

/// Finds a standalone decision page record by its `id`.
pub fn find(config: &Path, id: &str) -> Result<DecisionPageRecord, String> {
    check_id(id)?;
    read_records_strict(config)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| "指定された判断ページが見つかりません".to_owned())
}

/// Keeps all unanswered records and at most `MAX_ANSWERED_RECORDS` most recently answered records, preserving order.
fn prune_answered(pages: &mut Vec<DecisionPageRecord>) {
    let mut answered: Vec<(u64, usize)> = pages
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.answered_at.map(|ts| (ts, i)))
        .collect();
    if answered.len() <= MAX_ANSWERED_RECORDS {
        return;
    }
    answered.sort_unstable_by(|a, b| b.cmp(a));
    let mut keep = vec![false; pages.len()];
    for (i, p) in pages.iter().enumerate() {
        if p.answered_at.is_none() {
            keep[i] = true;
        }
    }
    for &(_, i) in answered.iter().take(MAX_ANSWERED_RECORDS) {
        keep[i] = true;
    }
    let mut idx = 0;
    pages.retain(|_| {
        let k = keep[idx];
        idx += 1;
        k
    });
}

/// Records a standalone decision page with an explicit `id` and timestamp `at`.
#[allow(clippy::too_many_arguments)]
pub fn record_at(
    config: &Path,
    id: String,
    environment: &str,
    terminal: &str,
    worktree: &str,
    file: &str,
    title: &str,
    at: u64,
) -> Result<DecisionPageRecord, String> {
    check_id(&id)?;
    check_environment(environment)?;
    check_terminal_handle(terminal)?;
    check_worktree_and_file(worktree, file)?;
    let record = DecisionPageRecord {
        id,
        environment: environment.to_owned(),
        terminal: terminal.to_owned(),
        worktree: worktree.to_owned(),
        file: file.to_owned(),
        title: title.to_owned(),
        at,
        answered_at: None,
    };
    let _held = DECISION_PAGES
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let mut pages = read_records_strict(config)?;
    pages.push(record.clone());
    prune_answered(&mut pages);
    let text =
        serde_json::to_string_pretty(&DecisionPagesFile { pages }).map_err(|e| e.to_string())?;
    accounts::write_atomic(config, DECISION_PAGES_FILE, &text)?;
    Ok(record)
}

/// Records a new standalone decision page in `decision-pages.json` and returns its record.
pub fn record(
    config: &Path,
    environment: &str,
    terminal: &str,
    worktree: &str,
    file: &str,
    title: &str,
) -> Result<DecisionPageRecord, String> {
    let id = generate_id()?;
    record_at(
        config,
        id,
        environment,
        terminal,
        worktree,
        file,
        title,
        formation::now_ms(),
    )
}

/// Marks the standalone decision page `id` as answered at `answered_at`.
/// Refuses if the record does not exist or has already been answered.
pub fn mark_answered(config: &Path, id: &str, answered_at: u64) -> Result<(), String> {
    check_id(id)?;
    let _held = DECISION_PAGES
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let mut pages = read_records_strict(config)?;
    let Some(page) = pages.iter_mut().find(|p| p.id == id) else {
        return Err("指定された判断ページが見つかりません".to_owned());
    };
    if page.answered_at.is_some() {
        return Err("この判断ページには、もう答えています".to_owned());
    }
    page.answered_at = Some(answered_at);
    prune_answered(&mut pages);
    let text =
        serde_json::to_string_pretty(&DecisionPagesFile { pages }).map_err(|e| e.to_string())?;
    accounts::write_atomic(config, DECISION_PAGES_FILE, &text)
}

// ---- reading a standalone page and its images ----

/// Reads and validates a standalone decision page file against `allowed`.
/// When `resolve` is false, only the cards and structure are checked (no evidence files/git are read).
pub fn read_standalone_with(
    worktree: &str,
    file: &str,
    allowed: &Allowed,
    resolve: bool,
) -> Result<DecisionPage, String> {
    check_worktree_and_file(worktree, file)?;
    let loaded = if resolve {
        formation_page::load(file, worktree, allowed)
    } else {
        formation_page::load_input(file, worktree, allowed)
    };
    loaded.map_err(|v| formation_page::violations_text(&v))
}

/// Reads and validates a standalone decision page file on this PC (`dpage.read` on a remote PC, and local reads on this Mac).
pub fn read_standalone_here(
    worktree: &str,
    file: &str,
    resolve: bool,
) -> Result<DecisionPage, String> {
    check_worktree_and_file(worktree, file)?;
    let allowed = formation_page::allowed_here().map_err(|r| formation::refusal_text(&r))?;
    read_standalone_with(worktree, file, &allowed, resolve)
}

/// Reads and prepares an image referenced by a standalone decision page against `allowed`.
pub fn image_standalone_with(
    worktree: &str,
    file: &str,
    root: &str,
    path: &str,
    allowed: &Allowed,
) -> Result<Arc<formation_image::Prepared>, String> {
    let loaded = read_standalone_with(worktree, file, allowed, false)?;
    let dir = loaded
        .roots
        .get(root)
        .ok_or_else(|| format!("roots にない名前です: {root}"))?;
    formation_image::file(Path::new(dir), path)
}

/// Reads and prepares an image referenced by a standalone decision page on this PC (`dpage.image` on a remote PC, and local reads on this Mac).
pub fn image_standalone_here(
    worktree: &str,
    file: &str,
    root: &str,
    path: &str,
) -> Result<Arc<formation_image::Prepared>, String> {
    check_worktree_and_file(worktree, file)?;
    let allowed = formation_page::allowed_here().map_err(|r| formation::refusal_text(&r))?;
    image_standalone_with(worktree, file, root, path, &allowed)
}

/// Reads a standalone decision page for a recorded `DecisionPageRecord`, locally or over `dpage.read` for a pinned saved environment.
pub(crate) async fn read_record(
    config: &Path,
    record: &DecisionPageRecord,
    resolve: bool,
) -> Result<DecisionPage, String> {
    if record.environment == LOCAL {
        let (worktree, file) = (record.worktree.clone(), record.file.clone());
        return orca::blocking(move || read_standalone_here(&worktree, &file, resolve)).await?;
    }
    check_pinned(config, &record.environment)?;
    let config = config.to_path_buf();
    let environment = record.environment.clone();
    let worktree = record.worktree.clone();
    let file = record.file.clone();
    tokio::time::timeout(formation::PC_RECORD_WAIT, async {
        let mut client = formation_remote::connect_pinned_within(
            &config,
            &environment,
            formation_server::HANDSHAKE_DEADLINE,
        )
        .await?;
        client.dpage_read(&worktree, &file, !resolve).await
    })
    .await
    .unwrap_or_else(|_| Err("時間内に答えませんでした".to_owned()))
}

// ---- Tauri commands ----

/// Validates, reads the title of, and records a standalone decision page opened from an Orca terminal via MCP (A-55).
#[tauri::command]
pub async fn decision_page_open(
    app: tauri::AppHandle,
    worktree: String,
    file: String,
    terminal: String,
    environment: Option<String>,
) -> Result<DecisionPageRecord, String> {
    let dir = config_dir(&app)?;
    let env = match environment.as_deref().filter(|s| !s.is_empty()) {
        None | Some(LOCAL) => LOCAL.to_owned(),
        Some(name) => name.to_owned(),
    };
    check_environment(&env)?;
    check_terminal_handle(&terminal)?;
    check_worktree_and_file(&worktree, &file)?;

    let page = if env == LOCAL {
        let (wt, fp) = (worktree.clone(), file.clone());
        orca::blocking(move || read_standalone_here(&wt, &fp, false)).await??
    } else {
        check_pinned(&dir, &env)?;
        let (config, environment, wt, fp) =
            (dir.clone(), env.clone(), worktree.clone(), file.clone());
        tokio::time::timeout(formation::PC_RECORD_WAIT, async {
            let mut client = formation_remote::connect_pinned_within(
                &config,
                &environment,
                formation_server::HANDSHAKE_DEADLINE,
            )
            .await?;
            client.dpage_read(&wt, &fp, true).await
        })
        .await
        .unwrap_or_else(|_| Err("時間内に答えませんでした".to_owned()))?
    };

    let title = page.title;
    orca::blocking(move || record(&dir, &env, &terminal, &worktree, &file, &title)).await?
}

/// Returns the unanswered standalone decision pages recorded in `decision-pages.json` (A-55).
#[tauri::command]
pub async fn decision_pages_list(app: tauri::AppHandle) -> Result<Vec<DecisionPageRecord>, String> {
    let dir = config_dir(&app)?;
    orca::blocking(move || pending(&dir)).await
}

/// Reads the standalone decision page `id`, checking boundaries and resolving its evidence (A-55).
#[tauri::command]
pub async fn decision_page_read(app: tauri::AppHandle, id: String) -> Result<DecisionPage, String> {
    let dir = config_dir(&app)?;
    let record = {
        let (dir, id) = (dir.clone(), id.clone());
        orca::blocking(move || find(&dir, &id)).await??
    };
    read_record(&dir, &record, true).await
}

/// Reads an image of the standalone decision page `id` as a `data:` URI (A-55).
#[tauri::command]
pub async fn decision_page_image(
    app: tauri::AppHandle,
    id: String,
    root: String,
    path: String,
) -> Result<String, String> {
    let dir = config_dir(&app)?;
    let record = {
        let (dir, id) = (dir.clone(), id.clone());
        orca::blocking(move || find(&dir, &id)).await??
    };
    if record.environment == LOCAL {
        return orca::blocking(move || {
            let image = image_standalone_here(&record.worktree, &record.file, &root, &path)?;
            Ok(formation_image::data_uri(image.mime, &image.bytes))
        })
        .await?;
    }
    check_pinned(&dir, &record.environment)?;
    tokio::time::timeout(formation::PC_RECORD_WAIT, async {
        let mut client = formation_remote::connect_pinned_within(
            &dir,
            &record.environment,
            formation_server::HANDSHAKE_DEADLINE,
        )
        .await?;
        client
            .dpage_image(&record.worktree, &record.file, &root, &path)
            .await
    })
    .await
    .unwrap_or_else(|_| Err("時間内に答えませんでした".to_owned()))
}

/// Sends the owner's reply to the calling terminal of the standalone decision page `id` and marks `answered_at` in `decision-pages.json` (A-55).
#[tauri::command]
pub async fn decision_page_answer(
    app: tauri::AppHandle,
    id: String,
    answers: Vec<PageAnswer>,
    verdict: Option<PageVerdict>,
    revision: String,
) -> Result<(), String> {
    let dir = config_dir(&app)?;
    formation_reply::answer_standalone(&dir, &id, &answers, verdict, &revision).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-dpages-{label}-{}-{}",
            std::process::id(),
            formation::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_sample_page(worktree: &Path, name: &str) -> std::path::PathBuf {
        let file = worktree.join(name);
        let page = json!({
            "schema_version": 1,
            "page_kind": "pr-code-review",
            "subject": "code",
            "context_label": "レビューの確認",
            "title": "検索の修正レビュー",
            "what": "空の検索語での全件読み込みを防ぎます。",
            "roots": {
                "repo": worktree.to_str().unwrap()
            },
            "pr": { "url": "https://github.com/example/repo/pull/12" },
            "must_fix": [
                {
                    "kind": "post-candidate",
                    "number": "MF-1",
                    "title": "空の検索語",
                    "summary": "空の検索語で全件を読み込みます。",
                    "recommendation": "post",
                    "recommendation_reason": "本番で負荷が高くなります。",
                    "blocks": [
                        { "type": "literal", "text": "空のときは検索しないでください。" }
                    ]
                }
            ],
            "recommendations": []
        });
        std::fs::write(&file, serde_json::to_string_pretty(&page).unwrap()).unwrap();
        file
    }

    #[test]
    fn record_list_find_and_mark_answered_round_trip() {
        let config = temp_dir("roundtrip");
        assert!(pending(&config).is_empty());

        let r1 = record_at(
            &config,
            "page-1".into(),
            LOCAL,
            "term_abc",
            "/tmp/wt1",
            "/tmp/wt1/page.json",
            "最初のレビュー",
            1000,
        )
        .unwrap();
        let r2 = record_at(
            &config,
            "page-2".into(),
            "remote-pc",
            "term_def",
            "/tmp/wt2",
            "/tmp/wt2/page.json",
            "次のレビュー",
            2000,
        )
        .unwrap();

        assert_eq!(pending(&config), vec![r1.clone(), r2.clone()]);
        assert_eq!(find(&config, "page-1").unwrap(), r1);

        mark_answered(&config, "page-1", 1500).unwrap();
        assert_eq!(pending(&config), vec![r2.clone()]);
        assert_eq!(find(&config, "page-1").unwrap().answered_at, Some(1500));

        // Double mark_answered is refused.
        let err = mark_answered(&config, "page-1", 1600).unwrap_err();
        assert!(err.contains("もう答えています"), "unexpected err: {err}");

        // Missing id is refused.
        assert!(find(&config, "missing").is_err());
        assert!(mark_answered(&config, "missing", 1700).is_err());

        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn corrupt_decision_pages_json_is_not_overwritten() {
        let config = temp_dir("corrupt");
        let path = config.join(DECISION_PAGES_FILE);
        std::fs::write(&path, "{not valid json").unwrap();

        // Lenient read returns empty.
        assert!(pending(&config).is_empty());
        // Write refuses and preserves the file.
        assert!(record_at(
            &config,
            "page-1".into(),
            LOCAL,
            "term_abc",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "題",
            1000,
        )
        .is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not valid json");

        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn read_standalone_accepts_file_inside_boundary_and_refuses_outside_or_symlink_escape() {
        let root = temp_dir("boundary");
        let worktree = root.join("wt");
        let outside = root.join("outside");
        std::fs::create_dir_all(&worktree).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let inside_file = write_sample_page(&worktree, "page.json");
        let outside_file = write_sample_page(&outside, "secret.json");

        let allowed = Allowed::new([&worktree]);

        // Inside boundary succeeds.
        let page = read_standalone_with(
            worktree.to_str().unwrap(),
            inside_file.to_str().unwrap(),
            &allowed,
            true,
        )
        .unwrap();
        assert_eq!(page.title, "検索の修正レビュー");

        // Outside boundary is refused.
        assert!(read_standalone_with(
            worktree.to_str().unwrap(),
            outside_file.to_str().unwrap(),
            &allowed,
            true,
        )
        .is_err());

        // `..` traversal is refused.
        let dotdot = format!("{}/../outside/secret.json", worktree.display());
        assert!(read_standalone_with(worktree.to_str().unwrap(), &dotdot, &allowed, true).is_err());

        // Relative path is refused.
        assert!(
            read_standalone_with(worktree.to_str().unwrap(), "page.json", &allowed, true).is_err()
        );

        // Symlink inside worktree pointing outside is refused.
        #[cfg(unix)]
        {
            let link = worktree.join("escape.json");
            std::os::unix::fs::symlink(&outside_file, &link).unwrap();
            assert!(read_standalone_with(
                worktree.to_str().unwrap(),
                link.to_str().unwrap(),
                &allowed,
                true,
            )
            .is_err());
        }

        // `.env` file inside worktree is refused.
        let env_file = write_sample_page(&worktree, ".env.json");
        assert!(read_standalone_with(
            worktree.to_str().unwrap(),
            env_file.to_str().unwrap(),
            &allowed,
            true,
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unpinned_saved_environment_is_refused() {
        let config = temp_dir("unpinned");
        assert!(check_pinned(&config, LOCAL).is_ok());

        let err = check_pinned(&config, "remote-pc").unwrap_err();
        assert!(err.contains("許可していません"), "unexpected err: {err}");

        // After pinning, check_pinned succeeds.
        formation_remote::set_pin(
            &config,
            "remote-pc",
            formation_remote::Pin {
                key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".into(),
                version: "0.1.0".into(),
            },
        )
        .unwrap();
        assert!(check_pinned(&config, "remote-pc").is_ok());

        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn check_terminal_handle_and_environment_rules() {
        assert!(check_terminal_handle("term_1").is_ok());
        assert!(check_terminal_handle("term_abc-123_XYZ").is_ok());
        for bad in [
            "",
            "term_",
            "run_abc",
            "-term_abc",
            "term_a b",
            "term_a/b",
            &format!("term_{}", "a".repeat(60)),
        ] {
            let err = check_terminal_handle(bad).unwrap_err();
            assert!(!err.contains(bad) || bad.is_empty(), "{bad}: {err}");
        }

        assert!(check_environment(LOCAL).is_ok());
        assert!(check_environment("Studio").is_ok());
        assert!(check_environment("").is_err());
        assert!(check_environment("  ").is_err());
        assert!(check_environment("a\nb").is_err());
        let ssh_err = check_environment("ssh:lab").unwrap_err();
        assert!(ssh_err.contains("SSH"), "{ssh_err}");
    }

    #[test]
    fn open_push_and_fields_build_expected_shapes() {
        let push = open_push("/w/app", "/w/app/page.json", "term_1").unwrap();
        assert_eq!(push.method, "decision_page.open");
        assert_eq!(
            push.params,
            json!({
                "worktree": "/w/app",
                "file": "/w/app/page.json",
                "terminal": "term_1"
            })
        );
        let fields = open_fields("/w/app", "/w/app/page.json", "term_1").unwrap();
        assert_eq!(
            fields,
            Fields::from([
                ("worktree".to_owned(), "/w/app".to_owned()),
                ("file".to_owned(), "/w/app/page.json".to_owned()),
                ("terminal".to_owned(), "term_1".to_owned()),
            ])
        );
        // Invalid inputs are refused before sending.
        assert!(open_push("rel/wt", "/w/app/page.json", "term_1").is_err());
        assert!(open_push("/w/app", "page.json", "term_1").is_err());
        assert!(open_push("/w/app", "/w/app/../secret.json", "term_1").is_err());
        assert!(open_push("/w/app", "/w/app/page.json", "bad_1").is_err());
    }

    #[test]
    fn record_at_refuses_ssh_environment_and_non_term_handle() {
        let config = temp_dir("record-validate");
        let ssh_err = record_at(
            &config,
            "page-ssh".into(),
            "ssh:lab",
            "term_abc",
            "/tmp/wt",
            "/tmp/wt/page.json",
            "題",
            1000,
        )
        .unwrap_err();
        assert!(ssh_err.contains("SSH"), "{ssh_err}");

        for bad_term in ["", "term_", "run_abc", "-term_abc", "term_a b"] {
            assert!(
                record_at(
                    &config,
                    "page-bad-term".into(),
                    LOCAL,
                    bad_term,
                    "/tmp/wt",
                    "/tmp/wt/page.json",
                    "題",
                    1000,
                )
                .is_err(),
                "expected error for terminal {bad_term:?}"
            );
        }

        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn prune_keeps_all_unanswered_and_caps_answered_to_most_recent() {
        let config = temp_dir("prune");
        let mut initial = Vec::new();
        for i in 0..3 {
            initial.push(DecisionPageRecord {
                id: format!("pending-{i}"),
                environment: LOCAL.into(),
                terminal: "term_abc".into(),
                worktree: "/tmp/wt".into(),
                file: "/tmp/wt/p.json".into(),
                title: format!("未回答 {i}"),
                at: 100 + i as u64,
                answered_at: None,
            });
        }
        for i in 0..(MAX_ANSWERED_RECORDS + 5) {
            initial.push(DecisionPageRecord {
                id: format!("done-{i}"),
                environment: LOCAL.into(),
                terminal: "term_abc".into(),
                worktree: "/tmp/wt".into(),
                file: "/tmp/wt/p.json".into(),
                title: format!("回答済 {i}"),
                at: 1000 + i as u64,
                answered_at: Some(2000 + i as u64),
            });
        }
        let text = serde_json::to_string_pretty(&DecisionPagesFile { pages: initial }).unwrap();
        accounts::write_atomic(&config, DECISION_PAGES_FILE, &text).unwrap();

        // `record_at` triggers pruning: all 4 unanswered stay, oldest 5 answered are dropped.
        record_at(
            &config,
            "pending-new".into(),
            LOCAL,
            "term_abc",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "新規未回答",
            5000,
        )
        .unwrap();
        let after_record = read_records(&config);
        assert_eq!(after_record.len(), 4 + MAX_ANSWERED_RECORDS);
        assert_eq!(
            after_record
                .iter()
                .filter(|r| r.answered_at.is_none())
                .count(),
            4
        );
        for old in 0..5 {
            assert!(!after_record.iter().any(|r| r.id == format!("done-{old}")));
        }
        assert!(after_record.iter().any(|r| r.id == "done-5"));
        assert!(after_record
            .iter()
            .any(|r| r.id == format!("done-{}", MAX_ANSWERED_RECORDS + 4)));

        // `mark_answered` triggers pruning too: marking `pending-0` answered drops `done-5`.
        mark_answered(&config, "pending-0", 9000).unwrap();
        let after_answer = read_records(&config);
        assert_eq!(after_answer.len(), 3 + MAX_ANSWERED_RECORDS);
        assert!(!after_answer.iter().any(|r| r.id == "done-5"));
        assert!(after_answer.iter().any(|r| r.id == "pending-0"));
        assert_eq!(pending(&config).len(), 3);

        let _ = std::fs::remove_dir_all(&config);
    }
}
