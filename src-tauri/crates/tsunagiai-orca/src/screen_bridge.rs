use std::{
    collections::{BTreeMap, HashMap},
    future::Future,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(unix)]
use tokio::{
    io::AsyncWriteExt,
    net::{UnixListener, UnixStream},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt},
    sync::oneshot,
    time::timeout,
};
#[cfg(test)]
use ts_rs::TS;

use crate::{formation_server::PushRequest, gmail};

pub type Fields = BTreeMap<String, String>;

pub const SOCKET_FILE: &str = "screen-bridge.sock";
const ASK_EVENT: &str = "screen-bridge-ask";
const CHANGED_EVENT: &str = "screen-bridge-changed";

pub struct Rules {
    pub targets: &'static [&'static str],
    pub changes: &'static [&'static str],
    pub wait: Duration,
}

pub const RULES: Rules = Rules {
    targets: &[
        "calendar-slots",
        "calendar-form",
        "todo-prompt",
        "slack-thread",
        "mail-draft",
        "preview-open",
        "terminal-open",
        "release-open",
    ],
    changes: &[
        "todo",
        "calendar",
        "calendar-shown",
        "project-groups",
        "bots",
    ],
    wait: Duration::from_secs(5),
};

const MAX_FIELDS: usize = 8;
const MAX_NAME: usize = 32;
const MAX_TEXT: usize = 10_000;
const MAX_LINE: usize = 1024 * 1024;
/// Longer than `RULES.wait`, so that the app's own error comes first. It is also how long the app waits for the line of a request.
const CALL_TIMEOUT: Duration = Duration::from_secs(8);
/// How long a client waits for `db_query`: the longest run of the app (`database::query::RUN_LIMIT`: the script of a connection that is not open, 120 seconds, its login, 15, the connection of the query, 15, and the statement, 35), with room to spare.
const DB_QUERY_TIMEOUT: Duration = Duration::from_secs(190);
/// How long a client waits for `teammate_start`, `teammate_stop`, `teammate_send`, `teammate_check` and `teammate_status` (#1958, #1995, #2003, #2030): the lists of Orca (`READ_TIMEOUT`, 15 seconds, up to four times), `drop_prompt` (15 seconds) and the launch (`WRITE_TIMEOUT`, 60 seconds), with room to spare.
const TEAMMATE_TIMEOUT: Duration = Duration::from_secs(150);
/// How long a client waits for a `teammate_start` with a `branch` (#1958, #2031): the same, and the creation of the worktree before the launch (`orca worktree create`, `WRITE_TIMEOUT`, 60 seconds), with room to spare.
const TEAMMATE_BRANCH_TIMEOUT: Duration = Duration::from_secs(210);
/// Longer than `document_place::TIMEOUT`, so that the app's own error comes first.
const DOCUMENT_TIMEOUT: Duration = Duration::from_secs(130);
/// Longer than the app's own wait for Orca (`bots.create` over the pairing connection: its handshake, 10 seconds, its creation, 15, and the image's registration, 15: 40 seconds), so that the app's error comes first.
const BOT_TIMEOUT: Duration = Duration::from_secs(45);
/// Longer than the app's own wait for Orca in `bot_send` (A-66, #2635: its handshake, 10 seconds, `bots.chat.open`, 15, the read of the fence, 15, and the send, 15: 55 seconds), so that the app's error comes first.
const BOT_CHAT_TIMEOUT: Duration = Duration::from_secs(60);
pub const RESULT_FIELD: &str = "result";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// The longest path of a socket that `sockaddr_un` holds (104 bytes on macOS, with the NUL).
#[cfg(unix)]
const MAX_SOCKET_PATH: usize = 100;

const NOT_RUNNING: &str = "つなぎAIが動いていません。アプリを起動してから、もう一度試してください";

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    /// The fields of `target` as the screen holds them now.
    Read { target: String },
    /// Replaces the text of each named field of `target`; the fields not named stay.
    Write { target: String, fields: Fields },
    /// Something changed (a name of `RULES.changes`, such as `todo`, `calendar` (an event), and `calendar-shown` (the calendars shown)): the screens that registered for it read again.
    Changed { what: String },
    DbQuery {
        id: String,
        database: String,
        sql: String,
    },
    /// No screen is asked: Rust validates the URL again and calls `tauri_plugin_opener`.
    OpenAuthUrl { url: String },
    TeammateStart {
        project: String,
        prompt: String,
        name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caller_terminal: Option<String>,
        /// `antigravity` and `codex` are for a project of this Mac only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch: Option<String>,
        /// Only with `branch`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort: Option<String>,
        /// Claude only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        add_dirs: Option<Vec<String>>,
        /// The group to put the project in (A-59, #2441); left out: the group of the caller's project.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        group: Option<String>,
    },
    ProjectGroupStart {
        group: String,
        prompt: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caller_terminal: Option<String>,
    },
    /// Rust closes it only when the app started it, where it runs.
    TeammateStop { terminal: String },
    TeammateSend {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        terminal: Option<String>,
        subject: String,
        body: String,
        caller_terminal: String,
        #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<String>,
    },
    /// Reads the messages that wait for the calling session's terminal `caller_terminal` (A-59, #2003): no screen is asked, Rust reads them (`teammate::check_here`); the answer's one field `result` is the JSON of the messages.
    TeammateCheck { caller_terminal: String },
    /// Reads the state of a live AI session `terminal` across this Mac or saved environments and the end of its screen (A-59, #2030, #2679): no screen is asked, Rust reads it (`teammate::status_here`); the answer's one field `result` is the JSON of `teammate::Status`.
    TeammateStatus {
        terminal: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<String>,
    },
    /// Lists live AI sessions across this Mac and every saved environment (A-59, #2678): no screen is asked, Rust reads them (`teammate::list_here`); the answer's one field `result` is the JSON of `teammate::LiveSessions`.
    TeammateList {},
    TeammateFolder {
        project: String,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<String>,
    },
    TeammateFolderRemove {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        delete_branch_if_merged_into: Option<String>,
    },
    /// Places a file of a worktree in the Documents folder of this Mac (A-62): no screen is asked, Rust does it (`document_place::place_here`); the answer's one field `result` is the absolute path of the placed file.
    DocumentPlace(crate::document_place::PlaceParams),
    /// Makes an Orca bot of this Mac (A-64): no screen is asked, Rust does it (`orca_bots::create_for_mcp`); the answer's one field `result` is the JSON `{id, name, folder}`.
    BotCreate {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    /// Sends a message to the Home Chat of a recorded bot (A-66, #2635): no screen is asked, Rust does it (`orca_bot_chat::by_id::send_to`). `environment` is the saved environment the bot is recorded for; left out: this Mac.
    BotSend {
        bot: String,
        body: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<String>,
    },
    /// Reads the newest messages of the Home Chat of a recorded bot (A-66, #2635): no screen is asked, Rust reads them (`orca_bot_chat::by_id::read_from`); the answer's one field `result` is the JSON of `Reading`.
    BotRead {
        bot: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        environment: Option<String>,
    },
}

/// `error` is Japanese text for the owner or the tool's caller.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ScreenAnswer {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "Record<string, string>"))]
    pub fields: Option<Fields>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error: Option<String>,
}

impl ScreenAnswer {
    fn done() -> Self {
        Self {
            ok: true,
            ..Self::default()
        }
    }

    fn failed(error: impl Into<String>) -> Self {
        Self {
            ok: false,
            fields: None,
            error: Some(error.into()),
        }
    }

    fn into_result(self) -> Result<Fields, String> {
        if self.ok {
            Ok(self.fields.unwrap_or_default())
        } else {
            Err(self
                .error
                .unwrap_or_else(|| "画面の欄を読み書きできませんでした".to_owned()))
        }
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum ScreenOp {
    Read,
    Write,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ScreenAsk {
    pub id: u32,
    pub op: ScreenOp,
    pub target: String,
    #[cfg_attr(test, ts(type = "Record<string, string>"))]
    pub fields: Fields,
}

fn check_name(kind: &str, name: &str) -> Result<(), String> {
    let ok = !name.is_empty()
        && name.len() <= MAX_NAME
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(format!(
            "{kind}の名前は、半角の小文字、数字、-、_ の 1 から {MAX_NAME} 文字にしてください"
        ))
    }
}

fn check_listed(kind: &str, name: &str, listed: &[&str]) -> Result<(), String> {
    check_name(kind, name)?;
    if listed.contains(&name) {
        Ok(())
    } else if listed.is_empty() {
        Err(format!("読み書きできる{kind}がありません"))
    } else {
        Err(format!(
            "{name} は読み書きできる{kind}ではありません（{}）",
            listed.join("、")
        ))
    }
}

pub fn check(request: &Request, rules: &Rules) -> Result<(), String> {
    match request {
        Request::Read { target } => check_listed("画面", target, rules.targets),
        Request::Changed { what } => check_listed("変更", what, rules.changes),
        Request::DbQuery { id, database, sql } => {
            crate::database::query::check_request(id, database, sql)
        }
        Request::OpenAuthUrl { url } => crate::mcp_auth::validate_auth_url(url).map(|_| ()),
        Request::TeammateStart {
            project,
            prompt,
            name,
            environment,
            agent,
            branch,
            base,
            model,
            effort,
            add_dirs,
            group,
            ..
        } => {
            crate::teammate::check(project, prompt, name.as_deref())?;
            if let Some(group) = group {
                crate::project_groups::clean_name(group)?;
            }
            let extras = teammate_extras(agent, branch, base, model, effort, add_dirs);
            crate::teammate::check_extras(&extras, environment.as_deref()).map(|_| ())
        }
        Request::ProjectGroupStart { group, prompt, .. } => {
            crate::teammate::check_group(group, prompt).map(|_| ())
        }
        Request::TeammateStop { terminal } => crate::orca_preview::check_terminal(terminal),
        Request::TeammateStatus {
            terminal,
            environment,
        } => crate::teammate::check_status(terminal, environment.as_deref()),
        Request::TeammateList {} => Ok(()),
        Request::TeammateSend {
            terminal,
            subject,
            body,
            caller_terminal,
            kind,
            environment,
        } => crate::teammate::check_send(
            terminal.as_deref(),
            caller_terminal,
            subject,
            body,
            kind.as_deref(),
            environment.as_deref(),
        )
        .map(|_| ()),
        Request::TeammateCheck { caller_terminal } => {
            crate::orca_preview::check_terminal(caller_terminal)
        }
        Request::TeammateFolder {
            project,
            name,
            branch,
            base,
        } => crate::teammate::check_folder(project, name, branch.as_deref(), base.as_deref())
            .map(|_| ()),
        Request::TeammateFolderRemove {
            name,
            delete_branch_if_merged_into,
        } => {
            crate::teammate::check_folder_name(name)?;
            crate::teammate::check_merged_into(delete_branch_if_merged_into.as_deref()).map(|_| ())
        }
        Request::DocumentPlace(params) => crate::document_place::check_place(params),
        Request::BotCreate { name, role } => {
            crate::orca_bots::check_name(name)?;
            crate::orca_bots::check_purpose(role.as_deref().unwrap_or_default()).map(|_| ())
        }
        Request::BotSend {
            bot,
            body,
            environment,
        } => crate::orca_bot_chat::by_id::check_send(bot, body, environment.as_deref()).map(|_| ()),
        Request::BotRead {
            bot,
            limit,
            environment,
        } => {
            crate::orca_bot_chat::by_id::check_read(bot, *limit, environment.as_deref()).map(|_| ())
        }
        Request::Write { target, fields } => {
            check_listed("画面", target, rules.targets)?;
            if target == crate::release_open::OPEN_TARGET {
                return crate::release_open::check_release_open(fields);
            }
            // Only the app names the environment of a request to open a preview or terminal: it knows it from the connection a push came through (A-45, A-60).
            if (target == crate::orca_preview::OPEN_TARGET
                || target == crate::terminal_open::OPEN_TARGET)
                && fields.contains_key(crate::orca_preview::OPEN_ENVIRONMENT)
            {
                return Err(format!(
                    "欄 {} は書き込めません",
                    crate::orca_preview::OPEN_ENVIRONMENT
                ));
            }
            if fields.is_empty() {
                return Err("書き込む欄がありません".to_owned());
            }
            if fields.len() > MAX_FIELDS {
                return Err(format!("一度に書き込める欄は {MAX_FIELDS} までです"));
            }
            for (name, text) in fields {
                check_name("欄", name)?;
                let length = text.chars().count();
                if length > MAX_TEXT {
                    return Err(format!(
                        "欄 {name} の文は {MAX_TEXT} 文字までです（{length} 文字）"
                    ));
                }
            }
            if target == crate::terminal_open::OPEN_TARGET {
                for name in fields.keys() {
                    if name != "path" && name != "command" {
                        return Err(format!("欄 {name} は書き込めません"));
                    }
                }
                let path = fields
                    .get("path")
                    .ok_or_else(|| "path と command が必要です".to_owned())?;
                let command = fields
                    .get("command")
                    .ok_or_else(|| "path と command が必要です".to_owned())?;
                crate::terminal_open::check_terminal_open(path, command)?;
            }
            Ok(())
        }
    }
}

#[derive(Default)]
struct PendingState {
    next: u32,
    waiting: HashMap<u32, oneshot::Sender<ScreenAnswer>>,
}

#[derive(Default)]
pub struct Pending(Mutex<PendingState>);

impl Pending {
    fn register(&self) -> (u32, oneshot::Receiver<ScreenAnswer>) {
        let mut state = self.0.lock().unwrap();
        let (sender, receiver) = oneshot::channel();
        let id = state.next;
        state.next = state.next.wrapping_add(1);
        state.waiting.insert(id, sender);
        (id, receiver)
    }

    fn answer(&self, id: u32, answer: ScreenAnswer) -> bool {
        let sender = self.0.lock().unwrap().waiting.remove(&id);
        sender.is_some_and(|sender| sender.send(answer).is_ok())
    }

    fn forget(&self, id: u32) {
        self.0.lock().unwrap().waiting.remove(&id);
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Ask(ScreenAsk),
    Changed(String),
}

async fn ask(
    pending: &Pending,
    emit: &impl Fn(Event) -> Result<(), String>,
    wait: Duration,
    op: ScreenOp,
    target: String,
    fields: Fields,
) -> ScreenAnswer {
    let (id, receiver) = pending.register();
    if let Err(e) = emit(Event::Ask(ScreenAsk {
        id,
        op,
        target,
        fields,
    })) {
        pending.forget(id);
        return ScreenAnswer::failed(e);
    }
    match timeout(wait, receiver).await {
        Ok(Ok(answer)) => answer,
        Ok(Err(_)) => ScreenAnswer::failed("画面が答えませんでした"),
        Err(_) => {
            pending.forget(id);
            ScreenAnswer::failed(
                "画面が時間内に答えませんでした。画面が開いているか確かめてください",
            )
        }
    }
}

pub async fn handle(
    pending: &Pending,
    emit: impl Fn(Event) -> Result<(), String>,
    rules: &Rules,
    request: Request,
) -> ScreenAnswer {
    if let Err(e) = check(&request, rules) {
        return ScreenAnswer::failed(e);
    }
    match request {
        Request::Changed { what } => match emit(Event::Changed(what)) {
            Ok(()) => ScreenAnswer::done(),
            Err(e) => ScreenAnswer::failed(e),
        },
        Request::Read { target } => {
            ask(
                pending,
                &emit,
                rules.wait,
                ScreenOp::Read,
                target,
                Fields::new(),
            )
            .await
        }
        Request::Write { target, fields } => {
            ask(pending, &emit, rules.wait, ScreenOp::Write, target, fields).await
        }
        Request::DbQuery { .. }
        | Request::OpenAuthUrl { .. }
        | Request::TeammateStart { .. }
        | Request::ProjectGroupStart { .. }
        | Request::TeammateStop { .. }
        | Request::TeammateSend { .. }
        | Request::TeammateCheck { .. }
        | Request::TeammateStatus { .. }
        | Request::TeammateList {}
        | Request::TeammateFolder { .. }
        | Request::TeammateFolderRemove { .. }
        | Request::DocumentPlace(_)
        | Request::BotCreate { .. }
        | Request::BotSend { .. }
        | Request::BotRead { .. } => ScreenAnswer::failed("この要求は画面に取り次げません"),
    }
}

pub fn db_answer(result: Result<String, String>) -> ScreenAnswer {
    match result {
        Ok(text) => ScreenAnswer {
            ok: true,
            fields: Some([(RESULT_FIELD.to_owned(), text)].into()),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

fn teammate_extras(
    agent: &Option<String>,
    branch: &Option<String>,
    base: &Option<String>,
    model: &Option<String>,
    effort: &Option<String>,
    add_dirs: &Option<Vec<String>>,
) -> crate::teammate::Extras {
    crate::teammate::Extras {
        agent: agent.clone(),
        branch: branch.clone(),
        base: base.clone(),
        model: model.clone(),
        effort: effort.clone(),
        add_dirs: add_dirs.clone().unwrap_or_default(),
    }
}

pub fn teammate_answer(result: Result<crate::teammate::Teammate, String>) -> ScreenAnswer {
    match result {
        Ok(teammate) => ScreenAnswer {
            ok: true,
            fields: Some(teammate.to_fields()),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn messages_answer(result: Result<Vec<crate::teammate::Message>, String>) -> ScreenAnswer {
    match result {
        Ok(messages) => ScreenAnswer {
            ok: true,
            fields: Some(crate::teammate::messages_to_fields(&messages)),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn status_answer(result: Result<crate::teammate::Status, String>) -> ScreenAnswer {
    match result {
        Ok(status) => ScreenAnswer {
            ok: true,
            fields: Some(crate::teammate::status_to_fields(&status)),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn list_answer(result: Result<crate::teammate::LiveSessions, String>) -> ScreenAnswer {
    match result {
        Ok(list) => ScreenAnswer {
            ok: true,
            fields: Some(crate::teammate::list_to_fields(&list)),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn folder_removed_answer(
    result: Result<crate::teammate::FolderRemoved, String>,
) -> ScreenAnswer {
    match result {
        Ok(removed) => ScreenAnswer {
            ok: true,
            fields: Some(crate::teammate::folder_removed_to_fields(&removed)),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn folder_answer<T: Serialize>(result: Result<T, String>) -> ScreenAnswer {
    match result {
        Ok(folder) => ScreenAnswer {
            ok: true,
            fields: Some(crate::teammate::folder_to_fields(&folder)),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

pub fn group_start_answer(result: Result<crate::teammate::GroupStart, String>) -> ScreenAnswer {
    match result {
        Ok(started) => ScreenAnswer {
            ok: true,
            fields: Some(started.to_fields()),
            error: None,
        },
        Err(e) => ScreenAnswer::failed(e),
    }
}

fn call_limit(request: &Request) -> Duration {
    match request {
        Request::ProjectGroupStart { .. } => crate::teammate::GROUP_TIMEOUT,
        Request::DbQuery { .. } => DB_QUERY_TIMEOUT,
        Request::DocumentPlace { .. } => DOCUMENT_TIMEOUT,
        Request::BotCreate { .. } => BOT_TIMEOUT,
        Request::BotSend { .. } | Request::BotRead { .. } => BOT_CHAT_TIMEOUT,
        Request::TeammateStart {
            branch: Some(_), ..
        } => TEAMMATE_BRANCH_TIMEOUT,
        Request::TeammateStart { .. }
        | Request::TeammateStop { .. }
        | Request::TeammateSend { .. }
        | Request::TeammateCheck { .. }
        | Request::TeammateStatus { .. }
        | Request::TeammateList {}
        | Request::TeammateFolder { .. }
        // The list of Orca, the removal and the branch step of #2073 together stay below it (a test checks).
        | Request::TeammateFolderRemove { .. } => TEAMMATE_TIMEOUT,
        _ => CALL_TIMEOUT,
    }
}

/// Without the check of a client's request: the app made the fields (A-45's push gives the environment of its connection).
pub async fn write_screen(app: &AppHandle, target: &str, fields: Fields) -> Result<(), String> {
    let pending = app.state::<Pending>();
    ask(
        &pending,
        &|event| emit_event(app, event),
        RULES.wait,
        ScreenOp::Write,
        target.to_owned(),
        fields,
    )
    .await
    .into_result()
    .map(|_| ())
}

/// Without the check of a client's request, as `write_screen`: the target is the app's own choice, never a value of a push.
pub async fn read_screen(app: &AppHandle, target: &str) -> Result<Fields, String> {
    let pending = app.state::<Pending>();
    ask(
        &pending,
        &|event| emit_event(app, event),
        RULES.wait,
        ScreenOp::Read,
        target.to_owned(),
        Fields::new(),
    )
    .await
    .into_result()
}

/// The push of S-7 that a saved environment's PC sends to read the open Slack thread.
pub const SLACK_THREAD_METHOD: &str = "slack.thread";
const UNREADABLE_PUSH: &str = "依頼を読めませんでした";

pub fn slack_thread_push() -> PushRequest {
    PushRequest {
        method: SLACK_THREAD_METHOD.to_owned(),
        params: serde_json::json!({}),
    }
}

/// `None` for any other method, which is left to the other handlers. The request names nothing: what the PC sends is data, and the screen it reads is the app's own choice.
pub fn slack_thread_of_push(request: &PushRequest) -> Option<Result<(), String>> {
    (request.method == SLACK_THREAD_METHOD).then(|| match &request.params {
        serde_json::Value::Null => Ok(()),
        serde_json::Value::Object(map) if map.is_empty() => Ok(()),
        _ => Err(UNREADABLE_PUSH.to_owned()),
    })
}

/// A late answer, after the wait, is dropped.
#[tauri::command]
pub fn screen_bridge_answer(pending: State<'_, Pending>, id: u32, answer: ScreenAnswer) {
    pending.answer(id, answer);
}

async fn read_line(read: impl AsyncRead + Unpin) -> Result<Vec<u8>, String> {
    let mut reader = tokio::io::BufReader::new(read.take(MAX_LINE as u64 + 1));
    let mut line = Vec::new();
    let n = reader
        .read_until(b'\n', &mut line)
        .await
        .map_err(|e| format!("読めませんでした: {e}"))?;
    if n == 0 {
        return Err("接続が閉じました".to_owned());
    }
    if line.last() == Some(&b'\n') {
        line.pop();
    }
    if line.len() > MAX_LINE {
        return Err("文が大きすぎます".to_owned());
    }
    Ok(line)
}

fn line_of(answer: &ScreenAnswer) -> Vec<u8> {
    let mut line = serde_json::to_vec(answer).unwrap_or_default();
    if line.len() >= MAX_LINE {
        line =
            serde_json::to_vec(&ScreenAnswer::failed("欄の文が大きすぎます")).unwrap_or_default();
    }
    line.push(b'\n');
    line
}

pub fn socket_path(dir: &Path) -> PathBuf {
    dir.join(SOCKET_FILE)
}

pub async fn request_app(dir: &Path, request: &Request) -> Result<Fields, String> {
    check(request, &RULES)?;
    call(dir, request, call_limit(request)).await
}

#[cfg(unix)]
async fn call(dir: &Path, request: &Request, limit: Duration) -> Result<Fields, String> {
    let path = socket_path(dir);
    let work = async {
        let stream = UnixStream::connect(&path)
            .await
            .map_err(|_| NOT_RUNNING.to_owned())?;
        let (read, mut write) = stream.into_split();
        let mut line = serde_json::to_vec(request).map_err(|e| e.to_string())?;
        line.push(b'\n');
        write
            .write_all(&line)
            .await
            .map_err(|_| "つなぎAIに送れませんでした".to_owned())?;
        let answer = read_line(read)
            .await
            .map_err(|e| format!("つなぎAIの答えを読めませんでした（{e}）"))?;
        serde_json::from_slice::<ScreenAnswer>(&answer)
            .map_err(|_| "つなぎAIの答えを読めませんでした".to_owned())
    };
    timeout(limit, work)
        .await
        .map_err(|_| "つなぎAIが時間内に答えませんでした".to_owned())??
        .into_result()
}

#[cfg(not(unix))]
async fn call(_: &Path, _: &Request, _: Duration) -> Result<Fields, String> {
    Err("この OS では、つなぎAIの画面の欄を読み書きできません".to_owned())
}

/// Opens the socket at `path`: a stale socket file of an earlier start is removed (a file that is not a socket is never removed), and the new file is mode 0600, so only its owner can connect. Call it inside the async runtime.
#[cfg(unix)]
pub fn bind(path: &Path) -> Result<UnixListener, String> {
    use std::{
        fs,
        os::unix::fs::{FileTypeExt, PermissionsExt},
    };
    if path.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(format!("ソケットの場所が長すぎます（{}）", path.display()));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("{} を作れません: {e}", parent.display()))?;
    }
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(path)
            .map_err(|e| format!("古いソケット {} を消せません: {e}", path.display()))?,
        Ok(_) => {
            return Err(format!(
                "{} にソケット以外のファイルがあります",
                path.display()
            ))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{} を調べられません: {e}", path.display())),
    }
    let listener = UnixListener::bind(path)
        .map_err(|e| format!("ソケット {} を開けません: {e}", path.display()))?;
    if let Err(e) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
        let _ = fs::remove_file(path);
        return Err(format!("ソケットの権限を決められません: {e}"));
    }
    Ok(listener)
}

#[cfg(unix)]
pub async fn serve<F, Fut>(listener: UnixListener, handler: F)
where
    F: Fn(Request) -> Fut + Clone + Send + 'static,
    Fut: Future<Output = ScreenAnswer> + Send + 'static,
{
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                tokio::spawn(serve_one(stream, handler.clone()));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
}

#[cfg(unix)]
async fn serve_one<F, Fut>(stream: UnixStream, handler: F)
where
    F: Fn(Request) -> Fut,
    Fut: Future<Output = ScreenAnswer>,
{
    let (read, mut write) = stream.into_split();
    let answer = match timeout(REQUEST_TIMEOUT, read_line(read)).await {
        Err(_) => ScreenAnswer::failed("要求が時間内に届きませんでした"),
        Ok(Err(e)) => ScreenAnswer::failed(format!("要求を読めませんでした（{e}）")),
        Ok(Ok(line)) => match serde_json::from_slice::<Request>(&line) {
            Ok(request) => handler(request).await,
            Err(_) => ScreenAnswer::failed("要求を読めませんでした"),
        },
    };
    let _ = write.write_all(&line_of(&answer)).await;
    let _ = write.shutdown().await;
}

fn emit_event(app: &AppHandle, event: Event) -> Result<(), String> {
    match event {
        Event::Ask(ask) => app.emit(ASK_EVENT, ask),
        Event::Changed(what) => app.emit(CHANGED_EVENT, what),
    }
    .map_err(|e| e.to_string())
}

/// Tells the screens that `what` (a name of `RULES.changes`) changed, for the app itself (A-58's push: the change was made in the app, not through the socket). A screen that is not open reads it when it opens.
pub fn notify_changed(app: &AppHandle, what: &str) {
    let _ = emit_event(app, Event::Changed(what.to_owned()));
}

/// Starts the socket of the app in `dir` (the config folder). A failure is logged and the app goes on without it.
#[cfg(unix)]
pub fn start(app: AppHandle, dir: PathBuf) {
    tauri::async_runtime::spawn(async move {
        let listener = match bind(&socket_path(&dir)) {
            Ok(listener) => listener,
            Err(e) => {
                gmail::log_failure("screen_bridge", "-", e);
                return;
            }
        };
        serve(listener, move |request| {
            let (app, dir) = (app.clone(), dir.clone());
            async move {
                if let Request::DbQuery { id, database, sql } = &request {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    let sessions = app.state::<crate::database::session::Sessions>();
                    let scripts = app.state::<crate::database::script::Scripts>();
                    return db_answer(
                        crate::database::query::run(
                            &dir,
                            &sessions,
                            &scripts,
                            id,
                            database,
                            sql,
                            crate::database::query::ANSWER_MAX,
                        )
                        .await,
                    );
                }
                if let Request::TeammateStart {
                    project,
                    prompt,
                    name,
                    environment,
                    caller_terminal,
                    agent,
                    branch,
                    base,
                    model,
                    effort,
                    add_dirs,
                    group,
                } = &request
                {
                    let extras = teammate_extras(agent, branch, base, model, effort, add_dirs);
                    return teammate_answer(
                        crate::teammate::start_here(
                            &app,
                            project,
                            prompt,
                            name.as_deref(),
                            environment.as_deref(),
                            &extras,
                            caller_terminal.as_deref(),
                            group.as_deref(),
                        )
                        .await,
                    );
                }
                if let Request::ProjectGroupStart {
                    group,
                    prompt,
                    caller_terminal,
                } = &request
                {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    return group_start_answer(
                        crate::teammate::start_group_here(
                            dir,
                            group.clone(),
                            prompt.clone(),
                            caller_terminal.clone(),
                        )
                        .await,
                    );
                }
                if let Request::TeammateStop { terminal } = &request {
                    return match crate::teammate::stop_here(terminal.clone()).await {
                        Ok(()) => ScreenAnswer::done(),
                        Err(e) => ScreenAnswer::failed(e),
                    };
                }
                if let Request::TeammateSend {
                    terminal,
                    subject,
                    body,
                    caller_terminal,
                    kind,
                    environment,
                } = &request
                {
                    return match crate::teammate::send_here(
                        terminal.clone(),
                        caller_terminal.clone(),
                        subject.clone(),
                        body.clone(),
                        kind.clone(),
                        environment.clone(),
                    )
                    .await
                    {
                        Ok(to) => ScreenAnswer {
                            ok: true,
                            fields: Some([(crate::teammate::TERMINAL_FIELD.to_owned(), to)].into()),
                            error: None,
                        },
                        Err(e) => ScreenAnswer::failed(e),
                    };
                }
                if let Request::TeammateCheck { caller_terminal } = &request {
                    return messages_answer(
                        crate::teammate::check_here(caller_terminal.clone()).await,
                    );
                }
                if let Request::TeammateStatus {
                    terminal,
                    environment,
                } = &request
                {
                    return status_answer(
                        crate::teammate::status_here(terminal.clone(), environment.clone()).await,
                    );
                }
                if let Request::TeammateList {} = &request {
                    return list_answer(crate::teammate::list_here(dir).await);
                }
                if let Request::TeammateFolder {
                    project,
                    name,
                    branch,
                    base,
                } = &request
                {
                    return folder_answer(
                        crate::teammate::folder_here(
                            dir,
                            project.clone(),
                            name.clone(),
                            branch.clone(),
                            base.clone(),
                        )
                        .await,
                    );
                }
                if let Request::TeammateFolderRemove {
                    name,
                    delete_branch_if_merged_into,
                } = &request
                {
                    return folder_removed_answer(
                        crate::teammate::folder_remove_here(
                            dir,
                            name.clone(),
                            delete_branch_if_merged_into.clone(),
                        )
                        .await,
                    );
                }
                if let Request::DocumentPlace(params) = &request {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    return db_answer(
                        crate::document_place::place_and_open(&app, None, params.clone()).await,
                    );
                }
                if let Request::BotCreate { name, role } = &request {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    return db_answer(
                        crate::orca_bots::create_for_mcp(
                            &app,
                            name,
                            role.as_deref().unwrap_or_default(),
                        )
                        .await,
                    );
                }
                if let Request::BotSend {
                    bot,
                    body,
                    environment,
                } = &request
                {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    return match crate::orca_bot_chat::by_id::send_to(
                        &dir,
                        "socket",
                        environment.as_deref(),
                        bot,
                        body,
                    )
                    .await
                    {
                        Ok(()) => ScreenAnswer::done(),
                        Err(e) => ScreenAnswer::failed(e),
                    };
                }
                if let Request::BotRead {
                    bot,
                    limit,
                    environment,
                } = &request
                {
                    if let Err(e) = check(&request, &RULES) {
                        return ScreenAnswer::failed(e);
                    }
                    return db_answer(
                        crate::orca_bot_chat::by_id::read_from(
                            &dir,
                            "socket",
                            environment.as_deref(),
                            bot,
                            *limit,
                        )
                        .await
                        .and_then(|reading| {
                            serde_json::to_string(&reading).map_err(|e| e.to_string())
                        }),
                    );
                }
                if let Request::OpenAuthUrl { url } = &request {
                    use tauri_plugin_opener::OpenerExt;
                    let validated = match crate::mcp_auth::validate_auth_url(url) {
                        Ok(v) => v,
                        Err(e) => return ScreenAnswer::failed(e),
                    };
                    return match app.opener().open_url(&validated.url, None::<&str>) {
                        Ok(()) => ScreenAnswer::done(),
                        Err(e) => ScreenAnswer::failed(format!("ブラウザを開けません: {e}")),
                    };
                }
                let pending = app.state::<Pending>();
                handle(&pending, |event| emit_event(&app, event), &RULES, request).await
            }
        })
        .await;
    });
}

#[cfg(not(unix))]
pub fn start(_: AppHandle, _: PathBuf) {}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    const LISTED: Rules = Rules {
        targets: &["mail-draft", "mail-reply"],
        changes: &["todo"],
        wait: Duration::from_millis(300),
    };

    fn read(target: &str) -> Request {
        Request::Read {
            target: target.into(),
        }
    }

    fn write(target: &str, fields: &[(&str, &str)]) -> Request {
        Request::Write {
            target: target.into(),
            fields: fields
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect(),
        }
    }

    #[test]
    fn a_request_is_one_json_object_tagged_by_its_op() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        assert_eq!(
            parse(r#"{"op":"read","target":"mail-draft"}"#).unwrap(),
            read("mail-draft")
        );
        assert_eq!(
            parse(r#"{"op":"write","target":"mail-draft","fields":{"text":"a\nb"}}"#).unwrap(),
            write("mail-draft", &[("text", "a\nb")])
        );
        assert_eq!(
            parse(r#"{"op":"changed","what":"todo"}"#).unwrap(),
            Request::Changed {
                what: "todo".into()
            }
        );
        for bad in [
            r#"{"op":"delete","target":"x"}"#,
            r#"{"target":"x"}"#,
            r#"{"op":"read"}"#,
            r#"{"op":"post","target":"x"}"#,
            r#"{"op":"read","target":"x","extra":1}"#,
            r#"{"op":"write","target":"x","fields":{"a":1}}"#,
            "not json",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        let line = serde_json::to_string(&write("t", &[("a", "b")])).unwrap();
        assert_eq!(line, r#"{"op":"write","target":"t","fields":{"a":"b"}}"#);
    }

    #[test]
    fn an_answer_leaves_out_what_it_does_not_hold() {
        let text = |a: &ScreenAnswer| serde_json::to_string(a).unwrap();
        assert_eq!(text(&ScreenAnswer::done()), r#"{"ok":true}"#);
        assert_eq!(
            text(&ScreenAnswer::failed("だめ")),
            r#"{"ok":false,"error":"だめ"}"#
        );
        let answer: ScreenAnswer =
            serde_json::from_str(r#"{"ok":true,"fields":{"text":"a"}}"#).unwrap();
        assert_eq!(answer.into_result().unwrap()["text"], "a");
        assert_eq!(
            serde_json::from_str::<ScreenAnswer>(r#"{"ok":true}"#)
                .unwrap()
                .into_result()
                .unwrap(),
            Fields::new()
        );
        assert_eq!(
            ScreenAnswer::failed("だめ").into_result().unwrap_err(),
            "だめ"
        );
        assert!(ScreenAnswer::default().into_result().is_err());
    }

    #[test]
    fn a_target_must_be_in_the_list() {
        assert!(check(&read("mail-draft"), &LISTED).is_ok());
        assert!(check(&write("mail-reply", &[("body", "x")]), &LISTED).is_ok());
        let error = check(&read("todo"), &LISTED).unwrap_err();
        assert!(error.contains("mail-draft、mail-reply"), "{error}");
        assert!(check(&read("mail-draft"), &RULES).is_ok());
        assert!(check(&write("mail-draft", &[("a", "b")]), &RULES).is_ok());
        assert_eq!(
            RULES.targets,
            [
                "calendar-slots",
                "calendar-form",
                "todo-prompt",
                "slack-thread",
                "mail-draft",
                "preview-open",
                "terminal-open",
                "release-open",
            ]
        );
        assert!(check(
            &write("preview-open", &[("path", "/w"), ("relative", "a.html")]),
            &RULES
        )
        .is_ok());
        // The environment of a request to open a preview is the app's to name, not a client's (A-45, #985).
        assert!(check(
            &write(
                "preview-open",
                &[
                    ("path", "/w"),
                    ("relative", "a.html"),
                    ("environment", "pc")
                ]
            ),
            &RULES
        )
        .is_err());
        assert!(check(
            &write(
                "terminal-open",
                &[
                    ("path", "/w"),
                    ("command", "aws login --profile dev --remote")
                ]
            ),
            &RULES
        )
        .is_ok());
        // The environment of a request to open a terminal is the app's to name, not a client's (A-60).
        assert!(check(
            &write(
                "terminal-open",
                &[
                    ("path", "/w"),
                    ("command", "aws login --profile dev --remote"),
                    ("environment", "pc")
                ]
            ),
            &RULES
        )
        .is_err());
        // Unknown fields, missing path/command, and disallowed paths or commands are rejected for terminal-open.
        for bad in [
            write(
                "terminal-open",
                &[
                    ("path", "/w"),
                    ("command", "aws login --profile dev --remote"),
                    ("extra", "1"),
                ],
            ),
            write("terminal-open", &[("path", "/w")]),
            write(
                "terminal-open",
                &[("command", "aws login --profile dev --remote")],
            ),
            write(
                "terminal-open",
                &[
                    ("path", "relative"),
                    ("command", "aws login --profile dev --remote"),
                ],
            ),
            write("terminal-open", &[("path", "/w"), ("command", "rm -rf /")]),
        ] {
            assert!(check(&bad, &RULES).is_err(), "{bad:?}");
        }
        // The request to open the release carries the terminal of the caller and no other field, not even an environment (A-60).
        assert!(check(&write("release-open", &[]), &RULES).is_ok());
        assert!(check(
            &write("release-open", &[("terminal", "term_0e0f1a2b")]),
            &RULES
        )
        .is_ok());
        assert!(check(
            &write("release-open", &[("terminal", "not-a-terminal")]),
            &RULES
        )
        .is_err());
        assert!(check(
            &write(
                "release-open",
                &[("terminal", "term_0e0f1a2b"), ("environment", "x")]
            ),
            &RULES
        )
        .is_err());
        for name in ["environment", "path", "command", "extra"] {
            assert!(
                check(&write("release-open", &[(name, "x")]), &RULES).is_err(),
                "{name}"
            );
        }
        assert!(check(&read("calendar-slots"), &RULES).is_ok());
        assert!(check(&write("calendar-slots", &[("slot1", "a/b")]), &RULES).is_ok());
        assert!(check(
            &write("calendar-form", &[("form", "{}"), ("description", "d")]),
            &RULES
        )
        .is_ok());
        assert!(check(&read("mail-reply"), &RULES).is_err());
    }

    #[test]
    fn names_have_a_shape_before_they_are_looked_up() {
        let long = "a".repeat(33);
        for bad in ["", "Slack", "a b", "../x", "あ", "a.b", long.as_str()] {
            assert!(check(&read(bad), &LISTED).is_err(), "{bad}");
            assert!(
                check(&write("mail-draft", &[(bad, "x")]), &LISTED).is_err(),
                "{bad}"
            );
            assert!(
                check(&Request::Changed { what: bad.into() }, &LISTED).is_err(),
                "{bad}"
            );
        }
        assert!(check(&write("mail-draft", &[("a_b-1", "x")]), &LISTED).is_ok());
        assert!(check(&write("mail-draft", &[(&"a".repeat(32), "x")]), &LISTED).is_ok());
    }

    #[test]
    fn a_write_needs_fields_and_each_text_has_a_length() {
        assert!(check(&write("mail-draft", &[]), &LISTED).is_err());
        let ok = "あ".repeat(MAX_TEXT);
        assert!(check(&write("mail-draft", &[("text", &ok)]), &LISTED).is_ok());
        let long = "あ".repeat(MAX_TEXT + 1);
        let error = check(&write("mail-draft", &[("text", &long)]), &LISTED).unwrap_err();
        assert!(
            error.contains("10000") && error.contains("10001"),
            "{error}"
        );
        let names: Vec<String> = (0..=MAX_FIELDS).map(|i| format!("f{i}")).collect();
        let many: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "x")).collect();
        assert!(check(&write("mail-draft", &many[..MAX_FIELDS]), &LISTED).is_ok());
        assert!(check(&write("mail-draft", &many), &LISTED).is_err());
    }

    #[test]
    fn a_change_must_be_one_of_the_names() {
        let changed = |what: &str| Request::Changed { what: what.into() };
        assert!(check(&changed("todo"), &LISTED).is_ok());
        assert!(check(&changed("mail"), &LISTED).is_err());
        assert!(check(&changed("todo"), &RULES).is_ok());
        assert!(check(&changed("calendar"), &RULES).is_ok());
        assert!(check(&changed("calendar-shown"), &RULES).is_ok());
        assert!(check(&changed("project-groups"), &RULES).is_ok());
        assert!(check(&changed("bots"), &RULES).is_ok());
        assert!(check(&changed("calendar"), &LISTED).is_err());
    }

    #[test]
    fn an_answer_goes_to_the_ask_that_waits_and_only_once() {
        let pending = Pending::default();
        let (a, mut a_receiver) = pending.register();
        let (b, _b_receiver) = pending.register();
        assert_ne!(a, b);
        assert!(pending.answer(a, ScreenAnswer::done()));
        assert_eq!(a_receiver.try_recv().unwrap(), ScreenAnswer::done());
        assert!(!pending.answer(a, ScreenAnswer::done()));
        pending.forget(b);
        assert!(!pending.answer(b, ScreenAnswer::done()));
    }

    type Seen = Arc<Mutex<Vec<Event>>>;

    fn screen(
        pending: &Arc<Pending>,
        reply: Option<ScreenAnswer>,
    ) -> (Seen, impl Fn(Event) -> Result<(), String> + Clone) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (log, pending) = (Arc::clone(&seen), Arc::clone(pending));
        let emit = move |event: Event| {
            log.lock().unwrap().push(event.clone());
            if let (Event::Ask(ask), Some(reply)) = (event, reply.clone()) {
                let pending = Arc::clone(&pending);
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                    pending.answer(ask.id, reply);
                });
            }
            Ok(())
        };
        (seen, emit)
    }

    #[tokio::test]
    async fn a_read_asks_the_screen_and_answers_what_it_holds() {
        let pending = Arc::new(Pending::default());
        let reply = ScreenAnswer {
            ok: true,
            fields: Some([("text".to_owned(), "draft".to_owned())].into()),
            error: None,
        };
        let (seen, emit) = screen(&pending, Some(reply.clone()));
        let answer = handle(&pending, emit, &LISTED, read("mail-draft")).await;
        assert_eq!(answer, reply);
        assert_eq!(
            seen.lock().unwrap().as_slice(),
            [Event::Ask(ScreenAsk {
                id: 0,
                op: ScreenOp::Read,
                target: "mail-draft".into(),
                fields: Fields::new(),
            })]
        );
    }

    #[tokio::test]
    async fn a_write_gives_the_screen_the_fields_and_answers_its_word() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, Some(ScreenAnswer::done()));
        let answer = handle(
            &pending,
            emit,
            &LISTED,
            write("mail-draft", &[("text", "new")]),
        )
        .await;
        assert_eq!(answer, ScreenAnswer::done());
        let seen = seen.lock().unwrap();
        let Event::Ask(ask) = &seen[0] else {
            panic!("{seen:?}")
        };
        assert_eq!(
            (ask.op, ask.fields["text"].as_str()),
            (ScreenOp::Write, "new")
        );
        let json = serde_json::to_value(ask).unwrap();
        assert_eq!(json["op"], "write");
        assert_eq!(json["fields"]["text"], "new");
    }

    #[tokio::test]
    async fn the_screens_error_is_the_answer() {
        let pending = Arc::new(Pending::default());
        let (_, emit) = screen(&pending, Some(ScreenAnswer::failed("画面が開いていません")));
        let answer = handle(&pending, emit, &LISTED, read("mail-draft")).await;
        assert_eq!(answer, ScreenAnswer::failed("画面が開いていません"));
    }

    #[tokio::test]
    async fn a_screen_that_does_not_answer_ends_in_an_error_and_leaves_nothing_waiting() {
        let pending = Arc::new(Pending::default());
        let (_, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, read("mail-draft")).await;
        assert!(!answer.ok);
        assert!(answer.error.unwrap().contains("時間内"));
        assert!(!pending.answer(0, ScreenAnswer::done()));
    }

    #[tokio::test]
    async fn a_refused_request_asks_no_screen() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, Some(ScreenAnswer::done()));
        for request in [
            read("todo"),
            write("mail-draft", &[]),
            Request::Changed { what: "x".into() },
        ] {
            assert!(!handle(&pending, emit.clone(), &LISTED, request).await.ok);
        }
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_failed_emit_is_an_error_and_leaves_nothing_waiting() {
        let pending = Pending::default();
        let answer = handle(
            &pending,
            |_| Err("送れません".to_owned()),
            &LISTED,
            read("mail-draft"),
        )
        .await;
        assert_eq!(answer, ScreenAnswer::failed("送れません"));
        assert!(!pending.answer(0, ScreenAnswer::done()));
    }

    #[tokio::test]
    async fn a_change_tells_the_screens_and_waits_for_nobody() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(
            &pending,
            emit,
            &LISTED,
            Request::Changed {
                what: "todo".into(),
            },
        )
        .await;
        assert_eq!(answer, ScreenAnswer::done());
        assert_eq!(
            seen.lock().unwrap().as_slice(),
            [Event::Changed("todo".into())]
        );
    }

    fn db_query(sql: &str) -> Request {
        Request::DbQuery {
            id: "c1".into(),
            database: "shop".into(),
            sql: sql.into(),
        }
    }

    #[test]
    fn a_db_query_is_one_json_object_with_the_connection_the_database_and_the_statement() {
        let request = db_query("SELECT 1");
        let line = serde_json::to_string(&request).unwrap();
        assert_eq!(
            line,
            r#"{"op":"db_query","id":"c1","database":"shop","sql":"SELECT 1"}"#
        );
        assert_eq!(serde_json::from_str::<Request>(&line).unwrap(), request);
        for bad in [
            r#"{"op":"db_query","id":"c1","database":"shop"}"#,
            r#"{"op":"db_query","id":"c1","sql":"SELECT 1"}"#,
            r#"{"op":"db_query","id":"c1","database":"shop","sql":"SELECT 1","x":1}"#,
            r#"{"op":"db_query","id":1,"database":"shop","sql":"SELECT 1"}"#,
        ] {
            assert!(serde_json::from_str::<Request>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_db_query_is_checked_by_the_names_and_the_statement_and_needs_no_target() {
        assert!(check(&db_query("SELECT 1"), &LISTED).is_ok());
        let refused = check(&db_query("UPDATE t SET a = 1"), &LISTED).unwrap_err();
        assert!(refused.contains("SELECT"), "{refused}");
        assert!(check(&db_query("SELECT 1 INTO @a"), &LISTED).is_err());
        let no_database = Request::DbQuery {
            id: "c1".into(),
            database: String::new(),
            sql: "SELECT 1".into(),
        };
        assert!(check(&no_database, &LISTED).is_err());
    }

    #[test]
    fn only_a_db_query_waits_longer_than_the_other_calls() {
        assert_eq!(call_limit(&read("mail-draft")), CALL_TIMEOUT);
        assert_eq!(
            call_limit(&write("mail-draft", &[("a", "b")])),
            CALL_TIMEOUT
        );
        assert_eq!(
            call_limit(&Request::Changed {
                what: "todo".into()
            }),
            CALL_TIMEOUT
        );
        let limit = call_limit(&db_query("SELECT 1"));
        assert_eq!(limit, DB_QUERY_TIMEOUT);
        // The longest run of the app fits.
        assert!(limit > crate::database::query::RUN_LIMIT);
        assert!(RULES.wait < CALL_TIMEOUT);
    }

    fn teammate(project: &str, prompt: &str, name: Option<&str>) -> Request {
        Request::TeammateStart {
            project: project.into(),
            prompt: prompt.into(),
            name: name.map(str::to_owned),
            environment: None,
            caller_terminal: None,
            agent: None,
            branch: None,
            base: None,
            model: None,
            effort: None,
            add_dirs: None,
            group: None,
        }
    }

    fn teammate_in(environment: &str) -> Request {
        Request::TeammateStart {
            project: "/srv/a".into(),
            prompt: "p".into(),
            name: None,
            environment: Some(environment.into()),
            caller_terminal: None,
            agent: None,
            branch: None,
            base: None,
            model: None,
            effort: None,
            add_dirs: None,
            group: None,
        }
    }

    #[test]
    fn a_teammate_start_carries_a_group_that_must_be_a_group_name_and_leaves_it_out_when_none() {
        let with_group = |group: &str| {
            serde_json::from_str::<Request>(&format!(
                r#"{{"op":"teammate_start","project":"/w/a","prompt":"p","group":{}}}"#,
                serde_json::to_string(group).unwrap()
            ))
            .unwrap()
        };
        assert!(check(&with_group("dev"), &LISTED).is_ok());
        assert!(check(&with_group(" dev "), &LISTED).is_ok());
        for bad in ["", "  ", "a\nb"] {
            assert!(check(&with_group(bad), &LISTED).is_err(), "{bad:?}");
        }
        assert!(!serde_json::to_string(&teammate("/w/a", "p", None))
            .unwrap()
            .contains("group"));
    }

    #[test]
    fn a_teammate_start_is_one_json_object_with_the_project_the_prompt_and_a_name_that_may_be_left_out(
    ) {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        assert_eq!(
            parse(r#"{"op":"teammate_start","project":"/w/a","prompt":"p","name":"n"}"#).unwrap(),
            teammate("/w/a", "p", Some("n"))
        );
        assert_eq!(
            parse(r#"{"op":"teammate_start","project":"/w/a","prompt":"p"}"#).unwrap(),
            teammate("/w/a", "p", None)
        );
        let line = serde_json::to_string(&teammate("/w/a", "p", Some("n"))).unwrap();
        assert_eq!(
            line,
            r#"{"op":"teammate_start","project":"/w/a","prompt":"p","name":"n"}"#
        );
        assert_eq!(
            parse(r#"{"op":"teammate_start","project":"/srv/a","prompt":"p","environment":"pc"}"#)
                .unwrap(),
            teammate_in("pc")
        );
        assert_eq!(
            serde_json::to_string(&teammate_in("pc")).unwrap(),
            r#"{"op":"teammate_start","project":"/srv/a","prompt":"p","name":null,"environment":"pc"}"#
        );
        let with_caller = Request::TeammateStart {
            project: "/w/a".into(),
            prompt: "p".into(),
            name: Some("n".into()),
            environment: None,
            caller_terminal: Some("term_abc".into()),
            agent: None,
            branch: None,
            base: None,
            model: None,
            effort: None,
            add_dirs: None,
            group: None,
        };
        let with_caller_json = r#"{"op":"teammate_start","project":"/w/a","prompt":"p","name":"n","caller_terminal":"term_abc"}"#;
        assert_eq!(parse(with_caller_json).unwrap(), with_caller);
        assert_eq!(
            serde_json::to_string(&with_caller).unwrap(),
            with_caller_json
        );
        for bad in [
            r#"{"op":"teammate_start","prompt":"p"}"#,
            r#"{"op":"teammate_start","project":"/w/a"}"#,
            r#"{"op":"teammate_start","project":"/w/a","prompt":"p","other":"pc"}"#,
            r#"{"op":"teammate_start","project":"/w/a","prompt":"p","environment":1}"#,
            r#"{"op":"teammate_start","project":1,"prompt":"p"}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_teammate_start_carries_the_agent_and_refuses_an_agent_other_than_claude_in_an_environment()
    {
        let with_agent = |environment: Option<&str>, agent: &str| Request::TeammateStart {
            project: "/w/a".into(),
            prompt: "p".into(),
            name: None,
            environment: environment.map(str::to_owned),
            caller_terminal: None,
            agent: Some(agent.into()),
            branch: None,
            base: None,
            model: None,
            effort: None,
            add_dirs: None,
            group: None,
        };
        let json = r#"{"op":"teammate_start","project":"/w/a","prompt":"p","name":null,"agent":"antigravity"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(json).unwrap(),
            with_agent(None, "antigravity")
        );
        assert_eq!(
            serde_json::to_string(&with_agent(None, "antigravity")).unwrap(),
            json
        );
        assert!(check(&with_agent(None, "antigravity"), &LISTED).is_ok());
        assert!(check(&with_agent(None, "claude"), &LISTED).is_ok());
        assert!(check(&with_agent(Some("pc"), "claude"), &LISTED).is_ok());
        assert!(check(&with_agent(Some("pc"), "antigravity"), &LISTED).is_err());
        assert!(check(&with_agent(None, "codex"), &LISTED).is_ok());
        assert!(check(&with_agent(Some("pc"), "codex"), &LISTED).is_err());
        assert!(check(&with_agent(None, "gemini"), &LISTED).is_err());
    }

    #[test]
    fn a_teammate_start_is_checked_before_anything_is_started_and_needs_no_target() {
        assert!(check(&teammate("/w/a", "p", Some("n")), &LISTED).is_ok());
        assert!(check(&teammate("/w/a", "p", None), &LISTED).is_ok());
        assert!(check(&teammate_in("pc"), &LISTED).is_ok());
        for bad in [
            teammate("w/a", "p", None),
            teammate("/w/a", "  ", None),
            teammate("/w/a", "p", Some("")),
            teammate("/w/a", "p", Some("a\nb")),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn only_a_db_query_and_a_teammate_start_wait_longer_than_the_other_calls() {
        assert_eq!(call_limit(&teammate("/w/a", "p", None)), TEAMMATE_TIMEOUT);
        // The lists of Orca read up to four times, `drop_prompt`, and the launch fit (#1958).
        assert!(TEAMMATE_TIMEOUT > crate::orca::READ_TIMEOUT * 5 + crate::orca::WRITE_TIMEOUT);
        assert!(TEAMMATE_TIMEOUT > CALL_TIMEOUT);
    }

    #[test]
    fn a_teammate_folder_remove_with_a_branch_step_fits_in_the_wait_of_its_client() {
        // The list of Orca, the removal, the read of the branch before it and every `git` after it (#2073) end before the client gives up, so a removal that did happen is never answered as a failure.
        assert!(
            TEAMMATE_TIMEOUT
                > crate::orca::READ_TIMEOUT
                    + crate::orca::WRITE_TIMEOUT
                    + crate::teammate::BRANCH_BEFORE_TIMEOUT
                    + crate::teammate::BRANCH_STEP_TIMEOUT
        );
    }

    #[test]
    fn a_teammate_start_with_a_branch_waits_for_the_worktree_too() {
        let with_branch = |branch: Option<&str>| {
            let mut request = teammate("/w/a", "p", None);
            if let Request::TeammateStart { branch: b, .. } = &mut request {
                *b = branch.map(str::to_owned);
            }
            request
        };
        assert_eq!(call_limit(&with_branch(None)), TEAMMATE_TIMEOUT);
        let limit = call_limit(&with_branch(Some("feat/a")));
        assert_eq!(limit, TEAMMATE_BRANCH_TIMEOUT);
        // The lists of Orca, `drop_prompt`, the creation of the worktree and the launch fit (#1958).
        assert!(
            limit
                > crate::orca::READ_TIMEOUT * 5
                    + crate::orca::WRITE_TIMEOUT
                    + crate::orca::WRITE_TIMEOUT
        );
        assert!(limit < crate::teammate::GROUP_TIMEOUT);
    }

    #[test]
    fn the_answer_to_a_teammate_start_is_the_name_and_the_project_or_the_reason() {
        let answer = teammate_answer(Ok(crate::teammate::Teammate {
            agent: crate::teammate::Agent::Claude,
            name: "n".into(),
            project: "/w/a".into(),
            environment: None,
            terminal: Some("term_a".into()),
            path: None,
            branch: None,
            leader: None,
            group: None,
        }));
        let fields = answer.into_result().unwrap();
        assert_eq!(fields["name"], "n");
        assert_eq!(fields["project"], "/w/a");
        assert_eq!(fields["terminal"], "term_a");
        assert_eq!(fields["agent"], "claude");
        assert_eq!(fields.len(), 4);
        let there = teammate_answer(Ok(crate::teammate::Teammate {
            agent: crate::teammate::Agent::Claude,
            name: "n".into(),
            project: "/srv/a".into(),
            environment: Some("pc".into()),
            terminal: None,
            path: None,
            branch: None,
            leader: None,
            group: None,
        }));
        assert_eq!(there.into_result().unwrap()["environment"], "pc");
        let failed = teammate_answer(Err("起動先の worktree が見つかりません".to_owned()));
        assert_eq!(
            failed.into_result().unwrap_err(),
            "起動先の worktree が見つかりません"
        );
    }

    #[tokio::test]
    async fn a_teammate_start_asks_no_screen_in_handle() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, teammate("/w/a", "p", None)).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
    }

    fn stop(terminal: &str) -> Request {
        Request::TeammateStop {
            terminal: terminal.into(),
        }
    }

    #[test]
    fn a_teammate_stop_is_one_json_object_with_the_terminal_and_a_wrong_handle_is_refused_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_stop","terminal":"term_abc"}"#;
        assert_eq!(parse(line).unwrap(), stop("term_abc"));
        assert_eq!(serde_json::to_string(&stop("term_abc")).unwrap(), line);
        for bad in [
            r#"{"op":"teammate_stop"}"#,
            r#"{"op":"teammate_stop","terminal":1}"#,
            r#"{"op":"teammate_stop","terminal":"term_abc","environment":"pc"}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&stop("term_abc-1"), &LISTED).is_ok());
        for bad in ["", "term_", "abc", "term_a b", "term_a;b", "term_a\nb"] {
            assert!(check(&stop(bad), &LISTED).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_teammate_stop_waits_as_long_as_a_teammate_start() {
        assert_eq!(call_limit(&stop("term_a")), TEAMMATE_TIMEOUT);
        // The check of the environment and the two runs of the CLI fit.
        assert!(TEAMMATE_TIMEOUT > crate::orca::READ_TIMEOUT * 2 + CALL_TIMEOUT);
    }

    #[tokio::test]
    async fn a_teammate_stop_asks_no_screen_in_handle() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, stop("term_a")).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
    }

    fn send(terminal: &str, subject: &str, body: &str, caller: &str) -> Request {
        Request::TeammateSend {
            terminal: Some(terminal.into()),
            subject: subject.into(),
            body: body.into(),
            caller_terminal: caller.into(),
            kind: None,
            environment: None,
        }
    }

    fn check_messages(caller: &str) -> Request {
        Request::TeammateCheck {
            caller_terminal: caller.into(),
        }
    }

    #[test]
    fn a_teammate_send_is_one_json_object_with_the_four_values_and_is_checked_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_send","terminal":"term_a","subject":"s","body":"b","caller_terminal":"term_me"}"#;
        assert_eq!(parse(line).unwrap(), send("term_a", "s", "b", "term_me"));
        assert_eq!(
            serde_json::to_string(&send("term_a", "s", "b", "term_me")).unwrap(),
            line
        );
        let with_env = r#"{"op":"teammate_send","terminal":"term_a","subject":"s","body":"b","caller_terminal":"term_me","environment":"pc"}"#;
        let parsed_env = parse(with_env).unwrap();
        assert_eq!(
            parsed_env,
            Request::TeammateSend {
                terminal: Some("term_a".into()),
                subject: "s".into(),
                body: "b".into(),
                caller_terminal: "term_me".into(),
                kind: None,
                environment: Some("pc".into()),
            }
        );
        assert_eq!(serde_json::to_string(&parsed_env).unwrap(), with_env);
        assert!(check(&parsed_env, &LISTED).is_ok());
        for bad in [
            r#"{"op":"teammate_send","terminal":"term_a","subject":"s","body":"b"}"#,
            r#"{"op":"teammate_send","terminal":"term_a","subject":"s","caller_terminal":"term_me"}"#,
            r#"{"op":"teammate_send","terminal":"term_a","subject":"s","body":"b","caller_terminal":"term_me","extra":1}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        let leader = r#"{"op":"teammate_send","subject":"s","body":"b","caller_terminal":"term_me","type":"status"}"#;
        let parsed = parse(leader).unwrap();
        assert_eq!(
            parsed,
            Request::TeammateSend {
                terminal: None,
                subject: "s".into(),
                body: "b".into(),
                caller_terminal: "term_me".into(),
                kind: Some("status".into()),
                environment: None,
            }
        );
        assert_eq!(serde_json::to_string(&parsed).unwrap(), leader);
        assert!(check(&parsed, &LISTED).is_ok());
        for bad_type in ["worker_done", "handoff", "", "Question"] {
            let bad = Request::TeammateSend {
                terminal: Some("term_a".into()),
                subject: "s".into(),
                body: "b".into(),
                caller_terminal: "term_me".into(),
                kind: Some(bad_type.into()),
                environment: None,
            };
            assert!(check(&bad, &LISTED).is_err(), "{bad_type:?}");
        }
        for bad_env in ["", "   ", "pc\n"] {
            let bad = Request::TeammateSend {
                terminal: Some("term_a".into()),
                subject: "s".into(),
                body: "b".into(),
                caller_terminal: "term_me".into(),
                kind: None,
                environment: Some(bad_env.into()),
            };
            assert!(check(&bad, &LISTED).is_err(), "{bad_env:?}");
        }
        assert!(check(&send("term_a", "s", "b", "term_me"), &LISTED).is_ok());
        for bad in [
            send("a", "s", "b", "term_me"),
            send("term_a", "s", "b", "me"),
            send("term_a", "", "b", "term_me"),
            send("term_a", "a\nb", "b", "term_me"),
            send("term_a", "s", " ", "term_me"),
            send("term_a", "s", "a\0b", "term_me"),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_teammate_check_is_one_json_object_with_the_caller_and_is_checked_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_check","caller_terminal":"term_me"}"#;
        assert_eq!(parse(line).unwrap(), check_messages("term_me"));
        assert_eq!(
            serde_json::to_string(&check_messages("term_me")).unwrap(),
            line
        );
        for bad in [
            r#"{"op":"teammate_check"}"#,
            r#"{"op":"teammate_check","caller_terminal":1}"#,
            r#"{"op":"teammate_check","caller_terminal":"term_me","terminal":"term_a"}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&check_messages("term_me"), &LISTED).is_ok());
        for bad in ["", "term_", "me", "term_a b"] {
            assert!(check(&check_messages(bad), &LISTED).is_err(), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn a_send_and_a_check_wait_as_long_as_a_start_ask_no_screen_and_answer_the_messages() {
        for request in [
            send("term_a", "s", "b", "term_me"),
            check_messages("term_me"),
        ] {
            assert_eq!(call_limit(&request), TEAMMATE_TIMEOUT);
            let pending = Arc::new(Pending::default());
            let (seen, emit) = screen(&pending, None);
            let answer = handle(&pending, emit, &LISTED, request).await;
            assert!(!answer.ok);
            assert!(seen.lock().unwrap().is_empty());
        }
        let messages = vec![crate::teammate::Message {
            id: "msg_1".into(),
            kind: "status".into(),
            from: "term_a".into(),
            subject: "s".into(),
            body: "b".into(),
        }];
        let fields = messages_answer(Ok(messages.clone())).into_result().unwrap();
        assert_eq!(crate::teammate::messages_of_fields(&fields), Ok(messages));
        assert_eq!(
            messages_answer(Err("Orca が動いていません".to_owned()))
                .into_result()
                .unwrap_err(),
            "Orca が動いていません"
        );
    }

    fn place(relative: &str, rules: &str) -> Request {
        Request::DocumentPlace(crate::document_place::PlaceParams {
            path: "/w/app".into(),
            relative: relative.into(),
            rules: rules.into(),
            sub_rules: "ABC-1".into(),
            open: false,
            terminal: None,
        })
    }

    fn bot(name: &str, role: Option<&str>) -> Request {
        Request::BotCreate {
            name: name.into(),
            role: role.map(str::to_owned),
        }
    }

    fn chat_send(bot: &str, body: &str, environment: Option<&str>) -> Request {
        Request::BotSend {
            bot: bot.into(),
            body: body.into(),
            environment: environment.map(str::to_owned),
        }
    }

    fn chat_read(bot: &str, limit: Option<u32>, environment: Option<&str>) -> Request {
        Request::BotRead {
            bot: bot.into(),
            limit,
            environment: environment.map(str::to_owned),
        }
    }

    #[tokio::test]
    async fn a_bot_send_and_a_bot_read_are_checked_first_have_their_own_wait_and_ask_no_screen() {
        let send = r#"{"op":"bot_send","bot":"b1","body":"やあ","environment":"pc-a"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(send).unwrap(),
            chat_send("b1", "やあ", Some("pc-a"))
        );
        assert_eq!(
            serde_json::to_string(&chat_send("b1", "やあ", None)).unwrap(),
            r#"{"op":"bot_send","bot":"b1","body":"やあ"}"#
        );
        let read = r#"{"op":"bot_read","bot":"b1","limit":5}"#;
        assert_eq!(
            serde_json::from_str::<Request>(read).unwrap(),
            chat_read("b1", Some(5), None)
        );
        assert_eq!(
            serde_json::to_string(&chat_read("b1", None, Some("pc-a"))).unwrap(),
            r#"{"op":"bot_read","bot":"b1","environment":"pc-a"}"#
        );
        assert!(serde_json::from_str::<Request>(r#"{"op":"bot_send","bot":"b1"}"#).is_err());
        assert!(serde_json::from_str::<Request>(r#"{"op":"bot_read"}"#).is_err());
        assert!(serde_json::from_str::<Request>(r#"{"op":"bot_read","bot":"b1","x":1}"#).is_err());
        assert!(check(&chat_send("b1", "やあ", None), &LISTED).is_ok());
        assert!(check(&chat_read("b1", Some(50), Some("pc-a")), &LISTED).is_ok());
        for bad in [
            chat_send("", "x", None),
            chat_send("b1", "  ", None),
            chat_send("b1", &"あ".repeat(20_001), None),
            chat_send("b1", "x", Some("")),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
        for bad in [
            chat_read("", None, None),
            chat_read("b1", Some(0), None),
            chat_read("b1", Some(51), None),
            chat_read("b1", None, Some(" ")),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
        for request in [chat_send("b1", "x", None), chat_read("b1", None, None)] {
            assert_eq!(call_limit(&request), BOT_CHAT_TIMEOUT);
        }
        assert!(BOT_CHAT_TIMEOUT > Duration::from_secs(10 + 15 + 15 + 15));
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        for request in [chat_send("b1", "x", None), chat_read("b1", None, None)] {
            let answer = handle(&pending, emit.clone(), &LISTED, request).await;
            assert!(!answer.ok);
        }
        assert!(seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_bot_create_is_one_json_object_checked_first_waits_for_orca_and_asks_no_screen() {
        let line = r#"{"op":"bot_create","name":"reviewer","role":"レビュー係"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(line).unwrap(),
            bot("reviewer", Some("レビュー係"))
        );
        assert_eq!(
            serde_json::to_string(&bot("reviewer", Some("レビュー係"))).unwrap(),
            line
        );
        let bare = r#"{"op":"bot_create","name":"reviewer"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(bare).unwrap(),
            bot("reviewer", None)
        );
        assert_eq!(serde_json::to_string(&bot("reviewer", None)).unwrap(), bare);
        assert!(serde_json::from_str::<Request>(r#"{"op":"bot_create"}"#).is_err());
        assert!(check(&bot("reviewer", None), &LISTED).is_ok());
        assert!(check(&bot("reviewer", Some("一行目\n二行目")), &LISTED).is_ok());
        for bad in [
            bot("", None),
            bot("   ", None),
            bot(&"あ".repeat(41), None),
            bot("a\nb", None),
            bot("reviewer", Some(&"あ".repeat(501))),
            bot("reviewer", Some("a\tb")),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
        assert_eq!(call_limit(&bot("reviewer", None)), BOT_TIMEOUT);
        assert!(BOT_TIMEOUT > Duration::from_secs(10 + 15 + 15));
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, bot("reviewer", None)).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_document_place_that_opens_a_window_names_the_terminal_in_the_line() {
        let line = r#"{"op":"document_place","path":"/w/app","relative":"a.html","rules":"skill","sub_rules":"ABC-1","open":true,"terminal":"term_a"}"#;
        let request = serde_json::from_str::<Request>(line).unwrap();
        assert_eq!(serde_json::to_string(&request).unwrap(), line);
        assert!(check(&request, &LISTED).is_ok());
        let Request::DocumentPlace(mut params) = request else {
            panic!("not a document place")
        };
        params.relative = "a.md".into();
        assert!(check(&Request::DocumentPlace(params), &LISTED).is_err());
    }

    #[tokio::test]
    async fn a_document_place_is_one_json_object_checked_first_waits_longer_and_asks_no_screen() {
        let line = r#"{"op":"document_place","path":"/w/app","relative":"a.html","rules":"skill","sub_rules":"ABC-1"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(line).unwrap(),
            place("a.html", "skill")
        );
        assert_eq!(
            serde_json::to_string(&place("a.html", "skill")).unwrap(),
            line
        );
        assert!(serde_json::from_str::<Request>(
            r#"{"op":"document_place","path":"/w/app","relative":"a.html","rules":"skill"}"#
        )
        .is_err());
        assert!(check(&place("a.html", "skill"), &LISTED).is_ok());
        for bad in [
            place("../a.html", "skill"),
            place("a.html", "../skill"),
            place("a.html", ""),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
        assert_eq!(call_limit(&place("a.html", "skill")), DOCUMENT_TIMEOUT);
        assert!(DOCUMENT_TIMEOUT > crate::document_place::TIMEOUT);
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, place("a.html", "skill")).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
        assert_eq!(
            db_answer(Ok("/Users/a/Documents/tsunagiai/skill/ABC-1/a.html".into()))
                .into_result()
                .unwrap()[RESULT_FIELD],
            "/Users/a/Documents/tsunagiai/skill/ABC-1/a.html"
        );
    }

    fn status(terminal: &str) -> Request {
        Request::TeammateStatus {
            terminal: terminal.into(),
            environment: None,
        }
    }

    #[test]
    fn a_teammate_status_is_one_json_object_with_the_terminal_and_is_checked_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_status","terminal":"term_a"}"#;
        assert_eq!(parse(line).unwrap(), status("term_a"));
        assert_eq!(serde_json::to_string(&status("term_a")).unwrap(), line);
        let with_env = r#"{"op":"teammate_status","terminal":"term_a","environment":"pc"}"#;
        let parsed_env = parse(with_env).unwrap();
        assert_eq!(
            parsed_env,
            Request::TeammateStatus {
                terminal: "term_a".into(),
                environment: Some("pc".into()),
            }
        );
        assert_eq!(serde_json::to_string(&parsed_env).unwrap(), with_env);
        assert!(check(&parsed_env, &LISTED).is_ok());
        for bad in [
            r#"{"op":"teammate_status"}"#,
            r#"{"op":"teammate_status","terminal":"term_a","caller_terminal":"term_me"}"#,
            r#"{"op":"teammate_status","terminal":"term_a","extra":1}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&status("term_a"), &LISTED).is_ok());
        for bad in ["", "term_", "a", "term_a b"] {
            assert!(check(&status(bad), &LISTED).is_err(), "{bad:?}");
        }
        for bad_env in ["", "   ", "pc\n"] {
            let bad = Request::TeammateStatus {
                terminal: "term_a".into(),
                environment: Some(bad_env.into()),
            };
            assert!(check(&bad, &LISTED).is_err(), "{bad_env:?}");
        }
    }

    #[tokio::test]
    async fn a_teammate_list_takes_no_fields_asks_no_screen_and_answers_live_sessions() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_list"}"#;
        assert_eq!(parse(line).unwrap(), Request::TeammateList {});
        assert_eq!(
            serde_json::to_string(&Request::TeammateList {}).unwrap(),
            line
        );
        for bad in [
            r#"{"op":"teammate_list","environment":"mac2"}"#,
            r#"{"op":"teammate_list","extra":1}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&Request::TeammateList {}, &LISTED).is_ok());
        assert_eq!(call_limit(&Request::TeammateList {}), TEAMMATE_TIMEOUT);
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, Request::TeammateList {}).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());

        let listed = crate::teammate::LiveSessions {
            sessions: vec![crate::teammate::LiveSession {
                terminal: "term_a".into(),
                environment: None,
                project: "/work/a".into(),
                agent: Some("claude".into()),
                title: "hi".into(),
                state: "working".into(),
                group: Some("G".into()),
            }],
            warnings: Vec::new(),
        };
        let fields = list_answer(Ok(listed.clone())).into_result().unwrap();
        assert_eq!(crate::teammate::list_of_fields(&fields), Ok(listed));
        assert!(list_answer(Err("failed".into())).into_result().is_err());
    }

    #[tokio::test]
    async fn a_teammate_status_waits_as_long_as_a_start_asks_no_screen_and_answers_the_status() {
        assert_eq!(call_limit(&status("term_a")), TEAMMATE_TIMEOUT);
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, status("term_a")).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
        let status = crate::teammate::Status {
            state: "working".into(),
            state_started_at: 7,
            text: "BEGIN x\nhi\nEND x".into(),
        };
        let fields = status_answer(Ok(status.clone())).into_result().unwrap();
        assert_eq!(crate::teammate::status_of_fields(&fields), Ok(status));
        assert_eq!(
            status_answer(Err("このチームメイトは、Orca の一覧にありません".to_owned()))
                .into_result()
                .unwrap_err(),
            "このチームメイトは、Orca の一覧にありません"
        );
    }

    fn folder(project: &str, name: &str, branch: Option<&str>, base: Option<&str>) -> Request {
        Request::TeammateFolder {
            project: project.into(),
            name: name.into(),
            branch: branch.map(str::to_owned),
            base: base.map(str::to_owned),
        }
    }

    #[test]
    fn a_teammate_folder_is_one_json_object_and_is_checked_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"teammate_folder","project":"/w/r","name":"n"}"#;
        assert_eq!(parse(line).unwrap(), folder("/w/r", "n", None, None));
        assert_eq!(
            serde_json::to_string(&folder("/w/r", "n", None, None)).unwrap(),
            line
        );
        let full =
            r#"{"op":"teammate_folder","project":"/w/r","name":"n","branch":"b","base":"main"}"#;
        assert_eq!(
            parse(full).unwrap(),
            folder("/w/r", "n", Some("b"), Some("main"))
        );
        for bad in [
            r#"{"op":"teammate_folder","project":"/w/r"}"#,
            r#"{"op":"teammate_folder","name":"n"}"#,
            r#"{"op":"teammate_folder","project":"/w/r","name":"n","environment":"pc"}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&folder("/w/r", "n", Some("b"), Some("main")), &LISTED).is_ok());
        for bad in [
            folder("r", "n", None, None),
            folder("/w/r", "", None, None),
            folder("/w/r", "a/b", None, None),
            folder("/w/r", "n", None, Some("main")),
            folder("/w/r", "n", Some("-x"), None),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_teammate_folder_remove_is_one_json_object_with_the_name_and_is_checked_first() {
        let remove = |name: &str| Request::TeammateFolderRemove {
            name: name.into(),
            delete_branch_if_merged_into: None,
        };
        let line = r#"{"op":"teammate_folder_remove","name":"n"}"#;
        assert_eq!(serde_json::from_str::<Request>(line).unwrap(), remove("n"));
        assert_eq!(serde_json::to_string(&remove("n")).unwrap(), line);
        assert!(serde_json::from_str::<Request>(r#"{"op":"teammate_folder_remove"}"#).is_err());
        assert!(check(&remove("n"), &LISTED).is_ok());
        for bad in ["", "-n", "a/b"] {
            assert!(check(&remove(bad), &LISTED).is_err(), "{bad:?}");
        }
        let merged = |merged_into: &str| Request::TeammateFolderRemove {
            name: "n".into(),
            delete_branch_if_merged_into: Some(merged_into.into()),
        };
        let line = r#"{"op":"teammate_folder_remove","name":"n","delete_branch_if_merged_into":"refs/remotes/origin/feature/X"}"#;
        assert_eq!(
            serde_json::from_str::<Request>(line).unwrap(),
            merged("refs/remotes/origin/feature/X")
        );
        assert_eq!(
            serde_json::to_string(&merged("refs/remotes/origin/feature/X")).unwrap(),
            line
        );
        assert!(check(&merged("refs/remotes/origin/feature/X"), &LISTED).is_ok());
        for bad in [
            "feature/X",
            "refs/heads/X",
            "refs/remotes/origin/",
            "refs/remotes/up/X",
        ] {
            assert!(check(&merged(bad), &LISTED).is_err(), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn the_folder_requests_wait_as_long_as_a_start_ask_no_screen_and_answer_the_folder() {
        let remove = Request::TeammateFolderRemove {
            name: "n".into(),
            delete_branch_if_merged_into: None,
        };
        for request in [folder("/w/r", "n", None, None), remove] {
            assert_eq!(call_limit(&request), TEAMMATE_TIMEOUT);
            let pending = Arc::new(Pending::default());
            let (seen, emit) = screen(&pending, None);
            let answer = handle(&pending, emit, &LISTED, request).await;
            assert!(!answer.ok);
            assert!(seen.lock().unwrap().is_empty());
        }
        let made = crate::teammate::FolderAnswer {
            name: "n".into(),
            path: "/w/x".into(),
            branch: Some("b".into()),
            created: true,
            close_warning: None,
        };
        let fields = folder_answer(Ok(made.clone())).into_result().unwrap();
        assert_eq!(crate::teammate::folder_of_fields(&fields), Ok(made));
        assert_eq!(
            folder_answer::<crate::teammate::Folder>(Err("記録にありません".to_owned()))
                .into_result()
                .unwrap_err(),
            "記録にありません"
        );
    }

    fn group_start(group: &str, prompt: &str) -> Request {
        Request::ProjectGroupStart {
            group: group.into(),
            prompt: prompt.into(),
            caller_terminal: None,
        }
    }

    #[test]
    fn a_group_start_is_one_json_object_with_the_group_and_the_prompt_and_is_checked_first() {
        let parse = |text: &str| serde_json::from_str::<Request>(text);
        let line = r#"{"op":"project_group_start","group":"g","prompt":"p"}"#;
        assert_eq!(parse(line).unwrap(), group_start("g", "p"));
        assert_eq!(serde_json::to_string(&group_start("g", "p")).unwrap(), line);
        for bad in [
            r#"{"op":"project_group_start","group":"g"}"#,
            r#"{"op":"project_group_start","prompt":"p"}"#,
            r#"{"op":"project_group_start","group":"g","prompt":"p","environment":"pc"}"#,
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(check(&group_start("g", "p"), &LISTED).is_ok());
        let led =
            r#"{"op":"project_group_start","group":"g","prompt":"p","caller_terminal":"term_me"}"#;
        let parsed = parse(led).unwrap();
        assert!(matches!(
            &parsed,
            Request::ProjectGroupStart { caller_terminal: Some(t), .. } if t == "term_me"
        ));
        assert_eq!(serde_json::to_string(&parsed).unwrap(), led);
        for bad in [
            group_start("", "p"),
            group_start("g", " \n"),
            group_start("g", "a\0b"),
        ] {
            assert!(check(&bad, &LISTED).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_group_start_waits_for_every_start_and_the_answer_is_the_result_field_or_the_reason() {
        let limit = call_limit(&group_start("g", "p"));
        assert_eq!(limit, crate::teammate::GROUP_TIMEOUT);
        assert!(limit > TEAMMATE_TIMEOUT);
        let started = crate::teammate::GroupStart {
            running: vec![crate::project_groups::GroupProject {
                environment: None,
                path: "/w/a".into(),
            }],
            ..Default::default()
        };
        let fields = group_start_answer(Ok(started.clone()))
            .into_result()
            .unwrap();
        assert_eq!(fields.len(), 1);
        assert_eq!(crate::teammate::GroupStart::of_fields(&fields), Ok(started));
        let failed = group_start_answer(Err("グループ「g」はありません".to_owned()));
        assert_eq!(
            failed.into_result().unwrap_err(),
            "グループ「g」はありません"
        );
    }

    #[tokio::test]
    async fn a_group_start_asks_no_screen_in_handle() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, group_start("g", "p")).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn the_answer_to_a_db_query_is_the_result_field_or_the_reason() {
        let answer = db_answer(Ok("{\"rows\":[]}".to_owned()));
        assert!(answer.ok && answer.error.is_none());
        assert_eq!(answer.into_result().unwrap()[RESULT_FIELD], "{\"rows\":[]}");
        let failed = db_answer(Err("接続が見つかりません".to_owned()));
        assert_eq!(failed.into_result().unwrap_err(), "接続が見つかりません");
    }

    #[tokio::test]
    async fn a_db_query_asks_no_screen_in_handle() {
        let pending = Arc::new(Pending::default());
        let (seen, emit) = screen(&pending, None);
        let answer = handle(&pending, emit, &LISTED, db_query("SELECT 1")).await;
        assert!(!answer.ok);
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn an_answer_over_the_limit_is_replaced_by_an_error() {
        let big = ScreenAnswer {
            ok: true,
            fields: Some([("text".to_owned(), "x".repeat(MAX_LINE))].into()),
            error: None,
        };
        let line = line_of(&big);
        assert!(line.len() < 1000 && line.ends_with(b"\n"));
        let answer: ScreenAnswer = serde_json::from_slice(&line).unwrap();
        assert!(!answer.ok);
        assert_eq!(line_of(&ScreenAnswer::done()), b"{\"ok\":true}\n");
    }

    #[tokio::test]
    async fn a_line_is_read_up_to_its_end_and_up_to_the_limit() {
        assert_eq!(read_line(&b"abc\nrest"[..]).await.unwrap(), b"abc");
        assert_eq!(read_line(&b"abc"[..]).await.unwrap(), b"abc");
        assert!(read_line(&b""[..]).await.is_err());
        let mut long = vec![b'x'; MAX_LINE + 1];
        assert!(read_line(&long[..]).await.is_err());
        long.truncate(MAX_LINE);
        long.push(b'\n');
        assert_eq!(read_line(&long[..]).await.unwrap().len(), MAX_LINE);
    }

    #[cfg(unix)]
    mod socket {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        /// A folder of its own, near the root of the temporary folder: the path of a socket is short.
        fn folder(name: &str) -> PathBuf {
            let base = std::env::temp_dir();
            let base = if base.as_os_str().len() > 50 {
                PathBuf::from("/tmp")
            } else {
                base
            };
            let dir = base.join(format!("sb-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn server(
            name: &str,
            answer: impl Fn(Request) -> ScreenAnswer + Clone + Send + 'static,
        ) -> PathBuf {
            let dir = folder(name);
            let listener = bind(&socket_path(&dir)).unwrap();
            tokio::spawn(serve(listener, move |request| {
                let answer = answer.clone();
                async move { answer(request) }
            }));
            dir
        }

        const SECOND: Duration = Duration::from_secs(1);

        #[tokio::test]
        async fn the_socket_is_for_its_owner_only() {
            let dir = folder("mode");
            let _listener = bind(&socket_path(&dir)).unwrap();
            let mode = std::fs::metadata(socket_path(&dir))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        #[tokio::test]
        async fn a_stale_socket_is_replaced_and_another_file_is_not() {
            let dir = folder("stale");
            let path = socket_path(&dir);
            drop(bind(&path).unwrap());
            assert!(path.exists(), "a closed listener leaves its file");
            let _listener = bind(&path).unwrap();
            let other = folder("other");
            let file = socket_path(&other);
            std::fs::write(&file, "keep").unwrap();
            assert!(bind(&file).unwrap_err().contains("ソケット以外"));
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep");
        }

        #[tokio::test]
        async fn the_folder_is_made_and_a_path_that_is_too_long_is_refused() {
            let dir = folder("made").join("inner");
            let _listener = bind(&socket_path(&dir)).unwrap();
            assert!(socket_path(&dir).exists());
            let long = folder("long").join("x".repeat(100));
            assert!(bind(&socket_path(&long)).unwrap_err().contains("長すぎ"));
            assert!(!long.exists());
        }

        #[tokio::test]
        async fn a_call_goes_over_the_socket_and_the_fields_come_back() {
            let dir = server("round", |request| match request {
                Request::Read { target } => ScreenAnswer {
                    ok: true,
                    fields: Some([("target".to_owned(), target)].into()),
                    error: None,
                },
                Request::Write { fields, .. } if fields["text"] == "bad" => {
                    ScreenAnswer::failed("画面が開いていません")
                }
                _ => ScreenAnswer::done(),
            });
            let read = call(&dir, &read("mail-draft"), SECOND).await.unwrap();
            assert_eq!(read["target"], "mail-draft");
            let wrote = call(&dir, &write("mail-draft", &[("text", "ok")]), SECOND).await;
            assert_eq!(wrote.unwrap(), Fields::new());
            let failed = call(&dir, &write("mail-draft", &[("text", "bad")]), SECOND).await;
            assert_eq!(failed.unwrap_err(), "画面が開いていません");
            let changed = Request::Changed {
                what: "todo".into(),
            };
            assert!(call(&dir, &changed, SECOND).await.is_ok());
        }

        #[tokio::test]
        async fn the_whole_way_from_a_call_to_the_screen_and_back() {
            let dir = folder("whole");
            let listener = bind(&socket_path(&dir)).unwrap();
            let pending = Arc::new(Pending::default());
            let (seen, emit) = screen(
                &pending,
                Some(ScreenAnswer {
                    ok: true,
                    fields: Some([("text".to_owned(), "held".to_owned())].into()),
                    error: None,
                }),
            );
            let handler_pending = Arc::clone(&pending);
            tokio::spawn(serve(listener, move |request| {
                let (pending, emit) = (Arc::clone(&handler_pending), emit.clone());
                async move { handle(&pending, emit, &LISTED, request).await }
            }));
            let fields = call(&dir, &read("mail-draft"), SECOND).await.unwrap();
            assert_eq!(fields["text"], "held");
            let refused = call(&dir, &read("nowhere"), SECOND).await.unwrap_err();
            assert!(refused.contains("mail-draft"));
            assert_eq!(seen.lock().unwrap().len(), 1);
        }

        #[tokio::test]
        async fn a_db_query_goes_over_the_socket_and_its_result_comes_back() {
            let dir = server("dbquery", |request| match request {
                Request::DbQuery { sql, .. } if sql.contains("bad") => {
                    db_answer(Err("読み取り専用です".to_owned()))
                }
                Request::DbQuery { id, database, sql } => {
                    db_answer(Ok(format!("{id}/{database}/{sql}")))
                }
                _ => ScreenAnswer::done(),
            });
            let fields = call(&dir, &db_query("SELECT 1"), SECOND).await.unwrap();
            assert_eq!(fields[RESULT_FIELD], "c1/shop/SELECT 1");
            let failed = call(&dir, &db_query("SELECT bad"), SECOND).await;
            assert_eq!(failed.unwrap_err(), "読み取り専用です");
            let refused = request_app(&dir, &db_query("DROP TABLE t")).await;
            assert!(refused.unwrap_err().contains("SELECT"));
        }

        #[tokio::test]
        async fn an_app_that_is_not_running_is_a_japanese_error() {
            let dir = folder("none");
            let error = call(&dir, &read("mail-draft"), SECOND).await.unwrap_err();
            assert_eq!(error, NOT_RUNNING);
            // A socket file that nobody listens on (the app was killed) is the same. It is bound and never put to listen: a listening socket made here could be inherited by a child that another test forks (macOS sets close-on-exec after `socket()`), and the child would accept the call.
            let socket = tokio::net::UnixSocket::new_stream().unwrap();
            socket.bind(socket_path(&dir)).unwrap();
            drop(socket);
            let error = call(&dir, &read("mail-draft"), SECOND).await.unwrap_err();
            assert_eq!(error, NOT_RUNNING);
            let error = request_app(&dir, &read("nowhere")).await.unwrap_err();
            assert!(error.contains("mail-draft"), "{error}");
        }

        #[tokio::test]
        async fn an_app_that_does_not_answer_ends_the_call_by_the_time_limit() {
            let dir = folder("slow");
            let listener = bind(&socket_path(&dir)).unwrap();
            tokio::spawn(serve(listener, |_| async {
                tokio::time::sleep(Duration::from_secs(30)).await;
                ScreenAnswer::done()
            }));
            let error = call(&dir, &read("mail-draft"), Duration::from_millis(100))
                .await
                .unwrap_err();
            assert!(error.contains("時間内"), "{error}");
        }

        #[tokio::test]
        async fn a_line_that_is_not_a_request_is_answered_with_an_error() {
            use tokio::io::AsyncWriteExt;
            let dir = server("garbage", |_| ScreenAnswer::done());
            for body in [&b"not json\n"[..], &b"{\"op\":\"read\"}\n"[..]] {
                let stream = UnixStream::connect(socket_path(&dir)).await.unwrap();
                let (read, mut write) = stream.into_split();
                write.write_all(body).await.unwrap();
                let answer: ScreenAnswer =
                    serde_json::from_slice(&read_line(read).await.unwrap()).unwrap();
                assert!(!answer.ok);
            }
            let stream = UnixStream::connect(socket_path(&dir)).await.unwrap();
            let (reader, mut write) = stream.into_split();
            let _ = write.write_all(&vec![b'x'; MAX_LINE + 10]).await;
            let answer: ScreenAnswer =
                serde_json::from_slice(&read_line(reader).await.unwrap()).unwrap();
            assert!(!answer.ok);
            assert!(call(&dir, &read("a"), SECOND).await.is_ok());
        }

        #[test]
        fn open_auth_url_request_validates_url() {
            let valid = Request::OpenAuthUrl {
                url: "https://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A59138%2Fcallback".into(),
            };
            assert!(check(&valid, &LISTED).is_ok());
            let json = serde_json::to_string(&valid).unwrap();
            assert_eq!(serde_json::from_str::<Request>(&json).unwrap(), valid);

            let invalid = Request::OpenAuthUrl {
                url: "http://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A59138%2Fcallback".into(),
            };
            assert!(check(&invalid, &LISTED).is_err());
        }
    }
    #[test]
    fn a_teammate_start_carries_the_branch_the_base_the_effort_and_the_folders_and_checks_them() {
        let with = |environment: Option<&str>, agent: Option<&str>| Request::TeammateStart {
            project: "/w/a".into(),
            prompt: "p".into(),
            name: None,
            environment: environment.map(str::to_owned),
            caller_terminal: None,
            agent: agent.map(str::to_owned),
            branch: Some("feat/a".into()),
            base: Some("origin/main".into()),
            model: Some("claude-opus-4-6".into()),
            effort: Some("high".into()),
            add_dirs: Some(vec!["/d/one".into(), "/d/two".into()]),
            group: None,
        };
        let json = r#"{"op":"teammate_start","project":"/w/a","prompt":"p","name":null,"branch":"feat/a","base":"origin/main","model":"claude-opus-4-6","effort":"high","add_dirs":["/d/one","/d/two"]}"#;
        assert_eq!(
            serde_json::from_str::<Request>(json).unwrap(),
            with(None, None)
        );
        assert_eq!(serde_json::to_string(&with(None, None)).unwrap(), json);
        assert_eq!(check(&with(None, None), &RULES), Ok(()));
        assert_eq!(check(&with(Some("pc"), None), &RULES), Ok(()));
        assert!(check(&with(None, Some("antigravity")), &RULES).is_err());
        assert!(check(&with(Some("pc"), Some("antigravity")), &RULES).is_err());
        // Antigravity and Codex accept model alone and model + effort, and refuse effort without model.
        for agent in ["antigravity", "codex"] {
            let other_model_effort = Request::TeammateStart {
                project: "/w/a".into(),
                prompt: "p".into(),
                name: None,
                environment: None,
                caller_terminal: None,
                agent: Some(agent.into()),
                branch: None,
                base: None,
                model: Some("gemini-3.1-pro".into()),
                effort: Some("high".into()),
                add_dirs: None,
                group: None,
            };
            assert_eq!(check(&other_model_effort, &RULES), Ok(()), "{agent}");
            let mut other_effort_only = other_model_effort;
            if let Request::TeammateStart { model, .. } = &mut other_effort_only {
                *model = None;
            }
            assert!(check(&other_effort_only, &RULES).is_err(), "{agent}");
        }
        let refused = |change: fn(&mut Request)| {
            let mut request = with(None, None);
            change(&mut request);
            check(&request, &RULES).is_err()
        };
        assert!(refused(|r| {
            if let Request::TeammateStart { branch, .. } = r {
                *branch = Some("-x".into());
            }
        }));
        assert!(refused(|r| {
            if let Request::TeammateStart { model, .. } = r {
                *model = Some("-bad".into());
            }
        }));
        assert!(refused(|r| {
            if let Request::TeammateStart { effort, .. } = r {
                *effort = Some("ultra".into());
            }
        }));
        assert!(refused(|r| {
            if let Request::TeammateStart { add_dirs, .. } = r {
                *add_dirs = Some(vec!["rel".into()]);
            }
        }));
        assert!(refused(|r| {
            if let Request::TeammateStart { branch, .. } = r {
                *branch = None;
            }
        }));
        let empty = serde_json::from_str::<Request>(
            r#"{"op":"teammate_start","project":"/w/a","prompt":"p","add_dirs":[]}"#,
        )
        .unwrap();
        assert_eq!(check(&empty, &RULES), Ok(()));
    }

    #[test]
    fn a_slack_thread_push_is_read_back_and_any_other_is_left_to_the_other_handlers() {
        assert_eq!(slack_thread_of_push(&slack_thread_push()), Some(Ok(())));
        let with = |method: &str, params: serde_json::Value| PushRequest {
            method: method.to_owned(),
            params,
        };
        assert_eq!(
            slack_thread_of_push(&with(SLACK_THREAD_METHOD, serde_json::Value::Null)),
            Some(Ok(()))
        );
        assert_eq!(
            slack_thread_of_push(&with("mail.inbox", serde_json::json!({}))),
            None
        );
    }

    #[test]
    fn a_slack_thread_push_with_anything_in_its_params_is_refused() {
        for params in [
            serde_json::json!({"target": "mail-draft"}),
            serde_json::json!({"thread": ""}),
            serde_json::json!("slack-thread"),
            serde_json::json!([]),
        ] {
            let request = PushRequest {
                method: SLACK_THREAD_METHOD.to_owned(),
                params,
            };
            assert_eq!(
                slack_thread_of_push(&request),
                Some(Err("依頼を読めませんでした".to_owned()))
            );
        }
    }
}
