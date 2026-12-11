//! A-46: a tab of the Orca screen shown in a window of its own (a macOS window `tab-{n}`, made from `popout.html`).
//!
//! The window has no permission of its own: what it does goes through the commands here, and what the two pages tell each other goes through channels, which need no `event` permission.
//! The red button is stopped here and left to the screen (or, for a file, to the page that holds its text and its save), so the tab is closed as the × of its pane closes it.
//! A diff and a definition tab are held by their conditions (`PopoutDiff`, `PopoutDefinition`): the page of the window reads them again, and the screen keeps its own copy of the tab in memory.
//! A window that the screen cannot be asked about (no channel, or a send that failed) is destroyed.
//! The table is held in memory only. The windows that are open when the app ends are kept apart (`saved.rs`, #1895), and the first `orca_popout_main` of a run makes them again with no focus taken.

use std::{collections::HashMap, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::Channel, AppHandle, Manager, State, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
#[cfg(test)]
use ts_rs::TS;

pub mod saved;

use saved::{Frame, Saved};

use crate::{
    orca::{OrcaStarted, OrcaStatus},
    orca_files::OrcaDeleteEntry,
    orca_selection::OrcaProjectRef,
    project_groups::{clean_name, COLORS},
};

/// The capabilities name the windows `tab-*`.
const PREFIX: &str = "tab-";
const PAGE: &str = "popout.html";
const MAX_WINDOWS: usize = 24;
const MAX_TEXT: usize = 2048;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutTerminal {
    pub handle: String,
    pub path: String,
    pub stream: bool,
    pub ended: bool,
}

/// For a file outside the worktree that a definition named (A-34), `relative` is its absolute path on the server's side, and the file is read only.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutFile {
    pub path: String,
    pub relative: String,
    pub server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_terminal: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutCommit {
    pub id: String,
    pub short_id: String,
    pub parent_id: Option<String>,
    pub old_relative: Option<String>,
}

/// Where the owner let go of a tab that was dragged out of the app (A-46): the screen's coordinates in logical pixels, which the window's upper left takes when a monitor shows its header.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct PopoutPosition {
    pub x: f64,
    pub y: f64,
}

/// The target is the tab's `environment`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutDiff {
    pub path: String,
    pub relative: String,
    pub commit: Option<PopoutCommit>,
}

/// The task of Todoist that a task's tab (T-11) shows: its id, which Todoist makes of ASCII letters and digits (`valid_id` of `todoist.rs`). The tab's id is `todo:{id}`, its project is `todo` and it has no environment.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutTodo {
    pub id: String,
}

/// The mail thread that a mail's tab (M-15) shows: the account address and the thread id (Gmail thread id or iCloud hex thread id). The tab's id is `mail:{account}/{id}`, its project is `mail` and it has no environment or right pane.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutMail {
    pub account: String,
    pub id: String,
}

/// The event that an event's tab (C-2, A-46) shows: the account, the calendar's id, the event's id, and a day (`YYYY-MM-DD`) of the week that holds it, which the window reads to find the event. The tab's id is `cal:{account}/{calendarId}/{eventId}`, its project is `calendar` and it has no environment or right pane.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutCalendarEvent {
    pub account: String,
    pub calendar_id: String,
    pub event_id: String,
    pub date: String,
}

/// The project group (or ungrouped single-project group tab, A-46, A-57, A-58) that a group popout window shows.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutGroup {
    pub group_id: String,
    pub group_name: Option<String>,
    /// The color of the group (one of `project_groups::COLORS`) that the dot before the title shows, null for a single project's window that is no group yet. A row saved before this field had none reads as null.
    #[serde(default)]
    pub color: Option<String>,
    pub projects: Vec<OrcaProjectRef>,
    /// The places whose terminals stream (the name of a saved environment, null for this machine), as the main window knows them when it builds the window. A terminal of a place not in it is mirrored. A row saved before this field had none reads as an empty list.
    #[serde(default)]
    pub streamed: Vec<Option<String>>,
}

/// The feature tab of the main screen (A-46, A-57) shown in a window of its own.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum PopoutFeatureKind {
    Mail,
    Calendar,
    Todo,
    Slack,
    Database,
    Jira,
}

impl PopoutFeatureKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Mail => "mail",
            Self::Calendar => "calendar",
            Self::Todo => "todo",
            Self::Slack => "slack",
            Self::Database => "database",
            Self::Jira => "jira",
        }
    }
}

/// A feature tab (A-46, A-57) shown in a window of its own. The tab's id is `feat:{feature}`, its project is `__feature__`, and it has no environment or right pane.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutFeature {
    pub feature: PopoutFeatureKind,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PopoutContent {
    Claude(PopoutTerminal),
    Terminal(PopoutTerminal),
    File(PopoutFile),
    Diff(PopoutDiff),
    Definition(PopoutDefinition),
    Todo(PopoutTodo),
    Mail(PopoutMail),
    CalendarEvent(PopoutCalendarEvent),
    Group(PopoutGroup),
    Feature(PopoutFeature),
}

/// The worktree that the right pane of a window (A-46, A-18) shows: its path, the heading (`{repo} ・ {branch}`), and its git branch (null when the branch is no button of A-25).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutFiles {
    pub path: String,
    pub label: String,
    pub branch: Option<String>,
}

/// A tab of the screen that is in a window: its id and project (which `orca_panes` keeps its place under), the name and the status its header shows, where it is (`environment`: null for this machine), the worktree of its right pane (`files`: none for a task of Todoist or a tab with no worktree) and what it shows.
/// The texts are from the list of Orca, so the page draws them as text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutTab {
    pub tab: String,
    pub project: String,
    pub title: String,
    pub status: OrcaStatus,
    pub label: String,
    pub environment: Option<String>,
    pub files: Option<PopoutFiles>,
    pub content: PopoutContent,
}

/// The question as the screen takes it for the definition tab (`DefinitionQuery` of `ts/orca-definition.ts`, whose `tab` the screen fills from the window).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PopoutDefinition {
    pub target: Option<String>,
    pub project: String,
    pub path: String,
    pub server: String,
    pub relative: String,
    pub text: String,
    pub line: u32,
    pub character: u32,
    pub word: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PopoutAction {
    Close {
        tab: String,
    },
    Restore {
        tab: String,
    },
    Definition {
        tab: String,
        query: PopoutDefinition,
    },
    Place {
        tab: String,
        query: PopoutDefinition,
        path: String,
        outside: bool,
        line: u32,
        character: u32,
    },
    OpenFile {
        tab: String,
        path: String,
        relative: String,
    },
    OpenDiff {
        tab: String,
        path: String,
        relative: String,
        commit: Option<PopoutCommit>,
    },
    BranchSwitched {
        tab: String,
        path: String,
        branch: String,
    },
    WorktreePicked {
        tab: String,
        path: String,
        name: String,
        #[serde(rename = "gitBranch")]
        git_branch: String,
    },
    FilesDeleted {
        tab: String,
        path: String,
        deleted: Vec<OrcaDeleteEntry>,
    },
    FileMoved {
        tab: String,
        path: String,
        from: String,
        to: String,
    },
    LspChanged {
        tab: String,
        target: Option<String>,
        project: String,
    },
    LspStarted {
        tab: String,
        launched: OrcaStarted,
        target: Option<String>,
    },
    /// The name and the color that the title of a group window was edited to (A-46): the name is cut of its white space already.
    GroupEdit {
        tab: String,
        name: String,
        color: String,
    },
    /// The custom order of the right vertical tool rail after a drag in a popout window (A-18, A-46).
    RailSet {
        tab: String,
        top: Vec<String>,
        bottom: Vec<String>,
    },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PopoutPage {
    Tab {
        tab: Box<PopoutTab>,
    },
    ReloadPreview {
        #[serde(rename = "replyTerminal")]
        reply_terminal: Option<String>,
    },
    OpenPreview {
        environment: Option<String>,
        project: String,
        path: String,
        relative: String,
        #[serde(rename = "replyTerminal")]
        reply_terminal: Option<String>,
    },
    TodoRead,
    /// The calendar screen has read the week (C-2, A-46): the windows of an event read it again.
    CalendarRead,
    Close,
    /// The main window asked to put the tab back (A-5, A-46): the page runs its own restore flow (unsaved checks and cleanup) and answers with `orca_popout_restore`.
    Restore,
}

struct Slot {
    tab: PopoutTab,
    page: Option<Channel<PopoutPage>>,
    /// Whether the screen ended the window (`orca_popout_end`): the destroy that follows is then not told back to it.
    ended: bool,
}

#[derive(Default)]
struct Table {
    next: u64,
    slots: HashMap<String, Slot>,
    screen: Option<Channel<PopoutAction>>,
}

#[derive(Default)]
pub struct Popouts(Mutex<Table>);

impl Popouts {
    fn table(&self) -> std::sync::MutexGuard<'_, Table> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn is_main(label: &str) -> bool {
    label == crate::MAIN_WINDOW
}

/// A window made here has no business with the table of the others.
fn from_main(webview: &Webview) -> Result<(), String> {
    if is_main(webview.label()) {
        Ok(())
    } else {
        Err("本体の画面だけが使えます".into())
    }
}

pub fn is_popout(label: &str) -> bool {
    label
        .strip_prefix(PREFIX)
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn check_text(what: &str, text: &str) -> Result<(), String> {
    if text.is_empty() || text.len() > MAX_TEXT || text.chars().any(char::is_control) {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

/// The Todo screen is no Orca project, so the key is a fixed one that no Orca project has (those begin `proj_`).
const TODO_PROJECT: &str = "todo";
const MAX_TASK_ID: usize = 64;

fn check_task_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_TASK_ID || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("タスクが正しくありません".into());
    }
    Ok(())
}

/// The Mail screen is no Orca project, so the key is a fixed one that no Orca project has (those begin `proj_`).
const MAIL_PROJECT: &str = "mail";
/// A feature tab is no Orca project, so the key is a fixed one that no Orca project has (those begin `proj_`).
const FEATURE_PROJECT: &str = "__feature__";
/// The calendar screen is no Orca project, so the key is a fixed one that no Orca project has (those begin `proj_`).
const CALENDAR_PROJECT: &str = "calendar";
/// Matches `CALENDAR_ID_MAX` of `calendar.rs`, which holds the longest id of a calendar or of an event that Google gives.
const MAX_CALENDAR_ID: usize = 1024;
const MAX_MAIL_ACCOUNT: usize = 320;
/// The most that the id of a mail thread holds (an iCloud hex thread id can reach 1,996 bytes).
const MAX_MAIL_ID: usize = MAX_TEXT;

fn check_mail_account(account: &str) -> Result<(), String> {
    if account.is_empty()
        || account.len() > MAX_MAIL_ACCOUNT
        || !account.contains('@')
        || account
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '/')
    {
        return Err("アカウントが正しくありません".into());
    }
    Ok(())
}

fn check_mail_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_MAIL_ID || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("メールが正しくありません".into());
    }
    Ok(())
}

/// A calendar's or an event's id is one segment of the tab's id, so it holds no `/`.
fn check_calendar_id(what: &str, id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_CALENDAR_ID || id.chars().any(|c| c.is_control() || c == '/')
    {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

fn check_calendar_date(date: &str) -> Result<(), String> {
    let day = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok();
    // `%m` and `%d` take one digit too, and the screen writes two.
    if day.is_none_or(|d| d.format("%Y-%m-%d").to_string() != date) {
        return Err("日付が正しくありません".into());
    }
    Ok(())
}

fn check_commit(c: &PopoutCommit) -> Result<(), String> {
    check_text("コミット", &c.id)?;
    check_text("コミット", &c.short_id)?;
    for text in [&c.parent_id, &c.old_relative].into_iter().flatten() {
        check_text("コミット", text)?;
    }
    Ok(())
}

/// Every text is one line of a size that Orca's list can hold.
fn check(tab: &PopoutTab) -> Result<(), String> {
    if !matches!(tab.content, PopoutContent::Mail(_)) {
        check_text("タブ", &tab.tab)?;
    }
    check_text("プロジェクト", &tab.project)?;
    // A title may hold what a session's first line held, and a status label is one of the app's own.
    if tab.title.len() > MAX_TEXT || tab.title.chars().any(char::is_control) {
        return Err("タブの名前が正しくありません".into());
    }
    if tab.label.len() > MAX_TEXT || tab.label.chars().any(char::is_control) {
        return Err("タブの状態が正しくありません".into());
    }
    if let Some(environment) = &tab.environment {
        check_text("接続先", environment)?;
    }
    if let Some(files) = &tab.files {
        check_text("パス", &files.path)?;
        if files.label.len() > MAX_TEXT || files.label.chars().any(char::is_control) {
            return Err("worktree の名前が正しくありません".into());
        }
        if let Some(branch) = &files.branch {
            check_text("ブランチ", branch)?;
        }
    }
    match &tab.content {
        PopoutContent::Claude(t) | PopoutContent::Terminal(t) => {
            check_text("ハンドル", &t.handle)?;
            if t.path.len() > MAX_TEXT || t.path.chars().any(char::is_control) {
                return Err("パスが正しくありません".into());
            }
        }
        PopoutContent::File(f) => {
            check_text("パス", &f.path)?;
            check_text("ファイル", &f.relative)?;
            if let Some(server) = &f.server {
                check_text("サーバー", server)?;
            }
            if let Some(terminal) = &f.reply_terminal {
                crate::orca_preview::check_terminal(terminal)?;
            }
        }
        PopoutContent::Diff(d) => {
            check_text("パス", &d.path)?;
            check_text("ファイル", &d.relative)?;
            if let Some(c) = &d.commit {
                check_commit(c)?;
            }
        }
        PopoutContent::Definition(q) => {
            // What a definition tab shows is the question it asked: the project and the place are the tab's, and the rest is checked as the editor's question is.
            if q.target != tab.environment || q.project != tab.project {
                return Err("定義の問い合わせがタブと合っていません".into());
            }
            check_text("パス", &q.path)?;
            check_text("サーバー", &q.server)?;
            check_text("ファイル", &q.relative)?;
            check_text("名前", &q.word)?;
            if q.text.len() > MAX_DEFINITION_TEXT {
                return Err("ファイルが大きすぎます".into());
            }
        }
        PopoutContent::Todo(t) => {
            check_task_id(&t.id)?;
            if tab.tab != format!("todo:{}", t.id)
                || tab.project != TODO_PROJECT
                || tab.environment.is_some()
                || tab.files.is_some()
            {
                return Err("タスクのタブが正しくありません".into());
            }
        }
        PopoutContent::Mail(m) => {
            check_mail_account(&m.account)?;
            check_mail_id(&m.id)?;
            if tab.tab != format!("mail:{}/{}", m.account, m.id)
                || tab.project != MAIL_PROJECT
                || tab.environment.is_some()
                || tab.files.is_some()
            {
                return Err("メールのタブが正しくありません".into());
            }
        }
        PopoutContent::CalendarEvent(c) => {
            check_mail_account(&c.account)?;
            check_calendar_id("カレンダー", &c.calendar_id)?;
            check_calendar_id("予定", &c.event_id)?;
            check_calendar_date(&c.date)?;
            if tab.tab != format!("cal:{}/{}/{}", c.account, c.calendar_id, c.event_id)
                || tab.project != CALENDAR_PROJECT
                || tab.environment.is_some()
                || tab.files.is_some()
            {
                return Err("予定のタブが正しくありません".into());
            }
        }
        PopoutContent::Group(g) => {
            check_text("グループ", &g.group_id)?;
            if tab.tab != g.group_id {
                return Err("グループのタブが正しくありません".into());
            }
            if let Some(name) = &g.group_name {
                check_text("グループ名", name)?;
            }
            if let Some(color) = &g.color {
                check_group_color(color)?;
            }
            if g.projects.is_empty() || g.projects.len() > MAX_GROUP_PROJECTS {
                return Err("グループのプロジェクトが正しくありません".into());
            }
            for p in &g.projects {
                if let Some(env) = &p.environment {
                    check_text("接続先", env)?;
                }
                check_text("プロジェクト", &p.project_key)?;
            }
            if g.streamed.len() > MAX_GROUP_PROJECTS {
                return Err("グループのプロジェクトが正しくありません".into());
            }
            for env in g.streamed.iter().flatten() {
                check_text("接続先", env)?;
            }
        }
        PopoutContent::Feature(f) => {
            if tab.tab != format!("feat:{}", f.feature.as_str())
                || tab.project != FEATURE_PROJECT
                || tab.environment.is_some()
                || tab.files.is_some()
            {
                return Err("機能タブが正しくありません".into());
            }
        }
    }
    Ok(())
}

/// Matches `project_groups::MAX_PROJECTS`.
const MAX_GROUP_PROJECTS: usize = 64;

fn check_group_color(color: &str) -> Result<(), String> {
    if COLORS.contains(&color) {
        Ok(())
    } else {
        Err(format!("色が正しくありません（{}）", COLORS.join("、")))
    }
}

/// What `lsp_definition` takes.
const MAX_DEFINITION_TEXT: usize = 1024 * 1024;

/// A window shows one file, so it asks nothing of another file (and, for a file outside the worktree, only of the server that gave it).
fn check_definition(tab: &PopoutTab, query: &PopoutDefinition) -> Result<(), String> {
    let PopoutContent::File(file) = &tab.content else {
        return Err("このウィンドウはファイルを開いていません".into());
    };
    if query.target != tab.environment
        || query.project != tab.project
        || query.path != file.path
        || query.relative != file.relative
        || file.server.as_ref().is_some_and(|s| *s != query.server)
    {
        return Err("このウィンドウのファイルの問い合わせではありません".into());
    }
    check_text("サーバー", &query.server)?;
    check_text("名前", &query.word)?;
    if query.text.len() > MAX_DEFINITION_TEXT {
        return Err("ファイルが大きすぎます".into());
    }
    Ok(())
}

/// Whether the page of a window holds documents of its own (a file, a group window with open editors/terminals, or the database feature with changes gathered in a records tab), so the red button is left to the page.
fn has_document(content: &PopoutContent) -> bool {
    matches!(
        content,
        PopoutContent::File(_)
            | PopoutContent::Group(_)
            | PopoutContent::Feature(PopoutFeature {
                feature: PopoutFeatureKind::Database
            })
    )
}

impl Table {
    fn label_of(&self, tab: &str) -> Option<String> {
        self.slots
            .iter()
            .find(|(_, s)| s.tab.tab == tab)
            .map(|(label, _)| label.clone())
    }

    fn tab_of(&self, label: &str) -> Option<String> {
        self.slots.get(label).map(|s| s.tab.tab.clone())
    }

    /// A tab that has a window already keeps it (`false` says the window exists).
    fn open(&mut self, tab: PopoutTab) -> Result<(String, bool), String> {
        if let Some(label) = self.label_of(&tab.tab) {
            return Ok((label, false));
        }
        if self.slots.len() >= MAX_WINDOWS {
            return Err("別ウィンドウが多すぎます".into());
        }
        self.next += 1;
        let label = format!("{PREFIX}{}", self.next);
        self.slots.insert(
            label.clone(),
            Slot {
                tab,
                page: None,
                ended: false,
            },
        );
        Ok((label, true))
    }

    /// The slot is marked so that the destroy that follows is not told back to the screen.
    fn end(&mut self, tab: &str) -> Option<String> {
        let label = self.label_of(tab)?;
        self.slots.get_mut(&label)?.ended = true;
        Some(label)
    }

    /// A window that the screen did not end (Rust destroyed it because the screen could not be asked, or it went by itself) leaves its tab away from its pane with no window, so the screen is told to put it back.
    fn gone(&mut self, label: &str) -> Option<PopoutAction> {
        let slot = self.slots.remove(label)?;
        (!slot.ended).then_some(PopoutAction::Restore { tab: slot.tab.tab })
    }

    /// The channels of the pages that show Todo: the windows of a task (T-11).
    fn todo_pages(&self) -> Vec<Channel<PopoutPage>> {
        self.slots
            .values()
            .filter(|slot| reads_todo(&slot.tab))
            .filter_map(|slot| slot.page.clone())
            .collect()
    }

    /// The channels of the pages of the windows of an event (C-2).
    fn calendar_pages(&self) -> Vec<Channel<PopoutPage>> {
        self.slots
            .values()
            .filter(|slot| reads_calendar(&slot.tab))
            .filter_map(|slot| slot.page.clone())
            .collect()
    }

    fn group_preview_slot(
        &self,
        tab: &str,
        environment: &Option<String>,
        project: &str,
    ) -> Option<&Slot> {
        let label = self.label_of(tab)?;
        let slot = self.slots.get(&label)?;
        let PopoutContent::Group(group) = &slot.tab.content else {
            return None;
        };
        group
            .projects
            .iter()
            .any(|p| p.environment == *environment && p.project_key == project)
            .then_some(slot)
    }

    fn tabs(&self) -> Vec<PopoutTab> {
        let mut slots: Vec<(&String, &Slot)> = self.slots.iter().collect();
        slots.sort_by_key(|(label, _)| label[PREFIX.len()..].parse::<u64>().unwrap_or(0));
        slots.into_iter().map(|(_, s)| s.tab.clone()).collect()
    }

    /// `path` is relative to the worktree, or the server's absolute path when `outside`.
    fn place_of(
        &self,
        label: &str,
        path: String,
        outside: bool,
        line: u32,
        character: u32,
    ) -> Result<PopoutAction, String> {
        let slot = self
            .slots
            .get(label)
            .ok_or("このウィンドウにタブがありません")?;
        let PopoutContent::Definition(query) = &slot.tab.content else {
            return Err("このウィンドウは定義を開いていません".into());
        };
        check_text("パス", &path)?;
        Ok(PopoutAction::Place {
            tab: slot.tab.tab.clone(),
            query: query.clone(),
            path,
            outside,
            line,
            character,
        })
    }

    fn dev_slot(&self, label: &str) -> Result<&Slot, String> {
        let slot = self
            .slots
            .get(label)
            .ok_or("このウィンドウにタブがありません")?;
        if matches!(
            slot.tab.content,
            PopoutContent::Todo(_)
                | PopoutContent::Mail(_)
                | PopoutContent::CalendarEvent(_)
                | PopoutContent::Feature(_)
        ) {
            return Err("このウィンドウには右ペインがありません".into());
        }
        Ok(slot)
    }

    fn files_slot(&self, label: &str) -> Result<&Slot, String> {
        let slot = self
            .slots
            .get(label)
            .ok_or("このウィンドウにタブがありません")?;
        if matches!(
            slot.tab.content,
            PopoutContent::Todo(_)
                | PopoutContent::Mail(_)
                | PopoutContent::CalendarEvent(_)
                | PopoutContent::Feature(_)
        ) || slot.tab.files.is_none()
        {
            return Err("このウィンドウにはファイル欄がありません".into());
        }
        Ok(slot)
    }

    fn open_file_of(
        &self,
        label: &str,
        path: String,
        relative: String,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        check_text("ファイル", &relative)?;
        Ok(PopoutAction::OpenFile {
            tab: slot.tab.tab.clone(),
            path,
            relative,
        })
    }

    fn open_diff_of(
        &self,
        label: &str,
        path: String,
        relative: String,
        commit: Option<PopoutCommit>,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        check_text("ファイル", &relative)?;
        if let Some(c) = &commit {
            check_commit(c)?;
        }
        Ok(PopoutAction::OpenDiff {
            tab: slot.tab.tab.clone(),
            path,
            relative,
            commit,
        })
    }

    fn branch_switched_of(
        &self,
        label: &str,
        path: String,
        branch: String,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        check_text("ブランチ", &branch)?;
        Ok(PopoutAction::BranchSwitched {
            tab: slot.tab.tab.clone(),
            path,
            branch,
        })
    }

    fn worktree_picked_of(
        &self,
        label: &str,
        path: String,
        name: String,
        git_branch: String,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        check_text("名前", &name)?;
        if git_branch.len() > MAX_TEXT || git_branch.chars().any(char::is_control) {
            return Err("ブランチが正しくありません".into());
        }
        Ok(PopoutAction::WorktreePicked {
            tab: slot.tab.tab.clone(),
            path,
            name,
            git_branch,
        })
    }

    fn files_deleted_of(
        &self,
        label: &str,
        path: String,
        deleted: Vec<OrcaDeleteEntry>,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        if deleted.is_empty() || deleted.len() > 1000 {
            return Err("削除されたファイルが正しくありません".into());
        }
        for entry in &deleted {
            check_text("ファイル", &entry.relative)?;
        }
        Ok(PopoutAction::FilesDeleted {
            tab: slot.tab.tab.clone(),
            path,
            deleted,
        })
    }

    fn file_moved_of(
        &self,
        label: &str,
        path: String,
        from: String,
        to: String,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        check_text("パス", &path)?;
        check_text("移動元", &from)?;
        check_text("移動先", &to)?;
        Ok(PopoutAction::FileMoved {
            tab: slot.tab.tab.clone(),
            path,
            from,
            to,
        })
    }

    /// Only a group window has a title that names a group, and the screen takes the name as `project_groups` does.
    fn group_edit_of(
        &self,
        label: &str,
        name: &str,
        color: String,
    ) -> Result<PopoutAction, String> {
        let slot = self
            .slots
            .get(label)
            .ok_or("このウィンドウにタブがありません")?;
        if !matches!(slot.tab.content, PopoutContent::Group(_)) {
            return Err("このウィンドウはグループのウィンドウではありません".into());
        }
        let name = clean_name(name)?;
        check_group_color(&color)?;
        Ok(PopoutAction::GroupEdit {
            tab: slot.tab.tab.clone(),
            name,
            color,
        })
    }

    /// Validates the tool-rail zones from a development-screen popout window (A-18, A-46).
    fn rail_set_of(
        &self,
        label: &str,
        top: Vec<String>,
        bottom: Vec<String>,
    ) -> Result<PopoutAction, String> {
        const RAIL_MODES: [&str; 4] = ["files", "history", "server", "sessions"];
        let slot = self.dev_slot(label)?;
        let mut seen = [false; RAIL_MODES.len()];
        for mode in top.iter().chain(bottom.iter()) {
            let Some(index) = RAIL_MODES.iter().position(|known| known == mode) else {
                return Err("ツールの並びが正しくありません".into());
            };
            if seen[index] {
                return Err("ツールの並びが重複しています".into());
            }
            seen[index] = true;
        }
        Ok(PopoutAction::RailSet {
            tab: slot.tab.tab.clone(),
            top,
            bottom,
        })
    }

    fn lsp_changed_of(
        &self,
        label: &str,
        target: Option<String>,
        project: String,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        if let Some(t) = &target {
            check_text("接続先", t)?;
        }
        check_text("プロジェクト", &project)?;
        Ok(PopoutAction::LspChanged {
            tab: slot.tab.tab.clone(),
            target,
            project,
        })
    }

    fn lsp_started_of(
        &self,
        label: &str,
        pane_key: Option<String>,
        handle: Option<String>,
        target: Option<String>,
    ) -> Result<PopoutAction, String> {
        let slot = self.files_slot(label)?;
        if let Some(p) = &pane_key {
            check_text("ペイン", p)?;
        }
        if let Some(h) = &handle {
            check_text("ハンドル", h)?;
        }
        if let Some(t) = &target {
            check_text("接続先", t)?;
        }
        Ok(PopoutAction::LspStarted {
            tab: slot.tab.tab.clone(),
            launched: OrcaStarted { pane_key, handle },
            target,
        })
    }

    fn action_of(&self, label: &str, restore: bool) -> Option<PopoutAction> {
        let tab = self.slots.get(label)?.tab.tab.clone();
        Some(if restore {
            PopoutAction::Restore { tab }
        } else {
            PopoutAction::Close { tab }
        })
    }
}

fn destroy(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
}

/// A window that the screen cannot be told about is destroyed, because nothing else can close it.
fn ask(app: &AppHandle, label: &str, restore: bool) {
    let state = app.state::<Popouts>();
    let (action, screen) = {
        let table = state.table();
        (table.action_of(label, restore), table.screen.clone())
    };
    let told = match (action, screen) {
        (Some(action), Some(screen)) => screen.send(action).is_ok(),
        _ => false,
    };
    if !told {
        destroy(app, label);
    }
}

/// A saved position that is on none of the monitors is dropped.
struct Restore<'a> {
    frame: Option<Frame>,
    pinned: bool,
    monitors: &'a [Frame],
}

/// Empty while the display sleeps.
fn monitor_frames(app: &AppHandle) -> Vec<Frame> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .filter_map(|m| {
            let (p, s) = (m.position(), m.size());
            Frame::from_physical((p.x, p.y), (s.width, s.height), m.scale_factor())
        })
        .collect()
}

fn frame_of(window: &tauri::Window) -> Option<Frame> {
    let (p, s) = (window.outer_position().ok()?, window.inner_size().ok()?);
    Frame::from_physical((p.x, p.y), (s.width, s.height), window.scale_factor().ok()?)?.sane()
}

fn build_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    restore: Option<&Restore>,
    at: Option<PopoutPosition>,
) -> tauri::Result<()> {
    let mut place = saved::place(
        restore.and_then(|r| r.frame),
        restore.map_or(&[][..], |r| r.monitors),
    );
    if let Some(at) = at {
        place.position = saved::place_at((at.x, at.y), &monitor_frames(app));
    }
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(PAGE.into()))
        .title(title)
        .inner_size(place.size.0, place.size.1)
        .min_inner_size(360.0, 240.0)
        // A-10: let the page receive HTML5 file drops (as `dragDropEnabled: false` does for the main window); `initFileDrops` cancels drops outside the terminal.
        .disable_drag_drop_handler();
    if let Some((x, y)) = place.position {
        builder = builder.position(x, y);
    }
    // A window made again does not take the focus from what the owner is working in.
    if let Some(restore) = restore {
        builder = builder.focused(false).always_on_top(restore.pinned);
    }
    // `#popout-head` is 40px tall; `tao` sets `title_bar_frame_height = button_height (14pt) + y`, so `y = 26.0` centers the buttons vertically in the 40px header.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(12.0, 26.0));
    // The E2E build shows no window (`e2e.md`).
    #[cfg(feature = "e2e")]
    let builder = builder.visible(false);
    builder.build().map(|_| ())
}

#[tauri::command]
pub async fn orca_popout_open(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    tab: PopoutTab,
    position: Option<PopoutPosition>,
) -> Result<String, String> {
    from_main(&webview)?;
    check(&tab)?;
    let (title, id) = (tab.title.clone(), tab.tab.clone());
    let (label, made) = state.table().open(tab.clone())?;
    if !made {
        focus(&app, &label);
        return Ok(label);
    }
    saved.apply(&app, |b| b.upsert(tab, None, false));
    if let Err(e) = build_window(&app, &label, &title, None, position) {
        state.table().slots.remove(&label);
        saved.apply(&app, |b| b.remove(&id));
        return Err(format!("別ウィンドウを開けませんでした: {e}"));
    }
    // The place the OS gave the window is kept too, before the owner moves it.
    if let Some(frame) = app
        .get_webview_window(&label)
        .and_then(|w| frame_of(&w.as_ref().window()))
    {
        saved.apply(&app, |b| b.set_frame(&id, frame));
    }
    Ok(label)
}

fn focus(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn orca_popout_focus(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    tab: String,
) -> Result<(), String> {
    from_main(&webview)?;
    let label = state.table().label_of(&tab);
    if let Some(label) = label {
        focus(&app, &label);
    }
    Ok(())
}

/// Asks the popout page to run its own restore flow (unsaved confirmation and cleanup) and return via `orca_popout_restore`.
/// Answers `false` when no attached page can receive the request so the caller can fall back to `orca_popout_end`.
#[tauri::command]
pub fn orca_popout_request_restore(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    tab: String,
) -> Result<bool, String> {
    from_main(&webview)?;
    let target = {
        let table = state.table();
        table.label_of(&tab).and_then(|label| {
            table
                .slots
                .get(&label)
                .and_then(|s| s.page.clone().map(|p| (label, p)))
        })
    };
    if let Some((label, page)) = target {
        if page.send(PopoutPage::Restore).is_ok() {
            focus(&app, &label);
            return Ok(true);
        }
    }
    Ok(false)
}

/// The tab leaves the list of the windows to be made again, whether it has a window or not.
#[tauri::command]
pub fn orca_popout_end(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    tab: String,
) -> Result<(), String> {
    from_main(&webview)?;
    saved.apply(&app, |b| b.remove(&tab));
    let label = state.table().end(&tab);
    if let Some(label) = label {
        destroy(&app, &label);
    }
    Ok(())
}

/// The table has a slot for each before its window is built, as `orca_popout_open` has, so the page of a window that attaches first finds it.
fn restore(app: &AppHandle, state: &Popouts, saved: &Saved) {
    if !saved.begin_restore() {
        return;
    }
    let monitors = monitor_frames(app);
    for entry in saved.entries() {
        let id = entry.tab.tab.clone();
        let title = entry.tab.title.clone();
        let opened = state.table().open(entry.tab);
        let failure = match opened {
            Ok((_, false)) => continue,
            Ok((label, true)) => {
                let restore = Restore {
                    frame: entry.frame,
                    pinned: entry.pinned,
                    monitors: &monitors,
                };
                match build_window(app, &label, &title, Some(&restore), None) {
                    Ok(()) => continue,
                    Err(e) => {
                        state.table().slots.remove(&label);
                        format!("別ウィンドウを開けませんでした: {e}")
                    }
                }
            }
            Err(e) => e,
        };
        saved.apply(app, |b| b.remove(&id));
        crate::gmail::log_failure("orca_popout_restore", "-", failure);
    }
}

/// A page that was loaded again has lost what it held, so this answers the tabs that are in a window now.
/// It is async because a window is built here, which a command of the main thread cannot do.
#[tauri::command]
pub async fn orca_popout_main(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    channel: Channel<PopoutAction>,
) -> Result<Vec<PopoutTab>, String> {
    from_main(&webview)?;
    state.table().screen = Some(channel);
    restore(&app, &state, &saved);
    Ok(state.table().tabs())
}

/// The id of the tab it was held under is `was`: a plain terminal where Claude starts has a new id and the same window.
#[tauri::command]
pub fn orca_popout_update(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    was: String,
    tab: PopoutTab,
) -> Result<(), String> {
    from_main(&webview)?;
    check(&tab)?;
    // The list is looked up by the id, so a row follows the tab to its new id whether or not a slot holds it.
    saved.apply(&app, |b| b.rename(&was, tab.clone()));
    let mut table = state.table();
    let Some(label) = table.label_of(&was) else {
        return Ok(());
    };
    let slot = table
        .slots
        .get_mut(&label)
        .ok_or("ウィンドウがありません")?;
    slot.tab = tab.clone();
    if let Some(page) = &slot.page {
        let _ = page.send(PopoutPage::Tab { tab: Box::new(tab) });
    }
    Ok(())
}

#[tauri::command]
pub fn orca_popout_reload_preview(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    tab: String,
    reply_terminal: Option<String>,
) -> Result<(), String> {
    from_main(&webview)?;
    if let Some(terminal) = &reply_terminal {
        crate::orca_preview::check_terminal(terminal)?;
    }
    let mut table = state.table();
    let Some(label) = table.label_of(&tab) else {
        return Ok(());
    };
    let slot = table
        .slots
        .get_mut(&label)
        .ok_or("ウィンドウがありません")?;
    if let PopoutContent::File(file) = &mut slot.tab.content {
        file.reply_terminal = reply_terminal.clone();
        if let Some(page) = &slot.page {
            let _ = page.send(PopoutPage::ReloadPreview { reply_terminal });
        }
        let now = slot.tab.clone();
        drop(table);
        saved.apply(&app, |b| b.rename(&tab, now));
    }
    Ok(())
}

fn check_open_preview(
    environment: &Option<String>,
    project: &str,
    path: &str,
    relative: &str,
    reply_terminal: &Option<String>,
) -> Result<(), String> {
    if let Some(env) = environment {
        check_text("接続先", env)?;
    }
    check_text("プロジェクト", project)?;
    check_text("パス", path)?;
    check_text("ファイル", relative)?;
    if let Some(terminal) = reply_terminal {
        crate::orca_preview::check_terminal(terminal)?;
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn orca_popout_open_preview(
    webview: Webview,
    state: State<'_, Popouts>,
    tab: String,
    environment: Option<String>,
    project: String,
    path: String,
    relative: String,
    reply_terminal: Option<String>,
) -> Result<(), String> {
    from_main(&webview)?;
    check_open_preview(&environment, &project, &path, &relative, &reply_terminal)?;
    let page = state
        .table()
        .group_preview_slot(&tab, &environment, &project)
        .and_then(|slot| slot.page.clone());
    if let Some(page) = page {
        let _ = page.send(PopoutPage::OpenPreview {
            environment,
            project,
            path,
            relative,
            reply_terminal,
        });
    }
    Ok(())
}

fn reads_todo(tab: &PopoutTab) -> bool {
    matches!(
        tab.content,
        PopoutContent::Todo(_)
            | PopoutContent::Feature(PopoutFeature {
                feature: PopoutFeatureKind::Todo
            })
    )
}

#[tauri::command]
pub fn orca_popout_todo_read(webview: Webview, state: State<'_, Popouts>) -> Result<(), String> {
    from_main(&webview)?;
    let pages = state.table().todo_pages();
    for page in pages {
        let _ = page.send(PopoutPage::TodoRead);
    }
    Ok(())
}

fn reads_calendar(tab: &PopoutTab) -> bool {
    matches!(tab.content, PopoutContent::CalendarEvent(_))
}

/// Tells the windows of an event that the calendar screen has read the week, so they read it from what that read kept (C-2).
#[tauri::command]
pub fn orca_popout_calendar_read(
    webview: Webview,
    state: State<'_, Popouts>,
) -> Result<(), String> {
    from_main(&webview)?;
    let pages = state.table().calendar_pages();
    for page in pages {
        let _ = page.send(PopoutPage::CalendarRead);
    }
    Ok(())
}

#[tauri::command]
pub fn orca_popout_attach(
    webview: Webview,
    state: State<'_, Popouts>,
    channel: Channel<PopoutPage>,
) -> Result<PopoutTab, String> {
    let mut table = state.table();
    let slot = table
        .slots
        .get_mut(webview.label())
        .ok_or("このウィンドウにタブがありません")?;
    slot.page = Some(channel);
    Ok(slot.tab.clone())
}

#[tauri::command]
pub fn orca_popout_pin(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    saved: State<'_, Saved>,
    pinned: bool,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは固定できません".into());
    }
    window
        .set_always_on_top(pinned)
        .map_err(|e| e.to_string())?;
    let tab = state.table().tab_of(window.label());
    if let Some(tab) = tab {
        saved.apply(window.app_handle(), |b| b.set_pinned(&tab, pinned));
    }
    Ok(())
}

/// The page draws its pin from this when it starts (a window made again may be pinned).
#[tauri::command]
pub fn orca_popout_pinned(window: WebviewWindow) -> Result<bool, String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは固定できません".into());
    }
    window.is_always_on_top().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn orca_popout_restore(window: WebviewWindow) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは戻せません".into());
    }
    ask(window.app_handle(), window.label(), true);
    Ok(())
}

fn tell_screen(
    state: &State<'_, Popouts>,
    action: Result<PopoutAction, String>,
) -> Result<(), String> {
    let action = action?;
    let screen = state
        .table()
        .screen
        .clone()
        .ok_or("本体の画面につながっていません")?;
    screen
        .send(action)
        .map_err(|e| format!("本体の画面に送れませんでした: {e}"))
}

/// The place is the tab's own question's, which Rust holds.
#[tauri::command]
pub fn orca_popout_place(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    outside: bool,
    line: u32,
    character: u32,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは開けません".into());
    }
    let action = state
        .table()
        .place_of(window.label(), path, outside, line, character);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_open_file(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    relative: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは開けません".into());
    }
    let action = state.table().open_file_of(window.label(), path, relative);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_open_diff(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    relative: String,
    commit: Option<PopoutCommit>,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは開けません".into());
    }
    let action = state
        .table()
        .open_diff_of(window.label(), path, relative, commit);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_branch_switched(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    branch: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state
        .table()
        .branch_switched_of(window.label(), path, branch);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_worktree_picked(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    name: String,
    git_branch: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state
        .table()
        .worktree_picked_of(window.label(), path, name, git_branch);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_files_deleted(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    deleted: Vec<OrcaDeleteEntry>,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state
        .table()
        .files_deleted_of(window.label(), path, deleted);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_file_moved(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    path: String,
    from: String,
    to: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state.table().file_moved_of(window.label(), path, from, to);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_group_edit(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    name: String,
    color: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state.table().group_edit_of(window.label(), &name, color);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_rail_set(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    top: Vec<String>,
    bottom: Vec<String>,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state.table().rail_set_of(window.label(), top, bottom);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_lsp_changed(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    target: Option<String>,
    project: String,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state
        .table()
        .lsp_changed_of(window.label(), target, project);
    tell_screen(&state, action)
}

#[tauri::command]
pub fn orca_popout_lsp_started(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    pane_key: Option<String>,
    handle: Option<String>,
    target: Option<String>,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは知らせられません".into());
    }
    let action = state
        .table()
        .lsp_started_of(window.label(), pane_key, handle, target);
    tell_screen(&state, action)
}

/// The question must be about the window's own file.
#[tauri::command]
pub fn orca_popout_definition(
    window: WebviewWindow,
    state: State<'_, Popouts>,
    query: PopoutDefinition,
) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは問い合わせできません".into());
    }
    let (action, screen) = {
        let table = state.table();
        let slot = table
            .slots
            .get(window.label())
            .ok_or("このウィンドウにタブがありません")?;
        check_definition(&slot.tab, &query)?;
        (
            PopoutAction::Definition {
                tab: slot.tab.tab.clone(),
                query,
            },
            table.screen.clone(),
        )
    };
    let screen = screen.ok_or("本体の画面につながっていません")?;
    screen
        .send(action)
        .map_err(|e| format!("本体の画面に送れませんでした: {e}"))
}

/// Its typing is saved before this, as the × of a pane closes a file.
#[tauri::command]
pub fn orca_popout_close(window: WebviewWindow) -> Result<(), String> {
    if !is_popout(window.label()) {
        return Err("このウィンドウは閉じられません".into());
    }
    ask(window.app_handle(), window.label(), false);
    Ok(())
}

fn page_closes(app: &AppHandle, label: &str) -> bool {
    let state = app.state::<Popouts>();
    let page = {
        let table = state.table();
        table
            .slots
            .get(label)
            .filter(|s| has_document(&s.tab.content))
            .and_then(|s| s.page.clone())
    };
    page.is_some_and(|page| page.send(PopoutPage::Close).is_ok())
}

/// The windows of the app: the red button of a window made here does not close it, it asks the screen to close the tab, and the end of the main window ends them all.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label();
    match event {
        WindowEvent::CloseRequested { api, .. } if is_popout(label) => {
            api.prevent_close();
            let app = window.app_handle();
            if !page_closes(app, label) {
                ask(app, label, false);
            }
        }
        WindowEvent::Destroyed if is_popout(label) => {
            let state = window.app_handle().state::<Popouts>();
            let (action, screen) = {
                let mut table = state.table();
                (table.gone(label), table.screen.clone())
            };
            // A window that the screen did not end is put back by the screen (the send may fail, and the screen is then gone too).
            if let (Some(action), Some(screen)) = (action, screen) {
                let _ = screen.send(action);
            }
        }
        // The place and the size are kept in the list of the windows to be made again; a window that is shut away (minimized) or fills the screen is not.
        WindowEvent::Moved(_) | WindowEvent::Resized(_) if is_popout(label) => {
            if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
                return;
            }
            let Some(frame) = frame_of(window) else {
                return;
            };
            let app = window.app_handle();
            let tab = app.state::<Popouts>().table().tab_of(label);
            if let Some(tab) = tab {
                app.state::<Saved>()
                    .apply(app, |b| b.set_frame(&tab, frame));
            }
        }
        WindowEvent::Destroyed if is_main(label) => {
            let app = window.app_handle();
            // The app is ending: the windows that end with the screen stay in the list of the windows to be made again.
            app.state::<Saved>().freeze();
            // The screen is going too: the windows that end with it tell it nothing.
            let labels: Vec<String> = {
                let state = app.state::<Popouts>();
                let mut table = state.table();
                table.screen = None;
                table.slots.keys().cloned().collect()
            };
            for label in labels {
                destroy(app, &label);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn terminal(handle: &str) -> PopoutTerminal {
        PopoutTerminal {
            handle: handle.into(),
            path: "/work/a".into(),
            stream: true,
            ended: false,
        }
    }

    fn files() -> PopoutFiles {
        PopoutFiles {
            path: "/work/a".into(),
            label: "a ・ main".into(),
            branch: Some("main".into()),
        }
    }

    fn tab(id: &str, handle: &str) -> PopoutTab {
        PopoutTab {
            tab: id.into(),
            project: "proj_a".into(),
            title: "題名".into(),
            status: OrcaStatus::Working,
            label: "作業中".into(),
            environment: None,
            files: Some(files()),
            content: PopoutContent::Terminal(terminal(handle)),
        }
    }

    #[test]
    fn only_the_labels_made_here_are_popouts() {
        assert!(is_popout("tab-1"));
        assert!(is_popout("tab-24"));
        for other in ["main", "tab-", "tab-x", "tab-1a", "xtab-1", ""] {
            assert!(!is_popout(other), "{other}");
        }
    }

    #[test]
    fn a_tab_with_a_window_keeps_it_and_a_new_tab_takes_the_next_label() {
        let mut table = Table::default();
        assert_eq!(table.open(tab("orca:t1", "t1")), Ok(("tab-1".into(), true)));
        assert_eq!(table.open(tab("orca:t2", "t2")), Ok(("tab-2".into(), true)));
        assert_eq!(
            table.open(tab("orca:t1", "t1")),
            Ok(("tab-1".into(), false))
        );
        assert_eq!(table.open(tab("orca:t3", "t3")), Ok(("tab-3".into(), true)));
        assert_eq!(table.label_of("orca:t2").as_deref(), Some("tab-2"));
        assert_eq!(table.label_of("orca:none"), None);
    }

    #[test]
    fn a_label_is_not_used_again_after_its_window_ended() {
        let mut table = Table::default();
        table.open(tab("orca:t1", "t1")).unwrap();
        table.slots.remove("tab-1");
        assert_eq!(table.open(tab("orca:t1", "t1")), Ok(("tab-2".into(), true)));
    }

    #[test]
    fn too_many_windows_are_refused() {
        let mut table = Table::default();
        for n in 0..MAX_WINDOWS {
            table.open(tab(&format!("orca:t{n}"), "h")).unwrap();
        }
        assert!(table.open(tab("orca:more", "h")).is_err());
        assert_eq!(table.open(tab("orca:t0", "h")), Ok(("tab-1".into(), false)));
    }

    #[test]
    fn the_tabs_come_in_the_order_the_windows_were_made() {
        let mut table = Table::default();
        for n in [1, 2, 10, 3] {
            table.open(tab(&format!("orca:t{n}"), "h")).unwrap();
        }
        let ids: Vec<String> = table.tabs().into_iter().map(|t| t.tab).collect();
        assert_eq!(ids, ["orca:t1", "orca:t2", "orca:t10", "orca:t3"]);
    }

    #[test]
    fn what_the_owner_did_names_the_tab_of_the_window() {
        let mut table = Table::default();
        table.open(tab("claude:p1", "h1")).unwrap();
        assert_eq!(
            table.action_of("tab-1", false),
            Some(PopoutAction::Close {
                tab: "claude:p1".into()
            })
        );
        assert_eq!(
            table.action_of("tab-1", true),
            Some(PopoutAction::Restore {
                tab: "claude:p1".into()
            })
        );
        assert_eq!(table.action_of("tab-2", true), None);
    }

    #[test]
    fn a_window_that_the_screen_did_not_end_puts_its_tab_back() {
        let mut table = Table::default();
        table.open(tab("claude:p1", "h1")).unwrap();
        table.open(tab("claude:p2", "h2")).unwrap();
        assert_eq!(
            table.gone("tab-1"),
            Some(PopoutAction::Restore {
                tab: "claude:p1".into()
            })
        );
        assert_eq!(table.label_of("claude:p1"), None);
        assert_eq!(table.end("claude:p2"), Some("tab-2".into()));
        assert_eq!(table.gone("tab-2"), None);
        assert_eq!(table.gone("tab-3"), None);
        assert_eq!(table.end("claude:none"), None);
    }

    #[test]
    fn only_the_main_window_is_the_screen() {
        assert!(is_main("main"));
        for other in ["tab-1", "Main", "", "main "] {
            assert!(!is_main(other), "{other}");
        }
    }

    #[test]
    fn a_tab_is_checked_before_a_window_is_made_for_it() {
        assert!(check(&tab("orca:t1", "t1")).is_ok());
        for bad in [
            tab("", "t1"),
            tab("orca:t1", ""),
            tab("o\nca", "t1"),
            PopoutTab {
                project: String::new(),
                ..tab("orca:t1", "t1")
            },
            PopoutTab {
                title: "a\u{7}b".into(),
                ..tab("orca:t1", "t1")
            },
            PopoutTab {
                environment: Some(String::new()),
                ..tab("orca:t1", "t1")
            },
            PopoutTab {
                title: "x".repeat(MAX_TEXT + 1),
                ..tab("orca:t1", "t1")
            },
        ] {
            assert!(check(&bad).is_err(), "{bad:?}");
        }
        // A title may be empty: the session has no name yet.
        let blank = PopoutTab {
            title: String::new(),
            ..tab("orca:t1", "t1")
        };
        assert!(check(&blank).is_ok());
    }

    fn file_tab(server: Option<&str>) -> PopoutTab {
        PopoutTab {
            tab: "file:3".into(),
            project: "proj_a".into(),
            title: "main.rs".into(),
            status: OrcaStatus::Done,
            label: String::new(),
            environment: Some("Studio".into()),
            files: Some(files()),
            content: PopoutContent::File(PopoutFile {
                path: "/work/a".into(),
                relative: "src/main.rs".into(),
                server: server.map(str::to_owned),
                reply_terminal: None,
            }),
        }
    }

    fn question() -> PopoutDefinition {
        PopoutDefinition {
            target: Some("Studio".into()),
            project: "proj_a".into(),
            path: "/work/a".into(),
            server: "rust".into(),
            relative: "src/main.rs".into(),
            text: "fn main() {}".into(),
            line: 0,
            character: 3,
            word: "main".into(),
        }
    }

    #[test]
    fn a_file_tab_is_checked_like_the_others_and_the_page_holds_its_document() {
        assert!(check(&file_tab(None)).is_ok());
        assert!(check(&file_tab(Some("ruby"))).is_ok());
        assert!(check(&PopoutTab {
            content: PopoutContent::File(PopoutFile {
                path: "/work/a".into(),
                relative: "a.html".into(),
                server: None,
                reply_terminal: Some("term_ok1".into()),
            }),
            ..file_tab(None)
        })
        .is_ok());
        for bad in [
            PopoutFile {
                path: String::new(),
                relative: "a".into(),
                server: None,
                reply_terminal: None,
            },
            PopoutFile {
                path: "/w".into(),
                relative: "a\nb".into(),
                server: None,
                reply_terminal: None,
            },
            PopoutFile {
                path: "/w".into(),
                relative: "a".into(),
                server: Some(String::new()),
                reply_terminal: None,
            },
            PopoutFile {
                path: "/w".into(),
                relative: "a.html".into(),
                server: None,
                reply_terminal: Some("bad-handle".into()),
            },
        ] {
            let tab = PopoutTab {
                content: PopoutContent::File(bad),
                ..file_tab(None)
            };
            assert!(check(&tab).is_err(), "{tab:?}");
        }
        assert!(has_document(&file_tab(None).content));
        assert!(!has_document(&tab("orca:t1", "t1").content));
    }

    #[test]
    fn a_question_of_the_editor_is_about_the_file_of_its_own_window() {
        assert!(check_definition(&file_tab(None), &question()).is_ok());
        let ask = |change: fn(&mut PopoutDefinition)| {
            let mut q = question();
            change(&mut q);
            check_definition(&file_tab(None), &q)
        };
        assert!(ask(|q| q.project = "proj_b".into()).is_err());
        assert!(ask(|q| q.path = "/work/b".into()).is_err());
        assert!(ask(|q| q.relative = "src/lib.rs".into()).is_err());
        assert!(ask(|q| q.target = None).is_err());
        assert!(ask(|q| q.word = String::new()).is_err());
        assert!(ask(|q| q.server = String::new()).is_err());
        assert!(ask(|q| q.text = "x".repeat(MAX_DEFINITION_TEXT + 1)).is_err());
        assert!(ask(|q| q.text = "x".repeat(MAX_DEFINITION_TEXT)).is_ok());
        assert!(check_definition(&file_tab(Some("ruby")), &question()).is_err());
        let mut gem = question();
        gem.server = "ruby".into();
        assert!(check_definition(&file_tab(Some("ruby")), &gem).is_ok());
        assert!(check_definition(&tab("orca:t1", "t1"), &question()).is_err());
    }

    #[test]
    fn a_file_tab_and_what_the_pages_tell_each_other_travel_as_written() {
        let text = r#"{"tab":"file:3","project":"proj_a","title":"main.rs","status":"done","label":"","environment":"Studio","files":{"path":"/work/a","label":"a ・ main","branch":"main"},"content":{"kind":"file","path":"/work/a","relative":"src/main.rs","server":null}}"#;
        let read: PopoutTab = serde_json::from_str(text).unwrap();
        assert_eq!(read, file_tab(None));
        assert_eq!(serde_json::to_string(&read).unwrap(), text);
        assert_eq!(
            serde_json::to_string(&PopoutPage::Close).unwrap(),
            r#"{"kind":"close"}"#
        );
        assert_eq!(
            serde_json::to_string(&PopoutPage::TodoRead).unwrap(),
            r#"{"kind":"todoRead"}"#
        );
        assert_eq!(
            serde_json::to_string(&PopoutPage::Tab {
                tab: Box::new(file_tab(None))
            })
            .unwrap(),
            format!(r#"{{"kind":"tab","tab":{text}}}"#)
        );
        let action = serde_json::to_value(PopoutAction::Definition {
            tab: "file:3".into(),
            query: question(),
        })
        .unwrap();
        assert_eq!(action["kind"], "definition");
        assert_eq!(action["tab"], "file:3");
        assert_eq!(action["query"]["relative"], "src/main.rs");
        assert_eq!(action["query"]["character"], 3);
    }

    #[test]
    fn only_a_tasks_window_is_told_that_todo_was_read() {
        assert!(!reads_todo(&tab("orca:t1", "t1")));
        assert!(!reads_todo(&file_tab(None)));
        assert!(reads_todo(&todo_tab("k1")));
        assert!(!reads_todo(&mail_tab("a@example.com", "t1")));
    }

    #[test]
    fn a_tab_travels_as_the_screen_writes_it() {
        let text = r#"{"tab":"claude:p1","project":"proj_a","title":"t","status":"working","label":"作業中","environment":null,"files":null,"content":{"kind":"claude","handle":"h1","path":"/w","stream":false,"ended":false}}"#;
        let read: PopoutTab = serde_json::from_str(text).unwrap();
        assert_eq!(
            read.content,
            PopoutContent::Claude(PopoutTerminal {
                handle: "h1".into(),
                path: "/w".into(),
                stream: false,
                ended: false
            })
        );
        assert_eq!(serde_json::to_string(&read).unwrap(), text);
    }

    fn diff_tab(commit: Option<PopoutCommit>) -> PopoutTab {
        PopoutTab {
            tab: "diff:2".into(),
            project: "proj_a".into(),
            title: "main.rs".into(),
            status: OrcaStatus::Done,
            label: String::new(),
            environment: None,
            files: Some(files()),
            content: PopoutContent::Diff(PopoutDiff {
                path: "/work/a".into(),
                relative: "src/main.rs".into(),
                commit,
            }),
        }
    }

    fn commit() -> PopoutCommit {
        PopoutCommit {
            id: "abc123".into(),
            short_id: "abc".into(),
            parent_id: Some("def456".into()),
            old_relative: None,
        }
    }

    fn definition_tab() -> PopoutTab {
        PopoutTab {
            tab: "definition:1".into(),
            project: "proj_a".into(),
            title: "定義 ・ main".into(),
            status: OrcaStatus::Done,
            label: String::new(),
            environment: Some("Studio".into()),
            files: Some(files()),
            content: PopoutContent::Definition(question()),
        }
    }

    fn todo_tab(id: &str) -> PopoutTab {
        PopoutTab {
            tab: format!("todo:{id}"),
            project: "todo".into(),
            title: "レポートを書く".into(),
            status: OrcaStatus::Done,
            label: String::new(),
            environment: None,
            files: None,
            content: PopoutContent::Todo(PopoutTodo { id: id.into() }),
        }
    }

    #[test]
    fn a_task_tab_names_a_task_of_todoist_and_belongs_to_no_orca_project() {
        assert!(check(&todo_tab("6X7rM8997g3RQmvh")).is_ok());
        assert!(check(&todo_tab("k2")).is_ok());
        assert!(check(&todo_tab(&"a".repeat(MAX_TASK_ID))).is_ok());
        for bad in ["", "a-b", "a_b", "a b", "a\nb", "あ", "a/b"] {
            assert!(check(&todo_tab(bad)).is_err(), "{bad:?}");
        }
        assert!(check(&todo_tab(&"a".repeat(MAX_TASK_ID + 1))).is_err());
        let mut other = todo_tab("k2");
        other.tab = "todo:k3".into();
        assert!(check(&other).is_err());
        let mut project = todo_tab("k2");
        project.project = "proj_a".into();
        assert!(check(&project).is_err());
        let mut place = todo_tab("k2");
        place.environment = Some("Studio".into());
        assert!(check(&place).is_err());
        let mut long = todo_tab("k2");
        long.title = "あ".repeat(100);
        assert!(check(&long).is_ok());
        long.title = "a\nb".into();
        assert!(check(&long).is_err());
        assert!(!has_document(&todo_tab("k2").content));
    }

    #[test]
    fn a_task_tab_travels_as_the_screen_writes_it_and_has_one_window() {
        let text = r#"{"tab":"todo:k2","project":"todo","title":"レポートを書く","status":"done","label":"","environment":null,"files":null,"content":{"kind":"todo","id":"k2"}}"#;
        let read: PopoutTab = serde_json::from_str(text).unwrap();
        assert_eq!(read, todo_tab("k2"));
        assert_eq!(serde_json::to_string(&read).unwrap(), text);
        let mut table = Table::default();
        assert_eq!(table.open(todo_tab("k2")), Ok(("tab-1".into(), true)));
        assert_eq!(table.open(todo_tab("k2")), Ok(("tab-1".into(), false)));
        assert_eq!(table.open(todo_tab("k3")), Ok(("tab-2".into(), true)));
        assert_eq!(
            table.gone("tab-1"),
            Some(PopoutAction::Restore {
                tab: "todo:k2".into()
            })
        );
    }

    #[test]
    fn a_diff_tab_is_checked_with_its_commit() {
        assert!(check(&diff_tab(None)).is_ok());
        assert!(check(&diff_tab(Some(commit()))).is_ok());
        let bad_id = PopoutCommit {
            id: String::new(),
            ..commit()
        };
        let bad_parent = PopoutCommit {
            parent_id: Some("a\nb".into()),
            ..commit()
        };
        let bad_old = PopoutCommit {
            old_relative: Some(String::new()),
            ..commit()
        };
        for bad in [bad_id, bad_parent, bad_old] {
            assert!(check(&diff_tab(Some(bad.clone()))).is_err(), "{bad:?}");
        }
        let mut no_file = diff_tab(None);
        if let PopoutContent::Diff(d) = &mut no_file.content {
            d.relative = String::new();
        }
        assert!(check(&no_file).is_err());
        assert!(!has_document(&diff_tab(None).content));
    }

    #[test]
    fn a_definition_tab_holds_its_own_question() {
        assert!(check(&definition_tab()).is_ok());
        let ask = |change: fn(&mut PopoutDefinition)| {
            let mut tab = definition_tab();
            if let PopoutContent::Definition(q) = &mut tab.content {
                change(q);
            }
            check(&tab)
        };
        assert!(ask(|q| q.target = None).is_err());
        assert!(ask(|q| q.project = "proj_b".into()).is_err());
        assert!(ask(|q| q.word = String::new()).is_err());
        assert!(ask(|q| q.server = String::new()).is_err());
        assert!(ask(|q| q.text = "x".repeat(MAX_DEFINITION_TEXT + 1)).is_err());
        assert!(!has_document(&definition_tab().content));
    }

    #[test]
    fn the_new_kinds_travel_as_the_screen_writes_them() {
        let text = r#"{"tab":"diff:2","project":"proj_a","title":"main.rs","status":"done","label":"","environment":null,"files":{"path":"/work/a","label":"a ・ main","branch":"main"},"content":{"kind":"diff","path":"/work/a","relative":"src/main.rs","commit":{"id":"abc123","shortId":"abc","parentId":"def456","oldRelative":null}}}"#;
        let read: PopoutTab = serde_json::from_str(text).unwrap();
        assert_eq!(read, diff_tab(Some(commit())));
        assert_eq!(serde_json::to_string(&read).unwrap(), text);
        let definition = serde_json::to_value(definition_tab()).unwrap();
        assert_eq!(definition["content"]["kind"], "definition");
        assert_eq!(definition["content"]["relative"], "src/main.rs");
    }

    #[test]
    fn a_place_is_asked_only_by_the_window_of_a_definition_and_carries_its_question() {
        let mut table = Table::default();
        table.open(definition_tab()).unwrap();
        table.open(file_tab(None)).unwrap();
        let action = table
            .place_of("tab-1", "src/lib.rs".into(), false, 4, 7)
            .unwrap();
        assert_eq!(
            action,
            PopoutAction::Place {
                tab: "definition:1".into(),
                query: question(),
                path: "src/lib.rs".into(),
                outside: false,
                line: 4,
                character: 7
            }
        );
        let value = serde_json::to_value(&action).unwrap();
        assert_eq!(value["kind"], "place");
        assert_eq!(value["query"]["word"], "main");
        assert!(table.place_of("tab-1", String::new(), false, 0, 0).is_err());
        assert!(table.place_of("tab-1", "a\nb".into(), true, 0, 0).is_err());
        assert!(table
            .place_of("tab-2", "src/lib.rs".into(), false, 0, 0)
            .is_err());
        assert!(table
            .place_of("tab-9", "src/lib.rs".into(), false, 0, 0)
            .is_err());
    }

    #[test]
    fn files_context_is_checked_and_refused_on_todo_tabs() {
        let mut with_no_branch = tab("orca:t1", "t1");
        with_no_branch.files = Some(PopoutFiles {
            path: "/work/a".into(),
            label: String::new(),
            branch: None,
        });
        assert!(check(&with_no_branch).is_ok());

        for bad in [
            PopoutFiles {
                path: String::new(),
                label: "a".into(),
                branch: None,
            },
            PopoutFiles {
                path: "/work/a".into(),
                label: "a\nb".into(),
                branch: None,
            },
            PopoutFiles {
                path: "/work/a".into(),
                label: "a".into(),
                branch: Some(String::new()),
            },
            PopoutFiles {
                path: "/work/a".into(),
                label: "a".into(),
                branch: Some("main\n".into()),
            },
        ] {
            let t = PopoutTab {
                files: Some(bad),
                ..tab("orca:t1", "t1")
            };
            assert!(check(&t).is_err(), "{t:?}");
        }

        let mut todo_with_files = todo_tab("k2");
        todo_with_files.files = Some(files());
        assert!(check(&todo_with_files).is_err());
    }

    #[test]
    fn right_pane_actions_validate_inputs_and_refuse_todo_or_missing_files() {
        let mut table = Table::default();
        table.open(tab("orca:t1", "t1")).unwrap();
        table.open(todo_tab("k2")).unwrap();
        let mut no_files = tab("orca:t2", "t2");
        no_files.files = None;
        table.open(no_files).unwrap();

        let open_file = table
            .open_file_of("tab-1", "/work/a".into(), "src/main.rs".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&open_file).unwrap(),
            serde_json::json!({ "kind": "openFile", "tab": "orca:t1", "path": "/work/a", "relative": "src/main.rs" })
        );
        assert!(table
            .open_file_of("tab-1", "".into(), "a.rs".into())
            .is_err());
        assert!(table
            .open_file_of("tab-1", "/work/a".into(), "a\nb".into())
            .is_err());
        assert!(table
            .open_file_of("tab-2", "/work/a".into(), "a.rs".into())
            .is_err());
        assert!(table
            .open_file_of("tab-3", "/work/a".into(), "a.rs".into())
            .is_err());
        assert!(table
            .open_file_of("tab-9", "/work/a".into(), "a.rs".into())
            .is_err());

        let open_diff = table
            .open_diff_of(
                "tab-1",
                "/work/a".into(),
                "src/main.rs".into(),
                Some(commit()),
            )
            .unwrap();
        assert_eq!(
            serde_json::to_value(&open_diff).unwrap()["kind"],
            "openDiff"
        );
        assert!(table
            .open_diff_of(
                "tab-1",
                "/work/a".into(),
                "src/main.rs".into(),
                Some(PopoutCommit {
                    id: String::new(),
                    ..commit()
                })
            )
            .is_err());

        let switched = table
            .branch_switched_of("tab-1", "/work/a".into(), "feat".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&switched).unwrap(),
            serde_json::json!({ "kind": "branchSwitched", "tab": "orca:t1", "path": "/work/a", "branch": "feat" })
        );
        assert!(table
            .branch_switched_of("tab-1", "/work/a".into(), "".into())
            .is_err());

        let picked = table
            .worktree_picked_of("tab-1", "/work/b".into(), "b".into(), "".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&picked).unwrap(),
            serde_json::json!({ "kind": "worktreePicked", "tab": "orca:t1", "path": "/work/b", "name": "b", "gitBranch": "" })
        );
        assert!(table
            .worktree_picked_of("tab-1", "/work/b".into(), "".into(), "main".into())
            .is_err());
        assert!(table
            .worktree_picked_of("tab-1", "/work/b".into(), "b".into(), "a\nb".into())
            .is_err());

        let deleted = table
            .files_deleted_of(
                "tab-1",
                "/work/a".into(),
                vec![OrcaDeleteEntry {
                    relative: "src/old.rs".into(),
                    folder: false,
                }],
            )
            .unwrap();
        assert_eq!(
            serde_json::to_value(&deleted).unwrap()["kind"],
            "filesDeleted"
        );
        assert!(table
            .files_deleted_of("tab-1", "/work/a".into(), vec![])
            .is_err());
        assert!(table
            .files_deleted_of(
                "tab-1",
                "/work/a".into(),
                vec![OrcaDeleteEntry {
                    relative: "".into(),
                    folder: false,
                }]
            )
            .is_err());

        let moved = table
            .file_moved_of("tab-1", "/work/a".into(), "a.rs".into(), "b.rs".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&moved).unwrap(),
            serde_json::json!({ "kind": "fileMoved", "tab": "orca:t1", "path": "/work/a", "from": "a.rs", "to": "b.rs" })
        );
        assert!(table
            .file_moved_of("tab-1", "/work/a".into(), "a.rs".into(), "".into())
            .is_err());
    }

    fn calendar_tab(account: &str, calendar_id: &str, event_id: &str, date: &str) -> PopoutTab {
        PopoutTab {
            tab: format!("cal:{account}/{calendar_id}/{event_id}"),
            project: CALENDAR_PROJECT.into(),
            title: "定例".into(),
            status: OrcaStatus::Done,
            label: "".into(),
            environment: None,
            files: None,
            content: PopoutContent::CalendarEvent(PopoutCalendarEvent {
                account: account.into(),
                calendar_id: calendar_id.into(),
                event_id: event_id.into(),
                date: date.into(),
            }),
        }
    }

    #[test]
    fn an_event_tab_names_an_event_of_a_calendar_and_belongs_to_no_orca_project() {
        let tab = calendar_tab("alice@example.com", "work", "ev1", "2026-12-10");
        assert!(check(&tab).is_ok());
        assert!(!has_document(&tab.content));
        let holiday = calendar_tab(
            "alice@example.com",
            "en.japanese#holiday@group.v.calendar.google.com",
            "ev1_20261210T010000Z",
            "2026-02-28",
        );
        assert!(check(&holiday).is_ok());
        let json = serde_json::json!({
            "tab": "cal:alice@example.com/work/ev1",
            "project": "calendar",
            "title": "定例",
            "status": "done",
            "label": "",
            "environment": null,
            "files": null,
            "content": { "kind": "calendarEvent", "account": "alice@example.com", "calendarId": "work", "eventId": "ev1", "date": "2026-12-10" }
        });
        let decoded: PopoutTab = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(decoded, tab);
        assert_eq!(serde_json::to_value(&decoded).unwrap(), json);
    }

    #[test]
    fn an_event_tab_with_a_value_that_is_no_event_is_refused() {
        for account in ["", "no-at-sign", "a/b@example.com", "a b@example.com"] {
            let t = calendar_tab(account, "work", "ev1", "2026-12-10");
            assert!(check(&t).is_err(), "account: {account:?}");
        }
        for bad in ["", "a/b", "a\nb", &"a".repeat(MAX_CALENDAR_ID + 1)] {
            assert!(
                check(&calendar_tab("a@example.com", bad, "ev1", "2026-12-10")).is_err(),
                "calendar: {bad:?}"
            );
            assert!(
                check(&calendar_tab("a@example.com", "work", bad, "2026-12-10")).is_err(),
                "event: {bad:?}"
            );
        }
        for date in [
            "",
            "2026-12-1",
            "2026-1-10",
            "2026-13-01",
            "2026-02-30",
            "2026/12/10",
            "2026-12-10T00:00",
            "tomorrow",
        ] {
            assert!(
                check(&calendar_tab("a@example.com", "work", "ev1", date)).is_err(),
                "date: {date:?}"
            );
        }
        let mut other = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        other.tab = "cal:a@example.com/work/ev2".into();
        assert!(check(&other).is_err());
        let mut project = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        project.project = "proj_example-app".into();
        assert!(check(&project).is_err());
        let mut env = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        env.environment = Some("Studio".into());
        assert!(check(&env).is_err());
        let mut with_files = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        with_files.files = Some(files());
        assert!(check(&with_files).is_err());
    }

    #[test]
    fn only_an_events_window_is_told_that_the_week_was_read() {
        let event = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        assert!(reads_calendar(&event));
        assert!(!reads_calendar(&todo_tab("k1")));
        assert!(!reads_calendar(&mail_tab("a@example.com", "t1")));
        assert!(!reads_calendar(&tab("orca:t1", "t1")));
        assert!(!reads_calendar(&feature_tab(PopoutFeatureKind::Calendar)));
        assert!(!reads_todo(&event));
        assert_eq!(
            serde_json::to_string(&PopoutPage::CalendarRead).unwrap(),
            r#"{"kind":"calendarRead"}"#
        );
    }

    #[test]
    fn the_same_event_opens_one_window() {
        let mut table = Table::default();
        let ev1 = calendar_tab("a@example.com", "work", "ev1", "2026-12-10");
        assert_eq!(table.open(ev1.clone()), Ok(("tab-1".into(), true)));
        assert_eq!(table.open(ev1), Ok(("tab-1".into(), false)));
        assert_eq!(
            table.open(calendar_tab("a@example.com", "work", "ev2", "2026-12-10")),
            Ok(("tab-2".into(), true))
        );
        let (label, _) = table
            .open(calendar_tab("a@example.com", "work", "ev1", "2026-12-10"))
            .unwrap();
        assert!(table.dev_slot(&label).is_err());
        assert!(table.files_slot(&label).is_err());
    }

    fn mail_tab(account: &str, id: &str) -> PopoutTab {
        PopoutTab {
            tab: format!("mail:{account}/{id}"),
            project: MAIL_PROJECT.into(),
            title: "件名".into(),
            status: OrcaStatus::Done,
            label: "".into(),
            environment: None,
            files: None,
            content: PopoutContent::Mail(PopoutMail {
                account: account.into(),
                id: id.into(),
            }),
        }
    }

    #[test]
    fn mail_tab_validates_fields_and_roundtrips_json() {
        let gmail = mail_tab("alice@example.com", "18c3f0a1b2");
        assert!(check(&gmail).is_ok());
        assert!(!has_document(&gmail.content));
        let icloud = mail_tab("alice@icloud.com", &"3c6162".repeat(40));
        assert!(check(&icloud).is_ok());
        // A long iCloud hex thread id (up to MAX_MAIL_ID) produces a `mail:{account}/{id}` tab longer than MAX_TEXT (#1716).
        let long_icloud = mail_tab("alice@icloud.com", &"a".repeat(MAX_MAIL_ID));
        assert!(long_icloud.tab.len() > MAX_TEXT);
        assert!(check(&long_icloud).is_ok());
        let max_account = format!(
            "{}@example.com",
            "a".repeat(MAX_MAIL_ACCOUNT - "@example.com".len())
        );
        let max_both = mail_tab(&max_account, &"f".repeat(MAX_MAIL_ID));
        assert!(check(&max_both).is_ok());

        let json = serde_json::json!({
            "tab": "mail:alice@example.com/18c3f0a1b2",
            "project": "mail",
            "title": "件名",
            "status": "done",
            "label": "",
            "environment": null,
            "files": null,
            "content": { "kind": "mail", "account": "alice@example.com", "id": "18c3f0a1b2" }
        });
        let decoded: PopoutTab = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(decoded, gmail);
        assert_eq!(serde_json::to_value(&decoded).unwrap(), json);

        for bad_account in [
            "",
            "no-at-sign",
            "a/b@example.com",
            "a b@example.com",
            "a\nb@example.com",
            &format!("{}@example.com", "a".repeat(MAX_MAIL_ACCOUNT)),
        ] {
            let t = mail_tab(bad_account, "t1");
            assert!(check(&t).is_err(), "account: {bad_account:?}");
        }

        for bad_id in [
            "",
            "a/b",
            "../t1",
            "t1..t2",
            "t1\nt2",
            "t1 t2",
            "t1-t2",
            &"a".repeat(MAX_MAIL_ID + 1),
        ] {
            let t = mail_tab("alice@example.com", bad_id);
            assert!(check(&t).is_err(), "id: {bad_id:?}");
        }

        let mut bad_tab = mail_tab("alice@example.com", "t1");
        bad_tab.tab = "mail:bob@example.com/t1".into();
        assert!(check(&bad_tab).is_err());

        let mut bad_project = mail_tab("alice@example.com", "t1");
        bad_project.project = "proj_1".into();
        assert!(check(&bad_project).is_err());

        let mut with_env = mail_tab("alice@example.com", "t1");
        with_env.environment = Some("env1".into());
        assert!(check(&with_env).is_err());

        let mut with_files = mail_tab("alice@example.com", "t1");
        with_files.files = Some(PopoutFiles {
            path: "/work/a".into(),
            label: "a".into(),
            branch: None,
        });
        assert!(check(&with_files).is_err());
    }

    #[test]
    fn mail_window_refuses_right_pane_slots() {
        let mut table = Table::default();
        let (label, made) = table.open(mail_tab("alice@example.com", "t1")).unwrap();
        assert!(made);
        assert!(table.dev_slot(&label).is_err());
        assert!(table.files_slot(&label).is_err());
        assert!(table
            .open_file_of(&label, "/work/a".into(), "a.rs".into())
            .is_err());
        assert!(table.lsp_changed_of(&label, None, "proj_a".into()).is_err());
        assert!(table
            .lsp_started_of(&label, Some("t:l".into()), Some("h1".into()), None)
            .is_err());
    }

    #[test]
    fn right_pane_lsp_actions_validate_inputs_and_refuse_todo_and_no_files_windows() {
        let mut table = Table::default();
        table.open(tab("orca:t1", "t1")).unwrap();
        let mut no_files = tab("orca:t2", "t2");
        no_files.files = None;
        table.open(no_files).unwrap();
        let todo_tab = PopoutTab {
            tab: "todo:k1".into(),
            project: TODO_PROJECT.into(),
            title: "task".into(),
            status: OrcaStatus::Done,
            label: "".into(),
            environment: None,
            files: None,
            content: PopoutContent::Todo(PopoutTodo { id: "k1".into() }),
        };
        table.open(todo_tab).unwrap();

        let changed = table
            .lsp_changed_of("tab-1", Some("Studio".into()), "proj_a".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&changed).unwrap(),
            serde_json::json!({
                "kind": "lspChanged",
                "tab": "orca:t1",
                "target": "Studio",
                "project": "proj_a",
            })
        );
        let changed_local = table
            .lsp_changed_of("tab-1", None, "proj_a".into())
            .unwrap();
        assert_eq!(
            serde_json::to_value(&changed_local).unwrap(),
            serde_json::json!({
                "kind": "lspChanged",
                "tab": "orca:t1",
                "target": null,
                "project": "proj_a",
            })
        );
        for bad_label in ["tab-99", "tab-2", "tab-3"] {
            assert!(table
                .lsp_changed_of(bad_label, None, "proj_a".into())
                .is_err());
            assert!(table
                .lsp_started_of(bad_label, Some("t1:l1".into()), Some("h1".into()), None)
                .is_err());
        }
        assert!(table.lsp_changed_of("tab-1", None, "".into()).is_err());
        assert!(table.lsp_changed_of("tab-1", None, "a\nb".into()).is_err());
        assert!(table
            .lsp_changed_of("tab-1", None, "x".repeat(MAX_TEXT + 1))
            .is_err());
        assert!(table
            .lsp_changed_of("tab-1", Some("".into()), "proj_a".into())
            .is_err());
        assert!(table
            .lsp_changed_of("tab-1", Some("a\tb".into()), "proj_a".into())
            .is_err());

        let started = table
            .lsp_started_of(
                "tab-1",
                Some("pane:1".into()),
                Some("term_1".into()),
                Some("Studio".into()),
            )
            .unwrap();
        assert_eq!(
            serde_json::to_value(&started).unwrap(),
            serde_json::json!({
                "kind": "lspStarted",
                "tab": "orca:t1",
                "launched": { "paneKey": "pane:1", "handle": "term_1" },
                "target": "Studio",
            })
        );
        let started_empty = table.lsp_started_of("tab-1", None, None, None).unwrap();
        assert_eq!(
            serde_json::to_value(&started_empty).unwrap(),
            serde_json::json!({
                "kind": "lspStarted",
                "tab": "orca:t1",
                "launched": { "paneKey": null, "handle": null },
                "target": null,
            })
        );
        assert!(table
            .lsp_started_of("tab-1", Some("".into()), None, None)
            .is_err());
        assert!(table
            .lsp_started_of("tab-1", Some("a\nb".into()), None, None)
            .is_err());
        assert!(table
            .lsp_started_of("tab-1", None, Some("".into()), None)
            .is_err());
        assert!(table
            .lsp_started_of("tab-1", None, Some("a\rb".into()), None)
            .is_err());
        assert!(table
            .lsp_started_of("tab-1", None, None, Some("".into()))
            .is_err());
        assert!(table
            .lsp_started_of("tab-1", None, None, Some("a\0b".into()))
            .is_err());
    }

    fn group_tab(id: &str, name: Option<&str>, projects: Vec<OrcaProjectRef>) -> PopoutTab {
        PopoutTab {
            tab: id.into(),
            project: name.map_or_else(
                || {
                    projects
                        .first()
                        .map_or_else(|| "proj_a".into(), |p| p.project_key.clone())
                },
                |n| format!("group:{n}"),
            ),
            title: name.unwrap_or("example-app").into(),
            status: OrcaStatus::Working,
            label: "作業中".into(),
            environment: None,
            files: Some(files()),
            content: PopoutContent::Group(PopoutGroup {
                group_id: id.into(),
                group_name: name.map(Into::into),
                color: name.map(|_| "blue".into()),
                projects,
                streamed: vec![],
            }),
        }
    }

    #[test]
    fn a_group_tab_is_checked_and_deduplicated_in_the_table() {
        let proj_a = OrcaProjectRef {
            environment: None,
            project_key: "proj_a".into(),
            worktree: None,
        };
        let proj_b = OrcaProjectRef {
            environment: Some("Studio".into()),
            project_key: "proj_b".into(),
            worktree: None,
        };
        let valid = group_tab(
            "group:feature-dev",
            Some("feature-dev"),
            vec![proj_a.clone(), proj_b.clone()],
        );
        assert!(check(&valid).is_ok());
        assert!(has_document(&valid.content));
        assert!(!reads_todo(&valid));

        let solo = group_tab("solo:/proj_a", None, vec![proj_a.clone()]);
        assert!(check(&solo).is_ok());

        let json = serde_json::to_value(&valid.content).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "group",
                "groupId": "group:feature-dev",
                "groupName": "feature-dev",
                "color": "blue",
                "projects": [
                    { "environment": null, "projectKey": "proj_a" },
                    { "environment": "Studio", "projectKey": "proj_b" },
                ],
                "streamed": [],
            })
        );
        let old = serde_json::json!({
            "kind": "group",
            "groupId": "group:feature-dev",
            "groupName": "feature-dev",
            "projects": [{ "environment": null, "projectKey": "proj_a" }],
        });
        match serde_json::from_value::<PopoutContent>(old).unwrap() {
            PopoutContent::Group(g) => {
                assert!(g.streamed.is_empty());
                assert_eq!(g.color, None);
            }
            other => panic!("{other:?}"),
        }
        let mut streamed = valid.clone();
        if let PopoutContent::Group(g) = &mut streamed.content {
            g.streamed = vec![None, Some("Studio".into())];
        }
        assert!(check(&streamed).is_ok());
        let again: PopoutContent =
            serde_json::from_value(serde_json::to_value(&streamed.content).unwrap()).unwrap();
        assert_eq!(again, streamed.content);

        for bad in [
            group_tab("", Some("feature-dev"), vec![proj_a.clone()]),
            group_tab("group:a\nb", Some("feature-dev"), vec![proj_a.clone()]),
            PopoutTab {
                tab: "group:other".into(),
                ..valid.clone()
            },
            group_tab("group:feature-dev", Some(""), vec![proj_a.clone()]),
            group_tab("group:feature-dev", Some("a\tb"), vec![proj_a.clone()]),
            group_tab("group:feature-dev", Some("feature-dev"), vec![]),
            {
                let mut bad = valid.clone();
                if let PopoutContent::Group(g) = &mut bad.content {
                    g.color = Some("pink".into());
                }
                bad
            },
            group_tab(
                "group:feature-dev",
                Some("feature-dev"),
                (0..=MAX_GROUP_PROJECTS)
                    .map(|i| OrcaProjectRef {
                        environment: None,
                        project_key: format!("proj_{i}"),
                        worktree: None,
                    })
                    .collect(),
            ),
            group_tab(
                "group:feature-dev",
                Some("feature-dev"),
                vec![OrcaProjectRef {
                    environment: None,
                    project_key: String::new(),
                    worktree: None,
                }],
            ),
            group_tab(
                "group:feature-dev",
                Some("feature-dev"),
                vec![OrcaProjectRef {
                    environment: Some("a\nb".into()),
                    project_key: "proj_a".into(),
                    worktree: None,
                }],
            ),
            {
                let mut bad = valid.clone();
                if let PopoutContent::Group(g) = &mut bad.content {
                    g.streamed = vec![Some("a\nb".into())];
                }
                bad
            },
            {
                let mut bad = valid.clone();
                if let PopoutContent::Group(g) = &mut bad.content {
                    g.streamed = vec![None; MAX_GROUP_PROJECTS + 1];
                }
                bad
            },
        ] {
            assert!(check(&bad).is_err(), "{bad:?}");
        }

        let mut table = Table::default();
        assert_eq!(table.open(valid.clone()), Ok(("tab-1".into(), true)));
        assert_eq!(table.open(valid.clone()), Ok(("tab-1".into(), false)));
        assert!(table.dev_slot("tab-1").is_ok());
        assert!(table.files_slot("tab-1").is_ok());
    }

    #[test]
    fn the_title_of_a_group_window_is_edited_with_a_checked_name_and_color() {
        let proj_a = OrcaProjectRef {
            environment: None,
            project_key: "proj_a".into(),
            worktree: None,
        };
        let mut table = Table::default();
        let (group, _) = table
            .open(group_tab(
                "group:feature-dev",
                Some("feature-dev"),
                vec![proj_a.clone()],
            ))
            .unwrap();
        let (solo, _) = table
            .open(group_tab("solo:/proj_a", None, vec![proj_a]))
            .unwrap();
        let (shell, _) = table.open(tab("orca:t1", "t1")).unwrap();

        assert_eq!(
            table.group_edit_of(&group, "  renamed  ", "green".into()),
            Ok(PopoutAction::GroupEdit {
                tab: "group:feature-dev".into(),
                name: "renamed".into(),
                color: "green".into(),
            })
        );
        assert_eq!(
            table.group_edit_of(&solo, &"あ".repeat(64), "teal".into()),
            Ok(PopoutAction::GroupEdit {
                tab: "solo:/proj_a".into(),
                name: "あ".repeat(64),
                color: "teal".into(),
            })
        );
        for name in ["", "   ", "a\nb", &"あ".repeat(65)] {
            assert!(
                table.group_edit_of(&group, name, "blue".into()).is_err(),
                "{name:?}"
            );
        }
        for color in ["", "pink", "Blue"] {
            assert!(
                table
                    .group_edit_of(&group, "renamed", color.into())
                    .is_err(),
                "{color:?}"
            );
        }
        assert!(table
            .group_edit_of(&shell, "renamed", "blue".into())
            .is_err());
        assert!(table
            .group_edit_of("tab-99", "renamed", "blue".into())
            .is_err());
    }

    #[test]
    fn rail_set_validates_modes_and_window_kind() {
        let mut table = Table::default();
        let (shell, _) = table.open(tab("orca:t1", "t1")).unwrap();
        let (todo, _) = table.open(todo_tab("task1")).unwrap();
        let (mail, _) = table.open(mail_tab("user@example.com", "m1")).unwrap();

        assert_eq!(
            table.rail_set_of(
                &shell,
                vec!["files".into(), "sessions".into()],
                vec!["server".into()],
            ),
            Ok(PopoutAction::RailSet {
                tab: "orca:t1".into(),
                top: vec!["files".into(), "sessions".into()],
                bottom: vec!["server".into()],
            })
        );
        assert!(table
            .rail_set_of(&shell, vec!["jira".into()], vec![])
            .is_err());
        assert!(table
            .rail_set_of(&shell, vec!["unknown".into()], vec![])
            .is_err());
        assert!(table
            .rail_set_of(&shell, vec!["files".into()], vec!["files".into()])
            .is_err());
        assert!(table
            .rail_set_of(&todo, vec!["files".into()], vec![])
            .is_err());
        assert!(table
            .rail_set_of(&mail, vec!["files".into()], vec![])
            .is_err());
        assert!(table
            .rail_set_of("tab-99", vec!["files".into()], vec![])
            .is_err());
    }

    fn feature_tab(feature: PopoutFeatureKind) -> PopoutTab {
        PopoutTab {
            tab: format!("feat:{}", feature.as_str()),
            project: FEATURE_PROJECT.into(),
            title: "Todo".into(),
            status: OrcaStatus::Done,
            label: String::new(),
            environment: None,
            files: None,
            content: PopoutContent::Feature(PopoutFeature { feature }),
        }
    }

    #[test]
    fn feature_tab_checks_shape_reads_todo_and_rejects_right_pane() {
        for kind in [
            PopoutFeatureKind::Mail,
            PopoutFeatureKind::Calendar,
            PopoutFeatureKind::Todo,
            PopoutFeatureKind::Slack,
            PopoutFeatureKind::Database,
            PopoutFeatureKind::Jira,
        ] {
            let valid = feature_tab(kind);
            assert!(check(&valid).is_ok(), "{kind:?}");
            assert_eq!(
                has_document(&valid.content),
                kind == PopoutFeatureKind::Database
            );
            assert_eq!(reads_todo(&valid), kind == PopoutFeatureKind::Todo);
        }

        let mut wrong_tab = feature_tab(PopoutFeatureKind::Todo);
        wrong_tab.tab = "feat:mail".into();
        assert!(check(&wrong_tab).is_err());

        let mut wrong_project = feature_tab(PopoutFeatureKind::Todo);
        wrong_project.project = "todo".into();
        assert!(check(&wrong_project).is_err());

        let mut with_env = feature_tab(PopoutFeatureKind::Todo);
        with_env.environment = Some("Studio".into());
        assert!(check(&with_env).is_err());

        let mut with_files = feature_tab(PopoutFeatureKind::Todo);
        with_files.files = Some(files());
        assert!(check(&with_files).is_err());

        let mut table = Table::default();
        let (feat, _) = table.open(feature_tab(PopoutFeatureKind::Todo)).unwrap();
        assert!(table.dev_slot(&feat).is_err());
        assert!(table.files_slot(&feat).is_err());
        assert!(table
            .rail_set_of(&feat, vec!["files".into()], vec![])
            .is_err());
    }

    #[test]
    fn open_preview_checks_inputs_and_matches_only_member_group_slots() {
        assert!(check_open_preview(
            &None,
            "proj_example-app",
            "/work/example-app",
            "tmp/page.html",
            &Some("term_abc".into()),
        )
        .is_ok());
        assert!(check_open_preview(
            &Some("Studio".into()),
            "proj_example-app",
            "/work/example-app",
            "tmp/page.html",
            &None,
        )
        .is_ok());
        assert!(check_open_preview(
            &Some("".into()),
            "proj_example-app",
            "/work/example-app",
            "tmp/page.html",
            &None,
        )
        .is_err());
        assert!(
            check_open_preview(&None, "", "/work/example-app", "tmp/page.html", &None,).is_err()
        );
        assert!(check_open_preview(
            &None,
            "proj_example-app",
            "/work/example-app",
            "tmp/page.html",
            &Some("bad".into()),
        )
        .is_err());

        let mut table = Table::default();
        let group = group_tab(
            "group:feature-dev",
            Some("feature-dev"),
            vec![
                OrcaProjectRef {
                    environment: None,
                    project_key: "proj_example-app".into(),
                    worktree: None,
                },
                OrcaProjectRef {
                    environment: Some("Studio".into()),
                    project_key: "proj_api".into(),
                    worktree: None,
                },
            ],
        );
        table.open(group).unwrap();
        table.open(tab("orca:t1", "p")).unwrap();

        assert!(table
            .group_preview_slot("group:feature-dev", &None, "proj_example-app")
            .is_some());
        assert!(table
            .group_preview_slot("group:feature-dev", &Some("Studio".into()), "proj_api")
            .is_some());
        assert!(table
            .group_preview_slot(
                "group:feature-dev",
                &Some("Studio".into()),
                "proj_example-app"
            )
            .is_none());
        assert!(table
            .group_preview_slot("group:feature-dev", &None, "proj_other")
            .is_none());
        assert!(table.group_preview_slot("orca:t1", &None, "p").is_none());
        assert!(table
            .group_preview_slot("group:missing", &None, "proj_example-app")
            .is_none());
    }
}
