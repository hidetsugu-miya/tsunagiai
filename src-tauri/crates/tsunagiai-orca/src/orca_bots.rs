//! The Orca bots that the app made or gave an image to (A-64): listed, made and given an image over the pairing connection to this Mac's Orca.
//! Not over the CLI's route: Orca refuses `bots.create` from a caller that names itself `caller.orca-cli.v1`, and this connection does not (#2526).
//! The files of a bot are Orca's: nothing here writes under `~/.orca/bots/`.

use std::{path::Path, sync::Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Value};
#[cfg(test)]
use ts_rs::TS;

use crate::orca_link::{reason_of, WsLink};
use crate::orca_pairing::connect_local;

const RECORD_FILE: &str = "tsunagiai-bots.json";
const NAME_MAX: usize = 40;
const PURPOSE_MAX: usize = 500;
const ID_MAX: usize = 128;
const PNG_MAX: usize = 2 * 1024 * 1024;
const PNG_SIDE: u32 = 512;
const RECORD_MAX: usize = 200;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
const DATA_URL: &str = "data:image/png;base64,";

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

fn check_name(name: &str) -> Result<String, String> {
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

fn check_purpose(purpose: &str) -> Result<String, String> {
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

/// Never run twice: each run makes a bot.
#[tauri::command]
pub async fn orca_bot_create(
    app: tauri::AppHandle,
    name: String,
    purpose: String,
) -> Result<OrcaBot, String> {
    let name = check_name(&name)?;
    let purpose = check_purpose(&purpose)?;
    let config = config_of(&app)?;
    let mut params = json!({ "name": name });
    if !purpose.is_empty() {
        params["purpose"] = Value::String(purpose);
    }
    let mut link = open().await?;
    let answer = ask(&mut link, "bots.create", params).await?;
    let id = created_id(&answer).ok_or("Orca の答えにボットの id がありません")?;
    let record_id = id.clone();
    tokio::task::spawn_blocking(move || record_in(&config, &record_id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(OrcaBot {
        id,
        name: created_name(&answer).unwrap_or(name),
        avatar: None,
    })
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
