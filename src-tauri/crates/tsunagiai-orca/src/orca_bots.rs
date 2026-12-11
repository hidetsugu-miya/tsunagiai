//! The Orca bots that the app made or gave an image to (A-64): listed, made and given an image over the pairing connection to this Mac's Orca.
//! Not over the CLI's route: Orca refuses `bots.create` from a caller that names itself `caller.orca-cli.v1`, and this connection does not (#2526).
//! The files of a bot are Orca's: the one thing written under `~/.orca/bots/` is the first line of `SOUL.md` (the role), as Orca's `--purpose` does, because `bots.create` takes no role.
//! A PC of a saved environment makes its bot in its own Orca: its `tsunagiai-mcp` pushes `bot.create`, the app asks that PC's Orca over the environment's pairing and writes no `SOUL.md` on this Mac, and the PC writes the role into its own `SOUL.md` (`made_on_pc`). The app records the id for that environment (`record_pushed`), and the list reads each recorded environment's Orca (#2583).

use std::{
    collections::{HashMap, HashSet},
    fmt,
    path::{Path, PathBuf},
    sync::Mutex,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::future::join_all;
use serde::{
    de::{MapAccess, Visitor},
    Deserialize, Deserializer, Serialize, Serializer,
};
use serde_json::{json, Value};
#[cfg(test)]
use ts_rs::TS;

use crate::app_log::LogLevel;
use crate::bot_log::{self, Subject};
use crate::formation_server::PushRequest;
use crate::orca::{
    blocking, check_listed, folder_read_args, is_plain_folder_id, message_of, project_key_of,
    read_lists, text_of, write,
};
use crate::orca_attach::worktree_params;
use crate::orca_bot_image::BASE_IMAGE;
use crate::orca_link::{connect_environment, environment_names, reason_of, WsLink};
use crate::orca_pairing::connect_local;

const RECORD_FILE: &str = "tsunagiai-bots.json";
const SOUL_FILE: &str = "SOUL.md";
/// The operations of the log: each line is written to the source `bot:{op}` (A-64, A-65, A-28).
const OP_LIST: &str = "list";
const OP_OPEN: &str = "open";
const OP_MARK_READ: &str = "mark-read";
const OP_PANEL: &str = "panel";
const OP_UPDATE: &str = "update";
const OP_DELETE: &str = "delete";
const OP_CREATE: &str = "create";
const OP_AVATAR: &str = "avatar";
/// Names the bot of a line about a bot that was not made, or whose id is not usable.
const NO_BOT: &str = "-";
/// The name of the part of the bot's row that `bots.chatTree` gives, as `fresh_failures` keeps it.
const CHAT_PART: &str = "チャット";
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

/// `avatar` is a `data:image/png;base64,…` URL when Orca's answer carried the image. `environment` is the saved environment whose PC made the bot, null for a bot of this Mac.
/// `folder`, `folder_workspace_id`, `paused` and `agent` are the fields of the row of `bots.list`; a bot just made has them empty until the list is read.
/// `age` (of its newest chat), `last_say` (of its Home Chat) and `chats` (the open ones, A-66) are read from `bots.chatTree` by the list, and are empty when the bot was just made or that read failed.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBot {
    pub id: String,
    pub name: String,
    pub avatar: Option<String>,
    pub environment: Option<String>,
    pub folder: Option<String>,
    pub folder_workspace_id: Option<String>,
    pub paused: bool,
    pub agent: Option<String>,
    pub age: Option<String>,
    pub last_say: Option<String>,
    pub chats: Vec<OrcaBotChat>,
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

fn subject(config: &Path, bot: &str, environment: Option<&str>) -> Subject {
    Subject::new(Some(config.to_owned()), bot, environment)
}

/// Logs how an operation ended and gives the result back. `detail` follows 完了 or 失敗 and holds no text of the owner's.
fn report<T>(
    log: &Subject,
    op: &str,
    what: &str,
    detail: &str,
    result: Result<T, String>,
) -> Result<T, String> {
    match &result {
        Ok(_) => log.info(op, &format!("{what} 完了{detail}")),
        Err(reason) => log.error(op, &format!("{what} 失敗{detail}"), reason),
    }
    result
}

/// The names of the keys of an update and nothing else: a value may be a new name of the bot.
fn keys_of(updates: &Value) -> String {
    let mut keys: Vec<&str> = updates
        .as_object()
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    keys.sort_unstable();
    keys.join(",")
}

/// True when the read of `key` ended otherwise than at its last read, so a read that is repeated every few seconds is logged when it starts to work or to fail, not at every read.
fn outcome_changed(last: &mut HashMap<String, bool>, key: &str, ok: bool) -> bool {
    last.insert(key.to_owned(), ok) != Some(ok)
}

/// The bot exists once Orca answered, so a failure here is logged and never returned: the screen would let the owner make the same bot again.
fn after_create(config: &Path, home: Option<&Path>, id: &str, folder: Option<&str>, role: &str) {
    let log = subject(config, id, None);
    if let Err(e) = record_in(config, id) {
        log.warn(OP_CREATE, "ボットの id を記録できませんでした", &e);
    }
    if let Err(e) = write_role(home, folder, role) {
        log.warn(
            OP_CREATE,
            &format!("ボットの役割を {SOUL_FILE} に書けませんでした"),
            &e,
        );
    }
}

fn created_name(answer: &Value) -> Option<String> {
    ["/bot/name", "/name"]
        .iter()
        .find_map(|at| answer.pointer(at).and_then(Value::as_str))
        .map(str::to_owned)
}

/// Each row of `bots.list` with no image, a row with no id left out.
fn rows_of(answer: &Value) -> Option<&Vec<Value>> {
    answer
        .as_array()
        .or_else(|| answer["bots"].as_array())
        .or_else(|| answer.pointer("/result/bots").and_then(Value::as_array))
}

fn listed(answer: &Value) -> Vec<OrcaBot> {
    rows_of(answer)
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let id = row["id"].as_str()?;
            let name = row["name"].as_str().unwrap_or(id);
            let text = |key: &str| row[key].as_str().map(str::to_owned);
            Some(OrcaBot {
                id: id.to_owned(),
                name: name.to_owned(),
                folder: text("folder"),
                folder_workspace_id: text("folderWorkspaceId"),
                paused: row["paused"] == true,
                agent: text("agent"),
                ..OrcaBot::default()
            })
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

/// The ids of the bots that the app made or gave an image to: `mac` for this Mac, and for each saved environment the bots that its PC made (`bot.create`, #2583), the environments in the order they were first recorded.
#[derive(Debug, Default, PartialEq)]
struct Record {
    mac: Vec<String>,
    environments: Vec<(String, Vec<String>)>,
}

/// The file's shape. `environments` is a JSON object read in the order of the file, because `serde_json` sorts a `Value`'s keys.
#[derive(Deserialize, Default)]
struct EnvironmentsOfFile {
    #[serde(default, deserialize_with = "in_file_order")]
    environments: Vec<(String, Vec<String>)>,
}

fn in_file_order<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<(String, Vec<String>)>, D::Error> {
    struct Pairs;
    impl<'de> Visitor<'de> for Pairs {
        type Value = Vec<(String, Vec<String>)>;

        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("an object of lists of bot ids")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut pairs: Vec<(String, Vec<String>)> = Vec::new();
            while let Some((name, ids)) = map.next_entry::<String, Vec<String>>()? {
                if !pairs.iter().any(|(known, _)| *known == name) {
                    pairs.push((name, ids));
                }
            }
            Ok(pairs)
        }
    }
    deserializer.deserialize_map(Pairs)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecordToFile<'a> {
    bot_ids: &'a [String],
    #[serde(
        skip_serializing_if = "no_environments",
        serialize_with = "in_record_order"
    )]
    environments: &'a [(String, Vec<String>)],
}

fn no_environments(environments: &&[(String, Vec<String>)]) -> bool {
    environments.is_empty()
}

fn in_record_order<S: Serializer>(
    environments: &&[(String, Vec<String>)],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_map(environments.iter().map(|(name, ids)| (name, ids)))
}

/// A broken part reads as empty and the rest is kept: the old file holds `botIds` only.
fn parse_record(text: &str) -> Record {
    let mac = serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|value| {
            value["botIds"].as_array().map(|ids| {
                ids.iter()
                    .filter_map(|id| id.as_str().map(str::to_owned))
                    .collect()
            })
        })
        .unwrap_or_default();
    let environments = serde_json::from_str::<EnvironmentsOfFile>(text)
        .map(|file| file.environments)
        .unwrap_or_default();
    Record { mac, environments }
}

/// `ids` with `id` last, once; the oldest are dropped past `RECORD_MAX`.
fn with_id(mut ids: Vec<String>, id: &str) -> Vec<String> {
    ids.retain(|known| known != id);
    ids.push(id.to_owned());
    let over = ids.len().saturating_sub(RECORD_MAX);
    ids.drain(..over);
    ids
}

/// `id` is last among the ids of `environment`, which keeps its place or is added last; the limit is for each environment.
fn with_environment_id(
    mut environments: Vec<(String, Vec<String>)>,
    environment: &str,
    id: &str,
) -> Vec<(String, Vec<String>)> {
    match environments
        .iter_mut()
        .find(|(name, _)| name == environment)
    {
        Some((_, ids)) => *ids = with_id(std::mem::take(ids), id),
        None => environments.push((environment.to_owned(), with_id(Vec::new(), id))),
    }
    environments
}

fn read_record_unlocked(config: &Path) -> Record {
    std::fs::read_to_string(config.join(RECORD_FILE))
        .map(|text| parse_record(&text))
        .unwrap_or_default()
}

fn read_record_in(config: &Path) -> Record {
    let _turn = RECORD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_record_unlocked(config)
}

fn rewrite_record(config: &Path, change: impl FnOnce(Record) -> Record) -> Result<(), String> {
    let _turn = RECORD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let record = change(read_record_unlocked(config));
    let text = serde_json::to_string(&RecordToFile {
        bot_ids: &record.mac,
        environments: &record.environments,
    })
    .map_err(|e| e.to_string())?;
    tsunagiai_core::fs::write_atomic(config, RECORD_FILE, &text)
}

fn record_in(config: &Path, id: &str) -> Result<(), String> {
    rewrite_record(config, |record| Record {
        mac: with_id(record.mac, id),
        ..record
    })
}

fn record_environment_in(config: &Path, environment: &str, id: &str) -> Result<(), String> {
    rewrite_record(config, |record| Record {
        environments: with_environment_id(record.environments, environment, id),
        ..record
    })
}

/// A bot that the PC of `environment` made is recorded for that environment (`answer` is `pushed_answer`), so that the list shows it. A failure is only logged: the bot exists, and the PC would make it again (#2583). The reason the base image failed (`avatarError` of `create_on`) is logged here too, because only this side holds the config folder.
pub fn record_pushed(config: &Path, environment: &str, answer: &Value) {
    let id = answer["id"].as_str().and_then(|id| check_bot_id(id).ok());
    let log = subject(config, id.as_deref().unwrap_or(NO_BOT), Some(environment));
    if let Some(reason) = answer["avatarError"].as_str() {
        log_avatar_failed(&log, reason);
    }
    let recorded = answer["id"]
        .as_str()
        .ok_or_else(|| "Orca の答えにボットの id がありません".to_owned())
        .and_then(check_bot_id)
        .and_then(|id| record_environment_in(config, environment, &id));
    match recorded {
        Ok(()) => log.info(OP_CREATE, "作成 完了"),
        Err(e) => log.warn(OP_CREATE, "ボットの id を記録できませんでした", &e),
    }
}

/// The creation that a PC asked for failed before the bot existed. `reason` is a text of the app, never of the request (`CreateParams::of_push`).
pub fn log_pushed_failed(config: &Path, environment: &str, reason: &str) {
    subject(config, NO_BOT, Some(environment)).error(OP_CREATE, "作成 失敗", reason);
}

/// Where the recorded bots are read: this Mac (`environment` is none) or a saved environment's Orca.
#[derive(Debug, PartialEq)]
struct Place {
    environment: Option<String>,
    ids: Vec<String>,
}

/// This Mac first when it has ids, then the recorded environments in record order that Orca still lists (`known`). The second value is the recorded environments that it no longer lists, which are not read.
fn places(record: Record, known: &[String]) -> (Vec<Place>, Vec<String>) {
    let mut places = Vec::new();
    if !record.mac.is_empty() {
        places.push(Place {
            environment: None,
            ids: record.mac,
        });
    }
    let mut gone = Vec::new();
    for (name, ids) in record.environments {
        if ids.is_empty() {
            continue;
        }
        if known.contains(&name) {
            places.push(Place {
                environment: Some(name),
                ids,
            });
        } else {
            gone.push(name);
        }
    }
    (places, gone)
}

/// What reading one place gave: the place's environment (none for this Mac) and its bots, or why it could not be read.
type Read = (Option<String>, Result<Vec<OrcaBot>, String>);

/// The bots of every place that could be read, in the order of `reads`, each with its `environment`, and one line for each place that could not be read, which is left out.
fn assemble(reads: Vec<Read>) -> (Vec<OrcaBot>, Vec<String>) {
    let mut bots = Vec::new();
    let mut unread = Vec::new();
    for (environment, read) in reads {
        match read {
            Ok(found) => bots.extend(found.into_iter().map(|bot| OrcaBot {
                environment: environment.clone(),
                ..bot
            })),
            Err(reason) => unread.push(match environment {
                Some(name) => format!("保存した環境「{name}」のボットを読めませんでした: {reason}"),
                None => format!("この Mac のボットを読めませんでした: {reason}"),
            }),
        }
    }
    (bots, unread)
}

/// The listed bots that the record names, in the order of the list.
fn recorded(listed: Vec<OrcaBot>, record: &[String]) -> Vec<OrcaBot> {
    listed
        .into_iter()
        .filter(|bot| record.contains(&bot.id))
        .collect()
}

async fn open() -> Result<WsLink, String> {
    connect_local().await
}

async fn ask(link: &mut WsLink, method: &str, params: Value) -> Result<Value, String> {
    link.request(method, params).await.map_err(reason_of)
}

/// What the bot creation asks of an Orca; a fake answers it in the tests.
trait Orca {
    async fn ask(&mut self, method: &str, params: Value) -> Result<Value, String>;
}

impl Orca for WsLink {
    async fn ask(&mut self, method: &str, params: Value) -> Result<Value, String> {
        ask(self, method, params).await
    }
}

fn base_avatar_params(id: &str) -> Value {
    json!({ "botId": id, "png": STANDARD.encode(BASE_IMAGE) })
}

/// `bots.create`, then the base image on the same connection. The second value is the reason the image failed: the bot exists then, so it is not an error, and the caller would make the bot twice.
async fn create_via(link: &mut impl Orca, name: &str) -> Result<(Value, Option<String>), String> {
    let answer = link.ask("bots.create", json!({ "name": name })).await?;
    let Some(id) = created_id(&answer) else {
        return Ok((answer, None));
    };
    let avatar_error = link
        .ask("bots.avatar.upload", base_avatar_params(&id))
        .await
        .err();
    Ok((answer, avatar_error))
}

fn log_avatar_failed(log: &Subject, reason: &str) {
    log.warn(
        OP_AVATAR,
        "ボットに基本の画像を登録できませんでした",
        reason,
    );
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

/// The chat part of a bot's row in the list (A-66): the age of its newest chat, the last words of its Home Chat and its open chats, read from `bots.chatTree`. A read that fails leaves them empty, and the second value is true.
async fn with_chats(
    link: &mut impl Orca,
    bot: OrcaBot,
    chat_session_id: Option<&str>,
    now: f64,
) -> (OrcaBot, bool) {
    let Ok(tree) = link.ask("bots.chatTree", json!({ "botId": bot.id })).await else {
        return (bot, true);
    };
    let chats = chats_of(&tree, now);
    let newest = chats
        .iter()
        .filter_map(|chat| chat.last_active_at)
        .reduce(f64::max);
    let bot = OrcaBot {
        age: newest.map(|at| short_age(at, now)),
        last_say: last_say_of(&tree, chat_session_id),
        chats,
        ..bot
    };
    (bot, false)
}

/// The chat part of a row failed once, and is not logged at every read of the list: the bots whose read failed now and did not at the last read, `reads` being each bot's id and whether it failed. The answer is their ids.
fn fresh_chat_failures(
    seen: &mut HashSet<String>,
    environment: Option<&str>,
    reads: &[(String, bool)],
) -> Vec<String> {
    reads
        .iter()
        .filter(|(id, failed)| {
            let key = format!("{}\0{id}", environment.unwrap_or_default());
            let parts: &[&'static str] = if *failed { &[CHAT_PART] } else { &[] };
            !fresh_failures(seen, &key, parts).is_empty()
        })
        .map(|(id, _)| id.clone())
        .collect()
}

static LIST_FAILED: std::sync::LazyLock<Mutex<HashSet<String>>> =
    std::sync::LazyLock::new(Mutex::default);

/// The recorded bots of one place, each with `bots.avatar.read` and its chats when they answer; the `environment` is set by `assemble`. A chat part that cannot be read is logged once.
async fn read_place(place: &Place, config: &Path) -> Result<Vec<OrcaBot>, String> {
    let mut link = match &place.environment {
        None => open().await?,
        Some(environment) => connect_environment(environment.clone()).await?,
    };
    let answer = ask(&mut link, "bots.list", json!({})).await?;
    let now = now_ms();
    let mut bots = Vec::new();
    let mut reads = Vec::new();
    for bot in recorded(listed(&answer), &place.ids) {
        let avatar = avatar_read(&mut link, &bot.id).await;
        let session = row_of(&answer, &bot.id).and_then(|row| row["chatSessionId"].as_str());
        let (bot, failed) = with_chats(&mut link, OrcaBot { avatar, ..bot }, session, now).await;
        reads.push((bot.id.clone(), failed));
        bots.push(bot);
    }
    let fresh = fresh_chat_failures(
        &mut LIST_FAILED.lock().unwrap_or_else(|e| e.into_inner()),
        place.environment.as_deref(),
        &reads,
    );
    if !fresh.is_empty() {
        let config = config.to_owned();
        let environment = place.environment.clone();
        let _ = tokio::task::spawn_blocking(move || {
            for id in fresh {
                subject(&config, &id, environment.as_deref()).warn(
                    OP_LIST,
                    "チャットを一覧で読めませんでした",
                    "",
                );
            }
        })
        .await;
    }
    Ok(bots)
}

/// Only the bots that the app made or gave an image to, this Mac's first and then each saved environment's; with none recorded no Orca is asked. A place that cannot be read is left out and logged, so the others are still listed.
#[tauri::command]
pub async fn orca_bots_list(app: tauri::AppHandle) -> Result<Vec<OrcaBot>, String> {
    let config = config_of(&app)?;
    let read_config = config.clone();
    let (places, mut messages) = tokio::task::spawn_blocking(move || {
        let record = read_record_in(&read_config);
        let known = if record.environments.is_empty() {
            Ok(Vec::new())
        } else {
            environment_names()
        };
        let known_failed = known.as_ref().err().cloned();
        let (places, gone) = places(record, &known.unwrap_or_default());
        let mut messages: Vec<String> = known_failed
            .into_iter()
            .map(|e| format!("保存した環境の一覧を読めませんでした: {e}"))
            .collect();
        messages.extend(gone.into_iter().map(|name| {
            format!("保存した環境「{name}」はもう一覧にないので、そのボットを読みません")
        }));
        (places, messages)
    })
    .await
    .map_err(|e| e.to_string())?;
    let config_ref = config.as_path();
    let reads = join_all(places.iter().map(|place| async move {
        (
            place.environment.clone(),
            read_place(place, config_ref).await,
        )
    }))
    .await;
    let (bots, unread) = assemble(reads);
    messages.extend(unread);
    let found = bots.len();
    let _ = tokio::task::spawn_blocking(move || {
        for message in &messages {
            bot_log::write(&config, LogLevel::Warn, OP_LIST, message);
        }
        bot_log::write(
            &config,
            LogLevel::Info,
            OP_LIST,
            &format!("一覧 完了 bots={found}"),
        );
    })
    .await;
    Ok(bots)
}

/// What the press of a bot's row opens (A-65, A-66): the project and the worktree that are the bot's home in Orca's list. The Home Chat in it is opened by `orca_bot_chat_open`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotOpened {
    pub path: String,
    pub project_key: String,
}

/// The row of `worktree ps` that is a bot's home: Orca lists it as a folder workspace whose `worktreeId` is `folder:{id}`.
fn home_of(ps: &Value, worktree_id: &str) -> Option<(String, String)> {
    let home = ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|w| text_of(w, "worktreeId") == Some(worktree_id))?;
    Some((text_of(home, "path")?.to_owned(), project_key_of(home)?))
}

/// Call it in a thread of `blocking`. It only reads: the chat of a bot is not a terminal, so nothing is made here.
fn open_home(workspace_id: &str, environment: Option<&str>) -> Result<OrcaBotOpened, String> {
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    open_home_with(workspace_id, &ps.map_err(message_of)?)
}

fn open_home_with(workspace_id: &str, ps: &Value) -> Result<OrcaBotOpened, String> {
    let (path, project_key) = home_of(ps, &format!("folder:{workspace_id}"))
        .ok_or("このボットのフォルダが Orca の一覧にありません")?;
    Ok(OrcaBotOpened { path, project_key })
}

/// The project and the worktree of the bot's home (A-65, A-66). The folder workspace of `botId` is read from Orca's list, never taken from the page.
#[tauri::command]
pub async fn orca_bot_open(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
) -> Result<OrcaBotOpened, String> {
    let log = Subject::of_app(&app, &bot_id, environment.as_deref());
    let opened = async {
        let workspace = folder_workspace_of(environment.as_deref(), &bot_id).await?;
        blocking(move || open_home(&workspace, environment.as_deref())).await?
    }
    .await;
    report(&log, OP_OPEN, "ホームを開く", "", opened)
}

/// The `folderWorkspaceId` of the bot in `bots.list` of that place's Orca, never taken from the page.
async fn folder_workspace_of(environment: Option<&str>, bot_id: &str) -> Result<String, String> {
    let id = check_bot_id(bot_id)?;
    let mut link = link_of(environment).await?;
    let answer = ask(&mut link, "bots.list", json!({})).await?;
    listed(&answer)
        .into_iter()
        .find(|bot| bot.id == id)
        .and_then(|bot| bot.folder_workspace_id)
        .ok_or_else(|| "Orca の一覧にこのボットのフォルダがありません".to_owned())
}

/// Call it in a thread of `blocking`. Run once: the CLI is a write.
fn mark_read(workspace_id: &str, environment: Option<&str>) -> Result<(), String> {
    check_listed(environment)?;
    write(&folder_read_args(workspace_id, environment)?).map(|_| ())
}

/// Marks the home of a bot read (A-65): `worktree set --read` on `folder:{id}`, which the app's own bot menu offers as Orca's does. The folder workspace is read from Orca's list, never taken from the page.
#[tauri::command]
pub async fn orca_bot_mark_read(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
) -> Result<(), String> {
    let log = Subject::of_app(&app, &bot_id, environment.as_deref());
    let marked = async {
        let workspace = folder_workspace_of(environment.as_deref(), &bot_id).await?;
        blocking(move || mark_read(&workspace, environment.as_deref())).await?
    }
    .await;
    report(&log, OP_MARK_READ, "既読", "", marked)
}

const PANEL_ROWS_MAX: usize = 100;
/// Orca's defaults for a bot that never changed the setting (`LOOK_AROUND_DEFAULTS`, `botTidyUp`, `itemsStale`).
const LOOK_AROUND_EVERY: &str = "every-4h";
const TIDY_UP_EVERY: &str = "night";
const ITEMS_STALE_DEFAULT: &str = "5";
const ITEMS_STALE_NEVER: &str = "never";
const ITEMS_STALE_DAYS: [u64; 4] = [3, 5, 7, 14];
/// The agents a bot may run on (Orca's `BOT_AGENTS`); the ones that this PC can run are what `bots.agentChoices` answers.
const AGENT_CHOICES: [&str; 25] = [
    "claude",
    "codex",
    "antigravity",
    "grok",
    "opencode",
    "omp",
    "pi",
    "cursor",
    "hermes",
    "copilot",
    "opencode2",
    "kimi",
    "kiro",
    "aug",
    "goose",
    "kilo",
    "mimo-code",
    "gemini",
    "droid",
    "qwen-code",
    "cline",
    "devin",
    "codebuddy",
    "dsh",
    "qoder-cn",
];
/// The folders of a bot's home that the settings count.
const MEMORY_DIR: &str = "memory";
const SKILLS_DIR: &str = "skills";
const COUNT_LIMIT: u32 = 200;

/// One automation of a bot: whether it is on and how often (`every` is Orca's own word, which the screen names).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotSchedule {
    pub on: bool,
    pub every: String,
}

/// An item of the bot (`status` is Orca's: `planned`, `working`, `waiting`, `needs_you`, `done` or `canceled`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotItem {
    pub uid: String,
    pub title: String,
    pub status: String,
}

/// A chat of the bot that is not closed; `last_active_at` is Orca's milliseconds, `age` is that time as Orca's side menu shows it (`short_age`), and `home` is the Home Chat (`origin` `home`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotChat {
    pub chat_id: String,
    pub title: String,
    pub preview: String,
    pub last_active_at: Option<f64>,
    pub age: Option<String>,
    pub unread: bool,
    pub home: bool,
}

/// Whether the bot is linked to a service (`source` is `slack`, `google`, `linear` or `github`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotConnector {
    pub source: String,
    pub linked: bool,
}

/// Which notifications of the bot are on (each is on for a bot that never changed it).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotNotifications {
    pub needs_permission: bool,
    pub task_complete: bool,
    pub could_not_finish: bool,
}

/// What the panel beside the work pane shows of a bot (A-65). A part that could not be read is empty (`None`, or no rows), and the others are still answered. The settings of the bot are the row's: `permission_mode` and `project_id` are none for a bot that never changed them, and `items_stale` is Orca's days (`3`, `5`, `7`, `14`) or `never`, as text.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaBotPanel {
    pub name: String,
    pub last_say: Option<String>,
    pub items: Vec<OrcaBotItem>,
    pub look_around: OrcaBotSchedule,
    pub tidy_up: Option<OrcaBotSchedule>,
    pub chats: Vec<OrcaBotChat>,
    pub connector_status: Option<String>,
    pub connectors: Vec<OrcaBotConnector>,
    pub agent: Option<String>,
    pub agents: Vec<String>,
    pub paused: bool,
    pub permission_mode: Option<String>,
    pub project_id: Option<String>,
    pub items_stale: String,
    pub notifications: OrcaBotNotifications,
    pub members: u32,
    pub memory_files: u32,
    pub tools: u32,
    pub skills: u32,
}

/// The row of `bots.list` of the bot `id`.
fn row_of<'a>(answer: &'a Value, id: &str) -> Option<&'a Value> {
    rows_of(answer)?.iter().find(|row| row["id"] == id)
}

fn schedule_of(setting: &Value, every: &str) -> OrcaBotSchedule {
    OrcaBotSchedule {
        on: setting["on"].as_bool().unwrap_or(true),
        every: setting["every"].as_str().unwrap_or(every).to_owned(),
    }
}

/// A bot that never changed the setting looks around with Orca's defaults.
fn look_around_of(row: &Value) -> OrcaBotSchedule {
    schedule_of(&row["lookAround"], LOOK_AROUND_EVERY)
}

/// `None` when the answer holds no setting: nothing is shown instead of a guess.
fn tidy_up_of(answer: &Value) -> Option<OrcaBotSchedule> {
    let setting = &answer["tidyUp"]["setting"];
    setting
        .is_object()
        .then(|| schedule_of(setting, TIDY_UP_EVERY))
}

fn linked(row: &Value, key: &str) -> bool {
    !row[key].is_null() && row[key] != false
}

fn connectors_of(row: &Value) -> Vec<OrcaBotConnector> {
    ["slack", "google", "linear", "github"]
        .iter()
        .map(|source| OrcaBotConnector {
            source: (*source).to_owned(),
            linked: linked(row, source),
        })
        .collect()
}

/// Orca's short age of a time (`shared/time-format/short-time-ago.ts`): `now`, `5m`, `3h`, `2d`. A time ahead of `now` is `now`.
fn short_age(at: f64, now: f64) -> String {
    let minutes = ((now - at) / 60_000.0).max(0.0).floor();
    if minutes < 1.0 {
        "now".to_owned()
    } else if minutes < 60.0 {
        format!("{minutes}m")
    } else if minutes < 60.0 * 24.0 {
        format!("{}h", (minutes / 60.0).floor())
    } else {
        format!("{}d", (minutes / (60.0 * 24.0)).floor())
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |since| since.as_millis() as f64)
}

/// The chats that are open, up to `PANEL_ROWS_MAX`, their titles and previews cut to one plain line.
fn chats_of(answer: &Value, now: f64) -> Vec<OrcaBotChat> {
    answer["chats"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|chat| chat["closed"] != true)
        .filter_map(|chat| {
            let last_active_at = chat["lastActiveAt"].as_f64();
            Some(OrcaBotChat {
                chat_id: chat["chatId"].as_str()?.to_owned(),
                title: crate::orca::plain_line(chat["title"].as_str().unwrap_or_default()),
                preview: crate::orca::plain_line(chat["preview"].as_str().unwrap_or_default()),
                last_active_at,
                age: last_active_at.map(|at| short_age(at, now)),
                unread: chat["unread"] == true,
                home: chat["origin"] == "home",
            })
        })
        .take(PANEL_ROWS_MAX)
        .collect()
}

/// The last thing the bot said in its Home Chat: the preview of the chat `chat_session_id` names, else of the chat that Orca marks `home`.
fn last_say_of(answer: &Value, chat_session_id: Option<&str>) -> Option<String> {
    let chats = answer["chats"].as_array()?;
    let home = chats
        .iter()
        .find(|chat| chat_session_id.is_some() && chat["chatId"].as_str() == chat_session_id)
        .or_else(|| chats.iter().find(|chat| chat["origin"] == "home"))?;
    let say = crate::orca::plain_line(home["preview"].as_str()?);
    (!say.is_empty()).then_some(say)
}

/// A notification is on unless the row says it is off.
fn notifications_of(row: &Value) -> OrcaBotNotifications {
    let on = |key: &str| row["notifications"][key] != false;
    OrcaBotNotifications {
        needs_permission: on("needsPermission"),
        task_complete: on("taskComplete"),
        could_not_finish: on("couldNotFinish"),
    }
}

/// Orca's days (`3`, `5`, `7`, `14`) or `never` as text; a value that is none of these reads as Orca's default.
fn items_stale_of(row: &Value) -> String {
    match &row["itemsStale"] {
        Value::Number(n) => n
            .as_u64()
            .filter(|days| ITEMS_STALE_DAYS.contains(days))
            .map_or_else(|| ITEMS_STALE_DEFAULT.to_owned(), |days| days.to_string()),
        Value::String(s) if s == ITEMS_STALE_NEVER => ITEMS_STALE_NEVER.to_owned(),
        _ => ITEMS_STALE_DEFAULT.to_owned(),
    }
}

/// The tools of the bot: its own and the ones it inherits.
fn tools_of(answer: &Value) -> u32 {
    let count = |key: &str| answer[key].as_array().map_or(0, Vec::len);
    u32::try_from(count("own") + count("inherited")).unwrap_or(u32::MAX)
}

/// The agents that Orca offers a bot, each one plain word.
fn agents_of(answer: &Value) -> Vec<String> {
    answer["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|agent| AGENT_CHOICES.contains(agent))
        .map(str::to_owned)
        .collect()
}

/// The entries of a folder of the bot's home that `files.readDir` answered: all of them, or the files among them.
fn entries_in(answer: &Value, files_only: bool) -> u32 {
    let count = answer["entries"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| !files_only || entry["isDirectory"] != true)
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// How many entries a folder of the bot's home holds. A folder that the bot does not have yet, and one that cannot be read, count as none: nothing is logged, because the settings only show the number.
async fn count_in_home(
    link: &mut impl Orca,
    workspace_id: Option<&str>,
    dir: &str,
    files_only: bool,
) -> u32 {
    let Some(id) = workspace_id.filter(|id| is_plain_folder_id(id)) else {
        return 0;
    };
    let params = worktree_params(
        &format!("folder:{id}"),
        None,
        json!({"relativePath": dir, "limit": COUNT_LIMIT}),
    );
    link.ask("files.readDir", params)
        .await
        .map_or(0, |answer| entries_in(&answer, files_only))
}

fn items_of(answer: &Value) -> Vec<OrcaBotItem> {
    answer["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(OrcaBotItem {
                uid: item["uid"].as_str()?.to_owned(),
                title: crate::orca::plain_line(item["title"].as_str().unwrap_or_default()),
                status: item["status"].as_str()?.to_owned(),
            })
        })
        .take(PANEL_ROWS_MAX)
        .collect()
}

/// The panel of the bot `id` and the names of the parts that could not be read. Only the row of `bots.list` is needed: without it there is no panel.
async fn panel_via(
    link: &mut impl Orca,
    id: &str,
) -> Result<(OrcaBotPanel, Vec<&'static str>), String> {
    let list = link.ask("bots.list", json!({})).await?;
    let row = row_of(&list, id).ok_or("Orca の一覧にこのボットがありません")?;
    let params = json!({ "botId": id });
    let mut failed = Vec::new();
    let mut part = |name: &'static str, read: Result<Value, String>| match read {
        Ok(answer) => answer,
        Err(_) => {
            failed.push(name);
            Value::Null
        }
    };
    let chats = part("チャット", link.ask("bots.chatTree", params.clone()).await);
    let items = part(
        "項目",
        link.ask("bots.items.owner.list", params.clone()).await,
    );
    let tidy = part(
        "メモリー整理",
        link.ask("bots.tidyUp.get", params.clone()).await,
    );
    let tools = part("ツール", link.ask("bots.tools.list", params).await);
    let agents = part("Agent", link.ask("bots.agentChoices", json!({})).await);
    let workspace = row["folderWorkspaceId"].as_str();
    let memory_files = count_in_home(link, workspace, MEMORY_DIR, true).await;
    let skills = count_in_home(link, workspace, SKILLS_DIR, false).await;
    let panel = OrcaBotPanel {
        name: row["name"].as_str().unwrap_or(id).to_owned(),
        last_say: last_say_of(&chats, row["chatSessionId"].as_str()),
        items: items_of(&items),
        look_around: look_around_of(row),
        tidy_up: tidy_up_of(&tidy),
        chats: chats_of(&chats, now_ms()),
        connector_status: list["connectorStatus"].as_str().map(str::to_owned),
        connectors: connectors_of(row),
        agent: row["agent"].as_str().map(str::to_owned),
        agents: agents_of(&agents),
        paused: row["paused"] == true,
        permission_mode: row["permissionMode"].as_str().map(str::to_owned),
        project_id: row["projectId"].as_str().map(str::to_owned),
        items_stale: items_stale_of(row),
        notifications: notifications_of(row),
        members: u32::try_from(row["members"].as_array().map_or(0, Vec::len)).unwrap_or(u32::MAX),
        memory_files,
        tools: tools_of(&tools),
        skills,
    };
    Ok((panel, failed))
}

/// The parts of `bot` that failed now and did not fail at the last read: the panel is read again every few seconds, and one failure is logged once, not at every read. A part that reads again is forgotten, so its next failure is logged.
fn fresh_failures(
    seen: &mut HashSet<String>,
    bot: &str,
    failed: &[&'static str],
) -> Vec<&'static str> {
    let own = format!("{bot}\0");
    seen.retain(|key| {
        !key.starts_with(&own) || failed.iter().any(|part| *key == format!("{own}{part}"))
    });
    failed
        .iter()
        .copied()
        .filter(|part| seen.insert(format!("{own}{part}")))
        .collect()
}

static PANEL_FAILED: std::sync::LazyLock<Mutex<HashSet<String>>> =
    std::sync::LazyLock::new(Mutex::default);
static PANEL_OUTCOME: std::sync::LazyLock<Mutex<HashMap<String, bool>>> =
    std::sync::LazyLock::new(Mutex::default);

/// The panel of a bot (A-65): its row of `bots.list`, its chats, its items and its tidy-up, over the pairing connection of the place (this Mac, or the saved environment). A part that cannot be read is empty and logged once; the others are answered. Read again by the screen while the panel is shown.
#[tauri::command]
pub async fn orca_bot_panel(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
) -> Result<OrcaBotPanel, String> {
    let log = Subject::of_app(&app, &bot_id, environment.as_deref());
    let read = async {
        let id = check_bot_id(&bot_id)?;
        let mut link = link_of(environment.as_deref()).await?;
        panel_via(&mut link, &id).await
    }
    .await;
    let key = format!("{}\0{bot_id}", environment.as_deref().unwrap_or_default());
    let changed = outcome_changed(
        &mut PANEL_OUTCOME.lock().unwrap_or_else(|e| e.into_inner()),
        &key,
        read.is_ok(),
    );
    match read {
        Err(reason) => {
            if changed {
                log.error(OP_PANEL, "パネルを読む 失敗", &reason);
            }
            Err(reason)
        }
        Ok((panel, failed)) => {
            if changed {
                log.info(OP_PANEL, "パネルを読む 完了");
            }
            let fresh = fresh_failures(
                &mut PANEL_FAILED.lock().unwrap_or_else(|e| e.into_inner()),
                &key,
                &failed,
            );
            for part in fresh {
                log.warn(OP_PANEL, &format!("「{part}」を読めませんでした"), "");
            }
            Ok(panel)
        }
    }
}

const BAD_UPDATES: &str = "ボットの設定の形式が正しくありません";
const PROJECT_ID_MAX: usize = 256;
const PERMISSION_MODES: [&str; 4] = ["ask", "accept-edits", "auto", "full-access"];
const LOOK_AROUND_CHOICES: [&str; 4] = ["every-4h", "every-2h", "twice-daily", "mornings"];
const TIDY_UP_CHOICES: [&str; 2] = ["night", "week"];
const NOTIFICATION_KEYS: [&str; 3] = ["needsPermission", "taskComplete", "couldNotFinish"];

fn one_of(value: &Value, choices: &[&str]) -> Result<Value, String> {
    value
        .as_str()
        .filter(|text| choices.contains(text))
        .map(|text| json!(text))
        .ok_or_else(|| BAD_UPDATES.to_owned())
}

fn boolean(value: &Value) -> Result<Value, String> {
    value
        .is_boolean()
        .then(|| value.clone())
        .ok_or_else(|| BAD_UPDATES.to_owned())
}

/// `on` and `every` of an automation, each optional and at least one given.
fn checked_schedule(value: &Value, every: &[&str]) -> Result<Value, String> {
    let map = value
        .as_object()
        .filter(|map| !map.is_empty())
        .ok_or(BAD_UPDATES)?;
    let mut checked = serde_json::Map::new();
    for (key, part) in map {
        let part = match key.as_str() {
            "on" => boolean(part)?,
            "every" => one_of(part, every)?,
            _ => return Err(BAD_UPDATES.into()),
        };
        checked.insert(key.clone(), part);
    }
    Ok(Value::Object(checked))
}

/// The three notifications, all of them: Orca's schema asks for each.
fn checked_notifications(value: &Value) -> Result<Value, String> {
    let map = value.as_object().ok_or(BAD_UPDATES)?;
    if map.len() != NOTIFICATION_KEYS.len() {
        return Err(BAD_UPDATES.into());
    }
    let mut checked = serde_json::Map::new();
    for key in NOTIFICATION_KEYS {
        checked.insert(key.to_owned(), boolean(map.get(key).ok_or(BAD_UPDATES)?)?);
    }
    Ok(Value::Object(checked))
}

fn checked_project_id(value: &Value) -> Result<Value, String> {
    let id = value
        .as_str()
        .filter(|id| {
            !id.is_empty()
                && id.chars().count() <= PROJECT_ID_MAX
                && !id.chars().any(char::is_control)
        })
        .ok_or(BAD_UPDATES)?;
    Ok(json!(id))
}

fn checked_items_stale(value: &Value) -> Result<Value, String> {
    match value {
        Value::Number(n)
            if n.as_u64()
                .is_some_and(|days| ITEMS_STALE_DAYS.contains(&days)) =>
        {
            Ok(value.clone())
        }
        Value::String(s) if s == ITEMS_STALE_NEVER => Ok(value.clone()),
        _ => Err(BAD_UPDATES.into()),
    }
}

/// The `updates` of `bots.update` that the screen may send, limited to the keys and the choices of Orca (`bot-record-schemas.js`, `bot-look-around.js`, `bot-tidy-up.js`): the page's value is never sent as it came. `permissionMode` and `projectId` may be null, which gives the bot's own setting back to Orca's default.
fn checked_updates(updates: &Value) -> Result<Value, String> {
    let map = updates
        .as_object()
        .filter(|map| !map.is_empty())
        .ok_or(BAD_UPDATES)?;
    let mut checked = serde_json::Map::new();
    for (key, value) in map {
        let value = match key.as_str() {
            "name" => json!(check_name(value.as_str().ok_or(BAD_UPDATES)?)?),
            "agent" => one_of(value, &AGENT_CHOICES)?,
            "paused" => boolean(value)?,
            "permissionMode" if value.is_null() => Value::Null,
            "permissionMode" => one_of(value, &PERMISSION_MODES)?,
            "projectId" if value.is_null() => Value::Null,
            "projectId" => checked_project_id(value)?,
            "notifications" => checked_notifications(value)?,
            "lookAround" => checked_schedule(value, &LOOK_AROUND_CHOICES)?,
            "tidyUp" => checked_schedule(value, &TIDY_UP_CHOICES)?,
            "itemsStale" => checked_items_stale(value)?,
            _ => return Err(BAD_UPDATES.into()),
        };
        checked.insert(key.clone(), value);
    }
    Ok(Value::Object(checked))
}

async fn link_of(environment: Option<&str>) -> Result<WsLink, String> {
    match environment {
        None => open().await,
        Some(name) => connect_environment(name.to_owned()).await,
    }
}

async fn update_via(link: &mut impl Orca, id: &str, updates: Value) -> Result<(), String> {
    link.ask("bots.update", json!({"botId": id, "updates": updates}))
        .await
        .map(|_| ())
}

/// Changes a setting of a bot (A-65): `bots.update` over the pairing connection of the place, with `updates` limited by `checked_updates`. The settings are read again by the panel, and the other windows read the list of bots again.
#[tauri::command]
pub async fn orca_bot_update(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
    updates: Value,
) -> Result<(), String> {
    let log = Subject::of_app(&app, &bot_id, environment.as_deref());
    let mut detail = String::new();
    let done = async {
        let id = check_bot_id(&bot_id)?;
        let updates = checked_updates(&updates)?;
        detail = format!(" keys={}", keys_of(&updates));
        let mut link = link_of(environment.as_deref()).await?;
        update_via(&mut link, &id, updates).await
    }
    .await;
    report(&log, OP_UPDATE, "設定の変更", &detail, done)?;
    crate::screen_bridge::notify_changed(&app, BOTS_CHANGE);
    Ok(())
}

async fn delete_via(link: &mut impl Orca, id: &str, delete_folder: bool) -> Result<(), String> {
    link.ask(
        "bots.delete",
        json!({"botId": id, "deleteFolder": delete_folder}),
    )
    .await
    .map(|_| ())
}

/// The record without `id` in the place of `environment` (none: this Mac). An environment keeps its place in the order even when it has no id left.
fn without_id(mut record: Record, environment: Option<&str>, id: &str) -> Record {
    let ids = match environment {
        None => Some(&mut record.mac),
        Some(name) => record
            .environments
            .iter_mut()
            .find(|(known, _)| known == name)
            .map(|(_, ids)| ids),
    };
    if let Some(ids) = ids {
        ids.retain(|known| known != id);
    }
    record
}

fn forget_in(config: &Path, environment: Option<&str>, id: &str) -> Result<(), String> {
    rewrite_record(config, |record| without_id(record, environment, id))
}

/// Deletes a bot (A-65): `bots.delete`, then the bot's id leaves the record of the app. The bot is gone once Orca answered, so a failure of the record is logged and never returned. `delete_folder` says whether Orca removes the bot's folder too. Never run twice.
#[tauri::command]
pub async fn orca_bot_delete(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
    delete_folder: bool,
) -> Result<(), String> {
    let config = config_of(&app)?;
    let log = subject(&config, &bot_id, environment.as_deref());
    let deleted = async {
        let id = check_bot_id(&bot_id)?;
        let mut link = link_of(environment.as_deref()).await?;
        delete_via(&mut link, &id, delete_folder).await?;
        Ok(id)
    }
    .await;
    let id = report(
        &log,
        OP_DELETE,
        "削除",
        &format!(" folder={delete_folder}"),
        deleted,
    )?;
    let forget_log = log.clone();
    let _ = tokio::task::spawn_blocking(move || {
        if let Err(e) = forget_in(&config, environment.as_deref(), &id) {
            forget_log.warn(
                OP_DELETE,
                "消したボットの id を記録から外せませんでした",
                &e,
            );
        }
    })
    .await;
    crate::screen_bridge::notify_changed(&app, BOTS_CHANGE);
    Ok(())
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
    let made = make_bot(config, home, name, purpose).await;
    match &made {
        Ok(created) => subject(config, &created.bot.id, None).info(OP_CREATE, "作成 完了"),
        Err(reason) => subject(config, NO_BOT, None).error(OP_CREATE, "作成 失敗", reason),
    }
    made
}

async fn make_bot(
    config: &Path,
    home: Option<&Path>,
    name: &str,
    purpose: &str,
) -> Result<Created, String> {
    let name = check_name(name)?;
    let purpose = check_purpose(purpose)?;
    let config = config.to_path_buf();
    let mut link = open().await?;
    let (answer, avatar_error) = create_via(&mut link, &name).await?;
    let id = created_id(&answer).ok_or("Orca の答えにボットの id がありません")?;
    let folder = created_folder(&answer);
    let folder_path = folder_path_of(home, folder.as_deref());
    let home = home.map(Path::to_path_buf);
    let (record_id, log_config) = (id.clone(), config.clone());
    let after = tokio::task::spawn_blocking(move || {
        if let Some(reason) = avatar_error {
            log_avatar_failed(&subject(&config, &record_id, None), &reason);
        }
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
        subject(&log_config, &id, None).warn(
            OP_CREATE,
            "ボットの後始末が終わりませんでした",
            &e.to_string(),
        );
    }
    Ok(Created {
        bot: OrcaBot {
            id,
            name: created_name(&answer).unwrap_or(name),
            ..OrcaBot::default()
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

/// Makes the bot in the Orca of `environment` (the one of the connection of the push), and writes no file on this Mac itself (the caller records the id with `record_pushed`): the role is written by the PC. A failed base image is the field `avatarError` of the answer, for `record_pushed` to log. `params` is `CreateParams::checked`. Never run twice: each run makes a bot.
pub async fn create_on(environment: String, params: &CreateParams) -> Result<Value, String> {
    let mut link = connect_environment(environment).await?;
    let (answer, avatar_error) = create_via(&mut link, &params.name).await?;
    with_avatar_error(pushed_answer(&answer, &params.name)?, avatar_error)
}

fn with_avatar_error(mut pushed: Value, avatar_error: Option<String>) -> Result<Value, String> {
    if let Some(reason) = avatar_error {
        pushed["avatarError"] = json!(reason);
    }
    Ok(pushed)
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
            ..OrcaBot::default()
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
    let config = config_of(&app)?;
    let log = subject(&config, &bot_id, None);
    let uploaded = upload_avatar(config, &bot_id, &png).await;
    report(&log, OP_AVATAR, "画像の登録", "", uploaded)
}

async fn upload_avatar(config: PathBuf, bot_id: &str, png: &str) -> Result<OrcaBot, String> {
    let id = check_bot_id(bot_id)?;
    check_png(png)?;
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
    let known = ask(&mut link, "bots.list", json!({}))
        .await
        .ok()
        .and_then(|answer| listed(&answer).into_iter().find(|bot| bot.id == id))
        .unwrap_or_else(|| OrcaBot {
            name: id.clone(),
            id: id.clone(),
            ..OrcaBot::default()
        });
    Ok(OrcaBot {
        avatar: Some(format!("{DATA_URL}{}", png.trim())),
        ..known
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

    /// The lines of the log, in the order of their source and then their time.
    fn logged(config: &Path) -> Vec<(LogLevel, String, String)> {
        let mut lines: Vec<_> = crate::app_log::read(config)
            .unwrap()
            .into_iter()
            .map(|e| (e.level, e.source, e.message))
            .collect();
        lines.sort_by(|a, b| a.1.cmp(&b.1));
        lines
    }

    #[test]
    fn a_success_is_logged_as_info_and_a_failure_as_error_under_the_source_of_the_operation() {
        let config = temp("report");
        let log = subject(
            &config,
            "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa",
            Some("pc-a"),
        );
        assert_eq!(report(&log, OP_OPEN, "ホームを開く", "", Ok(1)), Ok(1));
        assert_eq!(
            report::<()>(
                &log,
                OP_DELETE,
                "削除",
                " folder=true",
                Err("つながりません".into())
            ),
            Err("つながりません".to_owned())
        );
        assert_eq!(
            logged(&config),
            [
                (
                    LogLevel::Error,
                    "bot:delete".to_owned(),
                    "削除 失敗 folder=true bot=0f3a9c1e place=pc-a: つながりません".to_owned()
                ),
                (
                    LogLevel::Info,
                    "bot:open".to_owned(),
                    "ホームを開く 完了 bot=0f3a9c1e place=pc-a".to_owned()
                ),
            ]
        );
        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn the_log_of_an_update_names_its_keys_and_never_a_value() {
        let updates = json!({"notifications": {"taskComplete": true}, "name": "秘密の名前"});
        assert_eq!(keys_of(&updates), "name,notifications");
        assert_eq!(keys_of(&json!("秘密の名前")), "");
    }

    #[test]
    fn a_read_that_is_repeated_is_logged_only_when_its_outcome_changes() {
        let mut last = HashMap::new();
        assert!(outcome_changed(&mut last, "a", true));
        assert!(!outcome_changed(&mut last, "a", true));
        assert!(outcome_changed(&mut last, "b", true));
        assert!(outcome_changed(&mut last, "a", false));
        assert!(!outcome_changed(&mut last, "a", false));
        assert!(outcome_changed(&mut last, "a", true));
    }

    #[test]
    fn a_creation_that_a_pc_asked_for_and_failed_is_logged_with_no_bot_and_the_place() {
        let config = temp("pushed-failed");
        log_pushed_failed(
            &config,
            "pc-a",
            "Orca がエラーを返しました（runtime_error）",
        );
        assert_eq!(
            logged(&config),
            [(
                LogLevel::Error,
                "bot:create".to_owned(),
                "作成 失敗 bot=- place=pc-a: Orca がエラーを返しました（runtime_error）".to_owned()
            )]
        );
        let _ = std::fs::remove_dir_all(&config);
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
            ..OrcaBot::default()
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

    struct Fake {
        calls: Vec<(String, Value)>,
        create: Result<Value, String>,
        upload: Result<Value, String>,
    }

    impl Orca for Fake {
        async fn ask(&mut self, method: &str, params: Value) -> Result<Value, String> {
            self.calls.push((method.to_owned(), params));
            if method == "bots.create" {
                self.create.clone()
            } else {
                self.upload.clone()
            }
        }
    }

    fn fake(create: Result<Value, String>, upload: Result<Value, String>) -> Fake {
        Fake {
            calls: Vec::new(),
            create,
            upload,
        }
    }

    #[tokio::test]
    async fn the_base_cat_is_registered_for_the_new_bot_right_after_it_is_made() {
        let mut orca = fake(Ok(json!({"bot": {"id": "b1", "name": "n"}})), Ok(json!({})));
        let (answer, avatar_error) = create_via(&mut orca, "n").await.unwrap();
        assert_eq!(created_id(&answer).as_deref(), Some("b1"));
        assert_eq!(avatar_error, None);
        let methods: Vec<&str> = orca.calls.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(methods, ["bots.create", "bots.avatar.upload"]);
        let upload = &orca.calls[1].1;
        assert_eq!(upload["botId"], "b1");
        let png = check_png(upload["png"].as_str().unwrap()).unwrap();
        assert_eq!(png, BASE_IMAGE);
    }

    #[tokio::test]
    async fn a_failed_image_leaves_the_answer_of_the_made_bot_on_this_mac_and_on_a_pc() {
        let created = json!({"bot": {"id": "b1", "name": "n", "folder": "f1"}});
        let mut orca = fake(Ok(created.clone()), Err("つながりません".into()));
        let (answer, avatar_error) = create_via(&mut orca, "n").await.unwrap();
        assert_eq!(answer, created);
        assert_eq!(created_id(&answer).as_deref(), Some("b1"));
        let pushed =
            with_avatar_error(pushed_answer(&answer, "n").unwrap(), avatar_error.clone()).unwrap();
        assert_eq!(pushed["id"], "b1");
        assert_eq!(pushed["folderName"], "f1");
        assert_eq!(pushed["avatarError"], "つながりません");
        let config = temp("avatar-failed");
        record_pushed(&config, "pc-a", &pushed);
        assert_eq!(
            logged(&config),
            [
                (
                    LogLevel::Warn,
                    "bot:avatar".to_owned(),
                    "ボットに基本の画像を登録できませんでした bot=b1 place=pc-a: つながりません"
                        .to_owned()
                ),
                (
                    LogLevel::Info,
                    "bot:create".to_owned(),
                    "作成 完了 bot=b1 place=pc-a".to_owned()
                ),
            ]
        );
        assert_eq!(
            read_record_in(&config).environments,
            pairs(&[("pc-a", &["b1"])])
        );
        log_avatar_failed(&subject(&config, "b1", None), &avatar_error.unwrap());
        assert_eq!(logged(&config).len(), 3);
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn no_image_is_registered_when_the_bot_was_not_made() {
        let mut failed = fake(Err("作れません".into()), Ok(json!({})));
        assert_eq!(
            create_via(&mut failed, "n").await.unwrap_err(),
            "作れません"
        );
        assert_eq!(failed.calls.len(), 1);
        let mut no_id = fake(Ok(json!({"bot": {}})), Ok(json!({})));
        let (_, avatar_error) = create_via(&mut no_id, "n").await.unwrap();
        assert_eq!(avatar_error, None);
        assert_eq!(no_id.calls.len(), 1);
    }

    #[test]
    fn an_answer_with_no_image_failure_is_the_pushed_answer_as_it_was() {
        let pushed = json!({"id": "b1", "name": "n", "folderName": null});
        assert_eq!(with_avatar_error(pushed.clone(), None).unwrap(), pushed);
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
        assert_eq!(read_record_in(&config).mac, vec!["b2"]);
        let lines = logged(&config);
        assert_eq!(lines.len(), 1);
        assert_eq!(
            (lines[0].0, lines[0].1.as_str()),
            (LogLevel::Warn, "bot:create")
        );
        assert!(
            lines[0]
                .2
                .starts_with("ボットの役割を SOUL.md に書けませんでした bot=b2 place=local: "),
            "{}",
            lines[0].2
        );
        assert!(!lines[0].2.contains("秘密の指示"));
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
            OrcaBot {
                id: "a".into(),
                name: "A".into(),
                ..OrcaBot::default()
            },
            bot("b"),
        ];
        assert_eq!(listed(&rows), want);
        assert_eq!(listed(&json!({ "bots": rows })), want);
        assert!(listed(&json!({})).is_empty());
    }

    #[test]
    fn only_the_recorded_bots_are_listed() {
        let rows = vec![bot("a"), bot("b"), bot("c")];
        let got = recorded(rows, &["c".to_owned(), "a".to_owned()]);
        assert_eq!(got, vec![bot("a"), bot("c")]);
    }

    #[test]
    fn a_listed_bot_carries_its_folder_its_workspace_its_pause_and_its_agent() {
        let rows = json!([
            {"id": "a", "name": "A", "folder": "mail-sorter", "folderWorkspaceId": "u1", "paused": true, "agent": "claude"},
            {"id": "b", "name": "B", "paused": "yes", "folder": 3}
        ]);
        let got = listed(&rows);
        assert_eq!(got[0].folder.as_deref(), Some("mail-sorter"));
        assert_eq!(got[0].folder_workspace_id.as_deref(), Some("u1"));
        assert!(got[0].paused);
        assert_eq!(got[0].agent.as_deref(), Some("claude"));
        assert_eq!(got[1].folder, None);
        assert_eq!(got[1].folder_workspace_id, None);
        assert!(!got[1].paused);
        assert_eq!(got[1].agent, None);
    }

    fn home_ps() -> Value {
        json!({"worktrees": [
            {"path": "/work/a", "repoId": "ra", "worktreeId": "ra::/work/a", "hostId": "local"},
            {"path": "/home/u/.orca/bots/mail", "repo": "Bots", "repoId": "folder-workspace:u1",
             "worktreeId": "folder:u1", "hostId": "local", "botHome": true},
            {"path": "/home/u/.orca/bots/other", "repoId": "folder-workspace:u2", "worktreeId": "folder:u2"},
        ]})
    }

    #[test]
    fn the_home_of_a_bot_is_the_row_of_its_folder_workspace_with_its_project() {
        assert_eq!(
            home_of(&home_ps(), "folder:u1"),
            Some((
                "/home/u/.orca/bots/mail".to_owned(),
                "folder-workspace:u1".to_owned()
            ))
        );
        assert_eq!(home_of(&home_ps(), "folder:u3"), None);
        assert_eq!(
            home_of(
                &json!({"worktrees": [{"worktreeId": "folder:u1"}]}),
                "folder:u1"
            ),
            None
        );
        assert_eq!(home_of(&Value::Null, "folder:u1"), None);
    }

    #[test]
    fn the_home_is_answered_from_the_list_alone_and_nothing_is_made() {
        let opened = open_home_with("u1", &home_ps()).unwrap();
        assert_eq!(opened.path, home_of(&home_ps(), "folder:u1").unwrap().0);
        assert_eq!(
            opened.project_key,
            home_of(&home_ps(), "folder:u1").unwrap().1
        );
    }

    #[test]
    fn a_home_that_is_not_listed_is_refused() {
        let missing = open_home_with("u9", &home_ps());
        assert_eq!(
            missing,
            Err("このボットのフォルダが Orca の一覧にありません".to_owned())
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

    fn pairs(rows: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        rows.iter()
            .map(|(name, ids)| {
                (
                    (*name).to_owned(),
                    ids.iter().map(|id| (*id).to_owned()).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn the_record_of_the_old_shape_is_read_as_the_bots_of_this_mac() {
        let record = parse_record(r#"{"botIds":["a","b"]}"#);
        assert_eq!(record.mac, vec!["a", "b"]);
        assert!(record.environments.is_empty());
    }

    #[test]
    fn the_environments_of_the_record_are_read_in_the_order_of_the_file() {
        let record = parse_record(
            r#"{"botIds":["a"],"environments":{"zeta":["z1"],"alpha":["a1","a2"],"zeta":["dup"]}}"#,
        );
        assert_eq!(record.mac, vec!["a"]);
        assert_eq!(
            record.environments,
            pairs(&[("zeta", &["z1"]), ("alpha", &["a1", "a2"])])
        );
    }

    #[test]
    fn a_broken_record_reads_as_empty_and_a_broken_part_leaves_the_other_part() {
        assert_eq!(parse_record("not json"), Record::default());
        assert_eq!(parse_record(r#"{"botIds":"a"}"#), Record::default());
        let only_mac = parse_record(r#"{"botIds":["a"],"environments":["pc"]}"#);
        assert_eq!(only_mac.mac, vec!["a"]);
        assert!(only_mac.environments.is_empty());
        let only_environments = parse_record(r#"{"botIds":"a","environments":{"pc":["p1"]}}"#);
        assert!(only_environments.mac.is_empty());
        assert_eq!(only_environments.environments, pairs(&[("pc", &["p1"])]));
        let bad_ids = parse_record(r#"{"botIds":["a"],"environments":{"pc":"p1"}}"#);
        assert_eq!(bad_ids.mac, vec!["a"]);
        assert!(bad_ids.environments.is_empty());
    }

    #[test]
    fn an_environment_keeps_its_place_and_its_ids_are_limited_on_their_own() {
        let environments = pairs(&[("zeta", &["z1"]), ("alpha", &["a1"])]);
        let environments = with_environment_id(environments, "zeta", "z2");
        assert_eq!(
            environments,
            pairs(&[("zeta", &["z1", "z2"]), ("alpha", &["a1"])])
        );
        let environments = with_environment_id(environments, "mid", "m1");
        assert_eq!(environments.last().unwrap(), &pairs(&[("mid", &["m1"])])[0]);
        let many: Vec<String> = (0..RECORD_MAX).map(|n| n.to_string()).collect();
        let full = vec![
            ("pc".to_owned(), many),
            ("other".to_owned(), vec!["o".into()]),
        ];
        let full = with_environment_id(full, "pc", "new");
        assert_eq!(full[0].1.len(), RECORD_MAX);
        assert_eq!(full[0].1.first().map(String::as_str), Some("1"));
        assert_eq!(full[0].1.last().map(String::as_str), Some("new"));
        assert_eq!(full[1].1, vec!["o"]);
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
        assert_eq!(read_record_in(&dir), Record::default());
        record_in(&dir, "a").unwrap();
        record_in(&dir, "b").unwrap();
        record_in(&dir, "a").unwrap();
        assert_eq!(read_record_in(&dir).mac, vec!["b", "a"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_environment_is_recorded_beside_this_macs_ids_in_the_order_it_first_came() {
        let dir = temp("environments");
        std::fs::write(dir.join(RECORD_FILE), r#"{"botIds":["m1"]}"#).unwrap();
        record_environment_in(&dir, "zeta", "z1").unwrap();
        record_environment_in(&dir, "alpha", "a1").unwrap();
        record_environment_in(&dir, "zeta", "z2").unwrap();
        record_in(&dir, "m2").unwrap();
        assert_eq!(
            read_record_in(&dir),
            Record {
                mac: vec!["m1".into(), "m2".into()],
                environments: pairs(&[("zeta", &["z1", "z2"]), ("alpha", &["a1"])]),
            }
        );
        let text = std::fs::read_to_string(dir.join(RECORD_FILE)).unwrap();
        assert!(
            text.find("zeta").unwrap() < text.find("alpha").unwrap(),
            "{text}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_with_no_environment_keeps_the_old_shape() {
        let dir = temp("old-shape");
        record_in(&dir, "a").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join(RECORD_FILE)).unwrap(),
            r#"{"botIds":["a"]}"#
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_bot_pushed_by_a_pc_is_recorded_for_that_environment_only_when_it_has_an_id() {
        let dir = temp("pushed");
        let answer = json!({"id": "b1", "name": "n", "folderName": null});
        record_pushed(&dir, "pc-a", &answer);
        assert_eq!(
            read_record_in(&dir).environments,
            pairs(&[("pc-a", &["b1"])])
        );
        assert!(read_record_in(&dir).mac.is_empty());
        assert_eq!(
            logged(&dir),
            [(
                LogLevel::Info,
                "bot:create".to_owned(),
                "作成 完了 bot=b1 place=pc-a".to_owned()
            )]
        );
        for bad in [
            json!({"name": "n"}),
            json!({"id": ""}),
            json!({"id": "a\nb"}),
        ] {
            record_pushed(&dir, "pc-b", &bad);
        }
        assert_eq!(
            read_record_in(&dir).environments,
            pairs(&[("pc-a", &["b1"])])
        );
        let lines = logged(&dir);
        assert_eq!(lines.len(), 4);
        let warns: Vec<_> = lines
            .iter()
            .filter(|line| line.0 == LogLevel::Warn)
            .collect();
        assert_eq!(warns.len(), 3);
        assert!(warns.iter().all(|line| line.2.contains("bot=- place=pc-b")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_that_cannot_be_written_is_logged_and_does_not_fail_the_push() {
        let home = temp("pushed-blocked");
        let blocked = home.join("config-is-a-file");
        std::fs::write(&blocked, "x").unwrap();
        record_pushed(&blocked, "pc-a", &json!({"id": "b1"}));
        let _ = std::fs::remove_dir_all(&home);
    }

    fn place(environment: Option<&str>, ids: &[&str]) -> Place {
        Place {
            environment: environment.map(str::to_owned),
            ids: ids.iter().map(|id| (*id).to_owned()).collect(),
        }
    }

    #[test]
    fn this_mac_is_read_first_and_then_the_environments_that_orca_still_lists_in_record_order() {
        let record = Record {
            mac: vec!["m1".into()],
            environments: pairs(&[("zeta", &["z1"]), ("gone", &["g1"]), ("alpha", &["a1"])]),
        };
        let known = vec!["alpha".to_owned(), "zeta".to_owned()];
        let (places, gone) = places(record, &known);
        assert_eq!(
            places,
            vec![
                place(None, &["m1"]),
                place(Some("zeta"), &["z1"]),
                place(Some("alpha"), &["a1"])
            ]
        );
        assert_eq!(gone, vec!["gone"]);
    }

    #[test]
    fn nothing_recorded_means_no_place_and_an_empty_part_is_not_read() {
        assert_eq!(places(Record::default(), &[]), (Vec::new(), Vec::new()));
        let record = Record {
            mac: Vec::new(),
            environments: pairs(&[("pc", &[])]),
        };
        assert_eq!(places(record, &["pc".to_owned()]), (Vec::new(), Vec::new()));
    }

    fn bot(id: &str) -> OrcaBot {
        OrcaBot {
            id: id.into(),
            name: id.into(),
            ..OrcaBot::default()
        }
    }

    #[test]
    fn the_list_has_this_macs_bots_then_each_environments_with_its_name_and_leaves_out_one_that_failed(
    ) {
        let (bots, unread) = assemble(vec![
            (None, Ok(vec![bot("m1")])),
            (Some("down".into()), Err("接続先に接続できません".into())),
            (Some("zeta".into()), Ok(vec![bot("z1"), bot("z2")])),
            (Some("alpha".into()), Ok(vec![bot("a1")])),
        ]);
        let seen: Vec<(&str, Option<&str>)> = bots
            .iter()
            .map(|b| (b.id.as_str(), b.environment.as_deref()))
            .collect();
        assert_eq!(
            seen,
            vec![
                ("m1", None),
                ("z1", Some("zeta")),
                ("z2", Some("zeta")),
                ("a1", Some("alpha"))
            ]
        );
        assert_eq!(unread.len(), 1);
        assert!(unread[0].contains("down") && unread[0].contains("接続先に接続できません"));
        let (bots, unread) = assemble(vec![(None, Err("x".into()))]);
        assert!(bots.is_empty());
        assert!(unread[0].contains("この Mac"));
    }

    fn list_answer() -> Value {
        json!({
            "bots": [
                {"id": "b1", "name": "mail", "chatSessionId": "c1", "slack": null, "linear": {"workspace": "w"}, "github": null, "google": true,
                 "folderWorkspaceId": "u1", "agent": "claude", "paused": true, "permissionMode": "auto", "projectId": "r1", "itemsStale": 7,
                 "notifications": {"needsPermission": true, "taskComplete": false, "couldNotFinish": true}, "members": [{"id": "m1"}, {"id": "m2"}]},
                {"id": "b2", "name": "other", "chatSessionId": "c9", "lookAround": {"on": false, "every": "mornings", "weekdaysOnly": true, "focus": ""}},
            ],
            "connectorStatus": "signed-out",
        })
    }

    fn chat_tree() -> Value {
        json!({"chats": [
            {"chatId": "c0", "title": "Side", "origin": "chat", "preview": "x", "lastActiveAt": 1.0, "unread": true, "closed": false},
            {"chatId": "c1", "title": "Home Chat", "origin": "home", "preview": "こんにちは\n二行目", "lastActiveAt": 1796977767354.0, "unread": false, "closed": false},
            {"chatId": "c2", "title": "Old", "preview": "gone", "closed": true},
            {"title": "no id"},
        ]})
    }

    #[test]
    fn the_connectors_are_linked_by_the_fields_of_the_row_of_the_bot() {
        let list = list_answer();
        let got: Vec<(String, bool)> = connectors_of(row_of(&list, "b1").unwrap())
            .into_iter()
            .map(|c| (c.source, c.linked))
            .collect();
        assert_eq!(
            got,
            [
                ("slack", false),
                ("google", true),
                ("linear", true),
                ("github", false)
            ]
            .map(|(s, l)| (s.to_owned(), l))
        );
        assert!(row_of(&list, "b3").is_none());
    }

    #[test]
    fn a_bot_that_never_changed_the_look_around_has_orcas_defaults_and_one_that_did_keeps_its_own()
    {
        let list = list_answer();
        assert_eq!(
            look_around_of(row_of(&list, "b1").unwrap()),
            OrcaBotSchedule {
                on: true,
                every: "every-4h".into()
            }
        );
        assert_eq!(
            look_around_of(row_of(&list, "b2").unwrap()),
            OrcaBotSchedule {
                on: false,
                every: "mornings".into()
            }
        );
    }

    #[test]
    fn the_tidy_up_is_read_from_its_setting_and_is_none_when_the_answer_has_none() {
        let answer = json!({"tidyUp": {"setting": {"on": true, "every": "week"}}});
        assert_eq!(
            tidy_up_of(&answer),
            Some(OrcaBotSchedule {
                on: true,
                every: "week".into()
            })
        );
        assert_eq!(
            tidy_up_of(&json!({"tidyUp": {"setting": {"on": false}}}))
                .unwrap()
                .every,
            "night"
        );
        assert_eq!(tidy_up_of(&Value::Null), None);
    }

    #[test]
    fn the_chats_leave_out_a_closed_one_and_one_with_no_id_and_the_last_say_is_the_home_chats_first_line(
    ) {
        let tree = chat_tree();
        let chats = chats_of(&tree, 1_796_977_767_354.0 + 4.0 * 3_600_000.0);
        assert_eq!(
            chats.iter().map(|c| c.chat_id.as_str()).collect::<Vec<_>>(),
            ["c0", "c1"]
        );
        assert!(chats[0].unread);
        assert_eq!(chats[1].preview, "こんにちは");
        assert_eq!(chats[1].last_active_at, Some(1796977767354.0));
        assert_eq!(chats[1].age.as_deref(), Some("4h"));
        assert!(!chats[0].home && chats[1].home);
        assert_eq!(
            last_say_of(&tree, Some("c1")).as_deref(),
            Some("こんにちは")
        );
        assert_eq!(
            last_say_of(&tree, Some("zz")).as_deref(),
            Some("こんにちは")
        );
        assert_eq!(last_say_of(&tree, None).as_deref(), Some("こんにちは"));
        assert_eq!(last_say_of(&json!({"chats": []}), Some("c1")), None);
        assert_eq!(last_say_of(&Value::Null, None), None);
    }

    #[test]
    fn an_age_is_now_then_minutes_hours_and_days_and_a_time_ahead_is_now() {
        let age = |ms: f64| short_age(1_000_000.0, 1_000_000.0 + ms);
        assert_eq!(age(59_999.0), "now");
        assert_eq!(age(60_000.0), "1m");
        assert_eq!(age(59.0 * 60_000.0 + 59_999.0), "59m");
        assert_eq!(age(3_600_000.0), "1h");
        assert_eq!(age(23.0 * 3_600_000.0 + 3_599_999.0), "23h");
        assert_eq!(age(86_400_000.0), "1d");
        assert_eq!(age(2.0 * 86_400_000.0 + 5.0 * 3_600_000.0), "2d");
        assert_eq!(age(-5_000.0), "now");
    }

    #[tokio::test]
    async fn a_listed_bot_gets_the_age_of_its_newest_chat_the_last_say_and_its_open_chats() {
        let now = 1_796_977_767_354.0 + 90.0 * 60_000.0;
        let (bot, failed) =
            with_chats(&mut Panel { failing: vec![] }, bot("b1"), Some("c1"), now).await;
        assert!(!failed);
        assert_eq!(bot.age.as_deref(), Some("1h"));
        assert_eq!(bot.last_say.as_deref(), Some("こんにちは"));
        assert_eq!(
            bot.chats
                .iter()
                .map(|c| (c.chat_id.as_str(), c.home))
                .collect::<Vec<_>>(),
            [("c0", false), ("c1", true)]
        );
    }

    #[tokio::test]
    async fn a_bot_whose_chat_tree_cannot_be_read_stays_in_the_list_with_no_chat_part() {
        let (got, failed) = with_chats(
            &mut Panel {
                failing: vec!["bots.chatTree"],
            },
            bot("b1"),
            Some("c1"),
            0.0,
        )
        .await;
        assert!(failed);
        assert_eq!(got, bot("b1"));
    }

    #[test]
    fn a_chat_part_that_fails_is_named_once_and_again_only_after_it_read() {
        let read = |failed: bool| vec![("b1".to_owned(), failed)];
        let mut seen = HashSet::new();
        assert_eq!(fresh_chat_failures(&mut seen, None, &read(true)), ["b1"]);
        assert!(fresh_chat_failures(&mut seen, None, &read(true)).is_empty());
        assert_eq!(
            fresh_chat_failures(&mut seen, Some("pc"), &read(true)),
            ["b1"]
        );
        assert!(fresh_chat_failures(&mut seen, None, &read(false)).is_empty());
        assert_eq!(fresh_chat_failures(&mut seen, None, &read(true)), ["b1"]);
    }

    #[test]
    fn the_items_keep_their_uid_title_and_status_and_drop_a_row_without_them() {
        let answer = json!({"items": [
            {"uid": "i1", "number": 1, "title": "返信する", "status": "needs_you"},
            {"title": "no uid", "status": "working"},
            {"uid": "i3", "title": "no status"},
        ]});
        assert_eq!(
            items_of(&answer),
            vec![OrcaBotItem {
                uid: "i1".into(),
                title: "返信する".into(),
                status: "needs_you".into()
            }]
        );
        assert!(items_of(&Value::Null).is_empty());
    }

    struct Panel {
        failing: Vec<&'static str>,
    }

    impl Orca for Panel {
        async fn ask(&mut self, method: &str, params: Value) -> Result<Value, String> {
            if self.failing.contains(&method) {
                return Err("読めません".into());
            }
            Ok(match method {
                "bots.list" => list_answer(),
                "bots.chatTree" => chat_tree(),
                "bots.items.owner.list" => {
                    json!({"items": [{"uid": "i1", "title": "t", "status": "working"}]})
                }
                "bots.tools.list" => {
                    json!({"own": [{"name": "a"}], "inherited": [{"name": "b"}, {"name": "c"}]})
                }
                "bots.agentChoices" => json!({"agents": ["claude", "antigravity", "made-up"]}),
                "files.readDir" => match params["relativePath"].as_str() {
                    Some("memory") => json!({"entries": [
                        {"name": "a.md", "isDirectory": false},
                        {"name": "old", "isDirectory": true},
                        {"name": "b.md", "isDirectory": false},
                    ]}),
                    Some("skills") => json!({"entries": [{"name": "review", "isDirectory": true}]}),
                    _ => return Err("not found".into()),
                },
                _ => json!({"tidyUp": {"setting": {"on": true, "every": "night"}}}),
            })
        }
    }

    #[tokio::test]
    async fn the_panel_gathers_every_read_of_the_bot() {
        let (panel, failed) = panel_via(&mut Panel { failing: vec![] }, "b1")
            .await
            .unwrap();
        assert!(failed.is_empty());
        assert_eq!(panel.name, "mail");
        assert_eq!(panel.last_say.as_deref(), Some("こんにちは"));
        assert_eq!(panel.items.len(), 1);
        assert_eq!(panel.chats.len(), 2);
        assert_eq!(panel.tidy_up.unwrap().every, "night");
        assert_eq!(panel.connector_status.as_deref(), Some("signed-out"));
        assert_eq!(panel.agent.as_deref(), Some("claude"));
        assert_eq!(panel.agents, ["claude", "antigravity"]);
        assert!(panel.paused);
        assert_eq!(panel.permission_mode.as_deref(), Some("auto"));
        assert_eq!(panel.project_id.as_deref(), Some("r1"));
        assert_eq!(panel.items_stale, "7");
        assert!(!panel.notifications.task_complete);
        assert_eq!(panel.members, 2);
        assert_eq!((panel.memory_files, panel.skills, panel.tools), (2, 1, 3));
    }

    #[tokio::test]
    async fn a_bot_with_no_home_folder_or_a_folder_that_cannot_be_read_counts_none_without_a_failure(
    ) {
        let (panel, failed) = panel_via(
            &mut Panel {
                failing: vec!["files.readDir"],
            },
            "b1",
        )
        .await
        .unwrap();
        assert!(failed.is_empty());
        assert_eq!((panel.memory_files, panel.skills), (0, 0));
        let (panel, _) = panel_via(&mut Panel { failing: vec![] }, "b2")
            .await
            .unwrap();
        assert_eq!((panel.memory_files, panel.skills), (0, 0));
        assert_eq!(panel.agent, None);
        assert_eq!(panel.items_stale, "5");
        assert!(panel.notifications.task_complete);
        assert_eq!(panel.members, 0);
    }

    #[tokio::test]
    async fn the_tools_and_the_agents_that_cannot_be_read_are_empty_and_named_as_failed() {
        let failing = vec!["bots.tools.list", "bots.agentChoices"];
        let (panel, failed) = panel_via(&mut Panel { failing }, "b1").await.unwrap();
        assert_eq!(failed, ["ツール", "Agent"]);
        assert_eq!((panel.tools, panel.agents.len()), (0, 0));
        assert_eq!(panel.chats.len(), 2);
    }

    #[test]
    fn the_days_of_a_stale_item_are_orcas_choices_or_never_and_anything_else_is_the_default() {
        for (given, shown) in [
            (json!(3), "3"),
            (json!(14), "14"),
            (json!("never"), "never"),
            (json!(4), "5"),
            (json!("7"), "5"),
            (Value::Null, "5"),
        ] {
            assert_eq!(items_stale_of(&json!({"itemsStale": given})), shown);
        }
    }

    #[test]
    fn a_bot_updates_only_the_keys_and_the_choices_of_orca() {
        let ok = |updates: Value| checked_updates(&updates).unwrap();
        assert_eq!(ok(json!({"paused": true})), json!({"paused": true}));
        assert_eq!(
            ok(json!({"agent": "antigravity"})),
            json!({"agent": "antigravity"})
        );
        assert_eq!(
            ok(json!({"permissionMode": null, "projectId": null})),
            json!({"permissionMode": null, "projectId": null})
        );
        assert_eq!(
            ok(json!({"permissionMode": "accept-edits"})),
            json!({"permissionMode": "accept-edits"})
        );
        assert_eq!(ok(json!({"projectId": "r1"})), json!({"projectId": "r1"}));
        assert_eq!(ok(json!({"name": "  new  "})), json!({"name": "new"}));
        assert_eq!(ok(json!({"itemsStale": 14})), json!({"itemsStale": 14}));
        assert_eq!(
            ok(json!({"itemsStale": "never"})),
            json!({"itemsStale": "never"})
        );
        assert_eq!(
            ok(
                json!({"lookAround": {"on": false, "every": "mornings"}, "tidyUp": {"every": "week"}})
            ),
            json!({"lookAround": {"on": false, "every": "mornings"}, "tidyUp": {"every": "week"}})
        );
        let all = json!({"needsPermission": true, "taskComplete": false, "couldNotFinish": true});
        assert_eq!(
            ok(json!({"notifications": all})),
            json!({"notifications": all})
        );
    }

    #[test]
    fn an_update_with_another_key_or_a_value_outside_orcas_choices_is_refused() {
        for bad in [
            json!(null),
            json!([]),
            json!({}),
            json!({"launch": {"model": "x"}}),
            json!({"removeMember": {"id": "u", "source": "slack"}}),
            json!({"slackMirror": true}),
            json!({"paused": "yes"}),
            json!({"agent": "../claude"}),
            json!({"agent": 1}),
            json!({"permissionMode": "default"}),
            json!({"permissionMode": "bypassPermissions"}),
            json!({"projectId": ""}),
            json!({"projectId": "a\nb"}),
            json!({"projectId": "x".repeat(257)}),
            json!({"name": ""}),
            json!({"name": "a\nb"}),
            json!({"itemsStale": 4}),
            json!({"itemsStale": "5"}),
            json!({"lookAround": {}}),
            json!({"lookAround": {"every": "every-1h"}}),
            json!({"lookAround": {"focus": "x"}}),
            json!({"lookAround": {"on": 1}}),
            json!({"tidyUp": {"every": "mornings"}}),
            json!({"notifications": {"needsPermission": true}}),
            json!({"notifications": {"needsPermission": true, "taskComplete": true, "couldNotFinish": 1}}),
            json!({"notifications": {"needsPermission": true, "taskComplete": true, "other": true}}),
        ] {
            assert!(checked_updates(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn one_bad_key_stops_the_whole_update() {
        assert!(checked_updates(&json!({"paused": true, "launch": {}})).is_err());
    }

    /// Answers every call and keeps what was asked.
    struct Recorder {
        calls: Vec<(String, Value)>,
        fail: bool,
    }

    impl Orca for Recorder {
        async fn ask(&mut self, method: &str, params: Value) -> Result<Value, String> {
            self.calls.push((method.to_owned(), params));
            if self.fail {
                Err("Orca が断りました".into())
            } else {
                Ok(json!({"bot": {}}))
            }
        }
    }

    #[tokio::test]
    async fn an_update_is_sent_as_bots_update_with_the_bot_id_and_a_refusal_is_the_error() {
        let mut orca = Recorder {
            calls: vec![],
            fail: false,
        };
        update_via(&mut orca, "b1", json!({"paused": true}))
            .await
            .unwrap();
        assert_eq!(
            orca.calls,
            [(
                "bots.update".to_owned(),
                json!({"botId": "b1", "updates": {"paused": true}})
            )]
        );
        let mut refused = Recorder {
            calls: vec![],
            fail: true,
        };
        assert_eq!(
            update_via(&mut refused, "b1", json!({"paused": true})).await,
            Err("Orca が断りました".to_owned())
        );
    }

    #[tokio::test]
    async fn a_delete_is_sent_as_bots_delete_with_whether_the_folder_goes_too() {
        for delete_folder in [true, false] {
            let mut orca = Recorder {
                calls: vec![],
                fail: false,
            };
            delete_via(&mut orca, "b1", delete_folder).await.unwrap();
            assert_eq!(
                orca.calls,
                [(
                    "bots.delete".to_owned(),
                    json!({"botId": "b1", "deleteFolder": delete_folder})
                )]
            );
        }
        let mut refused = Recorder {
            calls: vec![],
            fail: true,
        };
        assert!(delete_via(&mut refused, "b1", true).await.is_err());
    }

    #[test]
    fn a_deleted_bot_leaves_only_its_own_place_of_the_record_and_the_places_keep_their_order() {
        let record = || Record {
            mac: vec!["a".into(), "b".into()],
            environments: vec![
                ("pc-a".into(), vec!["b".into(), "c".into()]),
                ("pc-b".into(), vec!["d".into()]),
            ],
        };
        assert_eq!(without_id(record(), None, "b").mac, ["a"]);
        assert_eq!(
            without_id(record(), None, "b").environments,
            record().environments
        );
        let after = without_id(record(), Some("pc-a"), "b");
        assert_eq!(after.mac, ["a", "b"]);
        assert_eq!(
            after.environments,
            [
                ("pc-a".to_owned(), vec!["c".to_owned()]),
                ("pc-b".to_owned(), vec!["d".to_owned()])
            ]
        );
        let emptied = without_id(record(), Some("pc-b"), "d");
        assert_eq!(emptied.environments[1], ("pc-b".to_owned(), vec![]));
        assert_eq!(without_id(record(), Some("gone"), "b"), record());
    }

    #[test]
    fn a_deleted_bot_is_taken_out_of_the_file_of_the_config_folder() {
        let dir = temp("forget");
        record_in(&dir, "b1").unwrap();
        record_in(&dir, "b2").unwrap();
        record_environment_in(&dir, "pc-a", "b1").unwrap();
        forget_in(&dir, None, "b1").unwrap();
        let record = read_record_in(&dir);
        assert_eq!(record.mac, ["b2"]);
        assert_eq!(
            record.environments,
            [("pc-a".to_owned(), vec!["b1".to_owned()])]
        );
        forget_in(&dir, Some("pc-a"), "b1").unwrap();
        assert_eq!(
            read_record_in(&dir).environments,
            [("pc-a".to_owned(), vec![])]
        );
    }

    #[tokio::test]
    async fn a_read_that_fails_leaves_its_part_empty_and_the_other_parts_are_answered() {
        let failing = vec!["bots.items.owner.list", "bots.tidyUp.get"];
        let (panel, failed) = panel_via(&mut Panel { failing }, "b1").await.unwrap();
        assert_eq!(failed, ["項目", "メモリー整理"]);
        assert!(panel.items.is_empty());
        assert_eq!(panel.tidy_up, None);
        assert_eq!(panel.chats.len(), 2);
        assert_eq!(panel.last_say.as_deref(), Some("こんにちは"));
        let (panel, failed) = panel_via(
            &mut Panel {
                failing: vec!["bots.chatTree"],
            },
            "b1",
        )
        .await
        .unwrap();
        assert_eq!(failed, ["チャット"]);
        assert!(panel.chats.is_empty());
        assert_eq!(panel.last_say, None);
        assert_eq!(panel.items.len(), 1);
    }

    #[tokio::test]
    async fn no_panel_is_made_when_the_list_fails_or_does_not_hold_the_bot() {
        assert!(panel_via(
            &mut Panel {
                failing: vec!["bots.list"]
            },
            "b1"
        )
        .await
        .is_err());
        assert!(panel_via(&mut Panel { failing: vec![] }, "b9")
            .await
            .is_err());
    }

    #[test]
    fn a_failed_part_is_told_once_until_it_reads_again() {
        let mut seen = HashSet::new();
        assert_eq!(
            fresh_failures(&mut seen, "a", &["項目", "チャット"]),
            ["項目", "チャット"]
        );
        assert!(fresh_failures(&mut seen, "a", &["項目", "チャット"]).is_empty());
        assert_eq!(fresh_failures(&mut seen, "b", &["項目"]), ["項目"]);
        assert!(fresh_failures(&mut seen, "a", &["チャット"]).is_empty());
        assert_eq!(
            fresh_failures(&mut seen, "a", &["項目", "チャット"]),
            ["項目"]
        );
        assert!(fresh_failures(&mut seen, "b", &["項目"]).is_empty());
    }
}
