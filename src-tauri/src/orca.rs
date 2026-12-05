//! A-6, A-8: the Orca screen. Orca's CLI (`orca`) lists the agents that run in Orca, starts them and posts to them; nothing about a session is stored here.
//! The CLI is spawned with an argument list, never through a shell, and the prompt text is in no log line.
//! A-8 adds the project list and the terminals of Orca (closed through the CLI, and mirrored for this machine). A saved environment streams them instead (A-12, `orca_stream.rs`).

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Arc, Mutex, OnceLock, PoisonError},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
#[cfg(test)]
use ts_rs::TS;

use crate::{
    auth::config_dir,
    orca_handoff::{compose, handoff_instruction, HandoffContext},
    orca_stream::{clamp_viewport, OrcaViewport},
};

/// Reading the agents is a few local calls (or one to a paired server).
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(15);
/// A launch starts an agent CLI, and a send waits for the terminal to take the text.
pub(crate) const WRITE_TIMEOUT: Duration = Duration::from_secs(60);
/// `orca worktree ps` is asked for this many worktrees.
const WORKTREE_LIMIT: &str = "200";
/// How long a worktree confirmed against the target's list is believed without asking the CLI again (A-18).
const HOST_TTL: Duration = Duration::from_secs(60);
/// How long a git worktree that Orca's list lacks (A-25) stays accepted after the last call that used it: each use renews it, so the file pane keeps reading it while it is shown.
const GIT_TTL: Duration = Duration::from_secs(30 * 60);
/// How long the launch that follows `create_worktree` may rely on its checks (A-9).
const MADE_TTL: Duration = Duration::from_secs(60);
/// Characters of a post (a send or the first prompt of a launch).
pub(crate) const TEXT_LIMIT: usize = 100_000;
/// Characters of the folder path of a project to add (macOS's `PATH_MAX` is 1024 bytes; a saved environment's server may allow more).
const PROJECT_PATH_LIMIT: usize = 4096;
/// Characters of the line a row shows; the screen cuts it with an ellipsis, this only keeps a long message from crossing the IPC.
pub(crate) const LINE_LIMIT: usize = 200;
/// How many characters of a line are read for its tags, so that a line of thousands of `<` costs no more than this; the line is cut to `LINE_LIMIT` afterwards.
const LINE_READ_LIMIT: usize = LINE_LIMIT * 20;
const SETTINGS_FILE: &str = "orca-settings.json";

/// Where `orca` is looked for. A GUI app does not inherit the shell's PATH, so the places Orca installs it come first and last.
fn locations() -> Vec<PathBuf> {
    [
        "/usr/local/bin/orca",
        "/Applications/Orca.app/Contents/Resources/bin/orca",
    ]
    .map(PathBuf::from)
    .into()
}

/// Which group of the screen an agent is in: waiting for the user (`waiting`, `blocked`, `permission`), `done`, or running (every other state).
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum OrcaGroup {
    Waiting,
    Working,
    Done,
}

/// What a status icon shows (A-8), in Orca's own words: `question` is an agent that waits for the user (`waiting`, `blocked`, `permission`).
/// The order of the variants is Orca's rank, the highest first: an unconfirmed state is drawn as `interrupted` and ranks with it.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum OrcaStatus {
    Question,
    Failed,
    Working,
    Monitoring,
    Interrupted,
    Done,
    Idle,
}

/// A subagent at work, as the list names it (A-8): both texts are from outside, so the screen draws them as text.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaSubagent {
    /// Its `agentType`, the first line that has text; empty when Orca gave none.
    pub name: String,
    /// Its `description`, the first line that has text; `None` when Orca gave none.
    #[cfg_attr(test, ts(optional = nullable))]
    pub task: Option<String>,
}

/// One agent of a live terminal (a dispatched child of Orca's orchestration too, whose terminal has a `parentPaneKey`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaRow {
    /// Which AI it is: the agent's `agentType` (`claude`, `codex`, `antigravity` and so on); `None` when Orca gave none. Only `claude` is a Claude session; every other value, and none, is another agent (A-8).
    #[cfg_attr(test, ts(optional = nullable))]
    pub agent: Option<String>,
    pub group: OrcaGroup,
    pub repo: String,
    pub branch: String,
    /// The one line of the row: the first line of the conversation's name, else of the prompt, the task, or the title of the pane's terminal; only what the owner or Claude wrote, never a message of the harness, data or the output of a process.
    pub line: String,
    /// The first line of the newer of the agent's prompt and its last answer (the one `answer_is_newer` picks), which the list shows in place of the line; `None` when the newer one has no text, or is data, the output of a process or a message of the harness (the list then shows the line).
    pub latest: Option<String>,
    /// The first line of the agent's conversation name (`conversationName`: the name `claude -n` gave a teammate, else the name Claude gave the session), read as `first_text_line` says; `None` when it has no text, or is data, the output of a process or a message of the harness. The tab of a session shows it above the project's name (A-57).
    #[cfg_attr(test, ts(optional = nullable))]
    pub conversation: Option<String>,
    /// The first line of the agent's last prompt (`prompt`), read as `first_text_line` says; `None` when it has no text, or is data, the output of a process or a message of the harness. It is the prompt whether or not the answer is newer.
    #[cfg_attr(test, ts(optional = nullable))]
    pub prompt_line: Option<String>,
    /// The first line of the agent's last answer (`lastAssistantMessage`), read as `first_text_line` says; `None` when it has no text, or is data, the output of a process or a message of the harness. It is the answer whether or not the prompt is newer.
    #[cfg_attr(test, ts(optional = nullable))]
    pub answer_line: Option<String>,
    /// How many of the agent's subagents are at work (A-8); 0 when it has none.
    pub subagents: u32,
    /// The subagents at work, each with its name and what it does (A-8), in the order Orca lists them; `None` when none works (`subagents` is their number).
    #[cfg_attr(test, ts(optional = nullable))]
    pub subagent_list: Option<Vec<OrcaSubagent>>,
    /// The command of the shell the agent is running (A-8): `Some` while its last tool is `Bash` and its main agent works (the command's first line, empty when Orca gave none); `None` otherwise.
    #[cfg_attr(test, ts(optional = nullable))]
    pub shell: Option<String>,
    /// When the state began for a running or waiting agent, when it last changed for a done one (epoch milliseconds, 0 when unknown).
    #[cfg_attr(test, ts(type = "number"))]
    pub at_ms: i64,
    /// The terminal that takes a send; `None` when it was not found (the row can be read but takes no post).
    pub handle: Option<String>,
    /// The agent's pane (`{tabId}:{leafId}`), which names its tab (A-12); `None` when the agent has none.
    pub pane_key: Option<String>,
    /// The worktree's path.
    pub path: String,
    /// The icon of the row (A-8).
    pub status: OrcaStatus,
    /// The project the row belongs to (`OrcaProject::key`); empty when its worktree has none.
    pub project_key: String,
    /// Where it is: `None` for this machine, else the name of the saved environment.
    #[cfg_attr(test, ts(optional = nullable))]
    pub environment: Option<String>,
}

/// The session a launch or a handoff reached (A-9), as far as Orca's reply says: a field the reply lacks (or holds in a shape that is not one) is `None`.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaStarted {
    /// The agent's pane (`{tabId}:{leafId}`), which names its tab (A-12).
    pub pane_key: Option<String>,
    /// The terminal that takes the next send.
    pub handle: Option<String>,
}

/// An AI CLI that `orca agent installed` lists for a place (A-16): the one that can be started there.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaAgent {
    /// The id `orca agent launch --agent` takes (`check_agent_id`).
    pub id: String,
    /// The name the list shows; the id when Orca gives none.
    pub name: String,
    /// Whether Orca marks it as its default.
    pub default: bool,
}

/// Where a handoff goes (A-9): a new session in a worktree.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum OrcaDestination {
    New { path: String },
}

/// A file path printed as text in an Orca terminal, resolved against its worktree (A-8, #1758).
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum OrcaTermPath {
    /// A file inside the terminal's worktree; `path` is relative to the worktree.
    Inside { path: String, html: bool },
    /// A file outside the terminal's worktree; `path` is absolute. For a saved environment, only validated HTML candidates (`.html` / `.htm`) are returned (`html: true`).
    Outside { path: String, html: bool },
}

/// A terminal of Orca that runs no Claude (a shell, or another agent), in a worktree that is listed (A-8). The screen shows it as a tab and mirrors it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaTerminal {
    pub handle: String,
    pub title: String,
    pub branch: String,
    pub project_key: String,
    /// The worktree's path, where an image dropped on the terminal is put (A-10).
    pub path: String,
    /// Orca says the terminal ended (`ended_of`): the screen draws it as ended and types nothing into it.
    pub ended: bool,
    /// Where it is: `None` for this machine, else the name of the saved environment.
    #[cfg_attr(test, ts(optional = nullable))]
    pub environment: Option<String>,
}

/// A row of the project list (A-8): a repository of this machine or of a saved environment (`key` is its id).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaProject {
    pub key: String,
    pub name: String,
    /// The highest rank among its worktrees' status (`worktree_rank`: the agents with a live pty and no `parentPaneKey`, a launched child's state left out) and its plain terminals.
    pub status: OrcaStatus,
    /// Claude rows plus plain terminals.
    pub sessions: u32,
    /// The last activity (epoch milliseconds, 0 when unknown); the list is newest first.
    #[cfg_attr(test, ts(type = "number"))]
    pub at_ms: i64,
    /// Where it is: `None` for this machine, else the name of the saved environment.
    #[cfg_attr(test, ts(optional = nullable))]
    pub environment: Option<String>,
}

/// A worktree a launch can start an agent or a terminal in.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaWorktree {
    pub path: String,
    pub repo: String,
    /// Orca's name of the worktree (`displayName`): it is fixed when the worktree is made with a name, so it can differ from the git branch.
    pub branch: String,
    /// The git branch the worktree is on (`branch` of `orca worktree ps` without `refs/heads/`; empty when it is detached or not given), which the heading of the file pane makes a button (A-25).
    pub git_branch: String,
    /// The project the worktree belongs to (`OrcaProject::key`; empty when it has none), which the plus of the work pane narrows the worktrees by (A-16).
    pub project_key: String,
    /// Whether it is the repository's own folder (`isMainWorktree` of Orca), which the file pane shows for a project with no tab (A-18).
    pub is_main: bool,
    /// The icon of its row in the project list (A-8): the highest rank among the worktree's own status (`worktree_status`) and its agents' (with a live pty and no `parentPaneKey`: a launched child's state is in no icon), as a project takes it (`projects_of`); a worktree that holds only a launched child's terminal is idle.
    pub status: OrcaStatus,
    /// Whether Orca archived it (`isArchived`): the project list draws no row for it (A-8), and a launch can still name it.
    pub archived: bool,
    /// Where it is: `None` for this machine, else the name of the saved environment.
    #[cfg_attr(test, ts(optional = nullable))]
    pub environment: Option<String>,
}

/// Where an item of a list is (A-6): `None` for this machine, else the name of a saved environment. A list read from a target says it of every item.
pub(crate) trait Placed {
    fn place(&mut self) -> &mut Option<String>;
}

macro_rules! placed {
    ($($item:ty),*) => {$(
        impl Placed for $item {
            fn place(&mut self) -> &mut Option<String> {
                &mut self.environment
            }
        }
    )*};
}

placed!(OrcaRow, OrcaTerminal, OrcaProject, OrcaWorktree);

/// Puts every item of `items` in `environment` (`None`: this machine).
pub(crate) fn place_in<T: Placed>(items: &mut [T], environment: Option<&str>) {
    for item in items {
        *item.place() = environment.map(str::to_owned);
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum OrcaState {
    /// No `orca` was found.
    Missing,
    Ready,
    /// The CLI ran, but a read failed (`message` says why).
    Failed,
}

/// What the screen draws. `target` is the saved environment's name, `None` for this machine; `environments` are the saved ones, listed even when a read failed.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct OrcaOverview {
    pub state: OrcaState,
    pub message: String,
    pub target: Option<String>,
    pub environments: Vec<String>,
    /// Newest first.
    pub rows: Vec<OrcaRow>,
    pub worktrees: Vec<OrcaWorktree>,
    /// The repositories of this machine (A-8), newest activity first.
    pub projects: Vec<OrcaProject>,
    /// The plain terminals (A-8).
    pub terminals: Vec<OrcaTerminal>,
    /// Whether this read says what the target and the environments are. A poll of the screen or of the badge does not read them, and a failed `environment list` cannot: the screen then keeps the ones it had.
    pub known: bool,
    /// This machine's lists, read at the same time when `target` is a saved environment (`None` when `target` is this machine, whose lists are the ones above). Its state is its own: a failed read of one side does not stop the other. Every item of it has no `environment`, and every item above has the target's name.
    #[cfg_attr(test, ts(optional = nullable))]
    pub local: Option<OrcaLocal>,
}

/// This machine's lists beside a saved environment's, with the state of their own read.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct OrcaLocal {
    pub state: OrcaState,
    pub message: String,
    pub rows: Vec<OrcaRow>,
    pub worktrees: Vec<OrcaWorktree>,
    pub projects: Vec<OrcaProject>,
    pub terminals: Vec<OrcaTerminal>,
}

impl From<OrcaOverview> for OrcaLocal {
    fn from(view: OrcaOverview) -> Self {
        Self {
            state: view.state,
            message: view.message,
            rows: view.rows,
            worktrees: view.worktrees,
            projects: view.projects,
            terminals: view.terminals,
        }
    }
}

impl OrcaOverview {
    fn empty(state: OrcaState) -> Self {
        Self {
            state,
            message: String::new(),
            target: None,
            environments: Vec::new(),
            rows: Vec::new(),
            worktrees: Vec::new(),
            projects: Vec::new(),
            terminals: Vec::new(),
            known: true,
            local: None,
        }
    }

    /// Adds this machine's read beside the target's, which stays as it is.
    fn with_local(self, local: Self) -> Self {
        Self {
            local: Some(local.into()),
            ..self
        }
    }
}

/// How much `orca_overview` reads. `Full` asks for the environments, resolves the target and reads the agents and their terminals (the screen shown, the update button, a change of the target, and after a failure);
/// `Screen` reads the agents and terminals of the target the screen holds; `Badge` reads the worktrees' agents only, for the count, with no terminal.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum OrcaScope {
    Full,
    Screen,
    Badge,
}

// ---- the CLI's JSON ----

pub(crate) fn text_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str().filter(|s| !s.trim().is_empty())
}

/// The first line of `text` that is not blank, cut to `LINE_LIMIT` characters.
pub(crate) fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(LINE_LIMIT).collect())
}

pub(crate) fn ms_of(value: &Value, key: &str) -> i64 {
    // Truncation is intended: an epoch in milliseconds has no meaningful fraction.
    #[allow(clippy::cast_possible_truncation)]
    value[key].as_f64().map_or(0, |ms| ms as i64)
}

/// The group an agent state belongs to: `waiting`, `blocked` and `permission` need the user, `done` is finished, anything else (also a state not known yet) runs.
fn group_of(state: &str) -> OrcaGroup {
    match state {
        "waiting" | "blocked" | "permission" => OrcaGroup::Waiting,
        "done" => OrcaGroup::Done,
        _ => OrcaGroup::Working,
    }
}

/// A terminal title without the status mark Claude Code puts in front of it: a first character that is no letter or digit, followed by a space, is taken off with the spaces after it, once.
fn without_status_mark(title: &str) -> &str {
    let mut chars = title.chars();
    match (chars.next(), chars.next()) {
        (Some(mark), Some(space)) if !mark.is_alphanumeric() && space.is_whitespace() => {
            chars.as_str().trim_start()
        }
        _ => title,
    }
}

/// The length of the XML tag (`<name …>`, `</name>` or `<name/>`) that `s` starts with, or `None` when it starts with none.
/// The name begins with an ASCII letter, holds letters, digits, `-`, `_` and `.` (no `:`, so `<https://…>` is none) and is followed by a blank, `/` or `>`; a `>` inside a quoted value does not end the tag, and a tag that is never closed is none.
fn tag_len(s: &str) -> Option<usize> {
    let body = s.strip_prefix('<')?;
    let name = body.strip_prefix('/').unwrap_or(body);
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return None;
    }
    let name_len = name
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')))
        .unwrap_or(name.len());
    if !name[name_len..].starts_with(|c: char| c.is_whitespace() || matches!(c, '/' | '>')) {
        return None;
    }
    let head = s.len() - name.len() + name_len;
    let mut quote = None;
    for (i, c) in s[head..].char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => return Some(head + i + 1),
            _ => {}
        }
    }
    None
}

/// `line` without its XML tags, which Claude Code's harness puts in a message (`<event …>`, `<system-reminder>`); the text between them stays.
/// An opening `<` that follows an ASCII letter, a digit or `_` is a generic (`Vec<String>`), not a tag, and what is between a pair of backticks stays as it is.
fn without_tags(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find(['<', '`']) {
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        if let Some(inner) = after.strip_prefix('`') {
            // A span runs to the next backtick; with none, the backtick is only a character.
            let end = inner.find('`').map_or(1, |i| i + 2);
            out.push_str(&after[..end]);
            rest = &after[end..];
            continue;
        }
        let glued = !after.starts_with("</")
            && rest[..start]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        match (!glued).then(|| tag_len(after)).flatten() {
            Some(len) => rest = &after[len..],
            None => {
                out.push('<');
                rest = &after[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The lines of `text` that still have text once their tags are taken off.
fn text_lines(text: &str) -> impl Iterator<Item = String> + '_ {
    text.lines()
        .map(|l| l.trim().chars().take(LINE_READ_LIMIT).collect::<String>())
        .map(|l| without_tags(&l).trim().to_string())
        .filter(|l| !l.is_empty())
}

/// The elements Claude Code's harness puts into a message that nobody typed: what it injects (`<event>` with its `<result>` and `<log>`, `<task-notification>`, `<system-reminder>`) and what a command printed.
/// The element and everything inside it is neither the owner's question nor Claude's answer.
const HARNESS_ELEMENTS: [&str; 9] = [
    "event",
    "result",
    "log",
    "task-notification",
    "system-reminder",
    "local-command-stdout",
    "local-command-stderr",
    "local-command-caveat",
    "user-prompt-submit-hook",
];

/// How many bytes of `s`, which starts with `<`, a harness element takes: its tag and what it holds up to its closing tag;
/// when it is never closed (a message cut inside it) or its opening tag is cut, up to the end of `s` if it starts a line (`at_line_start`: only spaces before it on its line), else the opening tag alone, or nothing when that is cut too, because text before it shows it is a word in a sentence (`Fix the <log> view`);
/// the opening tag alone for `<name/>`. `None` when `s` does not start with the opening of a harness element, or when it is a cut tag in a sentence.
fn harness_element_len(s: &str, at_line_start: bool) -> Option<usize> {
    let body = s.strip_prefix('<')?;
    let name = HARNESS_ELEMENTS.iter().find(|name| {
        body.strip_prefix(**name).is_some_and(|r| {
            r.is_empty() || r.starts_with(|c: char| c.is_whitespace() || matches!(c, '/' | '>'))
        })
    })?;
    Some(match tag_len(s) {
        None if at_line_start => s.len(),
        None => return None,
        Some(open) if s[..open].ends_with("/>") => open,
        Some(open) => s[open..]
            .find(&format!("</{name}>"))
            .map_or(if at_line_start { s.len() } else { open }, |i| {
                open + i + name.len() + 3
            }),
    })
}

/// `text` without its harness elements (`HARNESS_ELEMENTS`, with what they hold); what is between a pair of backticks stays as it is, as in `without_tags`.
fn without_harness_elements(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(['<', '`']) {
        out.push_str(&rest[..start]);
        let after = &rest[start..];
        if let Some(inner) = after.strip_prefix('`') {
            let end = inner.find('`').map_or(1, |i| i + 2);
            out.push_str(&after[..end]);
            rest = &after[end..];
            continue;
        }
        let at_line_start = out[out.rfind('\n').map_or(0, |i| i + 1)..]
            .trim()
            .is_empty();
        if let Some(len) = harness_element_len(after, at_line_start) {
            rest = &after[len..];
        } else {
            out.push('<');
            rest = &after[1..];
        }
    }
    out.push_str(rest);
    out
}

/// Whether a line opens as the output of a process (`[stderr] …`, `[stdout] …`), which no one wrote as a question or an answer.
fn is_process_output(line: &str) -> bool {
    line.starts_with("[stderr]") || line.starts_with("[stdout]")
}

/// The first line of `text` that the owner or Claude wrote, cut to `LINE_LIMIT` characters: `text` without its harness elements (`HARNESS_ELEMENTS`) and then without its XML tags, the first line that still has text.
/// `None` when nothing is left, or when what is left opens as data or as the output of a process (`is_pasted_data`, `is_process_output`; the first three lines are read, so that an object over several lines is found).
/// Only the first `LINE_READ_LIMIT` characters are read.
pub(crate) fn first_text_line(text: &str) -> Option<String> {
    let read = text
        .char_indices()
        .nth(LINE_READ_LIMIT)
        .map_or(text, |(i, _)| &text[..i]);
    let text = without_harness_elements(read);
    let head: Vec<String> = text_lines(&text).take(3).collect();
    let first = head.first()?;
    if is_process_output(first) || is_pasted_data(&head.join(" ")) {
        return None;
    }
    Some(first.chars().take(LINE_LIMIT).collect())
}

/// What follows a quoted string at the start of `s` (the string holds no quote inside).
fn after_string(s: &str) -> Option<&str> {
    let s = s.strip_prefix('"')?;
    Some(&s[s.find('"')? + 1..])
}

/// What follows an unquoted key at the start of `s`: an ASCII letter, `_` or `$`, then ASCII letters, digits, `_` and `$`.
fn after_bare_key(s: &str) -> Option<&str> {
    let is_name = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    if !s
        .chars()
        .next()
        .is_some_and(|c| is_name(c) && !c.is_ascii_digit())
    {
        return None;
    }
    Some(s.trim_start_matches(is_name))
}

/// Whether `text` opens as people do not type: a keyed object (its key quoted, as JSON has it, or bare, as a JS value is written), an array of objects or of strings, an XML or HTML document (Orca's `PASTED_DATA_LEAD`, and the JS values a REPL prints).
fn is_pasted_data(text: &str) -> bool {
    if let Some(rest) = text.strip_prefix('[') {
        let rest = rest.trim_start();
        return rest
            .strip_prefix('{')
            .is_some_and(|r| r.trim_start().starts_with('"'))
            || after_string(rest).is_some_and(|r| r.trim_start().starts_with(','));
    }
    if let Some(rest) = text.strip_prefix('{') {
        let key = rest.trim_start();
        return after_string(key)
            .or_else(|| after_bare_key(key))
            .is_some_and(|r| r.trim_start().starts_with(':'));
    }
    let head = text
        .chars()
        .take(10)
        .collect::<String>()
        .to_ascii_lowercase();
    ["<?xml", "<!doctype"].iter().any(|lead| {
        head.strip_prefix(lead)
            .is_some_and(|r| r.starts_with(char::is_whitespace))
    })
}

/// The text of a row's line: the first line of the conversation's name, else of the prompt, the task's title, or the title of the pane's terminal without its status mark (`first_text_line`: only what the owner or Claude wrote, never a message of the harness, data or the output of a process).
/// The prompt of Orca is the last message sent to Claude, so it is a message of the harness (an `<event>` that holds a result) whenever one came after the owner's question: then the next one is taken, and the conversation's name, which Claude gave to the question, comes first.
fn line_of(agent: &Value, terminal_title: Option<&str>) -> String {
    text_of(agent, "conversationName")
        .and_then(first_text_line)
        .or_else(|| text_of(agent, "prompt").and_then(first_text_line))
        .or_else(|| text_of(agent, "taskTitle").and_then(first_text_line))
        .or_else(|| terminal_title.and_then(|t| first_text_line(without_status_mark(t))))
        .unwrap_or_default()
}

/// Whether the agent's last answer (`lastAssistantMessage`) came after its prompt (the last message sent to Claude). Orca gives no time of either, so this is read from the state of the turn (measured on `orca worktree ps --json`, 2026-11-17):
/// a `done` agent ends its turn with its answer; a running agent whose `mainAgent` is `done` (its subagents still work) ended its turn at `mainAgent.stateStartedAt`, and when that is not before `stateStartedAt` (the start of the state, which a new turn moves) the answer is of this turn.
/// Anything else is a turn in progress: the prompt is the latest message. A time that is missing counts for nothing.
fn answer_is_newer(agent: &Value) -> bool {
    if agent["state"] == "done" {
        return true;
    }
    let main = &agent["mainAgent"];
    let ended = ms_of(main, "stateStartedAt");
    main["state"] == "done" && ended > 0 && ended >= ms_of(agent, "stateStartedAt")
}

/// The status an Orca state word stands for; a word not known yet is `unknown`. `done` and `active` are both the green dot.
fn status_of(state: &str, unknown: OrcaStatus) -> OrcaStatus {
    match state {
        "permission" | "waiting" | "blocked" => OrcaStatus::Question,
        "failed" => OrcaStatus::Failed,
        "working" => OrcaStatus::Working,
        "monitoring" => OrcaStatus::Monitoring,
        "interrupted" | "unconfirmed" => OrcaStatus::Interrupted,
        "done" | "active" => OrcaStatus::Done,
        "inactive" => OrcaStatus::Idle,
        _ => unknown,
    }
}

/// The icon of an agent: its state (a state not known yet is running, as in A-6), and an agent flagged `interrupted` unless it waits or failed.
fn agent_status(agent: &Value) -> OrcaStatus {
    let base = status_of(
        agent["state"].as_str().unwrap_or_default(),
        OrcaStatus::Working,
    );
    if agent["interrupted"] == true && base > OrcaStatus::Failed {
        OrcaStatus::Interrupted
    } else {
        base
    }
}

/// The icon of a worktree: `sidebarStatus`, else `status`; one not known is idle.
fn worktree_status(worktree: &Value) -> OrcaStatus {
    let word = text_of(worktree, "sidebarStatus")
        .or_else(|| text_of(worktree, "status"))
        .unwrap_or_default();
    status_of(word, OrcaStatus::Idle)
}

/// The icon of a worktree's row in the project list (A-8): the highest rank among the worktree's own status and its agents' (with a live pty, and not a dispatched child's: Orca gives the terminal of a Dispatch the dispatching pane as its `parentPaneKey`, so its state is in no icon, A-8; `rows_of` keeps its row for the count of the sidebar button).
/// Orca's own status of a worktree follows every agent in it, so when any live agent has a `parentPaneKey`, `worktree_status` is left out and only the live top-level agents rank the worktree (a worktree with no live top-level agent is then idle, whatever its own status says).
fn worktree_rank(worktree: &Value) -> OrcaStatus {
    let mut has_live_child = false;
    let mut top_status = OrcaStatus::Idle;
    for agent in worktree["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|agent| agent["hasLivePty"] == true)
    {
        if agent["parentPaneKey"].is_null() {
            top_status = top_status.min(agent_status(agent));
        } else {
            has_live_child = true;
        }
    }
    if has_live_child {
        top_status
    } else {
        top_status.min(worktree_status(worktree))
    }
}

const LOCAL_HOST: &str = "local";

/// The id of the host a worktree is on; one with none is this machine's.
fn host_of(worktree: &Value) -> &str {
    text_of(worktree, "hostId").unwrap_or(LOCAL_HOST)
}

/// The project a worktree belongs to: its repository on this machine, `ssh:{id}` on an SSH host (which no list draws); `None` when a repository has no id.
fn project_key_of(worktree: &Value) -> Option<String> {
    match host_of(worktree) {
        LOCAL_HOST => text_of(worktree, "repoId").map(str::to_owned),
        host => Some(format!("ssh:{host}")),
    }
}

/// The first line of a text from outside that has text, its control characters replaced by spaces, its hidden characters (zero-width, bidirectional formatting and tag ones, `orca_handoff::without_hidden`) taken out and cut to `LINE_LIMIT` characters: it is shown as text, never as markup.
pub(crate) fn plain_line(text: &str) -> String {
    let spaced: String = first_line(text)
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    crate::orca_handoff::without_hidden(&spaced)
        .trim()
        .to_owned()
}

/// The subagents of an agent that are at work: the items of its `subagents` whose `state` is `working`, with the name (`agentType`) and the task (`description`) Orca gave (A-8). Orca lists them only while they run; an absent or malformed list gives none.
fn working_subagents(agent: &Value) -> Vec<OrcaSubagent> {
    agent["subagents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["state"] == "working")
        .map(|s| OrcaSubagent {
            name: text_of(s, "agentType").map(plain_line).unwrap_or_default(),
            task: text_of(s, "description")
                .map(plain_line)
                .filter(|t| !t.is_empty()),
        })
        .collect()
}

/// The command of the shell an agent is running, for the badge of its row (A-8): `Some` only when its last tool (`toolName`) is `Bash` and its `mainAgent.state` is `working`.
/// Orca keeps the last tool after it ended, and while only the subagents work (`mainAgent.state` is `done`) the last `Bash` stays, so the main agent must be at work for the shell to be running.
/// The command is the first line of `toolInput` (a string, or an object with a string `command`), cut to `LINE_LIMIT` characters, its control characters replaced by spaces: it is text from outside, shown as the `title` of the badge. Empty when Orca gave none.
fn running_shell(agent: &Value) -> Option<String> {
    if agent["toolName"] != "Bash" || agent["mainAgent"]["state"] != "working" {
        return None;
    }
    let input = &agent["toolInput"];
    let command = input.as_str().or_else(|| input["command"].as_str());
    Some(command.map(plain_line).unwrap_or_default())
}

/// The rows of `orca worktree ps` (`ps`, its `result`) with the terminals of `orca terminal list` (`terminals`, its `result`): the agents of a live terminal (a launched child's included), whatever AI each is (`OrcaRow::agent`), newest first. The worktrees of an SSH host have no row (A-6 counts none of their sessions).
/// A field that is absent or of another type is left out, not an error.
pub fn rows_of(ps: &Value, terminals: &Value) -> Vec<OrcaRow> {
    // The pane of an agent is "{tabId}:{leafId}" of its terminal. A terminal that lost its tab is orphaned and still runs:
    // its ids are made up from the pty, and the pane it had is `recordedPaneKey`. Only one Orca says is Claude's is used, and not when two recorded the same pane,
    // for a post must not reach a shell or the wrong session. A live terminal of the pane comes first.
    let (orphaned, live): (Vec<&Value>, Vec<&Value>) = terminals["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .partition(|t| t["orphaned"] == true);
    let orphaned: Vec<&Value> = orphaned
        .into_iter()
        .filter(|t| t["agentIdentity"] == "claude")
        .collect();
    let recorded = |t: &Value| text_of(t, "recordedPaneKey").map(str::to_owned);
    let handles: Vec<(String, &str, Option<&str>)> = live
        .into_iter()
        .filter_map(|t| {
            Some((
                format!("{}:{}", text_of(t, "tabId")?, text_of(t, "leafId")?),
                text_of(t, "handle")?,
                text_of(t, "title"),
            ))
        })
        .chain(orphaned.iter().filter_map(|t| {
            let pane = recorded(t)?;
            let alone = orphaned
                .iter()
                .filter(|o| recorded(o).as_ref() == Some(&pane))
                .count()
                == 1;
            alone.then_some((pane, text_of(t, "handle")?, text_of(t, "title")))
        }))
        .collect();
    let mut rows: Vec<(i64, OrcaRow)> = Vec::new();
    for worktree in ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|w| host_of(w) == LOCAL_HOST)
    {
        for agent in worktree["agents"].as_array().into_iter().flatten() {
            if agent["hasLivePty"] != true {
                continue;
            }
            let group = group_of(agent["state"].as_str().unwrap_or_default());
            let subagents = working_subagents(agent);
            let updated = ms_of(agent, "updatedAt");
            let pane_key = text_of(agent, "paneKey");
            let terminal = pane_key.and_then(|pane| handles.iter().find(|(key, ..)| key == pane));
            let handle = terminal.map(|(_, handle, _)| (*handle).to_owned());
            let prompt_line = text_of(agent, "prompt").and_then(first_text_line);
            let answer_line = text_of(agent, "lastAssistantMessage").and_then(first_text_line);
            // The newer of the two; the older one is never taken in its place, because it is not the latest.
            let latest = if answer_is_newer(agent) {
                answer_line.clone()
            } else {
                prompt_line.clone()
            };
            rows.push((
                updated,
                OrcaRow {
                    agent: text_of(agent, "agentType").map(str::to_owned),
                    group,
                    repo: text_of(worktree, "repo").unwrap_or_default().to_owned(),
                    branch: text_of(worktree, "displayName")
                        .unwrap_or_default()
                        .to_owned(),
                    line: line_of(agent, terminal.and_then(|(_, _, title)| *title)),
                    conversation: text_of(agent, "conversationName").and_then(first_text_line),
                    latest,
                    prompt_line,
                    answer_line,
                    subagents: u32::try_from(subagents.len()).unwrap_or(u32::MAX),
                    subagent_list: (!subagents.is_empty()).then_some(subagents),
                    shell: running_shell(agent),
                    at_ms: if group == OrcaGroup::Done {
                        updated
                    } else {
                        ms_of(agent, "stateStartedAt")
                    },
                    handle,
                    pane_key: pane_key.map(str::to_owned),
                    path: text_of(worktree, "path").unwrap_or_default().to_owned(),
                    status: agent_status(agent),
                    project_key: project_key_of(worktree).unwrap_or_default(),
                    environment: None,
                },
            ));
        }
    }
    rows.sort_by_key(|(updated, _)| std::cmp::Reverse(*updated));
    rows.into_iter().map(|(_, row)| row).collect()
}

/// The git branch of a worktree of `orca worktree ps`: its `branch` (`refs/heads/{name}`) without the prefix; empty for a detached HEAD, a missing `branch` or a ref that is not a local branch.
pub(crate) fn git_branch_of(worktree: &Value) -> String {
    text_of(worktree, "branch")
        .and_then(|b| b.strip_prefix("refs/heads/"))
        .unwrap_or_default()
        .to_owned()
}

/// Every worktree of `orca worktree ps` (its `result`) that has a path, in the CLI's order.
pub fn worktrees_of(ps: &Value) -> Vec<OrcaWorktree> {
    ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            Some(OrcaWorktree {
                path: text_of(w, "path")?.to_owned(),
                repo: text_of(w, "repo").unwrap_or_default().to_owned(),
                branch: text_of(w, "displayName").unwrap_or_default().to_owned(),
                git_branch: git_branch_of(w),
                project_key: project_key_of(w).unwrap_or_default(),
                is_main: w["isMainWorktree"] == true,
                status: worktree_rank(w),
                archived: w["isArchived"] == true,
                environment: None,
            })
        })
        .collect()
}

/// The `hostId` Orca names for the worktree at `path` in `orca worktree ps` (its `result`), and its project key (`project_key_of`, empty when a repository has no id); `None` when the worktree or its `hostId` is absent (A-10 sends a file there, and Orca wants this id with it).
fn confirmed_of(ps: &Value, path: &str) -> Option<(String, String)> {
    let worktree = ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|w| text_of(w, "path") == Some(path))?;
    let host_id = text_of(worktree, "hostId")?.to_owned();
    Some((host_id, project_key_of(worktree).unwrap_or_default()))
}

/// The worktrees that count in the project list: not archived, with a path and a project, and not on an SSH host.
fn live_worktrees(ps: &Value) -> impl Iterator<Item = (&Value, String)> {
    ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|w| {
            w["isArchived"] != true && text_of(w, "path").is_some() && host_of(w) == LOCAL_HOST
        })
        .filter_map(|w| Some((w, project_key_of(w)?)))
}

/// Whether a terminal of `terminal list` (or the one the stream built in its shape) ended (A-8): Orca gives it an `exitCause`, or says it is neither `connected` nor `writable` (`buildTerminalSummary`, Orca 1.4.266).
/// A field that is absent is not `false`, so a terminal of a list that has neither field is live.
fn ended_of(terminal: &Value) -> bool {
    !terminal["exitCause"].is_null()
        || (terminal["connected"] == false && terminal["writable"] == false)
}

/// The plain terminals of `orca terminal list` (`terminals`, its `result`): every terminal that no row of the same read holds (`rows`, from `rows_of` of the same two documents; a shell, or an agent that has no row yet), still attached to its tab,
/// in a worktree of `ps` that is listed. The floating terminal has no worktree path and is left out. A terminal that ended stays in the list, as ended (`ended_of`), until its tab is closed.
/// The kind is the one `rows_of` gives, never `agentIdentity`: Orca takes that from the process or the title before `worktree ps` has the agent, so a terminal would be in neither list for a moment.
pub fn plain_terminals_of(ps: &Value, terminals: &Value, rows: &[OrcaRow]) -> Vec<OrcaTerminal> {
    let worktrees: Vec<(&Value, String)> = live_worktrees(ps).collect();
    terminals["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|t| t["orphaned"] != true)
        .filter(|t| {
            !text_of(t, "handle")
                .is_some_and(|h| rows.iter().any(|r| r.handle.as_deref() == Some(h)))
        })
        .filter_map(|t| {
            let path = text_of(t, "worktreePath")?;
            let (worktree, key) = worktrees
                .iter()
                .find(|(w, _)| text_of(w, "path") == Some(path))?;
            Some(OrcaTerminal {
                handle: text_of(t, "handle")?.to_owned(),
                title: text_of(t, "title").and_then(first_line).unwrap_or_default(),
                branch: text_of(worktree, "displayName")
                    .unwrap_or_default()
                    .to_owned(),
                project_key: key.clone(),
                path: path.to_owned(),
                ended: ended_of(t),
                environment: None,
            })
        })
        .collect()
}

/// The project list from `ps` (its `result`), the rows and the plain terminals: the repositories (the working ones first, then the rest, each newest activity first). The worktrees of an SSH host make no project.
/// A project has the highest rank among its worktrees' status (`worktree_rank`: the agents with a live pty and no `parentPaneKey`) and its plain terminals that have not ended (a green dot), and as sessions its rows and all its plain terminals.
pub fn projects_of(ps: &Value, rows: &[OrcaRow], plain: &[OrcaTerminal]) -> Vec<OrcaProject> {
    let mut projects: Vec<OrcaProject> = Vec::new();
    for (worktree, key) in live_worktrees(ps) {
        let status = worktree_rank(worktree);
        let at_ms = ms_of(worktree, "lastActivityAt");
        if let Some(project) = projects.iter_mut().find(|p| p.key == key) {
            project.status = project.status.min(status);
            project.at_ms = project.at_ms.max(at_ms);
            continue;
        }
        projects.push(OrcaProject {
            key,
            name: text_of(worktree, "repo").unwrap_or_default().to_owned(),
            status,
            sessions: 0,
            at_ms,
            environment: None,
        });
    }
    for project in &mut projects {
        let rows = rows.iter().filter(|r| r.project_key == project.key).count();
        let (ended, live): (Vec<&OrcaTerminal>, Vec<&OrcaTerminal>) = plain
            .iter()
            .filter(|t| t.project_key == project.key)
            .partition(|t| t.ended);
        project.sessions = u32::try_from(rows + ended.len() + live.len()).unwrap_or(u32::MAX);
        if !live.is_empty() {
            project.status = project.status.min(OrcaStatus::Done);
        }
    }
    // Newest first; a stable sort keeps the CLI's order between equal times.
    projects.sort_by_key(|p| std::cmp::Reverse(p.at_ms));
    // The working projects first; the stable sort keeps the newest-first order inside each part.
    projects.sort_by_key(|p| p.status != OrcaStatus::Working);
    projects
}

/// The lines of a screen read (`orca terminal read --screen` or `terminal.read` with `screen: true`; its `result`): `terminal.tail`, an array of lines with no colors.
pub fn screen_lines_of(result: &Value) -> Vec<String> {
    result["terminal"]["tail"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|l| l.as_str().map(str::to_owned))
        .collect()
}

/// The params of `terminal.read` for the screen: what `orca terminal read --screen` sends (`screen: true`), so the lines are the rendered screen and not the accumulated output.
fn screen_params(handle: &str) -> Value {
    serde_json::json!({"terminal": handle, "screen": true})
}

/// The lines of a `terminal.read` answered over the socket. An Orca that ignores `screen` answers the accumulated output with no `source`, which the CLI refuses to present as a screen (`incompatible_runtime`), and so does this.
fn screen_of(result: &Value) -> Result<Vec<String>, String> {
    if result["terminal"]["source"].is_null() {
        return Err("この Orca は画面の読みに対応していません。Orca を更新してください".into());
    }
    Ok(screen_lines_of(result))
}

/// Whether the CLI's output is the error `code`.
fn is_error(out: &str, code: &str) -> bool {
    serde_json::from_str::<Value>(out.trim())
        .is_ok_and(|doc| doc["ok"] == false && doc["error"]["code"] == code)
}

/// Whether the CLI's output is the `terminal_handle_stale` error. Orca answers it for a terminal that runs as well as for one that is gone, so it is no proof of a closed terminal.
fn is_stale(out: &str) -> bool {
    is_error(out, "terminal_handle_stale")
}

/// The session a launch started (A-6): the terminal `orca terminal create` made, its handle and its pane (`created_of`, `created_pane_key_of`), each `None` when the reply lacks it.
fn launched_of(result: &Value) -> OrcaStarted {
    OrcaStarted {
        pane_key: created_pane_key_of(result),
        handle: created_of(result).handle,
    }
}

/// The terminal `orca terminal create` made (A-16): `result.terminal.handle`. A-16 finds its tab by the handle alone, so `pane_key` is `None` here although Orca 1.4.259 names the pane too (`created_pane_key_of`).
pub(crate) fn created_of(result: &Value) -> OrcaStarted {
    OrcaStarted {
        pane_key: None,
        handle: text_of(&result["terminal"], "handle")
            .filter(|h| check_handle(h).is_ok())
            .map(str::to_owned),
    }
}

/// The pane of the terminal `orca terminal create` made: `result.terminal.paneKey` (`{tabId}:{leafId}`, the `paneKey` of its agent in `orca worktree ps`), `None` when the reply lacks it or holds it in a shape that is not a pane key.
pub(crate) fn created_pane_key_of(result: &Value) -> Option<String> {
    text_of(&result["terminal"], "paneKey")
        .filter(|k| check_pane_key(k).is_ok())
        .map(str::to_owned)
}

/// The AI CLIs of `orca agent installed` (its `result`): an entry whose id is not in the shape of `check_agent_id` is dropped, and a name it lacks is its id.
pub(crate) fn agents_of(result: &Value) -> Vec<OrcaAgent> {
    result["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let id = text_of(entry, "id").filter(|id| check_agent_id(id).is_ok())?;
            Some(OrcaAgent {
                id: id.to_owned(),
                name: text_of(entry, "name").unwrap_or(id).to_owned(),
                default: entry["default"] == true,
            })
        })
        .collect()
}

/// The terminal `orca agent launch --surface terminal` started: `result.outcome` `handle` and `paneKey`, each `None` when the reply lacks it or holds it in a shape that is not one. A chat session (`kind` `structured`) has no terminal to follow, so it is none.
pub(crate) fn agent_started_of(result: &Value) -> OrcaStarted {
    let outcome = &result["outcome"];
    if outcome["kind"] == "structured" {
        return OrcaStarted::default();
    }
    OrcaStarted {
        pane_key: text_of(outcome, "paneKey")
            .filter(|k| check_pane_key(k).is_ok())
            .map(str::to_owned),
        handle: text_of(outcome, "handle")
            .filter(|h| check_handle(h).is_ok())
            .map(str::to_owned),
    }
}

/// The path of the worktree `orca worktree create` made: `result.worktree.path`, which must be an absolute path.
pub(crate) fn created_worktree_path_of(result: &Value) -> Result<String, String> {
    text_of(&result["worktree"], "path")
        .filter(|path| check_path(path).is_ok())
        .map(str::to_owned)
        .ok_or_else(|| "Orca が新しい worktree の場所を答えませんでした".into())
}

/// The `result` of the CLI's JSON (`{ok, result, error: {code, message}}`), or the error's message. The exit code is not looked at: a failure prints JSON too.
fn parse_output(out: &str) -> Result<Value, String> {
    let out = out.trim();
    if out.is_empty() {
        return Err("Orca から応答がありません。Orca が起動しているか確認してください".into());
    }
    let mut doc: Value =
        serde_json::from_str(out).map_err(|_| "Orca の出力を読めません".to_owned())?;
    if doc["ok"] == true {
        return Ok(doc["result"].take());
    }
    Err(text_of(&doc["error"], "message")
        .or_else(|| text_of(&doc["error"], "code"))
        .unwrap_or("Orca の操作に失敗しました")
        .to_owned())
}

// ---- the target ----

/// The Orca the screen talks to: this machine's, or a saved environment (a paired server).
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Target {
    Local,
    Environment { name: String },
}

/// What the settings file holds: no file yet, a file that cannot be used, or a target.
#[derive(Clone, Debug, PartialEq)]
enum Saved {
    Nothing,
    Unusable,
    Target(Target),
}

/// The target a settings file holds; a file that does not say one is `Unusable`.
fn parse_target(text: &str) -> Saved {
    serde_json::from_str(text).map_or(Saved::Unusable, Saved::Target)
}

fn load_target(dir: &Path) -> Saved {
    match std::fs::read_to_string(dir.join(SETTINGS_FILE)) {
        Ok(text) => parse_target(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Saved::Nothing,
        Err(_) => Saved::Unusable,
    }
}

/// The environment to talk to (`None`: this machine). Only when no file was saved yet the first saved environment is used, else this machine.
/// A saved environment that is no longer listed, or a file that cannot be used while an environment is saved, is an error: the target never changes by itself, and the owner corrects the file.
fn resolve_target(saved: &Saved, environments: &[String]) -> Result<Option<String>, String> {
    let lost = || Err("保存した接続先が見つかりません".to_owned());
    match saved {
        Saved::Nothing => Ok(environments.first().cloned()),
        // With no environment saved there is nothing else to choose.
        Saved::Unusable if environments.is_empty() => Ok(None),
        Saved::Unusable => lost(),
        Saved::Target(Target::Local) => Ok(None),
        Saved::Target(Target::Environment { name }) if environments.contains(name) => {
            Ok(Some(name.clone()))
        }
        Saved::Target(Target::Environment { .. }) => lost(),
    }
}

/// The name of the environment a settings file holds, for the label of a failed read.
fn saved_name(saved: &Saved) -> Option<String> {
    match saved {
        Saved::Target(Target::Environment { name }) => Some(name.clone()),
        _ => None,
    }
}

// ---- validation ----

fn check_text(text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("指示を書いてください".into());
    }
    if text.chars().count() > TEXT_LIMIT {
        return Err(format!("指示は {TEXT_LIMIT} 文字までです"));
    }
    Ok(())
}

/// A terminal handle is `term_` and an ID, so nothing in it can be read as an option.
pub(crate) fn check_handle(handle: &str) -> Result<(), String> {
    let id = handle.strip_prefix("term_").unwrap_or_default();
    if !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Ok(())
    } else {
        Err("宛先のターミナルが正しくありません".into())
    }
}

/// An agent id is 1 to 64 characters of `a-z`, `0-9` and `-`, and does not begin with `-`, so it is never read as an option.
pub(crate) fn check_agent_id(id: &str) -> Result<(), String> {
    let mut chars = id.chars();
    let first = chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    if first
        && id.len() <= 64
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    {
        Ok(())
    } else {
        Err("エージェントの名前が正しくありません".into())
    }
}

/// The agent `orca_agent_launch` starts: Claude is not, because only `orca_start` gives it the plugin of A-45.
fn check_launch_agent(id: &str) -> Result<(), String> {
    check_agent_id(id)?;
    if id == "claude" {
        return Err("Claude は「Claude を起動」で始めてください".into());
    }
    Ok(())
}

/// A pane is `{tabId}:{leafId}`; nothing else is accepted, and a key is never put in a command line.
pub(crate) fn check_pane_key(pane_key: &str) -> Result<(), String> {
    if !pane_key.is_empty()
        && pane_key.chars().count() <= 256
        && pane_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-'))
    {
        Ok(())
    } else {
        Err("エージェントの場所が正しくありません".into())
    }
}

pub(crate) fn check_path(path: &str) -> Result<(), String> {
    if Path::new(path).is_absolute() {
        Ok(())
    } else {
        Err("worktree の場所が正しくありません".into())
    }
}

/// The folder of a project to add: not empty, with no NUL (an argument cannot hold one), at most `PROJECT_PATH_LIMIT` characters, and absolute (on a saved environment it is the path on that server, which the CLI documents as absolute too).
fn check_project_path(path: &str) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("フォルダを選んでください".into());
    }
    if path.contains('\0') {
        return Err("フォルダの場所に使えない文字が含まれています".into());
    }
    if path.chars().count() > PROJECT_PATH_LIMIT {
        return Err(format!(
            "フォルダの場所は {PROJECT_PATH_LIMIT} 文字までです"
        ));
    }
    if !Path::new(path).is_absolute() {
        return Err("フォルダの場所は絶対パスで指定してください".into());
    }
    Ok(())
}

/// The handle must belong to a row of the list read just now (an agent of a live terminal), or the terminal is gone.
fn check_session(rows: &[OrcaRow], handle: &str) -> Result<(), String> {
    if rows.iter().any(|r| r.handle.as_deref() == Some(handle)) {
        Ok(())
    } else {
        Err("宛先のセッションは終了したか、見つかりません。一覧を読み直してください".into())
    }
}

/// Keys typed into a terminal: control bytes and blanks are the point, but not a NUL (an argument cannot hold one) or more than `TEXT_LIMIT` characters.
pub(crate) fn check_keys(text: &str) -> Result<(), String> {
    if text.is_empty() {
        return Err("入力がありません".into());
    }
    if text.contains('\0') {
        return Err("送れない文字が含まれています".into());
    }
    if text.chars().count() > TEXT_LIMIT {
        return Err(format!("一度に送れるのは {TEXT_LIMIT} 文字までです"));
    }
    Ok(())
}

/// The handle must belong to a terminal of the list read just now: a Claude session's or a plain one.
fn check_terminal(
    rows: &[OrcaRow],
    terminals: &[OrcaTerminal],
    handle: &str,
) -> Result<(), String> {
    if rows.iter().any(|r| r.handle.as_deref() == Some(handle))
        || terminals.iter().any(|t| t.handle == handle)
    {
        Ok(())
    } else {
        Err("宛先のターミナルは終了したか、見つかりません。一覧を読み直してください".into())
    }
}

/// The path must be a worktree of the list read just now.
fn check_worktree(worktrees: &[OrcaWorktree], path: &str) -> Result<(), String> {
    if worktrees.iter().any(|w| w.path == path) {
        Ok(())
    } else {
        Err("起動先の worktree が見つかりません。一覧を読み直してください".into())
    }
}

/// The project of a new worktree must be a repository of this machine or the saved environment in the list read just now.
fn check_project(ps: &Value, project: &str) -> Result<(), String> {
    if live_worktrees(ps).any(|(_, key)| key == project) {
        Ok(())
    } else {
        Err("worktree を作るプロジェクトが見つかりません。一覧を読み直してください".into())
    }
}

/// The name of a new worktree, trimmed: one line with no control character, no path separator, not `.` or `..`, and not starting with `-` (an option).
pub(crate) fn check_worktree_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("worktree の名前を入力してください".into());
    }
    if name.starts_with('-')
        || matches!(name, "." | "..")
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err("worktree の名前に使えない文字が含まれています".into());
    }
    Ok(name)
}

/// The branch of a new worktree (`--branch`) or the ref it starts from (`--base-branch`), trimmed; `None` when not given or blank. `label` opens the error.
/// The rules are `git check-ref-format`'s: no space, control character or `~ ^ : ? * [ \\`, no zero-width, bidirectional or tag character (the ones `orca_handoff` takes out of a card), no `..` or `@{`, not `@` alone, no `//`, no component starting with `.` or ending with `.lock`, and no `/` or `.` at the end, and a value starting with `-` is refused as an option.
pub(crate) fn check_ref<'a>(
    label: &str,
    value: Option<&'a str>,
) -> Result<Option<&'a str>, String> {
    let Some(value) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let bad_char = |c: char| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c);
    let bad_component =
        |part: &str| part.is_empty() || part.starts_with('.') || part.ends_with(".lock");
    if value.starts_with('-')
        || value == "@"
        || value.contains("..")
        || value.contains("@{")
        || value.ends_with(['/', '.'])
        || value.chars().any(bad_char)
        || crate::orca_handoff::without_hidden(value) != value
        || value.split('/').any(bad_component)
    {
        return Err(format!("{label}に使えない文字が含まれています"));
    }
    Ok(Some(value))
}

/// The levels that `claude --effort` takes (A-59, #2031).
pub(crate) const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// The level of `claude --effort` that `effort` names, as the fixed word of `EFFORTS`, so that nothing else reaches the command line.
pub(crate) fn check_effort(effort: &str) -> Result<&'static str, String> {
    EFFORTS
        .iter()
        .find(|level| **level == effort)
        .copied()
        .ok_or_else(|| "effort は low、medium、high、xhigh、max のどれかにしてください".into())
}

/// A send the terminal did not take (`result.send.accepted` false) is a failure although the CLI answered `ok`.
pub(crate) fn check_accepted(result: &Value) -> Result<(), String> {
    if result["send"]["accepted"] == false {
        Err("Orca が指示を受け付けませんでした".into())
    } else {
        Ok(())
    }
}

fn check_environment(name: &str, environments: &[String]) -> Result<(), String> {
    if environments.iter().any(|e| e == name) {
        Ok(())
    } else {
        Err(format!("保存されていない接続先です: {name}"))
    }
}

// ---- the arguments ----

pub(crate) fn args_of(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| (*a).to_owned()).collect()
}

/// `--environment=NAME` after the command's own arguments, in the `=` form so a name is never read as another option.
pub(crate) fn with_environment(mut args: Vec<String>, environment: Option<&str>) -> Vec<String> {
    if let Some(name) = environment {
        args.push(format!("--environment={name}"));
    }
    args
}

pub(crate) fn ps_args(environment: Option<&str>) -> Vec<String> {
    with_environment(
        args_of(&["worktree", "ps", "--limit", WORKTREE_LIMIT, "--json"]),
        environment,
    )
}

fn terminals_args(environment: Option<&str>) -> Vec<String> {
    with_environment(args_of(&["terminal", "list", "--json"]), environment)
}

/// The user's text is joined to its flag (`--text=...`): `--text --json` is refused as "requires a value", so a text that looks like an option needs the `=` form.
fn send_args(handle: &str, text: &str, environment: Option<&str>) -> Vec<String> {
    let mut args = args_of(&["terminal", "send", "--terminal", handle]);
    args.extend([format!("--text={text}"), "--enter".into(), "--json".into()]);
    with_environment(args, environment)
}

/// Closes the terminal's tab; Orca stops what runs in it.
fn close_args(handle: &str, environment: Option<&str>) -> Vec<String> {
    with_environment(
        args_of(&["terminal", "close", "--terminal", handle, "--tab", "--json"]),
        environment,
    )
}

/// Closes the terminal itself, with no `--tab`: what stopped a terminal that the close of its tab answered `terminal_handle_stale` for.
fn close_plain_args(handle: &str, environment: Option<&str>) -> Vec<String> {
    with_environment(
        args_of(&["terminal", "close", "--terminal", handle, "--json"]),
        environment,
    )
}

/// Whether the CLI's output is the `tab_not_found` failure: Orca answers it as the `code`, and a saved server answers `runtime_error` with it as the `message`.
fn is_tab_not_found(out: &str) -> bool {
    is_error(out, "tab_not_found")
        || serde_json::from_str::<Value>(out.trim())
            .is_ok_and(|doc| doc["ok"] == false && doc["error"]["message"] == "tab_not_found")
}

/// What the answer of the close of a tab decides: it is done, or the terminal is closed again with no `--tab`.
#[derive(Debug, PartialEq)]
enum AfterTabClose {
    Done,
    CloseAgain,
}

/// Reads the answer of `orca terminal close --tab`: `terminal_handle_stale` is closed again with no `--tab`, and so is `tab_not_found`, which Orca 1.4.266 answers when the tab of a terminal that ended is closed (the close with no `--tab` closes that tab, or its pane), and a saved server answers it as the `message` of a `runtime_error` (`is_tab_not_found`). Any other failure is its message.
fn after_tab_close(out: &str) -> Result<AfterTabClose, String> {
    if is_stale(out) || is_tab_not_found(out) {
        return Ok(AfterTabClose::CloseAgain);
    }
    parse_output(out).map(|_| AfterTabClose::Done)
}

/// Reads the answer of the close with no `--tab`: `tab_not_found` says the tab is gone already, which is what the close wanted; any other failure is its message.
fn after_plain_close(out: &str) -> Result<(), String> {
    if is_tab_not_found(out) {
        return Ok(());
    }
    parse_output(out).map(|_| ())
}

/// The screen of the terminal as lines with no colors.
pub(crate) fn screen_args(handle: &str, environment: Option<&str>) -> Vec<String> {
    with_environment(
        args_of(&[
            "terminal",
            "read",
            "--terminal",
            handle,
            "--screen",
            "--json",
        ]),
        environment,
    )
}

/// Always Claude (A-6, A-16): a terminal in the worktree that runs `command` (`claude_command`), so that Orca lists it as a Claude session. No `--focus`: the screen selects the tab once the list holds it. A session started from the Orca screen (A-12) has no first prompt: the user types it in the terminal.
/// `orca agent launch` is not used: it passes nothing to `claude`, so the first prompt (A-9), the session name (`-n`, A-59) and the plugin of the language servers (`--plugin-dir`, #1242) could not be given.
fn launch_args(path: &str, command: &str, environment: Option<&str>) -> Vec<String> {
    let mut args = args_of(&["terminal", "create", "--worktree"]);
    args.extend([
        format!("path:{path}"),
        "--command".into(),
        command.into(),
        "--json".into(),
    ]);
    with_environment(args, environment)
}

/// The AI CLIs that can be started in a place (A-16).
fn agents_args(environment: Option<&str>) -> Vec<String> {
    with_environment(args_of(&["agent", "installed", "--json"]), environment)
}

/// An AI CLI other than Claude, in a terminal of the worktree (A-16). `--agent={id}` is one word, so an id is never read as an option; `--surface terminal` always runs the CLI, whatever Orca's setting "Chat | CLI" says.
fn agent_launch_args(path: &str, agent: &str, environment: Option<&str>) -> Vec<String> {
    agent_launch_args_with(path, agent, None, environment)
}

/// `agent_launch_args`, with the first instruction `prompt` when there is one (A-59, #2002). `--prompt={prompt}` is one word, so a prompt that begins with `-` is never read as an option, and no shell reads it.
fn agent_launch_args_with(
    path: &str,
    agent: &str,
    prompt: Option<&str>,
    environment: Option<&str>,
) -> Vec<String> {
    let mut args = args_of(&["agent", "launch"]);
    args.extend([
        format!("--agent={agent}"),
        "--worktree".into(),
        format!("path:{path}"),
        "--surface".into(),
        "terminal".into(),
    ]);
    args.extend(prompt.map(|prompt| format!("--prompt={prompt}")));
    args.push("--json".into());
    with_environment(args, environment)
}

/// The types of a message of A-59 (#2029) that `orca orchestration send --type` takes here.
const MESSAGE_TYPES: [&str; 3] = ["question", "worker_done", "status"];

/// The message of A-59 (#2003) from the terminal `from` to the terminal `to` of this Mac, or of the saved environment `environment` (#2051; the handles belong to the Orca that issued them): `orca orchestration send --type {kind}` (#2029; `worker_done` adds `--outcome succeeded`, which Orca asks of it), the body read from standard input (`--body-file -`, so it is in no argument and no shell reads it). The subject is joined to its flag (`--subject={subject}`), so one that begins with `-` is not read as an option.
fn orchestration_send_args(
    to: &str,
    from: &str,
    subject: &str,
    kind: &str,
    environment: Option<&str>,
) -> Vec<String> {
    let mut args = args_of(&["orchestration", "send", "--to", to, "--from", from]);
    args.extend(["--type".into(), kind.into()]);
    if kind == "worker_done" {
        args.extend(["--outcome".into(), "succeeded".into()]);
    }
    args.extend([
        format!("--subject={subject}"),
        "--body-file".into(),
        "-".into(),
        "--json".into(),
    ]);
    with_environment(args, environment)
}

/// The messages that wait for the terminal `terminal` of this Mac, or of the saved environment `environment`: `orca orchestration check` takes the oldest unread batch and marks it handled.
fn orchestration_check_args(terminal: &str, environment: Option<&str>) -> Vec<String> {
    with_environment(
        args_of(&["orchestration", "check", "--terminal", terminal, "--json"]),
        environment,
    )
}

/// The plugin that a launch gives `claude` (`--plugin-dir`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum PluginKind {
    /// The tools that set up the language servers of a project (A-34, #1242): the launch of 「Claude に頼む」.
    Lsp,
}

impl PluginKind {
    /// The argument of `tsunagiai-mcp` that writes the plugin on the PC it runs on and prints its folder.
    fn flag(self) -> &'static str {
        match self {
            Self::Lsp => crate::lsp_plugin::FLAG,
        }
    }

    /// Writes the plugin in `config` of this machine for the `tsunagiai-mcp` at `mcp`, and answers its folder. The Lsp plugin of this machine has the tools that read and write this machine's settings (`--lsp-local`).
    fn write_here(self, config: &Path, mcp: &Path) -> Result<std::path::PathBuf, String> {
        match self {
            Self::Lsp => crate::lsp_plugin::write_plugin(config, mcp, true),
        }
    }
}

/// Where the plugin is, for the command of a launch.
enum PluginAt<'a> {
    /// In this machine's config folder, which the app wrote.
    Here(&'a Path),
    /// In the config folder of the PC of a saved environment, which `tsunagiai-mcp` of that PC writes when the command runs, with the flag of the kind (`PluginKind::flag`).
    OnServer(PluginKind),
}

/// The script's first words: the first prompt is read from the file `f` that the app put in the worktree (`orca_attach::drop_prompt`), and the file is deleted at once. `set --` leaves `claude` the words `-- {prompt}` (after a `--`, so that the text is never read as an option), or nothing when there is no file or it is empty.
const PROMPT_WORDS: &str =
    "set --; if [ -n \"$f\" ]; then p=$(cat \"$f\"); rm -f \"$f\"; [ -z \"$p\" ] || set -- -- \"$p\"; fi";

/// A word of the command line that every login shell reads the same way: in single quotes (`claude_code::sh_quote`), and with no backslash, which fish reads inside single quotes as an escape (`\'` and `\\`), nor a control character. The words of the command line are fixed words and paths; the first prompt (text from outside: a summary of a mail, a message or a Todo) is never one of them.
fn command_word(text: &str) -> Result<String, String> {
    if text.contains('\\') || text.chars().any(char::is_control) {
        return Err(format!(
            "「{}」の中に、コマンドに入れられない文字（バックスラッシュか制御文字）があります",
            text.escape_debug()
        ));
    }
    Ok(crate::claude_code::sh_quote(text))
}

/// The command that is typed into the shell of the new terminal: `claude`, optionally with the plugin of `plugin` (`--plugin-dir`; the plugin of the language servers, #1242), the session name `name` (`-n`, A-59), the effort `effort` (`--effort`, one of `EFFORTS`, A-59, #2031), and, when there is one, the first instruction (`claude [prompt]`). The command line holds fixed words and paths only; the first instruction is in the file `prompt_file` of the PC that `claude` runs on, which the command reads and deletes (`PROMPT_WORDS`), so no shell reads it, whatever the login shell is (fish reads a backslash inside single quotes as an escape), and no limit of the length of a line holds it (a hand-over may be 100,000 characters).
/// With no plugin (`None`), on both this machine and a saved environment's PC, `claude` starts without `--plugin-dir`: `claude` (or `claude -n '{name}'`) when there is no prompt file, else `sh -c '{script}' sh {file}` (with `{name}` after `{file}` when named).
/// With a plugin on this machine (`Some(PluginAt::Here(dir))`), with no instruction the command is `claude --plugin-dir '{folder}'` (the folder's path in single quotes because it holds a space, `Application Support`), else `sh -c '{script}' sh {folder} {file}`: the script has no single quote and no backslash.
/// With a plugin on a saved environment's PC (`Some(PluginAt::OnServer(kind))`), the command begins with `exec` and the script asks the `remote/tsunagiai-mcp` that the app put there (A-33) for the plugin's folder (`--lsp-plugin`) (`</dev/null`: a program of an older version that serves in place of printing would wait for the terminal's input), and starts `claude` with it; a PC without that program, or whose program cannot write the folder, starts `claude` with no plugin.
fn claude_command(
    plugin: Option<PluginAt<'_>>,
    prompt_file: Option<&str>,
    name: Option<&str>,
    effort: Option<&str>,
) -> Result<String, String> {
    let file = prompt_file.map(command_word).transpose()?;
    let name = name.map(command_word).transpose()?;
    // The effort (A-59, #2031) is one of `EFFORTS`, fixed words that need no quote, so it is written in the script as it is.
    let effort = effort
        .map(check_effort)
        .transpose()?
        .map(|level| format!(" --effort {level}"))
        .unwrap_or_default();
    // The name (A-59) is a word after the file, which the script reads as `$n`; `-n` gives it to `claude` before the `--` of the prompt.
    let (take2, take3, option, tail) = match &name {
        Some(name) => (
            " n=\"$2\";",
            " n=\"$3\";",
            format!("{effort} -n \"$n\""),
            format!(" {name}"),
        ),
        None => ("", "", effort.clone(), String::new()),
    };
    match plugin {
        None => {
            let Some(file) = file else {
                return Ok(match name {
                    Some(name) => format!("claude{effort} -n {name}"),
                    None => format!("claude{effort}"),
                });
            };
            let script = format!("f=\"$1\";{take2} {PROMPT_WORDS}; exec claude{option} \"$@\"");
            Ok(format!(
                "sh -c {} sh {file}{tail}",
                crate::claude_code::sh_quote(&script)
            ))
        }
        Some(PluginAt::Here(dir)) => {
            let dir = command_word(&dir.to_string_lossy())?;
            let Some(file) = file else {
                return Ok(match name {
                    Some(name) => format!("claude --plugin-dir {dir}{effort} -n {name}"),
                    None => format!("claude --plugin-dir {dir}{effort}"),
                });
            };
            let script = format!(
                "d=\"$1\"; f=\"$2\";{take3} {PROMPT_WORDS}; exec claude --plugin-dir \"$d\"{option} \"$@\""
            );
            Ok(format!(
                "sh -c {} sh {dir} {file}{tail}",
                crate::claude_code::sh_quote(&script)
            ))
        }
        Some(PluginAt::OnServer(kind)) => {
            let program = crate::formation_remote::program_path();
            let flag = kind.flag();
            // `n` is the second word here, so a name with no prompt passes an empty file word.
            let script = format!(
                "f=\"$1\";{take2} {PROMPT_WORDS}; m=\"{program}\"; d=; [ ! -x \"$m\" ] || d=$(\"$m\" {flag} 2>/dev/null </dev/null); if [ -n \"$d\" ]; then exec claude --plugin-dir \"$d\"{option} \"$@\"; else exec claude{option} \"$@\"; fi"
            );
            let words = match (file, name) {
                (file, Some(_)) => format!(
                    " {}{tail}",
                    file.unwrap_or_else(|| crate::claude_code::sh_quote(""))
                ),
                (Some(file), None) => format!(" {file}"),
                (None, None) => String::new(),
            };
            Ok(format!(
                "exec sh -c {} sh{words}",
                crate::claude_code::sh_quote(&script)
            ))
        }
    }
}

/// The command of a launch with optional plugin `kind` for `environment` in the worktree at `path`: when a plugin is requested on this machine it is written here first (the `tsunagiai-mcp` next to the app, `claude_code::checked_mcp_binary`), and a first prompt is put in a file of the worktree (`orca_attach::drop_prompt`), where it is read and deleted by the command. A failure of either is the error of the launch, before any terminal is made. Call it in a thread of `blocking`.
fn launch_command(
    path: &str,
    prompt: Option<&str>,
    environment: Option<&str>,
    kind: Option<PluginKind>,
    name: Option<&str>,
    effort: Option<&str>,
) -> Result<String, String> {
    let plugin_dir = match (kind, environment) {
        (Some(kind), None) => {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let mcp = crate::claude_code::checked_mcp_binary(&exe)?;
            Some(kind.write_here(&crate::identity::config_dir()?, &mcp)?)
        }
        _ => None,
    };
    let prompt_file =
        match prompt {
            Some(text) => {
                // The file's path is a word of the command line: refuse a worktree path that cannot be one before the file is put.
                command_word(path)?;
                let host_id = worktree_host(path, environment)?;
                Some(tokio::runtime::Handle::current().block_on(
                    crate::orca_attach::drop_prompt(path, &host_id, environment, text),
                )?)
            }
            None => None,
        };
    let plugin = kind.map(|kind| {
        plugin_dir
            .as_deref()
            .map_or(PluginAt::OnServer(kind), PluginAt::Here)
    });
    claude_command(plugin, prompt_file.as_deref(), name, effort)
}

/// A plain terminal in the worktree (A-16): `terminal create` makes the tab and runs nothing in it. No `--focus`: the screen selects the tab once the list holds it.
fn create_args(path: &str, environment: Option<&str>) -> Vec<String> {
    let mut args = args_of(&["terminal", "create", "--worktree"]);
    args.extend([format!("path:{path}"), "--json".into()]);
    with_environment(args, environment)
}

/// A project added by the folder at `path`. Without `kind` Orca takes the folder as a Git repository, as its own menu does; `Some("folder")` adds an ordinary directory.
fn repo_add_args(path: &str, kind: Option<&str>, environment: Option<&str>) -> Vec<String> {
    let mut args = args_of(&["repo", "add"]);
    args.push(format!("--path={path}"));
    args.extend(kind.map(|kind| format!("--kind={kind}")));
    args.push("--json".into());
    with_environment(args, environment)
}

/// Whether the answer of `orca repo add` says the folder is not a Git repository (`error.message` starts with `Not a valid git repository`), which is the one failure that is tried again as a folder.
fn is_not_git(out: &str) -> bool {
    serde_json::from_str::<Value>(out.trim()).is_ok_and(|doc| {
        doc["ok"] == false
            && text_of(&doc["error"], "message")
                .is_some_and(|message| message.starts_with("Not a valid git repository"))
    })
}

/// A new worktree in the repository `project` (A-9): independent of any worktree (`--no-parent`), because the CLI would otherwise record the caller's context as its parent. `--repo=id:` takes the repository id the list holds; `--project` takes a project id or a display name, which the list does not hold.
/// `--branch` and `--base-branch` are passed only when given (already checked by `check_ref`).
pub(crate) fn create_worktree_args(
    project: &str,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Vec<String> {
    worktree_create_args(format!("id:{project}"), name, branch, base, environment)
}

/// The arguments of `orca worktree create` for the repository `repo` (`id:{id}` or `path:{path}`).
fn worktree_create_args(
    repo: String,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "worktree".into(),
        "create".into(),
        format!("--repo={repo}"),
        format!("--name={name}"),
    ];
    if let Some(branch) = branch {
        args.push(format!("--branch={branch}"));
    }
    if let Some(base) = base {
        args.push(format!("--base-branch={base}"));
    }
    args.extend(["--no-parent".into(), "--json".into()]);
    with_environment(args, environment)
}

// ---- running the CLI ----

pub(crate) enum RunError {
    Missing,
    Failed(String),
}

/// Runs `orca` with `args` and returns its stdout. When `stdin` is `Some`, those bytes are written to its standard input and the pipe is closed. A run past `timeout` is killed. The exit code is not looked at (`parse_output`); stderr is dropped.
fn run_with_stdin(
    args: &[String],
    stdin: Option<&[u8]>,
    timeout: Duration,
) -> Result<String, RunError> {
    for path in locations() {
        let mut command = Command::new(&path);
        // Not the app's own folder: the CLI infers a worktree from the current directory.
        command
            .args(args)
            .current_dir(std::env::temp_dir())
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(RunError::Failed(format!("orca を起動できません: {e}"))),
        };
        if let (Some(mut pipe), Some(bytes)) = (child.stdin.take(), stdin.map(<[u8]>::to_vec)) {
            std::thread::spawn(move || {
                use std::io::Write;
                let _ = pipe.write_all(&bytes);
            });
        }
        let mut stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut out = String::new();
            let _ = tx.send(stdout.read_to_string(&mut out).map(|_| out));
        });
        let out = rx.recv_timeout(timeout);
        if out.is_err() {
            let _ = child.kill();
        }
        let _ = child.wait();
        return match out {
            Ok(Ok(out)) => Ok(out),
            Ok(Err(e)) => Err(RunError::Failed(format!("orca の出力を読めません: {e}"))),
            Err(_) => Err(RunError::Failed("Orca が時間内に応答しませんでした".into())),
        };
    }
    Err(RunError::Missing)
}

/// Runs `orca` with `args` and returns its stdout. A run past `timeout` is killed. The exit code is not looked at (`parse_output`); stderr is dropped.
fn run(args: &[String], timeout: Duration) -> Result<String, RunError> {
    run_with_stdin(args, None, timeout)
}

/// Runs the CLI and gives the `result` of its JSON.
pub(crate) fn call(args: &[String], timeout: Duration) -> Result<Value, RunError> {
    parse_output(&run(args, timeout)?).map_err(RunError::Failed)
}

/// The saved environments, read from Orca's own file (`orca_link::environment_names`: the label of each pairing, once each), so that no `orca` process is started for them. A failed read of the file is a failed read of the list.
fn read_environments() -> Result<Vec<String>, RunError> {
    crate::orca_link::environment_names().map_err(RunError::Failed)
}

/// The answers of `orca worktree ps` and `orca terminal list`.
type Lists = (Result<Value, RunError>, Result<Value, RunError>);

/// `orca worktree ps` and, when `terminals` is true, `orca terminal list` of the target, run side by side: the answer waits for the slower one, not for both.
/// Without terminals the second answer is an empty document.
fn read_lists(environment: Option<&str>, terminals: bool) -> Lists {
    std::thread::scope(|scope| {
        let list = scope.spawn(|| {
            if terminals {
                call(&terminals_args(environment), READ_TIMEOUT)
            } else {
                Ok(Value::Null)
            }
        });
        let ps = call(&ps_args(environment), READ_TIMEOUT);
        (ps, list.join().unwrap())
    })
}

pub(crate) fn message_of(e: RunError) -> String {
    match e {
        RunError::Missing => not_installed(),
        RunError::Failed(message) => message,
    }
}

fn failed_overview(
    message: String,
    target: Option<String>,
    environments: Vec<String>,
) -> OrcaOverview {
    OrcaOverview {
        message,
        target,
        environments,
        ..OrcaOverview::empty(OrcaState::Failed)
    }
}

fn overview(dir: &Path, scope: OrcaScope, held: Option<String>) -> OrcaOverview {
    // Only a full read asks for the environments and resolves the target; the others use the one the screen holds.
    let (target, environments, known) = if scope == OrcaScope::Full {
        let saved = load_target(dir);
        let environments = match read_environments() {
            Ok(environments) => environments,
            Err(RunError::Missing) => return OrcaOverview::empty(OrcaState::Missing),
            // The target and the environments are not learned: the screen keeps the ones it had.
            Err(RunError::Failed(message)) => {
                return OrcaOverview {
                    known: false,
                    ..failed_overview(message, None, Vec::new())
                }
            }
        };
        worktree_hosts().retain_environments(&environments);
        git_worktrees().retain_environments(&environments);
        match resolve_target(&saved, &environments) {
            Ok(target) => (target, environments, true),
            Err(message) => return failed_overview(message, saved_name(&saved), environments),
        }
    } else {
        (held, Vec::new(), false)
    };
    read_both(target, environments, known, scope)
}

/// The lists of `target`, and, when it is a saved environment, this machine's beside them, read side by side (`local`).
fn read_both(
    target: Option<String>,
    environments: Vec<String>,
    known: bool,
    scope: OrcaScope,
) -> OrcaOverview {
    if target.is_none() {
        return read_overview(target, environments, known, scope);
    }
    let (view, local) = std::thread::scope(|threads| {
        let local = threads.spawn(|| read_overview(None, Vec::new(), false, scope));
        (
            read_overview(target, environments, known, scope),
            local.join().unwrap(),
        )
    });
    view.with_local(local)
}

/// The lists of `target` (the agents with their terminals, the worktrees, the projects), drawn as `scope` asks.
fn read_overview(
    target: Option<String>,
    environments: Vec<String>,
    known: bool,
    scope: OrcaScope,
) -> OrcaOverview {
    let lists = read_lists(target.as_deref(), scope != OrcaScope::Badge);
    if let (Ok(ps), Ok(_)) = &lists {
        worktree_hosts().sync(target.as_deref(), ps, &git_worktrees(), Instant::now());
    }
    assemble(target, environments, known, scope, lists)
}

/// The overview of `target` from the two lists read for it: every item is placed in the target's environment.
fn assemble(
    target: Option<String>,
    environments: Vec<String>,
    known: bool,
    scope: OrcaScope,
    (ps, terminals): Lists,
) -> OrcaOverview {
    match (ps, terminals) {
        (Ok(ps), Ok(terminals)) => {
            let mut rows = rows_of(&ps, &terminals);
            let mut worktrees = worktrees_of(&ps);
            // The count alone is wanted by a `Badge` read: its terminals and projects would not be drawn.
            let (mut plain, mut projects) = if scope == OrcaScope::Badge {
                (Vec::new(), Vec::new())
            } else {
                let plain = plain_terminals_of(&ps, &terminals, &rows);
                let projects = projects_of(&ps, &rows, &plain);
                (plain, projects)
            };
            let place = target.as_deref();
            place_in(&mut rows, place);
            place_in(&mut worktrees, place);
            place_in(&mut plain, place);
            place_in(&mut projects, place);
            OrcaOverview {
                target,
                environments,
                rows,
                worktrees,
                projects,
                terminals: plain,
                known,
                ..OrcaOverview::empty(OrcaState::Ready)
            }
        }
        (Err(RunError::Missing), _) | (_, Err(RunError::Missing)) => {
            OrcaOverview::empty(OrcaState::Missing)
        }
        (Err(RunError::Failed(message)), _) | (_, Err(RunError::Failed(message))) => OrcaOverview {
            known,
            ..failed_overview(message, target, environments)
        },
    }
}

/// A-9: the saved environments when `environment` (`None`: this machine) may be read, else the overview that says why not. A name that is not among the saved ones is refused before it reaches the CLI.
fn destination_check(
    environment: Option<&str>,
    listed: Result<Vec<String>, RunError>,
) -> Result<Vec<String>, Box<OrcaOverview>> {
    let environments = match listed {
        Ok(environments) => environments,
        Err(RunError::Missing) => return Err(Box::new(OrcaOverview::empty(OrcaState::Missing))),
        Err(RunError::Failed(message)) => {
            return Err(Box::new(failed_overview(
                message,
                environment.map(str::to_owned),
                Vec::new(),
            )))
        }
    };
    match environment.map(|name| check_environment(name, &environments)) {
        Some(Err(message)) => Err(Box::new(failed_overview(
            message,
            environment.map(str::to_owned),
            environments,
        ))),
        _ => Ok(environments),
    }
}

/// A-9: the destination (`None` outer: none yet; `None` inner: this machine) whose name `destination_overview` last checked against the saved environments, in memory only.
static CHECKED_DESTINATION: Mutex<Option<Option<String>>> = Mutex::new(None);

/// True when the saved environments need not be asked for again: the poll of a shown session (`force` false) of the destination checked just before. The first read of a destination and a read after a choice or a send (`force`) always check.
fn already_checked(last: &Option<Option<String>>, environment: Option<&str>, force: bool) -> bool {
    !force && last.as_ref().is_some_and(|l| l.as_deref() == environment)
}

/// A-9: the lists of the destination the pane chose, whatever the Orca screen holds. The target saved for the screen is not read or changed.
/// The saved environments are asked for (and the name checked against them) unless `already_checked`; then the answer holds none.
fn destination_overview(environment: Option<&str>, force: bool) -> OrcaOverview {
    let environments =
        match destination_environments(&CHECKED_DESTINATION, environment, force, read_environments)
        {
            Ok(environments) => environments,
            Err(view) => return *view,
        };
    read_overview(
        environment.map(str::to_owned),
        environments,
        false,
        OrcaScope::Screen,
    )
}

/// The saved environments for `destination_overview` (none when `already_checked`), and the record in `checked` of what was checked. `checked` is locked only to look at the record and to set it: `read` runs with no lock held, so a poll never waits for another read of the list.
fn destination_environments(
    checked: &Mutex<Option<Option<String>>>,
    environment: Option<&str>,
    force: bool,
    read: impl FnOnce() -> Result<Vec<String>, RunError>,
) -> Result<Vec<String>, Box<OrcaOverview>> {
    let lock = || checked.lock().unwrap_or_else(PoisonError::into_inner);
    if already_checked(&lock(), environment, force) {
        return Ok(Vec::new());
    }
    let result = destination_check(environment, read());
    *lock() = result.is_ok().then(|| environment.map(str::to_owned));
    result
}

/// A-9: the worktree `create_worktree` made last, with the target it was made in. The launch that follows it takes the record once instead of asking for the saved environments and the list again: the environment was checked and the path was named by Orca just before, and both must be the same. A record is believed for `MADE_TTL` only, is used up by the launch that takes it, and a launch that does not match it checks as any other.
#[derive(Default)]
struct MadeWorktree(Option<(Option<String>, String, Instant)>);

impl MadeWorktree {
    fn put(&mut self, environment: Option<&str>, path: &str, now: Instant) {
        self.0 = Some((environment.map(str::to_owned), path.to_owned(), now));
    }

    /// True once for the path and the target of the record, if it is not older than `MADE_TTL`.
    fn take(&mut self, environment: Option<&str>, path: &str, now: Instant) -> bool {
        let Some((env, made, at)) = &self.0 else {
            return false;
        };
        let fresh = now.saturating_duration_since(*at) < MADE_TTL;
        let same = env.as_deref() == environment && made == path;
        if same {
            self.0 = None;
        }
        same && fresh
    }
}

fn made_worktree() -> std::sync::MutexGuard<'static, MadeWorktree> {
    static MADE: OnceLock<Mutex<MadeWorktree>> = OnceLock::new();
    MADE.get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Checks `environment` against the saved ones (nothing is asked for this machine).
fn check_listed(environment: Option<&str>) -> Result<(), String> {
    let Some(name) = environment else {
        return Ok(());
    };
    match read_environments() {
        Ok(environments) => check_environment(name, &environments),
        Err(RunError::Missing) => Err(not_installed()),
        Err(RunError::Failed(message)) => Err(message),
    }
}

fn not_installed() -> String {
    "Orca のコマンド（orca）が見つかりません".into()
}

/// Runs a write of the CLI once and gives its `result`. It is never run again: after a lost reply a second run would post twice (the CLI forbids a fresh retry of a launch).
pub(crate) fn write(args: &[String]) -> Result<Value, String> {
    let result = call(args, WRITE_TIMEOUT).map_err(message_of)?;
    check_accepted(&result)?;
    Ok(result)
}

fn send(handle: &str, text: &str, environment: Option<&str>) -> Result<(), String> {
    check_handle(handle)?;
    check_text(text)?;
    check_listed(environment)?;
    // The terminal may have closed since the list on the screen was read.
    let (ps, terminals) = read_lists(environment, true);
    check_session(
        &rows_of(&ps.map_err(message_of)?, &terminals.map_err(message_of)?),
        handle,
    )?;
    write(&send_args(handle, text, environment)).map(|_| ())
}

/// A call of this machine's Orca over its unix socket from a thread of `blocking`, so no CLI process is started.
fn local_blocking(method: &str, params: Value) -> Result<Value, String> {
    tokio::runtime::Handle::current().block_on(crate::orca_link::local_call(method, params))
}

/// The lines on the screen of a terminal: of this machine over its unix socket (`terminal.read`), of a saved environment through the CLI. The handle was checked by the caller.
fn read_lines(handle: &str, environment: Option<&str>) -> Result<Vec<String>, String> {
    match environment {
        None => local_blocking("terminal.read", screen_params(handle))
            .and_then(|result| screen_of(&result)),
        Some(_) => call(&screen_args(handle, environment), READ_TIMEOUT)
            .map(|result| screen_lines_of(&result))
            .map_err(message_of),
    }
}

/// The folders of `add_dirs` of a teammate (A-59, #2031) and where they may go (#2072): into the worktree that this start has just made, or, when `own_folder` is set by `teammate::with_recorded_folder`, into the folder that `teammate_folder` made, which the start uses as it is. Nowhere else: never into a project's own settings.
#[derive(Clone, Copy)]
pub(crate) struct AddDirs<'a> {
    pub dirs: &'a [String],
    pub own_folder: bool,
}

impl AddDirs<'_> {
    pub(crate) const NONE: AddDirs<'static> = AddDirs {
        dirs: &[],
        own_folder: false,
    };

    /// Whether the folders may be written into the target of the launch: `made` says that this start has just made the worktree.
    fn check_place(&self, made: bool) -> Result<(), String> {
        if self.dirs.is_empty() || made || self.own_folder {
            Ok(())
        } else {
            Err(crate::teammate::ADD_DIRS_NO_OWN_FOLDER.to_owned())
        }
    }
}

/// Starts Claude in the worktree at `path`, with `prompt` as its first prompt when there is one (A-9; the Orca screen starts it with none), an optional plugin `kind` (`Some(PluginKind::Lsp)` for A-34, `None` for normal launches without `--plugin-dir`), the session name `name` when there is one (`claude -n`, A-59), the effort `effort` (`claude --effort`, A-59, #2031) and the folders `add_dirs` that go into `.claude/settings.local.json` of the worktree before it starts (only a worktree that this start has just made, #2031, or a folder of `teammate_folder`, #2072: on this machine the file is written here, on the PC of a saved environment through Orca's runtime). The prompt goes in a file of the worktree that the command reads and deletes (`launch_command`), never into the command line.
fn launch(
    path: &str,
    prompt: Option<&str>,
    environment: Option<&str>,
    kind: Option<PluginKind>,
    name: Option<&str>,
    effort: Option<&str>,
    add_dirs: AddDirs,
) -> Result<OrcaStarted, String> {
    if let Some(text) = prompt {
        check_text(text)?;
    }
    // A-9: the worktree `create_worktree` just made was checked by it, so its launch asks for neither the saved environments nor the list.
    let made = made_worktree().take(environment, path, Instant::now());
    if made {
        check_path(path)?;
    } else {
        check_start(path, environment)?;
    }
    add_dirs.check_place(made)?;
    if !add_dirs.dirs.is_empty() {
        let add_dirs = add_dirs.dirs;
        match environment {
            None => crate::teammate::write_additional_dirs(path, add_dirs)?,
            // The worktree is on the PC of a saved environment: its file is read and written through Orca's runtime (`files.*`), as the first prompt's file is.
            Some(_) => {
                let (host_id, _) = worktree_host_cached(path, environment)?;
                tokio::runtime::Handle::current().block_on(
                    crate::orca_attach::put_additional_dirs(path, &host_id, environment, add_dirs),
                )?;
            }
        }
    }
    let command = launch_command(path, prompt, environment, kind, name, effort)?;
    write(&launch_args(path, &command, environment)).map(|result| launched_of(&result))
}

/// Starts the Claude Code that sets up the language servers (A-34, #1242) in the worktree at `path`, with `prompt` as its first prompt and the plugin of the language servers: the tools of that plugin are the only ones of `tsunagiai-mcp` it has. Call it in a thread of `blocking`.
pub(crate) fn launch_lsp(
    path: &str,
    prompt: &str,
    environment: Option<&str>,
) -> Result<OrcaStarted, String> {
    launch(
        path,
        Some(prompt),
        environment,
        Some(PluginKind::Lsp),
        None,
        None,
        AddDirs::NONE,
    )
}

/// Starts the teammate of A-59 in the worktree at `path`: Claude without `--plugin-dir`, the session name `name` (`claude -n`, so that `ListAgents` and `SendMessage` of Claude Code find it), `prompt` as its first prompt, and, when given, the `effort` of `claude --effort` and the folders `add_dirs` of the worktree's `.claude/settings.local.json` (#2031). The caller (`teammate`) checked them. Call it in a thread of `blocking`.
pub(crate) fn launch_teammate(
    path: &str,
    prompt: &str,
    name: &str,
    environment: Option<&str>,
    effort: Option<&str>,
    add_dirs: AddDirs,
) -> Result<OrcaStarted, String> {
    launch(
        path,
        Some(prompt),
        environment,
        None,
        Some(name),
        effort,
        add_dirs,
    )
}

/// The name of the worktree that a teammate's `branch` gets: the branch with each `/` written as `-`.
pub(crate) fn teammate_worktree_name(branch: &str) -> String {
    branch.replace('/', "-")
}

/// The arguments of `orca worktree create` for a teammate of this Mac (A-59, #2031) and for the folder of `teammate_folder` (#2032): the repository by its path, the worktree `name` on `branch` (Orca's own branch when none), from `base` when the branch is new, independent of any worktree.
pub(crate) fn create_teammate_worktree_args(
    project: &str,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Vec<String> {
    worktree_create_args(format!("path:{project}"), name, branch, base, environment)
}

/// The arguments of `git` that ask whether the local branch `branch` exists in the repository at `project` (`show-ref --verify --quiet`: exit 0 when it does, 1 when it does not).
fn branch_exists_args(project: &str, branch: &str) -> Vec<String> {
    vec![
        "-C".into(),
        project.into(),
        "show-ref".into(),
        "--verify".into(),
        "--quiet".into(),
        format!("refs/heads/{branch}"),
    ]
}

/// What the exit code of `branch_exists_args` says: 0 the branch is there, 1 it is not, anything else (not a repository, no `git`) is no answer.
fn branch_exists_of(code: Option<i32>) -> Result<bool, String> {
    match code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err("ブランチがあるかどうかを git で確かめられませんでした".into()),
    }
}

/// The base that `worktree create` gets: an existing branch is opened as it is, so `base` is dropped for it.
fn base_for(exists: bool, base: Option<&str>) -> Option<&str> {
    if exists {
        None
    } else {
        base
    }
}

/// Makes the worktree of a teammate's `branch` in the repository at `project` of this Mac, or of the saved environment `environment` (A-59, #2031, #2051) and gives its path: an existing local branch is opened as it is (no `base`), a new one starts from `base`. The project must be in Orca's list, and the branch and the base are checked again. Call it in a thread of `blocking`.
pub(crate) fn create_teammate_worktree(
    project: &str,
    branch: &str,
    base: Option<&str>,
    environment: Option<&str>,
) -> Result<String, String> {
    let branch = check_ref("ブランチ名", Some(branch))?
        .ok_or_else(|| "ブランチ名を入力してください".to_owned())?;
    let name = teammate_worktree_name(branch);
    create_worktree_here(project, &name, Some(branch), base, environment).map(|(path, _)| path)
}

/// Whether the local branch `branch` is in the repository at `project`: this Mac asks `git` (`show-ref`), a saved environment asks its Orca (`git.localBranches`, as A-25 does), because the repository is on that PC. Call it in a thread of `blocking`.
fn local_branch_exists(
    project: &str,
    branch: &str,
    environment: Option<&str>,
) -> Result<bool, String> {
    match environment {
        None => {
            let code = Command::new("git")
                .args(branch_exists_args(project, branch))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map_err(|e| format!("git を起動できません: {e}"))?
                .code();
            branch_exists_of(code)
        }
        Some(name) => {
            let branches = tokio::runtime::Handle::current().block_on(async {
                let mut connection =
                    crate::orca_link::Connection::open(Some(name.to_owned())).await?;
                crate::orca_files::local_branches(&mut connection, project).await
            })?;
            Ok(branches.iter().any(|b| b.name == branch))
        }
    }
}

/// Makes the worktree named `name` in the repository at `project` of this Mac, or of the saved environment `environment`, and gives its path and its git branch (A-59, #2031, #2032, #2051): on `branch` when given (an existing local branch is opened as it is, so `base` is dropped for it; a new one starts from `base`), else on the branch Orca makes. The project must be in Orca's list, and the name, the branch and the base are checked again. Call it in a thread of `blocking`.
fn create_worktree_here(
    project: &str,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let branch = check_ref("ブランチ名", branch)?;
    let base = check_ref("作成元", base)?;
    let name = check_worktree_name(name)?;
    check_start(project, environment)?;
    let exists = match branch {
        Some(branch) => local_branch_exists(project, branch, environment)?,
        None => false,
    };
    let result = write(&create_teammate_worktree_args(
        project,
        name,
        branch,
        base_for(exists, base),
        environment,
    ))?;
    let path = created_worktree_path_of(&result)?;
    made_worktree().put(environment, &path, Instant::now());
    let made = Some(git_branch_of(&result["worktree"]))
        .filter(|b| !b.is_empty())
        .or_else(|| branch.map(str::to_owned));
    Ok((path, made))
}

/// The folder of `teammate_folder` (A-59, #2032, #2051): the worktree `name` of the repository at `project` on this Mac or on the saved environment `environment`, made as a teammate's worktree is (`create_worktree_here`); its path and git branch. Call it in a thread of `blocking`.
pub(crate) fn create_folder_worktree(
    project: &str,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Result<(String, Option<String>), String> {
    create_worktree_here(project, name, branch, base, environment)
}

/// Whether the worktree at `path` is in the list of this Mac's Orca, or of the saved environment `environment`, read just now (A-59, #2032, #2051).
pub(crate) fn worktree_listed(path: &str, environment: Option<&str>) -> Result<bool, String> {
    check_path(path)?;
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    let ps = ps.map_err(message_of)?;
    Ok(worktrees_of(&ps).iter().any(|w| w.path == path))
}

/// The arguments of `orca worktree rm` for the worktree at `path` (A-59, #2032): no `--force`, and no `--delete-branch`, so the branch stays. `--delete-branch` is not used even when the branch is to go (#2073): Orca takes a branch as merged only into the checkout's HEAD or its tracked branch, never into the feature branch a teammate's branch was merged into, so `teammate::folder_remove_with_branch` deletes it with `git` after this removal.
fn worktree_rm_args(path: &str, environment: Option<&str>) -> Vec<String> {
    with_environment(
        vec![
            "worktree".into(),
            "rm".into(),
            "--worktree".into(),
            format!("path:{path}"),
            "--json".into(),
        ],
        environment,
    )
}

/// Removes the worktree at `path` of this Mac, or of the saved environment `environment`, from Orca and from disk, once (A-59, #2032, #2051): the branch stays and nothing is forced. The caller (`teammate`) checked that the app made it. Call it in a thread of `blocking`.
pub(crate) fn remove_worktree(path: &str, environment: Option<&str>) -> Result<(), String> {
    check_path(path)?;
    check_listed(environment)?;
    write(&worktree_rm_args(path, environment)).map(|_| ())
}

/// Starts the AI CLI `agent` (not Claude) as the teammate of A-59 in the worktree at `path` of this Mac, with `prompt` as its first instruction (#2002): `orca agent launch --surface terminal --prompt`, once, with the checks of a launch (the project must be in Orca's list). Orca must answer the terminal's handle, which the app records and which `teammate_send` takes later, so an answer with none is a failure. The caller (`teammate`) checked `prompt`. Call it in a thread of `blocking`.
pub(crate) fn launch_agent_teammate(
    path: &str,
    agent: &str,
    prompt: &str,
) -> Result<OrcaStarted, String> {
    check_launch_agent(agent)?;
    check_text(prompt)?;
    check_start(path, None)?;
    let started = write(&agent_launch_args_with(path, agent, Some(prompt), None))
        .map(|result| agent_started_of(&result))?;
    if started.handle.is_none() {
        return Err("Orca が起動したターミナルを答えませんでした".into());
    }
    Ok(started)
}

/// Sends `body` with `subject` and the type `kind` (one of `MESSAGE_TYPES`) from the terminal `from` (the caller's) to the terminal `to` of this Mac (A-59, #2003, #2029), once: a second run after a lost reply would send it twice. The handles were checked by the caller (`teammate`), and are checked again. Call it in a thread of `blocking`.
pub(crate) fn orchestration_send(
    to: &str,
    from: &str,
    subject: &str,
    body: &str,
    kind: &str,
    environment: Option<&str>,
) -> Result<(), String> {
    check_handle(to)?;
    check_handle(from)?;
    if !MESSAGE_TYPES.contains(&kind) {
        return Err(
            "メッセージの type は question、worker_done、status のどれかにしてください".into(),
        );
    }
    check_listed(environment)?;
    let out = run_with_stdin(
        &orchestration_send_args(to, from, subject, kind, environment),
        Some(body.as_bytes()),
        WRITE_TIMEOUT,
    )
    .map_err(message_of)?;
    parse_output(&out).map(|_| ())
}

/// The `result` of `orca orchestration check` for the terminal `terminal` of this Mac (A-59, #2003): the oldest unread batch, which Orca marks handled. Call it in a thread of `blocking`.
pub(crate) fn orchestration_check(
    terminal: &str,
    environment: Option<&str>,
) -> Result<Value, String> {
    check_handle(terminal)?;
    check_listed(environment)?;
    call(
        &orchestration_check_args(terminal, environment),
        READ_TIMEOUT,
    )
    .map_err(message_of)
}

/// What `orca worktree ps` says of the agent of a terminal (A-59, #2030): its `state` (as Orca names it) and when that state began (epoch milliseconds, 0 when unknown). Orca's list has no item for what the agent waits for, so none is given.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct AgentState {
    pub state: String,
    pub started_at: i64,
}

/// The agent of the terminal `handle` (its `address`) in `ps` (the `result` of `orca worktree ps`): a live one of this Mac's worktrees, `None` when the list has none (the terminal is closed, or Orca has not listed its agent yet). A state is the first line of its text (`plain_line`), empty when it is not text.
pub(crate) fn agent_state_of(ps: &Value, handle: &str) -> Option<AgentState> {
    ps["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|w| host_of(w) == LOCAL_HOST)
        .flat_map(|w| w["agents"].as_array().into_iter().flatten())
        .find(|a| a["hasLivePty"] == true && a["address"] == handle)
        .map(|a| AgentState {
            state: text_of(a, "state").map(plain_line).unwrap_or_default(),
            started_at: ms_of(a, "stateStartedAt"),
        })
}

/// The state of the agent of the terminal `handle` of this Mac, or of the saved environment `environment`, and the lines on its screen (A-59, #2030, #2051): `orca worktree ps` first, and the screen (`terminal.read` with `screen: true`, what `orca terminal read --screen` asks) only when the list has a live agent there. `None` when it has none. Call it in a thread of `blocking`.
pub(crate) fn teammate_screen(
    handle: &str,
    environment: Option<&str>,
) -> Result<Option<(AgentState, Vec<String>)>, String> {
    check_handle(handle)?;
    check_listed(environment)?;
    let ps = call(&ps_args(environment), READ_TIMEOUT).map_err(message_of)?;
    let Some(state) = agent_state_of(&ps, handle) else {
        return Ok(None);
    };
    Ok(Some((state, read_lines(handle, environment)?)))
}

/// The paths of the worktrees where a Claude session runs (a row of `rows_of` whose agent is `claude`), with no `/` at their end: the sessions of A-59 `project_group_start` finds to leave alone.
fn claude_paths_of(rows: &[OrcaRow]) -> BTreeSet<String> {
    rows.iter()
        .filter(|row| row.agent.as_deref() == Some("claude"))
        .map(|row| {
            let cut = row.path.trim_end_matches('/');
            if cut.is_empty() { "/" } else { cut }.to_owned()
        })
        .collect()
}

/// The worktrees of `environment` (`None`: this Mac) where a Claude session runs, read just now from the list of Orca (A-59, #1941). A list that cannot be read is the error, so that nothing is started on a guess. Call it in a thread of `blocking`.
pub(crate) fn claude_paths(environment: Option<&str>) -> Result<BTreeSet<String>, String> {
    check_listed(environment)?;
    let (ps, terminals) = read_lists(environment, true);
    let rows = rows_of(&ps.map_err(message_of)?, &terminals.map_err(message_of)?);
    Ok(claude_paths_of(&rows))
}

/// Whether the terminal `handle` (a Claude session's or a plain one) is in the list of its target read just now. A list that cannot be read, or a handle that is none, is no: the caller then starts afresh, and that start says why it cannot.
pub(crate) fn terminal_listed(handle: &str, environment: Option<&str>) -> bool {
    if check_handle(handle).is_err() || check_listed(environment).is_err() {
        return false;
    }
    let (ps, terminals) = read_lists(environment, true);
    let (Ok(ps), Ok(terminals)) = (ps, terminals) else {
        return false;
    };
    let rows = rows_of(&ps, &terminals);
    check_terminal(&rows, &plain_terminals_of(&ps, &terminals, &rows), handle).is_ok()
}

/// Asks `ask` to add the folder as a Git repository, and, only when the answer says it is not one, asks once more with `--kind=folder`. Any other failure is Orca's own message and is not asked again.
fn add_with(
    path: &str,
    environment: Option<&str>,
    mut ask: impl FnMut(&[String]) -> Result<String, RunError>,
) -> Result<(), String> {
    let out = ask(&repo_add_args(path, None, environment)).map_err(message_of)?;
    if !is_not_git(&out) {
        return parse_output(&out).map(|_| ());
    }
    let out = ask(&repo_add_args(path, Some("folder"), environment)).map_err(message_of)?;
    parse_output(&out).map(|_| ())
}

/// Adds the folder at `path` to Orca as a project: of this machine's Orca, or of the saved environment `environment` (then `path` is a path on that server). The path and the environment are checked first, and Orca's own message is the error of a refusal. A folder that is not a Git repository is added once more as a folder (`add_with`).
fn add_project(path: &str, environment: Option<&str>) -> Result<(), String> {
    check_project_path(path)?;
    check_listed(environment)?;
    add_with(path, environment, |args| run(args, WRITE_TIMEOUT))
}

/// Opens a plain terminal in the worktree at `path` (A-16), once, with the checks of a launch.
fn open_terminal(path: &str, environment: Option<&str>) -> Result<OrcaStarted, String> {
    check_start(path, environment)?;
    write(&create_args(path, environment)).map(|result| created_of(&result))
}

/// The AI CLIs that `environment` (checked against the saved ones) can start (A-16).
fn installed_agents(environment: Option<&str>) -> Result<Vec<OrcaAgent>, String> {
    check_listed(environment)?;
    call(&agents_args(environment), READ_TIMEOUT)
        .map(|result| agents_of(&result))
        .map_err(message_of)
}

/// Starts the AI CLI `agent` in the worktree at `path` (A-16), once, with the checks of a launch.
fn launch_agent(path: &str, agent: &str, environment: Option<&str>) -> Result<OrcaStarted, String> {
    check_launch_agent(agent)?;
    check_start(path, environment)?;
    write(&agent_launch_args(path, agent, environment)).map(|result| agent_started_of(&result))
}

/// Makes a new worktree named `name` in the project `project` of the target (A-9), once, and gives its path. The name, the branch and the base (when given) and the environment are validated, and the project must be in the list read just before; otherwise nothing is made.
fn create_worktree(
    project: &str,
    name: &str,
    branch: Option<&str>,
    base: Option<&str>,
    environment: Option<&str>,
) -> Result<String, String> {
    let name = check_worktree_name(name)?;
    let branch = check_ref("ブランチ名", branch)?;
    let base = check_ref("作成元", base)?;
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    check_project(&ps.map_err(message_of)?, project)?;
    let result = write(&create_worktree_args(
        project,
        name,
        branch,
        base,
        environment,
    ))?;
    let path = created_worktree_path_of(&result)?;
    made_worktree().put(environment, &path, Instant::now());
    Ok(path)
}

/// What a launch and a new terminal check before they run: the path is absolute, the environment is a saved one, and the path is a worktree of the list read just now.
fn check_start(path: &str, environment: Option<&str>) -> Result<(), String> {
    check_path(path)?;
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    check_worktree(&worktrees_of(&ps.map_err(message_of)?), path)
}

/// The `hostId` of the worktree at `path` of the target's list read just now (A-10): the path must be in it.
pub(crate) fn worktree_host(path: &str, environment: Option<&str>) -> Result<String, String> {
    worktree_confirmation(path, environment).map(|(host_id, _)| host_id)
}

/// The `hostId` and the project key of the worktree at `path` of the target's list read just now: the path must be in it.
fn worktree_confirmation(
    path: &str,
    environment: Option<&str>,
) -> Result<(String, String), String> {
    check_path(path)?;
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    let ps = ps.map_err(message_of)?;
    confirm_in(&ps, &mut git_worktrees(), environment, path, Instant::now())
}

/// The `hostId` and the project key of the worktree at `path`: of Orca's list `ps` when it holds the path, else of the git worktrees of A-25 that the list of branches read for the target (`git`), else the refusal of a path that is in neither.
fn confirm_in(
    ps: &Value,
    git: &mut GitWorktrees,
    environment: Option<&str>,
    path: &str,
    now: Instant,
) -> Result<(String, String), String> {
    if let Err(refusal) = check_worktree(&worktrees_of(ps), path) {
        return git.touch(environment, path, now).ok_or(refusal);
    }
    confirmed_of(ps, path).ok_or_else(|| "Orca が worktree のホストを答えませんでした".into())
}

/// The git worktrees of a repository that Orca's list lacks (`worktree.detectedList` finds them, A-25), which the file pane may show: the file calls accept their path as they accept a path of the list. An entry is for one path of one target, holds the `hostId` and the project key Orca named, is believed for `GIT_TTL` after its last use, and leaves when the environment is no longer a saved one.
#[derive(Default)]
pub(crate) struct GitWorktrees {
    entries: HashMap<(Option<String>, String), (String, String, Instant)>,
}

impl GitWorktrees {
    fn put(
        &mut self,
        environment: Option<&str>,
        path: &str,
        host_id: &str,
        project: &str,
        now: Instant,
    ) {
        self.entries
            .retain(|_, entry| now.saturating_duration_since(entry.2) < GIT_TTL);
        self.entries.insert(
            WorktreeHosts::key(environment, path),
            (host_id.to_owned(), project.to_owned(), now),
        );
    }

    /// Whether `path` of the target is held and not older than `GIT_TTL` at `now`; the time is not renewed.
    fn holds(&self, environment: Option<&str>, path: &str, now: Instant) -> bool {
        self.entries
            .get(&WorktreeHosts::key(environment, path))
            .is_some_and(|entry| now.saturating_duration_since(entry.2) < GIT_TTL)
    }

    /// The `hostId` and the project of `path` of the target when it is held and not older than `GIT_TTL`; the use renews it.
    fn touch(
        &mut self,
        environment: Option<&str>,
        path: &str,
        now: Instant,
    ) -> Option<(String, String)> {
        let entry = self
            .entries
            .get_mut(&WorktreeHosts::key(environment, path))?;
        if now.saturating_duration_since(entry.2) >= GIT_TTL {
            self.entries.remove(&WorktreeHosts::key(environment, path));
            return None;
        }
        entry.2 = now;
        Some((entry.0.clone(), entry.1.clone()))
    }

    fn retain_environments(&mut self, saved: &[String]) {
        self.entries
            .retain(|(env, _), _| env.as_ref().is_none_or(|name| saved.contains(name)));
    }
}

fn git_worktrees() -> std::sync::MutexGuard<'static, GitWorktrees> {
    static GIT: OnceLock<Mutex<GitWorktrees>> = OnceLock::new();
    GIT.get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Holds a git worktree that the list of branches read (A-25), so that the file calls accept its path.
pub(crate) fn remember_git_worktree(
    environment: Option<&str>,
    path: &str,
    host_id: &str,
    project: &str,
) {
    git_worktrees().put(environment, path, host_id, project, Instant::now());
}

/// The paths of the worktrees of Orca's list of the target that belong to `project` (`OrcaProject::key`), read just now; the project must be one of the list. These are the worktrees that Orca shows, as against the ones git alone has (A-25).
pub(crate) fn listed_paths_of_project(
    project: &str,
    environment: Option<&str>,
) -> Result<Vec<String>, String> {
    check_listed(environment)?;
    let (ps, _) = read_lists(environment, false);
    let ps = ps.map_err(message_of)?;
    check_project(&ps, project)?;
    Ok(worktrees_of(&ps)
        .into_iter()
        .filter(|w| w.project_key == project)
        .map(|w| w.path)
        .collect())
}

/// The worktrees that were confirmed to be in a target's list, with their `hostId` and project key, so that the files of A-18 do not start `orca worktree ps` at every read of a folder.
/// An entry is for one path of one target (`None`: this machine, else the name of a saved environment) and is compared exactly, as the list is. It is believed for `HOST_TTL` only, and it leaves when Orca's list read by the screen no longer holds the worktree (`sync`), when the environment is no longer a saved one (`retain_environments`), and when a call made with it failed (`forget`).
#[derive(Default)]
pub(crate) struct WorktreeHosts {
    entries: HashMap<(Option<String>, String), (String, String, Instant)>,
}

impl WorktreeHosts {
    fn key(environment: Option<&str>, path: &str) -> (Option<String>, String) {
        (environment.map(str::to_owned), path.to_owned())
    }

    /// The `hostId` and the project key confirmed for `path` of the target at `now`, if the confirmation is not older than `HOST_TTL`.
    fn get(&self, environment: Option<&str>, path: &str, now: Instant) -> Option<(String, String)> {
        let (host_id, project, at) = self.entries.get(&Self::key(environment, path))?;
        (now.saturating_duration_since(*at) < HOST_TTL).then(|| (host_id.clone(), project.clone()))
    }

    fn put(
        &mut self,
        environment: Option<&str>,
        path: &str,
        confirmed: (&str, &str),
        now: Instant,
    ) {
        self.entries.insert(
            Self::key(environment, path),
            (confirmed.0.to_owned(), confirmed.1.to_owned(), now),
        );
    }

    fn forget(&mut self, environment: Option<&str>, path: &str) {
        self.entries.remove(&Self::key(environment, path));
    }

    /// Brings the entries of the target in step with a list of `orca worktree ps` (its `result`) just read: a worktree that is not in it leaves, unless `git` holds it as a git worktree of A-25 that is not out of time at `now`, and one that is takes the `hostId` and the project the list names. The time of an entry is not renewed: only a read that was made for the entry confirms it, and a git worktree that stays leaves with its own `HOST_TTL`.
    fn sync(&mut self, environment: Option<&str>, ps: &Value, git: &GitWorktrees, now: Instant) {
        self.entries.retain(|(env, path), entry| {
            if env.as_deref() != environment {
                return true;
            }
            match confirmed_of(ps, path) {
                Some((host_id, project)) => {
                    entry.0 = host_id;
                    entry.1 = project;
                    true
                }
                None => git.holds(environment, path, now),
            }
        });
    }

    /// Drops the entries of an environment that is not among the saved ones.
    fn retain_environments(&mut self, saved: &[String]) {
        self.entries
            .retain(|(env, _), _| env.as_ref().is_none_or(|name| saved.contains(name)));
    }
}

fn worktree_hosts() -> std::sync::MutexGuard<'static, WorktreeHosts> {
    static HOSTS: OnceLock<Mutex<WorktreeHosts>> = OnceLock::new();
    HOSTS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// The runs that are on their way, by key: a call for a key that has one waits for its answer and runs nothing, so that calls made at the same time for the same key run once. The answer is kept for the calls that waited only, and the next call runs again.
pub(crate) struct Flights<K, V> {
    running: Mutex<HashMap<K, Arc<Mutex<Option<V>>>>>,
}

impl<K, V> Default for Flights<K, V> {
    fn default() -> Self {
        Self {
            running: Mutex::default(),
        }
    }
}

impl<K: std::hash::Hash + Eq + Clone, V: Clone> Flights<K, V> {
    fn running(&self) -> std::sync::MutexGuard<'_, HashMap<K, Arc<Mutex<Option<V>>>>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The answer of `run`, or of the run for `key` that was on its way when this was called. A run that panicked answers nothing, and a call that waited for it runs its own.
    pub(crate) fn run(&self, key: K, run: impl FnOnce() -> V) -> V {
        let slot = Arc::new(Mutex::new(None));
        // The slot is locked before the others can see it, so they wait until the run has answered.
        let mut answer = slot.lock().unwrap_or_else(PoisonError::into_inner);
        let on_its_way = match self.running().entry(key.clone()) {
            std::collections::hash_map::Entry::Occupied(held) => Some(Arc::clone(held.get())),
            std::collections::hash_map::Entry::Vacant(free) => {
                free.insert(Arc::clone(&slot));
                None
            }
        };
        let Some(other) = on_its_way else {
            // Leaves the table when the run ends, a panic included, before the slot is unlocked.
            struct Leave<'a, K: std::hash::Hash + Eq, V>(&'a Flights<K, V>, &'a K);
            impl<K: std::hash::Hash + Eq, V> Drop for Leave<'_, K, V> {
                fn drop(&mut self) {
                    let mut running = self
                        .0
                        .running
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner);
                    running.remove(self.1);
                }
            }
            let _leave = Leave(self, &key);
            let value = run();
            *answer = Some(value.clone());
            return value;
        };
        drop(answer);
        let theirs = other.lock().unwrap_or_else(PoisonError::into_inner).clone();
        theirs.unwrap_or_else(run)
    }

    /// How many calls wait for the answer of the run for `key`.
    #[cfg(test)]
    fn waiting(&self, key: &K) -> usize {
        self.running()
            .get(key)
            .map_or(0, |slot| Arc::strong_count(slot) - 2)
    }
}

/// `worktree_host` for the reads of A-18, with the project key of the worktree: the answer of an earlier one for the same path of the same target is used for `HOST_TTL`, so a folder is not read after a start of the CLI. Nothing is believed that the target's list did not hold when it was asked: the path is checked as it is by `worktree_confirmation`, and the cache holds only what that returned.
/// The reads that find nothing believed at the same time (the clock reads the tree and each tab shown together) confirm once: the first one asks the list, and the others wait for its answer, a refusal included.
pub(crate) fn worktree_host_cached(
    path: &str,
    environment: Option<&str>,
) -> Result<(String, String), String> {
    type Confirming = Flights<(Option<String>, String), Result<(String, String), String>>;
    static CONFIRMING: OnceLock<Confirming> = OnceLock::new();
    check_path(path)?;
    if let Some(confirmed) = worktree_hosts().get(environment, path, Instant::now()) {
        return Ok(confirmed);
    }
    CONFIRMING
        .get_or_init(Flights::default)
        .run(WorktreeHosts::key(environment, path), || {
            // A confirmation that ended between the look above and this run is the one to believe.
            if let Some(confirmed) = worktree_hosts().get(environment, path, Instant::now()) {
                return Ok(confirmed);
            }
            let (host_id, project) = worktree_confirmation(path, environment)?;
            worktree_hosts().put(environment, path, (&host_id, &project), Instant::now());
            Ok((host_id, project))
        })
}

/// Throws away what was confirmed for `path` of the target: a call made with it failed, so the next one asks the list again.
pub(crate) fn forget_worktree_host(path: &str, environment: Option<&str>) {
    worktree_hosts().forget(environment, path);
}

/// Hands the content to a new session (A-9): the prompt is composed here from the instruction the user wrote, the attached files, the content with its summary inside the block, then the launch of A-6 runs once with its checks.
fn handoff(
    destination: &OrcaDestination,
    instruction: &str,
    files: &[String],
    summary: &[String],
    context: Option<&HandoffContext>,
    environment: Option<&str>,
) -> Result<OrcaStarted, String> {
    let text = compose(&handoff_instruction(instruction, files)?, summary, context)?;
    let OrcaDestination::New { path } = destination;
    launch(
        path,
        Some(&text),
        environment,
        None,
        None,
        None,
        AddDirs::NONE,
    )
}

/// Closes the tab of an Orca terminal; `ptyKilled` is not looked at. When the close of the tab answers `terminal_handle_stale` (which Orca also answers for a terminal that runs) or `tab_not_found` (which it answers for a terminal that ended), the terminal is closed again with no `--tab`, once; any failure of that, `terminal_handle_stale` too, is an error, and the tab stays, except `tab_not_found`: the tab is gone.
pub(crate) fn close(handle: &str, environment: Option<&str>) -> Result<(), String> {
    check_handle(handle)?;
    check_listed(environment)?;
    let out = run(&close_args(handle, environment), READ_TIMEOUT).map_err(message_of)?;
    if after_tab_close(&out)? == AfterTabClose::Done {
        return Ok(());
    }
    let out = run(&close_plain_args(handle, environment), READ_TIMEOUT).map_err(message_of)?;
    after_plain_close(&out)
}

/// The terminals (a handle in this machine's Orca, or in a saved environment) that were checked against the list of their target, so only the first read or input of a terminal reads the list. A terminal leaves when a read or a send of it fails.
#[derive(Default, Clone)]
pub struct OrcaMirror(Arc<Mutex<HashSet<MirrorKey>>>);

/// The saved environment (none for this machine) and the handle of a terminal.
type MirrorKey = (Option<String>, String);

impl OrcaMirror {
    fn key(handle: &str, environment: Option<&str>) -> MirrorKey {
        (environment.map(str::to_owned), handle.to_owned())
    }

    fn knows(&self, handle: &str, environment: Option<&str>) -> bool {
        self.0
            .lock()
            .unwrap()
            .contains(&Self::key(handle, environment))
    }

    fn remember(&self, handle: &str, environment: Option<&str>) {
        self.0
            .lock()
            .unwrap()
            .insert(Self::key(handle, environment));
    }

    fn forget(&self, handle: &str, environment: Option<&str>) {
        self.0
            .lock()
            .unwrap()
            .remove(&Self::key(handle, environment));
    }
}

/// Checks that `handle` is a terminal (a Claude session's or a plain one) of the list of its target (this machine, or the saved environment `environment`) read just now, unless an earlier read or input of it did. A saved environment must be one of the saved ones.
fn check_mirrored(
    mirror: &OrcaMirror,
    handle: &str,
    environment: Option<&str>,
) -> Result<(), String> {
    check_handle(handle)?;
    if !mirror.knows(handle, environment) {
        check_listed(environment)?;
        let (ps, terminals) = read_lists(environment, true);
        let (ps, terminals) = (ps.map_err(message_of)?, terminals.map_err(message_of)?);
        let rows = rows_of(&ps, &terminals);
        check_terminal(&rows, &plain_terminals_of(&ps, &terminals, &rows), handle)?;
        mirror.remember(handle, environment);
    }
    Ok(())
}

/// The lines on the screen of a terminal for its mirror: of this machine over the unix socket (no CLI process is started; read once a second while its tab is shown), of a saved environment through the CLI (one process for each read, every 2 seconds). The list is read only the first time.
fn screen(
    mirror: &OrcaMirror,
    handle: &str,
    environment: Option<&str>,
) -> Result<Vec<String>, String> {
    check_mirrored(mirror, handle, environment)?;
    read_lines(handle, environment).inspect_err(|_| mirror.forget(handle, environment))
}

/// The params of `terminal.send`, as the CLI sends them: no `enter`, so control bytes reach the terminal as typed. `client` names this app (A-12 gives the id its stream subscribed with). With a `viewport` (the pane's size, A-12) the send claims that size again, as Orca's own screen does at every key.
pub(crate) fn input_params(
    handle: &str,
    text: &str,
    client: &str,
    viewport: Option<OrcaViewport>,
) -> Value {
    let mut params = serde_json::json!({
        "terminal": handle,
        "text": text,
        "enter": false,
        "client": {"id": client, "type": "desktop"},
    });
    if let Some(v) = viewport.map(clamp_viewport) {
        params["viewport"] = serde_json::json!({"cols": v.cols, "rows": v.rows});
        params["claimViewport"] = true.into();
    }
    params
}

/// The URL a ⌘+click in a terminal opens (A-8): an `http` or `https` URL with a host, read again by the `url` crate, so what reaches the browser is the parsed form and never another scheme.
fn browser_url(raw: &str) -> Result<String, String> {
    let url =
        url::Url::parse(raw).map_err(|_| "開けるのは http か https の URL だけです".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("開けるのは http か https の URL だけです".into());
    }
    Ok(url.into())
}

/// Opens the URL of a link that was ⌘+clicked in a terminal (A-8, A-12) in the default browser. Nothing else is opened.
#[tauri::command]
pub fn orca_open_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = browser_url(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("ブラウザを開けません: {e}"))
}

const NOT_IN_WORKTREE: &str = "開けるのはワークツリーの中のファイルだけです";

/// The path inside the worktree that a `file:` link of a terminal names (A-8): the link is read by the `url` crate, the host part is ignored (a program writes the name of its own PC there), the query and the fragment are dropped, and the path has its percent escapes taken out before it is held to the worktree and to the checks of A-18 (`check_relative`), so an escaped `..` or `/` is seen as what it is. What a terminal prints can come from someone else, so the answer is a relative path, with no `..`, no empty part and no control character, of a file under `worktree`, and never anything else. The file system is not looked at.
fn link_relative(uri: &str, worktree: &str) -> Result<String, String> {
    if !worktree.starts_with('/')
        || worktree.len() > crate::orca_files::MAX_PATH
        || worktree.chars().any(char::is_control)
    {
        return Err("ワークツリーのパスが正しくありません".into());
    }
    let url = url::Url::parse(uri).map_err(|_| NOT_IN_WORKTREE.to_string())?;
    if url.scheme() != "file" {
        return Err(NOT_IN_WORKTREE.into());
    }
    let path = crate::images::percent_decode(url.path());
    let base = worktree.trim_end_matches('/');
    let relative = path
        .strip_prefix(base)
        .and_then(|rest| rest.strip_prefix('/'))
        .filter(|relative| !relative.contains('\u{FFFD}'))
        .ok_or_else(|| NOT_IN_WORKTREE.to_string())?;
    crate::orca_files::check_relative(relative, false).map_err(|_| NOT_IN_WORKTREE.to_string())?;
    Ok(relative.to_owned())
}

/// The path inside the worktree `path` that the `file:` link `uri` of a terminal names (A-8), for the screen to open it (`link_relative`).
#[tauri::command]
pub fn orca_link_relative(uri: String, path: String) -> Result<String, String> {
    link_relative(&uri, &path)
}

const BAD_LINK: &str = "このリンクのファイルは開けません";

/// The absolute path that a `file:` link of a terminal names (A-8), for a file outside the worktree of this machine: the link is read by the `url` crate, the host part is ignored, the query and the fragment are dropped, and the percent escapes are taken out before the path is checked as `check_relative` checks the part under the root (no `..`, no `.`, no empty part, no control character, no more than `MAX_PATH`), so an escaped `..` or `/` is seen as what it is. A path that is not valid UTF-8 once decoded is refused. The file system is not looked at.
fn link_absolute(uri: &str) -> Result<String, String> {
    let url = url::Url::parse(uri).map_err(|_| BAD_LINK.to_string())?;
    if url.scheme() != "file" {
        return Err(BAD_LINK.into());
    }
    let path = crate::images::percent_decode(url.path());
    let below_root = path
        .strip_prefix('/')
        .filter(|rest| !rest.contains('\u{FFFD}'))
        .ok_or_else(|| BAD_LINK.to_string())?;
    crate::orca_files::check_relative(below_root, false).map_err(|_| BAD_LINK.to_string())?;
    Ok(path)
}

/// Opens the file of a `file:` link that was ⌘+clicked in a terminal of this machine and names a file outside the worktree (A-8). A regular file whose name, and whose name once its symbolic links are followed, ends with `.html` or `.htm` (whatever the case) is opened with `open {path}`, so the default app of the system shows it; any other file is opened in Zed alone (`open -a Zed {path}`), never by its kind (a `.command` or an `.app` would run). The path is an argument of the process and never goes through a shell. The file must exist.
#[tauri::command]
pub async fn orca_link_open(uri: String) -> Result<(), String> {
    let path = link_absolute(&uri)?;
    blocking(move || open_link(&path)).await?
}

/// A validated candidate path extracted from terminal text, before checking whether the file exists.
#[derive(Clone, Debug, PartialEq, Eq)]
enum TermPathCandidate {
    Inside {
        relative: String,
        full: String,
        html: bool,
    },
    Outside {
        full: String,
        html: bool,
    },
}

/// Validates and classifies a path taken from terminal text (`text`) against the terminal's `worktree` (A-8, #1758).
/// Applies the same checks as `link_relative` / `link_absolute` (`check_relative`: no `..`, no `.`, no empty part, no control character, no U+FFFD, at most `MAX_PATH`).
/// A relative path may start with `./`, which is stripped once before `check_relative`.
/// For a saved environment (`remote` true), outside-worktree paths are returned only when their name is HTML (`.html` / `.htm`, #1795).
fn classify_term_path(text: &str, worktree: &str, remote: bool) -> Option<TermPathCandidate> {
    if !worktree.starts_with('/')
        || worktree.len() > crate::orca_files::MAX_PATH
        || worktree.chars().any(char::is_control)
    {
        return None;
    }
    if text.is_empty()
        || text.len() > crate::orca_files::MAX_PATH
        || text.chars().any(char::is_control)
        || text.contains('\u{FFFD}')
    {
        return None;
    }
    let base = worktree.trim_end_matches('/');
    if let Some(below_root) = text.strip_prefix('/') {
        crate::orca_files::check_relative(below_root, false).ok()?;
        if text == base {
            return None;
        }
        if let Some(relative) = text
            .strip_prefix(base)
            .and_then(|rest| rest.strip_prefix('/'))
        {
            crate::orca_files::check_relative(relative, false).ok()?;
            Some(TermPathCandidate::Inside {
                html: has_html_name(Path::new(relative)),
                relative: relative.to_owned(),
                full: text.to_owned(),
            })
        } else {
            let html = has_html_name(Path::new(text));
            if remote && !html {
                None
            } else {
                Some(TermPathCandidate::Outside {
                    html,
                    full: text.to_owned(),
                })
            }
        }
    } else {
        let relative = text.strip_prefix("./").unwrap_or(text);
        crate::orca_files::check_relative(relative, false).ok()?;
        let full = format!("{base}/{relative}");
        if full.len() > crate::orca_files::MAX_PATH {
            return None;
        }
        Some(TermPathCandidate::Inside {
            html: has_html_name(Path::new(relative)),
            relative: relative.to_owned(),
            full,
        })
    }
}

/// Checks on this machine's disk (`std::fs::metadata`, following symbolic links) that `candidate` is an existing regular file.
/// For a path outside the worktree, `html` follows `html_file` (canonicalized name and regular file), matching `open_link`.
fn resolve_local_term_path(candidate: TermPathCandidate) -> Option<OrcaTermPath> {
    match candidate {
        TermPathCandidate::Inside {
            relative,
            full,
            html,
        } => {
            if !std::fs::metadata(&full).is_ok_and(|meta| meta.is_file()) {
                return None;
            }
            Some(OrcaTermPath::Inside {
                path: relative,
                html,
            })
        }
        TermPathCandidate::Outside { full, .. } => {
            if !std::fs::metadata(&full).is_ok_and(|meta| meta.is_file()) {
                return None;
            }
            Some(OrcaTermPath::Outside {
                html: html_file(&full).is_some(),
                path: full,
            })
        }
    }
}

/// Whether `relative` exists as a file in the worktree at `path` on a saved environment, via Orca's `files.stat`.
/// `ENOENT`, `EISDIR`, `ENOTDIR`, or a reply marking a directory (`isDirectory: true` or `isFile: false`) answers `Ok(false)`.
async fn remote_file_exists(
    rpc: &mut impl crate::orca_attach::Rpc,
    path: &str,
    relative: &str,
) -> Result<bool, String> {
    match rpc
        .call(
            "files.stat",
            crate::orca_attach::worktree_params(
                path,
                None,
                serde_json::json!({"relativePath": relative}),
            ),
        )
        .await
    {
        Ok(answer) => {
            let is_dir = answer["isDirectory"].as_bool() == Some(true)
                || answer["isFile"].as_bool() == Some(false);
            Ok(!is_dir)
        }
        Err(e)
            if e.detail.contains("ENOENT")
                || e.detail.contains("EISDIR")
                || e.detail.contains("ENOTDIR") =>
        {
            Ok(false)
        }
        Err(e) => Err(e.shown),
    }
}

/// Maximum number of candidate paths checked in a single `orca_term_path` batch; entries past this index answer `None`.
const MAX_TERM_PATH_BATCH: usize = 64;

/// Classifies each entry in `texts`, turning entries at or past `MAX_TERM_PATH_BATCH` into `None` while preserving length and order.
fn classify_term_paths(
    texts: &[String],
    path: &str,
    remote: bool,
) -> Vec<Option<TermPathCandidate>> {
    texts
        .iter()
        .enumerate()
        .map(|(i, text)| {
            if i < MAX_TERM_PATH_BATCH {
                classify_term_path(text, path, remote)
            } else {
                None
            }
        })
        .collect()
}

/// Resolves all classified candidates for a saved environment sequentially over a single Orca RPC connection.
/// Outside-worktree HTML candidates (`html: true`) are returned directly without hitting Orca RPC (`files.stat` is worktree-only; #1795).
async fn resolve_remote_term_paths(
    rpc: &mut impl crate::orca_attach::Rpc,
    path: &str,
    candidates: Vec<Option<TermPathCandidate>>,
) -> Result<Vec<Option<OrcaTermPath>>, String> {
    let mut out = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        let resolved = match candidate {
            Some(TermPathCandidate::Inside { relative, html, .. }) => {
                if remote_file_exists(rpc, path, &relative).await? {
                    Some(OrcaTermPath::Inside {
                        path: relative,
                        html,
                    })
                } else {
                    None
                }
            }
            Some(TermPathCandidate::Outside { full, html: true }) => Some(OrcaTermPath::Outside {
                path: full,
                html: true,
            }),
            Some(TermPathCandidate::Outside { html: false, .. }) | None => None,
        };
        out.push(resolved);
    }
    Ok(out)
}

/// Checks whether each entry in `texts` (an absolute path or a path relative to the terminal's worktree `path`, taken from terminal text) names an existing file, and whether it lies inside or outside the worktree and is HTML (A-8, #1758).
/// Invalid paths, directories, missing files, non-HTML paths outside the worktree on a saved environment, and entries past `MAX_TERM_PATH_BATCH` answer `None`.
/// Returns a vector of the same length and order as `texts`. On a saved environment, opens at most one Orca connection per batch, and opens none when no candidate lies inside the worktree; validated outside-worktree HTML paths are returned as `Outside { path, html: true }` (#1795).
#[tauri::command]
pub async fn orca_term_path(
    texts: Vec<String>,
    path: String,
    environment: Option<String>,
) -> Result<Vec<Option<OrcaTermPath>>, String> {
    let candidates = classify_term_paths(&texts, &path, environment.is_some());
    match environment {
        None => {
            if candidates.iter().all(Option::is_none) {
                return Ok(vec![None; candidates.len()]);
            }
            blocking(move || {
                candidates
                    .into_iter()
                    .map(|c| c.and_then(resolve_local_term_path))
                    .collect()
            })
            .await
        }
        Some(env) => {
            if !candidates
                .iter()
                .any(|c| matches!(c, Some(TermPathCandidate::Inside { .. })))
            {
                return Ok(candidates
                    .into_iter()
                    .map(|c| match c {
                        Some(TermPathCandidate::Outside { full, html: true }) => {
                            Some(OrcaTermPath::Outside {
                                path: full,
                                html: true,
                            })
                        }
                        _ => None,
                    })
                    .collect());
            }
            crate::orca_files::cached_host_of(&path, Some(&env)).await?;
            let read = async {
                let mut connection = crate::orca_link::Connection::open(Some(env.clone())).await?;
                resolve_remote_term_paths(&mut connection, &path, candidates).await
            };
            match read.await {
                Ok(results) => Ok(results),
                Err(e) => {
                    forget_worktree_host(&path, Some(&env));
                    Err(e)
                }
            }
        }
    }
}

/// Whether `name` ends with `.html` or `.htm`, whatever the case.
pub(crate) fn has_html_name(name: &std::path::Path) -> bool {
    name.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
}

/// The real path of the HTML file that `path` names: it is a regular file (a folder named `x.html`, a bundle, is not), its name ends with `.html` or `.htm`, and so does the name of what its symbolic links lead to. `None` for anything else, and for a file that is not there.
pub(crate) fn html_file(path: &str) -> Option<std::path::PathBuf> {
    let path = std::path::Path::new(path);
    if !has_html_name(path) {
        return None;
    }
    let real = std::fs::canonicalize(path).ok()?;
    (has_html_name(&real) && real.is_file()).then_some(real)
}

/// Opens a verified canonical local HTML file with `open {real}` (never through a shell).
pub(crate) fn open_local_html(real: &std::path::Path) -> Result<(), String> {
    let out = std::process::Command::new("open")
        .arg(real)
        .output()
        .map_err(|e| format!("開けません: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    Err(format!("開けません: {}", stderr.trim()))
}

/// The file check and the wait for `open` of `orca_link_open`, run off the async runtime so the screen does not stall while `open` runs.
fn open_link(path: &str) -> Result<(), String> {
    if std::fs::metadata(path).is_err() {
        return Err(format!("ファイルがありません: {path}"));
    }
    if let Some(real) = html_file(path) {
        return open_local_html(&real);
    }
    let out = std::process::Command::new("open")
        .args(["-a", "Zed"])
        .arg(path)
        .output()
        .map_err(|e| format!("Zed を開けません: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    if stderr.contains("Unable to find application") {
        Err("Zed が見つかりません。Zed を入れてください".into())
    } else {
        Err(format!("Zed で開けません: {}", stderr.trim()))
    }
}

/// Checks the keys and the terminal.
fn check_input(
    mirror: &OrcaMirror,
    handle: &str,
    environment: Option<&str>,
    text: &str,
) -> Result<(), String> {
    check_handle(handle)?;
    check_keys(text)?;
    check_mirrored(mirror, handle, environment)
}

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())
}

/// The agents of the Orca in use and the worktrees to start one in. `target` is the one the screen holds, used by every scope but `Full`.
#[tauri::command]
pub async fn orca_overview(
    app: tauri::AppHandle,
    scope: OrcaScope,
    target: Option<String>,
) -> Result<OrcaOverview, String> {
    let dir = config_dir(&app)?;
    blocking(move || overview(&dir, scope, target)).await
}

/// A-9: the lists of the destination the side pane chose (`None`: this machine, else a saved environment's name, which is checked against the saved ones). It does not touch the target the Orca screen holds.
/// `force` is false only for the poll of a shown session, which skips the check (and the saved environments in the answer) for the destination it checked just before.
#[tauri::command]
pub async fn orca_destination(
    environment: Option<String>,
    force: bool,
) -> Result<OrcaOverview, String> {
    blocking(move || destination_overview(environment.as_deref(), force)).await
}

/// Sends `text` and Enter to the terminal `handle`.
#[tauri::command]
pub async fn orca_send(
    handle: String,
    text: String,
    environment: Option<String>,
) -> Result<(), String> {
    blocking(move || send(&handle, &text, environment.as_deref())).await?
}

/// Starts Claude in the worktree at `path` with no first prompt (the plus of the work pane, A-16). The answer is the session as Orca's reply names it.
#[tauri::command]
pub async fn orca_start(path: String, environment: Option<String>) -> Result<OrcaStarted, String> {
    blocking(move || {
        launch(
            &path,
            None,
            environment.as_deref(),
            None,
            None,
            None,
            AddDirs::NONE,
        )
    })
    .await?
}

/// Opens a plain terminal in the worktree at `path` (the plus of the work pane, A-16). The answer is the terminal as Orca's reply names it (its `handle`; no pane key).
#[tauri::command]
pub async fn orca_terminal_create(
    path: String,
    environment: Option<String>,
) -> Result<OrcaStarted, String> {
    blocking(move || open_terminal(&path, environment.as_deref())).await?
}

/// The AI CLIs that the place (`None`: this machine, else a saved environment's name, checked against the saved ones) can start (A-16).
#[tauri::command]
pub async fn orca_agents_installed(environment: Option<String>) -> Result<Vec<OrcaAgent>, String> {
    blocking(move || installed_agents(environment.as_deref())).await?
}

/// Starts the AI CLI `agent` (not Claude) in a terminal of the worktree at `path` (the plus of the work pane, A-16). The answer is the terminal as Orca's reply names it. Never run twice.
#[tauri::command]
pub async fn orca_agent_launch(
    path: String,
    agent: String,
    environment: Option<String>,
) -> Result<OrcaStarted, String> {
    blocking(move || launch_agent(&path, &agent, environment.as_deref())).await?
}

/// A-9: makes a new worktree named `name` in the project `project` (a repository key of the list) of the destination, and answers its path. Never run twice.
/// `branch` (the branch the worktree gets) and `base` (the ref it starts from) are passed to the CLI only when given.
#[tauri::command]
pub async fn orca_worktree_create(
    project: String,
    name: String,
    branch: Option<String>,
    base: Option<String>,
    environment: Option<String>,
) -> Result<String, String> {
    blocking(move || {
        create_worktree(
            &project,
            &name,
            branch.as_deref(),
            base.as_deref(),
            environment.as_deref(),
        )
    })
    .await?
}

/// A-9: starts a session in a worktree with the instruction the user wrote (`instruction`), the text of each attached file (`files`, A-10), and, when `context` is given, the content quoted as data with the summary of it (`summary`) inside the block.
#[tauri::command]
pub async fn orca_handoff(
    destination: OrcaDestination,
    instruction: String,
    files: Vec<String>,
    summary: Vec<String>,
    context: Option<HandoffContext>,
    environment: Option<String>,
) -> Result<OrcaStarted, String> {
    blocking(move || {
        handoff(
            &destination,
            &instruction,
            &files,
            &summary,
            context.as_ref(),
            environment.as_deref(),
        )
    })
    .await?
}

/// Adds the folder at `path` of the saved environment `environment` to Orca as a project (never run twice). This machine's folders are added only by `orca_project_add_here`, where the owner picks the folder in a dialog that Rust opens.
#[tauri::command]
pub async fn orca_project_add(path: String, environment: String) -> Result<(), String> {
    blocking(move || add_project(&path, Some(&environment))).await?
}

/// Adds a folder of this machine to Orca as a project (A-38): the owner picks it in the folder dialog that Rust opens (the page gives no place), and it is added with the same checks and call as a saved environment's folder, with no environment. `false` when the dialog was cancelled, and nothing is added.
#[tauri::command]
pub async fn orca_project_add_here(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .pick_folder(move |picked| {
            let _ = sender.send(picked);
        });
    let Some(picked) = receiver
        .await
        .map_err(|_| "フォルダを選べません".to_owned())?
    else {
        return Ok(false);
    };
    let path = picked
        .into_path()
        .map_err(|_| "フォルダの場所が正しくありません".to_owned())?;
    let path = path
        .to_str()
        .ok_or("フォルダの場所が正しくありません")?
        .to_owned();
    blocking(move || add_project(&path, None)).await??;
    Ok(true)
}

/// Closes the tab of the Orca terminal `handle` (a Claude session or a plain terminal).
#[tauri::command]
pub async fn orca_close(handle: String, environment: Option<String>) -> Result<(), String> {
    blocking(move || close(&handle, environment.as_deref())).await?
}

/// The lines on the screen of the terminal `handle` of this machine, or of the saved environment `environment`, for the mirror.
#[tauri::command]
pub async fn orca_terminal_read(
    mirror: tauri::State<'_, OrcaMirror>,
    handle: String,
    environment: Option<String>,
) -> Result<Vec<String>, String> {
    let mirror = mirror.inner().clone();
    blocking(move || screen(&mirror, &handle, environment.as_deref())).await?
}

/// One `terminal.send` over the WebSocket of a saved environment; a send Orca did not take is a failure.
async fn send_keys(
    link: &mut crate::orca_link::WsLink,
    handle: &str,
    text: &str,
) -> Result<(), String> {
    let result = link
        .request(
            "terminal.send",
            input_params(handle, text, "tsunagiai", None),
        )
        .await
        .map_err(crate::orca_link::reason_of)?;
    check_accepted(&result)
}

/// Types each of `steps` into the terminal `handle` of the Orca of `environment` as it is, one `terminal.send` after another, with `pause` between two: this Mac's (`local`, #1579) over its unix socket, a saved environment's over one WebSocket. The reply of a preview page is a bracketed paste and then Enter, which must not arrive in the same send (A-45).
pub(crate) async fn type_in_steps(
    environment: &str,
    handle: &str,
    steps: &[String],
    pause: std::time::Duration,
) -> Result<(), String> {
    check_handle(handle)?;
    for step in steps {
        check_keys(step)?;
    }
    if environment == crate::formation::LOCAL {
        for (i, step) in steps.iter().enumerate() {
            if i > 0 {
                tokio::time::sleep(pause).await;
            }
            let result = crate::orca_link::local_call(
                "terminal.send",
                input_params(handle, step, "tsunagiai", None),
            )
            .await?;
            check_accepted(&result)?;
        }
        return Ok(());
    }
    let mut link = crate::orca_link::connect_environment(environment.to_owned()).await?;
    send_steps(&mut link, handle, steps, pause).await
}

/// `steps` as one `terminal.send` each, in order, with `pause` between two; the first send that Orca does not take ends it.
async fn send_steps(
    link: &mut crate::orca_link::WsLink,
    handle: &str,
    steps: &[String],
    pause: std::time::Duration,
) -> Result<(), String> {
    for (i, step) in steps.iter().enumerate() {
        if i > 0 {
            tokio::time::sleep(pause).await;
        }
        send_keys(link, handle, step).await?;
    }
    Ok(())
}

/// Types `text` into the terminal `handle` as it is, as `terminal.send`: of this machine over its unix socket, of the saved environment `environment` over a WebSocket of its own, so the keys are in no argument of a process.
#[tauri::command]
pub async fn orca_terminal_input(
    mirror: tauri::State<'_, OrcaMirror>,
    handle: String,
    text: String,
    environment: Option<String>,
) -> Result<(), String> {
    let mirror = mirror.inner().clone();
    {
        let (mirror, handle, text, environment) = (
            mirror.clone(),
            handle.clone(),
            text.clone(),
            environment.clone(),
        );
        blocking(move || check_input(&mirror, &handle, environment.as_deref(), &text)).await??;
    }
    let sent = match environment.clone() {
        None => crate::orca_link::local_call(
            "terminal.send",
            input_params(&handle, &text, "tsunagiai", None),
        )
        .await
        .and_then(|result| check_accepted(&result)),
        Some(name) => match crate::orca_link::connect_environment(name).await {
            Ok(mut link) => send_keys(&mut link, &handle, &text).await,
            Err(reason) => Err(reason),
        },
    };
    if sent.is_err() {
        mirror.forget(&handle, environment.as_deref());
    }
    sent
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn agent(pane: &str, state: &str) -> Value {
        json!({
            "paneKey": pane, "parentPaneKey": null, "hasLivePty": true, "state": state,
            "agentType": "claude", "prompt": "Write the docs\nsecond line",
            "stateStartedAt": 2_000, "updatedAt": 3_000,
        })
    }

    fn ps(agents: &[Value]) -> Value {
        json!({"worktrees": [{
            "path": "/work/example", "repo": "example", "repoId": "repo1", "displayName": "feat/a",
            "agents": agents,
        }]})
    }

    fn terminals() -> Value {
        json!({"terminals": [
            {"handle": "term_1", "tabId": "tabA", "leafId": "leaf1"},
            {"handle": "term_2", "tabId": "tabB", "leafId": "leaf2"},
        ]})
    }

    #[test]
    fn a_link_to_open_is_an_http_or_https_url_read_again() {
        assert_eq!(
            browser_url("https://example.com/docs?q=1#top").unwrap(),
            "https://example.com/docs?q=1#top"
        );
        assert_eq!(
            browser_url("http://example.com").unwrap(),
            "http://example.com/"
        );
        assert_eq!(
            browser_url("HTTPS://Example.COM/A").unwrap(),
            "https://example.com/A"
        );
        assert_eq!(
            browser_url("http://localhost:3000/").unwrap(),
            "http://localhost:3000/"
        );
        assert_eq!(
            browser_url("https://example.com/日本語").unwrap(),
            "https://example.com/%E6%97%A5%E6%9C%AC%E8%AA%9E"
        );
    }

    #[test]
    fn a_link_that_is_not_http_or_https_is_refused() {
        for raw in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://example.com/",
            "ssh://example.com",
            "mailto:me@example.com",
            "data:text/html,x",
            "x-apple.systempreferences:com.apple.preference",
            "",
            "example.com",
            "/usr/bin/open",
            "https://",
        ] {
            assert!(browser_url(raw).is_err(), "{raw} was accepted");
        }
    }

    #[test]
    fn a_file_link_gives_the_path_inside_the_worktree() {
        let wt = "/work/example";
        for (uri, want) in [
            (
                "file:///work/example/tmp/adr-removal.html",
                "tmp/adr-removal.html",
            ),
            ("file:///work/example/a.txt", "a.txt"),
            ("file://localhost/work/example/a.txt", "a.txt"),
            ("file://my-pc.local/work/example/a.txt", "a.txt"),
            ("file:///work/example/a%20b/%E3%81%82.md", "a b/あ.md"),
            ("file:///work/example/日本語.md", "日本語.md"),
            ("file:///work/example/a.html?x=1#L10", "a.html"),
            ("file:///work/example/100%25.txt", "100%.txt"),
            ("FILE:///work/example/a.txt", "a.txt"),
        ] {
            assert_eq!(link_relative(uri, wt).as_deref(), Ok(want), "{uri}");
        }
        assert_eq!(
            link_relative("file:///work/example/a.txt", "/work/example/").as_deref(),
            Ok("a.txt")
        );
    }

    #[test]
    fn a_file_link_outside_the_worktree_or_odd_is_refused() {
        let wt = "/work/example";
        let long = format!("file:///work/example/{}", "a/".repeat(2100));
        for uri in [
            "file:///etc/passwd",
            "file:///work/example",
            "file:///work/example/",
            "file:///work/example/dir/",
            "file:///work/example2/a.txt",
            "file:///work/a.txt",
            "file:///work/example/../secret.txt",
            "file:///work/example/a/../../secret.txt",
            "file:///work/example/%2e%2e/secret.txt",
            "file:///work/example/a%2F..%2F..%2Fsecret.txt",
            "file:///work/example/%2E%2E%2Fsecret.txt",
            "file:///work/example/a%00b.txt",
            "file:///work/example/a%0Ab.txt",
            "file:///work/example/a%1Bb.txt",
            "file:///work/example/a%7Fb.txt",
            "file:///work/example/a%FFb.txt",
            "file:///work/example/a%2F%2Fb.txt",
            "https://example.com/work/example/a.txt",
            "javascript:alert(1)",
            "/work/example/a.txt",
            "work/example/a.txt",
            "tmp/a.html",
            "file:",
            "",
            long.as_str(),
        ] {
            assert!(link_relative(uri, wt).is_err(), "{uri} was accepted");
        }
    }

    #[test]
    fn a_file_link_gives_the_absolute_path_of_a_file_outside_the_worktree() {
        for (uri, want) in [
            ("file:///etc/hosts", "/etc/hosts"),
            (
                "file://localhost/Users/me/notes/proposal.html",
                "/Users/me/notes/proposal.html",
            ),
            ("file://my-pc.local/Users/me/a.txt", "/Users/me/a.txt"),
            ("file:///Users/me/a%20b/%E3%81%82.md", "/Users/me/a b/あ.md"),
            ("file:///Users/me/日本語.md", "/Users/me/日本語.md"),
            ("file:///Users/me/a.html?x=1#L10", "/Users/me/a.html"),
            ("file:///Users/me/100%25.txt", "/Users/me/100%.txt"),
            ("FILE:///a.txt", "/a.txt"),
            // The `url` crate resolves the dot segments of the link itself, so the path is the one the link names and holds none.
            ("file:///Users/me/../secret.txt", "/Users/secret.txt"),
            ("file:///Users/me/./a.txt", "/Users/me/a.txt"),
            ("file:///Users/me/%2e%2e/secret.txt", "/Users/secret.txt"),
        ] {
            assert_eq!(link_absolute(uri).as_deref(), Ok(want), "{uri}");
        }
    }

    #[test]
    fn an_odd_file_link_gives_no_absolute_path() {
        let long = format!("file:///{}", "a/".repeat(2100));
        for uri in [
            "file:///",
            "file:///Users/me/dir/",
            "file:///Users/me/a%2F..%2F..%2Fsecret.txt",
            "file:///Users/me/a%2F%2Fb.txt",
            "file:///Users/me/a%00b.txt",
            "file:///Users/me/a%0Ab.txt",
            "file:///Users/me/a%7Fb.txt",
            "file:///Users/me/a%FFb.txt",
            "https://example.com/Users/me/a.txt",
            "javascript:alert(1)",
            "/Users/me/a.txt",
            "tmp/a.html",
            "file:",
            "",
            long.as_str(),
        ] {
            assert!(link_absolute(uri).is_err(), "{uri} was accepted");
        }
    }

    #[test]
    fn only_a_regular_html_file_is_opened_by_the_system() {
        let dir = std::env::temp_dir().join(format!("tsunagiai-orca-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bundle.html")).unwrap();
        std::fs::create_dir_all(dir.join("bundle.htm")).unwrap();
        for name in ["page.html", "OLD.HTM", "script.command", "notes.md", "html"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        let at = |name: &str| dir.join(name);
        let link = |from: &str, to: &str| std::os::unix::fs::symlink(at(to), at(from)).unwrap();
        link("alias.html", "page.html");
        link("evil.html", "script.command");
        link("plain.html", "notes.md");
        link("folder.html", "bundle.html");
        link("dangling.html", "missing.html");
        let real = |name: &str| html_file(at(name).to_str().unwrap());
        let canonical = std::fs::canonicalize(&dir).unwrap();
        // An HTML name, whatever the case, is opened, and a link to one is opened as the file it leads to.
        assert_eq!(real("page.html"), Some(canonical.join("page.html")));
        assert_eq!(real("OLD.HTM"), Some(canonical.join("OLD.HTM")));
        assert_eq!(real("alias.html"), Some(canonical.join("page.html")));
        // Anything else goes to Zed: another name, a folder with an HTML name, a link to a file of another kind or to a folder, a missing file.
        for name in [
            "script.command",
            "notes.md",
            "html",
            "bundle.html",
            "bundle.htm",
            "evil.html",
            "plain.html",
            "folder.html",
            "dangling.html",
            "missing.html",
        ] {
            assert_eq!(real(name), None, "{name}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_link_needs_an_absolute_worktree_without_control_characters() {
        let uri = "file:///work/example/a.txt";
        for wt in [
            "",
            "work/example",
            "../work/example",
            "/work/ex\nample",
            "/work/ex\0ample",
        ] {
            assert!(link_relative(uri, wt).is_err(), "{wt:?} was accepted");
        }
        assert_eq!(link_relative("file:///a.txt", "/").as_deref(), Ok("a.txt"));
    }

    #[test]
    fn classify_term_path_splits_inside_and_outside_and_detects_html() {
        let wt = "/work/example";
        assert_eq!(
            classify_term_path("/work/example/tmp/layout.html", wt, false),
            Some(TermPathCandidate::Inside {
                relative: "tmp/layout.html".into(),
                full: "/work/example/tmp/layout.html".into(),
                html: true,
            })
        );
        assert_eq!(
            classify_term_path("/work/example/tmp/OLD.HTM", "/work/example/", true),
            Some(TermPathCandidate::Inside {
                relative: "tmp/OLD.HTM".into(),
                full: "/work/example/tmp/OLD.HTM".into(),
                html: true,
            })
        );
        assert_eq!(
            classify_term_path("src/view.ts", wt, false),
            Some(TermPathCandidate::Inside {
                relative: "src/view.ts".into(),
                full: "/work/example/src/view.ts".into(),
                html: false,
            })
        );
        assert_eq!(
            classify_term_path("./tmp/page.htm", wt, true),
            Some(TermPathCandidate::Inside {
                relative: "tmp/page.htm".into(),
                full: "/work/example/tmp/page.htm".into(),
                html: true,
            })
        );
        assert_eq!(
            classify_term_path("/a.html", "/", false),
            Some(TermPathCandidate::Inside {
                relative: "a.html".into(),
                full: "/a.html".into(),
                html: true,
            })
        );
        assert_eq!(
            classify_term_path("/Users/me/notes/a.html", wt, false),
            Some(TermPathCandidate::Outside {
                full: "/Users/me/notes/a.html".into(),
                html: true,
            })
        );
        // Prefix trap: `/work/example2/...` is outside `/work/example`, never inside.
        assert_eq!(
            classify_term_path("/work/example2/a.txt", wt, false),
            Some(TermPathCandidate::Outside {
                full: "/work/example2/a.txt".into(),
                html: false,
            })
        );
        // Saved environment returns outside HTML candidates (.html/.htm) and ignores non-HTML outside paths (#1795).
        assert_eq!(
            classify_term_path("/Users/me/notes/a.html", wt, true),
            Some(TermPathCandidate::Outside {
                full: "/Users/me/notes/a.html".into(),
                html: true,
            })
        );
        assert_eq!(
            classify_term_path("/Users/me/notes/A.HTM", wt, true),
            Some(TermPathCandidate::Outside {
                full: "/Users/me/notes/A.HTM".into(),
                html: true,
            })
        );
        assert_eq!(classify_term_path("/work/example2/a.txt", wt, true), None);
        assert_eq!(classify_term_path("/Users/me/notes/.html", wt, true), None);
        assert_eq!(classify_term_path("/Users/me/notes/a.htmx", wt, true), None);
    }

    #[test]
    fn classify_term_path_rejects_invalid_paths_and_worktrees() {
        let wt = "/work/example";
        let long = format!("/work/example/{}", "a/".repeat(2100));
        let long_rel = "a/".repeat(2100);
        for bad in [
            "",
            "/",
            "/work/example",
            "/work/example/",
            "/work/example/dir/",
            "/work/example//a.txt",
            "/work/example/../secret.txt",
            "/work/example/./a.txt",
            "/etc/../passwd",
            ".",
            "..",
            "./",
            "./..",
            "./../secret.txt",
            "../secret.txt",
            "a/../b.txt",
            "a/./b.txt",
            "a//b.txt",
            "a/b/",
            "a\0b.txt",
            "a\nb.txt",
            "a\x1bb.txt",
            "a\x7fb.txt",
            "a\u{FFFD}b.txt",
            long.as_str(),
            long_rel.as_str(),
        ] {
            assert_eq!(
                classify_term_path(bad, wt, false),
                None,
                "{bad:?} was accepted (local)"
            );
            assert_eq!(
                classify_term_path(bad, wt, true),
                None,
                "{bad:?} was accepted (remote)"
            );
        }
        for bad_wt in [
            "",
            "work/example",
            "../work/example",
            "/work/ex\nample",
            "/work/ex\0ample",
        ] {
            assert_eq!(
                classify_term_path("a.txt", bad_wt, false),
                None,
                "{bad_wt:?} was accepted"
            );
        }
    }

    #[test]
    fn resolve_local_term_path_checks_existence_files_only_and_symlinks() {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-orca-term-path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let wt = dir.join("wt");
        let outside = dir.join("outside");
        std::fs::create_dir_all(wt.join("sub")).unwrap();
        std::fs::create_dir_all(wt.join("bundle.html")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(wt.join("sub/page.html"), "<h1>hi</h1>").unwrap();
        std::fs::write(wt.join("sub/code.rs"), "fn main() {}").unwrap();
        std::fs::write(outside.join("doc.html"), "<h1>out</h1>").unwrap();
        std::fs::write(outside.join("note.md"), "note").unwrap();
        std::fs::write(outside.join("run.command"), "#!/bin/sh").unwrap();
        std::os::unix::fs::symlink(outside.join("doc.html"), outside.join("alias.html")).unwrap();
        std::os::unix::fs::symlink(outside.join("run.command"), outside.join("fake.html")).unwrap();
        std::os::unix::fs::symlink(outside.join("missing.html"), outside.join("dangling.html"))
            .unwrap();
        let wt_str = wt.to_str().unwrap();
        let out_str = |name: &str| outside.join(name).to_str().unwrap().to_owned();

        // Existing files inside the worktree.
        assert_eq!(
            resolve_local_term_path(classify_term_path("sub/page.html", wt_str, false).unwrap()),
            Some(OrcaTermPath::Inside {
                path: "sub/page.html".into(),
                html: true,
            })
        );
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&format!("{wt_str}/sub/code.rs"), wt_str, false).unwrap()
            ),
            Some(OrcaTermPath::Inside {
                path: "sub/code.rs".into(),
                html: false,
            })
        );
        // Directories (including .html bundle) and missing files return None.
        assert_eq!(
            resolve_local_term_path(classify_term_path("sub", wt_str, false).unwrap()),
            None
        );
        assert_eq!(
            resolve_local_term_path(classify_term_path("bundle.html", wt_str, false).unwrap()),
            None
        );
        assert_eq!(
            resolve_local_term_path(classify_term_path("sub/missing.rs", wt_str, false).unwrap()),
            None
        );
        // Existing files outside the worktree on this machine.
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&out_str("doc.html"), wt_str, false).unwrap()
            ),
            Some(OrcaTermPath::Outside {
                path: out_str("doc.html"),
                html: true,
            })
        );
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&out_str("note.md"), wt_str, false).unwrap()
            ),
            Some(OrcaTermPath::Outside {
                path: out_str("note.md"),
                html: false,
            })
        );
        // Symlink to HTML outside is html: true; symlink to non-HTML named .html is html: false; dangling is None.
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&out_str("alias.html"), wt_str, false).unwrap()
            ),
            Some(OrcaTermPath::Outside {
                path: out_str("alias.html"),
                html: true,
            })
        );
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&out_str("fake.html"), wt_str, false).unwrap()
            ),
            Some(OrcaTermPath::Outside {
                path: out_str("fake.html"),
                html: false,
            })
        );
        assert_eq!(
            resolve_local_term_path(
                classify_term_path(&out_str("dangling.html"), wt_str, false).unwrap()
            ),
            None
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn remote_file_exists_interprets_files_stat_replies() {
        struct FakeStat {
            reply: Option<Result<Value, crate::orca_link::CallError>>,
            seen: Vec<(String, Value)>,
        }
        impl crate::orca_attach::Rpc for FakeStat {
            async fn call(
                &mut self,
                method: &str,
                params: Value,
            ) -> Result<Value, crate::orca_link::CallError> {
                self.seen.push((method.to_owned(), params));
                self.reply.take().expect("one reply")
            }
        }
        let err = |shown: &str, detail: &str| crate::orca_link::CallError {
            shown: shown.into(),
            detail: detail.into(),
        };

        let mut rpc = FakeStat {
            reply: Some(Ok(serde_json::json!({"size": 42}))),
            seen: Vec::new(),
        };
        assert_eq!(
            remote_file_exists(&mut rpc, "/work/a", "tmp/page.html").await,
            Ok(true)
        );
        assert_eq!(
            rpc.seen,
            [(
                "files.stat".to_owned(),
                serde_json::json!({"worktree": "path:/work/a", "relativePath": "tmp/page.html"})
            )]
        );

        for dir_reply in [
            serde_json::json!({"size": 0, "isDirectory": true}),
            serde_json::json!({"size": 0, "isFile": false}),
        ] {
            let mut rpc = FakeStat {
                reply: Some(Ok(dir_reply)),
                seen: Vec::new(),
            };
            assert_eq!(
                remote_file_exists(&mut rpc, "/work/a", "src").await,
                Ok(false)
            );
        }

        for missing in [
            "ENOENT: no such file",
            "EISDIR: illegal operation",
            "ENOTDIR: not a dir",
        ] {
            let mut rpc = FakeStat {
                reply: Some(Err(err("Orca がエラーを返しました", missing))),
                seen: Vec::new(),
            };
            assert_eq!(
                remote_file_exists(&mut rpc, "/work/a", "nope.txt").await,
                Ok(false)
            );
        }

        let mut rpc = FakeStat {
            reply: Some(Err(err("接続が切れました", "connection closed"))),
            seen: Vec::new(),
        };
        assert_eq!(
            remote_file_exists(&mut rpc, "/work/a", "a.txt").await,
            Err("接続が切れました".to_owned())
        );
    }

    #[test]
    fn classify_term_paths_caps_at_batch_limit_and_preserves_order() {
        let mut texts: Vec<String> = (0..MAX_TERM_PATH_BATCH + 2)
            .map(|i| format!("src/file_{i}.rs"))
            .collect();
        texts[1] = "../bad.rs".into();
        let classified = classify_term_paths(&texts, "/work/a", true);
        assert_eq!(classified.len(), MAX_TERM_PATH_BATCH + 2);
        assert!(matches!(
            &classified[0],
            Some(TermPathCandidate::Inside { relative, html: false, .. }) if relative == "src/file_0.rs"
        ));
        assert_eq!(classified[1], None);
        assert!(matches!(
            &classified[MAX_TERM_PATH_BATCH - 1],
            Some(TermPathCandidate::Inside { relative, html: false, .. }) if relative == &format!("src/file_{}.rs", MAX_TERM_PATH_BATCH - 1)
        ));
        assert_eq!(classified[MAX_TERM_PATH_BATCH], None);
        assert_eq!(classified[MAX_TERM_PATH_BATCH + 1], None);
    }

    #[tokio::test]
    async fn resolve_remote_term_paths_reuses_one_rpc_and_skips_non_inside() {
        struct BatchStat {
            replies: std::collections::VecDeque<Result<Value, crate::orca_link::CallError>>,
            seen: Vec<String>,
        }
        impl crate::orca_attach::Rpc for BatchStat {
            async fn call(
                &mut self,
                method: &str,
                params: Value,
            ) -> Result<Value, crate::orca_link::CallError> {
                assert_eq!(method, "files.stat");
                self.seen
                    .push(params["relativePath"].as_str().unwrap().to_owned());
                self.replies.pop_front().expect("queued reply")
            }
        }
        let texts = vec![
            "tmp/page.html".into(),
            "/etc/hosts".into(),
            "/Users/me/Desktop/report.html".into(),
            "src/missing.rs".into(),
            "src/main.rs".into(),
        ];
        let candidates = classify_term_paths(&texts, "/work/a", true);
        let mut rpc = BatchStat {
            replies: std::collections::VecDeque::from([
                Ok(serde_json::json!({"size": 10})),
                Err(crate::orca_link::CallError {
                    shown: "err".into(),
                    detail: "ENOENT: missing".into(),
                }),
                Ok(serde_json::json!({"size": 20})),
            ]),
            seen: Vec::new(),
        };
        let resolved = resolve_remote_term_paths(&mut rpc, "/work/a", candidates)
            .await
            .unwrap();
        assert_eq!(
            resolved,
            vec![
                Some(OrcaTermPath::Inside {
                    path: "tmp/page.html".into(),
                    html: true,
                }),
                None,
                Some(OrcaTermPath::Outside {
                    path: "/Users/me/Desktop/report.html".into(),
                    html: true,
                }),
                None,
                Some(OrcaTermPath::Inside {
                    path: "src/main.rs".into(),
                    html: false,
                }),
            ]
        );
        // Only the three inside candidates hit files.stat; `/etc/hosts` and the outside HTML were skipped.
        assert_eq!(
            rpc.seen,
            vec!["tmp/page.html", "src/missing.rs", "src/main.rs"]
        );
    }

    #[tokio::test]
    async fn orca_term_path_remote_skips_connection_when_no_inside_candidates() {
        assert_eq!(
            orca_term_path(vec![], "/work/a".into(), Some("Studio".into())).await,
            Ok(vec![])
        );
        assert_eq!(
            orca_term_path(
                vec![
                    "/etc/hosts".into(),
                    "../secret.txt".into(),
                    "/Users/me/Desktop/diagram.html".into(),
                    "/tmp/PAGE.HTM".into(),
                ],
                "/work/a".into(),
                Some("Studio".into()),
            )
            .await,
            Ok(vec![
                None,
                None,
                Some(OrcaTermPath::Outside {
                    path: "/Users/me/Desktop/diagram.html".into(),
                    html: true,
                }),
                Some(OrcaTermPath::Outside {
                    path: "/tmp/PAGE.HTM".into(),
                    html: true,
                }),
            ])
        );
    }

    #[test]
    fn a_row_has_the_names_the_time_and_the_terminal() {
        let rows = rows_of(&ps(&[agent("tabA:leaf1", "working")]), &terminals());
        assert_eq!(
            rows,
            [OrcaRow {
                agent: Some("claude".into()),
                group: OrcaGroup::Working,
                repo: "example".into(),
                branch: "feat/a".into(),
                line: "Write the docs".into(),
                conversation: None,
                latest: Some("Write the docs".into()),
                prompt_line: Some("Write the docs".into()),
                answer_line: None,
                subagents: 0,
                subagent_list: None,
                shell: None,
                at_ms: 2_000,
                handle: Some("term_1".into()),
                pane_key: Some("tabA:leaf1".into()),
                path: "/work/example".into(),
                status: OrcaStatus::Working,
                project_key: "repo1".into(),
                environment: None,
            }]
        );
    }

    #[test]
    fn only_agents_of_a_live_terminal_are_kept_and_a_dispatched_one_is_a_row() {
        // A dispatched child (a Dispatch's terminal, whose parent is the dispatching pane) has a row of its own.
        let mut child = agent("tabA:leaf1", "waiting");
        child["parentPaneKey"] = json!("tabA:leaf0");
        let mut dead = agent("tabB:leaf2", "working");
        dead["hasLivePty"] = json!(false);
        let mut unknown = agent("tabB:leaf2", "working");
        unknown.as_object_mut().unwrap().remove("hasLivePty");
        let kept = agent("tabB:leaf2", "working");
        let rows = rows_of(&ps(&[child, dead, unknown, kept]), &terminals());
        let handles: Vec<_> = rows.iter().map(|r| r.handle.as_deref()).collect();
        assert_eq!(handles.len(), 2);
        assert!(handles.contains(&Some("term_1")) && handles.contains(&Some("term_2")));
        assert!(rows
            .iter()
            .any(|r| r.group == OrcaGroup::Waiting && r.pane_key.as_deref() == Some("tabA:leaf1")));
    }

    #[test]
    fn the_state_decides_the_group() {
        for (state, group) in [
            ("working", OrcaGroup::Working),
            ("waiting", OrcaGroup::Waiting),
            ("blocked", OrcaGroup::Waiting),
            ("permission", OrcaGroup::Waiting),
            ("done", OrcaGroup::Done),
            ("something-new", OrcaGroup::Working),
            ("", OrcaGroup::Working),
        ] {
            let rows = rows_of(&ps(&[agent("tabA:leaf1", state)]), &terminals());
            assert_eq!(rows[0].group, group, "{state}");
        }
        let mut no_state = agent("tabA:leaf1", "working");
        no_state.as_object_mut().unwrap().remove("state");
        assert_eq!(
            rows_of(&ps(&[no_state]), &terminals())[0].group,
            OrcaGroup::Working
        );
    }

    #[test]
    fn the_time_is_the_state_start_for_a_live_agent_and_the_update_for_a_done_one() {
        for (state, at) in [
            ("working", 2_000),
            ("waiting", 2_000),
            ("blocked", 2_000),
            ("done", 3_000),
        ] {
            let rows = rows_of(&ps(&[agent("tabA:leaf1", state)]), &terminals());
            assert_eq!(rows[0].at_ms, at, "{state}");
        }
    }

    #[test]
    fn the_line_takes_the_conversation_then_the_prompt_the_task_and_the_terminal_title() {
        let mut a = agent("tabA:leaf1", "working");
        a["taskTitle"] = json!("Task\nsecond");
        a["conversationName"] = json!("Conversation\nsecond");
        a["lastAssistantMessage"] = json!("\nAnswer\nmore");
        assert_eq!(line_of(&a, Some("◑ Terminal title")), "Conversation");
        a["conversationName"] = json!(" ");
        assert_eq!(line_of(&a, Some("◑ Terminal title")), "Write the docs");
        a["prompt"] = json!("\n\n  \nfirst real line\nnext");
        assert_eq!(line_of(&a, None), "first real line");
        a["prompt"] = json!("  ");
        assert_eq!(line_of(&a, Some("◑ Terminal title")), "Task");
        a["taskTitle"] = json!(" ");
        assert_eq!(line_of(&a, Some("◑ Terminal title")), "Terminal title");
        // The last answer is the latest message of the row, never its line.
        assert_eq!(line_of(&a, None), "");
    }

    #[test]
    fn a_row_carries_the_first_line_of_the_conversation_name_as_its_own_field() {
        let mut a = agent("tabA:leaf1", "working");
        assert_eq!(
            rows_of(&ps(&[a.clone()]), &terminals())[0].conversation,
            None
        );
        a["conversationName"] = json!("impl-api-server\nsecond");
        let row = &rows_of(&ps(&[a.clone()]), &terminals())[0];
        assert_eq!(row.conversation.as_deref(), Some("impl-api-server"));
        assert_eq!(row.line, "impl-api-server");
        a["conversationName"] = json!(" \n ");
        assert_eq!(
            rows_of(&ps(&[a.clone()]), &terminals())[0].conversation,
            None
        );
        a["conversationName"] = json!("<system-reminder>x</system-reminder>");
        assert_eq!(rows_of(&ps(&[a]), &terminals())[0].conversation, None);
    }

    #[test]
    fn the_conversation_is_the_line_when_the_prompt_is_a_message_of_the_harness() {
        let mut a = agent("tabA:leaf1", "working");
        a["prompt"] = json!(
            "<event kind=\"repl-eval\" at=\"2026-11-15T08:41:48.666Z\">\n[late output from eval #1851]\n</event>"
        );
        assert_eq!(line_of(&a, None), "");
        a["conversationName"] = json!("Gmail返信エディター");
        assert_eq!(line_of(&a, None), "Gmail返信エディター");
        a["conversationName"] = json!("<b>Name</b>");
        assert_eq!(line_of(&a, None), "Name");
    }

    #[test]
    fn a_prompt_that_opens_with_pasted_data_is_no_line() {
        let mut a = agent("tabA:leaf1", "working");
        a["taskTitle"] = json!("Task");
        for prompt in [
            "{\"isAsync\":true,\"status\":\"async_launched\"}",
            "{ \"a\" : 1}",
            "<event kind=\"repl-eval\">\n{\"isAsync\":true}\n</event>",
            "{\n  \"isAsync\": true\n}",
            "[{\"a\":1}]",
            "[\n  {\n    \"a\": 1\n  }\n]",
            "[\"a\", \"b\"]",
            "<?xml version=\"1.0\"?><a/>",
            "<?XML\nversion",
            "<!DOCTYPE html>",
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), "Task", "{prompt}");
        }
        a["taskTitle"] = Value::Null;
        a["prompt"] = json!("{\"a\":1}");
        assert_eq!(line_of(&a, Some("◑ Terminal title")), "Terminal title");
        // Words that only look like it stay a line.
        for prompt in [
            "{not json",
            "{\"a\" 1}",
            "[late output]",
            "[1, 2]",
            "[\"a\"]",
            "<?xmlish",
            "<?xml",
            "<!doctypes x",
            "Fix {\"a\":1}",
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), prompt, "{prompt}");
        }
    }

    #[test]
    fn a_prompt_that_opens_with_a_js_value_is_no_line() {
        let mut a = agent("tabA:leaf1", "working");
        a["taskTitle"] = json!("Task");
        for prompt in [
            "{ a: { isAsync: true, status: 'async_launched', agentId: 'x' } }",
            "{a:1}",
            "{ _a : 1}",
            "{$a:1}",
            "{ a1_$: 1}",
            "{\n  a: 1\n}",
            "<event kind=\"repl-eval\">\n{ a: 1 }\n</event>",
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), "Task", "{prompt}");
        }
        // Words that only look like it stay a line.
        for prompt in [
            "{not json",
            "{ a b",
            "Fix {a:1}",
            "{ 1a: 1}",
            "{ é: 1}",
            "{ a",
            "{:1}",
            "{ a; 1}",
            "{}",
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), prompt, "{prompt}");
        }
    }

    #[test]
    fn a_message_of_the_harness_is_no_line_whatever_it_holds() {
        let mut a = agent("tabA:leaf1", "working");
        a.as_object_mut().unwrap().remove("taskTitle");
        // The shapes seen in the list of a real Orca (2026-11-16), and the elements the harness puts in a prompt.
        for prompt in [
            "<event kind=\"repl-eval\" at=\"2026-11-16T09:34:08.063Z\" eval=\"12\" status=\"settled\">\n<result>cr2: recent: [{\"conclusion\":\"SUCCESS\",\"name\":\"build\"}]</result>\n</event>",
            "<event kind=\"repl-eval\" status=\"settled\"> <result>st:  M apps/wonder-web/src/features/param/stor",
            "<event kind=\"repl-eval\" status=\"settled\"> <result>sb: #!/usr/bin/env python3 # 読み取り</result></event>",
            "<event kind=\"repl-eval\" at=\"2026-11-16T09:34:08.063Z\" eval=\"12\" ms=\"48\" status=",
            "<event",
            "<event>\n<log>[stderr] ⚠ 1 tool call(s) still running at scr</log>\n</event>",
            "<task-notification>\nBackground command finished\n</task-notification>",
            "<system-reminder>\nAs you answer\n</system-reminder>",
            "<local-command-stdout>Compacted</local-command-stdout>",
            "<event kind=\"x\"/>",
            "<event/><system-reminder>a</system-reminder>",
            "[stderr] ⚠ 1 tool call(s) still running at scr",
            "[stdout] done",
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), "", "{prompt}");
            assert_eq!(line_of(&a, Some("◑ Terminal title")), "Terminal title", "{prompt}");
            a["conversationName"] = json!("Conversation");
            assert_eq!(line_of(&a, Some("◑ Terminal title")), "Conversation", "{prompt}");
            a.as_object_mut().unwrap().remove("conversationName");
        }
    }

    #[test]
    fn the_text_the_owner_typed_stays_a_line_beside_a_message_of_the_harness() {
        let mut a = agent("tabA:leaf1", "working");
        for (prompt, line) in [
            (
                "Fix the list\n<system-reminder>x</system-reminder>",
                "Fix the list",
            ),
            ("<event kind=\"x\">r</event>\nFix the list", "Fix the list"),
            (
                "<system-reminder>a</system-reminder> Fix the list",
                "Fix the list",
            ),
            ("<event/>Fix the list", "Fix the list"),
            ("Fix the `<event>` element", "Fix the `<event>` element"),
            ("Fix <eventual> list", "Fix  list"),
            ("Fix the <log> view", "Fix the  view"),
            ("Fix the <result> and <log> view", "Fix the  and  view"),
            ("Fix the <event kind=\"x\"> view", "Fix the  view"),
            ("Fix the <log view", "Fix the <log view"),
            ("<log>\nFix the list", ""),
            ("  <log> Fix the list", ""),
            ("Fix the list\n<log>\nx", "Fix the list"),
            ("<events> list", "list"),
            ("Fix [stderr] output", "Fix [stderr] output"),
        ] {
            a["prompt"] = json!(prompt);
            assert_eq!(line_of(&a, None), line, "{prompt}");
        }
    }

    #[test]
    fn a_harness_element_is_found_in_the_text_that_is_read_only() {
        let long = format!("<event {}", "a=\"b\" ".repeat(LINE_READ_LIMIT));
        assert_eq!(first_text_line(&long), None);
        let late = format!("{}<event>x</event>Fix", " ".repeat(LINE_READ_LIMIT));
        assert_eq!(first_text_line(&late), None);
    }

    #[test]
    fn the_latest_message_is_never_data_or_a_message_of_the_harness() {
        let latest = |message: Value| {
            let mut a = agent("tabA:leaf1", "done");
            a["lastAssistantMessage"] = message;
            rows_of(&ps(&[a]), &terminals())[0].latest.clone()
        };
        for data in [
            "{\"attributes\":{\"created_at\":\"2026-11-16T09:34:08Z\",\"phase\":\"started\"},\"id\":1}",
            "{\n  \"attributes\": {}\n}",
            "[{\"conclusion\":\"SUCCESS\"}]",
            "{ a: { isAsync: true } }",
            "[stderr] ⚠ 1 tool call(s) still running at scr",
            "<event kind=\"repl-eval\"> <result>st:  M apps/",
            "<system-reminder>\nAs you answer\n</system-reminder>",
        ] {
            assert_eq!(latest(json!(data)), None, "{data}");
        }
        assert_eq!(
            latest(json!("確認しました。\n{\"a\":1}")).as_deref(),
            Some("確認しました。")
        );
        assert_eq!(
            latest(json!("<system-reminder>x</system-reminder>\n直しました")).as_deref(),
            Some("直しました")
        );
    }

    #[test]
    fn a_row_counts_the_subagents_that_work() {
        let count = |subagents: Value| {
            let mut a = agent("tabA:leaf1", "working");
            a["subagents"] = subagents;
            rows_of(&ps(&[a]), &terminals())[0].subagents
        };
        assert_eq!(count(json!([{"id": "a", "state": "working"}])), 1);
        assert_eq!(
            count(json!([
                {"id": "a", "state": "working", "agentType": "general-purpose"},
                {"id": "b", "state": "done"},
                {"id": "c", "state": "working"},
                {"id": "d"},
                {"id": "e", "state": 1},
            ])),
            2
        );
        assert_eq!(count(json!([{"state": "done"}])), 0);
        assert_eq!(count(json!([])), 0);
        assert_eq!(count(json!([null, 3, "working", ["working"]])), 0);
        for malformed in [
            json!("working"),
            json!({"state": "working"}),
            json!(2),
            Value::Null,
        ] {
            assert_eq!(count(malformed.clone()), 0, "{malformed}");
        }
        let bare = agent("tabA:leaf1", "working");
        assert_eq!(rows_of(&ps(&[bare]), &terminals())[0].subagents, 0);
    }

    #[test]
    fn a_row_names_the_subagents_that_work_and_what_they_do() {
        let list = |subagents: Value| {
            let mut a = agent("tabA:leaf1", "working");
            a["subagents"] = subagents;
            let row = rows_of(&ps(&[a]), &terminals()).remove(0);
            (row.subagents, row.subagent_list)
        };
        let sub = |name: &str, task: Option<&str>| OrcaSubagent {
            name: name.into(),
            task: task.map(Into::into),
        };
        // The name is `agentType` and the task is `description`, in the order Orca lists them; one that is not at work is left out.
        assert_eq!(
            list(json!([
                {"id": "a", "state": "working", "agentType": "code-implementer", "description": "Run aggregate CI on cleanup branch"},
                {"id": "b", "state": "done", "agentType": "ci-verifier", "description": "finished"},
                {"id": "c", "state": "working", "agentType": "code-verifier"},
            ])),
            (
                2,
                Some(vec![
                    sub(
                        "code-implementer",
                        Some("Run aggregate CI on cleanup branch")
                    ),
                    sub("code-verifier", None),
                ])
            )
        );
        // A name or a task Orca did not give (or gave blank, or of another type): the name is empty, the task is none, and the subagent still counts.
        for given in [
            json!({"state": "working"}),
            json!({"state": "working", "agentType": "", "description": "  "}),
            json!({"state": "working", "agentType": 3, "description": ["x"]}),
            json!({"state": "working", "agentType": null, "description": null}),
        ] {
            assert_eq!(
                list(json!([given.clone()])),
                (1, Some(vec![sub("", None)])),
                "{given}"
            );
        }
        // The first line that has text, its control characters replaced by spaces, cut to LINE_LIMIT characters: it is text from outside, shown as text.
        let (_, named) = list(json!([{
            "state": "working",
            "agentType": "\n  code\treviewer\u{1b}[0m \n second",
            "description": "\n<b>Fix</b> the \"parser\"\u{7}\nsecond line",
        }]));
        let named = named.unwrap();
        assert_eq!(named[0].name, "code reviewer [0m");
        assert_eq!(named[0].task.as_deref(), Some("<b>Fix</b> the \"parser\""));
        let long = list(json!([{"state": "working", "agentType": "あ".repeat(LINE_LIMIT + 50), "description": "い".repeat(LINE_LIMIT + 50)}])).1.unwrap();
        assert_eq!(long[0].name.chars().count(), LINE_LIMIT);
        assert_eq!(long[0].task.as_ref().unwrap().chars().count(), LINE_LIMIT);
        // None at work, none listed.
        for none in [
            json!([]),
            json!([{"state": "done", "agentType": "x"}]),
            json!([null, 3, "working", ["working"]]),
            json!("working"),
            Value::Null,
        ] {
            assert_eq!(list(none.clone()), (0, None), "{none}");
        }
        let bare = agent("tabA:leaf1", "working");
        assert_eq!(rows_of(&ps(&[bare]), &terminals())[0].subagent_list, None);
    }

    #[test]
    fn a_row_runs_a_shell_only_while_its_last_tool_is_bash_and_the_main_agent_works() {
        let shell = |tool: Value, input: Value, main: Value| {
            let mut a = agent("tabA:leaf1", "working");
            a["toolName"] = tool;
            a["toolInput"] = input;
            a["mainAgent"] = main;
            rows_of(&ps(&[a]), &terminals())[0].shell.clone()
        };
        let working = json!({"state": "working", "stateStartedAt": 1});
        assert_eq!(
            shell(json!("Bash"), json!("cargo test"), working.clone()).as_deref(),
            Some("cargo test")
        );
        // The last Bash stays while only the subagents work, and when the main agent's state is not known.
        for main in [
            json!({"state": "done"}),
            json!({"state": "waiting"}),
            json!({}),
            Value::Null,
        ] {
            assert_eq!(
                shell(json!("Bash"), json!("ls"), main.clone()),
                None,
                "{main}"
            );
        }
        // Another tool, a name that only starts like Bash, or none.
        for tool in [
            json!("Read"),
            json!("Agent"),
            json!("bash"),
            json!("Bash "),
            json!(1),
            Value::Null,
        ] {
            assert_eq!(
                shell(tool.clone(), json!("ls"), working.clone()),
                None,
                "{tool}"
            );
        }
        // A command Orca did not give still shows the shell, with no command.
        for input in [
            Value::Null,
            json!(""),
            json!("  \n "),
            json!(3),
            json!({"description": "x"}),
        ] {
            assert_eq!(
                shell(json!("Bash"), input.clone(), working.clone()).as_deref(),
                Some(""),
                "{input}"
            );
        }
        // An object with a command is read as its command.
        assert_eq!(
            shell(
                json!("Bash"),
                json!({"command": "git status", "description": "x"}),
                working.clone()
            )
            .as_deref(),
            Some("git status")
        );
        // The first line that has text, its control characters replaced by spaces, cut to LINE_LIMIT characters.
        assert_eq!(
            shell(
                json!("Bash"),
                json!("\n  npm run\tbuild\u{1b}[0m \\\n  --watch"),
                working.clone()
            )
            .as_deref(),
            Some("npm run build [0m \\")
        );
        let long = shell(json!("Bash"), json!("あ".repeat(LINE_LIMIT + 50)), working).unwrap();
        assert_eq!(long.chars().count(), LINE_LIMIT);
        // An agent with no tool at all has none.
        let bare = agent("tabA:leaf1", "working");
        assert_eq!(rows_of(&ps(&[bare]), &terminals())[0].shell, None);
    }

    #[test]
    fn a_line_from_outside_loses_its_hidden_characters() {
        assert_eq!(
            plain_line("a\u{200b}b\u{202e}c\u{2066}d\u{2069}e\u{2060}f\u{feff}g\u{e0041}h\u{7}i"),
            "abcdefgh i"
        );
        assert_eq!(plain_line("\u{200b}\u{202e}"), "");
    }

    #[test]
    fn xml_tags_are_taken_off_a_line_and_their_text_stays() {
        for (line, text) in [
            (
                r#"<event kind="repl-eval" at="2026-11-15T08:41:48.666Z">"#,
                "",
            ),
            (
                "<system-reminder>Fix the list</system-reminder>",
                "Fix the list",
            ),
            ("<task-notification>", ""),
            ("</task-notification>", ""),
            ("<br/>", ""),
            ("<br />done", "done"),
            (r#"<a title="x > y">text</a>"#, "text"),
            (r#"<a title='x > y'>text</a>"#, "text"),
            ("Fix <b>the</b> list", "Fix the list"),
            ("plain text", "plain text"),
            ("Vec<String> and Option<u8>", "Vec<String> and Option<u8>"),
            ("1 < 2 and 3 > 2", "1 < 2 and 3 > 2"),
            ("a <b and c", "a <b and c"),
            (r#"<a title="open>text"#, r#"<a title="open>text"#),
            ("<1> <@x> <>", "<1> <@x> <>"),
            ("<<b>>", "<>"),
            (
                "日本語<command-name>/review</command-name>",
                "日本語/review",
            ),
            (
                "<https://github.com/o/r/issues/682> を見て",
                "<https://github.com/o/r/issues/682> を見て",
            ),
            ("<mailto:a@b.c> へ", "<mailto:a@b.c> へ"),
            ("Fix the `<div>` layout", "Fix the `<div>` layout"),
            ("`<b>` and <b>bold</b>", "`<b>` and bold"),
            ("a `<b> and <i>x</i>", "a ` and x"),
            ("<a>`</a>`<b>", "`</a>`"),
        ] {
            assert_eq!(without_tags(line), text, "{line}");
        }
    }

    #[test]
    fn a_line_is_read_only_up_to_a_limit_before_its_tags_are_taken_off() {
        let long = format!("{}end", "<a ".repeat(LINE_READ_LIMIT));
        assert_eq!(first_text_line(&long).unwrap().chars().count(), LINE_LIMIT);
        let tag_then_text = format!("<a>{}", "x".repeat(LINE_READ_LIMIT * 2));
        assert_eq!(
            first_text_line(&tag_then_text).unwrap(),
            "x".repeat(LINE_LIMIT)
        );
    }

    #[test]
    fn the_first_text_line_skips_lines_that_are_only_tags() {
        let wrapped = "<section kind=\"x\">\nFix the list\n</section>";
        assert_eq!(first_text_line(wrapped).as_deref(), Some("Fix the list"));
        let notice = "<note>\nBackground command finished\n</note>";
        assert_eq!(
            first_text_line(notice).as_deref(),
            Some("Background command finished")
        );
        let reminder = "<system-reminder>\n  As you answer\nmore\n</system-reminder>";
        assert_eq!(first_text_line(reminder), None);
        assert_eq!(first_text_line("\n  plain\nnext").as_deref(), Some("plain"));
        assert_eq!(first_text_line("<a>\n<b/>\n</a>"), None);
        assert_eq!(first_text_line("  \n"), None);
        let long = format!("<a>{}</a>", "あ".repeat(LINE_LIMIT + 5));
        assert_eq!(first_text_line(&long).unwrap().chars().count(), LINE_LIMIT);
    }

    #[test]
    fn the_line_shows_the_text_inside_the_tags_and_moves_on_when_there_is_none() {
        let mut a = agent("tabA:leaf1", "working");
        a["prompt"] = json!(
            "<event kind=\"repl-eval\" at=\"2026-11-15T08:41:48.666Z\">\nresult\n</event>\nFix the list"
        );
        assert_eq!(line_of(&a, None), "Fix the list");
        a["prompt"] = json!("<system-reminder>\n</system-reminder>");
        a["taskTitle"] = json!("<b>Task done</b>");
        assert_eq!(line_of(&a, None), "Task done");
        a["taskTitle"] = json!("<a/>");
        a["conversationName"] = json!("<b>\n</b>");
        assert_eq!(
            line_of(&a, Some("◑ <d>Terminal title</d>")),
            "Terminal title"
        );
        assert_eq!(line_of(&a, Some("◑ <d/>")), "");
        a["prompt"] = json!("plain prompt");
        assert_eq!(line_of(&a, None), "plain prompt");
    }

    #[test]
    fn a_status_mark_and_its_space_are_taken_off_the_front_of_a_terminal_title() {
        for (title, line) in [
            ("◑ 題名", "題名"),
            ("✳ Claude Code", "Claude Code"),
            ("⠂ Fix the list", "Fix the list"),
            ("◑  two spaces", "two spaces"),
            ("題名", "題名"),
            ("Plain title", "Plain title"),
            ("1 first", "1 first"),
            ("「括弧」 題名", "「括弧」 題名"),
            ("◑題名", "◑題名"),
            ("◑ ◑ twice", "◑ twice"),
            ("◑", "◑"),
            ("", ""),
        ] {
            assert_eq!(without_status_mark(title), line, "{title}");
        }
    }

    #[test]
    fn the_line_falls_back_to_the_title_of_the_terminal_of_the_pane() {
        let mut a = agent("tabA:leaf1", "done");
        let obj = a.as_object_mut().unwrap();
        obj.remove("prompt");
        let titled = |title: &str| {
            json!({"terminals": [
                {"handle": "term_1", "tabId": "tabA", "leafId": "leaf1", "title": title},
                {"handle": "term_2", "tabId": "tabB", "leafId": "leaf2", "title": "◑ other pane"},
            ]})
        };
        let line = |a: &Value, terminals: &Value| {
            rows_of(&ps(std::slice::from_ref(a)), terminals)[0]
                .line
                .clone()
        };
        assert_eq!(
            line(&a, &titled("◑ Terminal title\nsecond")),
            "Terminal title"
        );
        assert_eq!(line(&a, &titled("Terminal title")), "Terminal title");
        assert_eq!(line(&a, &titled("  ")), "");
        assert_eq!(line(&a, &terminals()), "");
        assert_eq!(line(&a, &json!({"terminals": []})), "");
        a["lastAssistantMessage"] = json!("Answer");
        assert_eq!(line(&a, &titled("◑ Terminal title")), "Terminal title");
        assert_eq!(line(&a, &terminals()), "");
        a["prompt"] = json!("Prompt");
        assert_eq!(line(&a, &titled("◑ Terminal title")), "Prompt");
    }

    #[test]
    fn the_line_of_an_orphaned_terminal_pane_falls_back_to_its_title() {
        let mut a = agent("tabA:leaf1", "done");
        a.as_object_mut().unwrap().remove("prompt");
        let terminals = json!({"terminals": [{
            "handle": "term_9", "orphaned": true, "agentIdentity": "claude",
            "recordedPaneKey": "tabA:leaf1", "title": "✳ Orphan title",
        }]});
        assert_eq!(rows_of(&ps(&[a]), &terminals)[0].line, "Orphan title");
    }

    #[test]
    fn the_line_is_the_same_whatever_the_state_and_names_no_tool() {
        let mut a = agent("tabA:leaf1", "working");
        a["toolName"] = json!("Bash");
        a["lastAssistantMessage"] = json!("Old answer");
        for state in ["working", "waiting", "blocked", "done"] {
            a["state"] = json!(state);
            let rows = rows_of(&ps(&[a.clone()]), &terminals());
            assert_eq!(rows[0].line, "Write the docs", "{state}");
        }
    }

    #[test]
    fn the_latest_message_of_a_finished_turn_is_the_answer() {
        let latest = |message: Value| {
            let mut a = agent("tabA:leaf1", "done");
            a["lastAssistantMessage"] = message;
            rows_of(&ps(&[a]), &terminals())[0].latest.clone()
        };
        assert_eq!(
            latest(json!("<c>\n  Answer\nmore")).as_deref(),
            Some("Answer")
        );
        assert_eq!(latest(json!("\n\nOne line")).as_deref(), Some("One line"));
        // An answer with no text leaves the row to its line: the older prompt is not the latest message.
        assert_eq!(latest(json!("<c/>\n \n")), None);
        assert_eq!(latest(json!("  ")), None);
        assert_eq!(latest(Value::Null), None);
        assert_eq!(
            latest(json!("あ".repeat(LINE_LIMIT + 50)))
                .unwrap()
                .chars()
                .count(),
            LINE_LIMIT
        );
        // Of a done agent with no answer there is no latest message.
        let bare = agent("tabA:leaf1", "done");
        assert_eq!(rows_of(&ps(&[bare]), &terminals())[0].latest, None);
    }

    #[test]
    fn the_latest_message_of_a_running_agent_is_its_prompt_until_its_main_agent_is_done() {
        let latest = |state: &str, started: i64, main: Value| {
            let mut a = agent("tabA:leaf1", state);
            a["stateStartedAt"] = json!(started);
            a["lastAssistantMessage"] = json!("Answer");
            if !main.is_null() {
                a["mainAgent"] = main;
            }
            rows_of(&ps(&[a]), &terminals())[0].latest.clone()
        };
        let main = |state: &str, at: i64| json!({"state": state, "stateStartedAt": at});
        // A new turn began: the answer is of the turn before, and a main agent that ended before it is not the answer of this one.
        assert_eq!(
            latest("working", 2_000, Value::Null).as_deref(),
            Some("Write the docs")
        );
        assert_eq!(
            latest("working", 2_000, main("done", 1_500)).as_deref(),
            Some("Write the docs")
        );
        assert_eq!(
            latest("working", 2_000, main("working", 2_500)).as_deref(),
            Some("Write the docs")
        );
        assert_eq!(
            latest("waiting", 2_000, Value::Null).as_deref(),
            Some("Write the docs")
        );
        // The main agent ended its turn after the prompt and subagents still work: the answer came after it (the row of #806).
        assert_eq!(
            latest("working", 2_000, main("done", 2_500)).as_deref(),
            Some("Answer")
        );
        assert_eq!(
            latest("working", 2_000, main("done", 2_000)).as_deref(),
            Some("Answer")
        );
        // A time that is missing proves nothing.
        assert_eq!(
            latest("working", 0, main("done", 0)).as_deref(),
            Some("Write the docs")
        );
        assert_eq!(
            latest("working", 2_000, json!({"state": "done"})).as_deref(),
            Some("Write the docs")
        );
        // A finished turn ends with its answer, whatever the main agent says.
        assert_eq!(
            latest("done", 2_000, Value::Null).as_deref(),
            Some("Answer")
        );
    }

    #[test]
    fn the_prompt_and_the_answer_are_two_lines_whichever_is_newer() {
        let lines = |state: &str, prompt: Value, answer: Value| {
            let mut a = agent("tabA:leaf1", state);
            a["prompt"] = prompt;
            a["lastAssistantMessage"] = answer;
            let row = rows_of(&ps(&[a]), &terminals()).remove(0);
            (row.prompt_line, row.answer_line)
        };
        let some = |p: &str, a: &str| (Some(p.to_owned()), Some(a.to_owned()));
        // Both are given at once, in a turn in progress and in a finished one.
        assert_eq!(
            lines(
                "working",
                json!("Question\nmore"),
                json!("<c>\n  Answer\nmore")
            ),
            some("Question", "Answer")
        );
        assert_eq!(
            lines("done", json!("Question"), json!("Answer")),
            some("Question", "Answer")
        );
        // Each is read as `first_text_line` says: a message of the harness, data and the output of a process are no line, and the other is kept.
        assert_eq!(
            lines(
                "done",
                json!("<event kind=\"repl-eval\">\nx\n</event>"),
                json!("{\"a\":1}")
            ),
            (None, None)
        );
        assert_eq!(
            lines("done", json!("[stderr] x"), json!("Answer")),
            (None, Some("Answer".to_owned()))
        );
        assert_eq!(
            lines("working", json!("Question"), json!("  ")),
            (Some("Question".to_owned()), None)
        );
        assert_eq!(lines("working", Value::Null, Value::Null), (None, None));
        // Each is cut to the limit.
        let (prompt, answer) = lines(
            "done",
            json!("あ".repeat(LINE_LIMIT + 50)),
            json!("い".repeat(LINE_LIMIT + 50)),
        );
        assert_eq!(prompt.unwrap().chars().count(), LINE_LIMIT);
        assert_eq!(answer.unwrap().chars().count(), LINE_LIMIT);
    }

    #[test]
    fn the_latest_message_of_an_agent_that_has_no_prompt_is_its_answer_and_the_other_way_round() {
        let mut a = agent("tabA:leaf1", "done");
        a["lastAssistantMessage"] = json!("Answer");
        a.as_object_mut().unwrap().remove("prompt");
        assert_eq!(
            rows_of(&ps(&[a]), &terminals())[0].latest.as_deref(),
            Some("Answer")
        );
        // A running agent with a prompt that is a message of the harness: no latest message, the row keeps its line.
        let mut b = agent("tabA:leaf1", "working");
        b["prompt"] = json!("<event kind=\"repl-eval\">\nx\n</event>");
        b["conversationName"] = json!("Name");
        let row = &rows_of(&ps(&[b]), &terminals())[0];
        assert_eq!(row.latest, None);
        assert_eq!(row.line, "Name");
    }

    #[test]
    fn a_long_line_is_cut() {
        let mut a = agent("tabA:leaf1", "working");
        a["prompt"] = json!("あ".repeat(LINE_LIMIT + 50));
        assert_eq!(line_of(&a, None).chars().count(), LINE_LIMIT);
    }

    #[test]
    fn rows_are_newest_first_across_groups() {
        let mut old = agent("tabA:leaf1", "done");
        old["updatedAt"] = json!(1_000);
        let mut new = agent("tabB:leaf2", "working");
        new["updatedAt"] = json!(9_000);
        let mut middle = agent("tabX:leafX", "waiting");
        middle["updatedAt"] = json!(5_000);
        let rows = rows_of(&ps(&[old, new, middle]), &terminals());
        let groups: Vec<_> = rows.iter().map(|r| r.group).collect();
        assert_eq!(
            groups,
            [OrcaGroup::Working, OrcaGroup::Waiting, OrcaGroup::Done]
        );
    }

    #[test]
    fn an_orphaned_terminal_is_found_by_the_pane_it_recorded() {
        let orphan = |handle: &str, pane: Option<&str>| {
            let mut t = json!({"handle": handle, "tabId": "pty:p", "leafId": "pty:p", "orphaned": true, "agentIdentity": "claude"});
            if let Some(pane) = pane {
                t["recordedPaneKey"] = json!(pane);
            }
            t
        };
        let handle_of = |list: Value| {
            rows_of(
                &ps(&[agent("tabA:leaf1", "working")]),
                &json!({"terminals": list}),
            )[0]
            .handle
            .clone()
        };
        assert_eq!(
            handle_of(json!([orphan("term_o", Some("tabA:leaf1"))])).as_deref(),
            Some("term_o")
        );
        // A live terminal of the pane comes first, wherever it is in the list.
        assert_eq!(
            handle_of(json!([
                orphan("term_o", Some("tabA:leaf1")),
                {"handle": "term_1", "tabId": "tabA", "leafId": "leaf1"},
            ]))
            .as_deref(),
            Some("term_1")
        );
        // An orphan of another pane, or one that recorded none, is not this agent's.
        assert_eq!(
            handle_of(json!([orphan("term_o", Some("tabZ:leafZ"))])),
            None
        );
        assert_eq!(handle_of(json!([orphan("term_o", None)])), None);
        // One that Orca does not say is Claude's may be a shell.
        let mut shell = orphan("term_o", Some("tabA:leaf1"));
        shell["agentIdentity"] = Value::Null;
        assert_eq!(handle_of(json!([shell])), None);
        // Two of the same pane cannot be told apart.
        assert_eq!(
            handle_of(json!([
                orphan("term_o", Some("tabA:leaf1")),
                orphan("term_p", Some("tabA:leaf1")),
            ])),
            None
        );
    }

    #[test]
    fn an_agent_without_a_matching_terminal_has_no_handle() {
        let rows = rows_of(
            &ps(&[
                agent("tabZ:leafZ", "working"),
                json!({"parentPaneKey": null, "hasLivePty": true, "state": "working", "agentType": "claude"}),
            ]),
            &terminals(),
        );
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r.handle.is_none()));
        // Terminals with missing ids are skipped, not an error.
        let broken =
            json!({"terminals": [{"handle": "term_1"}, {"tabId": "tabA", "leafId": "leaf1"}, 7]});
        assert!(rows_of(&ps(&[agent("tabA:leaf1", "working")]), &broken)[0]
            .handle
            .is_none());
    }

    #[test]
    fn missing_or_odd_fields_are_tolerated() {
        for doc in [
            Value::Null,
            json!({}),
            json!({"worktrees": null}),
            json!({"worktrees": [null, 3, {"agents": "x"}, {"agents": [null, 5]}]}),
        ] {
            assert!(rows_of(&doc, &Value::Null).is_empty(), "{doc}");
            assert!(worktrees_of(&doc).is_empty(), "{doc}");
        }
        let bare = json!({"worktrees": [{"agents": [{
            "parentPaneKey": null, "hasLivePty": true,
            "updatedAt": "soon", "stateStartedAt": null, "agentType": "claude",
        }]}]});
        let rows = rows_of(&bare, &terminals());
        assert_eq!(
            rows,
            [OrcaRow {
                agent: Some("claude".into()),
                group: OrcaGroup::Working,
                repo: String::new(),
                branch: String::new(),
                line: String::new(),
                conversation: None,
                latest: None,
                prompt_line: None,
                answer_line: None,
                subagents: 0,
                subagent_list: None,
                shell: None,
                at_ms: 0,
                handle: None,
                pane_key: None,
                path: String::new(),
                status: OrcaStatus::Working,
                project_key: String::new(),
                environment: None,
            }]
        );
    }

    #[test]
    fn every_top_level_agent_of_a_live_terminal_is_a_row_with_its_kind() {
        let mut codex = agent("tabA:leaf1", "working");
        codex["agentType"] = json!("codex");
        let mut antigravity = agent("tabB:leaf2", "working");
        antigravity["agentType"] = json!("antigravity");
        let mut unknown = agent("tabC:leaf3", "working");
        unknown.as_object_mut().unwrap().remove("agentType");
        let mut typed = agent("tabD:leaf4", "working");
        typed["agentType"] = json!(4);
        let mut blank = agent("tabE:leaf5", "working");
        blank["agentType"] = json!(" ");
        let rows = rows_of(
            &ps(&[
                agent("tabF:leaf6", "working"),
                codex,
                antigravity,
                unknown,
                typed,
                blank,
            ]),
            &terminals(),
        );
        let kinds: Vec<_> = rows.iter().map(|r| r.agent.as_deref()).collect();
        assert_eq!(
            kinds,
            [
                Some("claude"),
                Some("codex"),
                Some("antigravity"),
                None,
                None,
                None
            ]
        );
        // An agent with no live pty is no row, whatever the kind; a dispatched one is a row.
        let mut child = agent("tabA:leaf1", "working");
        child["agentType"] = json!("codex");
        child["parentPaneKey"] = json!("tabA:leaf0");
        let mut dead = agent("tabB:leaf2", "working");
        dead["agentType"] = json!("antigravity");
        dead["hasLivePty"] = json!(false);
        let rows = rows_of(&ps(&[child, dead]), &terminals());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].agent.as_deref(), Some("codex"));
    }

    #[test]
    fn an_agent_that_is_not_claude_holds_the_terminal_of_its_pane() {
        let mut codex = agent("tabA:leaf1", "waiting");
        codex["agentType"] = json!("codex");
        let doc = ps(&[codex]);
        let terms = terminals();
        let rows = rows_of(&doc, &terms);
        assert_eq!(rows[0].handle.as_deref(), Some("term_1"));
        assert_eq!(rows[0].group, OrcaGroup::Waiting);
        // The terminal that a row holds is not a plain one.
        let plain = plain_terminals_of(
            &doc,
            &json!({"terminals": [
                {"handle": "term_1", "tabId": "tabA", "leafId": "leaf1", "worktreePath": "/work/example"},
            ]}),
            &rows,
        );
        assert!(plain.is_empty());
    }

    #[test]
    fn a_row_carries_the_pane_and_the_worktree_path_even_without_a_terminal() {
        let rows = rows_of(&ps(&[agent("tabZ:leafZ", "working")]), &terminals());
        assert_eq!(rows[0].handle, None);
        assert_eq!(rows[0].pane_key.as_deref(), Some("tabZ:leafZ"));
        assert_eq!(rows[0].path, "/work/example");
    }

    #[test]
    fn every_worktree_with_a_path_is_a_launch_target() {
        let doc = json!({"worktrees": [
            {"path": "/work/a", "repo": "a", "repoId": "repo-a", "displayName": "main", "branch": "refs/heads/main", "isMainWorktree": true, "agents": []},
            {"repo": "no-path", "displayName": "x"},
            {"path": "/work/b", "repo": "b", "branch": ""},
            {"path": "/ssh/c", "repo": "c", "repoId": "repo-c", "hostId": "box", "displayName": "dev", "branch": "refs/heads/feat/dev"},
            {"path": "/work/d", "repo": "d", "displayName": "fix-login", "branch": "refs/heads/feat/x"},
            {"path": "/work/e", "repo": "e", "displayName": "e", "branch": "HEAD"},
        ]});
        // Each carries the key of its project (A-16): the repository on this machine, `ssh:{hostId}` on a host, empty when a repository has no id.
        assert_eq!(
            worktrees_of(&doc),
            [
                OrcaWorktree {
                    path: "/work/a".into(),
                    repo: "a".into(),
                    branch: "main".into(),
                    git_branch: "main".into(),
                    project_key: "repo-a".into(),
                    is_main: true,
                    status: OrcaStatus::Idle,
                    archived: false,
                    environment: None,
                },
                OrcaWorktree {
                    path: "/work/b".into(),
                    repo: "b".into(),
                    branch: String::new(),
                    git_branch: String::new(),
                    project_key: String::new(),
                    is_main: false,
                    status: OrcaStatus::Idle,
                    archived: false,
                    environment: None,
                },
                OrcaWorktree {
                    path: "/ssh/c".into(),
                    repo: "c".into(),
                    branch: "dev".into(),
                    git_branch: "feat/dev".into(),
                    project_key: "ssh:box".into(),
                    is_main: false,
                    status: OrcaStatus::Idle,
                    archived: false,
                    environment: None,
                },
                // A worktree made with a name keeps it as `displayName`, so the git branch is read from `branch`.
                OrcaWorktree {
                    path: "/work/d".into(),
                    repo: "d".into(),
                    branch: "fix-login".into(),
                    git_branch: "feat/x".into(),
                    project_key: String::new(),
                    is_main: false,
                    status: OrcaStatus::Idle,
                    archived: false,
                    environment: None,
                },
                // A `branch` that is not `refs/heads/...` is not a local branch.
                OrcaWorktree {
                    path: "/work/e".into(),
                    repo: "e".into(),
                    branch: "e".into(),
                    git_branch: String::new(),
                    project_key: String::new(),
                    is_main: false,
                    status: OrcaStatus::Idle,
                    archived: false,
                    environment: None,
                },
            ]
        );
    }

    #[test]
    fn the_output_gives_its_result_or_the_error_message() {
        let ok = r#"{"ok": true, "result": {"a": 1}}"#;
        assert_eq!(parse_output(ok).unwrap(), json!({"a": 1}));
        assert_eq!(parse_output(r#"{"ok": true}"#).unwrap(), Value::Null);
        let err = r#"{"ok": false, "error": {"code": "not_found", "message": "No such terminal"}}"#;
        assert_eq!(parse_output(err).unwrap_err(), "No such terminal");
        let code_only = r#"{"ok": false, "error": {"code": "runtime_unavailable"}}"#;
        assert_eq!(parse_output(code_only).unwrap_err(), "runtime_unavailable");
        assert_eq!(
            parse_output(r#"{"ok": false}"#).unwrap_err(),
            "Orca の操作に失敗しました"
        );
        assert_eq!(
            parse_output(r#"{"result": {}}"#).unwrap_err(),
            "Orca の操作に失敗しました"
        );
        assert_eq!(
            parse_output("not json").unwrap_err(),
            "Orca の出力を読めません"
        );
        assert!(parse_output(" \n")
            .unwrap_err()
            .contains("応答がありません"));
    }

    #[test]
    fn the_cli_is_looked_for_at_absolute_places() {
        let places = locations();
        assert_eq!(places.len(), 2);
        assert!(places.iter().all(|p| p.is_absolute()));
    }

    #[test]
    fn text_must_be_filled_and_within_the_limit() {
        assert!(check_text("hello").is_ok());
        assert!(check_text(&"あ".repeat(TEXT_LIMIT)).is_ok());
        assert!(check_text("").is_err());
        assert!(check_text(" \n\t").is_err());
        // Characters are counted, not bytes.
        assert!(check_text(&"あ".repeat(TEXT_LIMIT + 1))
            .unwrap_err()
            .contains("100000"));
    }

    #[test]
    fn a_handle_is_term_and_an_id() {
        assert!(check_handle("term_1b7c4be1-bb60-4450-9d19-26885731499f").is_ok());
        assert!(check_handle("term_a_B-9").is_ok());
        for bad in [
            "", "term_", "terminal", "1b7c", "--json", "term_a b", "term_a=b", "term_a;b",
            "term_é", "xterm_1",
        ] {
            assert!(check_handle(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_pane_key_has_only_the_characters_of_an_id() {
        for ok in ["tabA:leaf1", "a1b2c3d4-e5f6-7890:leaf_2", &"a".repeat(256)] {
            assert!(check_pane_key(ok).is_ok(), "{ok}");
        }
        for bad in ["", "a b", "a;b", "a/b", "--x y", "é", &"a".repeat(257)] {
            assert!(check_pane_key(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_worktree_path_is_absolute() {
        assert!(check_path("/Users/example/work").is_ok());
        for bad in ["", "work", "./work", "--json", "~/work"] {
            assert!(check_path(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_host_of_a_worktree_is_the_host_id_orca_names() {
        let host_id_of = |ps: &Value, path: &str| confirmed_of(ps, path).map(|c| c.0);
        let ps = json!({"worktrees": [
            {"path": "/work/a", "hostId": "local"},
            {"path": "/work/b", "hostId": "ssh:lab"},
            {"path": "/work/c"},
            {"path": "/work/d", "hostId": "  "},
        ]});
        assert_eq!(host_id_of(&ps, "/work/a").as_deref(), Some("local"));
        assert_eq!(host_id_of(&ps, "/work/b").as_deref(), Some("ssh:lab"));
        // No `hostId` is not taken for this machine here: the upload fails.
        for none in ["/work/c", "/work/d", "/work/x", ""] {
            assert_eq!(host_id_of(&ps, none), None, "{none}");
        }
        assert_eq!(host_id_of(&Value::Null, "/work/a"), None);
    }

    #[test]
    fn the_project_of_a_confirmed_worktree_is_its_key_in_the_list() {
        let ps = json!({"worktrees": [
            {"path": "/work/a", "hostId": "local", "repoId": "repo-1"},
            {"path": "/work/b", "hostId": "lab"},
            {"path": "/work/c", "hostId": "local"},
        ]});
        let of = |path| confirmed_of(&ps, path);
        assert_eq!(of("/work/a"), Some(("local".into(), "repo-1".into())));
        assert_eq!(of("/work/b"), Some(("lab".into(), "ssh:lab".into())));
        assert_eq!(of("/work/c"), Some(("local".into(), String::new())));
        assert_eq!(of("/work/x"), None);
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        hosts.put(None, "/work/a", ("local", "repo-0"), t0);
        assert_eq!(
            hosts.get(None, "/work/a", t0),
            Some(("local".into(), "repo-0".into()))
        );
        // A list read again names the project now, and the cache takes it.
        hosts.sync(None, &ps, &GitWorktrees::default(), t0);
        assert_eq!(
            hosts.get(None, "/work/a", t0),
            Some(("local".into(), "repo-1".into()))
        );
    }

    #[test]
    fn a_confirmed_worktree_is_believed_for_its_target_and_path_until_the_time_is_up() {
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        assert_eq!(hosts.get(None, "/work/a", t0), None);
        hosts.put(None, "/work/a", ("local", "repo"), t0);
        hosts.put(Some("Studio"), "/work/a", ("env-1", "repo"), t0);
        assert_eq!(
            hosts.get(None, "/work/a", t0).map(|c| c.0).as_deref(),
            Some("local")
        );
        assert_eq!(
            hosts
                .get(Some("Studio"), "/work/a", t0)
                .map(|c| c.0)
                .as_deref(),
            Some("env-1")
        );
        // Another target, and a path that differs in any way, is not the one confirmed.
        assert_eq!(hosts.get(Some("Lab"), "/work/a", t0), None);
        for other in ["/work/a/", "/work/A", "/work/b", "/work/a/..", ""] {
            assert_eq!(hosts.get(None, other, t0), None, "{other}");
        }
        let almost = t0 + HOST_TTL - Duration::from_millis(1);
        assert_eq!(
            hosts.get(None, "/work/a", almost).map(|c| c.0).as_deref(),
            Some("local")
        );
        assert_eq!(hosts.get(None, "/work/a", t0 + HOST_TTL), None);
        assert_eq!(hosts.get(None, "/work/a", t0 + HOST_TTL * 2), None);
    }

    /// Waits until `n` calls wait for the answer of the one that runs for `key`.
    fn wait_for_waiting(flights: &Flights<&'static str, u32>, key: &'static str, n: usize) {
        let end = Instant::now() + Duration::from_secs(10);
        while flights.waiting(&key) != n {
            assert!(Instant::now() < end, "{n} calls never waited");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn calls_for_the_same_key_at_the_same_time_run_once_and_share_the_answer() {
        let flights = Flights::<&'static str, u32>::default();
        let flights = &flights;
        let runs = std::sync::atomic::AtomicU32::new(0);
        let (started, has_started) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let run = || runs.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let answers = std::thread::scope(|scope| {
            let first = scope.spawn(move || {
                flights.run("a", || {
                    started.send(()).unwrap();
                    released.recv().unwrap();
                    run()
                })
            });
            has_started.recv().unwrap();
            let later: Vec<_> = (0..3)
                .map(|_| scope.spawn(move || flights.run("a", run)))
                .collect();
            wait_for_waiting(flights, "a", 3);
            // Another key does not wait for it, and runs its own.
            assert_eq!(flights.run("b", || 100), 100);
            release.send(()).unwrap();
            let mut answers = vec![first.join().unwrap()];
            answers.extend(later.into_iter().map(|t| t.join().unwrap()));
            answers
        });
        assert_eq!(answers, [1, 1, 1, 1]);
        assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 1);
        // The answer is kept for the calls that waited only: the next call runs again.
        assert_eq!(flights.waiting(&"a"), 0);
        assert_eq!(flights.run("a", run), 2);
    }

    #[test]
    fn a_call_that_waited_for_one_that_panicked_runs_its_own() {
        let flights = Flights::<&'static str, u32>::default();
        let flights = &flights;
        let (started, has_started) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        std::thread::scope(|scope| {
            let first = scope.spawn(move || {
                flights.run("a", || {
                    started.send(()).unwrap();
                    released.recv().unwrap();
                    panic!("the run failed")
                })
            });
            has_started.recv().unwrap();
            let later = scope.spawn(move || flights.run("a", || 7));
            wait_for_waiting(flights, "a", 1);
            release.send(()).unwrap();
            assert!(first.join().is_err());
            assert_eq!(later.join().unwrap(), 7);
        });
        // Nothing of the failed run is left to wait for.
        assert_eq!(flights.waiting(&"a"), 0);
        assert_eq!(flights.run("a", || 8), 8);
    }

    #[test]
    fn a_failed_call_makes_the_worktree_be_confirmed_again() {
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        hosts.put(None, "/work/a", ("local", "repo"), t0);
        hosts.put(Some("Studio"), "/work/a", ("env-1", "repo"), t0);
        hosts.forget(None, "/work/a");
        assert_eq!(hosts.get(None, "/work/a", t0), None);
        assert!(hosts.get(Some("Studio"), "/work/a", t0).is_some());
    }

    #[test]
    fn a_list_read_again_drops_the_worktrees_it_lacks_and_renews_no_time() {
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        hosts.put(None, "/work/a", ("local", "repo"), t0);
        hosts.put(None, "/work/b", ("local", "repo"), t0);
        hosts.put(None, "/work/c", ("local", "repo"), t0);
        hosts.put(Some("Studio"), "/work/b", ("env-1", "repo"), t0);
        let ps = json!({"worktrees": [
            {"path": "/work/a", "hostId": "local"},
            {"path": "/work/b", "hostId": "ssh:lab"},
            {"path": "/work/c"},
        ]});
        hosts.sync(None, &ps, &GitWorktrees::default(), t0);
        assert_eq!(
            hosts.get(None, "/work/a", t0).map(|c| c.0).as_deref(),
            Some("local")
        );
        // The host the list names now is the one believed, a worktree with no host is not.
        assert_eq!(
            hosts.get(None, "/work/b", t0).map(|c| c.0).as_deref(),
            Some("ssh:lab")
        );
        assert_eq!(hosts.get(None, "/work/c", t0), None);
        // The list of this machine says nothing of another target's entries.
        assert_eq!(
            hosts
                .get(Some("Studio"), "/work/b", t0)
                .map(|c| c.0)
                .as_deref(),
            Some("env-1")
        );
        // The time is the confirmation's own: the list does not extend it.
        assert_eq!(hosts.get(None, "/work/a", t0 + HOST_TTL), None);
        hosts.sync(
            Some("Studio"),
            &json!({"worktrees": []}),
            &GitWorktrees::default(),
            t0,
        );
        assert_eq!(hosts.get(Some("Studio"), "/work/b", t0), None);
        assert_eq!(
            hosts.get(None, "/work/b", t0).map(|c| c.0).as_deref(),
            Some("ssh:lab")
        );
    }

    #[test]
    fn a_list_read_again_keeps_the_git_worktree_that_is_held_until_its_own_time_is_up() {
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        let mut git = GitWorktrees::default();
        hosts.put(None, "/work/g", ("local", "repo"), t0);
        hosts.put(None, "/work/gone", ("local", "repo"), t0);
        hosts.put(Some("Studio"), "/work/g", ("env-1", "repo"), t0);
        git.put(None, "/work/g", "local", "repo", t0);
        let ps = json!({"worktrees": [{"path": "/work/a", "hostId": "local"}]});
        hosts.sync(None, &ps, &git, t0);
        // The list lacks the path, and git holds it for the same target: the confirmation stays, with its own time.
        assert_eq!(
            hosts.get(None, "/work/g", t0).map(|c| c.0).as_deref(),
            Some("local")
        );
        assert_eq!(hosts.get(None, "/work/g", t0 + HOST_TTL), None);
        // A path that git does not hold leaves, and so does the one of another target.
        assert_eq!(hosts.get(None, "/work/gone", t0), None);
        hosts.sync(Some("Studio"), &ps, &git, t0);
        assert_eq!(hosts.get(Some("Studio"), "/work/g", t0), None);
        // Out of the time of git, it leaves too.
        hosts.put(None, "/work/g", ("local", "repo"), t0);
        hosts.sync(None, &ps, &git, t0 + GIT_TTL);
        assert_eq!(hosts.get(None, "/work/g", t0), None);
    }

    #[test]
    fn a_git_worktree_that_was_not_used_leaves_when_another_is_put() {
        let t0 = Instant::now();
        let mut git = GitWorktrees::default();
        git.put(None, "/work/old", "local", "repo", t0);
        git.put(None, "/work/new", "local", "repo", t0 + GIT_TTL);
        assert!(!git.holds(None, "/work/old", t0));
        assert!(git.holds(None, "/work/new", t0 + GIT_TTL));
        assert_eq!(git.entries.len(), 1);
    }

    #[test]
    fn a_git_worktree_is_accepted_until_it_is_not_used_for_a_while_and_each_use_renews_it() {
        let t0 = Instant::now();
        let mut git = GitWorktrees::default();
        git.put(None, "/work/g", "local", "repo", t0);
        let near = t0 + GIT_TTL - Duration::from_secs(1);
        assert_eq!(
            git.touch(None, "/work/g", near),
            Some(("local".to_owned(), "repo".to_owned()))
        );
        // The use at `near` renewed it.
        assert!(git
            .touch(None, "/work/g", near + GIT_TTL - Duration::from_secs(1))
            .is_some());
        let mut git = GitWorktrees::default();
        git.put(None, "/work/g", "local", "repo", t0);
        assert_eq!(git.touch(None, "/work/g", t0 + GIT_TTL), None);
        // Once it expired it is gone, and the target and the path are compared exactly.
        assert_eq!(git.touch(None, "/work/g", t0), None);
        git.put(None, "/work/g", "local", "repo", t0);
        assert_eq!(git.touch(Some("Studio"), "/work/g", t0), None);
        assert_eq!(git.touch(None, "/work/g/", t0), None);
    }

    #[test]
    fn a_git_worktree_of_an_environment_that_is_no_longer_saved_is_dropped() {
        let t0 = Instant::now();
        let mut git = GitWorktrees::default();
        git.put(None, "/work/g", "local", "repo", t0);
        git.put(Some("Studio"), "/work/g", "env-1", "repo", t0);
        git.put(Some("Lab"), "/work/g", "env-2", "repo", t0);
        git.retain_environments(&["Studio".to_owned()]);
        assert!(git.touch(None, "/work/g", t0).is_some());
        assert!(git.touch(Some("Studio"), "/work/g", t0).is_some());
        assert_eq!(git.touch(Some("Lab"), "/work/g", t0), None);
    }

    #[test]
    fn the_list_comes_first_and_a_git_worktree_stands_in_for_a_path_it_lacks() {
        let t0 = Instant::now();
        let ps = json!({"worktrees": [
            {"path": "/work/a", "hostId": "local", "repoId": "repo-1"}
        ]});
        let mut git = GitWorktrees::default();
        git.put(None, "/work/g", "local", "repo-1", t0);
        git.put(None, "/work/a", "other", "other", t0);
        assert_eq!(
            confirm_in(&ps, &mut git, None, "/work/a", t0),
            Ok(("local".to_owned(), "repo-1".to_owned()))
        );
        assert_eq!(
            confirm_in(&ps, &mut git, None, "/work/g", t0),
            Ok(("local".to_owned(), "repo-1".to_owned()))
        );
        assert!(confirm_in(&ps, &mut git, None, "/work/none", t0).is_err());
        assert!(confirm_in(&ps, &mut git, Some("Studio"), "/work/g", t0).is_err());
    }

    #[test]
    fn an_environment_that_is_no_longer_saved_loses_its_worktrees() {
        let t0 = Instant::now();
        let mut hosts = WorktreeHosts::default();
        hosts.put(None, "/work/a", ("local", "repo"), t0);
        hosts.put(Some("Studio"), "/work/a", ("env-1", "repo"), t0);
        hosts.put(Some("Lab"), "/work/a", ("env-2", "repo"), t0);
        hosts.retain_environments(&["Studio".to_owned()]);
        assert!(hosts.get(None, "/work/a", t0).is_some());
        assert!(hosts.get(Some("Studio"), "/work/a", t0).is_some());
        assert_eq!(hosts.get(Some("Lab"), "/work/a", t0), None);
    }

    #[test]
    fn the_folder_of_a_project_to_add_is_an_absolute_path_of_a_fit_size() {
        assert!(check_project_path("/Users/example/work").is_ok());
        assert!(check_project_path("/").is_ok());
        let longest = format!("/{}", "a".repeat(PROJECT_PATH_LIMIT - 1));
        assert!(check_project_path(&longest).is_ok());
        let too_long = format!("/{}", "a".repeat(PROJECT_PATH_LIMIT));
        assert!(check_project_path(&too_long)
            .unwrap_err()
            .contains("文字まで"));
        // The limit counts characters, not bytes.
        let wide = format!("/{}", "あ".repeat(PROJECT_PATH_LIMIT - 1));
        assert!(check_project_path(&wide).is_ok());
        for empty in ["", " ", "\n"] {
            assert_eq!(
                check_project_path(empty).unwrap_err(),
                "フォルダを選んでください"
            );
        }
        assert!(check_project_path("/work/a\0b")
            .unwrap_err()
            .contains("使えない文字"));
        for relative in ["work", "./work", "../work", "~/work", "--json", "-x"] {
            assert_eq!(
                check_project_path(relative).unwrap_err(),
                "フォルダの場所は絶対パスで指定してください",
                "{relative}"
            );
        }
    }

    #[test]
    fn a_project_is_added_by_its_path_in_this_machine_or_in_a_saved_environment() {
        assert_eq!(
            repo_add_args("/Users/example/work", None, None),
            ["repo", "add", "--path=/Users/example/work", "--json"]
        );
        assert_eq!(
            repo_add_args("/srv/work", None, Some("Studio")),
            [
                "repo",
                "add",
                "--path=/srv/work",
                "--json",
                "--environment=Studio"
            ]
        );
        // A path with blanks and a leading dash after the slash stays one argument, joined to its flag.
        assert_eq!(
            repo_add_args("/work/a b/--json", None, None),
            ["repo", "add", "--path=/work/a b/--json", "--json"]
        );
    }

    #[test]
    fn the_answer_of_a_project_add_is_its_success_or_orcas_own_words() {
        let ok = r#"{"ok": true, "result": {"repo": {"id": "r1"}}}"#;
        assert!(parse_output(ok).is_ok());
        assert!(parse_output(r#"{"ok": true}"#).is_ok());
        let refused = r#"{"ok": false, "error": {"code": "invalid_argument", "message": "Not a git repository: /work"}}"#;
        assert_eq!(
            parse_output(refused).unwrap_err(),
            "Not a git repository: /work"
        );
        assert_eq!(
            parse_output(r#"{"ok": false, "error": {"code": "repo_exists"}}"#).unwrap_err(),
            "repo_exists"
        );
        assert_eq!(
            parse_output("Unknown flag --host for command: repo add").unwrap_err(),
            "Orca の出力を読めません"
        );
        assert!(parse_output("").unwrap_err().contains("応答がありません"));
    }

    #[test]
    fn a_folder_that_is_no_git_repository_is_added_as_a_folder() {
        assert_eq!(
            repo_add_args("/srv/work", Some("folder"), None),
            ["repo", "add", "--path=/srv/work", "--kind=folder", "--json"]
        );
        assert_eq!(
            repo_add_args("/srv/work", Some("folder"), Some("Studio")),
            [
                "repo",
                "add",
                "--path=/srv/work",
                "--kind=folder",
                "--json",
                "--environment=Studio"
            ]
        );
    }

    /// Runs `add_with` with the answers given in order, and gives its result and the arguments it asked with.
    fn add_answered(answers: &[&str]) -> (Result<(), String>, Vec<Vec<String>>) {
        let mut answers = answers.iter();
        let mut asked = Vec::new();
        let result = add_with("/work/a", Some("Studio"), |args| {
            asked.push(args.to_vec());
            Ok(answers
                .next()
                .expect("asked more than answered")
                .to_string())
        });
        (result, asked)
    }

    const ADDED: &str = r#"{"ok": true, "result": {}}"#;
    const NOT_GIT: &str = r#"{"ok": false, "error": {"code": "runtime_error", "message": "Not a valid git repository: /work/a", "data": {"nextSteps": ["rerun this command with --kind folder."]}}}"#;

    #[test]
    fn a_git_folder_is_added_with_one_call_and_no_kind() {
        let (result, asked) = add_answered(&[ADDED]);
        assert_eq!(result, Ok(()));
        assert_eq!(asked, [repo_add_args("/work/a", None, Some("Studio"))]);
    }

    #[test]
    fn a_folder_that_is_not_git_is_asked_again_once_as_a_folder() {
        let (result, asked) = add_answered(&[NOT_GIT, ADDED]);
        assert_eq!(result, Ok(()));
        assert_eq!(
            asked,
            [
                repo_add_args("/work/a", None, Some("Studio")),
                repo_add_args("/work/a", Some("folder"), Some("Studio")),
            ]
        );
    }

    #[test]
    fn a_folder_refused_as_a_folder_too_is_not_asked_a_third_time() {
        let refused = r#"{"ok": false, "error": {"code": "runtime_error", "message": "Path is not a directory: /work/a"}}"#;
        let (result, asked) = add_answered(&[NOT_GIT, refused]);
        assert_eq!(result, Err("Path is not a directory: /work/a".to_owned()));
        assert_eq!(asked.len(), 2);
        // Even the same refusal twice is not asked again.
        let (result, asked) = add_answered(&[NOT_GIT, NOT_GIT]);
        assert_eq!(
            result,
            Err("Not a valid git repository: /work/a".to_owned())
        );
        assert_eq!(asked.len(), 2);
    }

    #[test]
    fn any_other_failure_of_a_project_add_is_orcas_message_and_is_not_asked_again() {
        for out in [
            r#"{"ok": false, "error": {"code": "runtime_error", "message": "Repo already added"}}"#,
            r#"{"ok": false, "error": {"code": "runtime_error"}}"#,
            r#"{"ok": false, "error": {"message": "x Not a valid git repository"}}"#,
            r#"{"ok": true, "error": {"message": "Not a valid git repository"}}"#,
            "Not a valid git repository: /work/a",
            "",
        ] {
            let (result, asked) = add_answered(&[out]);
            assert_eq!(result, parse_output(out).map(|_| ()), "{out}");
            assert_eq!(asked.len(), 1, "{out}");
        }
        assert!(is_not_git(NOT_GIT));
        assert!(!is_not_git(ADDED));
    }

    #[test]
    fn a_failed_run_of_the_cli_is_its_message_and_is_not_asked_again() {
        let mut calls = 0;
        let result = add_with("/work/a", None, |_| {
            calls += 1;
            Err(RunError::Failed("Orca が時間内に応答しませんでした".into()))
        });
        assert_eq!(result, Err("Orca が時間内に応答しませんでした".to_owned()));
        assert_eq!(calls, 1);
        let result = add_with("/work/a", None, |_| Err(RunError::Missing));
        assert_eq!(result, Err(not_installed()));
    }

    #[test]
    fn a_project_is_not_added_when_its_path_or_environment_is_refused() {
        // Refused before Orca is asked for anything, so this runs no process.
        assert!(add_project("work", None).is_err());
        assert!(add_project("", Some("Studio")).is_err());
        assert!(add_project("/work\0", None).is_err());
    }

    #[test]
    fn an_environment_must_be_a_saved_one() {
        let saved = ["Studio".to_owned(), "Lab".to_owned()];
        assert!(check_environment("Studio", &saved).is_ok());
        assert!(check_environment("studio", &saved).is_err());
        assert!(check_environment("--json", &saved).is_err());
        assert!(check_environment("Studio", &[]).is_err());
    }

    #[test]
    fn a_destination_is_read_only_when_it_is_this_machine_or_a_saved_environment() {
        let saved = || Ok(vec!["Studio".to_owned(), "Lab".to_owned()]);
        assert_eq!(destination_check(None, saved()).unwrap(), ["Studio", "Lab"]);
        assert_eq!(
            destination_check(Some("Lab"), saved()).unwrap(),
            ["Studio", "Lab"]
        );
        // A name that is not saved is refused, and the saved ones stay in the answer so the pane can choose again.
        for name in ["lab", "--json", ""] {
            let view = destination_check(Some(name), saved()).unwrap_err();
            assert_eq!(view.state, OrcaState::Failed);
            assert_eq!(view.target.as_deref(), Some(name));
            assert_eq!(view.environments, ["Studio", "Lab"]);
            assert!(view.message.contains("保存されていない接続先"));
        }
    }

    #[test]
    fn the_launch_after_a_new_worktree_is_spared_its_checks_once_for_the_same_target_and_path() {
        let t0 = Instant::now();
        let mut made = MadeWorktree::default();
        assert!(!made.take(None, "/work/a", t0));
        made.put(Some("Lab"), "/work/a", t0);
        // Another target, or a path that differs in any way, checks as any launch, and leaves the record.
        assert!(!made.take(None, "/work/a", t0));
        assert!(!made.take(Some("Studio"), "/work/a", t0));
        for other in ["/work/a/", "/work/A", "/work/b", ""] {
            assert!(!made.take(Some("Lab"), other, t0), "{other}");
        }
        assert!(made.take(Some("Lab"), "/work/a", t0));
        // The launch used it up: a retry checks.
        assert!(!made.take(Some("Lab"), "/work/a", t0));
    }

    #[test]
    fn a_new_worktree_of_this_machine_is_spared_its_checks_too() {
        let t0 = Instant::now();
        let mut made = MadeWorktree::default();
        made.put(None, "/work/a", t0);
        assert!(!made.take(Some("Lab"), "/work/a", t0));
        assert!(made.take(None, "/work/a", t0));
    }

    #[test]
    fn a_new_worktree_is_believed_only_for_its_time_and_the_newest_one_replaces_it() {
        let t0 = Instant::now();
        let mut made = MadeWorktree::default();
        made.put(None, "/work/a", t0);
        assert!(made.take(None, "/work/a", t0 + MADE_TTL - Duration::from_millis(1)));
        made.put(None, "/work/a", t0);
        assert!(!made.take(None, "/work/a", t0 + MADE_TTL));
        // An old record that is late is gone, not kept for another look.
        assert!(!made.take(None, "/work/a", t0));
        made.put(None, "/work/a", t0);
        made.put(None, "/work/b", t0);
        assert!(!made.take(None, "/work/a", t0));
        assert!(made.take(None, "/work/b", t0));
    }

    #[test]
    fn the_folders_go_only_into_a_worktree_this_start_made_or_a_folder_of_teammate_folder() {
        let dirs = vec!["/w/shared".to_owned()];
        let place = |own_folder| AddDirs {
            dirs: &dirs,
            own_folder,
        };
        assert_eq!(
            place(false).check_place(false),
            Err(crate::teammate::ADD_DIRS_NO_OWN_FOLDER.to_owned())
        );
        assert_eq!(place(false).check_place(true), Ok(()));
        assert_eq!(place(true).check_place(false), Ok(()));
        // No folder, no place to check.
        assert_eq!(AddDirs::NONE.check_place(false), Ok(()));
    }

    /// The two lists of one target: a worktree of a repository with a Claude agent, and a worktree of an SSH host.
    fn lists_with_a_host() -> Lists {
        let mut ps = ps(&[agent("tabA:leaf1", "working")]);
        ps["worktrees"].as_array_mut().unwrap().push(json!({
            "path": "/home/e", "repo": "e", "hostId": "box", "displayName": "main", "agents": [],
        }));
        let mut terminals = terminals();
        terminals["terminals"].as_array_mut().unwrap().push(
            json!({"handle": "term_sh", "tabId": "tabC", "leafId": "leaf3", "worktreePath": "/work/example", "title": "zsh"}),
        );
        (Ok(ps), Ok(terminals))
    }

    /// The place of every item of the target's lists, in the order rows, worktrees, projects, terminals.
    fn places_of(view: &OrcaOverview) -> Vec<Option<&str>> {
        [
            view.rows
                .iter()
                .map(|i| i.environment.as_deref())
                .collect::<Vec<_>>(),
            view.worktrees
                .iter()
                .map(|i| i.environment.as_deref())
                .collect(),
            view.projects
                .iter()
                .map(|i| i.environment.as_deref())
                .collect(),
            view.terminals
                .iter()
                .map(|i| i.environment.as_deref())
                .collect(),
        ]
        .concat()
    }

    #[test]
    fn every_item_of_a_saved_environment_has_its_name_and_this_machines_has_none() {
        let view = assemble(
            Some("Lab".into()),
            vec!["Lab".into()],
            true,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        let places = places_of(&view);
        // The row, the two worktrees, the project and the plain terminal.
        assert_eq!(places.len(), 5);
        assert!(places.iter().all(|p| *p == Some("Lab")), "{places:?}");
        let here = assemble(
            None,
            Vec::new(),
            false,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        assert_eq!(places_of(&here).len(), 5);
        assert!(places_of(&here).iter().all(Option::is_none));
    }

    #[test]
    fn the_lists_of_this_machine_come_beside_those_of_the_environment_with_no_place() {
        let lab = assemble(
            Some("Lab".into()),
            vec!["Lab".into()],
            true,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        let here = assemble(
            None,
            Vec::new(),
            false,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        let view = lab.with_local(here);
        assert_eq!(view.state, OrcaState::Ready);
        assert_eq!(view.target.as_deref(), Some("Lab"));
        let local = view.local.expect("this machine's lists");
        assert_eq!(local.state, OrcaState::Ready);
        assert_eq!(local.rows.len(), 1);
        assert_eq!(local.worktrees.len(), 2);
        assert_eq!(local.projects.len(), 1);
        assert_eq!(local.terminals.len(), 1);
        let none = |places: Vec<Option<&String>>| places.iter().all(Option::is_none);
        assert!(none(
            local.rows.iter().map(|i| i.environment.as_ref()).collect()
        ));
        assert!(none(
            local
                .worktrees
                .iter()
                .map(|i| i.environment.as_ref())
                .collect()
        ));
        assert!(none(
            local
                .projects
                .iter()
                .map(|i| i.environment.as_ref())
                .collect()
        ));
        assert!(none(
            local
                .terminals
                .iter()
                .map(|i| i.environment.as_ref())
                .collect()
        ));
        assert_eq!(view.rows[0].environment.as_deref(), Some("Lab"));
    }

    #[test]
    fn a_failed_read_of_this_machine_leaves_the_environment_as_it_was_read() {
        let lab = assemble(
            Some("Lab".into()),
            vec!["Lab".into()],
            true,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        let broken = assemble(
            None,
            Vec::new(),
            false,
            OrcaScope::Screen,
            (
                Err(RunError::Failed("socket is gone".into())),
                Ok(Value::Null),
            ),
        );
        let view = lab.clone().with_local(broken);
        let local = view.local.clone().expect("this machine's state");
        assert_eq!(local.state, OrcaState::Failed);
        assert_eq!(local.message, "socket is gone");
        assert!(local.rows.is_empty() && local.worktrees.is_empty());
        assert_eq!(
            OrcaOverview {
                local: None,
                ..view
            },
            lab,
            "the environment's side is untouched"
        );
    }

    #[test]
    fn a_failed_read_of_the_environment_leaves_this_machines_lists() {
        let failed = assemble(
            Some("Lab".into()),
            vec!["Lab".into()],
            true,
            OrcaScope::Screen,
            (Ok(Value::Null), Err(RunError::Failed("offline".into()))),
        );
        let here = assemble(
            None,
            Vec::new(),
            false,
            OrcaScope::Screen,
            lists_with_a_host(),
        );
        let view = failed.with_local(here);
        assert_eq!(view.state, OrcaState::Failed);
        assert_eq!(view.message, "offline");
        assert_eq!(view.target.as_deref(), Some("Lab"));
        let local = view.local.expect("this machine's lists");
        assert_eq!(local.state, OrcaState::Ready);
        assert_eq!(local.rows.len(), 1);
    }

    #[test]
    fn a_missing_command_is_said_by_each_side_alone() {
        let view = assemble(
            None,
            Vec::new(),
            false,
            OrcaScope::Screen,
            (Err(RunError::Missing), Ok(Value::Null)),
        );
        assert_eq!(view.state, OrcaState::Missing);
        let with = OrcaOverview::empty(OrcaState::Ready).with_local(view);
        assert_eq!(with.state, OrcaState::Ready);
        assert_eq!(with.local.map(|l| l.state), Some(OrcaState::Missing));
    }

    #[test]
    fn items_are_placed_in_the_environment_given_or_in_this_machine() {
        let mut rows = rows_of(&ps(&[agent("tabA:leaf1", "working")]), &terminals());
        place_in(&mut rows, Some("Lab"));
        assert_eq!(rows[0].environment.as_deref(), Some("Lab"));
        place_in(&mut rows, None);
        assert_eq!(rows[0].environment, None);
    }

    #[test]
    fn only_the_poll_of_the_destination_checked_just_before_skips_the_check() {
        let lab = Some(Some("Lab".to_owned()));
        let here = Some(None);
        assert!(already_checked(&lab, Some("Lab"), false));
        assert!(already_checked(&here, None, false));
        // The first read, a read after a choice or a send, and another destination are checked.
        assert!(!already_checked(&None, Some("Lab"), false));
        assert!(!already_checked(&None, None, false));
        assert!(!already_checked(&lab, Some("Lab"), true));
        assert!(!already_checked(&lab, Some("Studio"), false));
        assert!(!already_checked(&lab, None, false));
        assert!(!already_checked(&here, Some("Lab"), false));
    }

    #[test]
    fn the_saved_environments_are_read_with_no_lock_held_and_recorded_after() {
        let checked = Mutex::new(None);
        let read = || {
            assert!(
                checked.try_lock().is_ok(),
                "the record is not locked while the list is read"
            );
            Ok(vec!["Studio".to_owned(), "Lab".to_owned()])
        };
        let listed = destination_environments(&checked, Some("Lab"), false, read).unwrap();
        assert_eq!(listed, ["Studio", "Lab"]);
        assert_eq!(*checked.lock().unwrap(), Some(Some("Lab".to_owned())));
        // The poll of the destination checked just before reads nothing.
        let none = destination_environments(&checked, Some("Lab"), false, || {
            panic!("the list is not read again")
        });
        assert!(none.unwrap().is_empty());
        // A name that is not saved is refused, and the record is forgotten.
        let refused = destination_environments(&checked, Some("Gone"), false, || {
            Ok(vec!["Studio".to_owned()])
        });
        assert!(refused.is_err());
        assert_eq!(*checked.lock().unwrap(), None);
    }

    #[test]
    fn a_read_of_the_list_that_fails_forgets_the_record_and_a_forced_read_checks_again() {
        let checked = Mutex::new(Some(None));
        let failed = destination_environments(&checked, None, true, || {
            Err(RunError::Failed("読めません".into()))
        })
        .unwrap_err();
        assert_eq!(failed.state, OrcaState::Failed);
        assert_eq!(*checked.lock().unwrap(), None);
        let again = destination_environments(&checked, None, true, || Ok(vec!["A".to_owned()]));
        assert_eq!(again.unwrap(), ["A"]);
        assert_eq!(*checked.lock().unwrap(), Some(None));
    }

    #[test]
    fn a_destination_whose_environments_cannot_be_listed_is_not_read() {
        let missing = destination_check(Some("Studio"), Err(RunError::Missing)).unwrap_err();
        assert_eq!(missing.state, OrcaState::Missing);
        let failed = destination_check(
            Some("Studio"),
            Err(RunError::Failed("応答がありません".into())),
        )
        .unwrap_err();
        assert_eq!(failed.state, OrcaState::Failed);
        assert_eq!(failed.message, "応答がありません");
        assert_eq!(failed.target.as_deref(), Some("Studio"));
        // This machine needs no environment, but the list is still asked for, so the pane can offer them.
        let this_machine =
            destination_check(None, Err(RunError::Failed("応答がありません".into()))).unwrap_err();
        assert_eq!(this_machine.state, OrcaState::Failed);
        assert_eq!(this_machine.target, None);
    }

    #[test]
    fn the_read_arguments() {
        assert_eq!(
            ps_args(None),
            ["worktree", "ps", "--limit", "200", "--json"]
        );
        assert_eq!(terminals_args(None), ["terminal", "list", "--json"]);
        assert_eq!(
            terminals_args(Some("Studio")),
            ["terminal", "list", "--json", "--environment=Studio"]
        );
        assert_eq!(
            ps_args(Some("Studio")).last().unwrap(),
            "--environment=Studio"
        );
    }

    #[test]
    fn a_send_needs_a_session_of_the_list_read_just_now() {
        let rows = rows_of(&ps(&[agent("tabA:leaf1", "working")]), &terminals());
        assert!(check_session(&rows, "term_1").is_ok());
        // A terminal that is listed but has no agent of a live pty, or one that is gone, is refused.
        for bad in ["term_2", "term_gone", ""] {
            assert!(
                check_session(&rows, bad).unwrap_err().contains("終了"),
                "{bad}"
            );
        }
        assert!(check_session(&[], "term_1").is_err());
        let mut dead = agent("tabA:leaf1", "working");
        dead["hasLivePty"] = json!(false);
        assert!(check_session(&rows_of(&ps(&[dead]), &terminals()), "term_1").is_err());
    }

    #[test]
    fn a_launch_needs_a_worktree_of_the_list_read_just_now() {
        let listed = worktrees_of(&ps(&[]));
        assert!(check_worktree(&listed, "/work/example").is_ok());
        for bad in ["/work/other", "/work/example/", "work/example", ""] {
            assert!(check_worktree(&listed, bad).is_err(), "{bad}");
        }
        assert!(check_worktree(&[], "/work/example").is_err());
    }

    #[test]
    fn a_send_the_terminal_did_not_take_is_a_failure() {
        assert!(check_accepted(&json!({"send": {"accepted": false}})).is_err());
        assert!(check_accepted(&json!({"send": {"accepted": true}})).is_ok());
        // A launch has no `send`, and an answer without the field is not a refusal.
        assert!(check_accepted(&json!({"outcome": {"kind": "terminal"}})).is_ok());
        assert!(check_accepted(&Value::Null).is_ok());
        let out = r#"{"ok": true, "result": {"send": {"accepted": false}}}"#;
        assert!(check_accepted(&parse_output(out).unwrap()).is_err());
    }

    #[test]
    fn a_new_terminal_is_made_in_the_worktree_with_no_focus_and_no_shell() {
        assert_eq!(
            create_args("/work/a", None),
            ["terminal", "create", "--worktree", "path:/work/a", "--json"]
        );
        assert_eq!(
            create_args("/work/a", Some("Studio")),
            [
                "terminal",
                "create",
                "--worktree",
                "path:/work/a",
                "--json",
                "--environment=Studio"
            ]
        );
        // A path that looks like an option stays one argument, joined to its selector.
        assert_eq!(create_args("/work/--json", None)[3], "path:/work/--json");
    }

    #[test]
    fn the_reply_of_a_new_terminal_names_its_handle_and_no_pane() {
        let out = r#"{"ok": true, "result": {"terminal": {"handle": "term_abc-1", "title": null, "surface": "background"}}}"#;
        assert_eq!(
            created_of(&parse_output(out).unwrap()),
            OrcaStarted {
                pane_key: None,
                handle: Some("term_abc-1".into())
            }
        );
        // The reply of a launch has no `terminal`, and an unusable handle is None, never an error.
        for odd in [
            Value::Null,
            json!({}),
            json!({"outcome": {"handle": "term_1"}}),
            json!({"terminal": "x"}),
            json!({"terminal": {"handle": ""}}),
            json!({"terminal": {"handle": "notterm"}}),
            json!({"terminal": {"handle": ["term_1"]}}),
        ] {
            assert_eq!(created_of(&odd), OrcaStarted::default(), "{odd}");
        }
    }

    #[test]
    fn the_reply_of_a_new_terminal_names_its_pane_for_a_caller_that_wants_it() {
        let out = r#"{"ok": true, "result": {"terminal": {"handle": "term_abc-1", "tabId": "t1", "paneKey": "t1:l2", "title": "x"}}}"#;
        let result = parse_output(out).unwrap();
        assert_eq!(created_pane_key_of(&result).as_deref(), Some("t1:l2"));
        // A-16 still reads the handle alone.
        assert_eq!(created_of(&result).pane_key, None);
        for odd in [
            Value::Null,
            json!({"terminal": {"handle": "term_1"}}),
            json!({"terminal": {"paneKey": ""}}),
            json!({"terminal": {"paneKey": "a b"}}),
            json!({"terminal": {"paneKey": ["t1:l2"]}}),
        ] {
            assert_eq!(created_pane_key_of(&odd), None, "{odd}");
        }
    }

    #[test]
    fn a_new_worktree_is_made_in_the_repository_with_no_parent_and_no_shell() {
        assert_eq!(
            create_worktree_args("repo1", "fix-login", None, None, None),
            [
                "worktree",
                "create",
                "--repo=id:repo1",
                "--name=fix-login",
                "--no-parent",
                "--json"
            ]
        );
        assert_eq!(
            create_worktree_args("repo1", "fix-login", None, None, Some("Studio")),
            [
                "worktree",
                "create",
                "--repo=id:repo1",
                "--name=fix-login",
                "--no-parent",
                "--json",
                "--environment=Studio"
            ]
        );
        // A name with blanks or quotes stays one argument, joined to its flag.
        assert_eq!(
            create_worktree_args("repo1", "fix the \"login\"", None, None, None)[3],
            "--name=fix the \"login\""
        );
    }

    #[test]
    fn the_branch_and_the_base_of_a_new_worktree_are_passed_only_when_given() {
        assert_eq!(
            create_worktree_args(
                "repo1",
                "fix-login",
                Some("feat/login"),
                Some("origin/main"),
                None
            ),
            [
                "worktree",
                "create",
                "--repo=id:repo1",
                "--name=fix-login",
                "--branch=feat/login",
                "--base-branch=origin/main",
                "--no-parent",
                "--json"
            ]
        );
        assert_eq!(
            create_worktree_args(
                "repo1",
                "fix-login",
                Some("feat/login"),
                None,
                Some("Studio")
            ),
            [
                "worktree",
                "create",
                "--repo=id:repo1",
                "--name=fix-login",
                "--branch=feat/login",
                "--no-parent",
                "--json",
                "--environment=Studio"
            ]
        );
        assert_eq!(
            create_worktree_args("repo1", "fix-login", None, Some("main"), None),
            [
                "worktree",
                "create",
                "--repo=id:repo1",
                "--name=fix-login",
                "--base-branch=main",
                "--no-parent",
                "--json"
            ]
        );
    }

    #[test]
    fn a_branch_or_a_base_is_a_git_ref_trimmed_and_blank_means_none() {
        for ok in [
            "main",
            "feat/login",
            "origin/release-1.2",
            "refs/heads/fix_a",
            "ログイン",
            "a-b",
            "a@b",
            "v1.0",
            "HEAD",
        ] {
            assert_eq!(check_ref("ブランチ名", Some(ok)).unwrap(), Some(ok), "{ok}");
        }
        assert_eq!(
            check_ref(
                "ブランチ名",
                Some(
                    "  feat/login 
"
                )
            )
            .unwrap(),
            Some("feat/login")
        );
        assert_eq!(check_ref("ブランチ名", None).unwrap(), None);
        assert_eq!(check_ref("ブランチ名", Some("  	")).unwrap(), None);
        for bad in [
            "-fix",
            "  --json",
            "a..b",
            "a b",
            "a\u{3000}b",
            "a\nb",
            "a\tb",
            "a\0b",
            "a\u{7f}b",
            "a\u{85}b",
            "a\u{200b}b",
            "a\u{200d}b",
            "a\u{2060}b",
            "a\u{feff}b",
            "a\u{202e}b",
            "a\u{2066}b",
            "a\u{e0041}b",
            "a~1",
            "a^",
            "a:b",
            "a?",
            "a*",
            "a[0]",
            "a\\b",
            "a@{u}",
            "@",
            "/a",
            "a/",
            "a//b",
            "a.",
            ".a",
            "a/.b",
            "a.lock",
            "a.lock/b",
        ] {
            let err = check_ref("作成元", Some(bad)).unwrap_err();
            assert!(err.starts_with("作成元"), "{bad:?}: {err}");
        }
    }

    #[tokio::test]
    async fn the_keys_of_a_saved_environment_go_over_its_websocket_and_a_refused_send_fails() {
        use crate::{
            orca_e2ee::testing::Desktop,
            orca_link::{
                ws_testing::{bind, FakeDesktop},
                WsLink,
            },
        };
        let (listener, url) = bind().await;
        let desktop = Desktop::new([31; 32]);
        let key = desktop.public_key_b64();
        let server = tokio::spawn(async move {
            let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
            for accepted in [true, false] {
                let send = server.request().await;
                assert_eq!(send["method"], "terminal.send");
                assert_eq!(
                    send["params"],
                    input_params("term_1", "\u{3}--json", "tsunagiai", None)
                );
                server
                    .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": accepted}}}))
                    .await;
            }
        });
        let mut link = WsLink::connect(&url, "device-token", &key).await.unwrap();
        assert!(send_keys(&mut link, "term_1", "\u{3}--json").await.is_ok());
        assert!(send_keys(&mut link, "term_1", "\u{3}--json").await.is_err());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_paste_and_its_enter_are_two_sends_in_order_and_a_refused_paste_sends_no_enter() {
        use crate::{
            orca_e2ee::testing::Desktop,
            orca_link::{
                ws_testing::{bind, FakeDesktop},
                WsLink,
            },
        };
        let paste = "\u{1b}[200~one\ntwo\u{1b}[201~".to_owned();
        let steps = [paste.clone(), "\r".to_owned()];
        for (second, refuse) in [(true, false), (false, true)] {
            let (listener, url) = bind().await;
            let desktop = Desktop::new([31; 32]);
            let key = desktop.public_key_b64();
            let expected = paste.clone();
            let server = tokio::spawn(async move {
                let mut server =
                    FakeDesktop::accept(&listener, desktop, "device-token", None).await;
                for (i, text) in [expected, "\r".to_owned()].iter().enumerate() {
                    if i == 1 && !second {
                        break;
                    }
                    let send = server.request().await;
                    assert_eq!(send["method"], "terminal.send");
                    assert_eq!(
                        send["params"],
                        input_params("term_1", text, "tsunagiai", None)
                    );
                    let accepted = !(refuse && i == 0);
                    server
                        .send(json!({"id": send["id"], "ok": true, "result": {"send": {"accepted": accepted}}}))
                        .await;
                }
            });
            let mut link = WsLink::connect(&url, "device-token", &key).await.unwrap();
            let sent = send_steps(&mut link, "term_1", &steps, std::time::Duration::ZERO).await;
            assert_eq!(sent.is_ok(), !refuse);
            server.await.unwrap();
        }
    }

    #[test]
    fn the_project_of_a_new_worktree_is_a_repository_of_the_list_read_just_now() {
        let ps = json!({"worktrees": [
            {"path": "/work/a", "repoId": "repo1", "repo": "a"},
            {"path": "/work/b", "repoId": "repo2", "repo": "b", "isArchived": true},
            {"path": "/ssh/c", "repoId": "repo3", "hostId": "ssh-1", "repo": "c"},
        ]});
        assert!(check_project(&ps, "repo1").is_ok());
        for bad in [
            "repo2",
            "repo3",
            "ssh:ssh-1",
            "",
            "--json",
            "repo1 ",
            "unknown",
        ] {
            assert!(check_project(&ps, bad).is_err(), "{bad}");
        }
        assert!(check_project(&json!({"worktrees": []}), "repo1").is_err());
        assert!(check_project(&Value::Null, "repo1").is_err());
    }

    #[test]
    fn the_name_of_a_new_worktree_is_one_plain_line_that_is_no_option_or_path() {
        assert_eq!(check_worktree_name("fix-login").unwrap(), "fix-login");
        assert_eq!(
            check_worktree_name("  ログインを直す 2  ").unwrap(),
            "ログインを直す 2"
        );
        // A dash inside is fine; one at the start is an option.
        assert_eq!(check_worktree_name("a-b").unwrap(), "a-b");
        for bad in [
            "", "   ", "-fix", "  --json", "a/b", "a\\b", "/abs", ".", "..", "a\nb", "a\tb",
            "a\0b", "a\u{7f}b", "a\u{85}b",
        ] {
            assert!(check_worktree_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_reply_of_a_new_worktree_names_its_path() {
        let out = r#"{"ok": true, "result": {"worktree": {"id": "repo1::/work/fix-login", "path": "/work/fix-login", "branch": "refs/heads/fix-login"}, "warnings": []}}"#;
        assert_eq!(
            created_worktree_path_of(&parse_output(out).unwrap()).unwrap(),
            "/work/fix-login"
        );
        // A reply without a usable absolute path is an error: nothing can be started in it.
        for odd in [
            Value::Null,
            json!({}),
            json!({"worktree": null}),
            json!({"worktree": {}}),
            json!({"worktree": {"path": ""}}),
            json!({"worktree": {"path": "   "}}),
            json!({"worktree": {"path": "work/relative"}}),
            json!({"worktree": {"path": ["/work/a"]}}),
            json!({"path": "/work/a"}),
        ] {
            assert!(created_worktree_path_of(&odd).is_err(), "{odd}");
        }
        // A failure reply is the CLI's message, not a path.
        let failed =
            r#"{"ok": false, "error": {"code": "invalid_argument", "message": "No ready setup"}}"#;
        assert_eq!(parse_output(failed).unwrap_err(), "No ready setup");
    }

    #[test]
    fn a_launch_reply_names_its_pane_and_terminal() {
        let reply = json!({"terminal": {"handle": "term_abc-1", "paneKey": "tab1:leaf2"}});
        assert_eq!(
            launched_of(&reply),
            OrcaStarted {
                pane_key: Some("tab1:leaf2".into()),
                handle: Some("term_abc-1".into())
            }
        );
        // Absent, odd or unusable fields are None, never an error.
        for odd in [
            Value::Null,
            json!({}),
            json!({"terminal": "x"}),
            json!({"outcome": {"paneKey": "t:l", "handle": "term_1"}}),
            json!({"terminal": {"paneKey": "", "handle": ""}}),
            json!({"terminal": {"paneKey": "a b", "handle": "notterm"}}),
            json!({"terminal": {"paneKey": 3, "handle": ["term_1"]}}),
        ] {
            assert_eq!(launched_of(&odd), OrcaStarted::default(), "{odd}");
        }
        let part = json!({"terminal": {"handle": "term_1"}});
        assert_eq!(launched_of(&part).pane_key, None);
        assert_eq!(launched_of(&part).handle.as_deref(), Some("term_1"));
        let out = r#"{"ok": true, "result": {"terminal": {"handle": "term_9", "paneKey": "t:l"}}}"#;
        assert_eq!(
            launched_of(&parse_output(out).unwrap()).pane_key.as_deref(),
            Some("t:l")
        );
    }

    const DIR: &str = "/c/Application Support/jp.mysis.tsunagiai/lsp-plugin";
    const FILE: &str = "/w/example app/.orca/drops/prompt-0123.txt";

    /// The script of a command `{head}'{script}' sh{words}`, with the head it must start with and the words it must end with.
    fn script_of<'a>(command: &'a str, head: &str, words: &str) -> &'a str {
        let rest = command.strip_prefix(head).expect(command);
        rest.strip_suffix(words).expect(command)
    }

    #[test]
    fn claude_command_without_plugin_omits_plugin_dir_and_reads_prompt_file() {
        assert_eq!(claude_command(None, None, None, None).unwrap(), "claude");
        assert_eq!(
            claude_command(None, None, Some("it's"), None).unwrap(),
            r"claude -n 'it'\''s'"
        );
        let with_file = claude_command(None, Some(FILE), None, None).unwrap();
        let script = script_of(
            &with_file,
            "sh -c '",
            "' sh '/w/example app/.orca/drops/prompt-0123.txt'",
        );
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(!script.contains("--plugin-dir"), "{script}");
        assert!(script.contains("exec claude \"$@\""), "{script}");
        let with_name = claude_command(None, Some(FILE), Some("mate"), None).unwrap();
        let script = script_of(
            &with_name,
            "sh -c '",
            "' sh '/w/example app/.orca/drops/prompt-0123.txt' 'mate'",
        );
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(!script.contains("--plugin-dir"), "{script}");
        assert!(script.contains("n=\"$2\""), "{script}");
        assert!(script.contains("exec claude -n \"$n\" \"$@\""), "{script}");
    }

    #[test]
    fn the_command_of_this_machine_holds_the_plugin_folder_and_the_prompt_file_and_never_the_prompt(
    ) {
        assert_eq!(
            claude_command(Some(PluginAt::Here(Path::new(DIR))), None, None, None).unwrap(),
            "claude --plugin-dir '/c/Application Support/jp.mysis.tsunagiai/lsp-plugin'"
        );
        let command =
            claude_command(Some(PluginAt::Here(Path::new(DIR))), Some(FILE), None, None).unwrap();
        let script = script_of(
            &command,
            "sh -c '",
            "' sh '/c/Application Support/jp.mysis.tsunagiai/lsp-plugin' '/w/example app/.orca/drops/prompt-0123.txt'",
        );
        // The script is the same for every prompt, and holds no quote and no backslash, which fish reads differently.
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(script.contains("exec claude --plugin-dir"), "{script}");
        // A quote in a path is closed, escaped and opened again, as every shell reads it.
        assert_eq!(
            claude_command(
                Some(PluginAt::Here(Path::new("/c/it's/p"))),
                None,
                None,
                None
            )
            .unwrap(),
            r"claude --plugin-dir '/c/it'\''s/p'"
        );
    }

    #[test]
    fn a_path_with_a_backslash_or_a_control_character_is_refused_because_fish_reads_it_differently()
    {
        for bad in ["/c/a\\b", "/c/a\\'b", "/c/a\nb", "/c/a\tb", "/c/a\u{1b}b"] {
            assert!(
                claude_command(None, Some(bad), None, None).is_err(),
                "{bad:?}"
            );
            assert!(
                claude_command(Some(PluginAt::Here(Path::new(bad))), None, None, None).is_err(),
                "{bad:?}"
            );
            assert!(
                claude_command(Some(PluginAt::Here(Path::new(DIR))), Some(bad), None, None)
                    .is_err(),
                "{bad:?}"
            );
            assert!(
                claude_command(
                    Some(PluginAt::OnServer(PluginKind::Lsp)),
                    Some(bad),
                    None,
                    None
                )
                .is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn the_command_of_a_saved_environment_asks_its_own_program_for_the_lsp_plugin_and_has_no_quote_inside_its_script(
    ) {
        let command =
            claude_command(Some(PluginAt::OnServer(PluginKind::Lsp)), None, None, None).unwrap();
        let script = script_of(&command, "exec sh -c '", "' sh");
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(
            script.contains(
                "m=\"$HOME/Library/Application Support/jp.mysis.tsunagiai/remote/tsunagiai-mcp\""
            ),
            "{script}"
        );
        // The program never reads the terminal: one of an older version serves in place of printing.
        assert!(
            script.contains("\"$m\" --lsp-plugin 2>/dev/null </dev/null"),
            "{script}"
        );
        // The file of the prompt follows the script as its argument, and no text of a prompt is in the line.
        let with_file = claude_command(
            Some(PluginAt::OnServer(PluginKind::Lsp)),
            Some(FILE),
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            with_file,
            format!("{command} '/w/example app/.orca/drops/prompt-0123.txt'")
        );
    }

    #[test]
    fn each_kind_of_plugin_has_its_flag_and_writes_its_own_folder_here() {
        assert_eq!(PluginKind::Lsp.flag(), "--lsp-plugin");
        let config = std::env::temp_dir().join(format!(
            "tsunagiai-orca-kind-{}-{}",
            std::process::id(),
            line!()
        ));
        let _ = std::fs::remove_dir_all(&config);
        let mcp = Path::new("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp");
        let lsp = PluginKind::Lsp.write_here(&config, mcp).unwrap();
        assert_eq!(lsp, config.join("lsp-plugin"));
        // On this machine the language servers' tools read and write this machine's settings.
        let json = std::fs::read_to_string(lsp.join(".mcp.json")).unwrap();
        assert!(json.contains("--lsp-local"), "{json}");
        std::fs::remove_dir_all(&config).unwrap();
    }

    /// A temporary home that holds a fake `claude` (it prints each of its arguments and a NUL), the program of `remote/` when `server` is given, and a prompt file under a folder with a blank and a quote in its name when `prompt` is given.
    struct Place {
        root: PathBuf,
        home: PathBuf,
        bin: PathBuf,
        file: PathBuf,
        written: bool,
    }

    fn place(name: &str, server: Option<&str>, prompt: Option<&str>) -> Place {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!(
            "tsunagiai-orca-command-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (home, bin) = (root.join("home"), root.join("bin"));
        let remote = home.join("Library/Application Support/jp.mysis.tsunagiai/remote");
        let drops = root.join("it's a worktree/.orca/drops");
        for dir in [&remote, &bin, &drops] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let script = |path: PathBuf, text: &str| {
            std::fs::write(&path, text).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        script(
            bin.join("claude"),
            "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\0' \"$a\"; done\n",
        );
        if let Some(body) = server {
            script(
                remote.join("tsunagiai-mcp"),
                &format!("#!/bin/sh\n{body}\n"),
            );
        }
        let file = drops.join("prompt-0123.txt");
        if let Some(text) = prompt {
            std::fs::write(&file, text).unwrap();
        }
        Place {
            root,
            home,
            bin,
            file,
            written: prompt.is_some(),
        }
    }

    /// The words that `claude` was started with when the shell `shell` was typed `command`. The terminal's input stays open while it runs, as a terminal's does, and the file of the prompt must be gone afterwards.
    fn words_of(shell: &str, command: &str, place: &Place) -> Vec<String> {
        use std::process::Stdio;
        let mut child = Command::new(shell)
            .args(["-c", command])
            .env("HOME", &place.home)
            .env("PATH", format!("{}:/usr/bin:/bin", place.bin.display()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let terminal = child.stdin.take();
        let out = child.wait_with_output().unwrap();
        drop(terminal);
        assert!(out.status.success(), "{shell}: {out:?}");
        assert!(
            !place.written || !place.file.exists(),
            "{shell}: the file stays"
        );
        String::from_utf8(out.stdout)
            .unwrap()
            .split_terminator('\0')
            .map(|word| word.replace(&place.home.display().to_string(), "HOME"))
            .collect()
    }

    /// The shells that are installed: a login shell can be any of them, and fish alone reads a backslash inside single quotes as an escape.
    fn shells() -> Vec<&'static str> {
        [
            "/bin/sh",
            "/bin/bash",
            "/bin/zsh",
            "/bin/dash",
            "/opt/homebrew/bin/fish",
            "/usr/local/bin/fish",
            "/usr/bin/fish",
        ]
        .into_iter()
        .filter(|shell| Path::new(shell).exists())
        .collect()
    }

    /// A prompt with what a shell reads: quotes, `$`, a backslash before a quote and a backslash pair (which fish reads inside single quotes), a newline, a glob and a command substitution.
    const NASTY: &str =
        "it's \"a\" $HOME `date` $(date) \\n * ~ ; rm -rf /\n\\' ; touch /tmp/pwned ; echo '\\\\\nsecond line";

    #[test]
    fn the_shell_starts_claude_without_plugin_and_reads_and_deletes_the_prompt_file() {
        for shell in shells() {
            let place = place("no-plugin", None, Some(NASTY));
            let file = place.file.display().to_string();
            let command = claude_command(None, Some(&file), None, None).unwrap();
            assert_eq!(words_of(shell, &command, &place), ["--", NASTY], "{shell}");
            // A prompt that looks like an option is the word after `--`, and the text keeps its line breaks.
            std::fs::write(&place.file, "--model x\nline 2\n").unwrap();
            assert_eq!(
                words_of(shell, &command, &place),
                ["--", "--model x\nline 2"],
                "{shell}"
            );
            // A file that is missing or empty gives claude no prompt.
            assert!(words_of(shell, &command, &place).is_empty(), "{shell}");
            std::fs::write(&place.file, "").unwrap();
            assert!(words_of(shell, &command, &place).is_empty(), "{shell}");
            // With no prompt there is no file, and the command is `claude` alone.
            let plain = claude_command(None, None, None, None).unwrap();
            assert!(words_of(shell, &plain, &place).is_empty(), "{shell}");
            assert!(!Path::new("/tmp/pwned").exists());
            std::fs::remove_dir_all(&place.root).unwrap();
        }
    }

    #[test]
    fn the_shell_starts_claude_with_the_plugin_folder_and_the_prompt_read_from_its_file() {
        for shell in shells() {
            let place = place("here", None, Some(NASTY));
            let file = place.file.display().to_string();
            let command = claude_command(
                Some(PluginAt::Here(Path::new(DIR))),
                Some(&file),
                None,
                None,
            )
            .unwrap();
            assert_eq!(
                words_of(shell, &command, &place),
                ["--plugin-dir", DIR, "--", NASTY],
                "{shell}"
            );
            // A prompt that looks like an option is the word after `--`, and the text keeps its line breaks.
            std::fs::write(&place.file, "--model x\nline 2\n").unwrap();
            assert_eq!(
                words_of(shell, &command, &place),
                ["--plugin-dir", DIR, "--", "--model x\nline 2"],
                "{shell}"
            );
            // A file that is missing or empty gives claude no prompt.
            assert_eq!(
                words_of(shell, &command, &place),
                ["--plugin-dir", DIR],
                "{shell}"
            );
            std::fs::write(&place.file, "").unwrap();
            assert_eq!(
                words_of(shell, &command, &place),
                ["--plugin-dir", DIR],
                "{shell}"
            );
            // With no prompt there is no file, and the command is `claude` alone.
            let plain =
                claude_command(Some(PluginAt::Here(Path::new(DIR))), None, None, None).unwrap();
            assert_eq!(
                words_of(shell, &plain, &place),
                ["--plugin-dir", DIR],
                "{shell}"
            );
            assert!(!Path::new("/tmp/pwned").exists());
            std::fs::remove_dir_all(&place.root).unwrap();
        }
    }

    #[test]
    fn the_shell_of_a_saved_environment_starts_claude_with_the_folder_its_program_printed_and_the_prompt_read_from_its_file(
    ) {
        let prints = "[ \"$1\" = --lsp-plugin ] || exit 2; echo \"$HOME/Library/Application Support/jp.mysis.tsunagiai/lsp-plugin\"";
        let dir = "HOME/Library/Application Support/jp.mysis.tsunagiai/lsp-plugin";
        for shell in shells() {
            let place = place("server", Some(prints), Some(NASTY));
            let file = place.file.display().to_string();
            assert_eq!(
                words_of(
                    shell,
                    &claude_command(
                        Some(PluginAt::OnServer(PluginKind::Lsp)),
                        Some(&file),
                        None,
                        None
                    )
                    .unwrap(),
                    &place
                ),
                ["--plugin-dir", dir, "--", NASTY],
                "{shell}"
            );
            assert_eq!(
                words_of(
                    shell,
                    &claude_command(Some(PluginAt::OnServer(PluginKind::Lsp)), None, None, None)
                        .unwrap(),
                    &place
                ),
                ["--plugin-dir", dir],
                "{shell}"
            );
            std::fs::remove_dir_all(&place.root).unwrap();
        }
    }

    /// A session name with what a shell reads: quotes, `$`, a glob, a command substitution and spaces (no backslash, no control character: `teammate::check_name` refuses them).
    const NAMED: &str = "it's \"a\" $HOME `date` $(date) * ~ ; touch /tmp/pwned-name ; echo";

    #[test]
    fn the_shell_starts_claude_with_the_name_before_the_prompt_whichever_shell_it_is() {
        let prints = "[ \"$1\" = --lsp-plugin ] || exit 2; echo \"$HOME/Library/Application Support/jp.mysis.tsunagiai/lsp-plugin\"";
        let dir = "HOME/Library/Application Support/jp.mysis.tsunagiai/lsp-plugin";
        for shell in shells() {
            let place = place("named", Some(prints), Some(NASTY));
            let file = place.file.display().to_string();
            let plain = |file: Option<&str>| claude_command(None, file, Some(NAMED), None).unwrap();
            let here = |file: Option<&str>| {
                claude_command(
                    Some(PluginAt::Here(Path::new(DIR))),
                    file,
                    Some(NAMED),
                    None,
                )
                .unwrap()
            };
            let server = |file: Option<&str>| {
                claude_command(
                    Some(PluginAt::OnServer(PluginKind::Lsp)),
                    file,
                    Some(NAMED),
                    None,
                )
                .unwrap()
            };
            assert_eq!(
                words_of(shell, &plain(Some(&file)), &place),
                ["-n", NAMED, "--", NASTY],
                "{shell}"
            );
            std::fs::write(&place.file, NASTY).unwrap();
            assert_eq!(
                words_of(shell, &here(Some(&file)), &place),
                ["--plugin-dir", DIR, "-n", NAMED, "--", NASTY],
                "{shell}"
            );
            // The command reads the file and deletes it, so it is written again for each run.
            std::fs::write(&place.file, NASTY).unwrap();
            assert_eq!(
                words_of(shell, &server(Some(&file)), &place),
                ["--plugin-dir", dir, "-n", NAMED, "--", NASTY],
                "{shell}"
            );
            // With no prompt (no file, or an empty word for it) the name is still passed.
            assert_eq!(
                words_of(shell, &plain(None), &place),
                ["-n", NAMED],
                "{shell}"
            );
            assert_eq!(
                words_of(shell, &here(None), &place),
                ["--plugin-dir", DIR, "-n", NAMED],
                "{shell}"
            );
            assert_eq!(
                words_of(shell, &server(None), &place),
                ["--plugin-dir", dir, "-n", NAMED],
                "{shell}"
            );
            assert!(!Path::new("/tmp/pwned-name").exists());
            std::fs::remove_dir_all(&place.root).unwrap();
        }
    }

    #[test]
    fn a_name_is_a_word_of_the_command_after_the_file_and_the_script_has_no_quote_or_backslash() {
        let command = claude_command(
            Some(PluginAt::Here(Path::new(DIR))),
            Some(FILE),
            Some("mate"),
            None,
        )
        .unwrap();
        let script = script_of(
            &command,
            "sh -c '",
            "' sh '/c/Application Support/jp.mysis.tsunagiai/lsp-plugin' '/w/example app/.orca/drops/prompt-0123.txt' 'mate'",
        );
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(script.contains("-n \"$n\""), "{script}");
        assert_eq!(
            claude_command(
                Some(PluginAt::Here(Path::new(DIR))),
                None,
                Some("it's"),
                None
            )
            .unwrap(),
            r"claude --plugin-dir '/c/Application Support/jp.mysis.tsunagiai/lsp-plugin' -n 'it'\''s'"
        );
        // On a saved environment's PC the name is the second word, and a missing prompt is an empty first word.
        let remote = claude_command(
            Some(PluginAt::OnServer(PluginKind::Lsp)),
            None,
            Some("mate"),
            None,
        )
        .unwrap();
        let script = script_of(&remote, "exec sh -c '", "' sh '' 'mate'");
        assert!(!script.contains('\'') && !script.contains('\\'), "{script}");
        assert!(script.contains("n=\"$2\""), "{script}");
        assert_eq!(script.matches("-n \"$n\"").count(), 2, "{script}");
        for bad in ["a\\b", "a\nb"] {
            assert!(
                claude_command(None, None, Some(bad), None).is_err(),
                "{bad:?}"
            );
            assert!(
                claude_command(Some(PluginAt::Here(Path::new(DIR))), None, Some(bad), None)
                    .is_err(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_saved_environment_whose_program_is_missing_or_cannot_write_the_plugin_starts_claude_without_it(
    ) {
        for shell in shells() {
            // No program on that PC.
            let missing = place("missing", None, Some(NASTY));
            let file = missing.file.display().to_string();
            assert_eq!(
                words_of(
                    shell,
                    &claude_command(
                        Some(PluginAt::OnServer(PluginKind::Lsp)),
                        Some(&file),
                        None,
                        None
                    )
                    .unwrap(),
                    &missing
                ),
                ["--", NASTY],
                "{shell}"
            );
            assert!(words_of(
                shell,
                &claude_command(Some(PluginAt::OnServer(PluginKind::Lsp)), None, None, None)
                    .unwrap(),
                &missing
            )
            .is_empty());
            std::fs::remove_dir_all(&missing.root).unwrap();
            // A program that fails.
            let fails = place("fails", Some("echo broken >&2; exit 1"), Some("go"));
            let file = fails.file.display().to_string();
            assert_eq!(
                words_of(
                    shell,
                    &claude_command(
                        Some(PluginAt::OnServer(PluginKind::Lsp)),
                        Some(&file),
                        None,
                        None
                    )
                    .unwrap(),
                    &fails
                ),
                ["--", "go"],
                "{shell}"
            );
            std::fs::remove_dir_all(&fails.root).unwrap();
            // A program of an older version, which serves in place of printing and reads the terminal's input for ever: it gets none.
            let serves = place("serves", Some("cat > /dev/null"), None);
            assert!(
                words_of(
                    shell,
                    &claude_command(Some(PluginAt::OnServer(PluginKind::Lsp)), None, None, None)
                        .unwrap(),
                    &serves
                )
                .is_empty(),
                "{shell}"
            );
            std::fs::remove_dir_all(&serves.root).unwrap();
        }
    }

    #[test]
    fn a_handoff_destination_is_a_new_session() {
        let new: OrcaDestination =
            serde_json::from_value(json!({"kind": "new", "path": "/w"})).unwrap();
        assert_eq!(new, OrcaDestination::New { path: "/w".into() });
        assert!(serde_json::from_value::<OrcaDestination>(
            json!({"kind": "existing", "handle": "term_1"})
        )
        .is_err());
    }

    #[test]
    fn a_handoff_refuses_a_blank_instruction_before_it_runs_anything() {
        let destination = OrcaDestination::New { path: "/w".into() };
        assert_eq!(
            handoff(&destination, " \n", &[], &["a".into()], None, None).unwrap_err(),
            "指示を書いてください"
        );
    }

    #[test]
    fn a_handoff_checks_its_destination_like_a_launch() {
        let context = HandoffContext {
            kind: crate::orca_handoff::HandoffKind::Slack,
            title: "t".into(),
            body: "b".into(),
        };
        let bad_path = OrcaDestination::New {
            path: "relative".into(),
        };
        assert!(
            handoff(&bad_path, "i", &[], &["s".into()], Some(&context), None)
                .unwrap_err()
                .contains("worktree")
        );
    }

    #[test]
    fn the_text_is_joined_to_its_flag() {
        assert_eq!(
            send_args("term_1", "--json", None),
            [
                "terminal",
                "send",
                "--terminal",
                "term_1",
                "--text=--json",
                "--enter",
                "--json"
            ]
        );
        assert_eq!(
            send_args("term_1", "a b\nc", Some("Studio")),
            [
                "terminal",
                "send",
                "--terminal",
                "term_1",
                "--text=a b\nc",
                "--enter",
                "--json",
                "--environment=Studio"
            ]
        );
        // A launch is a terminal that runs the command (A-6): no `agent launch`, so that `claude` can be given the plugin.
        assert_eq!(
            launch_args("/work/a", "claude --plugin-dir '/c/p'", None),
            [
                "terminal",
                "create",
                "--worktree",
                "path:/work/a",
                "--command",
                "claude --plugin-dir '/c/p'",
                "--json"
            ]
        );
        assert_eq!(
            launch_args("/work/a", "claude", Some("Studio"))
                .last()
                .unwrap(),
            "--environment=Studio"
        );
        // A command that looks like an option stays the one argument that follows its flag.
        let args = launch_args("/work/a", "--json", None);
        assert_eq!(args[4..6], ["--command", "--json"]);
    }

    #[test]
    fn the_installed_agents_are_asked_for_with_the_environment_last() {
        assert_eq!(agents_args(None), ["agent", "installed", "--json"]);
        assert_eq!(
            agents_args(Some("Studio")),
            ["agent", "installed", "--json", "--environment=Studio"]
        );
    }

    #[test]
    fn an_agent_is_launched_as_a_terminal_with_its_id_joined_to_its_flag() {
        assert_eq!(
            agent_launch_args("/work/a", "antigravity", None),
            [
                "agent",
                "launch",
                "--agent=antigravity",
                "--worktree",
                "path:/work/a",
                "--surface",
                "terminal",
                "--json"
            ]
        );
        assert_eq!(
            agent_launch_args("/work/a", "codex", Some("Studio"))
                .last()
                .unwrap(),
            "--environment=Studio"
        );
        // A path that looks like an option stays joined to its selector.
        assert_eq!(
            agent_launch_args("/work/--json", "codex", None)[4],
            "path:/work/--json"
        );
    }

    #[test]
    fn an_agent_teammate_is_launched_with_its_prompt_as_one_word_before_the_json_flag() {
        assert_eq!(
            agent_launch_args_with("/work/a", "antigravity", Some("do it\nnow"), None),
            [
                "agent",
                "launch",
                "--agent=antigravity",
                "--worktree",
                "path:/work/a",
                "--surface",
                "terminal",
                "--prompt=do it\nnow",
                "--json"
            ]
        );
        // A prompt that looks like an option, or holds shell words, stays inside its one argument.
        let args = agent_launch_args_with("/work/a", "antigravity", Some("--help; $(x) 'y'"), None);
        assert_eq!(args[7], "--prompt=--help; $(x) 'y'");
        assert_eq!(args.len(), 9);
        // With no prompt it is the launch of A-16, unchanged.
        assert_eq!(
            agent_launch_args_with("/work/a", "codex", None, Some("Studio")),
            agent_launch_args("/work/a", "codex", Some("Studio"))
        );
        assert!(!agent_launch_args("/work/a", "codex", None)
            .iter()
            .any(|a| a.starts_with("--prompt")));
    }

    #[test]
    fn a_message_is_sent_with_its_subject_as_one_word_and_its_body_from_stdin() {
        assert_eq!(
            orchestration_send_args("term_to", "term_from", "hello", "question", None),
            [
                "orchestration",
                "send",
                "--to",
                "term_to",
                "--from",
                "term_from",
                "--type",
                "question",
                "--subject=hello",
                "--body-file",
                "-",
                "--json"
            ]
        );
        // A subject that looks like an option, or holds shell words, stays inside its one argument, and no body is in the arguments.
        let args =
            orchestration_send_args("term_to", "term_from", "--json; $(x) 'y'", "question", None);
        assert_eq!(args[8], "--subject=--json; $(x) 'y'");
        assert_eq!(args.len(), 12);
        // A `worker_done` carries the outcome that Orca asks of it, and a `status` only its type.
        let done = orchestration_send_args("term_to", "term_from", "s", "worker_done", None);
        assert_eq!(
            done[6..10],
            ["--type", "worker_done", "--outcome", "succeeded"]
        );
        assert_eq!(done.len(), 14);
        let status = orchestration_send_args("term_to", "term_from", "s", "status", None);
        assert_eq!(status[6..8], ["--type", "status"]);
        assert!(!status.iter().any(|a| a == "--outcome"));
        assert_eq!(
            orchestration_check_args("term_me", None),
            ["orchestration", "check", "--terminal", "term_me", "--json"]
        );
    }

    #[test]
    fn the_talk_and_the_check_of_a_saved_environment_run_in_its_orca() {
        let sent = orchestration_send_args("term_to", "term_from", "s", "question", Some("pc"));
        assert_eq!(sent[sent.len() - 2..], ["--json", "--environment=pc"]);
        assert_eq!(sent[8], "--subject=s");
        let done = orchestration_send_args("term_to", "term_from", "s", "worker_done", Some("pc"));
        assert_eq!(done.last().unwrap(), "--environment=pc");
        assert_eq!(
            orchestration_check_args("term_me", Some("pc")),
            [
                "orchestration",
                "check",
                "--terminal",
                "term_me",
                "--json",
                "--environment=pc"
            ]
        );
        // This Mac's arguments carry no environment.
        assert!(!orchestration_check_args("term_me", None)
            .iter()
            .any(|a| a.starts_with("--environment")));
    }

    #[test]
    fn the_state_of_a_terminals_agent_is_the_live_one_at_its_address_on_this_mac() {
        let ps = json!({"worktrees": [
            {"path": "/w/a", "agents": [
                {"address": "term_a", "hasLivePty": true, "state": "working", "stateStartedAt": 1_700},
                {"address": "term_b", "hasLivePty": false, "state": "done", "stateStartedAt": 5},
            ]},
            {"path": "/w/b", "agents": [
                {"address": "term_c", "hasLivePty": true, "state": "waiting\nx"},
                {"paneKey": "no-address", "hasLivePty": true, "state": "working"},
            ]},
            {"path": "/w/ssh", "hostId": "ssh-1", "agents": [
                {"address": "term_d", "hasLivePty": true, "state": "working"},
            ]},
        ]});
        assert_eq!(
            agent_state_of(&ps, "term_a"),
            Some(AgentState {
                state: "working".into(),
                started_at: 1_700
            })
        );
        // A state is the first line of its text, and a time that is absent is 0.
        assert_eq!(
            agent_state_of(&ps, "term_c"),
            Some(AgentState {
                state: "waiting".into(),
                started_at: 0
            })
        );
        // A closed agent (no live pty), an SSH host's agent, an unknown handle and an empty list give none.
        for handle in ["term_b", "term_d", "term_zzz", ""] {
            assert_eq!(agent_state_of(&ps, handle), None, "{handle:?}");
        }
        assert_eq!(agent_state_of(&json!({}), "term_a"), None);
        assert!(teammate_screen("not-a-handle", None).is_err());
        assert!(teammate_screen("not-a-handle", Some("pc")).is_err());
    }

    #[test]
    fn a_message_with_a_wrong_handle_is_refused_before_it_asks_orca() {
        assert!(orchestration_send("--json", "term_from", "s", "b", "question", None).is_err());
        assert!(orchestration_send("term_to", "x y", "s", "b", "question", None).is_err());
        assert!(
            orchestration_send("--json", "term_from", "s", "b", "question", Some("pc")).is_err()
        );
        // A type that Orca would take but A-59 does not offer is refused too, and nothing is run.
        for kind in ["handoff", "question --x", ""] {
            assert!(orchestration_send("term_to", "term_from", "s", "b", kind, None).is_err());
        }
        assert!(orchestration_check("not-a-handle", None).is_err());
        assert!(orchestration_check("not-a-handle", Some("pc")).is_err());
    }

    #[test]
    fn an_agent_teammate_refuses_claude_a_bad_id_and_a_blank_prompt_before_it_asks_orca() {
        for (agent, prompt) in [
            ("claude", "p"),
            ("", "p"),
            ("-x", "p"),
            ("antigravity", "  "),
        ] {
            assert!(
                launch_agent_teammate("/work/a", agent, prompt).is_err(),
                "{agent:?} {prompt:?}"
            );
        }
    }

    #[test]
    fn the_installed_agents_are_read_from_the_result_and_odd_entries_are_dropped() {
        let result = json!({"agents": [
            {"id": "claude", "name": "Claude", "default": true},
            {"id": "antigravity", "name": "Antigravity", "default": false},
            {"id": "codex"},
            {"id": "Bad_ID", "name": "Bad"},
            {"id": "--json", "name": "Option"},
            {"id": "", "name": "Empty"},
            {"name": "No id"},
            "text",
            null,
        ]});
        let agents = agents_of(&result);
        assert_eq!(
            agents,
            [
                OrcaAgent {
                    id: "claude".into(),
                    name: "Claude".into(),
                    default: true
                },
                OrcaAgent {
                    id: "antigravity".into(),
                    name: "Antigravity".into(),
                    default: false
                },
                // A name the entry lacks is its id.
                OrcaAgent {
                    id: "codex".into(),
                    name: "codex".into(),
                    default: false
                },
            ]
        );
        assert!(agents_of(&Value::Null).is_empty());
        assert!(agents_of(&json!({"agents": "none"})).is_empty());
        assert!(agents_of(&json!({"agents": []})).is_empty());
    }

    #[test]
    fn an_agent_id_is_a_short_lowercase_word_and_claude_is_not_launched_here() {
        for id in ["claude", "codex", "a", "0", "gemini-cli", "x1-y2"] {
            assert!(check_agent_id(id).is_ok(), "{id}");
        }
        for id in [
            "",
            "-a",
            "A",
            "a_b",
            "a b",
            "a=b",
            "--json",
            "a\u{3042}",
            "a\n",
            &"a".repeat(65),
        ] {
            assert!(check_agent_id(id).is_err(), "{id:?}");
        }
        assert!(check_agent_id(&"a".repeat(64)).is_ok());
        assert!(check_launch_agent("antigravity").is_ok());
        assert!(check_launch_agent("claude").is_err());
        assert!(check_launch_agent("").is_err());
    }

    #[test]
    fn a_launched_agent_is_followed_by_its_handle_and_pane() {
        let terminal = json!({"outcome": {"kind": "terminal", "handle": "term_9", "paneKey": "tab1:leaf1"}, "worktreeId": "w"});
        assert_eq!(
            agent_started_of(&terminal),
            OrcaStarted {
                pane_key: Some("tab1:leaf1".into()),
                handle: Some("term_9".into())
            }
        );
        // A chat session has no terminal to follow.
        let structured =
            json!({"outcome": {"kind": "structured", "handle": "term_9", "sessionId": "s"}});
        assert_eq!(agent_started_of(&structured), OrcaStarted::default());
        // A field that is absent, empty or not in the shape of a handle or a pane is none.
        let odd = json!({"outcome": {"kind": "terminal", "handle": "--json", "paneKey": "a b"}});
        assert_eq!(agent_started_of(&odd), OrcaStarted::default());
        let part = json!({"outcome": {"kind": "terminal", "handle": "term_9"}});
        assert_eq!(
            agent_started_of(&part),
            OrcaStarted {
                pane_key: None,
                handle: Some("term_9".into())
            }
        );
        for empty in [
            Value::Null,
            json!({}),
            json!({"outcome": null}),
            json!({"outcome": "x"}),
            json!([]),
        ] {
            assert_eq!(agent_started_of(&empty), OrcaStarted::default());
        }
    }

    #[test]
    fn a_saved_target_stays_while_it_is_listed() {
        let saved = vec!["Studio".to_owned(), "Lab".to_owned()];
        let env = |name: &str| Saved::Target(Target::Environment { name: name.into() });
        assert_eq!(resolve_target(&env("Lab"), &saved), Ok(Some("Lab".into())));
        assert_eq!(
            resolve_target(&Saved::Target(Target::Local), &saved),
            Ok(None)
        );
        assert_eq!(resolve_target(&Saved::Target(Target::Local), &[]), Ok(None));
    }

    #[test]
    fn only_a_missing_file_chooses_the_target_by_itself() {
        let saved = vec!["Studio".to_owned(), "Lab".to_owned()];
        assert_eq!(
            resolve_target(&Saved::Nothing, &saved),
            Ok(Some("Studio".into()))
        );
        assert_eq!(resolve_target(&Saved::Nothing, &[]), Ok(None));
    }

    #[test]
    fn a_target_that_is_gone_or_a_file_that_is_broken_does_not_switch_by_itself() {
        let saved = vec!["Studio".to_owned()];
        let lost = Err("保存した接続先が見つかりません".to_owned());
        let gone = Saved::Target(Target::Environment {
            name: "Gone".into(),
        });
        assert_eq!(resolve_target(&gone, &saved), lost);
        assert_eq!(resolve_target(&gone, &[]), lost);
        assert_eq!(resolve_target(&Saved::Unusable, &saved), lost);
        // With no environment saved there is nothing else to choose.
        assert_eq!(resolve_target(&Saved::Unusable, &[]), Ok(None));
        assert_eq!(saved_name(&gone).as_deref(), Some("Gone"));
        assert_eq!(saved_name(&Saved::Unusable), None);
        assert_eq!(saved_name(&Saved::Target(Target::Local)), None);
    }

    #[test]
    fn the_target_setting_reads_what_it_says_and_nothing_else() {
        assert_eq!(
            parse_target(r#"{"kind":"local"}"#),
            Saved::Target(Target::Local)
        );
        assert_eq!(
            parse_target(r#"{"kind":"environment","name":"Studio"}"#),
            Saved::Target(Target::Environment {
                name: "Studio".into()
            })
        );
        for text in [
            "",
            "{",
            "{}",
            r#"{"kind":"remote"}"#,
            r#"{"kind":"environment"}"#,
        ] {
            assert_eq!(parse_target(text), Saved::Unusable, "{text}");
        }
    }

    #[test]
    fn the_target_load_gives_what_the_file_says() {
        let dir = std::env::temp_dir().join(format!("tsunagiai-orca-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(load_target(&dir), Saved::Nothing);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"kind":"environment","name":"Studio"}"#,
        )
        .unwrap();
        assert_eq!(
            load_target(&dir),
            Saved::Target(Target::Environment {
                name: "Studio".into()
            })
        );
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"kind":"local"}"#).unwrap();
        assert_eq!(load_target(&dir), Saved::Target(Target::Local));
        // A file that exists but cannot be used is not "nothing saved".
        std::fs::write(dir.join(SETTINGS_FILE), "{").unwrap();
        assert_eq!(load_target(&dir), Saved::Unusable);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---- A-8: statuses, projects, terminals ----

    #[test]
    fn an_orca_state_is_the_status_of_its_icon() {
        use OrcaStatus::*;
        for (word, status) in [
            ("waiting", Question),
            ("blocked", Question),
            ("permission", Question),
            ("failed", Failed),
            ("working", Working),
            ("monitoring", Monitoring),
            ("interrupted", Interrupted),
            ("unconfirmed", Interrupted),
            ("done", Done),
            ("active", Done),
            ("inactive", Idle),
        ] {
            assert_eq!(status_of(word, Idle), status, "{word}");
        }
        // A word not known yet, or none, is what the caller says: running for an agent, idle for a worktree.
        assert_eq!(status_of("something-new", Working), Working);
        assert_eq!(status_of("", Idle), Idle);
    }

    #[test]
    fn the_rank_is_orcas_with_the_question_first() {
        use OrcaStatus::*;
        let ranked = [
            Question,
            Failed,
            Working,
            Monitoring,
            Interrupted,
            Done,
            Idle,
        ];
        assert!(ranked.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn an_interrupted_agent_is_interrupted_unless_it_waits_or_failed() {
        let with = |state: &str, interrupted: bool| {
            agent_status(&json!({"state": state, "interrupted": interrupted}))
        };
        assert_eq!(with("working", true), OrcaStatus::Interrupted);
        assert_eq!(with("done", true), OrcaStatus::Interrupted);
        assert_eq!(with("waiting", true), OrcaStatus::Question);
        assert_eq!(with("failed", true), OrcaStatus::Failed);
        assert_eq!(with("working", false), OrcaStatus::Working);
        // No state and a state not known yet are running, as in A-6.
        assert_eq!(agent_status(&json!({})), OrcaStatus::Working);
        assert_eq!(with("something-new", false), OrcaStatus::Working);
    }

    #[test]
    fn a_worktree_takes_its_sidebar_status_then_its_status() {
        let status = |w: Value| worktree_status(&w);
        assert_eq!(
            status(json!({"sidebarStatus": "working", "status": "inactive"})),
            OrcaStatus::Working
        );
        assert_eq!(status(json!({"status": "active"})), OrcaStatus::Done);
        assert_eq!(
            status(json!({"sidebarStatus": "something-new"})),
            OrcaStatus::Idle
        );
        assert_eq!(status(json!({})), OrcaStatus::Idle);
    }

    #[test]
    fn a_listed_worktree_has_the_highest_rank_of_itself_and_its_live_top_level_agents() {
        let doc = json!({"worktrees": [
            {"path": "/w/a", "sidebarStatus": "working", "agents": [
                {"state": "waiting", "hasLivePty": true, "parentPaneKey": null},
                {"state": "failed", "hasLivePty": true, "parentPaneKey": "t:l"}]},
            {"path": "/w/b", "sidebarStatus": "inactive", "agents": [
                {"state": "done", "hasLivePty": false, "parentPaneKey": null}]},
            {"path": "/w/c", "isArchived": true, "sidebarStatus": "done", "agents": []},
        ]});
        let listed: Vec<(OrcaStatus, bool)> = worktrees_of(&doc)
            .iter()
            .map(|w| (w.status, w.archived))
            .collect();
        // A dispatched child (its `parentPaneKey` is the dispatching pane) and an agent with no live pty count for nothing; an archived worktree is kept for a launch and says so.
        assert_eq!(
            listed,
            [
                (OrcaStatus::Question, false),
                (OrcaStatus::Idle, false),
                (OrcaStatus::Done, true)
            ]
        );
    }

    #[test]
    fn a_row_carries_its_status_and_project() {
        let a = agent("tabA:leaf1", "waiting");
        let row = &rows_of(&ps(&[a]), &terminals())[0];
        assert_eq!(row.status, OrcaStatus::Question);
        assert_eq!(row.project_key, "repo1");
        // The group still follows A-6: waiting is 入力待ち whatever the icon.
        assert_eq!(row.group, OrcaGroup::Waiting);
    }

    /// Two repositories of this machine (one archived worktree), a worktree of an SSH host, and one that is not a repository's.
    fn projects_doc() -> Value {
        json!({"worktrees": [
            {"path": "/work/a", "repo": "alpha", "repoId": "ra", "displayName": "main", "hostId": "local",
             "isArchived": false, "sidebarStatus": "inactive", "lastActivityAt": 1_000, "agents": []},
            {"path": "/work/a2", "repo": "alpha", "repoId": "ra", "displayName": "feat/x", "hostId": "local",
             "isArchived": false, "sidebarStatus": "working", "lastActivityAt": 5_000,
             "agents": [{"parentPaneKey": null, "hasLivePty": true, "state": "waiting", "agentType": "claude"}]},
            {"path": "/work/old", "repo": "alpha", "repoId": "ra", "displayName": "old", "hostId": "local",
             "isArchived": true, "sidebarStatus": "failed", "lastActivityAt": 9_000, "agents": []},
            {"path": "/work/b", "repo": "beta", "repoId": "rb", "displayName": "main", "hostId": "local",
             "isArchived": false, "sidebarStatus": "inactive", "lastActivityAt": 3_000, "agents": []},
            {"path": "/work/only-archived", "repo": "gamma", "repoId": "rg", "displayName": "main", "hostId": "local",
             "isArchived": true, "agents": []},
            {"path": "/home/e", "repo": "alpha", "repoId": "ra", "displayName": "main", "hostId": "ssh-1",
             "isArchived": false, "sidebarStatus": "done", "lastActivityAt": 2_000,
             "agents": [{"parentPaneKey": null, "hasLivePty": true, "state": "working", "agentType": "claude"}]},
            {"path": "/work/no-repo", "repo": "x", "displayName": "main", "hostId": "local"},
        ]})
    }

    /// The Claude row of the pane `tc:lc` (`/work/a2`), holding the handle of the terminal of that pane in `terminals`.
    fn claude_rows(terminals: &Value) -> Vec<OrcaRow> {
        rows_of(
            &json!({"worktrees": [{
                "path": "/work/a2", "repo": "alpha", "repoId": "ra", "displayName": "feat/x",
                "agents": [{"paneKey": "tc:lc", "parentPaneKey": null, "hasLivePty": true, "state": "waiting", "agentType": "claude"}],
            }]}),
            terminals,
        )
    }

    fn plain_doc() -> Value {
        json!({"terminals": [
            {"handle": "term_sh", "worktreePath": "/work/b", "title": "zsh", "orphaned": false},
            {"handle": "term_codex", "worktreePath": "/work/a", "title": "codex", "agentIdentity": "codex"},
            {"handle": "term_claude", "tabId": "tc", "leafId": "lc", "worktreePath": "/work/a2", "agentIdentity": "claude"},
            {"handle": "term_orphan", "worktreePath": "/work/a", "orphaned": true},
            {"handle": "term_float", "worktreeId": "global-floating-terminal", "worktreePath": ""},
            {"handle": "term_unlisted", "worktreePath": "/work/elsewhere"},
            {"handle": "term_old", "worktreePath": "/work/old", "title": "archived"},
            {"worktreePath": "/work/a"},
            {"handle": "term_remote", "worktreePath": "/home/e", "title": "ssh shell"},
            {"handle": "term_notitle", "worktreePath": "/work/a"},
        ]})
    }

    #[test]
    fn a_plain_terminal_is_one_that_is_not_claudes_in_a_listed_worktree() {
        let rows = claude_rows(&plain_doc());
        let plain = plain_terminals_of(&projects_doc(), &plain_doc(), &rows);
        let handles: Vec<_> = plain.iter().map(|t| t.handle.as_str()).collect();
        // The one a Claude row holds, an orphaned one, the floating one, one outside a listed worktree, one with no handle, one in an archived worktree and one of an SSH host are left out.
        assert_eq!(handles, ["term_sh", "term_codex", "term_notitle"]);
        assert_eq!(
            plain[0],
            OrcaTerminal {
                handle: "term_sh".into(),
                title: "zsh".into(),
                branch: "main".into(),
                project_key: "rb".into(),
                path: "/work/b".into(),
                ended: false,
                environment: None,
            }
        );
        assert_eq!(plain[1].project_key, "ra");
        assert_eq!(plain[1].path, "/work/a");
        assert_eq!(plain[2].title, "");
        assert!(plain_terminals_of(&projects_doc(), &Value::Null, &[]).is_empty());
        assert!(plain_terminals_of(&Value::Null, &plain_doc(), &rows).is_empty());
        // With no row, the terminal that Orca calls Claude's is a plain one: the kind is the row's.
        let all = plain_terminals_of(&projects_doc(), &plain_doc(), &[]);
        assert!(all.iter().any(|t| t.handle == "term_claude"));
    }

    #[test]
    fn a_terminal_orca_says_ended_is_listed_as_ended() {
        let doc = json!({"terminals": [
            {"handle": "term_live", "worktreePath": "/work/a", "connected": true, "writable": true},
            {"handle": "term_bare", "worktreePath": "/work/a"},
            {"handle": "term_gone", "worktreePath": "/work/a", "connected": false, "writable": false},
            {"handle": "term_cause", "worktreePath": "/work/a", "connected": true, "writable": true, "exitCause": {"kind": "exited", "code": 0}},
            {"handle": "term_no_input", "worktreePath": "/work/a", "connected": true, "writable": false},
            {"handle": "term_lost", "worktreePath": "/work/a", "connected": false, "writable": true},
            {"handle": "term_null_cause", "worktreePath": "/work/a", "exitCause": null},
        ]});
        let plain = plain_terminals_of(&projects_doc(), &doc, &[]);
        let ended: Vec<_> = plain.iter().map(|t| (t.handle.as_str(), t.ended)).collect();
        // Only both fields false, or a cause, is the end: a field that is absent or null says nothing.
        assert_eq!(
            ended,
            [
                ("term_live", false),
                ("term_bare", false),
                ("term_gone", true),
                ("term_cause", true),
                ("term_no_input", false),
                ("term_lost", false),
                ("term_null_cause", false),
            ]
        );
    }

    #[test]
    fn an_ended_terminal_counts_as_a_session_but_not_as_a_green_dot() {
        let ended = json!({"terminals": [
            {"handle": "term_gone", "worktreePath": "/work/b", "connected": false, "writable": false},
        ]});
        let projects = project_lists(&projects_doc(), &ended);
        // beta stays idle, with its one session: the ended terminal is a tab, and no activity.
        assert_eq!(
            (projects[1].sessions, projects[1].status),
            (1, OrcaStatus::Idle)
        );
        let both = json!({"terminals": [
            {"handle": "term_gone", "worktreePath": "/work/b", "connected": false, "writable": false},
            {"handle": "term_sh", "worktreePath": "/work/b"},
        ]});
        let projects = project_lists(&projects_doc(), &both);
        assert_eq!(
            (projects[1].sessions, projects[1].status),
            (2, OrcaStatus::Done)
        );
    }

    /// Where the terminal `handle` shows in one read: how many Claude rows hold it, and how many plain terminals are it.
    fn appearances(ps: &Value, terminals: &Value, handle: &str) -> (usize, usize) {
        let rows = rows_of(ps, terminals);
        let plain = plain_terminals_of(ps, terminals, &rows);
        (
            rows.iter()
                .filter(|r| r.handle.as_deref() == Some(handle))
                .count(),
            plain.iter().filter(|t| t.handle == handle).count(),
        )
    }

    #[test]
    fn a_terminal_is_in_exactly_one_kind_in_every_state_between_the_lists() {
        // `orca terminal list` takes the kind from the process or the title; `worktree ps` has the agent only after a hook of Claude came.
        let ps_of = |agent: Option<Value>| {
            json!({"worktrees": [{
                "path": "/work/a", "repo": "alpha", "repoId": "ra", "displayName": "main",
                "agents": agent.into_iter().collect::<Vec<_>>(),
            }]})
        };
        let live = |pane_key: &str, live: bool, parent: Value| {
            json!({"paneKey": pane_key, "parentPaneKey": parent, "hasLivePty": live,
                   "state": "working", "agentType": "claude"})
        };
        let terminal = |identity: Value| {
            json!({"terminals": [{"handle": "term_x", "tabId": "t", "leafId": "l",
                   "worktreePath": "/work/a", "agentIdentity": identity}]})
        };
        // (the agent of ps, the agentIdentity of the terminal list, the result: (rows, plain))
        let cases = [
            (
                "both say Claude",
                Some(live("t:l", true, Value::Null)),
                json!("claude"),
                (1, 0),
            ),
            (
                "the list says Claude, ps has no agent yet",
                None,
                json!("claude"),
                (0, 1),
            ),
            (
                "ps has the agent, the list does not say Claude yet",
                Some(live("t:l", true, Value::Null)),
                Value::Null,
                (1, 0),
            ),
            (
                "ps has the agent, the list says another agent",
                Some(live("t:l", true, Value::Null)),
                json!("codex"),
                (1, 0),
            ),
            (
                "the agent has no live pty any more",
                Some(live("t:l", false, Value::Null)),
                json!("claude"),
                (0, 1),
            ),
            (
                "the agent is of another pane",
                Some(live("u:m", true, Value::Null)),
                json!("claude"),
                (0, 1),
            ),
            (
                "the agent is a dispatched child with its own pane",
                Some(live("t:l", true, json!("p:q"))),
                json!("claude"),
                (1, 0),
            ),
            ("a shell, no agent", None, Value::Null, (0, 1)),
            ("another agent, no Claude row", None, json!("codex"), (0, 1)),
        ];
        for (name, agent, identity, want) in cases {
            assert_eq!(
                appearances(&ps_of(agent), &terminal(identity), "term_x"),
                want,
                "{name}"
            );
        }
    }

    fn project_lists(doc: &Value, plain: &Value) -> Vec<OrcaProject> {
        let rows = claude_rows(plain);
        let plain = plain_terminals_of(doc, plain, &rows);
        projects_of(doc, &rows, &plain)
    }

    #[test]
    fn projects_are_the_repositories_of_this_machine_newest_first() {
        let projects = project_lists(&projects_doc(), &Value::Null);
        let names: Vec<_> = projects
            .iter()
            .map(|p| (p.key.as_str(), p.name.as_str(), p.at_ms))
            .collect();
        // The archived worktree makes no project and does not move the activity of its repository; a repository with no id has none.
        assert_eq!(names, [("ra", "alpha", 5_000), ("rb", "beta", 3_000)]);
    }

    #[test]
    fn working_projects_come_first_and_each_part_is_newest_first() {
        let worktree = |repo: &str, host: &str, status: &str, at: u64| {
            json!({"path": format!("/w/{repo}"), "repo": repo, "repoId": repo, "displayName": "main", "hostId": host,
                   "isArchived": false, "sidebarStatus": status, "lastActivityAt": at, "agents": []})
        };
        let doc = json!({"worktrees": [
            worktree("old-working", "local", "working", 1_000),
            worktree("new-idle", "local", "inactive", 5_000),
            worktree("new-working", "local", "working", 3_000),
            // A waiting project is `question`, not `working`: it stays in the second part.
            worktree("newest-waiting", "local", "waiting", 9_000),
            worktree("ssh-old-working", "ssh-1", "working", 2_000),
            worktree("ssh-new-idle", "ssh-2", "inactive", 8_000),
        ]});
        let projects = projects_of(&doc, &[], &[]);
        let names: Vec<_> = projects.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(
            names,
            ["new-working", "old-working", "newest-waiting", "new-idle"]
        );
    }

    #[test]
    fn a_project_shows_the_highest_rank_of_its_agents_and_worktrees() {
        let projects = project_lists(&projects_doc(), &Value::Null);
        // alpha: a waiting agent (question) outranks a working worktree and an idle one; beta is idle.
        assert_eq!(projects[0].status, OrcaStatus::Question);
        assert_eq!(projects[1].status, OrcaStatus::Idle);
    }

    #[test]
    fn a_worktree_that_holds_only_a_launched_childs_terminal_is_idle_whatever_orca_says_of_it() {
        // Measured shape: Orca's own status of the child's worktree follows the child's agent.
        let child = |state: &str| json!({"paneKey": "t2:l2", "parentPaneKey": "t0:l0", "hasLivePty": true, "state": state, "agentType": "claude"});
        let owner = json!({"paneKey": "t1:l1", "parentPaneKey": null, "hasLivePty": true, "state": "done", "agentType": "claude"});
        let dead = json!({"paneKey": "t3:l3", "parentPaneKey": null, "hasLivePty": false, "state": "waiting", "agentType": "claude"});
        let worktree = |path: &str, own: &str, agents: Vec<Value>| {
            json!({"path": path, "repo": "alpha", "repoId": "ra", "displayName": path, "hostId": "local",
                   "isArchived": false, "sidebarStatus": own, "lastActivityAt": 1_000, "agents": agents})
        };
        for (own, state) in [("waiting", "waiting"), ("working", "working")] {
            let doc = json!({"worktrees": [
                worktree("/w/child", own, vec![child(state)]),
                worktree("/w/main", "inactive", vec![owner.clone()]),
            ]});
            let ranks: Vec<_> = worktrees_of(&doc).iter().map(|w| w.status).collect();
            assert_eq!(ranks, [OrcaStatus::Idle, OrcaStatus::Done], "{own}");
            let rows = rows_of(&doc, &Value::Null);
            let projects = projects_of(&doc, &rows, &[]);
            assert_eq!(
                (projects[0].sessions, projects[0].status),
                (2, OrcaStatus::Done),
                "{own}"
            );
        }
        // When a live child shares a worktree with the owner, Orca's own status reflects the child too, so only the top-level agents rank it.
        let both = worktree("/w/x", "working", vec![child("waiting"), owner.clone()]);
        assert_eq!(worktree_rank(&both), OrcaStatus::Done);
        let both_waiting = worktree("/w/x2", "waiting", vec![child("waiting"), owner.clone()]);
        assert_eq!(worktree_rank(&both_waiting), OrcaStatus::Done);
        // Without a live child, the worktree keeps its own status.
        let none = worktree("/w/y", "working", vec![dead]);
        assert_eq!(worktree_rank(&none), OrcaStatus::Working);
        assert_eq!(
            worktree_rank(&worktree("/w/z", "waiting", vec![])),
            OrcaStatus::Question
        );
    }

    #[test]
    fn a_launched_childs_row_counts_as_a_session_but_its_state_is_in_no_icon() {
        let doc = json!({"worktrees": [{
            "path": "/work/a", "repo": "alpha", "repoId": "ra", "displayName": "main", "hostId": "local",
            "isArchived": false, "sidebarStatus": "inactive", "lastActivityAt": 1_000,
            "agents": [
                {"paneKey": "t1:l1", "parentPaneKey": null, "hasLivePty": true, "state": "done", "agentType": "claude"},
                {"paneKey": "t2:l2", "parentPaneKey": "t0:l0", "hasLivePty": true, "state": "waiting", "agentType": "claude"},
            ],
        }]});
        let rows = rows_of(&doc, &Value::Null);
        // Both are rows, so the sidebar button counts the child that waits.
        assert_eq!(
            rows.iter()
                .filter(|r| r.group == OrcaGroup::Waiting)
                .count(),
            1
        );
        // The worktree's icon and the project's are the owner's own session's (done), not the child's question.
        assert_eq!(worktrees_of(&doc)[0].status, OrcaStatus::Done);
        let projects = projects_of(&doc, &rows, &[]);
        assert_eq!(
            (projects[0].sessions, projects[0].status),
            (2, OrcaStatus::Done)
        );
    }

    #[test]
    fn a_project_counts_its_claude_rows_and_plain_terminals_and_a_terminal_makes_it_active() {
        let projects = project_lists(&projects_doc(), &plain_doc());
        // alpha: one Claude row, and the Codex and untitled terminals; beta: its shell, which makes the idle project a green dot.
        assert_eq!(
            (projects[0].sessions, projects[0].status),
            (3, OrcaStatus::Question)
        );
        assert_eq!(
            (projects[1].sessions, projects[1].status),
            (1, OrcaStatus::Done)
        );
        let bare = project_lists(&projects_doc(), &Value::Null);
        assert_eq!(bare[0].sessions, 1);
        assert_eq!(bare[1].sessions, 0);
    }

    #[test]
    fn the_sessions_of_an_ssh_host_are_no_row_no_terminal_and_no_project() {
        let worktree = |path: &str, host: &str, pane: &str| {
            json!({"path": path, "repo": "alpha", "repoId": "ra", "displayName": "main", "hostId": host,
                   "isArchived": false, "sidebarStatus": "working", "lastActivityAt": 4_000,
                   "agents": [{"paneKey": pane, "parentPaneKey": null, "hasLivePty": true, "state": "working", "agentType": "claude"}]})
        };
        let doc = json!({"worktrees": [
            worktree("/work/a", "local", "t1:l1"),
            worktree("/home/e", "box", "t2:l2"),
        ]});
        let terminals = json!({"terminals": [
            {"handle": "term_a", "tabId": "t1", "leafId": "l1", "worktreePath": "/work/a"},
            {"handle": "term_e", "tabId": "t2", "leafId": "l2", "worktreePath": "/home/e"},
            {"handle": "term_sh", "worktreePath": "/home/e", "title": "zsh"},
        ]});
        // Only the agent of this machine is a row, so the count of A-6 leaves the host's session out.
        let rows = rows_of(&doc, &terminals);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].path, "/work/a");
        assert_eq!(rows[0].project_key, "ra");
        assert!(plain_terminals_of(&doc, &terminals, &rows).is_empty());
        let projects = projects_of(&doc, &rows, &[]);
        assert_eq!(projects.len(), 1);
        assert_eq!((projects[0].key.as_str(), projects[0].sessions), ("ra", 1));
        // A project of the host alone makes no project either.
        let only = json!({"worktrees": [worktree("/home/e", "box", "t2:l2")]});
        assert!(rows_of(&only, &terminals).is_empty());
        assert!(projects_of(&only, &[], &[]).is_empty());
    }

    #[test]
    fn the_claude_paths_are_the_worktrees_of_the_claude_rows_only() {
        let agent = |pane: &str, kind: &str| json!({"paneKey": pane, "parentPaneKey": null, "hasLivePty": true, "state": "done", "agentType": kind});
        let worktree = |path: &str, agents: Vec<Value>| {
            json!({"path": path, "repo": "alpha", "repoId": "ra", "displayName": "main", "hostId": "local",
                   "isArchived": false, "sidebarStatus": "inactive", "lastActivityAt": 1_000, "agents": agents})
        };
        let mut dead = agent("t4:l4", "claude");
        dead["hasLivePty"] = json!(false);
        let doc = json!({"worktrees": [
            worktree("/work/a/", vec![agent("t1:l1", "claude")]),
            worktree("/work/b", vec![agent("t2:l2", "codex")]),
            worktree("/work/c", vec![dead]),
            worktree("/work/d", vec![]),
            worktree("/work/e", vec![agent("t3:l3", "claude"), agent("t5:l5", "claude")]),
        ]});
        let paths = claude_paths_of(&rows_of(&doc, &Value::Null));
        assert_eq!(
            paths.into_iter().collect::<Vec<_>>(),
            ["/work/a", "/work/e"]
        );
        assert!(claude_paths_of(&rows_of(&Value::Null, &Value::Null)).is_empty());
    }

    #[test]
    fn projects_tolerate_odd_documents() {
        for doc in [
            Value::Null,
            json!({}),
            json!({"worktrees": [null, 3, {"agents": "x"}]}),
        ] {
            assert!(projects_of(&doc, &[], &[]).is_empty(), "{doc}");
        }
    }

    #[test]
    fn the_screen_lines_are_the_tail_of_the_read() {
        let result =
            json!({"terminal": {"source": "screen", "tail": ["$ ls", "", "a b", 7, null]}});
        assert_eq!(screen_lines_of(&result), ["$ ls", "", "a b"]);
        assert!(screen_lines_of(&Value::Null).is_empty());
        assert!(screen_lines_of(&json!({"terminal": {"tail": "x"}})).is_empty());
    }

    #[test]
    fn the_socket_read_asks_for_the_screen_and_refuses_a_stream() {
        assert_eq!(
            screen_params("term_1"),
            json!({"terminal": "term_1", "screen": true})
        );
        let screen = json!({"terminal": {"source": "screen", "tail": ["$ ls", "a"]}});
        assert_eq!(
            screen_of(&screen),
            Ok(vec!["$ ls".to_owned(), "a".to_owned()])
        );
        // An Orca that ignores `screen` answers the accumulated output with no source.
        assert!(screen_of(&json!({"terminal": {"tail": ["old output"]}})).is_err());
        assert!(screen_of(&Value::Null).is_err());
    }

    #[test]
    fn a_stale_handle_error_of_the_tab_close_closes_the_terminal_again() {
        let stale =
            r#"{"ok": false, "error": {"code": "terminal_handle_stale", "message": "gone"}}"#;
        assert_eq!(after_tab_close(stale), Ok(AfterTabClose::CloseAgain));
        assert_eq!(
            after_tab_close(r#"{"ok": true, "result": {"ptyKilled": false}}"#),
            Ok(AfterTabClose::Done)
        );
        assert_eq!(
            after_tab_close(r#"{"ok": false, "error": {"code": "not_found", "message": "no"}}"#),
            Err("no".to_owned())
        );
        assert!(after_tab_close("").is_err());
        assert!(after_tab_close("not json").is_err());
        // The second close has no excuse: a stale answer again is an error, and so is any other failure.
        assert_eq!(parse_output(stale), Err("gone".to_owned()));
        assert!(parse_output(r#"{"ok": true, "result": {"ptyKilled": true}}"#).is_ok());
    }

    #[test]
    fn the_tab_close_of_an_ended_terminal_is_closed_again_with_no_tab() {
        // Orca 1.4.266 answers `tab_not_found` to the close with `--tab` of a terminal that ended; the close with no `--tab` closes its tab (or its pane).
        let missing = r#"{"ok": false, "error": {"code": "tab_not_found", "message": "no tab"}}"#;
        assert_eq!(after_tab_close(missing), Ok(AfterTabClose::CloseAgain));
        // A saved server answers `runtime_error` with `tab_not_found` as the message.
        assert_eq!(
            after_tab_close(
                r#"{"ok": false, "error": {"code": "runtime_error", "message": "tab_not_found"}}"#
            ),
            Ok(AfterTabClose::CloseAgain)
        );
        // Only the whole message counts, and only on a failure.
        assert_eq!(
            after_tab_close(
                r#"{"ok": false, "error": {"code": "runtime_error", "message": "tab_not_found: x"}}"#
            ),
            Err("tab_not_found: x".to_owned())
        );
        assert!(is_tab_not_found(missing));
        assert!(!is_tab_not_found(
            r#"{"ok": true, "error": {"message": "tab_not_found"}}"#
        ));
        assert!(!is_tab_not_found(""));
        assert!(!is_tab_not_found("not json"));
        assert!(is_error(missing, "tab_not_found"));
        assert!(!is_error(missing, "terminal_handle_stale"));
        assert!(!is_error("", "tab_not_found"));
        assert!(!is_error("not json", "tab_not_found"));
        assert!(!is_error(
            r#"{"ok": true, "error": {"code": "tab_not_found"}}"#,
            "tab_not_found"
        ));
    }

    #[test]
    fn the_close_with_no_tab_takes_a_missing_tab_as_closed_and_nothing_else_as_done() {
        assert_eq!(
            after_plain_close(r#"{"ok": true, "result": {"ptyKilled": false}}"#),
            Ok(())
        );
        // The tab is gone already: that is what the close wanted.
        assert_eq!(
            after_plain_close(
                r#"{"ok": false, "error": {"code": "tab_not_found", "message": "no tab"}}"#
            ),
            Ok(())
        );
        // A saved server answers `runtime_error` with `tab_not_found` as the message.
        assert_eq!(
            after_plain_close(
                r#"{"ok": false, "error": {"code": "runtime_error", "message": "tab_not_found"}}"#
            ),
            Ok(())
        );
        assert_eq!(
            after_plain_close(
                r#"{"ok": false, "error": {"code": "terminal_handle_stale", "message": "gone"}}"#
            ),
            Err("gone".to_owned())
        );
        assert!(after_plain_close("").is_err());
        assert!(after_plain_close("not json").is_err());
    }

    #[test]
    fn only_a_stale_handle_error_is_a_stale_answer() {
        assert!(is_stale(
            r#"{"ok": false, "error": {"code": "terminal_handle_stale", "message": "gone"}}"#
        ));
        assert!(is_stale(
            "  {\"ok\":false,\"error\":{\"code\":\"terminal_handle_stale\"}}\n"
        ));
        for out in [
            r#"{"ok": false, "error": {"code": "not_found"}}"#,
            r#"{"ok": true, "result": {"ptyKilled": false}}"#,
            r#"{"ok": true, "error": {"code": "terminal_handle_stale"}}"#,
            "",
            "not json",
        ] {
            assert!(!is_stale(out), "{out}");
        }
    }

    #[test]
    fn the_close_and_read_arguments() {
        assert_eq!(
            close_args("term_1", None),
            [
                "terminal",
                "close",
                "--terminal",
                "term_1",
                "--tab",
                "--json"
            ]
        );
        assert_eq!(
            close_args("term_1", Some("Studio")).last().unwrap(),
            "--environment=Studio"
        );
        assert_eq!(
            close_plain_args("term_1", None),
            ["terminal", "close", "--terminal", "term_1", "--json"]
        );
        assert_eq!(
            close_plain_args("term_1", Some("Studio")).last().unwrap(),
            "--environment=Studio"
        );
        assert_eq!(
            screen_args("term_1", Some("Studio")),
            [
                "terminal",
                "read",
                "--terminal",
                "term_1",
                "--screen",
                "--json",
                "--environment=Studio"
            ]
        );
    }

    #[test]
    fn typed_keys_may_be_blank_or_control_bytes_but_not_nul_or_too_long() {
        for ok in ["a", " ", "\n", "\u{1b}[A", "\u{3}", "あ"] {
            assert!(check_keys(ok).is_ok(), "{ok:?}");
        }
        assert!(check_keys(&"あ".repeat(TEXT_LIMIT)).is_ok());
        assert!(check_keys("").is_err());
        assert!(check_keys("a\0b").is_err());
        assert!(check_keys(&"あ".repeat(TEXT_LIMIT + 1))
            .unwrap_err()
            .contains("100000"));
    }

    #[test]
    fn keys_go_only_to_a_terminal_of_the_list() {
        let rows = rows_of(&ps(&[agent("tabA:leaf1", "working")]), &terminals());
        let plain = plain_terminals_of(&projects_doc(), &plain_doc(), &rows);
        assert!(check_terminal(&rows, &plain, "term_sh").is_ok());
        // Orca's `agentIdentity` does not matter: no row holds it, so it is a plain terminal.
        assert!(check_terminal(&rows, &plain, "term_claude").is_ok());
        // A Claude session's terminal is mirrored too (every tab is a terminal, A-12).
        assert!(check_terminal(&rows, &plain, "term_1").is_ok());
        for bad in ["term_2", "term_gone", ""] {
            assert!(
                check_terminal(&rows, &plain, bad)
                    .unwrap_err()
                    .contains("終了"),
                "{bad}"
            );
        }
        assert!(check_terminal(&[], &[], "term_sh").is_err());
    }

    #[test]
    fn keys_and_closes_with_a_bad_handle_or_text_run_nothing() {
        let mirror = OrcaMirror::default();
        for environment in [None, Some("Studio")] {
            assert!(check_input(&mirror, "--json", environment, "x").is_err());
            assert!(check_input(&mirror, "term_1", environment, "").is_err());
            assert!(check_input(&mirror, "term_1", environment, "a\0").is_err());
            assert!(screen(&mirror, "term_a b", environment).is_err());
        }
        assert!(close("--json", None).is_err());
        assert!(mirror.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_checked_terminal_is_not_checked_again_until_a_failure_forgets_it() {
        let mirror = OrcaMirror::default();
        mirror.remember("term_1", None);
        // Checked before: no list is read (a list read would fail here, with no Orca).
        assert_eq!(check_mirrored(&mirror, "term_1", None), Ok(()));
        mirror.forget("term_1", None);
        assert!(mirror.0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_handle_checked_in_one_target_is_not_checked_in_another() {
        let mirror = OrcaMirror::default();
        mirror.remember("term_1", Some("Studio"));
        // Checked before: no environment list and no terminal list is read.
        assert_eq!(check_mirrored(&mirror, "term_1", Some("Studio")), Ok(()));
        assert!(mirror.knows("term_1", Some("Studio")));
        assert!(!mirror.knows("term_1", None));
        assert!(!mirror.knows("term_1", Some("Other")));
        assert!(!mirror.knows("term_2", Some("Studio")));
        // A failure of a saved environment's terminal forgets that one and no other.
        mirror.remember("term_1", None);
        mirror.forget("term_1", Some("Studio"));
        assert!(!mirror.knows("term_1", Some("Studio")));
        assert!(mirror.knows("term_1", None));
    }

    #[test]
    fn the_keys_go_to_the_socket_as_the_cli_sends_them() {
        assert_eq!(
            input_params("term_1", "\u{3}--json", "tsunagiai", None),
            json!({
                "terminal": "term_1",
                "text": "\u{3}--json",
                "enter": false,
                "client": {"id": "tsunagiai", "type": "desktop"},
            })
        );
    }

    #[test]
    fn the_keys_of_a_terminal_that_fits_the_pane_claim_its_size_as_orca_does() {
        let viewport = |cols, rows| Some(OrcaViewport { cols, rows });
        assert_eq!(
            input_params("term_1", "ls\r", "tsunagiai-1", viewport(120, 40)),
            json!({
                "terminal": "term_1",
                "text": "ls\r",
                "enter": false,
                "client": {"id": "tsunagiai-1", "type": "desktop"},
                "viewport": {"cols": 120, "rows": 40},
                "claimViewport": true,
            })
        );
        // A pane too small or too large is claimed at the nearest size Orca takes, as the other messages of the size do.
        let params = input_params("term_1", "x", "tsunagiai-1", viewport(5, 900));
        assert_eq!(params["viewport"], json!({"cols": 20, "rows": 500}));
    }
    #[test]
    fn the_effort_of_a_launch_is_one_of_the_five_levels_and_is_a_fixed_word() {
        for level in ["low", "medium", "high", "xhigh", "max"] {
            assert_eq!(check_effort(level), Ok(level));
        }
        for bad in ["", "High", "ultra", "high ", "high; id", "--help", "'high'"] {
            assert!(check_effort(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_command_of_a_launch_gives_the_effort_to_claude_in_every_form() {
        const FILE: &str = "/w/.orca/drops/prompt-1.txt";
        const DIR: &str = "/c/lsp-plugin";
        // No prompt file: plain words.
        assert_eq!(
            claude_command(None, None, None, Some("high")).unwrap(),
            "claude --effort high"
        );
        assert_eq!(
            claude_command(None, None, Some("mate"), Some("max")).unwrap(),
            "claude --effort max -n 'mate'"
        );
        assert_eq!(
            claude_command(
                Some(PluginAt::Here(Path::new(DIR))),
                None,
                Some("mate"),
                Some("low")
            )
            .unwrap(),
            format!("claude --plugin-dir '{DIR}' --effort low -n 'mate'")
        );
        // With a prompt file the script holds the flag, before `-n`, and the file is still the first word.
        let script = claude_command(None, Some(FILE), Some("mate"), Some("xhigh")).unwrap();
        assert!(
            script.contains("exec claude --effort xhigh -n \"$n\" \"$@\""),
            "{script}"
        );
        assert!(script.ends_with(&format!("sh '{FILE}' 'mate'")), "{script}");
        let unnamed = claude_command(None, Some(FILE), None, Some("medium")).unwrap();
        assert!(
            unnamed.contains("exec claude --effort medium \"$@\""),
            "{unnamed}"
        );
        let remote = claude_command(
            Some(PluginAt::OnServer(PluginKind::Lsp)),
            Some(FILE),
            Some("mate"),
            Some("high"),
        )
        .unwrap();
        assert!(
            remote.contains("exec claude --plugin-dir \"$d\" --effort high -n \"$n\""),
            "{remote}"
        );
        assert!(
            remote.contains("exec claude --effort high -n \"$n\""),
            "{remote}"
        );
        // No effort leaves the command as it was, and a level that is not one is refused.
        assert_eq!(
            claude_command(None, None, Some("mate"), None).unwrap(),
            "claude -n 'mate'"
        );
        assert!(claude_command(None, None, None, Some("high; id")).is_err());
    }

    #[test]
    fn the_worktree_of_a_teammate_is_made_in_the_repository_by_its_path() {
        assert_eq!(teammate_worktree_name("feat/A-59/x"), "feat-A-59-x");
        assert_eq!(teammate_worktree_name("fix"), "fix");
        assert_eq!(
            create_teammate_worktree_args("/w/repo", "feat-a", Some("feat/a"), None, None),
            [
                "worktree",
                "create",
                "--repo=path:/w/repo",
                "--name=feat-a",
                "--branch=feat/a",
                "--no-parent",
                "--json",
            ]
        );
        // The folder of #2032 may leave the branch to Orca.
        assert_eq!(
            create_teammate_worktree_args("/w/repo", "work", None, None, None),
            [
                "worktree",
                "create",
                "--repo=path:/w/repo",
                "--name=work",
                "--no-parent",
                "--json",
            ]
        );
        assert_eq!(
            create_teammate_worktree_args(
                "/w/repo",
                "feat-a",
                Some("feat/a"),
                Some("origin/main"),
                None
            ),
            [
                "worktree",
                "create",
                "--repo=path:/w/repo",
                "--name=feat-a",
                "--branch=feat/a",
                "--base-branch=origin/main",
                "--no-parent",
                "--json",
            ]
        );
        // On the PC of a saved environment the same arguments run in its Orca (#2051).
        assert_eq!(
            create_teammate_worktree_args("/w/repo", "feat-a", Some("feat/a"), None, Some("pc")),
            [
                "worktree",
                "create",
                "--repo=path:/w/repo",
                "--name=feat-a",
                "--branch=feat/a",
                "--no-parent",
                "--json",
                "--environment=pc",
            ]
        );
        // The worktree of A-9 still names its repository by id.
        assert_eq!(
            create_worktree_args("r1", "n", Some("b"), None, None)[2],
            "--repo=id:r1"
        );
    }

    #[test]
    fn a_folder_is_removed_by_its_path_without_force_and_the_branch_stays() {
        assert_eq!(
            worktree_rm_args("/w/repo-work", None),
            [
                "worktree",
                "rm",
                "--worktree",
                "path:/w/repo-work",
                "--json"
            ]
        );
        assert!(!worktree_rm_args("/w/a", Some("pc"))
            .iter()
            .any(|a| a == "--force" || a == "--delete-branch"));
        assert_eq!(
            worktree_rm_args("/w/a", Some("pc")).last().unwrap(),
            "--environment=pc"
        );
        // A path that is not absolute is refused before Orca is asked.
        assert!(remove_worktree("work", None).is_err());
        assert!(worktree_listed("work", None).is_err());
        assert!(remove_worktree("work", Some("pc")).is_err());
        assert!(worktree_listed("work", Some("pc")).is_err());
    }

    #[test]
    fn an_existing_branch_is_opened_as_it_is_and_a_new_one_is_made_from_the_base() {
        assert_eq!(base_for(true, Some("main")), None);
        assert_eq!(base_for(false, Some("main")), Some("main"));
        assert_eq!(base_for(false, None), None);
        assert_eq!(branch_exists_of(Some(0)), Ok(true));
        assert_eq!(branch_exists_of(Some(1)), Ok(false));
        for none in [Some(128), Some(2), None] {
            assert!(branch_exists_of(none).is_err(), "{none:?}");
        }
    }

    #[test]
    fn git_answers_whether_a_local_branch_exists_in_a_repository_and_refuses_a_folder_that_is_none()
    {
        let root =
            std::env::temp_dir().join(format!("tsunagiai-teammate-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let git = |args: &[&str]| {
            Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(args)
                .output()
                .unwrap()
        };
        assert!(git(&["init", "-q"]).status.success());
        assert!(git(&["commit", "-q", "--allow-empty", "-m", "i"])
            .status
            .success());
        assert!(git(&["branch", "feat/a"]).status.success());
        let code = |project: &str, branch: &str| {
            Command::new("git")
                .args(branch_exists_args(project, branch))
                .output()
                .unwrap()
                .status
                .code()
        };
        let project = root.to_string_lossy().into_owned();
        assert_eq!(branch_exists_of(code(&project, "feat/a")), Ok(true));
        assert_eq!(branch_exists_of(code(&project, "feat/none")), Ok(false));
        let nowhere = root.join("none").to_string_lossy().into_owned();
        assert!(branch_exists_of(code(&nowhere, "feat/a")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
