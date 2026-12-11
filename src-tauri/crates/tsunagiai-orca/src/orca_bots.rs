//! The Orca bots that the app made or gave an image to (A-64): listed, made and given an image over the pairing connection to this Mac's Orca.
//! Not over the CLI's route: Orca refuses `bots.create` from a caller that names itself `caller.orca-cli.v1`, and this connection does not (#2526).
//! The files of a bot are Orca's: the one thing written under `~/.orca/bots/` is the first line of `SOUL.md` (the role), as Orca's `--purpose` does, because `bots.create` takes no role.
//! A PC of a saved environment makes its bot in its own Orca: its `tsunagiai-mcp` pushes `bot.create`, the app asks that PC's Orca over the environment's pairing and writes nothing on this Mac, and the PC writes the role into its own `SOUL.md` (`made_on_pc`).

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(test)]
use ts_rs::TS;

use crate::formation_server::PushRequest;
use crate::orca_link::{connect_environment, reason_of, WsLink};
use crate::orca_pairing::connect_local;

const RECORD_FILE: &str = "tsunagiai-bots.json";
const SOUL_FILE: &str = "SOUL.md";
const LOG_SOURCE: &str = "orca-bots";
/// The method of the push that a PC's `tsunagiai-mcp` gives the app to make a bot in that PC's own Orca (A-64).
pub const PUSH_METHOD: &str = "bot.create";
const UNREADABLE_REQUEST: &str = "ボットを作る依頼の形式が正しくありません";
const NAME_MAX: usize = 40;
const PURPOSE_MAX: usize = 500;
const ID_MAX: usize = 128;
const PNG_MAX: usize = 2 * 1024 * 1024;
const PNG_SIDE: u32 = 512;
const RECORD_MAX: usize = 200;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
const DATA_URL: &str = "data:image/png;base64,";
/// The name of the change that tells the development screen to read the list of bots again (`screen_bridge::RULES.changes`).
pub const BOTS_CHANGE: &str = "bots";

/// Read and rewrite of the record take turns.
static RECORD_LOCK: Mutex<()> = Mutex::new(());

/// `avatar` is a `data:image/png;base64,…` URL when Orca's answer carried the image.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBot {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
}

pub(crate) fn check_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let length = name.chars().count();
    if length == 0 || length > NAME_MAX {
        return Err(format!(
            "ボットの名前は 1 から {NAME_MAX} 文字にしてください"
        ));
    }
    if name.chars().any(char::is_control) {
        return Err("ボットの名前に制御文字は使えません".into());
    }
    Ok(name.to_owned())
}

pub(crate) fn check_purpose(purpose: &str) -> Result<String, String> {
    let purpose = purpose.trim();
    if purpose.chars().count() > PURPOSE_MAX {
        return Err(format!(
            "ボットの役割は {PURPOSE_MAX} 文字までにしてください"
        ));
    }
    if purpose.chars().any(|c| c.is_control() && c != '\n') {
        return Err("ボットの役割に制御文字は使えません".into());
    }
    Ok(purpose.to_owned())
}

fn check_bot_id(id: &str) -> Result<String, String> {
    if id.is_empty() || id.chars().count() > ID_MAX || id.chars().any(char::is_control) {
        return Err("ボットの id が正しくありません".into());
    }
    Ok(id.to_owned())
}

/// The decoded bytes of a base64 PNG of `PNG_SIDE` by `PNG_SIDE` pixels, up to `PNG_MAX` bytes.
fn check_png(base64: &str) -> Result<Vec<u8>, String> {
    if base64.len() > PNG_MAX / 3 * 4 + 8 {
        return Err("画像が大きすぎます".into());
    }
    let bytes = STANDARD
        .decode(base64.trim())
        .map_err(|_| "画像が PNG ではありません".to_owned())?;
    if bytes.len() > PNG_MAX {
        return Err("画像が大きすぎます".into());
    }
    let dimensions = png_dimensions(&bytes).ok_or("画像が PNG ではありません")?;
    if dimensions != (PNG_SIDE, PNG_SIDE) {
        return Err(format!("画像は {PNG_SIDE}×{PNG_SIDE} にしてください"));
    }
    Ok(bytes)
}

/// The width and the height of the IHDR chunk, which a PNG holds right after its signature.
fn png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || bytes[..8] != PNG_SIGNATURE || bytes[12..16] != *b"IHDR" {
        return None;
    }
    let side =
        |at: usize| u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    Some((side(16), side(20)))
}

/// `bots.create` answers the bot at one of these places.
fn created_id(answer: &Value) -> Option<String> {
    ["/bot/id", "/id", "/result/bot/id"]
        .iter()
        .find_map(|at| answer.pointer(at).and_then(Value::as_str))
        .map(str::to_owned)
}

/// The folder of the bot under `~/.orca/bots/`, which `bots.create` answers beside the id.
fn created_folder(answer: &Value) -> Option<String> {
    ["/bot/folder", "/folder", "/result/bot/folder"]
        .iter()
        .find_map(|at| answer.pointer(at).and_then(Value::as_str))
        .map(str::to_owned)
}

/// A name of one folder: Orca's answer is not trusted to stay inside `~/.orca/bots/`.
fn check_folder(folder: &str) -> Result<&str, String> {
    let bad = folder.is_empty()
        || folder.starts_with('.')
        || folder.contains("..")
        || folder.contains(['/', '\\'])
        || folder.chars().any(char::is_control);
    if bad {
        return Err("Orca の答えのフォルダ名が正しくありません".into());
    }
    Ok(folder)
}

/// `existing` with the role as its first line (the role on one line), the rest kept as it is.
fn with_role(existing: &str, role: &str) -> String {
    let line = role
        .lines()
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if existing.is_empty() {
        format!("{line}\n")
    } else {
        format!("{line}\n{existing}")
    }
}

fn bot_dir_in(home: &Path, folder: &str) -> Result<PathBuf, String> {
    Ok(home.join(".orca").join("bots").join(check_folder(folder)?))
}

/// Never makes the folder: a bot whose folder is not there is not the one that was made.
fn write_role_in(home: &Path, folder: &str, role: &str) -> Result<(), String> {
    let dir = bot_dir_in(home, folder)?;
    if !dir.is_dir() {
        return Err("ボットのフォルダがありません".into());
    }
    let existing = match std::fs::read_to_string(dir.join(SOUL_FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("{SOUL_FILE} を読めません: {e}")),
    };
    tsunagiai_core::fs::write_atomic(&dir, SOUL_FILE, &with_role(&existing, role))
}

/// A role that is empty writes nothing.
fn write_role(home: Option<&Path>, folder: Option<&str>, role: &str) -> Result<(), String> {
    if role.is_empty() {
        return Ok(());
    }
    match (home, folder) {
        (Some(home), Some(folder)) => write_role_in(home, folder, role),
        (None, _) => Err("ホームフォルダが分かりません".to_owned()),
        (_, None) => Err("Orca の答えにボットのフォルダがありません".to_owned()),
    }
}

fn log_warn(config: &Path, message: &str) {
    let _ = crate::app_log::write(config, crate::app_log::LogLevel::Warn, LOG_SOURCE, message);
}

/// The bot exists once Orca answered, so a failure here is logged and never returned: the screen would let the owner make the same bot again.
fn after_create(config: &Path, home: Option<&Path>, id: &str, folder: Option<&str>, role: &str) {
    if let Err(e) = record_in(config, id) {
        log_warn(config, &format!("ボットの id を記録できませんでした: {e}"));
    }
    if let Err(e) = write_role(home, folder, role) {
        log_warn(
            config,
            &format!("ボットの役割を {SOUL_FILE} に書けませんでした: {e}"),
        );
    }
}

fn created_name(answer: &Value) -> Option<String> {
    ["/bot/name", "/name"]
        .iter()
        .find_map(|at| answer.pointer(at).and_then(Value::as_str))
        .map(str::to_owned)
}

/// The id and the name of each row of `bots.list`, a row with no id left out.
fn listed(answer: &Value) -> Vec<(String, String)> {
    let rows = answer
        .as_array()
        .or_else(|| answer["bots"].as_array())
        .or_else(|| answer.pointer("/result/bots").and_then(Value::as_array));
    rows.into_iter()
        .flatten()
        .filter_map(|row| {
            let id = row["id"].as_str()?;
            let name = row["name"].as_str().unwrap_or(id);
            Some((id.to_owned(), name.to_owned()))
        })
        .collect()
}

/// The image of `bots.avatar.read` as a data URL, whichever of the usual fields holds it; a value that is no PNG is dropped.
fn avatar_of(answer: &Value) -> Option<String> {
    let text = answer.as_str().or_else(|| {
        ["dataUrl", "png", "data", "avatar"]
            .iter()
            .find_map(|key| answer[key].as_str())
    })?;
    let base64 = text.strip_prefix(DATA_URL).unwrap_or(text);
    check_png_signature(base64).then(|| format!("{DATA_URL}{base64}"))
}

fn check_png_signature(base64: &str) -> bool {
    base64.len() <= PNG_MAX / 3 * 4 + 8
        && STANDARD
            .decode(base64)
            .is_ok_and(|bytes| bytes.starts_with(&PNG_SIGNATURE))
}

fn parse_record(text: &str) -> Vec<String> {
    serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|value| {
            value["botIds"].as_array().map(|ids| {
                ids.iter()
                    .filter_map(|id| id.as_str().map(str::to_owned))
                    .collect()
            })
        })
        .unwrap_or_default()
}

/// `ids` with `id` last, once; the oldest are dropped past `RECORD_MAX`.
fn with_id(mut ids: Vec<String>, id: &str) -> Vec<String> {
    ids.retain(|known| known != id);
    ids.push(id.to_owned());
    let over = ids.len().saturating_sub(RECORD_MAX);
    ids.drain(..over);
    ids
}

fn read_record_in(config: &Path) -> Vec<String> {
    let _turn = RECORD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::read_to_string(config.join(RECORD_FILE))
        .map(|text| parse_record(&text))
        .unwrap_or_default()
}

fn record_in(config: &Path, id: &str) -> Result<(), String> {
    let _turn = RECORD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let ids = std::fs::read_to_string(config.join(RECORD_FILE))
        .map(|text| parse_record(&text))
        .unwrap_or_default();
    let text = json!({ "botIds": with_id(ids, id) }).to_string();
    tsunagiai_core::fs::write_atomic(config, RECORD_FILE, &text)
}

/// The listed bots that the record names, in the order of the list.
fn recorded(listed: Vec<(String, String)>, record: &[String]) -> Vec<(String, String)> {
    listed
        .into_iter()
        .filter(|(id, _)| record.contains(id))
        .collect()
}

async fn open() -> Result<WsLink, String> {
    connect_local().await
}

async fn ask(link: &mut WsLink, method: &str, params: Value) -> Result<Value, String> {
    link.request(method, params).await.map_err(reason_of)
}

async fn avatar_read(link: &mut WsLink, id: &str) -> Option<String> {
    let answer = ask(link, "bots.avatar.read", json!({ "botId": id }))
        .await
        .ok()?;
    avatar_of(&answer)
}

fn config_of(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    crate::auth::config_dir(app)
}

/// Only the bots that the app made or gave an image to; with none recorded Orca is not asked.
#[tauri::command]
pub async fn orca_bots_list(app: tauri::AppHandle) -> Result<Vec<OrcaBot>, String> {
    let config = config_of(&app)?;
    let record = tokio::task::spawn_blocking(move || read_record_in(&config))
        .await
        .map_err(|e| e.to_string())?;
    if record.is_empty() {
        return Ok(Vec::new());
    }
    let mut link = open().await?;
    let answer = ask(&mut link, "bots.list", json!({})).await?;
    let mut bots = Vec::new();
    for (id, name) in recorded(listed(&answer), &record) {
        let avatar = avatar_read(&mut link, &id).await;
        bots.push(OrcaBot { id, name, avatar });
    }
    Ok(bots)
}

/// The bot that `create_in` made, with the absolute path of its folder when Orca's answer named one.
pub struct Created {
    pub bot: OrcaBot,
    pub folder: Option<PathBuf>,
}

/// Never run twice: each run makes a bot.
async fn create_in(
    config: &Path,
    home: Option<&Path>,
    name: &str,
    purpose: &str,
) -> Result<Created, String> {
    let name = check_name(name)?;
    let purpose = check_purpose(purpose)?;
    let config = config.to_path_buf();
    let mut link = open().await?;
    let answer = ask(&mut link, "bots.create", json!({ "name": name })).await?;
    let id = created_id(&answer).ok_or("Orca の答えにボットの id がありません")?;
    let folder = created_folder(&answer);
    let folder_path = folder_path_of(home, folder.as_deref());
    let home = home.map(Path::to_path_buf);
    let (record_id, log_config) = (id.clone(), config.clone());
    let after = tokio::task::spawn_blocking(move || {
        after_create(
            &config,
            home.as_deref(),
            &record_id,
            folder.as_deref(),
            &purpose,
        );
    })
    .await;
    if let Err(e) = after {
        log_warn(
            &log_config,
            &format!("ボットの後始末が終わりませんでした: {e}"),
        );
    }
    Ok(Created {
        bot: OrcaBot {
            id,
            name: created_name(&answer).unwrap_or(name),
            avatar: None,
        },
        folder: folder_path,
    })
}

/// The folder of the bot under `~/.orca/bots/`; none when Orca named none or the name is not one plain name.
fn folder_path_of(home: Option<&Path>, folder: Option<&str>) -> Option<PathBuf> {
    bot_dir_in(home?, folder?).ok()
}

/// What `bot_create` of tsunagiai-mcp answers: `folder` is null when Orca's answer had no folder name.
fn created_json(created: &Created) -> String {
    json!({
        "id": created.bot.id,
        "name": created.bot.name,
        "folder": created.folder.as_ref().map(|path| path.to_string_lossy()),
    })
    .to_string()
}

/// What a PC of a saved environment gives the app to make a bot in its own Orca. The environment is not in it: the app knows it from the connection a push came through.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateParams {
    pub name: String,
    #[serde(default)]
    pub role: String,
}

impl CreateParams {
    /// Both values checked and trimmed, before anything is sent or asked of Orca.
    pub fn checked(&self) -> Result<Self, String> {
        Ok(Self {
            name: check_name(&self.name)?,
            role: check_purpose(&self.role)?,
        })
    }

    pub fn to_push(&self) -> Result<PushRequest, String> {
        Ok(PushRequest {
            method: PUSH_METHOD.into(),
            params: serde_json::to_value(self.checked()?).map_err(|e| e.to_string())?,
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

/// The answer of a push: `folderName` is null when Orca named no folder or a name that is not one plain name.
fn pushed_answer(answer: &Value, name: &str) -> Result<Value, String> {
    let id = created_id(answer).ok_or("Orca の答えにボットの id がありません")?;
    let folder = created_folder(answer).filter(|folder| check_folder(folder).is_ok());
    Ok(json!({
        "id": id,
        "name": created_name(answer).unwrap_or_else(|| name.to_owned()),
        "folderName": folder,
    }))
}

/// Makes the bot in the Orca of `environment` (the one of the connection of the push), and writes nothing on this Mac: the role is written by the PC. `params` is `CreateParams::checked`. Never run twice: each run makes a bot.
pub async fn create_on(environment: String, params: &CreateParams) -> Result<Value, String> {
    let mut link = connect_environment(environment).await?;
    let answer = ask(&mut link, "bots.create", json!({ "name": params.name })).await?;
    pushed_answer(&answer, &params.name)
}

/// `pushed` is what `create_on` answered through the app. The answer is `created_json` with the folder under `home` of this PC, and the role is written there; a role that could not be written comes back as the second value for the caller to report, because the bot exists and the caller would make it twice.
pub fn made_on_pc(
    home: Option<&Path>,
    pushed: &Value,
    role: &str,
) -> Result<(String, Option<String>), String> {
    let id = pushed["id"]
        .as_str()
        .ok_or("つなぎAIの答えにボットの id がありません")?;
    let id = check_bot_id(id)?;
    let name = pushed["name"].as_str().unwrap_or(&id).to_owned();
    let folder = pushed["folderName"].as_str();
    let warning = write_role(home, folder, role)
        .err()
        .map(|e| format!("ボットの役割を {SOUL_FILE} に書けませんでした: {e}"));
    let created = Created {
        bot: OrcaBot {
            id,
            name,
            avatar: None,
        },
        folder: folder_path_of(home, folder),
    };
    Ok((created_json(&created), warning))
}

pub fn create_failed(reason: &str) -> String {
    format!("つなぎAIにボットの作成を頼めませんでした: {reason}。この PC には何も作っていません")
}

/// Never run twice: each run makes a bot.
#[tauri::command]
pub async fn orca_bot_create(
    app: tauri::AppHandle,
    name: String,
    purpose: String,
) -> Result<OrcaBot, String> {
    let config = config_of(&app)?;
    create_in(&config, dirs::home_dir().as_deref(), &name, &purpose)
        .await
        .map(|created| created.bot)
}

/// `bot_create` of tsunagiai-mcp (A-64): the answer is the JSON of `created_json`, and the open development screen reads its list again.
pub async fn create_for_mcp(
    app: &tauri::AppHandle,
    name: &str,
    role: &str,
) -> Result<String, String> {
    let config = config_of(app)?;
    let created = create_in(&config, dirs::home_dir().as_deref(), name, role).await?;
    crate::screen_bridge::notify_changed(app, BOTS_CHANGE);
    Ok(created_json(&created))
}

/// `png` is the base64 of a 512×512 PNG.
#[tauri::command]
pub async fn orca_bot_avatar_upload(
    app: tauri::AppHandle,
    bot_id: String,
    png: String,
) -> Result<OrcaBot, String> {
    let id = check_bot_id(&bot_id)?;
    check_png(&png)?;
    let config = config_of(&app)?;
    let mut link = open().await?;
    ask(
        &mut link,
        "bots.avatar.upload",
        json!({ "botId": id, "png": png.trim() }),
    )
    .await?;
    let record_id = id.clone();
    tokio::task::spawn_blocking(move || record_in(&config, &record_id))
        .await
        .map_err(|e| e.to_string())??;
    let name = ask(&mut link, "bots.list", json!({}))
        .await
        .ok()
        .and_then(|answer| listed(&answer).into_iter().find(|(known, _)| *known == id))
        .map_or_else(|| id.clone(), |(_, name)| name);
    Ok(OrcaBot {
        id,
        name,
        avatar: Some(format!("{DATA_URL}{}", png.trim())),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes
    }

    fn encoded(bytes: &[u8]) -> String {
        STANDARD.encode(bytes)
    }

    #[test]
    fn a_name_is_trimmed_and_kept_between_one_and_forty_characters() {
        assert_eq!(check_name("  テスト  ").unwrap(), "テスト");
        assert!(check_name("   ").is_err());
        assert!(check_name(&"あ".repeat(40)).is_ok());
        assert!(check_name(&"あ".repeat(41)).is_err());
    }

    #[test]
    fn a_name_with_a_control_character_is_refused() {
        assert!(check_name("a\nb").is_err());
        assert!(check_name("a\u{7}b").is_err());
    }

    #[test]
    fn a_purpose_may_be_empty_and_may_have_new_lines_but_no_other_control_character() {
        assert_eq!(check_purpose("").unwrap(), "");
        assert_eq!(check_purpose("一行目\n二行目").unwrap(), "一行目\n二行目");
        assert!(check_purpose("a\tb").is_err());
        assert!(check_purpose("a\u{1b}b").is_err());
    }

    #[test]
    fn a_purpose_is_kept_to_five_hundred_characters() {
        assert!(check_purpose(&"あ".repeat(500)).is_ok());
        assert!(check_purpose(&"あ".repeat(501)).is_err());
    }

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-bots-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_folder_path_is_under_the_bots_folder_and_none_without_a_plain_folder_name() {
        let home = Path::new("/Users/a");
        assert_eq!(
            folder_path_of(Some(home), Some("mail-sorter")),
            Some(PathBuf::from("/Users/a/.orca/bots/mail-sorter"))
        );
        assert_eq!(folder_path_of(Some(home), None), None);
        assert_eq!(folder_path_of(Some(home), Some("../x")), None);
        assert_eq!(folder_path_of(None, Some("b1")), None);
    }

    #[test]
    fn the_answer_of_a_made_bot_holds_the_id_the_name_and_the_folder_or_null() {
        let bot = || OrcaBot {
            id: "b1".into(),
            name: "n".into(),
            avatar: None,
        };
        let with = Created {
            bot: bot(),
            folder: Some(PathBuf::from("/Users/a/.orca/bots/f1")),
        };
        assert_eq!(
            serde_json::from_str::<Value>(&created_json(&with)).unwrap(),
            json!({"id": "b1", "name": "n", "folder": "/Users/a/.orca/bots/f1"})
        );
        let without = Created {
            bot: bot(),
            folder: None,
        };
        assert_eq!(
            serde_json::from_str::<Value>(&created_json(&without)).unwrap(),
            json!({"id": "b1", "name": "n", "folder": null})
        );
    }

    #[test]
    fn the_push_is_built_with_the_checked_values_and_read_back() {
        let params = CreateParams {
            name: " reviewer ".into(),
            role: "レビュー係".into(),
        };
        let request = params.to_push().unwrap();
        assert_eq!(request.method, "bot.create");
        assert_eq!(
            request.params,
            json!({"name": "reviewer", "role": "レビュー係"})
        );
        assert_eq!(
            CreateParams::of_push(&request).unwrap().unwrap(),
            params.checked().unwrap()
        );
        assert!(CreateParams {
            name: String::new(),
            role: String::new()
        }
        .to_push()
        .is_err());
        assert!(CreateParams {
            name: "a".into(),
            role: "a\tb".into()
        }
        .to_push()
        .is_err());
    }

    #[test]
    fn another_method_is_no_bot_push_and_unreadable_params_are_refused_without_quoting_them() {
        let other = PushRequest {
            method: "document.place".into(),
            params: json!({"name": "a"}),
        };
        assert!(CreateParams::of_push(&other).is_none());
        for params in [
            json!({"name": "秘密", "environment": "pc-b"}),
            json!({"role": "r"}),
            json!("秘密"),
        ] {
            let reason = CreateParams::of_push(&PushRequest {
                method: PUSH_METHOD.into(),
                params,
            })
            .unwrap()
            .unwrap_err();
            assert_eq!(reason, UNREADABLE_REQUEST);
        }
        let no_role = CreateParams::of_push(&PushRequest {
            method: PUSH_METHOD.into(),
            params: json!({"name": "a"}),
        })
        .unwrap()
        .unwrap();
        assert_eq!(no_role.role, "");
    }

    #[test]
    fn the_answer_of_a_push_holds_the_id_the_name_and_the_folder_name_or_null() {
        assert_eq!(
            pushed_answer(
                &json!({"bot": {"id": "b1", "name": "n2", "folder": "f1"}}),
                "n"
            )
            .unwrap(),
            json!({"id": "b1", "name": "n2", "folderName": "f1"})
        );
        assert_eq!(
            pushed_answer(&json!({"id": "b1"}), "n").unwrap(),
            json!({"id": "b1", "name": "n", "folderName": null})
        );
        assert_eq!(
            pushed_answer(&json!({"id": "b1", "folder": "../x"}), "n").unwrap()["folderName"],
            Value::Null
        );
        assert!(pushed_answer(&json!({"bot": {}}), "n").is_err());
    }

    #[test]
    fn a_bot_made_on_a_pc_answers_the_folder_of_that_pc_and_gets_its_role_there() {
        let home = temp("pc-made");
        std::fs::create_dir_all(home.join(".orca/bots/f1")).unwrap();
        let pushed = json!({"id": "b1", "name": "n", "folderName": "f1"});
        let (answer, warning) = made_on_pc(Some(&home), &pushed, "役割").unwrap();
        assert_eq!(warning, None);
        assert_eq!(
            serde_json::from_str::<Value>(&answer).unwrap(),
            json!({"id": "b1", "name": "n", "folder": home.join(".orca/bots/f1").to_string_lossy()})
        );
        assert_eq!(
            std::fs::read_to_string(home.join(".orca/bots/f1/SOUL.md")).unwrap(),
            "役割\n"
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_role_that_cannot_be_written_is_a_warning_and_the_bot_is_still_answered() {
        let home = temp("pc-warn");
        let pushed = json!({"id": "b1", "name": "n", "folderName": "gone"});
        let (answer, warning) = made_on_pc(Some(&home), &pushed, "秘密の指示").unwrap();
        assert_eq!(serde_json::from_str::<Value>(&answer).unwrap()["id"], "b1");
        let warning = warning.unwrap();
        assert!(warning.contains("SOUL.md"), "{warning}");
        assert!(!warning.contains("秘密の指示"), "{warning}");
        assert!(!home.join(".orca").exists());
        let (_, no_home) = made_on_pc(None, &pushed, "r").unwrap();
        assert!(no_home.is_some());
        let (_, no_folder) =
            made_on_pc(Some(&home), &json!({"id": "b1", "name": "n"}), "r").unwrap();
        assert!(no_folder.is_some());
        let (_, none_wanted) = made_on_pc(None, &pushed, "").unwrap();
        assert_eq!(none_wanted, None);
        assert!(made_on_pc(Some(&home), &json!({"name": "n"}), "").is_err());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_failed_push_says_nothing_was_made_on_this_pc() {
        let text = create_failed("つながりません");
        assert!(text.contains("つながりません"));
        assert!(text.ends_with("この PC には何も作っていません"));
    }

    #[test]
    fn the_role_becomes_the_first_line_and_the_rest_of_the_file_is_kept() {
        assert_eq!(with_role("", "レビュー係"), "レビュー係\n");
        assert_eq!(
            with_role("# SOUL\nbody\n", "レビュー係"),
            "レビュー係\n# SOUL\nbody\n"
        );
        assert_eq!(
            with_role("x\n", "一行目\n  二行目 \n\n"),
            "一行目 二行目\nx\n"
        );
    }

    #[test]
    fn a_folder_name_must_be_one_plain_name() {
        assert_eq!(check_folder("tsunagiai-probe"), Ok("tsunagiai-probe"));
        for bad in ["", ".hidden", "..", "a/b", "a\\b", "a..b", "a\nb", "/abs"] {
            assert!(check_folder(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_folder_is_read_from_the_places_orca_may_put_it() {
        assert_eq!(
            created_folder(&json!({"bot": {"folder": "f1"}})).as_deref(),
            Some("f1")
        );
        assert_eq!(
            created_folder(&json!({"folder": "f2"})).as_deref(),
            Some("f2")
        );
        assert_eq!(created_folder(&json!({"bot": {"id": "x"}})), None);
    }

    #[test]
    fn the_role_is_written_in_front_of_an_existing_soul_and_a_missing_one_is_made() {
        let home = temp("soul");
        let bot = home.join(".orca/bots/b1");
        std::fs::create_dir_all(&bot).unwrap();
        write_role_in(&home, "b1", "役割").unwrap();
        assert_eq!(
            std::fs::read_to_string(bot.join("SOUL.md")).unwrap(),
            "役割\n"
        );
        std::fs::write(bot.join("SOUL.md"), "own words\n").unwrap();
        write_role_in(&home, "b1", "役割").unwrap();
        assert_eq!(
            std::fs::read_to_string(bot.join("SOUL.md")).unwrap(),
            "役割\nown words\n"
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_folder_that_is_missing_or_escapes_is_refused_and_nothing_is_made() {
        let home = temp("escape");
        assert!(write_role_in(&home, "gone", "r").is_err());
        assert!(!home.join(".orca").exists());
        assert!(write_role_in(&home, "../x", "r").is_err());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_failed_record_or_role_does_not_stop_the_rest_of_the_work_after_the_create() {
        let home = temp("after");
        std::fs::create_dir_all(home.join(".orca/bots/b1")).unwrap();
        let blocked = home.join("config-is-a-file");
        std::fs::write(&blocked, "x").unwrap();
        after_create(&blocked, Some(&home), "b1", Some("b1"), "秘密の指示");
        assert_eq!(
            std::fs::read_to_string(home.join(".orca/bots/b1/SOUL.md")).unwrap(),
            "秘密の指示\n"
        );
        let config = home.join("config");
        after_create(&config, Some(&home), "b2", Some("../b1"), "秘密の指示");
        assert_eq!(read_record_in(&config), vec!["b2"]);
        let logged = crate::app_log::read(&config).unwrap();
        assert_eq!(logged.len(), 1);
        assert!(!logged[0].message.contains("秘密の指示"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn an_empty_role_writes_no_soul() {
        let home = temp("empty");
        std::fs::create_dir_all(home.join(".orca/bots/b1")).unwrap();
        after_create(&home.join("config"), Some(&home), "b1", Some("b1"), "");
        assert!(!home.join(".orca/bots/b1/SOUL.md").exists());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_bot_id_is_not_empty_short_and_free_of_control_characters() {
        assert!(check_bot_id("bot_1").is_ok());
        assert!(check_bot_id("").is_err());
        assert!(check_bot_id(&"a".repeat(129)).is_err());
        assert!(check_bot_id("a\nb").is_err());
    }

    #[test]
    fn a_512_square_png_passes_and_comes_back_decoded() {
        assert_eq!(check_png(&encoded(&png(512, 512))).unwrap(), png(512, 512));
    }

    #[test]
    fn a_png_of_another_size_is_refused() {
        assert!(check_png(&encoded(&png(256, 256))).is_err());
        assert!(check_png(&encoded(&png(512, 511))).is_err());
    }

    #[test]
    fn what_is_not_a_png_is_refused() {
        assert!(check_png("not base64!").is_err());
        assert!(check_png(&encoded(b"GIF89a plain text of some length")).is_err());
        let mut broken = png(512, 512);
        broken[12..16].copy_from_slice(b"IDAT");
        assert!(check_png(&encoded(&broken)).is_err());
    }

    #[test]
    fn a_png_over_two_mebibytes_is_refused() {
        let mut big = png(512, 512);
        big.resize(PNG_MAX + 1, 0);
        assert!(check_png(&encoded(&big)).is_err());
        let mut limit = png(512, 512);
        limit.resize(PNG_MAX, 0);
        assert!(check_png(&encoded(&limit)).is_ok());
    }

    #[test]
    fn the_id_of_a_created_bot_is_read_from_the_places_orca_may_put_it() {
        assert_eq!(
            created_id(&json!({"bot": {"id": "b1", "name": "n"}})).as_deref(),
            Some("b1")
        );
        assert_eq!(created_id(&json!({"id": "b2"})).as_deref(), Some("b2"));
        assert_eq!(
            created_id(&json!({"result": {"bot": {"id": "b3"}}})).as_deref(),
            Some("b3")
        );
        assert_eq!(created_id(&json!({"bot": {}})), None);
        assert_eq!(
            created_name(&json!({"bot": {"id": "b1", "name": "n"}})).as_deref(),
            Some("n")
        );
    }

    #[test]
    fn the_list_is_read_from_an_array_or_from_bots_and_a_row_without_an_id_is_left_out() {
        let rows = json!([{"id": "a", "name": "A"}, {"name": "no id"}, {"id": "b"}]);
        let want = vec![
            ("a".to_owned(), "A".to_owned()),
            ("b".to_owned(), "b".to_owned()),
        ];
        assert_eq!(listed(&rows), want);
        assert_eq!(listed(&json!({ "bots": rows })), want);
        assert!(listed(&json!({})).is_empty());
    }

    #[test]
    fn only_the_recorded_bots_are_listed() {
        let rows = vec![
            ("a".to_owned(), "A".to_owned()),
            ("b".to_owned(), "B".to_owned()),
            ("c".to_owned(), "C".to_owned()),
        ];
        let got = recorded(rows, &["c".to_owned(), "a".to_owned()]);
        assert_eq!(
            got,
            vec![
                ("a".to_owned(), "A".to_owned()),
                ("c".to_owned(), "C".to_owned())
            ]
        );
    }

    #[test]
    fn an_avatar_is_taken_as_a_data_url_only_when_it_is_a_png() {
        let image = encoded(&png(512, 512));
        let url = format!("{DATA_URL}{image}");
        assert_eq!(avatar_of(&json!(image)).as_deref(), Some(url.as_str()));
        assert_eq!(
            avatar_of(&json!({ "png": image })).as_deref(),
            Some(url.as_str())
        );
        assert_eq!(
            avatar_of(&json!({ "dataUrl": url })).as_deref(),
            Some(url.as_str())
        );
        assert_eq!(avatar_of(&json!({ "png": encoded(b"<svg></svg>") })), None);
        assert_eq!(avatar_of(&json!({})), None);
    }

    #[test]
    fn the_record_reads_back_what_was_written_and_ignores_a_broken_file() {
        assert_eq!(parse_record(r#"{"botIds":["a","b"]}"#), vec!["a", "b"]);
        assert!(parse_record("not json").is_empty());
        assert!(parse_record(r#"{"botIds":"a"}"#).is_empty());
    }

    #[test]
    fn an_id_is_recorded_once_and_the_oldest_go_first_past_the_limit() {
        let ids = with_id(vec!["a".into(), "b".into()], "a");
        assert_eq!(ids, vec!["b", "a"]);
        let many: Vec<String> = (0..RECORD_MAX).map(|n| n.to_string()).collect();
        let ids = with_id(many, "new");
        assert_eq!(ids.len(), RECORD_MAX);
        assert_eq!(ids.first().map(String::as_str), Some("1"));
        assert_eq!(ids.last().map(String::as_str), Some("new"));
    }

    #[test]
    fn recording_keeps_the_earlier_ids_in_the_file_of_the_config_folder() {
        let dir = std::env::temp_dir().join(format!("tsunagiai-bots-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read_record_in(&dir).is_empty());
        record_in(&dir, "a").unwrap();
        record_in(&dir, "b").unwrap();
        record_in(&dir, "a").unwrap();
        assert_eq!(read_record_in(&dir), vec!["b", "a"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
