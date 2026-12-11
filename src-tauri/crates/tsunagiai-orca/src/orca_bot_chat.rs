//! A-66: the Home Chat of a recorded bot, read from Orca over the pairing connection of its place (this Mac, or a saved environment's PC).
//! The chat is Orca's agent session (not a terminal): `bots.chat.open` (Home) or `bots.chats.open` (one of the bot's chats) names its session, `agentSession.subscribe` streams its items, and `agentSession.history` reads the older ones.
//! None of these methods is a public interface of Orca: their fields were read at Orca 1.4.304 (stablyai/orca `src/shared/agent-session/`).
//! Only a bot that the app recorded (`tsunagiai-bots.json`, A-64) for the place can be opened, and a session that this module opened is the only one it reads or writes (`write.rs`): `require_open`.
//! What the chat says is in no log line and no error text; Orca's own error message is never shown, only its code.

use std::{
    future::Future,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{
    sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender},
    time::{sleep_until, Instant},
};
#[cfg(test)]
use ts_rs::TS;

pub mod by_id;
pub mod write;

use crate::{
    bot_log::{Fault, Subject},
    orca_link::{backoff, connect_environment_claiming, log_text, reason_of, LinkError, WsLink},
    orca_pairing::connect_local_claiming,
};

/// The file `orca_bots.rs` writes the ids of the bots it made or gave an image to in.
const RECORD_FILE: &str = "tsunagiai-bots.json";
const ID_MAX: usize = 128;
const SESSION_ID_MAX: usize = 512;
/// The most items Orca's `agentSession.history` gives in one page.
const HISTORY_MAX: u32 = 200;
/// `bots.chats.seen` takes 1 to 100 sessions.
const SEEN_MAX: usize = 100;
/// A tool's input is drawn on one line, and its output is cut here (Orca keeps the whole in the item behind it).
const INPUT_MAX: usize = 200;
const OUTPUT_MAX: usize = 4000;
/// Orca answers a hold or a subscribe with a refusal while it attaches the session, and for good when the session is gone; this many in a row, with no frame between, end the stream.
const REFUSALS_MAX: usize = 5;
const NOT_OPEN: &str = "この会話は開いていません";
const NOT_RECORDED: &str = "このアプリが記録したボットではありません";
const NO_SESSION: &str = "Orca の答えに会話の id がありません";

// ---- what the screen is given -------------------------------------------------------------

/// Orca's position in a chat's journal: the epoch of the journal and the sequence of a row.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct BotChatCursor {
    pub epoch: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub sequence: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct BotChatOption {
    pub id: String,
    pub label: String,
}

/// One question of a `question` item. `multiple`: more than one option may be chosen.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct BotChatQuestion {
    pub id: String,
    pub text: String,
    pub options: Vec<BotChatOption>,
    pub multiple: bool,
}

/// What a row of the chat is. `Other` is a row this app draws as nothing but its kind (Orca's cards and kinds it has not met): `orca_kind` and not `kind`, which is the tag.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BotChatBody {
    /// `text` is the text blocks of the message joined by newlines. `origin` is Orca's mark of a message it sent itself: `bot-created` is the kickoff of a new bot.
    Message {
        role: String,
        text: String,
        origin: Option<String>,
    },
    /// `input` is one line and `output` is cut, whatever the tool took and gave.
    ToolCall {
        name: String,
        state: String,
        input: String,
        output: Option<String>,
    },
    Diff {
        path: String,
        summary: String,
    },
    Approval {
        title: String,
        options: Vec<BotChatOption>,
        resolved: bool,
    },
    /// `single`: Orca's item has no list of questions, only one question with options, so it is answered by the option's id and not by the question's.
    Question {
        questions: Vec<BotChatQuestion>,
        resolved: bool,
        single: bool,
    },
    Status {
        text: String,
    },
    Turn {
        state: String,
    },
    Other {
        orca_kind: String,
    },
}

/// A row of the chat. A row is sent again with a higher `revision` when it changes, and replaces the row of its `item_id`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct BotChatItem {
    pub item_id: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub revision: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub sequence: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub observed_at: u64,
    pub body: BotChatBody,
}

/// What the stream tells the screen. `cursor` is of the oldest row (`orca_bot_chat_history` reads the rows before it). `working` and `actionable` (the ids of the rows that wait for an answer) are none when Orca did not say, and then the screen keeps what it had.
/// `Ended` and `Error` say the stream is down; it is set again after a wait, and the screen is given `batch` (or `reset`) again.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BotChatEvent {
    Snapshot {
        items: Vec<BotChatItem>,
        has_older: bool,
        cursor: Option<BotChatCursor>,
        working: Option<bool>,
        actionable: Option<Vec<String>>,
    },
    Batch {
        items: Vec<BotChatItem>,
        removed: Vec<String>,
        working: Option<bool>,
        actionable: Option<Vec<String>>,
    },
    Reset {
        items: Vec<BotChatItem>,
        has_older: bool,
        cursor: Option<BotChatCursor>,
        working: Option<bool>,
        actionable: Option<Vec<String>>,
    },
    Ended,
    Error {
        message: String,
    },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct BotChatOpened {
    /// The id `orca_bot_chat_close` takes.
    pub id: String,
    pub session_id: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct BotChatPage {
    pub items: Vec<BotChatItem>,
    pub has_older: bool,
    pub cursor: Option<BotChatCursor>,
}

// ---- reading Orca's items (pure) ----------------------------------------------------------

fn number_of(value: &Value) -> u64 {
    value
        .as_u64()
        .or_else(|| value.as_f64().map(|n| n.max(0.0) as u64))
        .unwrap_or(0)
}

fn cursor_of(value: &Value) -> Option<BotChatCursor> {
    let epoch = value["epoch"].as_str().filter(|e| !e.is_empty())?;
    Some(BotChatCursor {
        epoch: epoch.to_owned(),
        sequence: value["sequence"].as_u64()?,
    })
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let head: String = text.chars().take(max).collect();
    format!("{head}…")
}

/// A tool's input as one line: a string as it is, anything else as JSON, white space folded.
fn one_line(input: &Value) -> String {
    let text = match input {
        Value::Null => return String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    cut(
        &text.split_whitespace().collect::<Vec<_>>().join(" "),
        INPUT_MAX,
    )
}

/// The lines a patch adds and takes away, as `+3 -1`; `…` after it when Orca sent only the head of the patch.
fn diff_summary(patch: &Value) -> String {
    let (mut added, mut removed) = (0, 0);
    for line in patch["head"].as_str().unwrap_or_default().lines() {
        if line.starts_with('+') && !line.starts_with("+++") {
            added += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            removed += 1;
        }
    }
    let more = if patch["truncated"] == true {
        "…"
    } else {
        ""
    };
    format!("+{added} -{removed}{more}")
}

fn options_of(options: &Value) -> Vec<BotChatOption> {
    options
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|option| {
            let id = option["id"].as_str()?;
            Some(BotChatOption {
                id: id.to_owned(),
                label: option["label"].as_str().unwrap_or(id).to_owned(),
            })
        })
        .collect()
}

/// A prompt is resolved once its resolution is anything but pending (answered, or cancelled).
fn resolved(body: &Value) -> bool {
    body["resolution"]["state"]
        .as_str()
        .is_some_and(|state| state != "pending")
}

fn questions_of(body: &Value) -> (Vec<BotChatQuestion>, bool) {
    let listed = body["questions"].as_array().filter(|q| !q.is_empty());
    match listed {
        Some(listed) => (
            listed
                .iter()
                .filter_map(|q| {
                    Some(BotChatQuestion {
                        id: q["id"].as_str()?.to_owned(),
                        text: q["question"].as_str().unwrap_or_default().to_owned(),
                        options: options_of(&q["options"]),
                        multiple: q["multiSelect"] == true,
                    })
                })
                .collect(),
            false,
        ),
        None => (
            vec![BotChatQuestion {
                id: String::new(),
                text: body["question"].as_str().unwrap_or_default().to_owned(),
                options: options_of(&body["options"]),
                multiple: false,
            }],
            true,
        ),
    }
}

fn message_text(blocks: &Value) -> String {
    blocks
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn body_of(body: &Value) -> Option<BotChatBody> {
    let kind = body["kind"].as_str()?;
    let other = || BotChatBody::Other {
        orca_kind: kind.to_owned(),
    };
    Some(match kind {
        "message" => match body["role"].as_str() {
            Some(role) => BotChatBody::Message {
                role: role.to_owned(),
                text: message_text(&body["blocks"]),
                origin: body["origin"].as_str().map(str::to_owned),
            },
            None => other(),
        },
        "tool-call" => BotChatBody::ToolCall {
            name: body["name"].as_str().unwrap_or_default().to_owned(),
            state: body["state"].as_str().unwrap_or("running").to_owned(),
            input: one_line(&body["input"]),
            output: body["output"]["head"].as_str().map(|o| cut(o, OUTPUT_MAX)),
        },
        "diff" => BotChatBody::Diff {
            path: body["path"].as_str().unwrap_or_default().to_owned(),
            summary: diff_summary(&body["patch"]),
        },
        "approval" => BotChatBody::Approval {
            title: body["title"].as_str().unwrap_or_default().to_owned(),
            options: options_of(&body["options"]),
            resolved: resolved(body),
        },
        "question" => {
            let (questions, single) = questions_of(body);
            BotChatBody::Question {
                questions,
                resolved: resolved(body),
                single,
            }
        }
        "status" => match body["text"].as_str() {
            Some(text) => BotChatBody::Status {
                text: text.to_owned(),
            },
            None => other(),
        },
        "turn" => match body["state"].as_str() {
            Some(state) => BotChatBody::Turn {
                state: state.to_owned(),
            },
            None => other(),
        },
        _ => other(),
    })
}

/// A row of the session's own agent. A row a subagent wrote names it (`agentId`) and is left out, as Orca's own chat draws the rows of the root agent only.
fn item_of(item: &Value) -> Option<BotChatItem> {
    if !item["agentId"].is_null() {
        return None;
    }
    Some(BotChatItem {
        item_id: item["itemId"].as_str()?.to_owned(),
        revision: number_of(&item["revision"]),
        sequence: number_of(&item["sequence"]),
        observed_at: number_of(&item["observedAt"]),
        body: body_of(&item["body"])?,
    })
}

fn items_of(items: &Value) -> Vec<BotChatItem> {
    items
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(item_of)
        .collect()
}

fn ids_of(ids: &Value) -> Option<Vec<String>> {
    ids.as_array().map(|ids| {
        ids.iter()
            .filter_map(|id| id.as_str().map(str::to_owned))
            .collect()
    })
}

/// A page of Orca's history (the snapshot, a reset and `agentSession.history` all carry one).
#[derive(Debug, PartialEq)]
struct Page {
    items: Vec<BotChatItem>,
    has_older: bool,
    /// Of the oldest row of the page, or for a page read `before` the cursor Orca names for the next read.
    oldest: Option<BotChatCursor>,
    /// Where the journal was when the page was read: the stream goes on from here after a cut.
    newest: Option<BotChatCursor>,
    working: Option<bool>,
    actionable: Option<Vec<String>>,
}

fn page_of(page: &Value, by_next_cursor: bool) -> Page {
    let epoch = page["epoch"].as_str().unwrap_or_default();
    let raw = page["items"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let at = |sequence: Option<u64>| {
        sequence
            .filter(|_| !epoch.is_empty())
            .map(|sequence| BotChatCursor {
                epoch: epoch.to_owned(),
                sequence,
            })
    };
    let oldest_row = at(raw.iter().map(|i| number_of(&i["sequence"])).min());
    let newest_row = at(raw.iter().map(|i| number_of(&i["sequence"])).max());
    let next = by_next_cursor
        .then(|| cursor_of(&page["window"]["nextCursor"]))
        .flatten();
    Page {
        items: items_of(&page["items"]),
        has_older: page["hasOlder"] == true,
        oldest: next.or(oldest_row),
        newest: cursor_of(&page["liveCursor"])
            .or_else(|| cursor_of(&page["window"]["newest"]))
            .or(newest_row),
        working: page["working"].as_bool(),
        actionable: ids_of(&page["actionablePromptIds"]),
    }
}

/// The event of one streamed frame of `agentSession.subscribe`, and where the journal is after it (`resume`, which the stream asks from after a cut). A frame of a kind that is not known gives none.
fn event_of(result: &Value, resume: &mut Option<BotChatCursor>) -> Option<BotChatEvent> {
    match result["type"].as_str()? {
        kind @ ("snapshot" | "reset") => {
            let page = page_of(&result["page"], false);
            if let Some(newest) = page.newest {
                *resume = Some(newest);
            }
            let Page {
                items,
                has_older,
                oldest: cursor,
                working,
                actionable,
                ..
            } = page;
            Some(if kind == "snapshot" {
                BotChatEvent::Snapshot {
                    items,
                    has_older,
                    cursor,
                    working,
                    actionable,
                }
            } else {
                BotChatEvent::Reset {
                    items,
                    has_older,
                    cursor,
                    working,
                    actionable,
                }
            })
        }
        "batch" => {
            let batch = &result["batch"];
            if let Some(cursor) = cursor_of(&batch["cursor"]) {
                *resume = Some(cursor);
            }
            Some(BotChatEvent::Batch {
                items: items_of(&batch["items"]),
                removed: ids_of(&batch["removedItemIds"]).unwrap_or_default(),
                working: result["working"].as_bool(),
                actionable: ids_of(&result["actionablePromptIds"]),
            })
        }
        "end" => Some(BotChatEvent::Ended),
        "error" => Some(BotChatEvent::Error {
            message: "Orca が会話の配信を止めました".into(),
        }),
        _ => None,
    }
}

// ---- what is asked of Orca (pure) ---------------------------------------------------------

/// `bots.chat.open` makes the Home on first use and names its session; `bots.chats.open` names the session of one of the bot's chats (it is not made the active tab: `focus` is left out).
fn open_request(bot_id: &str, chat_id: Option<&str>) -> (&'static str, Value) {
    match chat_id {
        None => ("bots.chat.open", json!({"botId": bot_id})),
        Some(chat_id) => (
            "bots.chats.open",
            json!({"chatId": chat_id, "botId": bot_id}),
        ),
    }
}

fn session_id_of(answer: &Value) -> Result<String, String> {
    answer["sessionId"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| NO_SESSION.to_owned())
}

fn hold_params(session_id: &str, holder: &str) -> Value {
    json!({"sessionId": session_id, "holderId": holder})
}

/// From `resume` after a cut, else from the start (the first frame is then the snapshot). No capability is claimed, so every row comes whole.
fn subscribe_params(session_id: &str, resume: Option<&BotChatCursor>) -> Value {
    match resume {
        Some(cursor) => json!({"sessionId": session_id, "cursor": cursor}),
        None => json!({"sessionId": session_id}),
    }
}

/// `subscription` is the id of the request that subscribed: Orca names the stream after it.
fn unsubscribe_params(session_id: &str, subscription: &str) -> Value {
    json!({"sessionId": session_id, "subscriptionId": subscription})
}

fn history_params(session_id: &str, before: &BotChatCursor, limit: u32) -> Value {
    json!({
        "sessionId": session_id, "direction": "before", "cursor": before,
        "limit": limit.clamp(1, HISTORY_MAX),
    })
}

/// A page is read only when Orca says `ok`: otherwise the journal was reset and the stream sends the page to start again from.
fn history_page_of(answer: &Value) -> Result<BotChatPage, String> {
    if answer["ok"] != true {
        return Err("会話が更新されたため、読み直してください".into());
    }
    let page = page_of(&answer["page"], true);
    Ok(BotChatPage {
        items: page.items,
        has_older: page.has_older,
        cursor: page.oldest,
    })
}

fn check_id(value: &str, max: usize, message: &str) -> Result<String, String> {
    if value.is_empty()
        || value != value.trim()
        || value.chars().count() > max
        || value.chars().any(char::is_control)
    {
        return Err(message.to_owned());
    }
    Ok(value.to_owned())
}

fn check_bot(bot_id: &str) -> Result<String, String> {
    check_id(bot_id, ID_MAX, "ボットの id が正しくありません")
}

fn check_session(session_id: &str) -> Result<String, String> {
    check_id(session_id, SESSION_ID_MAX, "会話の id が正しくありません")
}

fn check_environment(environment: Option<&str>) -> Result<(), String> {
    match environment {
        Some(name) if name.trim().is_empty() => Err("接続先が正しくありません".into()),
        _ => Ok(()),
    }
}

fn check_cursor(cursor: &BotChatCursor) -> Result<(), String> {
    check_id(
        &cursor.epoch,
        SESSION_ID_MAX,
        "会話の位置が正しくありません",
    )
    .map(|_| ())
}

fn check_seen(session_ids: &[String]) -> Result<(), String> {
    if session_ids.is_empty() || session_ids.len() > SEEN_MAX {
        return Err("既読にする会話の数が正しくありません".into());
    }
    session_ids
        .iter()
        .try_for_each(|id| check_session(id).map(|_| ()))
}

/// Whether the record (the text of `tsunagiai-bots.json`) names the bot for the place: `botIds` is this Mac's, and `environments` holds each saved environment's.
fn is_recorded(text: &str, environment: Option<&str>, bot_id: &str) -> bool {
    let Ok(record) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let ids = match environment {
        None => &record["botIds"],
        Some(name) => &record["environments"][name],
    };
    ids.as_array()
        .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(bot_id)))
}

// ---- the sessions that are open -----------------------------------------------------------

enum Command {
    Close,
}

struct Entry {
    environment: Option<String>,
    session_id: String,
    id: String,
    bot_id: String,
    commands: UnboundedSender<Command>,
}

/// A session that `orca_bot_chat_open` opened and `orca_bot_chat_close` (or the end of its stream) has not closed.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OpenChat {
    pub id: String,
    pub bot_id: String,
}

#[derive(Default)]
struct Table(Vec<Entry>);

impl Table {
    fn find(&self, environment: Option<&str>, session_id: &str) -> Option<&Entry> {
        self.0
            .iter()
            .find(|e| e.environment.as_deref() == environment && e.session_id == session_id)
    }

    /// Takes `entry` as the chat of its session, and tells the one it replaces to close (a session is read by one stream).
    fn put(&mut self, entry: Entry) {
        if let Some(at) = self
            .0
            .iter()
            .position(|e| e.environment == entry.environment && e.session_id == entry.session_id)
        {
            let _ = self.0.remove(at).commands.send(Command::Close);
        }
        self.0.push(entry);
    }

    /// Takes the chat `id` out of the table. A stream that ends late must not take out the chat that replaced it, so it is named by its id.
    fn take(&mut self, id: &str) -> Option<Entry> {
        let at = self.0.iter().position(|e| e.id == id)?;
        Some(self.0.remove(at))
    }
}

static OPEN: Mutex<Table> = Mutex::new(Table(Vec::new()));
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn table() -> std::sync::MutexGuard<'static, Table> {
    OPEN.lock().unwrap_or_else(|e| e.into_inner())
}

/// The check the writes of a chat make first: they reach only a session that this module opened, so only the chat of a recorded bot. `environment` is none for this Mac.
pub(crate) fn require_open(
    environment: Option<&str>,
    session_id: &str,
) -> Result<OpenChat, String> {
    open_in(&table(), environment, session_id)
}

fn open_in(table: &Table, environment: Option<&str>, session_id: &str) -> Result<OpenChat, String> {
    table
        .find(environment, session_id)
        .map(|e| OpenChat {
            id: e.id.clone(),
            bot_id: e.bot_id.clone(),
        })
        .ok_or_else(|| NOT_OPEN.to_owned())
}

/// `session_ids` without the ones that are not open for the place; none left is an error and nothing is sent.
fn open_ones(
    table: &Table,
    environment: Option<&str>,
    session_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let open: Vec<String> = session_ids
        .into_iter()
        .filter(|id| open_in(table, environment, id).is_ok())
        .collect();
    if open.is_empty() {
        return Err(NOT_OPEN.to_owned());
    }
    Ok(open)
}

// ---- the stream ---------------------------------------------------------------------------

/// Why a connection ended: `event` is what the screen is told, `last` says that the stream does not start again, `refused` that Orca answered a call with a refusal, and `log` is what the app's log keeps (Orca's message too).
struct Failure {
    event: BotChatEvent,
    last: bool,
    refused: bool,
    log: String,
}

fn error_event(message: String) -> BotChatEvent {
    BotChatEvent::Error { message }
}

fn broken(message: &str) -> Failure {
    Failure {
        event: error_event(message.into()),
        last: false,
        refused: false,
        log: message.into(),
    }
}

/// The stream of one chat: the session Orca names, the holder it is held under, and whose log lines it writes.
struct Stream {
    session_id: String,
    holder: String,
    log: Subject,
}

/// What ended a connection that served until its screen or its chat closed.
enum Served {
    Closed,
    ScreenGone,
}

/// Best effort: closing the socket ends the subscription anyway.
async fn let_go(link: &mut WsLink, session_id: &str, holder: &str, subscription: &str) {
    let _ = link
        .send_request(
            "agentSession.unsubscribe",
            unsubscribe_params(session_id, subscription),
        )
        .await;
    let _ = link
        .send_request("agentSession.release", hold_params(session_id, holder))
        .await;
}

struct Reading<'a> {
    session_id: &'a str,
    holder: &'a str,
    /// Where the journal was at the last frame.
    resume: &'a mut Option<BotChatCursor>,
    /// Failures in a row, with no frame between.
    failures: &'a mut usize,
    /// The refusals of Orca (an answer of `ok: false`) in a row, with no frame between.
    refusals: &'a mut usize,
}

impl Reading<'_> {
    /// `method` is the call of Orca that failed, for the log.
    fn refused(&mut self, method: &str, error: LinkError) -> Failure {
        let refusal = matches!(error, LinkError::Remote(..));
        if refusal {
            *self.refusals += 1;
        }
        let log = format!("{method}: {}", log_text(&error));
        Failure {
            event: error_event(reason_of(error)),
            last: *self.refusals >= REFUSALS_MAX,
            refused: refusal,
            log,
        }
    }

    fn framed(&mut self) {
        *self.failures = 0;
        *self.refusals = 0;
    }
}

/// Holds the session, subscribes, and gives each frame to the screen until the chat is closed, the screen is gone, or the connection fails.
async fn serve(
    link: &mut WsLink,
    reading: &mut Reading<'_>,
    commands: &mut UnboundedReceiver<Command>,
    sink: &mut impl FnMut(BotChatEvent) -> bool,
) -> Result<Served, Failure> {
    let (session_id, holder) = (reading.session_id, reading.holder);
    link.request("agentSession.hold", hold_params(session_id, holder))
        .await
        .map_err(|e| reading.refused("agentSession.hold", e))?;
    let subscription = link
        .send_request(
            "agentSession.subscribe",
            subscribe_params(session_id, reading.resume.as_ref()),
        )
        .await
        .map_err(|e| reading.refused("agentSession.subscribe", e))?;
    loop {
        let silence = link.silence_deadline();
        tokio::select! {
            command = commands.recv() => {
                let_go(link, session_id, holder, &subscription).await;
                let _ = command;
                return Ok(Served::Closed);
            }
            () = sleep_until(silence) => return Err(broken("接続先からの応答が途絶えました")),
            response = link.next_response() => {
                let Some(response) = response.map_err(|m| broken(&m))? else {
                    continue;
                };
                if response["id"] != subscription.as_str() {
                    continue;
                }
                let result = crate::orca_link::result_of(&response)
                    .map_err(|e| reading.refused("agentSession.subscribe", e))?;
                let Some(event) = event_of(&result, reading.resume) else {
                    continue;
                };
                // The end of the stream is a failure of this connection, told once by the caller with its wait; it is no frame that shows Orca well.
                if matches!(event, BotChatEvent::Ended | BotChatEvent::Error { .. }) {
                    return Err(Failure {
                        event,
                        last: false,
                        refused: false,
                        log: "Orca が配信を終えました".into(),
                    });
                }
                reading.framed();
                if !sink(event) {
                    let_go(link, session_id, holder, &subscription).await;
                    return Ok(Served::ScreenGone);
                }
            }
        }
    }
}

/// A cut is one line however long Orca stays away (`failures` is the failures in a row), and a refusal of Orca is a line each time, at most `REFUSALS_MAX` of them.
fn note_failure(log: &Subject, failure: &Failure, failures: usize) {
    if failure.last {
        log.error(
            "chat",
            "配信を終了",
            &format!("{REFUSALS_MAX} 回続けて拒否: {}", failure.log),
        );
    } else if failure.refused {
        log.error("chat", "Orca が拒否", &failure.log);
    } else if failures == 0 {
        log.warn("chat", "配信が途切れ再接続", &failure.log);
    }
}

/// Serves on `first`, the connection that named the session, and again on a new one (`open`) after each failure and a growing wait, until the screen closes the chat or goes, or Orca refuses `REFUSALS_MAX` times in a row.
/// While disconnected the screen is told once for each failure, and the stream asks from the last cursor, so the rows it missed come as batches.
async fn run_loop<F, Fut>(
    mut first: Option<WsLink>,
    mut open: F,
    stream: Stream,
    mut commands: UnboundedReceiver<Command>,
    mut sink: impl FnMut(BotChatEvent) -> bool,
    wait: fn(usize) -> Duration,
) where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<WsLink, String>>,
{
    let (mut resume, mut failures, mut refusals) = (None, 0, 0);
    loop {
        let link = match first.take() {
            Some(link) => Ok(link),
            None => open().await,
        };
        let failure = match link {
            Ok(mut link) => {
                let mut reading = Reading {
                    session_id: &stream.session_id,
                    holder: &stream.holder,
                    resume: &mut resume,
                    failures: &mut failures,
                    refusals: &mut refusals,
                };
                match serve(&mut link, &mut reading, &mut commands, &mut sink).await {
                    Ok(_) => return,
                    Err(failure) => failure,
                }
            }
            Err(reason) => Failure {
                log: reason.clone(),
                event: error_event(reason),
                last: false,
                refused: false,
            },
        };
        note_failure(&stream.log, &failure, failures);
        if !sink(failure.event) || failure.last {
            return;
        }
        let until = Instant::now() + wait(failures);
        failures += 1;
        tokio::select! {
            () = sleep_until(until) => {}
            _ = commands.recv() => return,
        }
    }
}

/// Orca refuses every `agentSession.*` call of a paired computer that does not claim structured sessions (`structured_agent_session_unsupported`, sent as `runtime_error`; #2640). Only this connection claims it: the session tabs that the other connections list change with it.
const CLAIMS: &[&str] = &["agent-session.structured.v1"];

async fn link_of(environment: Option<&str>) -> Result<WsLink, String> {
    match environment {
        None => connect_local_claiming(CLAIMS).await,
        Some(name) => connect_environment_claiming(name.to_owned(), CLAIMS).await,
    }
}

/// The session of the bot's Home, or of the chat `chat_id`, as Orca names it.
async fn session_of(
    link: &mut WsLink,
    bot_id: &str,
    chat_id: Option<&str>,
) -> Result<String, Fault> {
    let (method, params) = open_request(bot_id, chat_id);
    let answer = link
        .request(method, params)
        .await
        .map_err(|e| Fault::call(method, e))?;
    Ok(session_id_of(&answer)?)
}

fn new_holder() -> String {
    let mut random = [0u8; 8];
    // Without randomness every holder shares the fallback name, which Orca only counts as one.
    let _ = getrandom::fill(&mut random);
    let hex: String = random.iter().map(|b| format!("{b:02x}")).collect();
    format!("tsunagiai-botchat-{hex}")
}

async fn ensure_recorded(
    app: &tauri::AppHandle,
    environment: Option<&str>,
    bot_id: &str,
) -> Result<(), String> {
    ensure_recorded_in(&crate::auth::config_dir(app)?, environment, bot_id).await
}

/// `config` is the config folder, so a caller with no `AppHandle` (the push of a saved environment's PC) asks the same question.
async fn ensure_recorded_in(
    config: &std::path::Path,
    environment: Option<&str>,
    bot_id: &str,
) -> Result<(), String> {
    let path = config.join(RECORD_FILE);
    let text =
        tokio::task::spawn_blocking(move || std::fs::read_to_string(path).unwrap_or_default())
            .await
            .map_err(|e| e.to_string())?;
    if is_recorded(&text, environment, bot_id) {
        Ok(())
    } else {
        Err(NOT_RECORDED.into())
    }
}

/// The connection that names the session of a recorded bot's Home or chat, and the session.
async fn connect_chat(
    app: &tauri::AppHandle,
    environment: Option<&str>,
    bot_id: &str,
    chat_id: Option<&str>,
) -> Result<(WsLink, String), Fault> {
    ensure_recorded(app, environment, bot_id).await?;
    let mut link = link_of(environment).await?;
    let session_id = session_of(&mut link, bot_id, chat_id).await?;
    check_session(&session_id)?;
    Ok((link, session_id))
}

/// Opens the Home chat of the recorded bot `bot_id` (or its chat `chat_id`) in the place of `environment` (none: this Mac), and gives its rows through `on_event` until `orca_bot_chat_close`: `snapshot` first, then `batch`. A cut is told (`error` or `ended`) and the stream is set again after a wait.
#[tauri::command]
pub async fn orca_bot_chat_open(
    app: tauri::AppHandle,
    environment: Option<String>,
    bot_id: String,
    chat_id: Option<String>,
    on_event: tauri::ipc::Channel<BotChatEvent>,
) -> Result<BotChatOpened, String> {
    check_environment(environment.as_deref())?;
    let bot_id = check_bot(&bot_id)?;
    let chat_id = chat_id
        .map(|id| check_id(&id, SESSION_ID_MAX, "チャットの id が正しくありません"))
        .transpose()?;
    let log = Subject::of_app(&app, &bot_id, environment.as_deref());
    let (link, session_id) =
        connect_chat(&app, environment.as_deref(), &bot_id, chat_id.as_deref())
            .await
            .map_err(|fault| log.failed("chat", "チャットを開けませんでした", fault))?;
    let id = format!("botchat-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let (commands, receiver) = unbounded_channel();
    table().put(Entry {
        environment: environment.clone(),
        session_id: session_id.clone(),
        id: id.clone(),
        bot_id,
        commands,
    });
    let ended_id = id.clone();
    let reconnect = environment.clone();
    log.info(
        "chat",
        if chat_id.is_some() {
            "チャットを開きました"
        } else {
            "Home Chat を開きました"
        },
    );
    let stream = Stream {
        session_id: session_id.clone(),
        holder: new_holder(),
        log: log.clone(),
    };
    tauri::async_runtime::spawn(async move {
        run_loop(
            Some(link),
            move || {
                let environment = reconnect.clone();
                async move { link_of(environment.as_deref()).await }
            },
            stream,
            receiver,
            move |event| on_event.send(event).is_ok(),
            backoff,
        )
        .await;
        table().take(&ended_id);
        log.info("chat", "チャットを閉じました");
    });
    Ok(BotChatOpened { id, session_id })
}

/// Reads up to `limit` (1 to 200) rows before `before`, the `cursor` of the snapshot or of the last page; only of a session that is open.
#[tauri::command]
pub async fn orca_bot_chat_history(
    environment: Option<String>,
    session_id: String,
    before: BotChatCursor,
    limit: u32,
) -> Result<BotChatPage, String> {
    check_environment(environment.as_deref())?;
    check_session(&session_id)?;
    check_cursor(&before)?;
    require_open(environment.as_deref(), &session_id)?;
    let mut link = link_of(environment.as_deref()).await?;
    let answer = link
        .request(
            "agentSession.history",
            history_params(&session_id, &before, limit),
        )
        .await
        .map_err(reason_of)?;
    history_page_of(&answer)
}

/// Closes the chat `id` (the id `orca_bot_chat_open` gave): its subscription and its hold are given back and its stream ends. A chat that is not open is no error: the page may close one that ended itself.
#[tauri::command]
pub async fn orca_bot_chat_close(id: String) -> Result<(), String> {
    if let Some(entry) = table().take(&id) {
        let _ = entry.commands.send(Command::Close);
    }
    Ok(())
}

/// Marks the chats `session_ids` (1 to 100) seen in Orca, as its own screen does when a chat is shown. Only the ones this module has open are marked, so the call never reaches a session that is not the chat of a recorded bot.
#[tauri::command]
pub async fn orca_bot_chat_seen(
    environment: Option<String>,
    session_ids: Vec<String>,
) -> Result<(), String> {
    check_environment(environment.as_deref())?;
    check_seen(&session_ids)?;
    let session_ids = open_ones(&table(), environment.as_deref(), session_ids)?;
    let mut link = link_of(environment.as_deref()).await?;
    link.request("bots.chats.seen", json!({"sessionIds": session_ids}))
        .await
        .map(|_| ())
        .map_err(reason_of)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::{
        orca_e2ee::testing::Desktop,
        orca_link::ws_testing::{bind, FakeDesktop},
    };

    type Seen<T> = Arc<Mutex<Vec<T>>>;

    fn at(epoch: &str, sequence: u64) -> BotChatCursor {
        BotChatCursor {
            epoch: epoch.into(),
            sequence,
        }
    }

    fn row(id: &str, sequence: u64, body: Value) -> Value {
        json!({"itemId": id, "revision": 2, "sequence": sequence, "observedAt": 1_700_000_000_000u64, "body": body})
    }

    fn message(role: &str, texts: &[&str]) -> Value {
        let blocks: Vec<Value> = texts
            .iter()
            .map(|t| json!({"type": "text", "text": t}))
            .collect();
        json!({"kind": "message", "role": role, "blocks": blocks})
    }

    fn body(value: Value) -> BotChatBody {
        body_of(&value).unwrap()
    }

    #[test]
    fn a_message_is_its_text_blocks_joined_and_keeps_orcas_mark_of_the_kickoff() {
        let mut kickoff = message("user", &["Orca: you were just created."]);
        kickoff["origin"] = json!("bot-created");
        let mut with_image = message("assistant", &["こんにちは！", "二つ目"]);
        with_image["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type": "image-ref", "path": "/x.png"}));
        assert_eq!(
            body(kickoff),
            BotChatBody::Message {
                role: "user".into(),
                text: "Orca: you were just created.".into(),
                origin: Some("bot-created".into())
            }
        );
        assert_eq!(
            body(with_image),
            BotChatBody::Message {
                role: "assistant".into(),
                text: "こんにちは！\n二つ目".into(),
                origin: None
            }
        );
    }

    #[test]
    fn a_tool_call_is_one_line_and_its_output_is_cut() {
        let long = "x".repeat(OUTPUT_MAX + 10);
        let call = body(
            json!({"kind": "tool-call", "name": "Bash", "state": "completed",
            "input": {"command": "ls\n  -la"}, "output": {"head": long, "truncated": false, "byteLength": 5000, "digest": "d"}}),
        );
        let BotChatBody::ToolCall {
            name,
            state,
            input,
            output,
        } = call
        else {
            panic!()
        };
        assert_eq!((name.as_str(), state.as_str()), ("Bash", "completed"));
        assert_eq!(input, r#"{"command":"ls\n -la"}"#);
        assert_eq!(output.unwrap().chars().count(), OUTPUT_MAX + 1);
        let running = body(json!({"kind": "tool-call", "name": "Read", "input": "a  b\nc"}));
        assert_eq!(
            running,
            BotChatBody::ToolCall {
                name: "Read".into(),
                state: "running".into(),
                input: "a b c".into(),
                output: None
            }
        );
        assert_eq!(
            one_line(&json!("y".repeat(300))).chars().count(),
            INPUT_MAX + 1
        );
        assert_eq!(one_line(&Value::Null), "");
    }

    #[test]
    fn a_diff_says_the_lines_it_adds_and_takes_away() {
        let patch =
            json!({"head": "--- a\n+++ b\n@@\n-old\n+new\n+more\n context", "truncated": true});
        assert_eq!(
            body(json!({"kind": "diff", "path": "src/a.rs", "patch": patch})),
            BotChatBody::Diff {
                path: "src/a.rs".into(),
                summary: "+2 -1…".into()
            }
        );
    }

    #[test]
    fn an_approval_and_a_question_are_resolved_once_their_resolution_is_not_pending() {
        let options =
            json!([{"id": "allow", "label": "Allow", "intent": "allow_once"}, {"id": "no"}]);
        let pending = body(
            json!({"kind": "approval", "title": "Run ls?", "options": options,
            "resolution": {"state": "pending", "selectedOptionId": null, "resolvedBy": null, "resolvedAt": null}}),
        );
        assert_eq!(
            pending,
            BotChatBody::Approval {
                title: "Run ls?".into(),
                options: vec![
                    BotChatOption {
                        id: "allow".into(),
                        label: "Allow".into()
                    },
                    BotChatOption {
                        id: "no".into(),
                        label: "no".into()
                    }
                ],
                resolved: false
            }
        );
        let answered = body(
            json!({"kind": "approval", "title": "t", "options": [], "resolution": {"state": "resolved"}}),
        );
        assert!(matches!(
            answered,
            BotChatBody::Approval { resolved: true, .. }
        ));

        let many = body(json!({"kind": "question", "question": "q", "options": [],
            "questions": [
                {"id": "q1", "question": "Which?", "multiSelect": true, "options": [{"id": "a", "label": "A"}]},
                {"id": "q2", "question": "Sure?", "multiSelect": false, "options": []}],
            "resolution": {"state": "pending"}}));
        let BotChatBody::Question {
            questions,
            resolved,
            single,
        } = many
        else {
            panic!()
        };
        assert!(!resolved && !single);
        assert_eq!(questions.len(), 2);
        assert!(questions[0].multiple && !questions[1].multiple);
        assert_eq!(questions[0].options[0].label, "A");

        let one = body(
            json!({"kind": "question", "question": "Go on?", "options": [{"id": "y", "label": "Yes"}],
            "resolution": {"state": "cancelled"}}),
        );
        let BotChatBody::Question {
            questions,
            resolved,
            single,
        } = one
        else {
            panic!()
        };
        assert!(resolved && single);
        assert_eq!(
            (questions[0].id.as_str(), questions[0].text.as_str()),
            ("", "Go on?")
        );
    }

    #[test]
    fn status_turn_and_the_rows_that_are_not_known_keep_their_kind() {
        assert_eq!(
            body(json!({"kind": "status", "text": "Compacted"})),
            BotChatBody::Status {
                text: "Compacted".into()
            }
        );
        assert_eq!(
            body(json!({"kind": "turn", "turnId": "t", "state": "running"})),
            BotChatBody::Turn {
                state: "running".into()
            }
        );
        for (value, kind) in [
            (json!({"kind": "automation-saved"}), "automation-saved"),
            (json!({"kind": "status"}), "status"),
            (json!({"kind": "message"}), "message"),
            (json!({"kind": "turn"}), "turn"),
        ] {
            assert_eq!(
                body(value),
                BotChatBody::Other {
                    orca_kind: kind.into()
                }
            );
        }
        assert!(body_of(&json!({})).is_none());
    }

    #[test]
    fn a_subagents_row_and_a_row_with_no_id_are_left_out() {
        let status = json!({"kind": "status", "text": "x"});
        let mut sub = row("i1", 1, status.clone());
        sub["agentId"] = json!("child-1");
        assert!(item_of(&sub).is_none());
        assert!(item_of(&json!({"body": status.clone()})).is_none());
        let item = item_of(&row("i2", 5, status)).unwrap();
        assert_eq!(
            (
                item.item_id.as_str(),
                item.revision,
                item.sequence,
                item.observed_at
            ),
            ("i2", 2, 5, 1_700_000_000_000)
        );
    }

    fn page(epoch: &str, rows: Vec<Value>) -> Value {
        json!({"sessionId": "s", "epoch": epoch, "items": rows, "hasOlder": true, "hasNewer": false,
               "window": {"oldest": null, "newest": null, "nextCursor": {"epoch": epoch, "sequence": 3}},
               "working": true, "actionablePromptIds": ["p1"]})
    }

    #[test]
    fn a_snapshot_gives_the_rows_the_oldest_cursor_and_where_to_resume() {
        let status = json!({"kind": "status", "text": "x"});
        let mut resume = None;
        let snapshot = json!({"type": "snapshot", "sessionId": "s", "fence": 1,
            "page": page("e1", vec![row("a", 4, status.clone()), row("b", 9, status.clone())])});
        let Some(BotChatEvent::Snapshot {
            items,
            has_older,
            cursor,
            working,
            actionable,
        }) = event_of(&snapshot, &mut resume)
        else {
            panic!()
        };
        assert_eq!(items.len(), 2);
        assert!(has_older);
        assert_eq!(cursor, Some(at("e1", 4)));
        assert_eq!(working, Some(true));
        assert_eq!(actionable, Some(vec!["p1".to_owned()]));
        assert_eq!(resume, Some(at("e1", 9)));

        let mut live = page("e1", vec![row("a", 4, status.clone())]);
        live["liveCursor"] = json!({"epoch": "e1", "sequence": 20});
        let reset = json!({"type": "reset", "reset": "epoch", "page": live});
        assert!(matches!(
            event_of(&reset, &mut resume),
            Some(BotChatEvent::Reset { .. })
        ));
        assert_eq!(resume, Some(at("e1", 20)));
    }

    #[test]
    fn a_batch_gives_its_rows_and_removals_and_moves_the_resume_cursor() {
        let mut resume = Some(at("e1", 9));
        let batch = json!({"type": "batch", "sessionId": "s",
            "batch": {"cursor": {"epoch": "e1", "sequence": 12}, "items": [row("c", 11, json!({"kind": "status", "text": "y"}))],
                      "removedItemIds": ["old"], "submissions": []},
            "actionablePromptIds": []});
        let Some(BotChatEvent::Batch {
            items,
            removed,
            working,
            actionable,
        }) = event_of(&batch, &mut resume)
        else {
            panic!()
        };
        assert_eq!(items.len(), 1);
        assert_eq!(removed, ["old"]);
        assert_eq!((working, actionable), (None, Some(vec![])));
        assert_eq!(resume, Some(at("e1", 12)));
    }

    #[test]
    fn the_end_of_the_stream_and_a_frame_that_is_not_known_are_told_apart() {
        let mut resume = Some(at("e1", 1));
        assert_eq!(
            event_of(&json!({"type": "end"}), &mut resume),
            Some(BotChatEvent::Ended)
        );
        assert!(matches!(
            event_of(&json!({"type": "error", "message": "secret"}), &mut resume),
            Some(BotChatEvent::Error { message }) if !message.contains("secret")
        ));
        assert_eq!(event_of(&json!({"type": "later-kind"}), &mut resume), None);
        assert_eq!(event_of(&json!({}), &mut resume), None);
        assert_eq!(resume, Some(at("e1", 1)));
    }

    #[test]
    fn what_is_asked_of_orca_names_the_session_the_cursor_and_the_limit() {
        assert_eq!(
            open_request("b1", None),
            ("bots.chat.open", json!({"botId": "b1"}))
        );
        assert_eq!(
            open_request("b1", Some("c9")),
            ("bots.chats.open", json!({"chatId": "c9", "botId": "b1"}))
        );
        assert_eq!(session_id_of(&json!({"sessionId": "s1"})).unwrap(), "s1");
        assert_eq!(session_id_of(&json!({})).unwrap_err(), NO_SESSION);
        assert_eq!(subscribe_params("s", None), json!({"sessionId": "s"}));
        assert_eq!(
            subscribe_params("s", Some(&at("e", 4))),
            json!({"sessionId": "s", "cursor": {"epoch": "e", "sequence": 4}})
        );
        assert_eq!(
            unsubscribe_params("s", "c3"),
            json!({"sessionId": "s", "subscriptionId": "c3"})
        );
        let params = |limit| history_params("s", &at("e", 4), limit);
        assert_eq!(params(0)["limit"], 1);
        assert_eq!(params(75)["limit"], 75);
        assert_eq!(params(900)["limit"], 200);
        assert_eq!(params(5)["direction"], "before");
        assert_eq!(params(5)["cursor"], json!({"epoch": "e", "sequence": 4}));
    }

    #[test]
    fn an_older_page_is_read_by_the_cursor_orca_names_and_a_reset_answer_is_no_page() {
        let status = json!({"kind": "status", "text": "x"});
        let answer = json!({"ok": true, "page": page("e1", vec![row("a", 8, status.clone())])});
        let got = history_page_of(&answer).unwrap();
        assert_eq!(got.items.len(), 1);
        assert!(got.has_older);
        assert_eq!(got.cursor, Some(at("e1", 3)));
        let reset = json!({"ok": false, "reset": "epoch", "page": page("e2", vec![])});
        assert!(history_page_of(&reset).is_err());
        let empty = history_page_of(&json!({"ok": true, "page": page("e1", vec![])})).unwrap();
        assert_eq!(empty.cursor, Some(at("e1", 3)));
    }

    #[test]
    fn only_a_bot_the_record_names_for_the_place_is_recorded() {
        let text = r#"{"botIds": ["m1"], "environments": {"Studio": ["s1"], "Lab": []}}"#;
        assert!(is_recorded(text, None, "m1"));
        assert!(!is_recorded(text, None, "s1"));
        assert!(is_recorded(text, Some("Studio"), "s1"));
        assert!(!is_recorded(text, Some("Studio"), "m1"));
        assert!(!is_recorded(text, Some("Lab"), "s1"));
        assert!(!is_recorded(text, Some("None"), "s1"));
        assert!(is_recorded(r#"{"botIds": ["old"]}"#, None, "old"));
        assert!(!is_recorded("not json", None, "m1"));
        assert!(!is_recorded("", None, "m1"));
    }

    #[test]
    fn ids_cursors_and_the_sessions_to_mark_seen_are_checked() {
        assert!(check_bot("b1").is_ok());
        for bad in ["", " b", "b ", "a\nb"] {
            assert!(check_bot(bad).is_err(), "{bad:?}");
        }
        assert!(check_bot(&"x".repeat(ID_MAX + 1)).is_err());
        assert!(check_session(&"x".repeat(SESSION_ID_MAX)).is_ok());
        assert!(check_environment(Some("Studio")).is_ok());
        assert!(check_environment(None).is_ok());
        assert!(check_environment(Some(" ")).is_err());
        assert!(check_cursor(&at("e", 0)).is_ok());
        assert!(check_cursor(&at("", 0)).is_err());
        let ids = |n: usize| (0..n).map(|i| format!("s{i}")).collect::<Vec<_>>();
        assert!(check_seen(&ids(0)).is_err());
        assert!(check_seen(&ids(1)).is_ok());
        assert!(check_seen(&ids(100)).is_ok());
        assert!(check_seen(&ids(101)).is_err());
        assert!(check_seen(&["ok".into(), "bad id\n".into()]).is_err());
    }

    fn entry(
        environment: Option<&str>,
        session: &str,
        id: &str,
    ) -> (Entry, UnboundedReceiver<Command>) {
        let (commands, receiver) = unbounded_channel();
        (
            Entry {
                environment: environment.map(str::to_owned),
                session_id: session.into(),
                id: id.into(),
                bot_id: format!("bot-of-{id}"),
                commands,
            },
            receiver,
        )
    }

    #[test]
    fn a_session_is_open_only_for_the_place_and_session_that_were_opened() {
        let mut table = Table::default();
        let (mac, _keep_mac) = entry(None, "s1", "botchat-1");
        let (pc, _keep_pc) = entry(Some("Studio"), "s1", "botchat-2");
        table.put(mac);
        table.put(pc);
        assert_eq!(
            open_in(&table, None, "s1").unwrap(),
            OpenChat {
                id: "botchat-1".into(),
                bot_id: "bot-of-botchat-1".into()
            }
        );
        assert_eq!(
            open_in(&table, Some("Studio"), "s1").unwrap().id,
            "botchat-2"
        );
        assert_eq!(open_in(&table, Some("Lab"), "s1").unwrap_err(), NOT_OPEN);
        assert_eq!(open_in(&table, None, "s2").unwrap_err(), NOT_OPEN);
        assert!(table.take("botchat-1").is_some());
        assert!(table.take("botchat-1").is_none());
        assert!(open_in(&table, None, "s1").is_err());
        assert!(open_in(&table, Some("Studio"), "s1").is_ok());
    }

    #[test]
    fn only_the_open_sessions_of_the_place_are_marked_seen() {
        let mut table = Table::default();
        let (mac, _keep_mac) = entry(None, "s1", "botchat-1");
        let (pc, _keep_pc) = entry(Some("Studio"), "s2", "botchat-2");
        table.put(mac);
        table.put(pc);
        let ids = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<Vec<_>>();
        assert_eq!(
            open_ones(&table, None, ids(&["s1", "s2", "other"])).unwrap(),
            ["s1"]
        );
        assert_eq!(
            open_ones(&table, Some("Studio"), ids(&["s1", "s2"])).unwrap(),
            ["s2"]
        );
        assert_eq!(
            open_ones(&table, None, ids(&["s2", "other"])).unwrap_err(),
            NOT_OPEN
        );
    }

    #[test]
    fn opening_a_session_again_closes_the_stream_that_held_it_and_a_late_end_leaves_the_new_one() {
        let mut table = Table::default();
        let (first, mut first_commands) = entry(None, "s1", "botchat-1");
        let (second, mut second_commands) = entry(None, "s1", "botchat-2");
        table.put(first);
        assert!(first_commands.try_recv().is_err());
        table.put(second);
        assert!(matches!(first_commands.try_recv(), Ok(Command::Close)));
        assert!(second_commands.try_recv().is_err());
        // The first stream ends late and asks to be forgotten by its id.
        assert!(table.take("botchat-1").is_none());
        assert_eq!(open_in(&table, None, "s1").unwrap().id, "botchat-2");
    }

    async fn until<T: Clone>(seen: &Seen<T>, count: usize) -> Vec<T> {
        for _ in 0..500 {
            if seen.lock().unwrap().len() >= count {
                return seen.lock().unwrap().clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("only {} events", seen.lock().unwrap().len());
    }

    async fn streamed(server: &mut FakeDesktop, id: &Value, result: Value) {
        server
            .send(json!({"id": id, "ok": true, "streaming": true, "result": result}))
            .await;
    }

    fn quick(_: usize) -> Duration {
        Duration::from_millis(5)
    }

    async fn linked(
        listener: &tokio::net::TcpListener,
        url: &str,
        seed: u8,
    ) -> (WsLink, FakeDesktop) {
        let key = Desktop::new([seed; 32]).public_key_b64();
        let (link, server) = tokio::join!(
            WsLink::connect(url, "device-token", &key),
            FakeDesktop::accept(listener, Desktop::new([seed; 32]), "device-token", None)
        );
        (link.ok().unwrap(), server)
    }

    fn temp_config(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-botchat-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn stream(log: Subject) -> Stream {
        Stream {
            session_id: "sess-1".into(),
            holder: "holder-1".into(),
            log,
        }
    }

    fn start(
        link: WsLink,
        url: String,
        seed: u8,
    ) -> (
        UnboundedSender<Command>,
        Seen<BotChatEvent>,
        tokio::task::JoinHandle<()>,
    ) {
        start_logged(link, url, seed, Subject::new(None, "b1", None))
    }

    fn start_logged(
        link: WsLink,
        url: String,
        seed: u8,
        log: Subject,
    ) -> (
        UnboundedSender<Command>,
        Seen<BotChatEvent>,
        tokio::task::JoinHandle<()>,
    ) {
        let key = Desktop::new([seed; 32]).public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let seen: Seen<BotChatEvent> = Arc::default();
        let into = seen.clone();
        let task = tokio::spawn(run_loop(
            Some(link),
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            stream(log),
            receiver,
            move |event| {
                into.lock().unwrap().push(event);
                true
            },
            quick,
        ));
        (commands, seen, task)
    }

    async fn hold_and_subscribe(server: &mut FakeDesktop) -> Value {
        let hold = server.request().await;
        assert_eq!(hold["method"], "agentSession.hold");
        assert_eq!(
            hold["params"],
            json!({"sessionId": "sess-1", "holderId": "holder-1"})
        );
        server
            .send(json!({"id": hold["id"], "ok": true, "result": {"held": true}}))
            .await;
        let subscribe = server.request().await;
        assert_eq!(subscribe["method"], "agentSession.subscribe");
        subscribe
    }

    #[tokio::test]
    async fn the_chat_holds_subscribes_gives_its_rows_and_lets_go_in_order_when_closed() {
        let (listener, url) = bind().await;
        let (link, mut server) = linked(&listener, &url, 51).await;
        let (commands, seen, task) = start(link, url, 51);
        let subscribe = hold_and_subscribe(&mut server).await;
        assert_eq!(subscribe["params"], json!({"sessionId": "sess-1"}));
        let id = subscribe["id"].clone();
        let status = json!({"kind": "status", "text": "x"});
        streamed(
            &mut server,
            &id,
            json!({"type": "snapshot", "sessionId": "sess-1", "fence": 1,
                   "page": page("e1", vec![row("a", 4, status.clone())])}),
        )
        .await;
        streamed(
            &mut server,
            &id,
            json!({"type": "batch", "sessionId": "sess-1",
                   "batch": {"cursor": {"epoch": "e1", "sequence": 5}, "items": [row("b", 5, status)], "removedItemIds": [], "submissions": []}}),
        )
        .await;
        let events = until(&seen, 2).await;
        assert!(matches!(&events[0], BotChatEvent::Snapshot { items, .. } if items.len() == 1));
        assert!(matches!(&events[1], BotChatEvent::Batch { items, .. } if items[0].item_id == "b"));

        commands.send(Command::Close).ok().unwrap();
        let unsubscribe = server.request().await;
        assert_eq!(unsubscribe["method"], "agentSession.unsubscribe");
        assert_eq!(
            unsubscribe["params"],
            json!({"sessionId": "sess-1", "subscriptionId": id})
        );
        let release = server.request().await;
        assert_eq!(release["method"], "agentSession.release");
        assert_eq!(
            release["params"],
            json!({"sessionId": "sess-1", "holderId": "holder-1"})
        );
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_cut_is_told_and_the_stream_is_set_again_from_the_last_cursor() {
        let (listener, url) = bind().await;
        let (link, mut server) = linked(&listener, &url, 52).await;
        let config = temp_config("cut");
        let log = Subject::new(
            Some(config.clone()),
            "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa",
            None,
        );
        let (commands, seen, task) = start_logged(link, url, 52, log);
        let subscribe = hold_and_subscribe(&mut server).await;
        let id = subscribe["id"].clone();
        let status = json!({"kind": "status", "text": "x"});
        streamed(
            &mut server,
            &id,
            json!({"type": "snapshot", "sessionId": "sess-1", "fence": 1,
                   "page": page("e1", vec![row("a", 4, status.clone())])}),
        )
        .await;
        streamed(
            &mut server,
            &id,
            json!({"type": "batch", "sessionId": "sess-1",
                   "batch": {"cursor": {"epoch": "e1", "sequence": 9}, "items": [], "removedItemIds": [], "submissions": []}}),
        )
        .await;
        until(&seen, 2).await;
        drop(server);
        let events = until(&seen, 3).await;
        assert!(matches!(&events[2], BotChatEvent::Error { message } if !message.is_empty()));

        let mut again =
            FakeDesktop::accept(&listener, Desktop::new([52; 32]), "device-token", None).await;
        let subscribe = hold_and_subscribe(&mut again).await;
        assert_eq!(
            subscribe["params"],
            json!({"sessionId": "sess-1", "cursor": {"epoch": "e1", "sequence": 9}})
        );
        streamed(
            &mut again,
            &subscribe["id"],
            json!({"type": "reset", "reset": "epoch", "page": page("e2", vec![row("z", 1, status)])}),
        )
        .await;
        let events = until(&seen, 4).await;
        assert!(matches!(&events[3], BotChatEvent::Reset { .. }));
        commands.send(Command::Close).ok().unwrap();
        assert_eq!(again.request().await["method"], "agentSession.unsubscribe");
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        let logged = crate::app_log::read(&config).unwrap();
        assert_eq!(
            logged.len(),
            1,
            "one line for the cut and none for the frames: {logged:?}"
        );
        assert_eq!(logged[0].source, "bot:chat");
        assert_eq!(logged[0].level, crate::app_log::LogLevel::Warn);
        assert!(
            logged[0].message.contains("bot=0f3a9c1e place=local"),
            "{}",
            logged[0].message
        );
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn the_end_of_orcas_stream_is_told_and_the_stream_is_subscribed_again() {
        let (listener, url) = bind().await;
        let (link, mut server) = linked(&listener, &url, 53).await;
        let (commands, seen, task) = start(link, url, 53);
        let subscribe = hold_and_subscribe(&mut server).await;
        streamed(&mut server, &subscribe["id"], json!({"type": "end"})).await;
        assert_eq!(until(&seen, 1).await, [BotChatEvent::Ended]);
        drop(server);
        let mut again =
            FakeDesktop::accept(&listener, Desktop::new([53; 32]), "device-token", None).await;
        assert_eq!(
            hold_and_subscribe(&mut again).await["params"],
            json!({"sessionId": "sess-1"})
        );
        commands.send(Command::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn orca_that_keeps_refusing_ends_the_stream_and_its_message_is_never_shown() {
        let (listener, url) = bind().await;
        let (link, mut server) = linked(&listener, &url, 54).await;
        let config = temp_config("refused");
        let log = Subject::new(Some(config.clone()), "b1", Some("pc-a"));
        let (_commands, seen, task) = start_logged(link, url, 54, log);
        for round in 0..REFUSALS_MAX {
            let hold = server.request().await;
            assert_eq!(hold["method"], "agentSession.hold");
            server
                .send(json!({"id": hold["id"], "ok": false, "error": {"code": "agent_session_gone", "message": "secret"}}))
                .await;
            if round + 1 < REFUSALS_MAX {
                server =
                    FakeDesktop::accept(&listener, Desktop::new([54; 32]), "device-token", None)
                        .await;
            }
        }
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        let events = seen.lock().unwrap().clone();
        assert_eq!(events.len(), REFUSALS_MAX);
        assert!(events.iter().all(|e| matches!(e,
            BotChatEvent::Error { message } if message.contains("agent_session_gone") && !message.contains("secret"))));
        let logged = crate::app_log::read(&config).unwrap();
        assert_eq!(logged.len(), REFUSALS_MAX);
        assert!(logged
            .iter()
            .all(|e| e.level == crate::app_log::LogLevel::Error));
        let (ended, refused): (Vec<_>, Vec<_>) = logged
            .iter()
            .partition(|e| e.message.contains("配信を終了"));
        assert_eq!(ended.len(), 1);
        assert_eq!(refused.len(), REFUSALS_MAX - 1);
        for line in &logged {
            assert!(
                line.message.contains(
                    "agentSession.hold: Orca がエラーを返しました（agent_session_gone）: secret"
                ),
                "{}",
                line.message
            );
            assert!(
                line.message.contains("bot=b1 place=pc-a"),
                "{}",
                line.message
            );
        }
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn a_screen_that_is_gone_ends_the_stream_after_it_lets_go() {
        let (listener, url) = bind().await;
        let (link, mut server) = linked(&listener, &url, 55).await;
        let (_commands, receiver) = unbounded_channel::<Command>();
        let task = tokio::spawn(run_loop(
            Some(link),
            || async { Err::<WsLink, String>("none".into()) },
            stream(Subject::new(None, "b1", None)),
            receiver,
            |_| false,
            quick,
        ));
        let subscribe = hold_and_subscribe(&mut server).await;
        streamed(&mut server, &subscribe["id"], json!({"type": "end"})).await;
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn the_session_of_the_home_or_of_a_chat_is_the_one_orca_names() {
        let (listener, url) = bind().await;
        let (mut link, mut server) = linked(&listener, &url, 56).await;
        let ask = tokio::spawn(async move {
            let home = session_of(&mut link, "b1", None).await;
            let chat = session_of(&mut link, "b1", Some("c9")).await;
            (home, chat)
        });
        let home = server.request().await;
        assert_eq!(
            (home["method"].as_str(), &home["params"]),
            (Some("bots.chat.open"), &json!({"botId": "b1"}))
        );
        server
            .send(json!({"id": home["id"], "ok": true, "result": {"sessionId": "s-home"}}))
            .await;
        let chat = server.request().await;
        assert_eq!(chat["method"], "bots.chats.open");
        assert_eq!(chat["params"], json!({"chatId": "c9", "botId": "b1"}));
        server
            .send(json!({"id": chat["id"], "ok": true, "result": {"bot": "B", "chatId": "c9", "sessionId": "s-chat", "focused": false}}))
            .await;
        let (home, chat) = ask.await.unwrap();
        assert_eq!(
            (home.unwrap().as_str(), chat.unwrap().as_str()),
            ("s-home", "s-chat")
        );
    }
}
