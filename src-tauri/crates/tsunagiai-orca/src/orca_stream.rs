//! A-12: the stream of the Orca screen over the end-to-end encrypted WebSocket of `orca_link`.
//! `worktree.ps` is read again every 10 seconds because the branch of a worktree can change with no change of the tabs, and right after the app switched a branch (`orca_switch_branch`), one read at a time. Nothing else is read again by a clock.
//! `files.watch` sends the paths that changed in a window of 150 to 500 milliseconds.
//! None of these methods is a public interface of Orca: they were checked on Orca 1.4.249.
//! What a terminal prints and the keys typed are in no log line, no error text and no event but the terminal's own channel; a token is in none at all.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    time::Duration,
};

use serde::Serialize;
use serde_json::{json, Value};
use tokio::{
    sync::{
        mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender},
        oneshot,
    },
    time::{sleep_until, Instant},
};
#[cfg(test)]
use ts_rs::TS;

use crate::{
    bot_log,
    orca::{
        check_accepted, check_handle, check_keys, input_params, place_in, plain_terminals_of,
        projects_of, rows_of, text_of, worktrees_of, OrcaProject, OrcaRow, OrcaTerminal,
        OrcaWorktree,
    },
    orca_link::{backoff, connect_environment, reason_of, result_of, WsLink},
    orca_pairing::{connect_local, is_paired, NO_PAIRING},
};

/// `worktree.ps` is asked for this many worktrees, as the CLI's read of A-6.
const WORKTREE_LIMIT: u64 = 200;
/// How often `worktree.ps` is read again while the connection lasts: the period of the list of this machine's Orca while its screen is shown (A-6).
const PS_EVERY: Duration = Duration::from_secs(10);
/// The sizes Orca takes for a viewport (`terminal.subscribe` takes 1 to 1000 columns, `terminal.updateViewport` 20 to 1024; rows 8 to 500 for both).
const MIN_COLS: u16 = 20;
const MAX_COLS: u16 = 1000;
const MIN_ROWS: u16 = 8;
const MAX_ROWS: u16 = 500;
const MAX_PATH: usize = 4096;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrcaStreamEvent {
    List {
        rows: Vec<OrcaRow>,
        worktrees: Vec<OrcaWorktree>,
        projects: Vec<OrcaProject>,
        terminals: Vec<OrcaTerminal>,
    },
    /// The connection is up (`live`, once the first list came), or it failed and is tried again after a wait (`message` says why, in Japanese).
    Status { live: bool, message: String },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrcaTermEvent {
    Snapshot {
        data: String,
        cols: Option<u16>,
        rows: Option<u16>,
    },
    /// Bytes the terminal printed since.
    Output { data: String },
    /// `desktop-fit` may say 0 for both sizes.
    Size {
        mode: OrcaFitMode,
        cols: u16,
        rows: u16,
    },
    /// The terminal's stream ended (it exited, or Orca ended it), or could not start (`message` says why, in Japanese).
    Ended { message: String },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OrcaFilesEvent {
    /// A change that came before the watch was set is not told, so the screen reads what it shows once.
    Ready,
    /// Absolute paths of the worktree's machine. A deleted path may have been a folder, so `directories` holds it too, and the files under it are changed too.
    Changed {
        paths: Vec<String>,
        directories: Vec<String>,
    },
    /// The watch is set again with the next connection, and not before. `message` is blank when Orca ended it.
    Ended { message: String },
}

/// Who holds the size of a terminal (`fit-override-changed`): another desktop's window (`remote-desktop-fit`), a desktop that is fitted to its pane (`desktop-fit`) or a phone (`mobile-fit`).
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "kebab-case")]
pub enum OrcaFitMode {
    RemoteDesktopFit,
    DesktopFit,
    MobileFit,
}

pub use tsunagiai_orca_fs::OrcaViewport;

pub struct Watch {
    handle: String,
    /// The label of the window that shows it: the screen of each window counts its generations from 0, so a generation is told apart only together with this.
    window: String,
    /// The number the screen gave this showing; a close of an earlier showing of the same handle does not end this one.
    generation: u64,
    /// The size the pane fits (FitAddon's proposal): the subscription registers it, and a send of keys claims it.
    viewport: OrcaViewport,
    /// Gives an event to the screen; `false` when the screen no longer takes them.
    sink: Box<dyn FnMut(OrcaTermEvent) -> bool + Send>,
}

pub struct FilesWatch {
    path: String,
    /// The number the screen gave this watch; a close of an earlier watch of the same worktree does not end this one.
    generation: u64,
    /// Gives an event to the screen; `false` when the screen no longer takes them.
    sink: Box<dyn FnMut(OrcaFilesEvent) -> bool + Send>,
}

pub enum StreamCommand {
    Terminal(Watch),
    /// Show the terminal `handle` no more: it is unsubscribed. It ends only the showing of its window (the second field) and generation (the third), so a close that comes after a later showing of the handle, or from another window, changes nothing.
    TerminalClose(String, String, u64),
    Files(FilesWatch),
    /// It ends only the watch of its generation (the second field).
    FilesClose(String, u64),
    /// Claim the size the pane fits for the terminal `handle` (the first field), so Orca sizes the terminal to the pane.
    Viewport(String, OrcaViewport),
    /// Keys typed into the terminal `handle` (the first field); they go while it is subscribed or at least in Orca's list, and the answer says whether Orca took them.
    /// The third field is the size the pane fits as the keys are typed (the terminal shown only), which the send claims and the stream holds from then on.
    Input(
        String,
        String,
        Option<OrcaViewport>,
        oneshot::Sender<Result<(), String>>,
    ),
    /// Read `worktree.ps` again now: the app switched the branch of a worktree.
    Worktrees,
    Close,
}

/// Known `kinds` of `botsChanged` in `runtime.clientEvents.subscribe` (`stablyai/orca` `v1.4.304`, `src/shared/bots/bot-change-scope.ts`).
/// Any kind outside this list is treated as unknown and triggers a reload so a newer Orca never goes unread.
const KNOWN_BOT_CHANGE_KINDS: &[&str] = &[
    "bot",
    "chats",
    "status",
    "workers",
    "automations",
    "threads",
    "lookAround",
    "groups",
    "access",
    "settings",
    "items",
];

fn bots_changed(result: &Value) -> bool {
    if result["type"].as_str() != Some("botsChanged") {
        return false;
    }
    let Some(kinds) = result.get("kinds").and_then(Value::as_array) else {
        return true;
    };
    let strings: Vec<&str> = kinds.iter().filter_map(Value::as_str).collect();
    if strings.is_empty() {
        return true;
    }
    strings
        .iter()
        .any(|kind| *kind == "bot" || !KNOWN_BOT_CHANGE_KINDS.contains(kind))
}

#[derive(Debug, PartialEq)]
enum TabsChange {
    Changed,
    Ended,
    Other,
}

fn apply_tabs(tabs: &mut HashMap<String, Value>, result: &Value) -> TabsChange {
    fn put(tabs: &mut HashMap<String, Value>, snapshot: &Value) {
        let Some(id) = text_of(snapshot, "worktree") else {
            return;
        };
        if snapshot["removed"] == true {
            tabs.remove(id);
        } else {
            tabs.insert(id.to_owned(), snapshot["tabs"].clone());
        }
    }
    match result["type"].as_str() {
        Some("snapshots") => {
            tabs.clear();
            for snapshot in result["snapshots"].as_array().into_iter().flatten() {
                put(tabs, snapshot);
            }
            TabsChange::Changed
        }
        Some("updated") => {
            put(tabs, result);
            TabsChange::Changed
        }
        Some("end") => TabsChange::Ended,
        _ => TabsChange::Other,
    }
}

fn terminal_tabs(tabs: &Value) -> impl Iterator<Item = &Value> {
    tabs.as_array()
        .into_iter()
        .flatten()
        .filter(|t| t["type"] == "terminal")
}

fn unknown_worktrees(ps: &Value, tabs: &HashMap<String, Value>) -> HashSet<String> {
    let known: HashSet<&str> = ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| text_of(w, "worktreeId"))
        .collect();
    tabs.iter()
        .filter(|(id, tabs)| !known.contains(id.as_str()) && terminal_tabs(tabs).next().is_some())
        .map(|(id, _)| id.clone())
        .collect()
}

/// Never while a read of it is on its way: what is due waits for its answer.
fn reads_ps(pending: bool, unlisted: bool, due: bool) -> bool {
    !pending && (unlisted || due)
}

fn ms_of(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.0)
}

/// The tabs shaped as the two documents of the CLI that A-6 and A-8 read (`orca worktree ps` and `orca terminal list`), so that the same pure functions build the list.
/// A tab's agent is its pane's own, so it is top-level. A worktree's own status is left out because the stream does not refresh it.
/// A terminal carries the `connected`, `writable` and `exitCause` of its tab, so that `plain_terminals_of` marks it ended as it does for the CLI's list.
/// A tab that launched Claude and has a terminal but no `agentStatus` is an idle agent of its pane (`{parentTabId}:{leafId}`), so its row does not come and go with the status.
fn documents_of(ps: &Value, tabs: &HashMap<String, Value>) -> (Value, Value) {
    let mut terminals = Vec::new();
    let worktrees: Vec<Value> = ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|worktree| {
            let mut worktree = worktree.clone();
            let mut agents = Vec::new();
            let mut at = ms_of(&worktree["lastActivityAt"]);
            let held = text_of(&worktree, "worktreeId").and_then(|id| tabs.get(id));
            for tab in held.into_iter().flat_map(terminal_tabs) {
                let handle = text_of(tab, "terminal");
                let status = &tab["agentStatus"];
                let agent_type =
                    text_of(status, "agentType").or_else(|| text_of(tab, "launchAgent"));
                if let Some(handle) = handle {
                    terminals.push(json!({
                        "handle": handle, "tabId": tab["parentTabId"], "leafId": tab["leafId"],
                        "title": tab["title"], "worktreePath": worktree["path"],
                        "agentIdentity": agent_type, "orphaned": false,
                        "connected": tab["connected"], "writable": tab["writable"], "exitCause": tab["exitCause"],
                    }));
                }
                if status.is_object() {
                    let mut agent = status.clone();
                    agent["hasLivePty"] = json!(handle.is_some());
                    agent["agentType"] = json!(agent_type);
                    at = at.max(ms_of(&status["updatedAt"]));
                    agents.push(agent);
                } else if let (Some("claude"), Some(_), Some(tab_id), Some(leaf_id)) = (
                    agent_type,
                    handle,
                    text_of(tab, "parentTabId"),
                    text_of(tab, "leafId"),
                ) {
                    // Orca drops `agentStatus` for a moment while the pane keeps its terminal: the tab stays a row of its pane (idle), so the screen keeps its tab and its terminal.
                    agents.push(json!({
                        "paneKey": format!("{tab_id}:{leaf_id}"), "parentPaneKey": null,
                        "state": "inactive", "agentType": "claude", "hasLivePty": true,
                    }));
                }
            }
            if let Some(fields) = worktree.as_object_mut() {
                fields.remove("sidebarStatus");
                fields.remove("status");
                fields.insert("agents".into(), Value::Array(agents));
                fields.insert("lastActivityAt".into(), json!(at));
            }
            worktree
        })
        .collect();
    (
        json!({"worktrees": worktrees}),
        json!({"terminals": terminals}),
    )
}

fn list_of(ps: &Value, tabs: &HashMap<String, Value>) -> OrcaStreamEvent {
    let (worktrees_doc, terminals_doc) = documents_of(ps, tabs);
    let rows = rows_of(&worktrees_doc, &terminals_doc);
    let terminals = plain_terminals_of(&worktrees_doc, &terminals_doc, &rows);
    let projects = projects_of(&worktrees_doc, &rows, &terminals);
    OrcaStreamEvent::List {
        rows,
        worktrees: worktrees_of(ps),
        projects,
        terminals,
    }
}

/// Every item is placed in the saved environment `environment` (`None`: this machine), because the stream builds the list from one place alone and the screen is told where each item is (A-6).
fn placed_in(mut event: OrcaStreamEvent, environment: Option<&str>) -> OrcaStreamEvent {
    if let OrcaStreamEvent::List {
        rows,
        worktrees,
        projects,
        terminals,
    } = &mut event
    {
        place_in(rows, environment);
        place_in(worktrees, environment);
        place_in(projects, environment);
        place_in(terminals, environment);
    }
    event
}

fn has_terminal(tabs: &HashMap<String, Value>, handle: &str) -> bool {
    tabs.values()
        .flat_map(terminal_tabs)
        .any(|t| text_of(t, "terminal") == Some(handle))
}

fn term_event_of(result: &Value) -> Option<OrcaTermEvent> {
    let size = |key: &str| {
        result[key]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n > 0)
    };
    match result["type"].as_str()? {
        "scrollback" | "subscribed" => {
            let data = result["serialized"].as_str().map_or_else(
                || {
                    result["lines"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join("\r\n")
                },
                str::to_owned,
            );
            Some(OrcaTermEvent::Snapshot {
                data,
                cols: size("cols"),
                rows: size("rows"),
            })
        }
        "data" => result["chunk"].as_str().map(|data| OrcaTermEvent::Output {
            data: data.to_owned(),
        }),
        "fit-override-changed" => {
            let mode = match result["mode"].as_str()? {
                "remote-desktop-fit" => OrcaFitMode::RemoteDesktopFit,
                "desktop-fit" => OrcaFitMode::DesktopFit,
                "mobile-fit" => OrcaFitMode::MobileFit,
                _ => return None,
            };
            let (cols, rows) = (
                result["cols"]
                    .as_u64()
                    .and_then(|n| u16::try_from(n).ok())?,
                result["rows"]
                    .as_u64()
                    .and_then(|n| u16::try_from(n).ok())?,
            );
            // Orca's client takes 0 only from `desktop-fit` (it has no size of its own to give); the other modes need both sizes.
            (mode == OrcaFitMode::DesktopFit || (cols > 0 && rows > 0))
                .then_some(OrcaTermEvent::Size { mode, cols, rows })
        }
        "end" => Some(OrcaTermEvent::Ended {
            message: String::new(),
        }),
        _ => None,
    }
}

#[derive(Debug, PartialEq)]
enum FilesFrame {
    Starting(String),
    Event(OrcaFilesEvent),
}

fn files_frame_of(result: &Value) -> Option<FilesFrame> {
    let event = match result["type"].as_str()? {
        "starting" => {
            return result["subscriptionId"]
                .as_str()
                .map(|id| FilesFrame::Starting(id.to_owned()))
        }
        "ready" => OrcaFilesEvent::Ready,
        "changed" => {
            let (mut paths, mut directories) = (Vec::new(), Vec::new());
            for event in result["events"].as_array()? {
                let Some(path) = event["absolutePath"].as_str() else {
                    continue;
                };
                if event["isDirectory"].as_bool() == Some(true) || event["kind"] == "delete" {
                    directories.push(path.to_owned());
                }
                paths.push(path.to_owned());
            }
            if paths.is_empty() {
                return None;
            }
            OrcaFilesEvent::Changed { paths, directories }
        }
        "error" => OrcaFilesEvent::Ended {
            message: "ファイルの監視でエラーが起きました".into(),
        },
        "end" => OrcaFilesEvent::Ended {
            message: String::new(),
        },
        _ => return None,
    };
    Some(FilesFrame::Event(event))
}

fn files_watch_params(path: &str) -> Value {
    json!({"worktree": format!("path:{path}")})
}

fn files_unwatch_params(subscription: &str) -> Value {
    json!({"subscriptionId": subscription})
}

fn check_worktree(path: &str) -> Result<(), String> {
    if path.is_empty() || path.len() > MAX_PATH || path.chars().any(char::is_control) {
        Err("ワークツリーが正しくありません".into())
    } else {
        Ok(())
    }
}

pub fn clamp_viewport(viewport: OrcaViewport) -> OrcaViewport {
    OrcaViewport {
        cols: viewport.cols.clamp(MIN_COLS, MAX_COLS),
        rows: viewport.rows.clamp(MIN_ROWS, MAX_ROWS),
    }
}

fn client_of(client: &str) -> Value {
    json!({"id": client, "type": "desktop"})
}

/// `desktopViewportClaims` makes the subscription only register the pane's size: the size is taken by a claim (`terminal.updateViewport`, a send), and Orca gives the terminal back its own size after the subscription.
fn subscribe_params(handle: &str, client: &str, viewport: OrcaViewport) -> Value {
    let v = clamp_viewport(viewport);
    json!({
        "terminal": handle, "client": client_of(client),
        "viewport": {"cols": v.cols, "rows": v.rows},
        "capabilities": {"desktopViewportClaims": 1},
    })
}

fn viewport_params(handle: &str, client: &str, viewport: OrcaViewport) -> Value {
    let v = clamp_viewport(viewport);
    json!({
        "terminal": handle, "client": client_of(client),
        "viewport": {"cols": v.cols, "rows": v.rows}, "claim": true,
    })
}

/// The id of a desktop viewer's subscription is `{handle}:{client}`.
fn unsubscribe_params(handle: &str, client: &str, request_id: &str) -> Value {
    json!({"subscriptionId": format!("{handle}:{client}"), "requestId": request_id})
}

/// A name for this app's viewer that no other copy of the app has, so that two of them (a development build and the installed app) do not end each other's subscriptions.
fn new_client() -> String {
    let mut random = [0u8; 8];
    // Without randomness every copy shares the fallback name, which only risks that ending.
    let _ = getrandom::fill(&mut random);
    let hex: String = random.iter().map(|b| format!("{b:02x}")).collect();
    format!("tsunagiai-{hex}")
}

struct Subscribed {
    request_id: String,
}

/// The subscription is known once Orca's first frame, `starting`, came.
struct FilesSub {
    request_id: String,
    subscription: Option<String>,
}

struct Connection {
    ps: Value,
    /// The worktrees a read of `worktree.ps` was made for, so that one it never lists is not asked for again and again.
    asked: HashSet<String>,
    ps_request: Option<String>,
    ps_due: bool,
    tabs_request: String,
    client_events_request: Option<String>,
    tabs: HashMap<String, Value>,
    loaded: bool,
    terminals: HashMap<String, Subscribed>,
    /// The terminals the screen shows that have ended on this connection (not listed, refused or ended by Orca), so a change of the list does not subscribe them again; a terminal shown anew, or the next connection, does.
    ended: HashSet<String>,
    inputs: HashMap<String, oneshot::Sender<Result<(), String>>>,
    last_list: Option<OrcaStreamEvent>,
    files: HashMap<String, FilesSub>,
    /// The watches of the screen that ended on this connection (ended by Orca, or refused), so they are not made again until the next connection or a new watch of the worktree.
    files_ended: HashSet<String>,
    /// The requests of watches that were cancelled before Orca's `starting`: the subscription is cancelled when it comes.
    files_retired: HashSet<String>,
}

struct Stream {
    client: String,
    watches: HashMap<String, Watch>,
    files: HashMap<String, FilesWatch>,
    attempt: usize,
    /// Whether this stream has established its subscriptions at least once, so a later `serve` is a reconnect.
    connected_once: bool,
    log: bot_log::Subject,
}

impl Stream {
    /// Whether the terminal `handle` is shown by a showing other than that of `generation` of the window `window`: a close of that showing is late (or is of another window) and must not end it.
    fn shows_later(&self, handle: &str, window: &str, generation: u64) -> bool {
        self.watches
            .get(handle)
            .is_some_and(|w| w.generation != generation || w.window != window)
    }

    fn watches_later(&self, path: &str, generation: u64) -> bool {
        self.files
            .get(path)
            .is_some_and(|w| w.generation != generation)
    }
}

/// The stream ends (the screen closed it, or opened another in its place and aborted this one): every watch of files is told, so that the screen reads by the clock again instead of waiting for a change that no longer comes.
impl Drop for Stream {
    fn drop(&mut self) {
        for watch in self.files.values_mut() {
            let _ = (watch.sink)(OrcaFilesEvent::Ended {
                message: NOT_CONNECTED.into(),
            });
        }
    }
}

const NOT_CONNECTED: &str = "接続先につながっていません";
const NOT_LISTED: &str = "入力したターミナルは Orca の一覧にないため、送りませんでした";

#[derive(Debug, PartialEq)]
enum InputRoute {
    Subscribed,
    /// The terminal is in the list but not shown (the screen showed another meanwhile): the send names no size, as it has no pane.
    Listed,
    Refused(&'static str),
}

/// Decides where keys go. `shown`: the screen asks for the terminal; `listed`: it is a terminal of the list held (`loaded`). Keys never reach a terminal other than the one they were typed in, because each send names its handle.
fn input_route(subscribed: bool, shown: bool, loaded: bool, listed: bool) -> InputRoute {
    match (subscribed, shown, loaded, listed) {
        (true, ..) => InputRoute::Subscribed,
        (false, true, ..) | (false, false, false, _) => InputRoute::Refused(NOT_CONNECTED),
        (false, false, true, true) => InputRoute::Listed,
        (false, false, true, false) => InputRoute::Refused(NOT_LISTED),
    }
}

impl Connection {
    async fn subscribe(&mut self, link: &mut WsLink, stream: &mut Stream) -> Result<(), String> {
        if !self.loaded {
            return Ok(());
        }
        let mut handles: Vec<String> = stream.watches.keys().cloned().collect();
        handles.sort();
        for handle in handles {
            if self.terminals.contains_key(&handle) || self.ended.contains(&handle) {
                continue;
            }
            let watch = stream
                .watches
                .get_mut(&handle)
                .expect("a handle just listed");
            if !has_terminal(&self.tabs, &handle) {
                self.ended.insert(handle);
                (watch.sink)(OrcaTermEvent::Ended {
                    message: "このターミナルは一覧にありません".into(),
                });
                continue;
            }
            let request_id = link
                .send_request(
                    "terminal.subscribe",
                    subscribe_params(&handle, &stream.client, watch.viewport),
                )
                .await
                .map_err(reason_of)?;
            self.terminals.insert(handle, Subscribed { request_id });
        }
        Ok(())
    }

    /// Ends the subscription of the terminal `handle`, so Orca gives the terminal back its own size. The answer is not waited for.
    async fn unsubscribe(
        &mut self,
        link: &mut WsLink,
        client: &str,
        handle: &str,
    ) -> Result<(), String> {
        if let Some(sub) = self.terminals.remove(handle) {
            link.send_request(
                "terminal.unsubscribe",
                unsubscribe_params(handle, client, &sub.request_id),
            )
            .await
            .map_err(reason_of)?;
        }
        Ok(())
    }

    async fn unsubscribe_all(&mut self, link: &mut WsLink, client: &str) -> Result<(), String> {
        let mut handles: Vec<String> = self.terminals.keys().cloned().collect();
        handles.sort();
        for handle in handles {
            self.unsubscribe(link, client, &handle).await?;
        }
        Ok(())
    }

    async fn watch_files(&mut self, link: &mut WsLink, stream: &mut Stream) -> Result<(), String> {
        let mut paths: Vec<String> = stream.files.keys().cloned().collect();
        paths.sort();
        for path in paths {
            if self.files.contains_key(&path) || self.files_ended.contains(&path) {
                continue;
            }
            let request_id = link
                .send_request("files.watch", files_watch_params(&path))
                .await
                .map_err(reason_of)?;
            self.files.insert(
                path,
                FilesSub {
                    request_id,
                    subscription: None,
                },
            );
        }
        Ok(())
    }

    /// Cancels the watch of the worktree `path`. One that Orca has not answered yet is cancelled when its `starting` comes. The answer is not waited for.
    async fn unwatch_files(&mut self, link: &mut WsLink, path: &str) -> Result<(), String> {
        let Some(sub) = self.files.remove(path) else {
            return Ok(());
        };
        match sub.subscription {
            Some(subscription) => {
                link.send_request("files.unwatch", files_unwatch_params(&subscription))
                    .await
                    .map_err(reason_of)?;
            }
            None => {
                self.files_retired.insert(sub.request_id);
            }
        }
        Ok(())
    }

    async fn reread(
        &mut self,
        link: &mut WsLink,
        sink: &mut impl FnMut(OrcaStreamEvent),
    ) -> Result<(), String> {
        self.ps_due = true;
        if self.loaded {
            self.publish(link, sink).await?;
        }
        Ok(())
    }

    async fn publish(
        &mut self,
        link: &mut WsLink,
        sink: &mut impl FnMut(OrcaStreamEvent),
    ) -> Result<(), String> {
        let unknown = unknown_worktrees(&self.ps, &self.tabs);
        if reads_ps(
            self.ps_request.is_some(),
            !unknown.is_subset(&self.asked),
            self.ps_due,
        ) {
            self.ps_due = false;
            self.asked.extend(unknown);
            self.ps_request = Some(
                link.send_request("worktree.ps", json!({"limit": WORKTREE_LIMIT}))
                    .await
                    .map_err(reason_of)?,
            );
        }
        let list = list_of(&self.ps, &self.tabs);
        if self.last_list.as_ref() != Some(&list) {
            self.last_list = Some(list.clone());
            sink(list);
        }
        Ok(())
    }

    async fn on_response(
        &mut self,
        response: &Value,
        link: &mut WsLink,
        stream: &mut Stream,
        sink: &mut impl FnMut(OrcaStreamEvent),
        on_bots_changed: &mut impl FnMut(),
    ) -> Result<(), String> {
        let id = response["id"].as_str().unwrap_or_default();
        if id == self.tabs_request {
            let result = result_of(response).map_err(reason_of)?;
            match apply_tabs(&mut self.tabs, &result) {
                TabsChange::Changed => {
                    if !self.loaded {
                        self.loaded = true;
                        stream.attempt = 0;
                        sink(OrcaStreamEvent::Status {
                            live: true,
                            message: String::new(),
                        });
                    }
                    self.publish(link, sink).await?;
                    self.subscribe(link, stream).await?;
                }
                TabsChange::Ended => return Err("一覧の購読が終わりました".into()),
                TabsChange::Other => {}
            }
        } else if self.client_events_request.as_deref() == Some(id) {
            match result_of(response) {
                Ok(result) => {
                    if bots_changed(&result) {
                        on_bots_changed();
                    }
                    if result["type"].as_str() == Some("end") {
                        self.client_events_request = None;
                    }
                }
                Err(error) => {
                    self.client_events_request = None;
                    let fault = bot_log::Fault::call("runtime.clientEvents.subscribe", error);
                    stream.log.warn("stream", "変更の購読 失敗", &fault.log);
                }
            }
        } else if self.ps_request.as_deref() == Some(id) {
            self.ps_request = None;
            // A failed read leaves the names held; the next unknown worktree, or the clock, asks again.
            match result_of(response) {
                Ok(ps) => {
                    self.ps = ps;
                    self.publish(link, sink).await?;
                }
                // A switch of the branch that came while this read was on its way is still read.
                Err(_) if self.ps_due => self.publish(link, sink).await?,
                Err(_) => {}
            }
        } else if let Some(handle) = self
            .terminals
            .iter()
            .find(|(_, t)| t.request_id == id)
            .map(|(handle, _)| handle.clone())
        {
            let event = match result_of(response) {
                Ok(result) => term_event_of(&result),
                Err(e) => Some(OrcaTermEvent::Ended {
                    message: reason_of(e),
                }),
            };
            if let Some(event) = event {
                if matches!(event, OrcaTermEvent::Ended { .. }) {
                    self.terminals.remove(&handle);
                    self.ended.insert(handle.clone());
                }
                let taken = stream
                    .watches
                    .get_mut(&handle)
                    .is_some_and(|w| (w.sink)(event));
                if !taken {
                    stream.watches.remove(&handle);
                    self.unsubscribe(link, &stream.client, &handle).await?;
                }
            }
        } else if let Some(path) = self
            .files
            .iter()
            .find(|(_, s)| s.request_id == id)
            .map(|(path, _)| path.clone())
        {
            let frame = match result_of(response) {
                Ok(result) => files_frame_of(&result),
                Err(e) => Some(FilesFrame::Event(OrcaFilesEvent::Ended {
                    message: reason_of(e),
                })),
            };
            match frame {
                Some(FilesFrame::Starting(subscription)) => {
                    if let Some(sub) = self.files.get_mut(&path) {
                        sub.subscription = Some(subscription);
                    }
                }
                Some(FilesFrame::Event(event)) => {
                    if matches!(event, OrcaFilesEvent::Ended { .. }) {
                        self.files.remove(&path);
                        self.files_ended.insert(path.clone());
                    }
                    let taken = stream.files.get_mut(&path).is_some_and(|w| (w.sink)(event));
                    if !taken {
                        stream.files.remove(&path);
                        self.unwatch_files(link, &path).await?;
                    }
                }
                None => {}
            }
        } else if self.files_retired.contains(id) {
            let frame = result_of(response).ok().as_ref().and_then(files_frame_of);
            match frame {
                Some(FilesFrame::Starting(subscription)) => {
                    self.files_retired.remove(id);
                    link.send_request("files.unwatch", files_unwatch_params(&subscription))
                        .await
                        .map_err(reason_of)?;
                }
                // The watch failed or ended before it was cancelled: nothing is left to cancel.
                Some(FilesFrame::Event(OrcaFilesEvent::Ended { .. })) => {
                    self.files_retired.remove(id);
                }
                None if response["ok"] == false => {
                    self.files_retired.remove(id);
                }
                _ => {}
            }
        } else if let Some(reply) = self.inputs.remove(id) {
            let _ = reply.send(
                result_of(response)
                    .map_err(reason_of)
                    .and_then(|result| check_accepted(&result)),
            );
        }
        Ok(())
    }

    async fn on_command(
        &mut self,
        command: Option<StreamCommand>,
        link: &mut WsLink,
        stream: &mut Stream,
        sink: &mut impl FnMut(OrcaStreamEvent),
    ) -> Result<bool, String> {
        match command {
            None | Some(StreamCommand::Close) => return Ok(false),
            Some(StreamCommand::Worktrees) => self.reread(link, sink).await?,
            Some(StreamCommand::Terminal(watch)) => {
                let handle = watch.handle.clone();
                self.unsubscribe(link, &stream.client, &handle).await?;
                self.ended.remove(&handle);
                stream.watches.insert(handle, watch);
                self.subscribe(link, stream).await?;
            }
            Some(StreamCommand::TerminalClose(handle, window, generation)) => {
                if stream.shows_later(&handle, &window, generation) {
                    return Ok(true);
                }
                stream.watches.remove(&handle);
                self.ended.remove(&handle);
                self.unsubscribe(link, &stream.client, &handle).await?;
            }
            Some(StreamCommand::Files(watch)) => {
                let path = watch.path.clone();
                self.unwatch_files(link, &path).await?;
                self.files_ended.remove(&path);
                stream.files.insert(path, watch);
                self.watch_files(link, stream).await?;
            }
            Some(StreamCommand::FilesClose(path, generation)) => {
                if stream.watches_later(&path, generation) {
                    return Ok(true);
                }
                stream.files.remove(&path);
                self.files_ended.remove(&path);
                self.unwatch_files(link, &path).await?;
            }
            Some(StreamCommand::Viewport(handle, viewport)) => {
                if let Some(watch) = stream.watches.get_mut(&handle) {
                    watch.viewport = viewport;
                    if self.terminals.contains_key(&handle) {
                        // The answer is of no use: a size Orca does not take leaves the terminal as it was.
                        link.send_request(
                            "terminal.updateViewport",
                            viewport_params(&handle, &stream.client, viewport),
                        )
                        .await
                        .map_err(reason_of)?;
                    }
                }
            }
            Some(StreamCommand::Input(handle, text, fit, reply)) => {
                if let (Some(fit), Some(watch)) = (fit, stream.watches.get_mut(&handle)) {
                    watch.viewport = fit;
                }
                let viewport = stream.watches.get(&handle).map(|w| w.viewport);
                match input_route(
                    self.terminals.contains_key(&handle),
                    viewport.is_some(),
                    self.loaded,
                    has_terminal(&self.tabs, &handle),
                ) {
                    InputRoute::Refused(reason) => {
                        let _ = reply.send(Err(reason.into()));
                    }
                    // The terminal fits its pane, so every send of a subscribed terminal claims the pane's size, as Orca's own screen does; one not shown has no pane.
                    InputRoute::Subscribed | InputRoute::Listed => {
                        let id = link
                            .send_request(
                                "terminal.send",
                                input_params(&handle, &text, &stream.client, viewport),
                            )
                            .await
                            .map_err(reason_of)?;
                        self.inputs.insert(id, reply);
                    }
                }
            }
        }
        Ok(true)
    }
}

async fn serve(
    link: &mut WsLink,
    stream: &mut Stream,
    commands: &mut UnboundedReceiver<StreamCommand>,
    sink: &mut impl FnMut(OrcaStreamEvent),
    on_bots_changed: &mut impl FnMut(),
) -> Result<(), String> {
    let ps = link
        .request("worktree.ps", json!({"limit": WORKTREE_LIMIT}))
        .await
        .map_err(reason_of)?;
    let tabs_request = link
        .send_request("session.tabs.subscribeAll", json!({}))
        .await
        .map_err(reason_of)?;
    let client_events_request = Some(
        link.send_request("runtime.clientEvents.subscribe", json!({}))
            .await
            .map_err(reason_of)?,
    );
    if stream.connected_once {
        on_bots_changed();
    } else {
        stream.connected_once = true;
    }
    let mut connection = Connection {
        ps,
        asked: HashSet::new(),
        ps_request: None,
        ps_due: false,
        tabs_request,
        client_events_request,
        tabs: HashMap::new(),
        loaded: false,
        terminals: HashMap::new(),
        ended: HashSet::new(),
        inputs: HashMap::new(),
        last_list: None,
        files: HashMap::new(),
        files_ended: HashSet::new(),
        files_retired: HashSet::new(),
    };
    connection.watch_files(link, stream).await?;
    let mut ps_at = Instant::now() + PS_EVERY;
    loop {
        let silence = link.silence_deadline();
        tokio::select! {
            command = commands.recv() => {
                if !connection.on_command(command, link, stream, sink).await? {
                    // Best effort: closing the socket ends the subscriptions anyway.
                    let _ = connection.unsubscribe_all(link, &stream.client).await;
                    return Ok(());
                }
            }
            () = sleep_until(silence) => return Err("接続先からの応答が途絶えました".into()),
            () = sleep_until(ps_at) => {
                ps_at = Instant::now() + PS_EVERY;
                // A read that is still on its way after the period is the read of this period.
                if connection.ps_request.is_none() {
                    connection.reread(link, sink).await?;
                }
            }
            response = link.next_response() => {
                if let Some(response) = response? {
                    connection
                        .on_response(&response, link, stream, sink, on_bots_changed)
                        .await?;
                }
            }
        }
    }
}

/// Connects and serves again and again, after a growing wait, until the screen closes the stream. While disconnected the terminal to show is remembered and keys are refused.
async fn run_loop<F, Fut>(
    mut open: F,
    mut commands: UnboundedReceiver<StreamCommand>,
    mut sink: impl FnMut(OrcaStreamEvent),
    mut on_bots_changed: impl FnMut(),
    log: bot_log::Subject,
    client: String,
) where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<WsLink, String>>,
{
    let mut stream = Stream {
        client,
        watches: HashMap::new(),
        files: HashMap::new(),
        attempt: 0,
        connected_once: false,
        log,
    };
    loop {
        let result = match open().await {
            Ok(mut link) => {
                serve(
                    &mut link,
                    &mut stream,
                    &mut commands,
                    &mut sink,
                    &mut on_bots_changed,
                )
                .await
            }
            Err(reason) => Err(reason),
        };
        let Err(reason) = result else {
            return;
        };
        // A watch of files is set again with the next connection: until its `ready` the screen reads by the clock.
        stream.files.retain(|_, w| {
            (w.sink)(OrcaFilesEvent::Ended {
                message: reason.clone(),
            })
        });
        sink(OrcaStreamEvent::Status {
            live: false,
            message: reason,
        });
        let until = Instant::now() + backoff(stream.attempt);
        stream.attempt += 1;
        loop {
            tokio::select! {
                () = sleep_until(until) => break,
                command = commands.recv() => match command {
                    None | Some(StreamCommand::Close) => return,
                    Some(StreamCommand::Terminal(watch)) => {
                        stream.watches.insert(watch.handle.clone(), watch);
                    }
                    Some(StreamCommand::TerminalClose(handle, window, generation)) => {
                        if !stream.shows_later(&handle, &window, generation) {
                            stream.watches.remove(&handle);
                        }
                    }
                    Some(StreamCommand::Files(watch)) => {
                        stream.files.insert(watch.path.clone(), watch);
                    }
                    Some(StreamCommand::FilesClose(path, generation)) => {
                        if !stream.watches_later(&path, generation) {
                            stream.files.remove(&path);
                        }
                    }
                    Some(StreamCommand::Viewport(handle, viewport)) => {
                        if let Some(watch) = stream.watches.get_mut(&handle) {
                            watch.viewport = viewport;
                        }
                    }
                    Some(StreamCommand::Input(_, _, _, reply)) => {
                        let _ = reply.send(Err(NOT_CONNECTED.into()));
                    }
                    // The next connection reads `worktree.ps` when it opens.
                    Some(StreamCommand::Worktrees) => {}
                },
            }
        }
    }
}

struct Active {
    task: tauri::async_runtime::JoinHandle<()>,
    commands: UnboundedSender<StreamCommand>,
}

/// The streams that run, one for each place (A-12, A-33): this machine's Orca (`local`) and the saved environment that is the target (`saved`, with its name).
/// Opening a stream ends only the one that held its place, so a saved environment's stream and this machine's run side by side; every command names its place.
struct Streams<T> {
    local: Option<T>,
    saved: Option<(String, T)>,
}

impl<T> Default for Streams<T> {
    fn default() -> Self {
        Streams {
            local: None,
            saved: None,
        }
    }
}

impl<T> Streams<T> {
    /// The stream of `environment` (`None`: this machine); a saved environment other than the one streamed has none.
    fn get(&self, environment: Option<&str>) -> Option<&T> {
        match environment {
            None => self.local.as_ref(),
            Some(name) => self
                .saved
                .as_ref()
                .filter(|(held, _)| held == name)
                .map(|(_, stream)| stream),
        }
    }

    /// Takes `stream` as the one of `environment` and gives back the one it replaces: another saved environment's stream is replaced by it, as only one saved environment is streamed.
    fn put(&mut self, environment: Option<String>, stream: T) -> Option<T> {
        match environment {
            None => self.local.replace(stream),
            Some(name) => self.saved.replace((name, stream)).map(|(_, old)| old),
        }
    }

    /// Takes the stream of `environment` out; a close for a saved environment that is no longer the one streamed takes none.
    fn take(&mut self, environment: Option<&str>) -> Option<T> {
        match environment {
            None => self.local.take(),
            Some(name) if self.get(Some(name)).is_some() => self.saved.take().map(|(_, s)| s),
            Some(_) => None,
        }
    }
}

#[derive(Default)]
pub struct OrcaStream(std::sync::Mutex<Streams<Active>>);

impl OrcaStream {
    fn send(&self, environment: Option<&str>, command: StreamCommand) -> Result<(), String> {
        self.0
            .lock()
            .unwrap()
            .get(environment)
            .ok_or(NOT_CONNECTED)?
            .commands
            .send(command)
            .map_err(|_| NOT_CONNECTED.to_owned())
    }

    /// Has the stream of `environment` (`None`: this machine), if it runs, read `worktree.ps` again now (the app switched the branch of a worktree, and the list says the branch).
    pub fn reread_worktrees(&self, environment: Option<&str>) {
        let _ = self.send(environment, StreamCommand::Worktrees);
    }
}

/// Gives each event of the list to the screen, placed in `place`; a send that fails (the screen is gone) ends the stream.
fn sink_of(
    channel: tauri::ipc::Channel<OrcaStreamEvent>,
    closer: UnboundedSender<StreamCommand>,
    place: Option<String>,
) -> impl FnMut(OrcaStreamEvent) {
    move |event| {
        if channel.send(placed_in(event, place.as_deref())).is_err() {
            let _ = closer.send(StreamCommand::Close);
        }
    }
}

/// Starts the stream of the saved environment `environment` (`None`: this machine's Orca, which needs the pairing of `orca_pairing`, else the answer is an error and nothing runs), which sends the list through `channel` until the next open or close of its place.
/// It ends the stream that held its place (another saved environment's, or this machine's own) and no other: the two places stream at once.
#[tauri::command]
pub async fn orca_stream_open(
    app: tauri::AppHandle,
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    channel: tauri::ipc::Channel<OrcaStreamEvent>,
) -> Result<(), String> {
    if environment.as_deref().is_some_and(|e| e.trim().is_empty()) {
        return Err("接続先が正しくありません".into());
    }
    if environment.is_none() && !is_paired().await? {
        return Err(NO_PAIRING.into());
    }
    let mut streams = state.0.lock().unwrap();
    let (commands, receiver) = unbounded_channel();
    let sink = sink_of(channel, commands.clone(), environment.clone());
    let place = environment.clone();
    let log = bot_log::Subject::of_app(&app, "-", environment.as_deref());
    let on_bots_changed = move || {
        crate::screen_bridge::notify_changed(&app, crate::orca_bots::BOTS_CHANGE);
    };
    let task = match environment {
        Some(environment) => tauri::async_runtime::spawn(run_loop(
            move || connect_environment(environment.clone()),
            receiver,
            sink,
            on_bots_changed,
            log,
            new_client(),
        )),
        None => tauri::async_runtime::spawn(run_loop(
            connect_local,
            receiver,
            sink,
            on_bots_changed,
            log,
            new_client(),
        )),
    };
    if let Some(old) = streams.put(place, Active { task, commands }) {
        old.task.abort();
    }
    Ok(())
}

/// Ends the stream of `environment` (`None`: this machine's Orca), if it runs (its subscriptions end with its connection); the stream of the other place stays.
#[tauri::command]
pub async fn orca_stream_close(
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
) -> Result<(), String> {
    if let Some(active) = state.0.lock().unwrap().take(environment.as_deref()) {
        let _ = active.commands.send(StreamCommand::Close);
    }
    Ok(())
}

/// Shows the terminal `handle` of the stream of `environment` (`None`: this machine's), the place of the tab (as another pane's terminal may be shown too): its screen and what it prints go through `channel`. `viewport` is the size the pane fits, which the subscription registers. The showing is of the window that calls (`webview`), whose generations are its own.
#[tauri::command]
pub async fn orca_stream_terminal(
    webview: tauri::Webview,
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    handle: String,
    generation: u64,
    viewport: OrcaViewport,
    channel: tauri::ipc::Channel<OrcaTermEvent>,
) -> Result<(), String> {
    check_handle(&handle)?;
    state.send(
        environment.as_deref(),
        StreamCommand::Terminal(Watch {
            handle,
            window: webview.label().to_owned(),
            generation,
            viewport,
            sink: Box::new(move |event| channel.send(event).is_ok()),
        }),
    )
}

/// Shows the terminal `handle` of the stream of `environment` no more: it is unsubscribed, and Orca gives it back its own size. It ends only a showing of the window that calls (`webview`).
#[tauri::command]
pub async fn orca_stream_terminal_close(
    webview: tauri::Webview,
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    handle: String,
    generation: u64,
) -> Result<(), String> {
    check_handle(&handle)?;
    let _ = state.send(
        environment.as_deref(),
        StreamCommand::TerminalClose(handle, webview.label().to_owned(), generation),
    );
    Ok(())
}

/// Watches the files of the worktree at `path` on the stream of `environment` (`None`: this machine's), the place of the tab: `ready` once the watch is set, then each change, and `ended` when it ends. Where no stream runs the answer is 「接続先につながっていません」 and the channel gets `ended`.
#[tauri::command]
pub async fn orca_stream_files(
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    path: String,
    generation: u64,
    channel: tauri::ipc::Channel<OrcaFilesEvent>,
) -> Result<(), String> {
    check_worktree(&path)?;
    let failed = channel.clone();
    state
        .send(
            environment.as_deref(),
            StreamCommand::Files(FilesWatch {
                path,
                generation,
                sink: Box::new(move |event| channel.send(event).is_ok()),
            }),
        )
        .inspect_err(|reason| {
            let _ = failed.send(OrcaFilesEvent::Ended {
                message: reason.clone(),
            });
        })
}

/// Watches the files of the worktree at `path` no more: the watch is cancelled with `files.unwatch`. It ends only the watch of its generation.
#[tauri::command]
pub async fn orca_stream_files_close(
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    path: String,
    generation: u64,
) -> Result<(), String> {
    check_worktree(&path)?;
    let _ = state.send(
        environment.as_deref(),
        StreamCommand::FilesClose(path, generation),
    );
    Ok(())
}

#[tauri::command]
pub async fn orca_stream_viewport(
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    handle: String,
    viewport: OrcaViewport,
) -> Result<(), String> {
    check_handle(&handle)?;
    state.send(
        environment.as_deref(),
        StreamCommand::Viewport(handle, viewport),
    )
}

/// Types `text` into the terminal `handle` of the stream of `environment`, as it is (no Enter is added), only while it is a terminal shown.
/// `viewport` is the size the pane fits as the keys are typed (null for a terminal that is not shown): the send claims it.
#[tauri::command]
pub async fn orca_stream_input(
    state: tauri::State<'_, OrcaStream>,
    environment: Option<String>,
    handle: String,
    text: String,
    viewport: Option<OrcaViewport>,
) -> Result<(), String> {
    check_handle(&handle)?;
    check_keys(&text)?;
    let (reply, answer) = oneshot::channel();
    state.send(
        environment.as_deref(),
        StreamCommand::Input(handle, text, viewport, reply),
    )?;
    answer
        .await
        .unwrap_or_else(|_| Err("接続が切れたため、入力を送れたか分かりません".into()))
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };

    use super::*;
    use crate::{
        orca::{OrcaGroup, OrcaStatus},
        orca_e2ee::testing::Desktop,
        orca_link::ws_testing::{bind, FakeDesktop},
    };

    fn ps() -> Value {
        json!({"worktrees": [
            {"worktreeId": "r1::/w/a", "path": "/w/a", "repo": "a", "repoId": "r1", "displayName": "main",
             "lastActivityAt": 1_000, "sidebarStatus": "working",
             "agents": [{"paneKey": "old:old", "hasLivePty": true, "agentType": "claude", "state": "working"}]},
            {"worktreeId": "r2::/w/b", "path": "/w/b", "repo": "b", "repoId": "r2", "displayName": "dev", "lastActivityAt": 500},
        ]})
    }

    fn claude_tab(tab: &str, handle: Option<&str>, state: &str, updated: u64) -> Value {
        json!({
            "type": "terminal", "id": format!("{tab}-leaf"), "title": "claude", "parentTabId": tab, "leafId": "l1",
            "status": if handle.is_some() { "ready" } else { "pending-handle" }, "terminal": handle,
            "agentStatus": {"paneKey": format!("{tab}:l1"), "state": state, "agentType": "claude", "prompt": "Fix the bug\nmore",
                            "updatedAt": updated, "stateStartedAt": 900},
            "isActive": true,
        })
    }

    fn shell_tab(tab: &str, handle: &str, title: &str) -> Value {
        json!({"type": "terminal", "id": format!("{tab}-leaf"), "title": title, "parentTabId": tab, "leafId": "l2",
               "status": "ready", "terminal": handle, "agentStatus": null, "isActive": false})
    }

    fn snapshots(worktrees: &[(&str, Vec<Value>)]) -> Value {
        json!({"type": "snapshots", "snapshots": worktrees.iter().map(|(id, tabs)| json!({"worktree": id, "tabs": tabs})).collect::<Vec<_>>()})
    }

    fn held(result: &Value) -> HashMap<String, Value> {
        let mut tabs = HashMap::new();
        assert_eq!(apply_tabs(&mut tabs, result), TabsChange::Changed);
        tabs
    }

    #[test]
    fn snapshots_replace_the_tabs_and_an_update_replaces_or_removes_one_worktree() {
        let mut tabs = held(&snapshots(&[
            ("r1::/w/a", vec![shell_tab("t1", "term_1", "zsh")]),
            ("r2::/w/b", vec![]),
        ]));
        assert_eq!(tabs.len(), 2);
        let update = json!({"type": "updated", "worktree": "r2::/w/b", "tabs": [shell_tab("t2", "term_2", "vim")]});
        assert_eq!(apply_tabs(&mut tabs, &update), TabsChange::Changed);
        assert_eq!(tabs["r2::/w/b"][0]["terminal"], "term_2");
        let removed =
            json!({"type": "updated", "worktree": "r1::/w/a", "removed": true, "tabs": []});
        assert_eq!(apply_tabs(&mut tabs, &removed), TabsChange::Changed);
        assert!(!tabs.contains_key("r1::/w/a"));
        let mut tabs2 = tabs.clone();
        apply_tabs(&mut tabs2, &snapshots(&[("r3::/w/c", vec![])]));
        assert_eq!(tabs2.keys().collect::<Vec<_>>(), ["r3::/w/c"]);
        assert_eq!(
            apply_tabs(&mut tabs, &json!({"type": "end"})),
            TabsChange::Ended
        );
        let before = tabs.clone();
        assert_eq!(
            apply_tabs(&mut tabs, &json!({"type": "other"})),
            TabsChange::Other
        );
        apply_tabs(&mut tabs, &json!({"type": "updated", "tabs": []}));
        assert_eq!(tabs, before);
        assert_eq!(apply_tabs(&mut tabs, &Value::Null), TabsChange::Other);
    }

    #[test]
    fn the_list_of_the_environment_is_placed_in_it_and_a_status_is_left_as_it_is() {
        let tabs = held(&snapshots(&[(
            "r1::/w/a",
            vec![
                claude_tab("t1", Some("term_c"), "working", 2_000),
                shell_tab("t2", "term_s", "zsh"),
            ],
        )]));
        let OrcaStreamEvent::List {
            rows,
            worktrees,
            projects,
            terminals,
        } = placed_in(list_of(&ps(), &tabs), Some("Lab"))
        else {
            panic!()
        };
        let lab = Some("Lab");
        assert!(!rows.is_empty() && !worktrees.is_empty() && !projects.is_empty());
        assert!(!terminals.is_empty());
        assert!(rows.iter().all(|i| i.environment.as_deref() == lab));
        assert!(worktrees.iter().all(|i| i.environment.as_deref() == lab));
        assert!(projects.iter().all(|i| i.environment.as_deref() == lab));
        assert!(terminals.iter().all(|i| i.environment.as_deref() == lab));
        let status = OrcaStreamEvent::Status {
            live: true,
            message: String::new(),
        };
        assert_eq!(placed_in(status.clone(), Some("Lab")), status);
        let OrcaStreamEvent::List { rows, .. } =
            placed_in(placed_in(list_of(&ps(), &tabs), Some("Lab")), None)
        else {
            panic!()
        };
        assert!(rows.iter().all(|i| i.environment.is_none()));
    }

    #[test]
    fn the_list_is_built_from_the_tabs_and_named_by_the_worktrees() {
        let tabs = held(&snapshots(&[(
            "r1::/w/a",
            vec![
                claude_tab("t1", Some("term_c"), "working", 2_000),
                shell_tab("t2", "term_s", "zsh"),
                json!({"type": "browser", "id": "b1", "title": "docs"}),
            ],
        )]));
        let OrcaStreamEvent::List {
            rows,
            worktrees,
            projects,
            terminals,
        } = list_of(&ps(), &tabs)
        else {
            panic!()
        };
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row.pane_key.as_deref(), Some("t1:l1"));
        assert_eq!(row.handle.as_deref(), Some("term_c"));
        assert_eq!(row.line, "Fix the bug");
        assert_eq!((row.repo.as_str(), row.branch.as_str()), ("a", "main"));
        assert_eq!(row.group, OrcaGroup::Working);
        assert_eq!(row.project_key, "r1");
        assert_eq!(terminals.len(), 1);
        assert_eq!(terminals[0].handle, "term_s");
        assert_eq!(terminals[0].title, "zsh");
        assert_eq!(worktrees.len(), 2);
        assert_eq!(projects[0].key, "r1");
        assert_eq!(projects[0].sessions, 2);
        assert_eq!(projects[0].status, OrcaStatus::Working);
        assert_eq!(projects[1].status, OrcaStatus::Idle);
    }

    #[test]
    fn a_tab_whose_prompt_is_a_message_of_the_harness_is_named_by_its_terminal_title() {
        // The stream's `agentStatus` has no `conversationName`, so the row of a saved environment is named by the title of its pane's terminal, as the row of this machine is.
        let mut tab = claude_tab("t1", Some("term_c"), "working", 2_000);
        tab["title"] = json!("◑ 質問の題名");
        tab["agentStatus"]["prompt"] = json!(
            "<event kind=\"repl-eval\" at=\"2026-11-16T09:34:08.063Z\"> <result>st:  M apps/wonder-web/src/features/param/stor"
        );
        tab["agentStatus"]["lastAssistantMessage"] =
            json!("{\"attributes\":{\"created_at\":\"2026-11-16T09:34:08Z\"},\"id\":1}");
        let tabs = held(&snapshots(&[("r1::/w/a", vec![tab])]));
        let OrcaStreamEvent::List { rows, .. } = list_of(&ps(), &tabs) else {
            panic!()
        };
        assert_eq!(rows[0].line, "質問の題名");
        assert_eq!(rows[0].latest, None);
    }

    #[test]
    fn a_tab_without_a_terminal_is_a_row_that_takes_no_keys() {
        let tabs = held(&snapshots(&[(
            "r1::/w/a",
            vec![claude_tab("t1", None, "waiting", 2_000)],
        )]));
        let (worktrees, terminals) = documents_of(&ps(), &tabs);
        assert_eq!(worktrees["worktrees"][0]["agents"][0]["hasLivePty"], false);
        assert_eq!(terminals["terminals"], json!([]));
        let OrcaStreamEvent::List { rows, .. } = list_of(&ps(), &tabs) else {
            panic!()
        };
        assert!(rows.is_empty());
        assert!(!has_terminal(&tabs, "term_c"));
    }

    #[test]
    fn the_agent_type_falls_back_to_the_agent_the_tab_launched() {
        let mut tab = claude_tab("t1", Some("term_c"), "done", 2_000);
        tab["agentStatus"]
            .as_object_mut()
            .unwrap()
            .remove("agentType");
        tab["launchAgent"] = json!("claude");
        let tabs = held(&snapshots(&[("r1::/w/a", vec![tab])]));
        let OrcaStreamEvent::List {
            rows, terminals, ..
        } = list_of(&ps(), &tabs)
        else {
            panic!()
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].group, OrcaGroup::Done);
        assert!(terminals.is_empty());
        assert!(has_terminal(&tabs, "term_c"));
    }

    #[test]
    fn a_tab_of_another_agent_is_a_row_with_the_kind_its_status_says() {
        let mut tab = claude_tab("t1", Some("term_c"), "working", 2_000);
        tab["agentStatus"]["agentType"] = json!("antigravity");
        let tabs = held(&snapshots(&[("r1::/w/a", vec![tab])]));
        let OrcaStreamEvent::List {
            rows, terminals, ..
        } = list_of(&ps(), &tabs)
        else {
            panic!()
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].agent.as_deref(), Some("antigravity"));
        assert_eq!(rows[0].handle.as_deref(), Some("term_c"));
        assert!(terminals.is_empty());
    }

    #[test]
    fn a_claude_tab_without_a_status_stays_a_row_of_its_pane() {
        // Orca drops `agentStatus` for a moment while the pane keeps its terminal: the tab must not leave the list.
        let mut tab = claude_tab("t1", Some("term_c"), "done", 2_000);
        tab["agentStatus"] = Value::Null;
        tab["launchAgent"] = json!("claude");
        let tabs = held(&snapshots(&[("r1::/w/a", vec![tab.clone()])]));
        let (worktrees, _) = documents_of(&ps(), &tabs);
        let agent = &worktrees["worktrees"][0]["agents"][0];
        assert_eq!(agent["paneKey"], "t1:l1");
        assert_eq!(agent["hasLivePty"], true);
        assert_eq!(agent["state"], "inactive");
        let OrcaStreamEvent::List {
            rows, terminals, ..
        } = list_of(&ps(), &tabs)
        else {
            panic!()
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].pane_key.as_deref(), Some("t1:l1"));
        assert_eq!(rows[0].handle.as_deref(), Some("term_c"));
        assert_eq!(rows[0].group, OrcaGroup::Working);
        assert_eq!(rows[0].status, OrcaStatus::Idle);
        assert!(terminals.is_empty());
        let with_status = held(&snapshots(&[(
            "r1::/w/a",
            vec![claude_tab("t1", Some("term_c"), "done", 2_000)],
        )]));
        let OrcaStreamEvent::List { rows: after, .. } = list_of(&ps(), &with_status) else {
            panic!()
        };
        assert_eq!(after[0].pane_key, rows[0].pane_key);
        for (launch, handle) in [
            ("claude", None),
            ("", Some("term_c")),
            ("codex", Some("term_c")),
        ] {
            let mut other = tab.clone();
            other["launchAgent"] = json!(launch);
            other["terminal"] = json!(handle);
            let tabs = held(&snapshots(&[("r1::/w/a", vec![other])]));
            let (worktrees, _) = documents_of(&ps(), &tabs);
            assert_eq!(worktrees["worktrees"][0]["agents"], json!([]));
        }
        let mut no_leaf = tab;
        no_leaf["leafId"] = Value::Null;
        let tabs = held(&snapshots(&[("r1::/w/a", vec![no_leaf])]));
        let (worktrees, _) = documents_of(&ps(), &tabs);
        assert_eq!(worktrees["worktrees"][0]["agents"], json!([]));
    }

    #[test]
    fn a_terminal_tab_that_orca_says_ended_is_a_plain_terminal_that_ended() {
        let mut gone = shell_tab("t1", "term_gone", "zsh");
        gone["connected"] = json!(false);
        gone["writable"] = json!(false);
        let mut caused = shell_tab("t2", "term_caused", "zsh");
        caused["exitCause"] = json!({"kind": "exited", "code": 0});
        let live = shell_tab("t3", "term_live", "zsh");
        let tabs = held(&snapshots(&[("r1::/w/a", vec![gone, caused, live])]));
        let (_, documents) = documents_of(&ps(), &tabs);
        assert_eq!(documents["terminals"][0]["connected"], false);
        assert_eq!(documents["terminals"][1]["exitCause"]["kind"], "exited");
        let OrcaStreamEvent::List { terminals, .. } = list_of(&ps(), &tabs) else {
            panic!()
        };
        let ended: Vec<_> = terminals
            .iter()
            .map(|t| (t.handle.as_str(), t.ended))
            .collect();
        assert_eq!(
            ended,
            [
                ("term_gone", true),
                ("term_caused", true),
                ("term_live", false)
            ]
        );
    }

    #[test]
    fn a_terminal_tab_is_in_exactly_one_kind_whatever_its_status_and_launch() {
        let with = |status: Value, launch: Value, leaf: Value| {
            let mut tab = shell_tab("t1", "term_c", "x");
            tab["agentStatus"] = status;
            tab["launchAgent"] = launch;
            tab["leafId"] = leaf;
            tab
        };
        let status = |agent: Value| json!({"paneKey": "t1:l2", "state": "working", "agentType": agent, "updatedAt": 2_000});
        let cases = [
            (
                "a Claude status",
                with(status(json!("claude")), Value::Null, json!("l2")),
                (1, 0),
            ),
            (
                "a Claude status of another pane",
                with(
                    json!({"paneKey": "x:y", "state": "working", "agentType": "claude"}),
                    Value::Null,
                    json!("l2"),
                ),
                (0, 1),
            ),
            (
                "a status of another agent",
                with(status(json!("codex")), Value::Null, json!("l2")),
                (1, 0),
            ),
            (
                "a status of no agent",
                with(status(Value::Null), Value::Null, json!("l2")),
                (1, 0),
            ),
            (
                "a status of no agent, Claude launched",
                with(status(Value::Null), json!("claude"), json!("l2")),
                (1, 0),
            ),
            (
                "no status, Claude launched",
                with(Value::Null, json!("claude"), json!("l2")),
                (1, 0),
            ),
            (
                "no status, Claude launched, no leaf",
                with(Value::Null, json!("claude"), Value::Null),
                (0, 1),
            ),
            (
                "no status, another agent launched",
                with(Value::Null, json!("codex"), json!("l2")),
                (0, 1),
            ),
            (
                "no status, nothing launched",
                with(Value::Null, Value::Null, json!("l2")),
                (0, 1),
            ),
        ];
        for (name, tab, want) in cases {
            let tabs = held(&snapshots(&[("r1::/w/a", vec![tab])]));
            let OrcaStreamEvent::List {
                rows, terminals, ..
            } = list_of(&ps(), &tabs)
            else {
                panic!()
            };
            let got = (
                rows.iter()
                    .filter(|r| r.handle.as_deref() == Some("term_c"))
                    .count(),
                terminals.iter().filter(|t| t.handle == "term_c").count(),
            );
            assert_eq!(got, want, "{name}");
        }
    }

    #[test]
    fn only_a_worktree_with_terminals_that_ps_does_not_list_is_unknown() {
        let tabs = held(&snapshots(&[
            ("r1::/w/a", vec![shell_tab("t1", "term_1", "zsh")]),
            ("r9::/w/z", vec![shell_tab("t9", "term_9", "zsh")]),
            (
                "r8::/w/y",
                vec![json!({"type": "browser", "id": "b", "title": "x"})],
            ),
        ]));
        assert_eq!(
            unknown_worktrees(&ps(), &tabs),
            HashSet::from(["r9::/w/z".to_owned()])
        );
        assert_eq!(
            unknown_worktrees(&Value::Null, &HashMap::new()),
            HashSet::new()
        );
    }

    #[test]
    fn odd_documents_are_tolerated() {
        let OrcaStreamEvent::List {
            rows,
            worktrees,
            projects,
            terminals,
            ..
        } = list_of(&Value::Null, &HashMap::new())
        else {
            panic!()
        };
        assert!(
            rows.is_empty() && worktrees.is_empty() && projects.is_empty() && terminals.is_empty()
        );
        let mut tabs = HashMap::new();
        tabs.insert("r1::/w/a".to_owned(), json!("not tabs"));
        assert!(
            matches!(list_of(&ps(), &tabs), OrcaStreamEvent::List { rows, .. } if rows.is_empty())
        );
    }

    #[test]
    fn a_terminal_answer_is_its_screen_its_bytes_its_size_or_its_end() {
        assert_eq!(
            term_event_of(
                &json!({"type": "scrollback", "lines": ["x"], "serialized": "\u{1b}[1mhi", "cols": 100, "rows": 30})
            ),
            Some(OrcaTermEvent::Snapshot {
                data: "\u{1b}[1mhi".into(),
                cols: Some(100),
                rows: Some(30)
            })
        );
        assert_eq!(
            term_event_of(&json!({"type": "subscribed", "lines": ["a", "b"], "streamId": null})),
            Some(OrcaTermEvent::Snapshot {
                data: "a\r\nb".into(),
                cols: None,
                rows: None
            })
        );
        assert_eq!(
            term_event_of(&json!({"type": "data", "chunk": "ls\r\n"})),
            Some(OrcaTermEvent::Output {
                data: "ls\r\n".into()
            })
        );
        assert_eq!(
            term_event_of(&json!({"type": "end"})),
            Some(OrcaTermEvent::Ended {
                message: String::new()
            })
        );
        for none in [
            json!({"type": "data"}),
            json!({"type": "other"}),
            Value::Null,
        ] {
            assert_eq!(term_event_of(&none), None, "{none}");
        }
        assert_eq!(
            term_event_of(&json!({"type": "scrollback", "cols": 70_000, "rows": -1})),
            Some(OrcaTermEvent::Snapshot {
                data: String::new(),
                cols: None,
                rows: None
            })
        );
    }

    #[test]
    fn a_size_orca_sets_carries_its_mode() {
        let size = |mode: &str, cols: u64, rows: u64| {
            term_event_of(
                &json!({"type": "fit-override-changed", "mode": mode, "cols": cols, "rows": rows}),
            )
        };
        for (mode, fit) in [
            ("remote-desktop-fit", OrcaFitMode::RemoteDesktopFit),
            ("desktop-fit", OrcaFitMode::DesktopFit),
            ("mobile-fit", OrcaFitMode::MobileFit),
        ] {
            assert_eq!(
                size(mode, 80, 24),
                Some(OrcaTermEvent::Size {
                    mode: fit,
                    cols: 80,
                    rows: 24
                }),
                "{mode}"
            );
        }
        // Only `desktop-fit` may say 0 (no size of Orca's own: the pane is fitted); the others need both sizes, as Orca's own client reads them.
        assert_eq!(
            size("desktop-fit", 0, 0),
            Some(OrcaTermEvent::Size {
                mode: OrcaFitMode::DesktopFit,
                cols: 0,
                rows: 0
            })
        );
        assert_eq!(size("remote-desktop-fit", 0, 24), None);
        assert_eq!(size("mobile-fit", 80, 0), None);
        for none in [
            json!({"type": "fit-override-changed", "cols": 80, "rows": 24}),
            json!({"type": "fit-override-changed", "mode": "other-fit", "cols": 80, "rows": 24}),
            json!({"type": "fit-override-changed", "mode": "desktop-fit", "cols": 80}),
            json!({"type": "fit-override-changed", "mode": "desktop-fit", "cols": -1, "rows": 24}),
            json!({"type": "fit-override-changed", "mode": "desktop-fit", "cols": 70_000, "rows": 24}),
        ] {
            assert_eq!(term_event_of(&none), None, "{none}");
        }
    }

    #[test]
    fn the_params_name_the_viewer_and_a_size_orca_takes() {
        // A subscription only registers the pane's size: `desktopViewportClaims` leaves taking it to the claims.
        assert_eq!(
            subscribe_params("term_1", "tsunagiai-1", OrcaViewport { cols: 80, rows: 24 }),
            json!({"terminal": "term_1", "client": {"id": "tsunagiai-1", "type": "desktop"}, "viewport": {"cols": 80, "rows": 24},
                   "capabilities": {"desktopViewportClaims": 1}})
        );
        assert_eq!(
            subscribe_params("term_1", "tsunagiai-1", OrcaViewport { cols: 5, rows: 900 })
                ["viewport"],
            json!({"cols": 20, "rows": 500})
        );
        assert_eq!(
            viewport_params(
                "term_1",
                "tsunagiai-1",
                OrcaViewport {
                    cols: 2000,
                    rows: 1
                }
            ),
            json!({"terminal": "term_1", "client": {"id": "tsunagiai-1", "type": "desktop"},
                   "viewport": {"cols": 1000, "rows": 8}, "claim": true})
        );
        assert_eq!(
            unsubscribe_params("term_1", "tsunagiai-1", "c7"),
            json!({"subscriptionId": "term_1:tsunagiai-1", "requestId": "c7"})
        );
        let (a, b) = (new_client(), new_client());
        assert!(a.starts_with("tsunagiai-") && a.len() == "tsunagiai-".len() + 16);
        assert_ne!(a, b);
    }

    #[test]
    fn the_events_are_tagged_by_kind_in_camel_case() {
        assert_eq!(
            serde_json::to_value(OrcaStreamEvent::Status {
                live: false,
                message: "x".into()
            })
            .unwrap(),
            json!({"kind": "status", "live": false, "message": "x"})
        );
        assert_eq!(
            serde_json::to_value(OrcaTermEvent::Snapshot {
                data: "a".into(),
                cols: None,
                rows: Some(3)
            })
            .unwrap(),
            json!({"kind": "snapshot", "data": "a", "cols": null, "rows": 3})
        );
        assert_eq!(
            serde_json::to_value(OrcaTermEvent::Size {
                mode: OrcaFitMode::RemoteDesktopFit,
                cols: 90,
                rows: 30
            })
            .unwrap(),
            json!({"kind": "size", "mode": "remote-desktop-fit", "cols": 90, "rows": 30})
        );
        let viewport: OrcaViewport =
            serde_json::from_value(json!({"cols": 80, "rows": 24})).unwrap();
        assert_eq!(viewport, OrcaViewport { cols: 80, rows: 24 });
    }

    type Seen<T> = Arc<Mutex<Vec<T>>>;

    async fn until<T: Clone>(seen: &Seen<T>, count: usize) -> Vec<T> {
        for _ in 0..500 {
            if seen.lock().unwrap().len() >= count {
                return seen.lock().unwrap().clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("only {} events", seen.lock().unwrap().len());
    }

    fn watch(handle: &str, viewport: OrcaViewport) -> (Watch, Seen<OrcaTermEvent>) {
        let seen: Seen<OrcaTermEvent> = Arc::default();
        let into = seen.clone();
        let watch = Watch {
            handle: handle.into(),
            window: "main".into(),
            generation: 1,
            viewport,
            sink: Box::new(move |event| {
                into.lock().unwrap().push(event);
                true
            }),
        };
        (watch, seen)
    }

    fn test_stream() -> Stream {
        Stream {
            client: "tsunagiai-test".into(),
            watches: HashMap::new(),
            files: HashMap::new(),
            attempt: 0,
            connected_once: false,
            log: bot_log::Subject::new(None, "-", None),
        }
    }

    fn no_log() -> bot_log::Subject {
        bot_log::Subject::new(None, "-", None)
    }

    #[test]
    fn a_close_of_an_earlier_showing_does_not_end_a_later_one() {
        let (mut first, _) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        first.generation = 1;
        let mut stream = test_stream();
        assert!(!stream.shows_later("term_s", "main", 1));
        stream.watches.insert("term_s".into(), first);
        assert!(!stream.shows_later("term_s", "main", 1));
        let (mut second, _) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        second.generation = 2;
        stream.watches.insert("term_s".into(), second);
        assert!(stream.shows_later("term_s", "main", 1));
        assert!(!stream.shows_later("term_s", "main", 2));
        assert!(!stream.shows_later("term_other", "main", 1));
    }

    #[test]
    fn a_close_of_another_window_with_the_same_generation_does_not_end_the_showing() {
        let (shown, _) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        let mut stream = test_stream();
        stream.watches.insert("term_s".into(), shown);
        assert!(!stream.shows_later("term_s", "main", 1));
        assert!(stream.shows_later("term_s", "second", 1));
        assert!(!stream.shows_later("term_s", "main", 1));
    }

    async fn streamed(server: &mut FakeDesktop, id: &Value, result: Value) {
        server
            .send(json!({"id": id, "ok": true, "streaming": true, "result": result}))
            .await;
    }

    /// Adds a worktree that `worktree.ps` does not list, and answers the read it makes: once the read is asked, the change has been handled.
    async fn changed_with_new_worktree(
        server: &mut FakeDesktop,
        tabs_id: &Value,
        worktree: &str,
        handle: &str,
    ) {
        streamed(
            server,
            tabs_id,
            json!({"type": "updated", "worktree": worktree, "tabs": [shell_tab("t9", handle, "zsh")]}),
        )
        .await;
        let read = server.request().await;
        assert_eq!(read["method"], "worktree.ps");
        server
            .send(json!({"id": read["id"], "ok": true, "result": ps()}))
            .await;
    }

    #[tokio::test]
    async fn the_stream_lists_shows_a_terminal_fits_it_types_and_lets_it_go() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([41; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let list: Seen<OrcaStreamEvent> = Arc::default();
        let into = list.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            move |event| into.lock().unwrap().push(event),
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;

        let request = server.request().await;
        assert_eq!(request["method"], "worktree.ps");
        assert_eq!(request["params"], json!({"limit": 200}));
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        assert_eq!(tabs["method"], "session.tabs.subscribeAll");
        let tabs_id = tabs["id"].clone();
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        assert_eq!(client_events["params"], json!({}));
        streamed(
            &mut server,
            &tabs_id,
            snapshots(&[(
                "r1::/w/a",
                vec![
                    claude_tab("t1", Some("term_c"), "working", 2_000),
                    shell_tab("t2", "term_s", "zsh"),
                ],
            )]),
        )
        .await;
        let events = until(&list, 2).await;
        assert_eq!(
            events[0],
            OrcaStreamEvent::Status {
                live: true,
                message: String::new()
            }
        );
        assert!(
            matches!(&events[1], OrcaStreamEvent::List { rows, terminals, .. } if rows.len() == 1 && terminals.len() == 1)
        );

        let (shown, term) = watch(
            "term_c",
            OrcaViewport {
                cols: 100,
                rows: 30,
            },
        );
        commands.send(StreamCommand::Terminal(shown)).ok().unwrap();
        let subscribe = server.request().await;
        assert_eq!(subscribe["method"], "terminal.subscribe");
        assert_eq!(
            subscribe["params"],
            json!({"terminal": "term_c", "client": {"id": "tsunagiai-test", "type": "desktop"}, "viewport": {"cols": 100, "rows": 30},
                   "capabilities": {"desktopViewportClaims": 1}})
        );
        let sub_id = subscribe["id"].clone();
        streamed(
            &mut server,
            &sub_id,
            json!({"type": "scrollback", "serialized": "hello", "cols": 100, "rows": 30}),
        )
        .await;
        streamed(&mut server, &sub_id, json!({"type": "data", "chunk": "x"})).await;
        assert_eq!(
            until(&term, 2).await,
            [
                OrcaTermEvent::Snapshot {
                    data: "hello".into(),
                    cols: Some(100),
                    rows: Some(30)
                },
                OrcaTermEvent::Output { data: "x".into() }
            ]
        );

        commands
            .send(StreamCommand::Viewport(
                "term_c".into(),
                OrcaViewport {
                    cols: 120,
                    rows: 40,
                },
            ))
            .ok()
            .unwrap();
        let resize = server.request().await;
        assert_eq!(resize["method"], "terminal.updateViewport");
        assert_eq!(
            resize["params"],
            viewport_params(
                "term_c",
                "tsunagiai-test",
                OrcaViewport {
                    cols: 120,
                    rows: 40
                }
            )
        );

        for (accepted, ok) in [(true, true), (false, false)] {
            let (reply, answer) = oneshot::channel();
            commands
                .send(StreamCommand::Input(
                    "term_c".into(),
                    "ls\r".into(),
                    None,
                    reply,
                ))
                .ok()
                .unwrap();
            let send = server.request().await;
            assert_eq!(send["method"], "terminal.send");
            assert_eq!(
                send["params"],
                input_params(
                    "term_c",
                    "ls\r",
                    "tsunagiai-test",
                    Some(OrcaViewport {
                        cols: 120,
                        rows: 40
                    })
                )
            );
            server
                .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": accepted}}}))
                .await;
            assert_eq!(answer.await.unwrap().is_ok(), ok);
        }

        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_c".into(),
                "pwd\r".into(),
                Some(OrcaViewport {
                    cols: 110,
                    rows: 35,
                }),
                reply,
            ))
            .ok()
            .unwrap();
        let send = server.request().await;
        assert_eq!(
            send["params"],
            input_params(
                "term_c",
                "pwd\r",
                "tsunagiai-test",
                Some(OrcaViewport {
                    cols: 110,
                    rows: 35
                })
            )
        );
        assert_eq!(send["params"]["claimViewport"], true);
        server
            .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": true}}}))
            .await;
        assert!(answer.await.unwrap().is_ok());
        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_c".into(),
                "a".into(),
                None,
                reply,
            ))
            .ok()
            .unwrap();
        let send = server.request().await;
        assert_eq!(send["params"]["viewport"], json!({"cols": 110, "rows": 35}));
        server
            .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": true}}}))
            .await;
        assert!(answer.await.unwrap().is_ok());

        // Keys typed into a terminal that is not in the list are refused without a request (the next request is the read below).
        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_none".into(),
                "\r".into(),
                None,
                reply,
            ))
            .ok()
            .unwrap();
        assert_eq!(answer.await.unwrap(), Err(NOT_LISTED.to_owned()));

        let update = json!({"type": "updated", "worktree": "r9::/w/z", "tabs": [shell_tab("t9", "term_9", "zsh")]});
        streamed(&mut server, &tabs_id, update.clone()).await;
        let again = server.request().await;
        assert_eq!(again["method"], "worktree.ps");
        server
            .send(json!({"id": again["id"], "ok": true, "result": ps()}))
            .await;
        streamed(&mut server, &tabs_id, update).await;

        commands
            .send(StreamCommand::TerminalClose(
                "term_c".into(),
                "main".into(),
                1,
            ))
            .ok()
            .unwrap();
        let unsubscribe = server.request().await;
        assert_eq!(unsubscribe["method"], "terminal.unsubscribe");
        assert_eq!(
            unsubscribe["params"],
            unsubscribe_params("term_c", "tsunagiai-test", sub_id.as_str().unwrap())
        );

        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_c".into(),
                "x".into(),
                Some(OrcaViewport { cols: 50, rows: 20 }),
                reply,
            ))
            .ok()
            .unwrap();
        let send = server.request().await;
        assert_eq!(send["method"], "terminal.send");
        assert_eq!(
            send["params"],
            input_params("term_c", "x", "tsunagiai-test", None)
        );
        assert!(send["params"].get("viewport").is_none());
        server
            .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": true}}}))
            .await;
        assert!(answer.await.unwrap().is_ok());

        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    fn files_watch(path: &str, generation: u64) -> (FilesWatch, Seen<OrcaFilesEvent>) {
        let seen: Seen<OrcaFilesEvent> = Arc::default();
        let into = seen.clone();
        let watch = FilesWatch {
            path: path.into(),
            generation,
            sink: Box::new(move |event| {
                into.lock().unwrap().push(event);
                true
            }),
        };
        (watch, seen)
    }

    #[test]
    fn a_frame_of_files_watch_is_the_subscription_a_ready_a_change_or_an_end() {
        assert_eq!(
            files_frame_of(&json!({"subscriptionId": "files-watch-1", "type": "starting"})),
            Some(FilesFrame::Starting("files-watch-1".into()))
        );
        assert_eq!(
            files_frame_of(&json!({"type": "starting"})),
            None,
            "a start with no id cannot be cancelled"
        );
        assert_eq!(
            files_frame_of(&json!({"subscriptionId": "files-watch-1", "type": "ready"})),
            Some(FilesFrame::Event(OrcaFilesEvent::Ready))
        );
        let changed = json!({"type": "changed", "worktree": "path:/w/a", "events": [
            {"absolutePath": "/w/a/x.txt", "isDirectory": false, "kind": "update"},
            {"absolutePath": "/w/a/src", "isDirectory": true, "kind": "create"},
            {"absolutePath": "/w/a/old", "isDirectory": false, "kind": "delete"},
            {"isDirectory": false, "kind": "update"},
        ]});
        assert_eq!(
            files_frame_of(&changed),
            Some(FilesFrame::Event(OrcaFilesEvent::Changed {
                paths: vec!["/w/a/x.txt".into(), "/w/a/src".into(), "/w/a/old".into()],
                directories: vec!["/w/a/src".into(), "/w/a/old".into()],
            }))
        );
        assert_eq!(
            files_frame_of(&json!({"type": "changed", "events": []})),
            None
        );
        assert_eq!(files_frame_of(&json!({"type": "changed"})), None);
        // Orca's text of an error is not passed on.
        assert_eq!(
            files_frame_of(&json!({"type": "error", "message": "secret"})),
            Some(FilesFrame::Event(OrcaFilesEvent::Ended {
                message: "ファイルの監視でエラーが起きました".into()
            }))
        );
        assert_eq!(
            files_frame_of(&json!({"type": "end"})),
            Some(FilesFrame::Event(OrcaFilesEvent::Ended {
                message: String::new()
            }))
        );
        assert_eq!(files_frame_of(&json!({"type": "other"})), None);
        assert_eq!(files_frame_of(&json!({})), None);
    }

    #[test]
    fn files_watch_names_the_worktree_by_its_path_and_unwatch_the_subscription() {
        assert_eq!(files_watch_params("/w/a"), json!({"worktree": "path:/w/a"}));
        assert_eq!(
            files_unwatch_params("files-watch-1"),
            json!({"subscriptionId": "files-watch-1"})
        );
        assert!(check_worktree("/w/a").is_ok());
        assert!(check_worktree("").is_err());
        assert!(check_worktree("/w/a\nb").is_err());
        assert!(check_worktree(&"/a".repeat(MAX_PATH)).is_err());
    }

    #[test]
    fn a_close_of_an_earlier_watch_does_not_end_a_later_one() {
        let mut stream = test_stream();
        assert!(!stream.watches_later("/w/a", 1));
        stream.files.insert("/w/a".into(), files_watch("/w/a", 1).0);
        assert!(!stream.watches_later("/w/a", 1));
        stream.files.insert("/w/a".into(), files_watch("/w/a", 2).0);
        assert!(stream.watches_later("/w/a", 1));
        assert!(!stream.watches_later("/w/a", 2));
        assert!(!stream.watches_later("/w/b", 1));
    }

    #[test]
    fn the_end_of_a_stream_tells_every_watch_of_files_that_it_ended() {
        let (a, a_events) = files_watch("/w/a", 1);
        let (b, b_events) = files_watch("/w/b", 1);
        let mut stream = test_stream();
        stream.files.insert("/w/a".into(), a);
        stream.files.insert("/w/b".into(), b);
        drop(stream);
        let ended = OrcaFilesEvent::Ended {
            message: NOT_CONNECTED.into(),
        };
        assert_eq!(*a_events.lock().unwrap(), vec![ended.clone()]);
        assert_eq!(*b_events.lock().unwrap(), vec![ended]);
    }

    #[tokio::test]
    async fn a_stream_that_is_stopped_while_it_waits_to_connect_ends_the_watches_of_files() {
        let (commands, receiver) = unbounded_channel();
        let task = tokio::spawn(run_loop(
            || async { Err::<WsLink, String>("down".into()) },
            receiver,
            |_| {},
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let (watch, events) = files_watch("/w/a", 1);
        commands.send(StreamCommand::Files(watch)).ok().unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(events.lock().unwrap().is_empty());
        task.abort();
        let _ = task.await;
        assert_eq!(
            events.lock().unwrap().clone(),
            [OrcaFilesEvent::Ended {
                message: NOT_CONNECTED.into()
            }]
        );
    }

    #[tokio::test]
    async fn the_files_of_a_worktree_are_watched_told_cancelled_and_ended_with_the_connection() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([44; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            |_| {},
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let (first, first_events) = files_watch("/w/a", 1);
        commands.send(StreamCommand::Files(first)).ok().unwrap();
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let request = server.request().await;
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        assert_eq!(tabs["method"], "session.tabs.subscribeAll");
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        let watch = server.request().await;
        assert_eq!(watch["method"], "files.watch");
        assert_eq!(watch["params"], json!({"worktree": "path:/w/a"}));
        let watch_id = watch["id"].clone();
        streamed(
            &mut server,
            &watch_id,
            json!({"subscriptionId": "files-watch-1", "type": "starting"}),
        )
        .await;
        streamed(
            &mut server,
            &watch_id,
            json!({"subscriptionId": "files-watch-1", "type": "ready"}),
        )
        .await;
        streamed(
            &mut server,
            &watch_id,
            json!({"type": "changed", "events": [{"absolutePath": "/w/a/x.txt", "isDirectory": false, "kind": "update"}]}),
        )
        .await;
        assert_eq!(
            until(&first_events, 2).await,
            [
                OrcaFilesEvent::Ready,
                OrcaFilesEvent::Changed {
                    paths: vec!["/w/a/x.txt".into()],
                    directories: vec![]
                }
            ]
        );

        let (second, second_events) = files_watch("/w/b", 1);
        commands.send(StreamCommand::Files(second)).ok().unwrap();
        let watch_b = server.request().await;
        assert_eq!(watch_b["params"], json!({"worktree": "path:/w/b"}));
        commands
            .send(StreamCommand::FilesClose("/w/b".into(), 1))
            .ok()
            .unwrap();
        commands
            .send(StreamCommand::FilesClose("/w/a".into(), 0))
            .ok()
            .unwrap();
        commands
            .send(StreamCommand::FilesClose("/w/a".into(), 1))
            .ok()
            .unwrap();
        let unwatch = server.request().await;
        assert_eq!(unwatch["method"], "files.unwatch");
        assert_eq!(
            unwatch["params"],
            json!({"subscriptionId": "files-watch-1"})
        );
        streamed(
            &mut server,
            &watch_b["id"],
            json!({"subscriptionId": "files-watch-2", "type": "starting"}),
        )
        .await;
        let unwatch = server.request().await;
        assert_eq!(unwatch["method"], "files.unwatch");
        assert_eq!(
            unwatch["params"],
            json!({"subscriptionId": "files-watch-2"})
        );
        assert!(second_events.lock().unwrap().is_empty());

        let (third, third_events) = files_watch("/w/c", 1);
        commands.send(StreamCommand::Files(third)).ok().unwrap();
        let watch_c = server.request().await;
        assert_eq!(watch_c["params"], json!({"worktree": "path:/w/c"}));
        streamed(&mut server, &watch_c["id"], json!({"type": "end"})).await;
        assert_eq!(
            until(&third_events, 1).await,
            [OrcaFilesEvent::Ended {
                message: String::new()
            }]
        );

        // A refused watch ends with Orca's code and not its text.
        let (fourth, fourth_events) = files_watch("/w/d", 1);
        commands.send(StreamCommand::Files(fourth)).ok().unwrap();
        let watch_d = server.request().await;
        server
            .send(json!({"id": watch_d["id"], "ok": false, "error": {"code": "not_found", "message": "secret"}}))
            .await;
        let ended = until(&fourth_events, 1).await;
        assert!(
            matches!(&ended[0], OrcaFilesEvent::Ended { message } if message.contains("not_found") && !message.contains("secret"))
        );

        let (fifth, fifth_events) = files_watch("/w/e", 1);
        commands.send(StreamCommand::Files(fifth)).ok().unwrap();
        let watch_e = server.request().await;
        assert_eq!(watch_e["params"], json!({"worktree": "path:/w/e"}));
        drop(server);
        let ended = until(&fifth_events, 1).await;
        assert!(matches!(&ended[0], OrcaFilesEvent::Ended { message } if !message.is_empty()));
        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn keys_go_to_a_subscribed_terminal_or_a_listed_one_and_to_no_other() {
        use InputRoute::{Listed, Refused, Subscribed};
        assert_eq!(input_route(true, true, true, true), Subscribed);
        assert_eq!(input_route(false, false, true, true), Listed);
        assert_eq!(input_route(false, false, true, false), Refused(NOT_LISTED));
        assert_eq!(input_route(false, true, true, true), Refused(NOT_CONNECTED));
        assert_eq!(
            input_route(false, false, false, false),
            Refused(NOT_CONNECTED)
        );
        assert_eq!(
            input_route(false, false, false, true),
            Refused(NOT_CONNECTED)
        );
    }

    #[test]
    fn worktree_ps_is_read_again_for_an_unlisted_worktree_or_when_it_is_due_and_never_twice_at_once(
    ) {
        assert!(!reads_ps(false, false, false));
        assert!(reads_ps(false, true, false));
        assert!(reads_ps(false, false, true));
        assert!(reads_ps(false, true, true));
        assert!(!reads_ps(true, false, false));
        assert!(!reads_ps(true, true, false));
        assert!(!reads_ps(true, false, true));
        assert!(!reads_ps(true, true, true));
    }

    #[tokio::test]
    async fn a_switch_of_the_branch_reads_the_worktrees_again_and_sends_the_list_only_when_it_changed(
    ) {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([44; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let list: Seen<OrcaStreamEvent> = Arc::default();
        let into = list.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            move |event| into.lock().unwrap().push(event),
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let on = |branch: &str| {
            let mut ps = ps();
            ps["worktrees"][0]["branch"] = json!(format!("refs/heads/{branch}"));
            ps
        };
        let request = server.request().await;
        server
            .send(json!({"id": request["id"], "ok": true, "result": on("rc/release")}))
            .await;
        let tabs = server.request().await;
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        streamed(
            &mut server,
            &tabs["id"],
            snapshots(&[("r1::/w/a", vec![shell_tab("t2", "term_s", "zsh")])]),
        )
        .await;
        let branch_of = |event: &OrcaStreamEvent| match event {
            OrcaStreamEvent::List { worktrees, .. } => worktrees[0].git_branch.clone(),
            OrcaStreamEvent::Status { .. } => panic!("not a list"),
        };
        assert_eq!(branch_of(&until(&list, 2).await[1]), "rc/release");

        commands.send(StreamCommand::Worktrees).ok().unwrap();
        let again = server.request().await;
        assert_eq!(again["method"], "worktree.ps");
        assert_eq!(again["params"], json!({"limit": 200}));
        server
            .send(json!({"id": again["id"], "ok": true, "result": on("dev/release")}))
            .await;
        assert_eq!(branch_of(&until(&list, 3).await[2]), "dev/release");

        // A read that finds the same worktrees sends no list (the next request is the close's, so the answer was handled).
        commands.send(StreamCommand::Worktrees).ok().unwrap();
        let same = server.request().await;
        assert_eq!(same["method"], "worktree.ps");
        server
            .send(json!({"id": same["id"], "ok": true, "result": on("dev/release")}))
            .await;
        commands.send(StreamCommand::Worktrees).ok().unwrap();
        let failed = server.request().await;
        assert_eq!(failed["method"], "worktree.ps");
        server
            .send(
                json!({"id": failed["id"], "ok": false, "error": {"code": "busy", "message": "x"}}),
            )
            .await;
        let (shown, _) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        commands.send(StreamCommand::Terminal(shown)).ok().unwrap();
        assert_eq!(server.request().await["method"], "terminal.subscribe");
        assert_eq!(list.lock().unwrap().len(), 3);

        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn a_terminal_that_is_not_listed_or_that_fails_ends_and_a_lost_connection_is_said() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([42; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let list: Seen<OrcaStreamEvent> = Arc::default();
        let into = list.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            move |event| into.lock().unwrap().push(event),
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let (gone, gone_events) = watch("term_gone", OrcaViewport { cols: 80, rows: 24 });
        commands.send(StreamCommand::Terminal(gone)).ok().unwrap();
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let request = server.request().await;
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        streamed(
            &mut server,
            &tabs["id"],
            snapshots(&[("r1::/w/a", vec![shell_tab("t2", "term_s", "zsh")])]),
        )
        .await;
        assert!(
            matches!(&until(&gone_events, 1).await[0], OrcaTermEvent::Ended { message } if message.contains("一覧"))
        );
        // A list that changes after the end does not say it again (the read of the new worktree is the point to wait for).
        changed_with_new_worktree(&mut server, &tabs["id"], "r9::/w/z", "term_9").await;

        let (shown, term) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        commands.send(StreamCommand::Terminal(shown)).ok().unwrap();
        let subscribe = server.request().await;
        assert_eq!(subscribe["method"], "terminal.subscribe");
        assert_eq!(
            subscribe["params"]["viewport"],
            json!({"cols": 80, "rows": 24})
        );
        assert_eq!(gone_events.lock().unwrap().len(), 1);
        server
            .send(json!({"id": subscribe["id"], "ok": false, "error": {"code": "no_connected_pty", "message": "secret"}}))
            .await;
        let ended = until(&term, 1).await;
        assert!(
            matches!(&ended[0], OrcaTermEvent::Ended { message } if message.contains("no_connected_pty") && !message.contains("secret"))
        );

        changed_with_new_worktree(&mut server, &tabs["id"], "r8::/w/y", "term_8").await;
        let (anew, _) = watch(
            "term_s",
            OrcaViewport {
                cols: 100,
                rows: 30,
            },
        );
        commands.send(StreamCommand::Terminal(anew)).ok().unwrap();
        let subscribe = server.request().await;
        assert_eq!(subscribe["method"], "terminal.subscribe");
        assert_eq!(
            subscribe["params"]["viewport"],
            json!({"cols": 100, "rows": 30})
        );
        assert_eq!(term.lock().unwrap().len(), 1);

        drop(server);
        let events = until(&list, 3).await;
        assert!(
            matches!(&events[2], OrcaStreamEvent::Status { live: false, message } if !message.is_empty())
        );
        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_c".into(),
                "x".into(),
                None,
                reply,
            ))
            .ok()
            .unwrap();
        assert_eq!(answer.await.unwrap(), Err(NOT_CONNECTED.to_owned()));
        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn several_terminals_are_shown_at_once_each_with_its_own_size_and_keys() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([43; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            |_| {},
            || {},
            no_log(),
            "tsunagiai-test".into(),
        ));
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let request = server.request().await;
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        streamed(
            &mut server,
            &tabs["id"],
            snapshots(&[(
                "r1::/w/a",
                vec![
                    claude_tab("t1", Some("term_c"), "working", 2_000),
                    shell_tab("t2", "term_s", "zsh"),
                ],
            )]),
        )
        .await;
        let (first, first_events) = watch(
            "term_c",
            OrcaViewport {
                cols: 100,
                rows: 30,
            },
        );
        let (second, second_events) = watch("term_s", OrcaViewport { cols: 60, rows: 20 });
        commands.send(StreamCommand::Terminal(first)).ok().unwrap();
        let one = server.request().await;
        assert_eq!(one["method"], "terminal.subscribe");
        assert_eq!(one["params"]["terminal"], "term_c");
        commands.send(StreamCommand::Terminal(second)).ok().unwrap();
        let two = server.request().await;
        assert_eq!(two["method"], "terminal.subscribe");
        assert_eq!(two["params"]["terminal"], "term_s");
        assert_eq!(two["params"]["viewport"], json!({"cols": 60, "rows": 20}));
        streamed(
            &mut server,
            &one["id"],
            json!({"type": "data", "chunk": "c"}),
        )
        .await;
        streamed(
            &mut server,
            &two["id"],
            json!({"type": "data", "chunk": "s"}),
        )
        .await;
        assert_eq!(
            until(&first_events, 1).await,
            [OrcaTermEvent::Output { data: "c".into() }]
        );
        assert_eq!(
            until(&second_events, 1).await,
            [OrcaTermEvent::Output { data: "s".into() }]
        );
        commands
            .send(StreamCommand::Viewport(
                "term_s".into(),
                OrcaViewport { cols: 70, rows: 25 },
            ))
            .ok()
            .unwrap();
        let resize = server.request().await;
        assert_eq!(resize["method"], "terminal.updateViewport");
        assert_eq!(resize["params"]["terminal"], "term_s");
        assert_eq!(
            resize["params"]["viewport"],
            json!({"cols": 70, "rows": 25})
        );
        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_c".into(),
                "a".into(),
                None,
                reply,
            ))
            .ok()
            .unwrap();
        let send = server.request().await;
        assert_eq!(
            send["params"],
            input_params(
                "term_c",
                "a",
                "tsunagiai-test",
                Some(OrcaViewport {
                    cols: 100,
                    rows: 30
                })
            )
        );
        server
            .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": true}}}))
            .await;
        assert!(answer.await.unwrap().is_ok());
        commands
            .send(StreamCommand::TerminalClose(
                "term_c".into(),
                "main".into(),
                1,
            ))
            .ok()
            .unwrap();
        let unsubscribe = server.request().await;
        assert_eq!(unsubscribe["method"], "terminal.unsubscribe");
        assert_eq!(
            unsubscribe["params"],
            unsubscribe_params("term_c", "tsunagiai-test", one["id"].as_str().unwrap())
        );
        let (reply, answer) = oneshot::channel();
        commands
            .send(StreamCommand::Input(
                "term_s".into(),
                "b".into(),
                None,
                reply,
            ))
            .ok()
            .unwrap();
        let send = server.request().await;
        assert_eq!(send["method"], "terminal.send");
        server
            .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": true}}}))
            .await;
        assert!(answer.await.unwrap().is_ok());
        commands.send(StreamCommand::Close).ok().unwrap();
        let last = server.request().await;
        assert_eq!(last["method"], "terminal.unsubscribe");
        assert_eq!(
            last["params"],
            unsubscribe_params("term_s", "tsunagiai-test", two["id"].as_str().unwrap())
        );
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn this_machine_and_a_saved_environment_each_hold_a_stream() {
        let mut streams = Streams::<&str>::default();
        assert_eq!(streams.put(None, "here"), None);
        assert_eq!(streams.put(Some("Studio".into()), "studio"), None);
        assert_eq!(streams.get(None), Some(&"here"));
        assert_eq!(streams.get(Some("Studio")), Some(&"studio"));
        assert_eq!(streams.get(Some("Other")), None);
    }

    #[test]
    fn opening_a_stream_ends_only_the_one_of_its_place() {
        let mut streams = Streams::<&str>::default();
        streams.put(None, "here");
        streams.put(Some("Studio".into()), "studio");
        assert_eq!(streams.put(Some("Lab".into()), "lab"), Some("studio"));
        assert_eq!(streams.get(Some("Studio")), None);
        assert_eq!(streams.get(Some("Lab")), Some(&"lab"));
        assert_eq!(streams.get(None), Some(&"here"));
        assert_eq!(streams.put(None, "here2"), Some("here"));
        assert_eq!(streams.get(Some("Lab")), Some(&"lab"));
    }

    #[test]
    fn closing_a_stream_ends_only_the_one_of_its_place() {
        let mut streams = Streams::<&str>::default();
        streams.put(None, "here");
        streams.put(Some("Studio".into()), "studio");
        assert_eq!(streams.take(None), Some("here"));
        assert_eq!(streams.get(Some("Studio")), Some(&"studio"));
        assert_eq!(streams.take(None), None);
        assert_eq!(streams.take(Some("Other")), None);
        assert_eq!(streams.get(Some("Studio")), Some(&"studio"));
        assert_eq!(streams.take(Some("Studio")), Some("studio"));
        assert_eq!(streams.get(Some("Studio")), None);
    }

    #[test]
    fn bots_changed_matches_bot_omitted_empty_or_unknown_kinds_and_skips_known_non_bot_kinds() {
        for yes in [
            json!({"type": "botsChanged", "kinds": ["bot"]}),
            json!({"type": "botsChanged"}),
            json!({"type": "botsChanged", "kinds": []}),
            json!({"type": "botsChanged", "kinds": ["futureKind"]}),
            json!({"type": "botsChanged", "kinds": ["chats", "bot"]}),
            json!({"type": "botsChanged", "kinds": ["chats", "futureKind"]}),
        ] {
            assert!(bots_changed(&yes), "{yes}");
        }
        for no in [
            json!({"type": "botsChanged", "kinds": ["chats"]}),
            json!({"type": "botsChanged", "kinds": ["chats", "status", "workers", "automations", "threads", "lookAround", "groups", "access", "settings", "items"]}),
            json!({"type": "ready"}),
            json!({"type": "end"}),
            json!({"type": "other"}),
            Value::Null,
        ] {
            assert!(!bots_changed(&no), "{no}");
        }
    }

    #[tokio::test]
    async fn client_events_notifies_on_bot_changes_and_ignores_known_non_bot_kinds() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([45; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let notified: Seen<()> = Arc::default();
        let count = notified.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            |_| {},
            move || count.lock().unwrap().push(()),
            no_log(),
            "tsunagiai-test".into(),
        ));
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let request = server.request().await;
        assert_eq!(request["method"], "worktree.ps");
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        assert_eq!(tabs["method"], "session.tabs.subscribeAll");
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        assert_eq!(client_events["params"], json!({}));
        let events_id = client_events["id"].clone();

        // Known non-bot kinds do not trigger a reload.
        streamed(
            &mut server,
            &events_id,
            json!({"type": "botsChanged", "kinds": ["chats"]}),
        )
        .await;
        streamed(
            &mut server,
            &events_id,
            json!({"type": "botsChanged", "kinds": ["status", "items"]}),
        )
        .await;
        // Bot kind, omitted kinds, empty kinds, and unknown kind each notify.
        streamed(
            &mut server,
            &events_id,
            json!({"type": "botsChanged", "kinds": ["bot"]}),
        )
        .await;
        streamed(&mut server, &events_id, json!({"type": "botsChanged"})).await;
        streamed(
            &mut server,
            &events_id,
            json!({"type": "botsChanged", "kinds": []}),
        )
        .await;
        streamed(
            &mut server,
            &events_id,
            json!({"type": "botsChanged", "kinds": ["futureKind"]}),
        )
        .await;
        assert_eq!(until(&notified, 4).await.len(), 4);

        // Synchronize with a round-trip on the stream so any stray notification would already have fired.
        streamed(
            &mut server,
            &tabs["id"],
            snapshots(&[("r1::/w/a", vec![shell_tab("t2", "term_s", "zsh")])]),
        )
        .await;
        let (shown, _) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        commands.send(StreamCommand::Terminal(shown)).ok().unwrap();
        assert_eq!(server.request().await["method"], "terminal.subscribe");
        assert_eq!(notified.lock().unwrap().len(), 4);

        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn a_failed_client_events_subscription_logs_and_keeps_tabs_and_terminals_running() {
        let config = std::env::temp_dir().join(format!(
            "tsunagiai-orcastream-clientevents-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&config);
        std::fs::create_dir_all(&config).unwrap();

        let (listener, url) = bind().await;
        let desktop = Desktop::new([46; 32]);
        let key = desktop.public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let list: Seen<OrcaStreamEvent> = Arc::default();
        let into = list.clone();
        let notified: Seen<()> = Arc::default();
        let count = notified.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            move |event| into.lock().unwrap().push(event),
            move || count.lock().unwrap().push(()),
            bot_log::Subject::new(Some(config.clone()), "-", None),
            "tsunagiai-test".into(),
        ));
        let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
        let request = server.request().await;
        server
            .send(json!({"id": request["id"], "ok": true, "result": ps()}))
            .await;
        let tabs = server.request().await;
        assert_eq!(tabs["method"], "session.tabs.subscribeAll");
        let client_events = server.request().await;
        assert_eq!(client_events["method"], "runtime.clientEvents.subscribe");
        server
            .send(json!({
                "id": client_events["id"],
                "ok": false,
                "error": {"code": "method_not_found", "message": "not supported"}
            }))
            .await;

        streamed(
            &mut server,
            &tabs["id"],
            snapshots(&[("r1::/w/a", vec![shell_tab("t2", "term_s", "zsh")])]),
        )
        .await;
        let events = until(&list, 2).await;
        assert_eq!(
            events[0],
            OrcaStreamEvent::Status {
                live: true,
                message: String::new()
            }
        );

        let (shown, term) = watch("term_s", OrcaViewport { cols: 80, rows: 24 });
        commands.send(StreamCommand::Terminal(shown)).ok().unwrap();
        let sub = server.request().await;
        assert_eq!(sub["method"], "terminal.subscribe");
        streamed(
            &mut server,
            &sub["id"],
            json!({"type": "data", "chunk": "ok"}),
        )
        .await;
        assert_eq!(
            until(&term, 1).await,
            [OrcaTermEvent::Output { data: "ok".into() }]
        );
        assert!(notified.lock().unwrap().is_empty());

        let logged = crate::app_log::read(&config).unwrap();
        assert_eq!(logged.len(), 1);
        assert_eq!(logged[0].source, "bot:stream");
        assert_eq!(logged[0].level, crate::app_log::LogLevel::Warn);
        assert!(logged[0].message.contains("runtime.clientEvents.subscribe"));

        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn reconnecting_notifies_bots_changed_once_after_the_first_connection() {
        let (listener, url) = bind().await;
        let desktop_seed = [47; 32];
        let key = Desktop::new(desktop_seed).public_key_b64();
        let (commands, receiver) = unbounded_channel();
        let notified: Seen<()> = Arc::default();
        let count = notified.clone();
        let task = tokio::spawn(run_loop(
            move || {
                let (url, key) = (url.clone(), key.clone());
                async move { WsLink::connect(&url, "device-token", &key).await }
            },
            receiver,
            |_| {},
            move || count.lock().unwrap().push(()),
            no_log(),
            "tsunagiai-test".into(),
        ));

        // First connection: no bots-changed notification on initial subscribe.
        let mut first =
            FakeDesktop::accept(&listener, Desktop::new(desktop_seed), "device-token", None).await;
        let req = first.request().await;
        first
            .send(json!({"id": req["id"], "ok": true, "result": ps()}))
            .await;
        let _tabs = first.request().await;
        let first_events = first.request().await;
        assert_eq!(first_events["method"], "runtime.clientEvents.subscribe");
        assert!(notified.lock().unwrap().is_empty());

        // Drop the first connection to force a reconnect.
        drop(first);

        // Second connection (reconnect): fires on_bots_changed once when subscribed.
        let mut second =
            FakeDesktop::accept(&listener, Desktop::new(desktop_seed), "device-token", None).await;
        let req = second.request().await;
        second
            .send(json!({"id": req["id"], "ok": true, "result": ps()}))
            .await;
        let _tabs = second.request().await;
        let second_events = second.request().await;
        assert_eq!(second_events["method"], "runtime.clientEvents.subscribe");
        assert_eq!(until(&notified, 1).await.len(), 1);

        // A live botsChanged event on the reconnected stream still notifies.
        streamed(
            &mut second,
            &second_events["id"],
            json!({"type": "botsChanged", "kinds": ["bot"]}),
        )
        .await;
        assert_eq!(until(&notified, 2).await.len(), 2);

        commands.send(StreamCommand::Close).ok().unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
    }
}
