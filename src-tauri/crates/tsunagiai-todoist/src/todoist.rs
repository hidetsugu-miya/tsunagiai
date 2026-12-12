use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use chrono::{
    DateTime, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, TimeZone, Utc,
};
use reqwest::Method;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
#[cfg(test)]
use ts_rs::TS;
use url::Url;

use crate::{
    accounts::write_atomic,
    auth::{config_dir, KEYRING_SERVICE},
    claude::{self, Summary},
    gmail::{log_failure, ApiError},
    keychain, slack,
};

const API_URL: &str = "https://api.todoist.com/api/v1";
const WEB_TASK_URL: &str = "https://app.todoist.com/app/task";
const WEB_PROJECT_URL: &str = "https://app.todoist.com/app/project";
pub const TOKEN_USER: &str = "todoist";
pub const CUSTOM_TOKEN_USER: &str = "custom";
/// The token has a service of its own: under the Gmail accounts' one, a name from outside could reach it as an account.
const TOKEN_SERVICE: &str = "jp.mysis.tsunagiai.todoist";
const SETTINGS_FILE: &str = "todo-settings.json";
/// Todoist refuses a task name longer than this.
const CONTENT_LIMIT: usize = 500;
/// Todoist refuses a task description longer than this.
const DESCRIPTION_LIMIT: usize = 16_384;
/// Todoist keeps up to this many labels on a task.
const LABELS_MAX: usize = 50;
const PRIORITY_RANGE: &str = "優先度は 1〜4 で指定してください";
const PAGE_LIMIT: &str = "200";
// shortcut: past these many pages (200 items each) the rest is dropped, upgrade if the list ever grows that long.
const MAX_DONE_PAGES: usize = 5;
const SYNC_RESOURCES: &str = r#"["items","projects","labels","reminders"]"#;
/// The completed-tasks endpoint takes a range of up to 3 months; completed subtasks older than that are not counted.
const DONE_DAYS: i64 = 90;
/// Todoist's `charcoal`, which a client shows for a color name it does not know.
const DEFAULT_COLOR: &str = "#808080";

// Todoist's project color names and hexadecimal values (the "Colors" table of the API v1 reference).
const COLORS: [(&str, &str); 20] = [
    ("berry_red", "#B8255F"),
    ("red", "#DC4C3E"),
    ("orange", "#C77100"),
    ("yellow", "#B29104"),
    ("olive_green", "#949C31"),
    ("lime_green", "#65A33A"),
    ("green", "#369307"),
    ("mint_green", "#42A393"),
    ("teal", "#148FAD"),
    ("sky_blue", "#319DC0"),
    ("light_blue", "#6988A4"),
    ("blue", "#4180FF"),
    ("grape", "#692EC2"),
    ("violet", "#CA3FEE"),
    ("lavender", "#A4698C"),
    ("magenta", "#E05095"),
    ("salmon", "#C9766F"),
    ("charcoal", "#808080"),
    ("grey", "#999999"),
    ("taupe", "#8F7A69"),
];

#[derive(Deserialize, Clone)]
struct ApiDue {
    date: String,
    #[serde(default)]
    string: String,
    #[serde(default)]
    is_recurring: bool,
}

#[derive(Deserialize, Clone)]
struct ApiTask {
    id: String,
    #[serde(default)]
    project_id: String,
    parent_id: Option<String>,
    #[serde(default)]
    content: String,
    #[serde(default)]
    description: String,
    #[serde(default = "natural_priority")]
    priority: u8,
    due: Option<ApiDue>,
    #[serde(default)]
    child_order: i64,
    /// A fractional index that sorts as text (T-2); `None` for a task Todoist has not given one yet.
    #[serde(default)]
    order_key: Option<String>,
    #[serde(default)]
    section_id: Option<String>,
    /// The Sync API sends a task that was completed or deleted since the last sync.
    #[serde(default)]
    checked: bool,
    #[serde(default)]
    is_deleted: bool,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    note_count: usize,
    #[serde(default)]
    completed_at: Option<String>,
}

fn natural_priority() -> u8 {
    1
}

#[derive(Deserialize, Clone)]
struct ApiProject {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    color: String,
    #[serde(default)]
    inbox_project: bool,
    #[serde(default)]
    child_order: i64,
    parent_id: Option<String>,
    #[serde(default)]
    is_archived: bool,
    #[serde(default)]
    is_deleted: bool,
}

/// Shared labels are not in the sync answer; they appear only in a task's `labels`.
#[derive(Deserialize, Clone)]
struct ApiLabel {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    color: String,
    #[serde(default)]
    item_order: i64,
    #[serde(default)]
    is_deleted: bool,
}

/// Location reminders (`type == "location"`) are skipped when building `Todo`.
#[derive(Deserialize, Clone)]
struct ApiReminder {
    id: String,
    #[serde(default)]
    item_id: String,
    #[serde(default, rename = "type")]
    kind: String,
    #[serde(default)]
    minute_offset: Option<i64>,
    due: Option<ApiDue>,
    #[serde(default)]
    is_deleted: bool,
}

/// The Sync API's answer: with `full_sync` everything active, otherwise only what changed since the `sync_token` that was sent.
#[derive(Deserialize)]
struct SyncResponse {
    sync_token: String,
    #[serde(default)]
    full_sync: bool,
    #[serde(default)]
    items: Vec<ApiTask>,
    #[serde(default)]
    projects: Vec<ApiProject>,
    #[serde(default)]
    labels: Vec<ApiLabel>,
    #[serde(default)]
    reminders: Vec<ApiReminder>,
}

impl SyncResponse {
    /// Whether the answer reports no change: applying it leaves the tasks, projects, labels and reminders as they were.
    fn is_unchanged(&self) -> bool {
        !self.full_sync
            && self.items.is_empty()
            && self.projects.is_empty()
            && self.labels.is_empty()
            && self.reminders.is_empty()
    }
}

/// The active tasks, the projects, the personal labels and the reminders as the last sync left them.
#[derive(Default)]
struct SyncData {
    /// The connection target the data was fetched with: another provider, endpoint or token means another connection, whose data this is not.
    owner: Option<ActiveTarget>,
    sync_token: Option<String>,
    tasks: Vec<ApiTask>,
    projects: Vec<ApiProject>,
    labels: Vec<ApiLabel>,
    reminders: Vec<ApiReminder>,
}

fn upsert<T>(
    list: &mut Vec<T>,
    changed: Vec<T>,
    id: impl Fn(&T) -> &str,
    gone: impl Fn(&T) -> bool,
) {
    for c in changed {
        let at = list.iter().position(|t| id(t) == id(&c));
        match (at, gone(&c)) {
            (Some(i), true) => {
                list.remove(i);
            }
            (Some(i), false) => list[i] = c,
            (None, false) => list.push(c),
            (None, true) => {}
        }
    }
}

fn apply_sync(data: &mut SyncData, done: &mut Vec<ApiTask>, res: SyncResponse) {
    let task_gone = |t: &ApiTask| t.checked || t.is_deleted;
    let project_gone = |p: &ApiProject| p.is_archived || p.is_deleted;
    let label_gone = |l: &ApiLabel| l.is_deleted;
    let reminder_gone = |r: &ApiReminder| r.is_deleted;
    let changed: HashSet<&str> = res.items.iter().map(|t| t.id.as_str()).collect();
    done.retain(|d| !changed.contains(d.id.as_str()));
    done.extend(
        res.items
            .iter()
            .filter(|t| t.checked && !t.is_deleted)
            .cloned(),
    );
    if res.full_sync {
        data.tasks = res.items.into_iter().filter(|t| !task_gone(t)).collect();
        data.projects = res
            .projects
            .into_iter()
            .filter(|p| !project_gone(p))
            .collect();
        let kept_projects: HashSet<&str> = data.projects.iter().map(|p| p.id.as_str()).collect();
        done.retain(|t| t.project_id.is_empty() || kept_projects.contains(t.project_id.as_str()));
        data.labels = res.labels.into_iter().filter(|l| !label_gone(l)).collect();
        data.reminders = res
            .reminders
            .into_iter()
            .filter(|r| !reminder_gone(r))
            .collect();
    } else {
        upsert(&mut data.tasks, res.items, |t| &t.id, task_gone);
        // The tasks of a project that is gone are not reported again.
        let gone: HashSet<&str> = res
            .projects
            .iter()
            .filter(|p| project_gone(p))
            .map(|p| p.id.as_str())
            .collect();
        data.tasks.retain(|t| !gone.contains(t.project_id.as_str()));
        done.retain(|t| !gone.contains(t.project_id.as_str()));
        upsert(&mut data.projects, res.projects, |p| &p.id, project_gone);
        upsert(&mut data.labels, res.labels, |l| &l.id, label_gone);
        upsert(&mut data.reminders, res.reminders, |r| &r.id, reminder_gone);
    }
    data.sync_token = Some(res.sync_token);
}

/// The completed-tasks endpoint calls its list `items`.
#[derive(Deserialize)]
struct Page<T> {
    #[serde(alias = "items")]
    results: Vec<T>,
    next_cursor: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct Due {
    date: String,
    time: Option<String>,
    /// Todoist's human-readable form ("every day", "明日"); the due chip shows it only for a repeating task.
    string: String,
    /// Repeats ("every week"); a day picked from a calendar would replace the repeat, so the due chip only edits its text.
    #[serde(default)]
    recurring: bool,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone, Copy)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum Bucket {
    Overdue,
    Today,
    Upcoming,
    #[serde(rename = "none")]
    NoDue,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Subtask {
    id: String,
    content: String,
    done: bool,
    due: Option<Due>,
    /// Empty or 0 in a cache written before these fields existed.
    #[serde(default)]
    description: String,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    comment_count: usize,
    #[serde(default)]
    sub_done: usize,
    #[serde(default)]
    sub_total: usize,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ParentRef {
    id: String,
    content: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ReminderItem {
    id: String,
    kind: String,
    #[cfg_attr(test, ts(type = "number | null"))]
    minute_offset: Option<i64>,
    due_date: Option<String>,
    due_time: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    id: String,
    content: String,
    description: String,
    project_id: String,
    /// As the Todoist apps number it: 1 is the most urgent, 4 the natural one.
    priority: u8,
    due: Option<Due>,
    bucket: Bucket,
    /// Set again when a cache is read, so a cache written before this field existed gets it.
    #[serde(default)]
    #[cfg_attr(test, ts(type = "number | null"))]
    due_at: Option<i64>,
    subtasks: Vec<Subtask>,
    sub_done: usize,
    sub_total: usize,
    parent: Option<ParentRef>,
    /// Empty in a cache written before this field existed, and for an ID `task_web_url` refuses.
    #[serde(default)]
    url: String,
    /// Empty in a cache written before this field existed.
    #[serde(default)]
    labels: Vec<String>,
    /// Location reminders are skipped. Empty in a cache written before this field existed.
    #[serde(default)]
    reminders: Vec<ReminderItem>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ProjectItem {
    id: String,
    name: String,
    color: String,
    inbox: bool,
    parent_id: Option<String>,
    depth: u32,
    /// Empty in a cache written before this field existed, for the custom provider, and for an ID `project_web_url` refuses.
    #[serde(default)]
    url: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct LabelItem {
    name: String,
    color: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct CompletedTaskItem {
    id: String,
    content: String,
    description: String,
    project_id: String,
    /// As the Todoist apps number it: 1 is the most urgent, 4 the natural one.
    priority: u8,
    completed_date: Option<String>,
    completed_time: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct Todo {
    projects: Vec<ProjectItem>,
    /// Empty in a cache written before this field existed.
    #[serde(default)]
    labels: Vec<LabelItem>,
    tasks: Vec<TaskItem>,
    /// Recent completed tasks (T-12), newest first. Empty in a cache written before this field existed.
    #[serde(default)]
    completed: Vec<CompletedTaskItem>,
    /// Set only when Todoist could not be reached and this is the last fetched content; never stored in the cache.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    offline: Option<Offline>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Offline {
    fetched_at: String,
    reason: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone, Copy, Default)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum TodoProvider {
    #[default]
    Todoist,
    Custom,
}

impl TodoProvider {
    fn label(self) -> &'static str {
        match self {
            Self::Todoist => "Todoist",
            Self::Custom => "カスタム API",
        }
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TodoConnectionState {
    pub provider: TodoProvider,
    pub todoist_connected: bool,
    pub custom_connected: bool,
    pub custom_endpoint: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct TodoSettings {
    #[serde(default)]
    provider: TodoProvider,
    #[serde(default)]
    custom_endpoint: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
struct ActiveTarget {
    provider: TodoProvider,
    api_url: String,
    token: String,
}

impl std::fmt::Debug for ActiveTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActiveTarget")
            .field("provider", &self.provider)
            .field("api_url", &self.api_url)
            .field("token", &"***")
            .finish()
    }
}

/// Validates and normalizes a custom Todoist-compatible API endpoint URL.
/// Allows `https://` or loopback `http://` (`localhost`, `127.0.0.1`, `[::1]`), with no userinfo, query or fragment.
fn validate_custom_endpoint(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("エンドポイント URL を入力してください".into());
    }
    let url = Url::parse(trimmed).map_err(|_| "エンドポイント URL の形式が正しくありません")?;
    let Some(host) = url.host() else {
        return Err("エンドポイント URL にホスト名がありません".into());
    };
    match url.scheme() {
        "https" => {}
        "http" => {
            let is_loopback = match host {
                url::Host::Domain(d) => d.eq_ignore_ascii_case("localhost"),
                url::Host::Ipv4(ip) => ip.is_loopback(),
                url::Host::Ipv6(ip) => ip.is_loopback(),
            };
            if !is_loopback {
                return Err("http:// は localhost / 127.0.0.1 / [::1] のみ指定できます".into());
            }
        }
        _ => {
            return Err(
                "エンドポイント URL は https://（ローカルは http://）で指定してください".into(),
            );
        }
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("エンドポイント URL にユーザー情報を含められません".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("エンドポイント URL にクエリやフラグメントを含められません".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

/// Falls back to Todoist with no custom endpoint when the file is missing, unreadable, invalid JSON, or holds an invalid provider/endpoint.
fn load_settings(dir: &Path) -> TodoSettings {
    let Ok(raw) = std::fs::read_to_string(dir.join(SETTINGS_FILE)) else {
        return TodoSettings::default();
    };
    let Ok(mut settings) = serde_json::from_str::<TodoSettings>(&raw) else {
        return TodoSettings::default();
    };
    if let Some(ep) = settings.custom_endpoint {
        match validate_custom_endpoint(&ep) {
            Ok(normalized) => settings.custom_endpoint = Some(normalized),
            Err(_) => return TodoSettings::default(),
        }
    }
    settings
}

fn save_settings(dir: &Path, settings: &TodoSettings) -> Result<(), String> {
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(dir, SETTINGS_FILE, &text)
}

#[derive(Serialize, Deserialize, Clone)]
struct CacheFile {
    fetched_at: String,
    todo: Todo,
}

const CACHE_FILE: &str = "todoist-cache.json";

fn save_cache(dir: &Path, todo: &Todo, fetched_at: &str) -> Result<(), String> {
    let text = serde_json::to_string(&json!({"fetched_at": fetched_at, "todo": todo}))
        .map_err(|e| e.to_string())?;
    write_atomic(dir, CACHE_FILE, &text)
}

/// `None` when the file is missing or unreadable: the cache is only a fallback, so a broken one is as good as none.
fn load_cache(dir: &Path) -> Option<CacheFile> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(CACHE_FILE)).ok()?).ok()
}

fn remove_cache(dir: &Path) -> Result<(), String> {
    match std::fs::remove_file(dir.join(CACHE_FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("キャッシュを消せません: {e}"))
        }
        _ => Ok(()),
    }
}

/// Sets each task's bucket again against `today`, and its due moment in `tz`: the cached ones were set on the day they were fetched, and a cache of an older version has no moment.
/// shortcut: the order and which subtasks are rows stay as fetched, so a task that became due today since then is not added; the next successful fetch fixes it.
fn rebucket<Tz: TimeZone>(todo: &mut Todo, today: NaiveDate, tz: &Tz) {
    for t in &mut todo.tasks {
        t.bucket = bucket_of(t.due.as_ref().and_then(|d| d.date.parse().ok()), today);
        t.due_at = t.due.as_ref().and_then(|d| due_at(tz, d));
    }
}

fn offline_todo<Tz: TimeZone>(
    cached: Option<CacheFile>,
    reason: String,
    today: NaiveDate,
    tz: &Tz,
) -> Result<Todo, String> {
    match cached {
        Some(CacheFile {
            fetched_at,
            mut todo,
        }) => {
            rebucket(&mut todo, today, tz);
            Ok(Todo {
                offline: Some(Offline { fetched_at, reason }),
                ..todo
            })
        }
        None => Err(reason),
    }
}

/// Todoist's IDs are alphanumeric; anything else (it comes from the frontend or a description) is refused.
fn valid_id(id: &str, what: &str) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!("{what}が不正です"));
    }
    Ok(())
}

fn color_hex(name: &str) -> &'static str {
    COLORS
        .iter()
        .find(|(n, _)| *n == name)
        .map_or(DEFAULT_COLOR, |(_, hex)| hex)
}

/// Todoist's API numbers priorities the other way round from its apps (API 4 is the apps' "priority 1"), so one function serves both directions.
fn flip_priority(p: u8) -> u8 {
    5 - p.clamp(1, 4)
}

fn parse_due<Tz: TimeZone>(tz: &Tz, date: &str) -> Option<(NaiveDate, Option<NaiveTime>)> {
    if let Ok(d) = date.parse::<NaiveDate>() {
        return Some((d, None));
    }
    if let Ok(t) = NaiveDateTime::parse_from_str(date, "%Y-%m-%dT%H:%M:%S%.f") {
        return Some((t.date(), Some(t.time())));
    }
    let t = DateTime::parse_from_rfc3339(date)
        .ok()?
        .with_timezone(tz)
        .naive_local();
    Some((t.date(), Some(t.time())))
}

/// A time the clock skips (the hour a daylight saving change jumps over) is read as an hour later, and one it passes twice as the first.
fn due_at<Tz: TimeZone>(tz: &Tz, due: &Due) -> Option<i64> {
    let time = match &due.time {
        Some(t) => NaiveTime::parse_from_str(t, "%H:%M").ok()?,
        None => NaiveTime::MIN,
    };
    let local = due.date.parse::<NaiveDate>().ok()?.and_time(time);
    let at = tz.from_local_datetime(&local).earliest().or_else(|| {
        tz.from_local_datetime(&(local + Duration::hours(1)))
            .earliest()
    })?;
    Some(at.timestamp_millis())
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PickedDue {
    due: Option<Due>,
    bucket: Bucket,
    #[cfg_attr(test, ts(type = "number | null"))]
    due_at: Option<i64>,
}

/// `None` for other text: Todoist reads it, and the task stays as it is until the reload.
fn picked_due<Tz: TimeZone>(text: &str, today: NaiveDate, tz: &Tz) -> Option<PickedDue> {
    let text = text.trim();
    if text.is_empty() {
        return Some(PickedDue {
            due: None,
            bucket: Bucket::NoDue,
            due_at: None,
        });
    }
    if !is_plain_due(text) {
        return None;
    }
    let (date, time) = text
        .split_once(' ')
        .map_or((text, None), |(d, t)| (d, Some(t)));
    let due = Due {
        date: date.to_owned(),
        time: time.map(str::to_owned),
        string: text.to_owned(),
        recurring: false,
    };
    Some(PickedDue {
        bucket: bucket_of(Some(date.parse().ok()?), today),
        due_at: due_at(tz, &due),
        due: Some(due),
    })
}

fn bucket_of(due: Option<NaiveDate>, today: NaiveDate) -> Bucket {
    match due {
        None => Bucket::NoDue,
        Some(d) if d < today => Bucket::Overdue,
        Some(d) if d == today => Bucket::Today,
        Some(_) => Bucket::Upcoming,
    }
}

/// `…/tasks/{id}` (plus `/{action}`). The ID comes from the frontend; Todoist's are alphanumeric, so anything else is refused.
fn task_api_url(id: &str, action: Option<&str>) -> Result<String, String> {
    valid_id(id, "タスク ID")?;
    Ok(match action {
        Some(action) => format!("/tasks/{id}/{action}"),
        None => format!("/tasks/{id}"),
    })
}

/// `…/projects/{id}` (plus `/{action}`). The ID comes from the frontend; Todoist's are alphanumeric, so anything else is refused.
fn project_api_url(id: &str, action: Option<&str>) -> Result<String, String> {
    valid_id(id, "プロジェクト ID")?;
    Ok(match action {
        Some(action) => format!("/projects/{id}/{action}"),
        None => format!("/projects/{id}"),
    })
}

/// The body of `POST /projects`. `parent_id` is sent only for a sub-project. The name and the ID come from the frontend.
fn add_project_body(name: &str, parent_id: Option<&str>) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("プロジェクト名を入力してください".into());
    }
    let mut body = json!({ "name": name });
    if let Some(parent_id) = parent_id {
        valid_id(parent_id, "プロジェクト ID")?;
        body["parent_id"] = json!(parent_id);
    }
    Ok(body)
}

/// The body of `POST /projects/{id}` for renaming a project. The name comes from the frontend.
fn update_project_body(name: &str) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("プロジェクト名を入力してください".into());
    }
    Ok(json!({ "name": name }))
}

/// The reply of `POST /projects` as the screen's project. The reply has no depth, so a sub-project is given 1, which is exact under a top-level parent
/// and short under a deeper one; the screen reads the list again after a change, which gives the true depth.
fn created_project(reply: Value, provider: TodoProvider) -> Result<ProjectItem, String> {
    let project: ApiProject = serde_json::from_value(reply).map_err(|e| e.to_string())?;
    let url = if provider == TodoProvider::Todoist {
        project_web_url(&project.id).unwrap_or_default()
    } else {
        String::new()
    };
    Ok(ProjectItem {
        color: color_hex(&project.color).to_owned(),
        depth: u32::from(project.parent_id.is_some()),
        id: project.id,
        name: project.name,
        inbox: project.inbox_project,
        parent_id: project.parent_id,
        url,
    })
}

/// `/comments/{id}`. The ID comes from the frontend; Todoist's are alphanumeric, so anything else is refused.
fn comment_api_url(id: &str) -> Result<String, String> {
    valid_id(id, "コメント ID")?;
    Ok(format!("/comments/{id}"))
}

/// Both IDs come from the frontend, and a task cannot be its own parent.
fn move_under_request(id: &str, parent_id: &str) -> Result<(String, Value), String> {
    let url = task_api_url(id, Some("move"))?;
    task_api_url(parent_id, None)?;
    if id == parent_id {
        return Err("タスクを自分自身のサブタスクにはできません".into());
    }
    Ok((url, json!({ "parent_id": parent_id })))
}

/// The digits of Todoist's `order_key`, a fractional index (the scheme of the `fractional-indexing` library) in base 62: in order, so that keys sort as text.
const KEY_DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SMALLEST_KEY: &str = "A00000000000000000000000000";
const KEY_UNREADABLE: &str = "並び順を読めません。読み込み直してください";

fn key_digit(c: u8) -> usize {
    KEY_DIGITS.iter().position(|d| *d == c).unwrap_or(0)
}

/// How many characters the integer part of a key takes, by its first character: `a` to `z` give 2 to 27, `A` to `Z` give 27 to 2.
fn key_integer_length(head: u8) -> Option<usize> {
    match head {
        b'a'..=b'z' => Some(usize::from(head - b'a') + 2),
        b'A'..=b'Z' => Some(usize::from(b'Z' - head) + 2),
        _ => None,
    }
}

fn split_key(key: &str) -> Result<(&str, &str), String> {
    let integer = key
        .bytes()
        .next()
        .and_then(key_integer_length)
        .filter(|n| *n <= key.len());
    match integer {
        Some(n)
            if key != SMALLEST_KEY
                && key.bytes().all(|c| KEY_DIGITS.contains(&c))
                && !key[n..].ends_with('0') =>
        {
            Ok(key.split_at(n))
        }
        _ => Err(KEY_UNREADABLE.to_owned()),
    }
}

fn key_increment(x: &str) -> Option<String> {
    let (head, digits) = x.split_at(1);
    let mut head = head.as_bytes()[0];
    let mut digits = digits.as_bytes().to_vec();
    let mut carry = true;
    for d in digits.iter_mut().rev() {
        let next = key_digit(*d) + 1;
        if next == KEY_DIGITS.len() {
            *d = KEY_DIGITS[0];
        } else {
            *d = KEY_DIGITS[next];
            carry = false;
            break;
        }
    }
    if carry {
        match head {
            b'Z' => return Some("a0".to_owned()),
            b'z' => return None,
            _ => {}
        }
        head += 1;
        if head > b'a' {
            digits.push(KEY_DIGITS[0]);
        } else {
            digits.pop();
        }
    }
    Some(format!(
        "{}{}",
        char::from(head),
        String::from_utf8_lossy(&digits)
    ))
}

fn key_decrement(x: &str) -> Option<String> {
    let (head, digits) = x.split_at(1);
    let mut head = head.as_bytes()[0];
    let mut digits = digits.as_bytes().to_vec();
    let last = KEY_DIGITS[KEY_DIGITS.len() - 1];
    let mut carry = true;
    for d in digits.iter_mut().rev() {
        match key_digit(*d) {
            0 => *d = last,
            n => {
                *d = KEY_DIGITS[n - 1];
                carry = false;
                break;
            }
        }
    }
    if carry {
        match head {
            b'a' => return Some(format!("Z{}", char::from(last))),
            b'A' => return None,
            _ => {}
        }
        head -= 1;
        if head < b'Z' {
            digits.push(last);
        } else {
            digits.pop();
        }
    }
    Some(format!(
        "{}{}",
        char::from(head),
        String::from_utf8_lossy(&digits)
    ))
}

fn key_midpoint(a: &str, b: Option<&str>) -> String {
    if let Some(b) = b {
        let shared = b
            .bytes()
            .enumerate()
            .take_while(|(i, c)| a.as_bytes().get(*i).copied().unwrap_or(KEY_DIGITS[0]) == *c)
            .count();
        if shared > 0 {
            let rest = key_midpoint(a.get(shared..).unwrap_or(""), Some(&b[shared..]));
            return format!("{}{rest}", &b[..shared]);
        }
    }
    let digit_a = a.bytes().next().map_or(0, key_digit);
    let digit_b = b
        .and_then(|b| b.bytes().next())
        .map_or(KEY_DIGITS.len(), key_digit);
    if digit_b > digit_a + 1 {
        return char::from(KEY_DIGITS[(digit_a + digit_b).div_ceil(2)]).to_string();
    }
    match b {
        Some(b) if b.len() > 1 => b[..1].to_owned(),
        _ => format!(
            "{}{}",
            char::from(KEY_DIGITS[digit_a]),
            key_midpoint(a.get(1..).unwrap_or(""), None)
        ),
    }
}

/// By the rules of the `fractional-indexing` library, which Todoist's `order_key` follows.
fn generate_key_between(a: Option<&str>, b: Option<&str>) -> Result<String, String> {
    let parts_a = a.map(split_key).transpose()?;
    let parts_b = b.map(split_key).transpose()?;
    if a.zip(b).is_some_and(|(a, b)| a >= b) {
        return Err(KEY_UNREADABLE.to_owned());
    }
    match (parts_a, parts_b) {
        (None, None) => Ok("a0".to_owned()),
        (None, Some((ib, fb))) => {
            if ib == SMALLEST_KEY {
                return Ok(format!("{ib}{}", key_midpoint("", Some(fb))));
            }
            if !fb.is_empty() {
                return Ok(ib.to_owned());
            }
            key_decrement(ib).ok_or_else(|| KEY_UNREADABLE.to_owned())
        }
        (Some((ia, fa)), None) => {
            Ok(key_increment(ia).unwrap_or_else(|| format!("{ia}{}", key_midpoint(fa, None))))
        }
        (Some((ia, fa)), Some((ib, fb))) => {
            if ia == ib {
                return Ok(format!("{ia}{}", key_midpoint(fa, Some(fb))));
            }
            let next = key_increment(ia).ok_or_else(|| KEY_UNREADABLE.to_owned())?;
            if b.is_some_and(|b| next.as_str() < b) {
                return Ok(next);
            }
            Ok(format!("{ia}{}", key_midpoint(fa, None)))
        }
    }
}

#[derive(Debug, PartialEq)]
struct Placement {
    move_body: Option<Value>,
    order_key: String,
}

/// The values come from the frontend and `tasks` is the last sync's: a task cannot go under itself or under one of its own subtasks, and the neighbours must have keys.
fn place_task(
    tasks: &[ApiTask],
    id: &str,
    parent_id: Option<&str>,
    project_id: Option<&str>,
    before_id: Option<&str>,
) -> Result<Placement, String> {
    valid_id(id, "タスク ID")?;
    if let Some(parent_id) = parent_id {
        valid_id(parent_id, "タスク ID")?;
    }
    if let Some(project_id) = project_id {
        valid_id(project_id, "プロジェクト ID")?;
    }
    if let Some(before_id) = before_id {
        valid_id(before_id, "タスク ID")?;
    }
    let not_found = || "タスクが見つかりません。読み込み直してください".to_owned();
    let find = |id: &str| tasks.iter().find(|t| t.id == id);
    let task = find(id).ok_or_else(not_found)?;
    if let Some(parent_id) = parent_id {
        find(parent_id).ok_or_else(not_found)?;
        if parent_id == id {
            return Err("タスクを自分自身のサブタスクにはできません".into());
        }
        // Up the parents of the new parent; the bound keeps a loop in the data from hanging the walk.
        let mut above = Some(parent_id);
        for _ in 0..=tasks.len() {
            let Some(at) = above else { break };
            if at == id {
                return Err("タスクを自分のサブタスクの下には入れられません".into());
            }
            above = find(at).and_then(|t| t.parent_id.as_deref());
        }
    }
    let project = match parent_id {
        Some(_) => None,
        None => Some(project_id.ok_or("プロジェクトを指定してください")?),
    };
    if before_id == Some(id) {
        return Err("タスクを自分自身の前には置けません".into());
    }
    let mut siblings: Vec<&ApiTask> = tasks
        .iter()
        .filter(|t| t.id != id)
        .filter(|t| match project {
            None => t.parent_id.as_deref() == parent_id,
            Some(project) => {
                t.parent_id.is_none() && t.section_id.is_none() && t.project_id == project
            }
        })
        .collect();
    siblings.sort_by_key(|t| t.child_order);
    let at = match before_id {
        Some(before_id) => siblings
            .iter()
            .position(|t| t.id == before_id)
            .ok_or("並べる位置のタスクが、移動先にありません")?,
        None => siblings.len(),
    };
    fn key_of<'a>(t: &&'a ApiTask) -> Result<&'a str, String> {
        t.order_key
            .as_deref()
            .ok_or_else(|| KEY_UNREADABLE.to_owned())
    }
    let before = at.checked_sub(1).and_then(|i| siblings.get(i));
    let after = siblings.get(at);
    let order_key = generate_key_between(
        before.map(key_of).transpose()?,
        after.map(key_of).transpose()?,
    )?;
    let moved = match project {
        None => task.parent_id.as_deref() != parent_id,
        Some(project) => {
            task.parent_id.is_some() || task.section_id.is_some() || task.project_id != project
        }
    };
    let move_body = moved.then(|| match (parent_id, project) {
        (Some(parent_id), _) => json!({ "parent_id": parent_id }),
        (None, project) => json!({ "project_id": project }),
    });
    Ok(Placement {
        move_body,
        order_key,
    })
}

/// `item_update` is the way the documentation names to reorder a task: its reorder by `child_order` is deprecated.
fn task_order_commands(id: &str, order_key: &str, uuid: &str) -> Result<String, String> {
    valid_id(id, "タスク ID")?;
    Ok(json!([{
        "type": "item_update",
        "uuid": uuid,
        "args": { "id": id, "order_key": order_key },
    }])
    .to_string())
}

/// Both IDs come from the frontend, and a project cannot be its own parent (T-8; `project_move`).
fn project_move_commands(id: &str, parent_id: Option<&str>, uuid: &str) -> Result<String, String> {
    valid_id(id, "プロジェクト ID")?;
    if let Some(parent_id) = parent_id {
        valid_id(parent_id, "プロジェクト ID")?;
        if id == parent_id {
            return Err("プロジェクトを自分自身のサブプロジェクトにはできません".into());
        }
    }
    Ok(json!([{
        "type": "project_move",
        "uuid": uuid,
        "args": { "id": id, "parent_id": parent_id },
    }])
    .to_string())
}

/// Maximum relative reminder offset: 365 days in minutes.
const MAX_REMINDER_OFFSET: i64 = 365 * 24 * 60;

fn normalize_reminder_due(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.len() == 10 && NaiveDate::parse_from_str(raw, "%Y-%m-%d").is_ok() {
        return Ok(raw.to_owned());
    }
    if raw.len() == 16 {
        if let Ok(dt) = NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M")
            .or_else(|_| NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M"))
        {
            return Ok(dt.format("%Y-%m-%dT%H:%M:%S").to_string());
        }
    }
    if raw.len() == 19 && NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S").is_ok() {
        return Ok(raw.to_owned());
    }
    Err(
        "リマインダーの日時は YYYY-MM-DD または YYYY-MM-DDTHH:MM:SS の形式で指定してください"
            .into(),
    )
}

fn reminder_add_commands(
    item_id: &str,
    kind: &str,
    minute_offset: Option<i64>,
    due_date: Option<&str>,
    uuid: &str,
    temp_id: &str,
) -> Result<String, String> {
    valid_id(item_id, "タスク ID")?;
    let args = match kind {
        "relative" => {
            let Some(offset) = minute_offset else {
                return Err("リマインダーのオフセットを指定してください".into());
            };
            if !(0..=MAX_REMINDER_OFFSET).contains(&offset) {
                return Err("リマインダーのオフセットが範囲外です".into());
            }
            json!({
                "item_id": item_id,
                "type": "relative",
                "minute_offset": offset,
            })
        }
        "absolute" => {
            let Some(raw) = due_date.map(str::trim).filter(|s| !s.is_empty()) else {
                return Err("リマインダーの日時を指定してください".into());
            };
            let date = normalize_reminder_due(raw)?;
            json!({
                "item_id": item_id,
                "type": "absolute",
                "due": { "date": date },
            })
        }
        _ => return Err("リマインダーの種類が不正です".into()),
    };
    Ok(json!([{
        "type": "reminder_add",
        "temp_id": temp_id,
        "uuid": uuid,
        "args": args,
    }])
    .to_string())
}

fn reminder_delete_commands(id: &str, uuid: &str) -> Result<String, String> {
    valid_id(id, "リマインダー ID")?;
    Ok(json!([{
        "type": "reminder_delete",
        "uuid": uuid,
        "args": { "id": id },
    }])
    .to_string())
}

/// A version 4 UUID in text from 16 random bytes: the Sync API names a command by it and answers under it.
fn uuid_v4(mut b: [u8; 16]) -> String {
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

fn check_sync_status(text: &str, uuid: &str) -> Result<(), String> {
    let answer: Value =
        serde_json::from_str(text).map_err(|e| format!("Todoist の応答を読めません: {e}"))?;
    match &answer["sync_status"][uuid] {
        Value::String(status) if status == "ok" => Ok(()),
        Value::Object(error) => {
            let message = error
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("理由が不明です");
            let explanation = error
                .get("error_extra")
                .and_then(|extra| extra.get("explanation"))
                .and_then(Value::as_str);
            Err(match explanation {
                Some(explanation) => format!("Todoist が拒否しました: {message} ({explanation})"),
                None => format!("Todoist が拒否しました: {message}"),
            })
        }
        _ => Err("Todoist の応答にコマンドの結果がありません".into()),
    }
}

fn task_web_url(id: &str) -> Result<String, String> {
    valid_id(id, "タスク ID")?;
    Ok(format!("{WEB_TASK_URL}/{id}"))
}

fn project_web_url(id: &str) -> Result<String, String> {
    valid_id(id, "プロジェクト ID")?;
    Ok(format!("{WEB_PROJECT_URL}/{id}"))
}

/// The body of a task update holding only the fields given; an empty `due_string` clears the due date, an empty `labels` removes every label, and `priority` is the UI numbering (1 is most urgent, 4 natural; flipped for Todoist's API).
fn update_body(
    content: Option<&str>,
    description: Option<&str>,
    due_string: Option<&str>,
    labels: Option<&[String]>,
    priority: Option<u8>,
) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    if let Some(c) = content {
        if c.trim().is_empty() {
            return Err("タスクの名前を入力してください".into());
        }
        body.insert("content".into(), c.trim().into());
    }
    if let Some(d) = description {
        body.insert("description".into(), d.into());
    }
    if let Some(d) = due_string {
        // shortcut: "no date" is Todoist's wording for no due date (not in the v1 reference), upgrade if the API rejects it.
        let d = if d.trim().is_empty() {
            "no date"
        } else {
            d.trim()
        };
        body.insert("due_string".into(), d.into());
    }
    if let Some(l) = labels {
        body.insert("labels".into(), l.into());
    }
    if let Some(p) = priority {
        if !(1..=4).contains(&p) {
            return Err(PRIORITY_RANGE.into());
        }
        body.insert("priority".into(), flip_priority(p).into());
    }
    if body.is_empty() {
        return Err("変更する項目がありません".into());
    }
    Ok(Value::Object(body))
}

fn task_to_move(created: &Value, wanted: Option<&str>) -> Option<String> {
    let id = created.get("id")?.as_str()?;
    let wanted = wanted?;
    (created.get("project_id")?.as_str()? != wanted).then(|| id.to_owned())
}

fn task_without_due(created: &Value) -> Option<String> {
    let id = created.get("id")?.as_str()?;
    created
        .get("due")
        .is_none_or(Value::is_null)
        .then(|| id.to_owned())
}

const PLAIN_DUE_FORM: &str = "日付は YYYY-MM-DD か YYYY-MM-DD HH:MM の形で指定してください";

/// The `due` of an add in its plain form, `None` for none (a blank one too); another form is refused, because Todoist would read it as words and could make the task recur.
fn plain_due(due: Option<&str>) -> Result<Option<&str>, String> {
    let Some(due) = due.map(str::trim).filter(|d| !d.is_empty()) else {
        return Ok(None);
    };
    if !is_plain_due(due) {
        return Err(PLAIN_DUE_FORM.into());
    }
    Ok(Some(due))
}

/// The ID of the created task when `due` is to be set on it: Quick Add found no date of its own in the text.
fn task_to_date(created: &Value, due: Option<&str>) -> Option<String> {
    due?;
    task_without_due(created)
}

/// Whether the model's `due` is `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`. Anything else (`every day`) would be read by Todoist as words, and could make the task recur.
pub(crate) fn is_plain_due(due: &str) -> bool {
    match due.len() {
        10 => NaiveDate::parse_from_str(due, "%Y-%m-%d").is_ok(),
        16 => NaiveDateTime::parse_from_str(due, "%Y-%m-%d %H:%M").is_ok(),
        _ => false,
    }
}

/// The summary with its `due` kept only when it is a plain date or date and time: the model's words must not reach Todoist's date parser.
pub fn with_plain_due(mut summary: Summary) -> Summary {
    summary.due = summary.due.filter(|d| is_plain_due(d));
    summary
}

fn slack_task_body(
    content: &str,
    description: &str,
    due: &str,
    project_id: Option<&str>,
    today: bool,
) -> Result<Value, String> {
    let content = content.trim();
    if content.is_empty() {
        return Err("タスクの名前が空です".into());
    }
    let mut body = json!({
        "content": content.chars().take(CONTENT_LIMIT).collect::<String>(),
    });
    let description = description.trim();
    if !description.is_empty() {
        body["description"] = description.into();
    }
    let due = due.trim();
    if let Some(due) = Some(due)
        .filter(|d| !d.is_empty())
        .or(today.then_some("today"))
    {
        body["due_string"] = due.into();
    }
    if let Some(id) = project_id {
        body["project_id"] = id.into();
    }
    Ok(body)
}

/// The values of a task to add, as the command `todoist_add_task`, the tool of `tsunagiai-mcp` and the push of a saved environment's PC (`todo_push`) give them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TaskDraft {
    pub content: String,
    pub due: Option<String>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    pub description: Option<String>,
    /// As the Todoist apps number it: 1 is the most urgent, 4 the natural one.
    pub priority: Option<u8>,
    pub labels: Vec<String>,
}

/// The fields of an existing task to update from `tsunagiai-mcp` or `todo_push`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TaskUpdate {
    pub content: Option<String>,
    pub description: Option<String>,
    /// `""` clears the due date; otherwise `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`.
    pub due: Option<String>,
    /// Replaces the task's whole label list; empty removes all labels.
    pub labels: Option<Vec<String>>,
    /// As the Todoist apps number it: 1 is the most urgent, 4 the natural one.
    pub priority: Option<u8>,
}

/// Target of `move_task` from `tsunagiai-mcp` or `todo_push`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskDestination {
    Project(String),
    Parent(String),
}

fn mcp_update_body(update: &TaskUpdate) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    if let Some(c) = update.content.as_deref() {
        let c = c.trim();
        if c.is_empty() {
            return Err("タスクの名前を入力してください".into());
        }
        if c.chars().count() > CONTENT_LIMIT {
            return Err(format!(
                "タスクの名前が長すぎます（{CONTENT_LIMIT} 文字まで）"
            ));
        }
        body.insert("content".into(), c.into());
    }
    if let Some(d) = update.description.as_deref() {
        if d.chars().count() > DESCRIPTION_LIMIT {
            return Err(format!("説明が長すぎます（{DESCRIPTION_LIMIT} 文字まで）"));
        }
        body.insert("description".into(), d.into());
    }
    if let Some(d) = update.due.as_deref() {
        let d = d.trim();
        if d.is_empty() {
            body.insert("due_string".into(), "no date".into());
        } else {
            if !is_plain_due(d) {
                return Err(PLAIN_DUE_FORM.into());
            }
            body.insert("due_string".into(), d.into());
        }
    }
    if let Some(l) = update.labels.as_deref() {
        body.insert("labels".into(), json!(checked_labels(l)?));
    }
    if let Some(p) = update.priority {
        if !(1..=4).contains(&p) {
            return Err(PRIORITY_RANGE.into());
        }
        body.insert("priority".into(), flip_priority(p).into());
    }
    if body.is_empty() {
        return Err("変更する項目がありません".into());
    }
    Ok(Value::Object(body))
}

fn checked_labels(labels: &[String]) -> Result<Vec<&str>, String> {
    if labels.len() > LABELS_MAX {
        return Err(format!("ラベルは {LABELS_MAX} 件までです"));
    }
    labels
        .iter()
        .map(|label| {
            let label = label_name(label)?;
            if label.chars().any(char::is_control) {
                return Err("ラベルの名前に制御文字は使えません".to_owned());
            }
            Ok(label)
        })
        .collect()
}

/// The name goes to `content`, which Todoist does not read for dates (Quick Add would), and the date to `due_string` only in the plain forms of `is_plain_due`.
/// A name past `CONTENT_LIMIT` characters, a date of another form, a project not in `projects`, a description past `DESCRIPTION_LIMIT`, a priority outside 1 to 4 and labels that break the limits are refused, not cut or dropped.
fn proposal_task_body(draft: &TaskDraft, projects: &[(String, String)]) -> Result<Value, String> {
    let content = draft.content.trim();
    if content.is_empty() {
        return Err("タスクの名前を入力してください".into());
    }
    if content.chars().count() > CONTENT_LIMIT {
        return Err(format!(
            "タスクの名前が長すぎます（{CONTENT_LIMIT} 文字まで）"
        ));
    }
    let mut body = json!({ "content": content });
    if let Some(due) = draft
        .due
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        if !is_plain_due(due) {
            return Err(PLAIN_DUE_FORM.into());
        }
        body["due_string"] = due.into();
    }
    if let Some(project) = draft
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        let id = claude::known_project(Some(project.to_owned()), projects)
            .ok_or("プロジェクトが見つかりません")?;
        body["project_id"] = id.into();
    }
    if let Some(parent) = draft
        .parent_id
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        valid_id(parent, "親タスク ID")?;
        body["parent_id"] = parent.into();
    }
    if let Some(description) = draft
        .description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        if description.chars().count() > DESCRIPTION_LIMIT {
            return Err(format!("説明が長すぎます（{DESCRIPTION_LIMIT} 文字まで）"));
        }
        body["description"] = description.into();
    }
    if let Some(priority) = draft.priority {
        if !(1..=4).contains(&priority) {
            return Err(PRIORITY_RANGE.into());
        }
        body["priority"] = flip_priority(priority).into();
    }
    if !draft.labels.is_empty() {
        body["labels"] = json!(checked_labels(&draft.labels)?);
    }
    Ok(body)
}

fn due_of<Tz: TimeZone>(tz: &Tz, due: &Option<ApiDue>) -> Option<Due> {
    let due = due.as_ref()?;
    let (date, time) = parse_due(tz, &due.date)?;
    Some(Due {
        date: date.to_string(),
        time: time.map(|t| t.format("%H:%M").to_string()),
        string: due.string.clone(),
        recurring: due.is_recurring,
    })
}

/// Location reminders (and unknown kinds) are skipped.
fn reminder_of<Tz: TimeZone>(tz: &Tz, r: &ApiReminder) -> Option<ReminderItem> {
    match r.kind.as_str() {
        "relative" => Some(ReminderItem {
            id: r.id.clone(),
            kind: "relative".to_owned(),
            minute_offset: Some(r.minute_offset?),
            due_date: None,
            due_time: None,
        }),
        "absolute" => {
            let due = due_of(tz, &r.due)?;
            Some(ReminderItem {
                id: r.id.clone(),
                kind: "absolute".to_owned(),
                minute_offset: None,
                due_date: Some(due.date),
                due_time: due.time,
            })
        }
        _ => None,
    }
}

/// A project whose parent is not among `projects` (archived or deleted) is at the top,
/// with its `parent_id` cleared.
fn order_projects(mut projects: Vec<ApiProject>) -> Vec<(ApiProject, u32)> {
    projects.sort_by_key(|p| p.child_order);
    let ids: HashSet<String> = projects.iter().map(|p| p.id.clone()).collect();
    let mut kids: HashMap<Option<String>, Vec<ApiProject>> = HashMap::new();
    for mut p in projects {
        p.parent_id = p.parent_id.filter(|id| ids.contains(id));
        kids.entry(p.parent_id.clone()).or_default().push(p);
    }
    let mut out = Vec::with_capacity(ids.len());
    let mut stack: Vec<(ApiProject, u32)> = kids
        .remove(&None)
        .unwrap_or_default()
        .into_iter()
        .rev()
        .map(|p| (p, 0))
        .collect();
    while let Some((p, depth)) = stack.pop() {
        let below = kids.remove(&Some(p.id.clone())).unwrap_or_default();
        stack.extend(below.into_iter().rev().map(|c| (c, depth + 1)));
        out.push((p, depth));
    }
    out
}

/// Todoist's sync answer leaves out shared labels, which show only in a task's `labels`; they are drawn in `charcoal`, as is a personal label with an unknown color.
fn label_items(mut personal: Vec<ApiLabel>, tasks: &[ApiTask]) -> Vec<LabelItem> {
    personal.sort_by_key(|l| l.item_order);
    let known: HashSet<String> = personal.iter().map(|l| l.name.clone()).collect();
    let mut out: Vec<LabelItem> = personal
        .into_iter()
        .map(|l| LabelItem {
            color: color_hex(&l.color).to_owned(),
            name: l.name,
        })
        .collect();
    let mut shared: Vec<&str> = tasks
        .iter()
        .flat_map(|t| t.labels.iter().map(String::as_str))
        .filter(|n| !known.contains(*n))
        .collect();
    shared.sort_unstable();
    shared.dedup();
    out.extend(shared.into_iter().map(|name| LabelItem {
        name: name.to_owned(),
        color: color_hex("charcoal").to_owned(),
    }));
    out
}

/// A subtask is a row of its own (with `parent` set), so a list can nest it and its detail can open.
/// `completed` under an active task count as its done subtasks.
#[cfg(test)]
fn build_todo<Tz: TimeZone>(
    projects: Vec<ApiProject>,
    labels: Vec<ApiLabel>,
    tasks: Vec<ApiTask>,
    completed: &[ApiTask],
    reminders: &[ApiReminder],
    today: NaiveDate,
    tz: &Tz,
) -> Todo {
    build_todo_for(
        projects,
        labels,
        tasks,
        completed,
        reminders,
        today,
        tz,
        TodoProvider::Todoist,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_todo_for<Tz: TimeZone>(
    projects: Vec<ApiProject>,
    labels: Vec<ApiLabel>,
    tasks: Vec<ApiTask>,
    completed: &[ApiTask],
    reminders: &[ApiReminder],
    today: NaiveDate,
    tz: &Tz,
    provider: TodoProvider,
) -> Todo {
    let projects = order_projects(projects);
    let by_id: HashMap<&str, &ApiTask> = tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut by_task_reminders: HashMap<&str, Vec<ReminderItem>> = HashMap::new();
    for r in reminders {
        if let Some(item) = reminder_of(tz, r) {
            by_task_reminders
                .entry(r.item_id.as_str())
                .or_default()
                .push(item);
        }
    }
    // Subtasks by parent: the active ones, then the completed ones (a recurring one is in both; the active one stands).
    let mut subs: HashMap<&str, Vec<(&ApiTask, bool)>> = HashMap::new();
    for (list, done) in [(&tasks[..], false), (completed, true)] {
        let mut list: Vec<_> = list.iter().collect();
        list.sort_by_key(|t| t.child_order);
        for t in list {
            if let Some(parent) = t.parent_id.as_deref() {
                if !(done && by_id.contains_key(t.id.as_str())) {
                    subs.entry(parent).or_default().push((t, done));
                }
            }
        }
    }
    let dues: HashMap<&str, Option<Due>> = tasks
        .iter()
        .filter(|t| t.parent_id.is_some())
        .map(|t| (t.id.as_str(), due_of(tz, &t.due)))
        .collect();
    let item = |t: &ApiTask, due: Option<Due>, parent: Option<ParentRef>| {
        let subtasks: Vec<_> = subs
            .get(t.id.as_str())
            .into_iter()
            .flatten()
            .map(|&(s, done)| {
                let grand = subs.get(s.id.as_str()).map_or(&[][..], Vec::as_slice);
                Subtask {
                    id: s.id.clone(),
                    content: s.content.clone(),
                    done,
                    due: dues
                        .get(s.id.as_str())
                        .map_or_else(|| due_of(tz, &s.due), Clone::clone),
                    description: s.description.clone(),
                    labels: s.labels.clone(),
                    comment_count: s.note_count,
                    sub_done: grand.iter().filter(|&&(_, d)| d).count(),
                    sub_total: grand.len(),
                }
            })
            .collect();
        TaskItem {
            id: t.id.clone(),
            content: t.content.clone(),
            description: t.description.clone(),
            project_id: t.project_id.clone(),
            priority: flip_priority(t.priority),
            bucket: bucket_of(due.as_ref().and_then(|d| d.date.parse().ok()), today),
            due_at: due.as_ref().and_then(|d| due_at(tz, d)),
            sub_done: subtasks.iter().filter(|s| s.done).count(),
            sub_total: subtasks.len(),
            subtasks,
            due,
            parent,
            url: if provider == TodoProvider::Todoist {
                task_web_url(&t.id).unwrap_or_default()
            } else {
                String::new()
            },
            labels: t.labels.clone(),
            reminders: by_task_reminders
                .get(t.id.as_str())
                .cloned()
                .unwrap_or_default(),
        }
    };
    let mut items: Vec<_> = tasks
        .iter()
        .filter(|t| t.parent_id.is_none())
        .map(|t| item(t, due_of(tz, &t.due), None))
        .collect();
    items.extend(tasks.iter().filter_map(|t| {
        // A subtask whose parent is not among the active tasks is not a row: nothing opens it.
        let parent = by_id.get(t.parent_id.as_deref()?)?;
        let due = dues.get(t.id.as_str())?;
        let parent = ParentRef {
            id: parent.id.clone(),
            content: parent.content.clone(),
        };
        Some(item(t, due.clone(), Some(parent)))
    }));
    // Stable, so tasks of the same moment keep Todoist's order; no due date goes last.
    fn key(t: &TaskItem) -> Option<(&String, &Option<String>)> {
        t.due.as_ref().map(|d| (&d.date, &d.time))
    }
    items.sort_by(|a, b| match (key(a), key(b)) {
        (Some(x), Some(y)) => x.cmp(&y),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    });
    Todo {
        labels: label_items(labels, &tasks),
        projects: projects
            .into_iter()
            .map(|(p, depth)| {
                let url = if provider == TodoProvider::Todoist {
                    project_web_url(&p.id).unwrap_or_default()
                } else {
                    String::new()
                };
                ProjectItem {
                    color: color_hex(&p.color).to_owned(),
                    id: p.id,
                    name: p.name,
                    inbox: p.inbox_project,
                    parent_id: p.parent_id,
                    depth,
                    url,
                }
            })
            .collect(),
        tasks: items,
        completed: build_completed_items(completed, &by_id, tz),
        offline: None,
    }
}

fn build_completed_items<Tz: TimeZone>(
    completed: &[ApiTask],
    active: &HashMap<&str, &ApiTask>,
    tz: &Tz,
) -> Vec<CompletedTaskItem> {
    let mut seen_done: HashSet<&str> = HashSet::new();
    let mut completed_items: Vec<(Option<i64>, CompletedTaskItem)> = completed
        .iter()
        .filter(|t| {
            !t.is_deleted && !active.contains_key(t.id.as_str()) && seen_done.insert(t.id.as_str())
        })
        .map(|t| {
            let (ms, completed_date, completed_time) = t
                .completed_at
                .as_deref()
                .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
                .map(|dt| {
                    let local = dt.with_timezone(tz);
                    (
                        Some(dt.timestamp_millis()),
                        Some(local.date_naive().format("%Y-%m-%d").to_string()),
                        Some(local.time().format("%H:%M").to_string()),
                    )
                })
                .unwrap_or((None, None, None));
            (
                ms,
                CompletedTaskItem {
                    id: t.id.clone(),
                    content: t.content.clone(),
                    description: t.description.clone(),
                    project_id: t.project_id.clone(),
                    priority: flip_priority(t.priority),
                    completed_date,
                    completed_time,
                },
            )
        })
        .collect();
    // Newest completion first; entries with no parseable timestamp go last.
    completed_items.sort_by(|(a, _), (b, _)| match (a, b) {
        (Some(x), Some(y)) => y.cmp(x),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    });
    completed_items.into_iter().map(|(_, c)| c).collect()
}

/// A stretch of a text that a search word hit, counted in UTF-16 code units (what a JS string counts), so the screen can cut the text with `slice`.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone, Copy)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct HitSpan {
    start: u32,
    end: u32,
}

/// A task a search found, with where the words hit (T-9), to color them. The screen has the task itself (`taskById`), so only its ID goes.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TaskHit {
    task_id: String,
    project: String,
    name: Vec<HitSpan>,
    description: Vec<HitSpan>,
    labels: Vec<Vec<HitSpan>>,
}

fn fold(text: &str) -> Vec<(char, u32, u32)> {
    let mut at = 0;
    let mut folded = Vec::new();
    for c in text.chars() {
        let end = at + c.len_utf16() as u32;
        folded.extend(c.to_lowercase().map(|l| (l, at, end)));
        at = end;
    }
    folded
}

fn word_spans(text: &[(char, u32, u32)], word: &[char]) -> Vec<HitSpan> {
    let mut spans = Vec::new();
    let mut i = 0;
    while i + word.len() <= text.len() {
        if text[i..i + word.len()]
            .iter()
            .map(|f| f.0)
            .eq(word.iter().copied())
        {
            spans.push(HitSpan {
                start: text[i].1,
                end: text[i + word.len() - 1].2,
            });
            i += word.len();
        } else {
            i += 1;
        }
    }
    spans
}

fn merge_spans(mut spans: Vec<HitSpan>) -> Vec<HitSpan> {
    spans.sort_by_key(|s| (s.start, s.end));
    let mut merged: Vec<HitSpan> = Vec::new();
    for s in spans {
        match merged.last_mut() {
            Some(last) if s.start <= last.end => last.end = last.end.max(s.end),
            _ => merged.push(s),
        }
    }
    merged
}

fn search_todo(todo: &Todo, query: &str) -> Vec<TaskHit> {
    let words: Vec<Vec<char>> = query
        .split_whitespace()
        .map(|w| fold(w).into_iter().map(|f| f.0).collect())
        .collect();
    if words.is_empty() {
        return Vec::new();
    }
    let projects: HashMap<&str, &str> = todo
        .projects
        .iter()
        .map(|p| (p.id.as_str(), p.name.as_str()))
        .collect();
    todo.tasks
        .iter()
        .filter_map(|t| {
            let texts: Vec<_> = [t.content.as_str(), t.description.as_str()]
                .into_iter()
                .chain(t.labels.iter().map(String::as_str))
                .map(fold)
                .collect();
            let mut spans: Vec<Vec<HitSpan>> = vec![Vec::new(); texts.len()];
            for word in &words {
                let mut hit = false;
                for (text, spans) in texts.iter().zip(&mut spans) {
                    let found = word_spans(text, word);
                    hit |= !found.is_empty();
                    spans.extend(found);
                }
                if !hit {
                    return None;
                }
            }
            let mut spans = spans.into_iter().map(merge_spans);
            Some(TaskHit {
                task_id: t.id.clone(),
                project: projects
                    .get(t.project_id.as_str())
                    .map(|name| (*name).to_owned())
                    .unwrap_or_default(),
                name: spans.next().unwrap_or_default(),
                description: spans.next().unwrap_or_default(),
                labels: spans.collect(),
            })
        })
        .collect()
}

#[derive(Default)]
struct TokenCache {
    todoist: Option<String>,
    custom: Option<String>,
}

impl TokenCache {
    fn get(&self, provider: TodoProvider) -> Option<&String> {
        match provider {
            TodoProvider::Todoist => self.todoist.as_ref(),
            TodoProvider::Custom => self.custom.as_ref(),
        }
    }

    fn set(&mut self, provider: TodoProvider, value: Option<String>) {
        match provider {
            TodoProvider::Todoist => self.todoist = value,
            TodoProvider::Custom => self.custom = value,
        }
    }
}

/// What the commands keep in memory: the tokens per provider, so the keychain is read once, and the last completed tasks, which a load after an operation reuses.
#[derive(Default)]
pub struct TodoistState {
    /// `None` per provider means not loaded: the keychain is read. The lock is held across a read, a save, a switch and a disconnect, so they never interleave.
    tokens: tokio::sync::Mutex<TokenCache>,
    done: Mutex<Arc<Vec<ApiTask>>>,
    /// The projects (ID and name, in tree order) of the last load, so a summary reads them without waiting for `sync`. Empty until a load.
    projects: Mutex<Arc<Vec<(String, String)>>>,
    /// What the Sync API has told so far. A load holds the lock from its request to its end, so two loads never share a `sync_token`.
    /// Taken before `tokens`, and never while `tokens` is held.
    sync: tokio::sync::Mutex<SyncData>,
    /// The last saved or read cache, so an offline spell reads the file once. Touched only while `tokens` is locked, in order with a save, a switch and a disconnect.
    cache: Mutex<Option<CacheFile>>,
    /// What the last online load built, for `todoist_search`, so a search never waits for the lock of `sync` that a load holds across the network.
    /// Set and cleared while `sync` is held, so it follows `sync`. `None` until a load, and after a switch or disconnect.
    snapshot: Mutex<Option<Arc<Todo>>>,
}

impl TodoistState {
    pub(crate) fn projects(&self) -> Arc<Vec<(String, String)>> {
        Arc::clone(&self.projects.lock().unwrap())
    }

    /// The token for `provider`: the copy in memory, else the keychain's (read off the async threads). `None` means none is stored.
    async fn token_for(&self, provider: TodoProvider) -> Result<Option<String>, String> {
        let mut cached = self.tokens.lock().await;
        if cached.get(provider).is_none() {
            let loaded = tokio::task::spawn_blocking(move || match provider {
                TodoProvider::Todoist => read_token(),
                TodoProvider::Custom => read_custom_token(),
            })
            .await
            .map_err(|e| e.to_string())??;
            cached.set(provider, loaded);
        }
        Ok(cached.get(provider).cloned())
    }

    /// Resolves the active `(provider, api_url, token)` from `todo-settings.json` and the keychain/in-memory cache.
    async fn active_target(&self, dir: &Path) -> Result<Option<ActiveTarget>, String> {
        let dir_bg = dir.to_path_buf();
        let settings = tokio::task::spawn_blocking(move || load_settings(&dir_bg))
            .await
            .map_err(|e| e.to_string())?;
        match settings.provider {
            TodoProvider::Todoist => {
                let Some(token) = self.token_for(TodoProvider::Todoist).await? else {
                    return Ok(None);
                };
                Ok(Some(ActiveTarget {
                    provider: TodoProvider::Todoist,
                    api_url: API_URL.to_owned(),
                    token,
                }))
            }
            TodoProvider::Custom => {
                let Some(api_url) = settings
                    .custom_endpoint
                    .and_then(|ep| validate_custom_endpoint(&ep).ok())
                else {
                    return Ok(None);
                };
                let Some(token) = self.token_for(TodoProvider::Custom).await? else {
                    return Ok(None);
                };
                Ok(Some(ActiveTarget {
                    provider: TodoProvider::Custom,
                    api_url,
                    token,
                }))
            }
        }
    }

    /// The cache: the copy in memory, else the file's (read off the async threads). The caller holds the `tokens` lock.
    async fn cache(&self, dir: Result<PathBuf, String>) -> Result<Option<CacheFile>, String> {
        if let Some(cached) = self.cache.lock().unwrap().clone() {
            return Ok(Some(cached));
        }
        let Ok(dir) = dir else { return Ok(None) };
        let loaded = tokio::task::spawn_blocking(move || load_cache(&dir))
            .await
            .map_err(|e| e.to_string())?;
        self.cache.lock().unwrap().clone_from(&loaded);
        Ok(loaded)
    }

    /// Forgets the copy in memory for `provider` (a rejected token); the keychain keeps the stored one.
    async fn forget_token(&self, provider: TodoProvider) {
        self.tokens.lock().await.set(provider, None);
    }

    /// Resets in-memory sync state (`SyncData`, `done`, `projects`, `snapshot`).
    /// Must never be called while `tokens` is held (lock order: `sync` before `tokens`).
    async fn clear_sync_state(&self) {
        *self.done.lock().unwrap() = Arc::default();
        *self.projects.lock().unwrap() = Arc::default();
        let mut sync = self.sync.lock().await;
        *sync = SyncData::default();
        *self.snapshot.lock().unwrap() = None;
    }

    async fn connection_state_with(
        &self,
        dir: &Path,
        read_todoist: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
        read_custom: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
    ) -> Result<TodoConnectionState, String> {
        let mut cached = self.tokens.lock().await;
        let need_todoist = cached.todoist.is_none();
        let need_custom = cached.custom.is_none();
        let dir_bg = dir.to_path_buf();
        let (settings, loaded_todoist, loaded_custom) = tokio::task::spawn_blocking(move || {
            let settings = load_settings(&dir_bg);
            let t = if need_todoist { read_todoist()? } else { None };
            let c = if need_custom { read_custom()? } else { None };
            Ok::<_, String>((settings, t, c))
        })
        .await
        .map_err(|e| e.to_string())??;
        if need_todoist {
            cached.todoist = loaded_todoist;
        }
        if need_custom {
            cached.custom = loaded_custom;
        }
        Ok(TodoConnectionState {
            provider: settings.provider,
            todoist_connected: cached.todoist.is_some(),
            custom_connected: settings.custom_endpoint.is_some() && cached.custom.is_some(),
            custom_endpoint: settings.custom_endpoint,
        })
    }

    async fn connection_state(&self, dir: &Path) -> Result<TodoConnectionState, String> {
        self.connection_state_with(dir, read_token, read_custom_token)
            .await
    }

    async fn set_provider_with(
        &self,
        dir: &Path,
        provider: TodoProvider,
        read_todoist: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
        read_custom: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
    ) -> Result<TodoConnectionState, String> {
        let mut cached = self.tokens.lock().await;
        let need_todoist = cached.todoist.is_none();
        let need_custom = cached.custom.is_none();
        let dir_bg = dir.to_path_buf();
        let (settings, loaded_todoist, loaded_custom) = tokio::task::spawn_blocking(move || {
            let mut settings = load_settings(&dir_bg);
            settings.provider = provider;
            save_settings(&dir_bg, &settings)?;
            remove_cache(&dir_bg)?;
            let t = if need_todoist { read_todoist()? } else { None };
            let c = if need_custom { read_custom()? } else { None };
            Ok::<_, String>((settings, t, c))
        })
        .await
        .map_err(|e| e.to_string())??;
        if need_todoist {
            cached.todoist = loaded_todoist;
        }
        if need_custom {
            cached.custom = loaded_custom;
        }
        *self.cache.lock().unwrap() = None;
        let conn = TodoConnectionState {
            provider: settings.provider,
            todoist_connected: cached.todoist.is_some(),
            custom_connected: settings.custom_endpoint.is_some() && cached.custom.is_some(),
            custom_endpoint: settings.custom_endpoint,
        };
        drop(cached);
        self.clear_sync_state().await;
        Ok(conn)
    }

    async fn save_custom_with(
        &self,
        dir: &Path,
        endpoint: &str,
        token: &str,
        write_custom: impl FnOnce(&str) -> Result<(), String> + Send + 'static,
        read_todoist: impl FnOnce() -> Result<Option<String>, String> + Send + 'static,
    ) -> Result<TodoConnectionState, String> {
        let normalized = validate_custom_endpoint(endpoint)?;
        let token = token.trim().to_owned();
        if token.is_empty() {
            return Err("トークンを入力してください".into());
        }
        let mut cached = self.tokens.lock().await;
        let need_todoist = cached.todoist.is_none();
        let dir_bg = dir.to_path_buf();
        let stored_token = token.clone();
        let (settings, loaded_todoist) = tokio::task::spawn_blocking(move || {
            write_custom(&stored_token)?;
            let mut settings = load_settings(&dir_bg);
            settings.custom_endpoint = Some(normalized);
            save_settings(&dir_bg, &settings)?;
            if settings.provider == TodoProvider::Custom {
                remove_cache(&dir_bg)?;
            }
            let t = if need_todoist { read_todoist()? } else { None };
            Ok::<_, String>((settings, t))
        })
        .await
        .map_err(|e| e.to_string())??;
        cached.custom = Some(token);
        if need_todoist {
            cached.todoist = loaded_todoist;
        }
        let is_active = settings.provider == TodoProvider::Custom;
        if is_active {
            *self.cache.lock().unwrap() = None;
        }
        let conn = TodoConnectionState {
            provider: settings.provider,
            todoist_connected: cached.todoist.is_some(),
            custom_connected: settings.custom_endpoint.is_some() && cached.custom.is_some(),
            custom_endpoint: settings.custom_endpoint,
        };
        drop(cached);
        if is_active {
            self.clear_sync_state().await;
        }
        Ok(conn)
    }

    async fn disconnect_provider_with(
        &self,
        dir: &Path,
        provider: TodoProvider,
        delete_provider: impl FnOnce(TodoProvider) -> Result<(), String> + Send + 'static,
        read_other: impl FnOnce(TodoProvider) -> Result<Option<String>, String> + Send + 'static,
    ) -> Result<TodoConnectionState, String> {
        let mut cached = self.tokens.lock().await;
        let other = match provider {
            TodoProvider::Todoist => TodoProvider::Custom,
            TodoProvider::Custom => TodoProvider::Todoist,
        };
        let need_other = cached.get(other).is_none();
        let dir_bg = dir.to_path_buf();
        let (settings, is_active, cleared, loaded_other) = tokio::task::spawn_blocking(move || {
            let mut settings = load_settings(&dir_bg);
            let is_active = settings.provider == provider;
            let mut errors: Vec<Result<(), String>> = vec![delete_provider(provider)];
            if provider == TodoProvider::Custom {
                settings.custom_endpoint = None;
                errors.push(save_settings(&dir_bg, &settings));
            }
            if is_active {
                errors.push(remove_cache(&dir_bg));
            }
            let cleared = errors.into_iter().find_map(Result::err).map_or(Ok(()), Err);
            let other_tok = if cleared.is_ok() && need_other {
                read_other(other)
            } else {
                Ok(None)
            };
            (settings, is_active, cleared, other_tok)
        })
        .await
        .map_err(|e| e.to_string())?;
        // Forgotten even when a delete failed: the next read then shows what the keychain really holds.
        cached.set(provider, None);
        if is_active {
            *self.cache.lock().unwrap() = None;
        }
        let other_tok = match (cleared, loaded_other) {
            (Err(e), _) => {
                drop(cached);
                if is_active {
                    self.clear_sync_state().await;
                }
                return Err(e);
            }
            (Ok(()), Err(e)) => {
                drop(cached);
                if is_active {
                    self.clear_sync_state().await;
                }
                return Err(e);
            }
            (Ok(()), Ok(tok)) => tok,
        };
        if need_other {
            cached.set(other, other_tok);
        }
        let conn = TodoConnectionState {
            provider: settings.provider,
            todoist_connected: cached.todoist.is_some(),
            custom_connected: settings.custom_endpoint.is_some() && cached.custom.is_some(),
            custom_endpoint: settings.custom_endpoint,
        };
        drop(cached);
        if is_active {
            self.clear_sync_state().await;
        }
        Ok(conn)
    }
}

async fn is_same_active_target(dir: &Path, tokens: &TokenCache, target: &ActiveTarget) -> bool {
    let dir_bg = dir.to_path_buf();
    let Ok(settings) = tokio::task::spawn_blocking(move || load_settings(&dir_bg)).await else {
        return false;
    };
    if settings.provider != target.provider {
        return false;
    }
    match target.provider {
        TodoProvider::Todoist => {
            target.api_url == API_URL && tokens.todoist.as_deref() == Some(target.token.as_str())
        }
        TodoProvider::Custom => {
            settings.custom_endpoint.as_deref() == Some(target.api_url.as_str())
                && tokens.custom.as_deref() == Some(target.token.as_str())
        }
    }
}

struct Migration {
    token: Option<String>,
    copy: bool,
    delete_old: bool,
}

fn migration(new: Option<String>, old: Option<String>) -> Migration {
    Migration {
        copy: new.is_none() && old.is_some(),
        delete_old: old.is_some(),
        token: new.or(old),
    }
}

fn read_token() -> Result<Option<String>, String> {
    let m = migration(
        keychain::read(TOKEN_SERVICE, TOKEN_USER)?,
        keychain::read(KEYRING_SERVICE, TOKEN_USER)?,
    );
    if let (true, Some(token)) = (m.copy, &m.token) {
        keychain::write(TOKEN_SERVICE, TOKEN_USER, token)?;
    }
    if m.delete_old {
        keychain::delete(KEYRING_SERVICE, TOKEN_USER)?;
    }
    Ok(m.token)
}

fn read_custom_token() -> Result<Option<String>, String> {
    keychain::read(TOKEN_SERVICE, CUSTOM_TOKEN_USER)
}

fn delete_provider_keychain(provider: TodoProvider) -> Result<(), String> {
    match provider {
        TodoProvider::Todoist => [
            keychain::delete(TOKEN_SERVICE, TOKEN_USER),
            keychain::delete(KEYRING_SERVICE, TOKEN_USER),
        ]
        .into_iter()
        .find_map(Result::err)
        .map_or(Ok(()), Err),
        TodoProvider::Custom => keychain::delete(TOKEN_SERVICE, CUSTOM_TOKEN_USER),
    }
}

/// A stalled connection must not leave a command waiting forever.
const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// A redirect is not followed, so a credential never goes to another host and a custom endpoint cannot bypass the URL policy.
fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())
}

/// Built at the first call, so that its TLS setup and its connection pool outlive a call. A build that fails is not kept.
#[cfg(not(test))]
fn no_redirect_client() -> Result<reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(http) = CLIENT.get() {
        return Ok(http.clone());
    }
    let built = build_client()?;
    Ok(CLIENT.get_or_init(|| built).clone())
}

/// Each `#[tokio::test]` has a runtime of its own, which a pooled connection of another test would still point to, so each call gets a client of its own.
#[cfg(test)]
fn no_redirect_client() -> Result<reqwest::Client, String> {
    build_client()
}

/// The response body. `Ok(None)` means the token was rejected with 401.
async fn send_at(
    http: &reqwest::Client,
    api_url: &str,
    method: Method,
    token: &str,
    path: &str,
    query: &[(&str, String)],
    body: Option<&Value>,
) -> Result<Option<String>, ApiError> {
    let req = http
        .request(method, format!("{api_url}{path}"))
        .bearer_auth(token)
        .query(query);
    let req = match body {
        Some(body) => req.json(body),
        None => req.header(reqwest::header::CONTENT_LENGTH, "0"),
    };
    answer(req.send().await.map_err(|e| e.to_string())?).await
}

/// The response body. `Ok(None)` means the token was rejected with 401.
async fn answer(res: reqwest::Response) -> Result<Option<String>, ApiError> {
    let status = res.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(ApiError::with_status(
            status.as_u16(),
            format!("Todoist が {status} を返しました: {text}"),
        ));
    }
    Ok(Some(text))
}

fn token_rejected() -> ApiError {
    ApiError::with_status(
        reqwest::StatusCode::UNAUTHORIZED.as_u16(),
        "Todoist がトークンを拒否しました".into(),
    )
}

async fn fetch_sync(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    sync_token: Option<&str>,
) -> Result<SyncResponse, ApiError> {
    // The Sync API reads a form, and `resource_types` is JSON text inside it.
    let form = [
        ("sync_token", sync_token.unwrap_or("*")),
        ("resource_types", SYNC_RESOURCES),
    ];
    let res = http
        .post(format!("{api_url}/sync"))
        .bearer_auth(token)
        .form(&form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    parse(&answer(res).await?.ok_or_else(token_rejected)?)
}

fn parse<T: DeserializeOwned>(text: &str) -> Result<T, ApiError> {
    serde_json::from_str(text).map_err(|e| format!("Todoist の応答を読めません: {e}").into())
}

fn rejected(e: &ApiError) -> bool {
    e.status == Some(reqwest::StatusCode::UNAUTHORIZED.as_u16())
}

/// A rejected token is an `Err` ([`rejected`]), so a join of fetches stops at once.
async fn fetch_all<T: DeserializeOwned>(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    path: &str,
    query: Vec<(&'static str, String)>,
    max_pages: usize,
) -> Result<Vec<T>, ApiError> {
    let mut items = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..max_pages {
        let mut q = query.clone();
        q.push(("limit", PAGE_LIMIT.to_owned()));
        q.extend(cursor.map(|c| ("cursor", c)));
        let Some(text) = send_at(http, api_url, Method::GET, token, path, &q, None).await? else {
            return Err(token_rejected());
        };
        let page: Page<T> = parse(&text)?;
        items.extend(page.results);
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    Ok(items)
}

/// `Ok(None)` means Todoist rejected the token.
async fn send_json_at(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    command: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<Option<Value>, String> {
    let sent = send_at(http, api_url, method, token, path, &[], body.as_ref())
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(text) = sent else {
        return Ok(None);
    };
    // close / reopen / delete answer with null or nothing.
    if text.trim().is_empty() {
        return Ok(Some(Value::Null));
    }
    parse(&text)
        .map(Some)
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// `Ok(None)` means a token is needed: none is stored, or the API rejected it.
async fn request(
    dir: &Path,
    state: &TodoistState,
    command: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<Option<Value>, String> {
    let Some(target) = state
        .active_target(dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let sent = send_json_at(
        &http,
        &target.api_url,
        &target.token,
        command,
        method,
        path,
        body,
    )
    .await?;
    if sent.is_none() {
        state.forget_token(target.provider).await;
    }
    Ok(sent)
}

/// `None` means a token is needed.
#[tauri::command]
pub async fn todoist_load(
    app: AppHandle,
    state: State<'_, TodoistState>,
    with_done: bool,
) -> Result<Option<Todo>, String> {
    let command = "todoist_load";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let mut sync = state.sync.lock().await;
    if sync.owner.as_ref() != Some(&target) {
        *sync = SyncData {
            owner: Some(target.clone()),
            ..SyncData::default()
        };
    }
    let fetch_done = async {
        if !with_done {
            return Ok::<_, ApiError>(None);
        }
        let since =
            (Utc::now() - Duration::days(DONE_DAYS)).to_rfc3339_opts(SecondsFormat::Secs, true);
        let until = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
        let query = vec![("since", since), ("until", until)];
        let fetched = fetch_all::<ApiTask>(
            &http,
            &target.api_url,
            &target.token,
            "/tasks/completed/by_completion_date",
            query,
            MAX_DONE_PAGES,
        )
        .await;
        match fetched {
            // A rejected token stops the whole load; any other failure is left to the caller.
            Err(e) if rejected(&e) => Err(e),
            fetched => Ok(Some(fetched)),
        }
    };
    // Awaited here, not spawned: a failure or a rejected token returns at once and drops the fetch still running.
    let joined = tokio::try_join!(
        fetch_sync(
            &http,
            &target.api_url,
            &target.token,
            sync.sync_token.as_deref()
        ),
        fetch_done,
    );
    let (res, done) = match joined {
        Ok(fetched) => fetched,
        Err(e) if rejected(&e) => {
            *sync = SyncData::default();
            state.forget_token(target.provider).await;
            return Ok(None);
        }
        Err(e) => {
            let reason = log_failure(command, TOKEN_USER, e);
            // A token or provider changed since the fetch began belongs to another connection, whose cache this is not.
            let current = state.tokens.lock().await;
            let cached = if is_same_active_target(&dir, &current, &target).await {
                state.cache(Ok(dir)).await?
            } else {
                None
            };
            return offline_todo(cached, reason, Local::now().date_naive(), &Local).map(Some);
        }
    };
    match done {
        Some(Ok(fetched)) => {
            *state.done.lock().unwrap() = Arc::new(fetched);
        }
        // The done subtasks only complete the counts, so their failure (e.g. a plan without history) must not hide the tasks; the last ones stay.
        Some(Err(e)) => {
            log_failure(command, TOKEN_USER, e);
        }
        None => {}
    }
    // Taken before apply_sync consumes the answer.
    let unchanged = res.is_unchanged();
    // After the fetched ones are in, so a change the sync reports since wins over them.
    let done = {
        let mut kept = state.done.lock().unwrap();
        apply_sync(&mut sync, Arc::make_mut(&mut kept), res);
        Arc::clone(&kept)
    };
    *state.projects.lock().unwrap() = Arc::new(
        order_projects(sync.projects.clone())
            .into_iter()
            .map(|(p, _)| (p.id, p.name))
            .collect(),
    );
    let todo = build_todo_for(
        sync.projects.clone(),
        sync.labels.clone(),
        sync.tasks.clone(),
        &done,
        &sync.reminders,
        Local::now().date_naive(),
        &Local,
        target.provider,
    );
    // `sync` is still held, so a disconnect cannot clear the snapshot before this sets it.
    *state.snapshot.lock().unwrap() = Some(Arc::new(todo.clone()));
    // The tokens lock is held through the write: a switch or disconnect in between would otherwise leave the cache behind.
    let current = state.tokens.lock().await;
    // Another provider, endpoint or token than the fetch used (disconnected, switched, or connected again meanwhile): this content is not that connection's.
    if !is_same_active_target(&dir, &current, &target).await {
        return Ok(Some(todo));
    }
    // Nothing changed and no completed tasks came in: the kept file and cache are still right, so the timed refresh writes nothing.
    if unchanged && !with_done {
        // Only the time in memory moves, so the offline notice names the latest successful fetch.
        if let Some(cache) = state.cache.lock().unwrap().as_mut() {
            cache.fetched_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
        }
        return Ok(Some(todo));
    }
    let fetched_at = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
    // The write and its fsync run off the async threads; the todo goes along and comes back.
    let (todo, fetched_at, saved) = tokio::task::spawn_blocking(move || {
        let saved = save_cache(&dir, &todo, &fetched_at);
        (todo, fetched_at, saved)
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(e) = saved {
        log_failure("todoist_cache", TOKEN_USER, e);
    }
    *state.cache.lock().unwrap() = Some(CacheFile {
        fetched_at,
        todo: todo.clone(),
    });
    Ok(Some(todo))
}

#[tauri::command]
pub async fn todoist_cached(app: AppHandle) -> Result<Option<Todo>, String> {
    let Ok(dir) = config_dir(&app) else {
        return Ok(None);
    };
    let cached = tokio::task::spawn_blocking(move || load_cache(&dir))
        .await
        .map_err(|e| e.to_string())?;
    Ok(cached.map(|CacheFile { mut todo, .. }| {
        rebucket(&mut todo, Local::now().date_naive(), &Local);
        todo
    }))
}

/// Asks Todoist nothing and never waits for a load (T-9).
#[tauri::command]
pub async fn todoist_search(
    state: State<'_, TodoistState>,
    query: String,
) -> Result<Vec<TaskHit>, String> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    let todo = state.snapshot.lock().unwrap().clone();
    Ok(todo.map_or_else(Vec::new, |todo| search_todo(&todo, &query)))
}

/// Asks the API nothing, so a settings screen can show it at once.
/// Returns whether the currently active provider is connected.
#[tauri::command]
pub async fn todoist_connected(
    app: AppHandle,
    state: State<'_, TodoistState>,
) -> Result<bool, String> {
    let command = "todoist_connected";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .has_active_token(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// Returns the active provider, connection status of both Todoist and custom API, and saved custom endpoint.
#[tauri::command]
pub async fn todo_settings_get(
    app: AppHandle,
    state: State<'_, TodoistState>,
) -> Result<TodoConnectionState, String> {
    let command = "todo_settings_get";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .connection_state(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// Switches the active provider in `todo-settings.json`, clears in-memory sync state and removes `todoist-cache.json`.
#[tauri::command]
pub async fn todo_set_provider(
    app: AppHandle,
    state: State<'_, TodoistState>,
    provider: TodoProvider,
) -> Result<TodoConnectionState, String> {
    let command = "todo_set_provider";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .set_provider_with(&dir, provider, read_token, read_custom_token)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// Validates and saves the custom API endpoint and token (stored separately in the keychain).
#[tauri::command]
pub async fn todo_save_custom(
    app: AppHandle,
    state: State<'_, TodoistState>,
    endpoint: String,
    token: String,
) -> Result<TodoConnectionState, String> {
    let command = "todo_save_custom";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .save_custom_with(
            &dir,
            &endpoint,
            &token,
            |tok| keychain::write(TOKEN_SERVICE, CUSTOM_TOKEN_USER, tok),
            read_token,
        )
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// Disconnects the specified provider, clearing its keychain entry (and customEndpoint for Custom).
/// Resets sync state and cache only if the disconnected provider is currently active.
#[tauri::command]
pub async fn todo_disconnect_provider(
    app: AppHandle,
    state: State<'_, TodoistState>,
    provider: TodoProvider,
) -> Result<TodoConnectionState, String> {
    let command = "todo_disconnect_provider";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .disconnect_provider_with(
            &dir,
            provider,
            delete_provider_keychain,
            |other| match other {
                TodoProvider::Todoist => read_token(),
                TodoProvider::Custom => read_custom_token(),
            },
        )
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// It is never logged or returned.
#[tauri::command]
pub async fn todoist_save_token(
    app: AppHandle,
    state: State<'_, TodoistState>,
    token: String,
) -> Result<(), String> {
    let command = "todoist_save_token";
    let token = token.trim().to_owned();
    if token.is_empty() {
        return Err("トークンを入力してください".into());
    }
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let mut cached = state.tokens.lock().await;
    let stored = token.clone();
    let dir_bg = dir.clone();
    let is_active = tokio::task::spawn_blocking(move || -> Result<bool, String> {
        keychain::write(TOKEN_SERVICE, TOKEN_USER, &stored)?;
        let active = load_settings(&dir_bg).provider == TodoProvider::Todoist;
        if active {
            remove_cache(&dir_bg)?;
        }
        Ok(active)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r)
    .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    cached.todoist = Some(token);
    if is_active {
        *state.cache.lock().unwrap() = None;
    }
    drop(cached);
    if is_active {
        state.clear_sync_state().await;
    }
    Ok(())
}

/// The old entry is removed too, or the next read would move it back.
#[tauri::command]
pub async fn todoist_disconnect(
    app: AppHandle,
    state: State<'_, TodoistState>,
) -> Result<(), String> {
    let command = "todoist_disconnect";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    state
        .disconnect_provider_with(
            &dir,
            TodoProvider::Todoist,
            delete_provider_keychain,
            |other| match other {
                TodoProvider::Todoist => read_token(),
                TodoProvider::Custom => read_custom_token(),
            },
        )
        .await
        .map(|_| ())
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// `due` is `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, checked before anything is sent, and is set only when Quick Add found no date in the text.
/// `Some(false)` means the task was created but the move or the due date failed (logged, a rejected token included), so it stays as Quick Add left it;
/// the caller must not retry. `None` means a token is needed and nothing was created.
#[tauri::command]
pub async fn todoist_add(
    app: AppHandle,
    state: State<'_, TodoistState>,
    text: String,
    project_id: Option<String>,
    due: Option<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_add";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let text = text.trim();
    if text.is_empty() {
        return Err("タスクの内容を入力してください".into());
    }
    let due = plain_due(due.as_deref()).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = json!({ "text": text });
    let Some(created) = request(
        &dir,
        &state,
        command,
        Method::POST,
        "/tasks/quick",
        Some(body),
    )
    .await?
    else {
        return Ok(None);
    };
    let mut done = true;
    if let Some(id) = task_to_move(&created, project_id.as_deref()) {
        let result = move_task(&dir, &state, command, &id, project_id.as_deref()).await;
        done = moved(result);
    }
    if let Some(id) = task_to_date(&created, due) {
        let result = set_due(&dir, &state, command, &id, due.unwrap_or_default()).await;
        done &= moved(result);
    }
    Ok(Some(done))
}

async fn set_due(
    dir: &Path,
    state: &TodoistState,
    command: &str,
    id: &str,
    due: &str,
) -> Result<Option<bool>, String> {
    let url = task_api_url(id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = update_body(None, None, Some(due), None, None)
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(dir, state, command, Method::POST, &url, Some(body)).await?;
    Ok(done.map(|_| true))
}

/// Whether the move into the project (or the due date) worked. The task exists either way, so a failure or a rejected token is not an answer for the caller
/// to retry; the load that follows shows that a token is needed.
fn moved(result: Result<Option<bool>, String>) -> bool {
    matches!(result, Ok(Some(true)))
}

async fn move_task(
    dir: &Path,
    state: &TodoistState,
    command: &str,
    id: &str,
    project_id: Option<&str>,
) -> Result<Option<bool>, String> {
    let url = task_api_url(id, Some("move")).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = json!({ "project_id": project_id });
    let done = request(dir, state, command, Method::POST, &url, Some(body)).await?;
    // `true`, not `()`: `Some(())` reaches JS as null, the same as `None` (a token is needed).
    Ok(done.map(|_| true))
}

#[tauri::command]
pub async fn todoist_add_subtask(
    app: AppHandle,
    state: State<'_, TodoistState>,
    parent_id: String,
    content: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_add_subtask";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    task_api_url(&parent_id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let content = content.trim();
    if content.is_empty() {
        return Err("サブタスクの名前を入力してください".into());
    }
    let body = json!({ "content": content, "parent_id": parent_id });
    let done = request(&dir, &state, command, Method::POST, "/tasks", Some(body)).await?;
    Ok(done.map(|_| true))
}

/// `None` means a token is needed and nothing was read. The thread's messages (a long one in several calls) and the names of the projects are sent to Anthropic through Claude Code.
impl TodoistState {
    pub async fn has_active_token(&self, dir: &Path) -> Result<bool, String> {
        Ok(self.active_target(dir).await?.is_some())
    }

    pub fn cached_projects(&self) -> Arc<Vec<(String, String)>> {
        Arc::clone(&self.projects.lock().unwrap())
    }
}

/// `description` is its text as confirmed by the user (the message's URL starts in the field, and `url` is validated).
/// `None` means a token is needed and nothing was created.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn todoist_add_from_slack(
    app: AppHandle,
    state: State<'_, TodoistState>,
    url: String,
    content: String,
    description: String,
    due: String,
    project_id: Option<String>,
    today: bool,
) -> Result<Option<String>, String> {
    let command = "todoist_add_from_slack";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    if let Some(id) = &project_id {
        valid_id(id, "プロジェクト ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
    }
    let url = url.trim();
    slack::check_message_url(url).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = slack_task_body(&content, &description, &due, project_id.as_deref(), today)
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let created = request(&dir, &state, command, Method::POST, "/tasks", Some(body)).await?;
    Ok(created.map(|_| content.trim().to_owned()))
}

/// Unlike `todoist_add`, nothing in the name is read as a date. The values are checked first (`proposal_task_body`), and a refusal is logged and returned.
/// and `project_id` the ID of one of `projects` (none for the inbox). Unlike `todoist_add`, nothing in the name is read as a date. The values are checked first (`proposal_task_body`), and a refusal is logged and returned.
/// `Ok(None)` means Todoist rejected the token and nothing was created. The command `todoist_add_task` and the tools of `tsunagiai-mcp` and the push (`Connected::add_task`) both create a task here.
async fn add_task(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    command: &str,
    draft: &TaskDraft,
    projects: &[(String, String)],
) -> Result<Option<String>, String> {
    let body =
        proposal_task_body(draft, projects).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let created = send_json_at(
        http,
        api_url,
        token,
        command,
        Method::POST,
        "/tasks",
        Some(body),
    )
    .await?;
    Ok(created.map(|v| v.get("id").and_then(Value::as_str).unwrap_or("").to_owned()))
}

/// Adds one task from values that were confirmed: `content` is its name, `due` its date (`YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, none for no date)
/// Unlike `todoist_add`, nothing in the name is read as a date.
/// `None` means a token is needed and nothing was created; the screen reloads the list afterwards, as for any change.
#[tauri::command]
pub async fn todoist_add_task(
    app: AppHandle,
    state: State<'_, TodoistState>,
    content: String,
    due: Option<String>,
    project_id: Option<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_add_task";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let draft = TaskDraft {
        content,
        due,
        project_id,
        ..TaskDraft::default()
    };
    let created = add_task(
        &http,
        &target.api_url,
        &target.token,
        command,
        &draft,
        &state.projects(),
    )
    .await?;
    if created.is_none() {
        state.forget_token(target.provider).await;
    }
    Ok(created.map(|_| true))
}

/// Kept nowhere. `None` means the API rejected the token.
async fn read_with(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    provider: TodoProvider,
    command: &str,
) -> Result<Option<Todo>, String> {
    let res = match fetch_sync(http, api_url, token, None).await {
        Ok(res) => res,
        Err(e) if rejected(&e) => return Ok(None),
        Err(e) => return Err(log_failure(command, TOKEN_USER, e)),
    };
    let mut sync = SyncData::default();
    apply_sync(&mut sync, &mut Vec::new(), res);
    Ok(Some(build_todo_for(
        sync.projects,
        sync.labels,
        sync.tasks,
        &[],
        &sync.reminders,
        Local::now().date_naive(),
        &Local,
        provider,
    )))
}

fn listed_projects(todo: &Todo) -> Vec<(String, String)> {
    todo.projects
        .iter()
        .map(|p| (p.id.clone(), p.name.clone()))
        .collect()
}

/// The text of a failure that is not one of the app: no provider is connected, or the one a caller named is not. Shared by the tools and the push of a saved environment's PC.
pub fn not_connected_text(provider: Option<TodoProvider>) -> String {
    match provider {
        None => "Todo の接続設定がありません。つなぎAIの設定の Todo タブで Todoist またはカスタム API を接続してください".to_owned(),
        Some(p) => format!(
            "{} が接続されていません。つなぎAIの設定の Todo タブで接続してください",
            p.label()
        ),
    }
}

fn rejected_text(provider: TodoProvider) -> String {
    format!(
        "{} のトークンが受け付けられませんでした。つなぎAIの設定の Todo タブで入れ直してください",
        provider.label()
    )
}

/// The providers that are connected (a token, and for the custom API an endpoint too), whichever the owner has selected, in the order Todoist, custom API. `active` is the selected one.
#[derive(Debug, Default)]
pub struct Connected {
    targets: Vec<ActiveTarget>,
    active: TodoProvider,
}

fn connected_with(
    dir: &Path,
    read_todoist: impl FnOnce() -> Result<Option<String>, String>,
    read_custom: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<Connected, String> {
    let settings = load_settings(dir);
    let mut targets = Vec::new();
    if let Some(token) = read_todoist()? {
        targets.push(ActiveTarget {
            provider: TodoProvider::Todoist,
            api_url: API_URL.to_owned(),
            token,
        });
    }
    if let Some(api_url) = settings.custom_endpoint {
        if let Some(token) = read_custom()? {
            targets.push(ActiveTarget {
                provider: TodoProvider::Custom,
                api_url,
                token,
            });
        }
    }
    Ok(Connected {
        targets,
        active: settings.provider,
    })
}

/// For a caller that holds no `TodoistState` (`tsunagiai-mcp`, the push of a saved environment's PC): reads `todo-settings.json` and the keychain.
pub async fn connected(dir: &Path, command: &str) -> Result<Connected, String> {
    let dir_bg = dir.to_path_buf();
    tokio::task::spawn_blocking(move || connected_with(&dir_bg, read_token, read_custom_token))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

pub async fn connected_providers(dir: &Path) -> Result<Vec<TodoProvider>, String> {
    Ok(connected(dir, "todoist_read").await?.providers())
}

/// Each row of the list gets the `provider` it came from, because the IDs of two providers are not told apart otherwise.
fn with_provider(list: Value, provider: TodoProvider) -> Vec<Value> {
    let Value::Array(rows) = list else {
        return Vec::new();
    };
    rows.into_iter()
        .map(|mut row| {
            if let Some(object) = row.as_object_mut() {
                object.insert("provider".into(), json!(provider));
            }
            row
        })
        .collect()
}

impl Connected {
    pub fn providers(&self) -> Vec<TodoProvider> {
        self.targets.iter().map(|t| t.provider).collect()
    }

    fn target_of(&self, provider: TodoProvider) -> Result<&ActiveTarget, String> {
        self.targets
            .iter()
            .find(|t| t.provider == provider)
            .ok_or_else(|| not_connected_text(Some(provider)))
    }

    /// The named provider, else every connected one.
    fn readable(&self, provider: Option<TodoProvider>) -> Result<Vec<&ActiveTarget>, String> {
        match provider {
            Some(p) => Ok(vec![self.target_of(p)?]),
            None if self.targets.is_empty() => Err(not_connected_text(None)),
            None => Ok(self.targets.iter().collect()),
        }
    }

    /// The named provider, else the only one connected, else (both are) the one the owner selected.
    fn writable(&self, provider: Option<TodoProvider>) -> Result<&ActiveTarget, String> {
        match (provider, self.targets.as_slice()) {
            (Some(p), _) => self.target_of(p),
            (None, []) => Err(not_connected_text(None)),
            (None, [only]) => Ok(only),
            (None, _) => self.target_of(self.active),
        }
    }

    async fn read_target(&self, target: &ActiveTarget) -> Result<Todo, String> {
        let command = "todoist_read";
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        read_with(
            &http,
            &target.api_url,
            &target.token,
            target.provider,
            command,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))
    }

    /// `{providers, projects}`: the connected providers, and the projects of the named one or of all of them, each with its `provider`.
    pub async fn read_projects(&self, provider: Option<TodoProvider>) -> Result<Value, String> {
        let mut projects = Vec::new();
        for target in self.readable(provider)? {
            let todo = self.read_target(target).await?;
            projects.extend(with_provider(projects_answer(&todo), target.provider));
        }
        Ok(json!({ "providers": self.providers(), "projects": projects }))
    }

    /// `{providers, tasks}`, as `read_projects` gives its list.
    pub async fn read_tasks(&self, provider: Option<TodoProvider>) -> Result<Value, String> {
        let mut tasks = Vec::new();
        for target in self.readable(provider)? {
            let todo = self.read_target(target).await?;
            tasks.extend(with_provider(tasks_answer(&todo), target.provider));
        }
        Ok(json!({ "providers": self.providers(), "tasks": tasks }))
    }

    /// Adds the task to the provider `writable` picks, checking the values as `todoist_add_task` does, and gives `{provider, id, added}` back.
    /// The projects are those of that provider now, read only when a project is named.
    pub async fn add_task(
        &self,
        provider: Option<TodoProvider>,
        draft: &TaskDraft,
    ) -> Result<(TodoProvider, String), String> {
        let command = "todoist_add_task";
        let target = self.writable(provider)?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let named = draft
            .project_id
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty());
        let projects = if named {
            listed_projects(&self.read_target(target).await?)
        } else {
            Vec::new()
        };
        let id = add_task(
            &http,
            &target.api_url,
            &target.token,
            command,
            draft,
            &projects,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok((target.provider, id))
    }

    /// `{providers, tasks}`: recent completed tasks (up to 90 days) across readable providers, each with its `provider`.
    pub async fn read_completed_tasks(
        &self,
        provider: Option<TodoProvider>,
    ) -> Result<Value, String> {
        let command = "todoist_completed";
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let since =
            (Utc::now() - Duration::days(DONE_DAYS)).to_rfc3339_opts(SecondsFormat::Secs, true);
        let until = Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true);
        let mut tasks = Vec::new();
        for target in self.readable(provider)? {
            let fetched = fetch_all::<ApiTask>(
                &http,
                &target.api_url,
                &target.token,
                "/tasks/completed/by_completion_date",
                vec![("since", since.clone()), ("until", until.clone())],
                MAX_DONE_PAGES,
            )
            .await;
            let raw = match fetched {
                Ok(all) => all,
                Err(e) if rejected(&e) => return Err(rejected_text(target.provider)),
                Err(e) => return Err(log_failure(command, TOKEN_USER, e)),
            };
            let items = build_completed_items(&raw, &HashMap::new(), &Local);
            tasks.extend(with_provider(json!(items), target.provider));
        }
        Ok(json!({ "providers": self.providers(), "tasks": tasks }))
    }

    pub async fn update_task(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        update: &TaskUpdate,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_update";
        let target = self.writable(provider)?;
        let url = task_api_url(id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let body = mcp_update_body(update).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            &url,
            Some(body),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn set_task_done(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        done: bool,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_set_done";
        let target = self.writable(provider)?;
        let action = if done { "close" } else { "reopen" };
        let url =
            task_api_url(id, Some(action)).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            &url,
            None,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn move_task(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        destination: &TaskDestination,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_move";
        let target = self.writable(provider)?;
        let (url, body) = match destination {
            TaskDestination::Project(project_id) => {
                let url = task_api_url(id, Some("move"))
                    .map_err(|e| log_failure(command, TOKEN_USER, e))?;
                valid_id(project_id, "プロジェクト ID")
                    .map_err(|e| log_failure(command, TOKEN_USER, e))?;
                (url, json!({ "project_id": project_id }))
            }
            TaskDestination::Parent(parent_id) => move_under_request(id, parent_id)
                .map_err(|e| log_failure(command, TOKEN_USER, e))?,
        };
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            &url,
            Some(body),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn delete_task(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_delete";
        let target = self.writable(provider)?;
        let url = task_api_url(id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::DELETE,
            &url,
            None,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn read_comments(
        &self,
        provider: Option<TodoProvider>,
        task_id: &str,
        project_id: Option<&str>,
    ) -> Result<Value, String> {
        let command = "todoist_comments";
        let target = self.writable(provider)?;
        valid_id(task_id, "タスク ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
        if let Some(pid) = project_id {
            valid_id(pid, "プロジェクト ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
        }
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let fetched = fetch_all::<ApiComment>(
            &http,
            &target.api_url,
            &target.token,
            "/comments",
            vec![("task_id", task_id.to_owned())],
            MAX_COMMENT_PAGES,
        )
        .await;
        let comments = match fetched {
            Ok(all) => live_comments(all),
            Err(e) if rejected(&e) => return Err(rejected_text(target.provider)),
            Err(e) => return Err(log_failure(command, TOKEN_USER, e)),
        };
        let items: Vec<Comment> = if comments.is_empty() {
            Vec::new()
        } else {
            let names = comment_names_at(
                &http,
                &target.api_url,
                &target.token,
                command,
                &comments,
                project_id,
            )
            .await;
            comments
                .iter()
                .map(|c| comment_of(&Local, c, &names))
                .collect()
        };
        Ok(json!({ "provider": target.provider, "comments": items }))
    }

    pub async fn add_comment(
        &self,
        provider: Option<TodoProvider>,
        task_id: &str,
        content: &str,
    ) -> Result<Value, String> {
        let command = "todoist_add_comment";
        let target = self.writable(provider)?;
        valid_id(task_id, "タスク ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let body = comment_body(task_id, content, None)
            .map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let created = send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            "/comments",
            Some(body),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        let created: ApiComment = serde_json::from_value(created).map_err(|e| {
            log_failure(
                command,
                TOKEN_USER,
                format!("Todoist の応答を読めません: {e}"),
            )
        })?;
        let names = comment_names_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            std::slice::from_ref(&created),
            None,
        )
        .await;
        Ok(json!({
            "provider": target.provider,
            "comment": comment_of(&Local, &created, &names),
        }))
    }

    pub async fn update_comment(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        content: &str,
    ) -> Result<Value, String> {
        let command = "todoist_update_comment";
        let target = self.writable(provider)?;
        let url = comment_api_url(id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let body = update_comment_body(content).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let updated = update_comment(
            &http,
            &target.api_url,
            &target.token,
            command,
            &Local,
            &url,
            body,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(json!({ "provider": target.provider, "comment": updated }))
    }

    pub async fn delete_comment(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_delete_comment";
        let target = self.writable(provider)?;
        let url = comment_api_url(id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::DELETE,
            &url,
            None,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn read_labels(&self, provider: Option<TodoProvider>) -> Result<Value, String> {
        let mut labels = Vec::new();
        for target in self.readable(provider)? {
            let todo = self.read_target(target).await?;
            labels.extend(with_provider(json!(todo.labels), target.provider));
        }
        Ok(json!({ "providers": self.providers(), "labels": labels }))
    }

    pub async fn create_label(
        &self,
        provider: Option<TodoProvider>,
        name: &str,
    ) -> Result<Value, String> {
        let command = "todoist_create_label";
        let target = self.writable(provider)?;
        let input = [name.to_owned()];
        let checked = checked_labels(&input).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let name = checked[0].to_owned();
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            "/labels",
            Some(json!({ "name": name })),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(json!({ "provider": target.provider, "name": name }))
    }

    pub async fn add_reminder(
        &self,
        provider: Option<TodoProvider>,
        item_id: &str,
        kind: &str,
        minute_offset: Option<i64>,
        due_date: Option<&str>,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_add_reminder";
        let target = self.writable(provider)?;
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random)
            .map_err(|e| log_failure(command, TOKEN_USER, e.to_string()))?;
        let temp_id = uuid_v4(random);
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        sync_command_at(&http, &target.api_url, &target.token, command, |uuid| {
            reminder_add_commands(item_id, kind, minute_offset, due_date, uuid, &temp_id)
        })
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn delete_reminder(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_delete_reminder";
        let target = self.writable(provider)?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        sync_command_at(&http, &target.api_url, &target.token, command, |uuid| {
            reminder_delete_commands(id, uuid)
        })
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn add_project(
        &self,
        provider: Option<TodoProvider>,
        name: &str,
        parent_id: Option<&str>,
    ) -> Result<Value, String> {
        let command = "todoist_add_project";
        let target = self.writable(provider)?;
        let body =
            add_project_body(name, parent_id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let reply = send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            "/projects",
            Some(body),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        let project = created_project(reply, target.provider)
            .map_err(|e| log_failure(command, TOKEN_USER, e))?;
        Ok(json!({ "provider": target.provider, "project": project }))
    }

    pub async fn update_project(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        name: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_update_project";
        let target = self.writable(provider)?;
        let url = project_api_url(id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let body = update_project_body(name).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            &url,
            Some(body),
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn move_project(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
        parent_id: Option<&str>,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_move_project";
        let target = self.writable(provider)?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        sync_command_at(&http, &target.api_url, &target.token, command, |uuid| {
            project_move_commands(id, parent_id, uuid)
        })
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn archive_project(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_archive_project";
        let target = self.writable(provider)?;
        let url = project_api_url(id, Some("archive"))
            .map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::POST,
            &url,
            None,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }

    pub async fn delete_project(
        &self,
        provider: Option<TodoProvider>,
        id: &str,
    ) -> Result<TodoProvider, String> {
        let command = "todoist_delete_project";
        let target = self.writable(provider)?;
        let url = project_api_url(id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
        send_json_at(
            &http,
            &target.api_url,
            &target.token,
            command,
            Method::DELETE,
            &url,
            None,
        )
        .await?
        .ok_or_else(|| rejected_text(target.provider))?;
        Ok(target.provider)
    }
}

pub async fn read_projects_now(
    dir: &Path,
    provider: Option<TodoProvider>,
) -> Result<Value, String> {
    connected(dir, "todoist_read")
        .await?
        .read_projects(provider)
        .await
}

pub async fn read_tasks_now(dir: &Path, provider: Option<TodoProvider>) -> Result<Value, String> {
    connected(dir, "todoist_read")
        .await?
        .read_tasks(provider)
        .await
}

pub async fn read_completed_tasks_now(
    dir: &Path,
    provider: Option<TodoProvider>,
) -> Result<Value, String> {
    connected(dir, "todoist_completed")
        .await?
        .read_completed_tasks(provider)
        .await
}

pub async fn add_task_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    draft: &TaskDraft,
) -> Result<(TodoProvider, String), String> {
    connected(dir, "todoist_add_task")
        .await?
        .add_task(provider, draft)
        .await
}

pub async fn update_task_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    update: &TaskUpdate,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_update")
        .await?
        .update_task(provider, id, update)
        .await
}

pub async fn set_task_done_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    done: bool,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_set_done")
        .await?
        .set_task_done(provider, id, done)
        .await
}

pub async fn move_task_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    destination: &TaskDestination,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_move")
        .await?
        .move_task(provider, id, destination)
        .await
}

pub async fn delete_task_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_delete")
        .await?
        .delete_task(provider, id)
        .await
}

pub async fn read_comments_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    task_id: &str,
    project_id: Option<&str>,
) -> Result<Value, String> {
    connected(dir, "todoist_comments")
        .await?
        .read_comments(provider, task_id, project_id)
        .await
}

pub async fn add_comment_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    task_id: &str,
    content: &str,
) -> Result<Value, String> {
    connected(dir, "todoist_add_comment")
        .await?
        .add_comment(provider, task_id, content)
        .await
}

pub async fn update_comment_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    content: &str,
) -> Result<Value, String> {
    connected(dir, "todoist_update_comment")
        .await?
        .update_comment(provider, id, content)
        .await
}

pub async fn delete_comment_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_delete_comment")
        .await?
        .delete_comment(provider, id)
        .await
}

pub async fn read_labels_now(dir: &Path, provider: Option<TodoProvider>) -> Result<Value, String> {
    connected(dir, "todoist_read")
        .await?
        .read_labels(provider)
        .await
}

pub async fn create_label_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    name: &str,
) -> Result<Value, String> {
    connected(dir, "todoist_create_label")
        .await?
        .create_label(provider, name)
        .await
}

pub async fn add_reminder_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    item_id: &str,
    kind: &str,
    minute_offset: Option<i64>,
    due_date: Option<&str>,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_add_reminder")
        .await?
        .add_reminder(provider, item_id, kind, minute_offset, due_date)
        .await
}

pub async fn delete_reminder_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_delete_reminder")
        .await?
        .delete_reminder(provider, id)
        .await
}

pub async fn add_project_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    name: &str,
    parent_id: Option<&str>,
) -> Result<Value, String> {
    connected(dir, "todoist_add_project")
        .await?
        .add_project(provider, name, parent_id)
        .await
}

pub async fn update_project_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    name: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_update_project")
        .await?
        .update_project(provider, id, name)
        .await
}

pub async fn move_project_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
    parent_id: Option<&str>,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_move_project")
        .await?
        .move_project(provider, id, parent_id)
        .await
}

pub async fn archive_project_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_archive_project")
        .await?
        .archive_project(provider, id)
        .await
}

pub async fn delete_project_now(
    dir: &Path,
    provider: Option<TodoProvider>,
    id: &str,
) -> Result<TodoProvider, String> {
    connected(dir, "todoist_delete_project")
        .await?
        .delete_project(provider, id)
        .await
}

pub fn projects_answer(todo: &Todo) -> Value {
    json!(todo.projects)
}

pub fn tasks_answer(todo: &Todo) -> Value {
    Value::Array(
        todo.tasks
            .iter()
            .map(|t| {
                json!({
                    "id": t.id,
                    "content": t.content,
                    "description": t.description,
                    "projectId": t.project_id,
                    "parentId": t.parent.as_ref().map(|p| &p.id),
                    "priority": t.priority,
                    "due": t.due,
                    "labels": t.labels,
                    "reminders": t.reminders,
                })
            })
            .collect(),
    )
}

#[tauri::command]
pub async fn todoist_set_done(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    done: bool,
) -> Result<Option<bool>, String> {
    let command = "todoist_set_done";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let action = if done { "close" } else { "reopen" };
    let url = task_api_url(&id, Some(action)).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let sent = request(&dir, &state, command, Method::POST, &url, None).await?;
    Ok(sent.map(|_| true))
}

/// Changes the fields given; an empty `due_string` clears the due date, `labels` is the task's whole list of label names (empty removes them all), and `priority` is the UI numbering (1 to 4).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn todoist_update(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    content: Option<String>,
    description: Option<String>,
    due_string: Option<String>,
    labels: Option<Vec<String>>,
    priority: Option<u8>,
) -> Result<Option<bool>, String> {
    let command = "todoist_update";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = task_api_url(&id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = update_body(
        content.as_deref(),
        description.as_deref(),
        due_string.as_deref(),
        labels.as_deref(),
        priority,
    )
    .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::POST, &url, Some(body)).await?;
    Ok(done.map(|_| true))
}

/// The screen puts it on the task at once while `todoist_update` is on its way; `None` for other text, which Todoist reads.
#[tauri::command]
pub async fn todoist_picked_due(text: String) -> Option<PickedDue> {
    picked_due(&text, Local::now().date_naive(), &Local)
}

/// Todoist refuses a label name longer than this many characters (`POST /api/v1/labels`).
const LABEL_LIMIT: usize = 128;

fn label_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("ラベルの名前を入力してください".into());
    }
    if name.chars().count() > LABEL_LIMIT {
        return Err(format!("ラベルの名前は {LABEL_LIMIT} 文字までです"));
    }
    Ok(name)
}

/// The label stays created when the update fails; the screen's reload shows what Todoist has.
#[tauri::command]
pub async fn todoist_create_label(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    name: String,
    labels: Vec<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_create_label";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = task_api_url(&id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let name = label_name(&name).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = update_body(None, None, None, Some(&labels), None)
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let created = request(
        &dir,
        &state,
        command,
        Method::POST,
        "/labels",
        Some(json!({ "name": name })),
    )
    .await?;
    if created.is_none() {
        return Ok(None);
    }
    let done = request(&dir, &state, command, Method::POST, &url, Some(body)).await?;
    Ok(done.map(|_| true))
}

#[tauri::command]
pub async fn todoist_move(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    project_id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_move";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    move_task(&dir, &state, command, &id, Some(&project_id)).await
}

/// Todoist refuses a parent that is below the task, or a tree that would be too deep.
#[tauri::command]
pub async fn todoist_move_under(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    parent_id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_move_under";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let (url, body) =
        move_under_request(&id, &parent_id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::POST, &url, Some(body)).await?;
    Ok(done.map(|_| true))
}

/// The siblings are those of the last load; the screen draws the place from the same load. A failure after the move leaves the task last: the reload shows it.
#[tauri::command]
pub async fn todoist_place(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    parent_id: Option<String>,
    project_id: Option<String>,
    before_id: Option<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_place";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let placement = {
        let sync = state.sync.lock().await;
        // The tasks of another account or provider are no tasks of this one.
        let tasks: &[ApiTask] = if sync.owner.as_ref() == Some(&target) {
            &sync.tasks
        } else {
            &[]
        };
        place_task(
            tasks,
            &id,
            parent_id.as_deref(),
            project_id.as_deref(),
            before_id.as_deref(),
        )
    }
    .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    if let Some(body) = placement.move_body {
        let url =
            task_api_url(&id, Some("move")).map_err(|e| log_failure(command, TOKEN_USER, e))?;
        if request(&dir, &state, command, Method::POST, &url, Some(body))
            .await?
            .is_none()
        {
            return Ok(None);
        }
    }
    sync_command(&dir, &state, command, |uuid| {
        task_order_commands(&id, &placement.order_key, uuid)
    })
    .await
}

/// Todoist cannot undo it, so the screen asks twice.
#[tauri::command]
pub async fn todoist_delete(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_delete";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = task_api_url(&id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::DELETE, &url, None).await?;
    Ok(done.map(|_| true))
}

/// Todoist keeps its tasks, and its sub-projects go with it; the next sync drops them from the list (T-8).
#[tauri::command]
pub async fn todoist_archive_project(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_archive_project";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url =
        project_api_url(&id, Some("archive")).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::POST, &url, None).await?;
    Ok(done.map(|_| true))
}

/// Todoist cannot undo it, so the screen asks first (T-8).
#[tauri::command]
pub async fn todoist_delete_project(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_delete_project";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = project_api_url(&id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::DELETE, &url, None).await?;
    Ok(done.map(|_| true))
}

/// Creates a project, under `parent_id` when it is given (T-8). Todoist refuses a tree that would be too deep; its refusal is the error. `None` means a token is needed.
#[tauri::command]
pub async fn todoist_add_project(
    app: AppHandle,
    state: State<'_, TodoistState>,
    name: String,
    parent_id: Option<String>,
) -> Result<Option<ProjectItem>, String> {
    let command = "todoist_add_project";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = add_project_body(&name, parent_id.as_deref())
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let provider = load_settings(&dir).provider;
    let Some(reply) = request(&dir, &state, command, Method::POST, "/projects", Some(body)).await?
    else {
        return Ok(None);
    };
    created_project(reply, provider)
        .map(Some)
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// Renames a project (T-8). `None` means a token is needed.
#[tauri::command]
pub async fn todoist_update_project(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    name: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_update_project";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = project_api_url(&id, None).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = update_project_body(&name).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::POST, &url, Some(body)).await?;
    Ok(done.map(|_| true))
}

/// Todoist refuses a parent that is below the project, or a tree that would be too deep; its refusal is the error.
#[tauri::command]
pub async fn todoist_move_project(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    parent_id: Option<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_move_project";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    sync_command(&dir, &state, command, |uuid| {
        project_move_commands(&id, parent_id.as_deref(), uuid)
    })
    .await
}

#[tauri::command]
pub async fn todoist_add_reminder(
    app: AppHandle,
    state: State<'_, TodoistState>,
    item_id: String,
    kind: String,
    minute_offset: Option<i64>,
    due_date: Option<String>,
) -> Result<Option<bool>, String> {
    let command = "todoist_add_reminder";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).map_err(|e| log_failure(command, TOKEN_USER, e.to_string()))?;
    let temp_id = uuid_v4(random);
    sync_command(&dir, &state, command, |uuid| {
        reminder_add_commands(
            &item_id,
            &kind,
            minute_offset,
            due_date.as_deref(),
            uuid,
            &temp_id,
        )
    })
    .await
}

#[tauri::command]
pub async fn todoist_delete_reminder(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_delete_reminder";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    sync_command(&dir, &state, command, |uuid| {
        reminder_delete_commands(&id, uuid)
    })
    .await
}

/// `Ok(None)` means Todoist rejected the token.
async fn sync_command_at(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    command: &str,
    build: impl FnOnce(&str) -> Result<String, String>,
) -> Result<Option<bool>, String> {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).map_err(|e| log_failure(command, TOKEN_USER, e.to_string()))?;
    let uuid = uuid_v4(random);
    let commands = build(&uuid).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    // The Sync API reads a form, and `commands` is JSON text inside it.
    let res = http
        .post(format!("{api_url}/sync"))
        .bearer_auth(token)
        .form(&[("commands", commands)])
        .send()
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e.to_string()))?;
    let sent = answer(res)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(text) = sent else {
        return Ok(None);
    };
    check_sync_status(&text, &uuid).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    Ok(Some(true))
}

/// `Ok(None)` means a token is needed.
async fn sync_command(
    dir: &Path,
    state: &TodoistState,
    command: &str,
    build: impl FnOnce(&str) -> Result<String, String>,
) -> Result<Option<bool>, String> {
    let Some(target) = state
        .active_target(dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let sent = sync_command_at(&http, &target.api_url, &target.token, command, build).await?;
    if sent.is_none() {
        state.forget_token(target.provider).await;
    }
    Ok(sent)
}

/// A task's comments are read up to this many pages (200 each), and so are a project's collaborators.
// shortcut: past these the rest is dropped, upgrade if a task ever collects that many comments.
const MAX_COMMENT_PAGES: usize = 5;
/// Todoist refuses a comment longer than this many characters.
const COMMENT_LIMIT: usize = 15000;
const UNKNOWN_AUTHOR: &str = "不明";
const UNNAMED_FILE: &str = "添付ファイル";
/// The header of `todoist_upload` that carries the file's name, percent-encoded: the body is the file's bytes alone.
const FILE_NAME_HEADER: &str = "x-file-name";
/// The upload may carry a big file over a slow line; the shared client's 30 seconds would cut it.
const UPLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

#[derive(Deserialize)]
struct ApiComment {
    id: String,
    posted_uid: Option<String>,
    #[serde(default)]
    content: String,
    /// An object with `file_name`, `file_url` and more, or null.
    file_attachment: Option<Value>,
    #[serde(default)]
    is_deleted: bool,
    posted_at: Option<String>,
}

#[derive(Deserialize)]
struct ApiUser {
    id: String,
    #[serde(default)]
    full_name: String,
}

#[derive(Deserialize)]
struct ApiCollaborator {
    id: String,
    #[serde(default)]
    name: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct Posted {
    date: String,
    time: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct CommentFile {
    file_name: String,
    /// Only an `https://` address: anything else is dropped, and the name is shown without a link.
    file_url: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct Comment {
    id: String,
    author: String,
    posted: Option<Posted>,
    content: String,
    attachment: Option<CommentFile>,
}

fn file_of(attachment: &Value) -> Option<CommentFile> {
    let text = |key: &str| {
        attachment
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
    };
    let (name, url) = (text("file_name"), text("file_url"));
    if name.is_none() && url.is_none() {
        return None;
    }
    Some(CommentFile {
        file_name: name.unwrap_or(UNNAMED_FILE).to_owned(),
        file_url: url.filter(|u| u.starts_with("https://")).map(str::to_owned),
    })
}

fn live_comments(comments: Vec<ApiComment>) -> Vec<ApiComment> {
    let mut live: Vec<ApiComment> = comments.into_iter().filter(|c| !c.is_deleted).collect();
    live.sort_by_key(|c| {
        c.posted_at
            .as_deref()
            .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
    });
    live
}

fn needs_collaborators(comments: &[ApiComment], me: Option<&str>) -> bool {
    comments
        .iter()
        .any(|c| c.posted_uid.as_deref().is_some_and(|uid| Some(uid) != me))
}

fn author_names(
    me: Option<ApiUser>,
    collaborators: Vec<ApiCollaborator>,
) -> HashMap<String, String> {
    let named = collaborators
        .into_iter()
        .map(|c| (c.id, c.name))
        .chain(me.map(|u| (u.id, u.full_name)));
    named.filter(|(_, name)| !name.trim().is_empty()).collect()
}

fn comment_of<Tz: TimeZone>(tz: &Tz, c: &ApiComment, names: &HashMap<String, String>) -> Comment {
    let posted = c
        .posted_at
        .as_deref()
        .and_then(|t| parse_due(tz, t))
        .map(|(date, time)| Posted {
            date: date.to_string(),
            time: time.map(|t| t.format("%H:%M").to_string()),
        });
    Comment {
        id: c.id.clone(),
        author: c
            .posted_uid
            .as_ref()
            .and_then(|uid| names.get(uid))
            .map_or(UNKNOWN_AUTHOR, String::as_str)
            .to_owned(),
        posted,
        content: c.content.clone(),
        attachment: c.file_attachment.as_ref().and_then(file_of),
    }
}

/// Blank text with a file sends the file's name as the text, since Todoist wants at least one character.
fn comment_body(task_id: &str, content: &str, attachment: Option<&Value>) -> Result<Value, String> {
    if attachment.is_some_and(|a| !a.is_object()) {
        return Err("添付ファイルが不正です".into());
    }
    let content = match (content.trim(), attachment) {
        ("", None) => return Err("コメントを入力してください".into()),
        ("", Some(file)) => file
            .get("file_name")
            .and_then(Value::as_str)
            .filter(|n| !n.trim().is_empty())
            .unwrap_or(UNNAMED_FILE),
        (text, _) => text,
    };
    if content.chars().count() > COMMENT_LIMIT {
        return Err(format!(
            "コメントは {COMMENT_LIMIT} 文字以内で入力してください"
        ));
    }
    let mut body = json!({ "task_id": task_id, "content": content });
    if let Some(file) = attachment {
        body["attachment"] = file.clone();
    }
    Ok(body)
}

fn update_comment_body(content: &str) -> Result<Value, String> {
    let content = content.trim();
    if content.is_empty() {
        return Err("コメントを入力してください".into());
    }
    if content.chars().count() > COMMENT_LIMIT {
        return Err(format!(
            "コメントは {COMMENT_LIMIT} 文字以内で入力してください"
        ));
    }
    Ok(json!({ "content": content }))
}

/// The body must be the file's raw bytes, and the header its name, percent-encoded.
fn upload_parts<'a>(
    name: Option<&str>,
    body: &'a tauri::ipc::InvokeBody,
) -> Result<(String, &'a [u8]), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = body else {
        return Err("ファイルを読めません".into());
    };
    let name = name.map(crate::images::percent_decode).unwrap_or_default();
    let name = name.trim();
    if name.is_empty() {
        return Err("ファイル名がありません".into());
    }
    Ok((name.to_owned(), bytes))
}

async fn get_json<T: DeserializeOwned>(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    path: &str,
) -> Result<T, ApiError> {
    let text = send_at(http, api_url, Method::GET, token, path, &[], None)
        .await?
        .ok_or_else(token_rejected)?;
    parse(&text)
}

/// A failure is logged and leaves those names out; the comments still show, their authors as "不明".
async fn comment_names_at(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    command: &str,
    comments: &[ApiComment],
    project_id: Option<&str>,
) -> HashMap<String, String> {
    let me = get_json::<ApiUser>(http, api_url, token, "/user")
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
        .ok();
    let wanted = needs_collaborators(comments, me.as_ref().map(|u| u.id.as_str()));
    let collaborators = match project_id.filter(|_| wanted) {
        Some(id) => fetch_all::<ApiCollaborator>(
            http,
            api_url,
            token,
            &format!("/projects/{id}/collaborators"),
            Vec::new(),
            MAX_COMMENT_PAGES,
        )
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))
        .unwrap_or_default(),
        None => Vec::new(),
    };
    author_names(me, collaborators)
}

/// `None` means a token is needed.
#[tauri::command]
pub async fn todoist_comments(
    app: AppHandle,
    state: State<'_, TodoistState>,
    task_id: String,
    project_id: String,
) -> Result<Option<Vec<Comment>>, String> {
    let command = "todoist_comments";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    valid_id(&task_id, "タスク ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
    valid_id(&project_id, "プロジェクト ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let fetched = fetch_all::<ApiComment>(
        &http,
        &target.api_url,
        &target.token,
        "/comments",
        vec![("task_id", task_id)],
        MAX_COMMENT_PAGES,
    )
    .await;
    let comments = match fetched {
        Ok(all) => live_comments(all),
        Err(e) if rejected(&e) => {
            state.forget_token(target.provider).await;
            return Ok(None);
        }
        Err(e) => return Err(log_failure(command, TOKEN_USER, e)),
    };
    // Nothing to name: Todoist is not asked about the user or the project.
    if comments.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let names = comment_names_at(
        &http,
        &target.api_url,
        &target.token,
        command,
        &comments,
        Some(&project_id),
    )
    .await;
    Ok(Some(
        comments
            .iter()
            .map(|c| comment_of(&Local, c, &names))
            .collect(),
    ))
}

/// The name goes to Todoist as a field too, so that a Japanese name survives. `None` means a token is needed.
#[tauri::command]
pub async fn todoist_upload(
    app: AppHandle,
    state: State<'_, TodoistState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<Value>, String> {
    let command = "todoist_upload";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let header = request
        .headers()
        .get(FILE_NAME_HEADER)
        .and_then(|v| v.to_str().ok());
    let (name, bytes) = upload_parts(header, request.body())
        .map(|(name, bytes)| (name, bytes.to_vec()))
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let form = reqwest::multipart::Form::new()
        .text("file_name", name.clone())
        .part(
            "file",
            reqwest::multipart::Part::bytes(bytes).file_name(name),
        );
    let res = http
        .post(format!("{}/uploads", target.api_url))
        .bearer_auth(&target.token)
        .multipart(form)
        .timeout(UPLOAD_TIMEOUT)
        .send()
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e.to_string()))?;
    let Some(text) = answer(res)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        state.forget_token(target.provider).await;
        return Ok(None);
    };
    parse(&text)
        .map(Some)
        .map_err(|e| log_failure(command, TOKEN_USER, e))
}

/// `None` means a token is needed and nothing was added.
#[tauri::command]
pub async fn todoist_add_comment(
    app: AppHandle,
    state: State<'_, TodoistState>,
    task_id: String,
    content: String,
    attachment: Option<Value>,
) -> Result<Option<Comment>, String> {
    let command = "todoist_add_comment";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    valid_id(&task_id, "タスク ID").map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = comment_body(&task_id, &content, attachment.as_ref())
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(created) = send_json_at(
        &http,
        &target.api_url,
        &target.token,
        command,
        Method::POST,
        "/comments",
        Some(body),
    )
    .await?
    else {
        state.forget_token(target.provider).await;
        return Ok(None);
    };
    let created: ApiComment = serde_json::from_value(created).map_err(|e| {
        log_failure(
            command,
            TOKEN_USER,
            format!("Todoist の応答を読めません: {e}"),
        )
    })?;
    // The comment is the user's own, so only the user is looked up.
    let names = comment_names_at(
        &http,
        &target.api_url,
        &target.token,
        command,
        std::slice::from_ref(&created),
        None,
    )
    .await;
    Ok(Some(comment_of(&Local, &created, &names)))
}

/// Sends `POST /comments/{id}` to `api_url` and formats the updated comment. `Ok(None)` means Todoist rejected the token.
async fn update_comment<Tz: TimeZone>(
    http: &reqwest::Client,
    api_url: &str,
    token: &str,
    command: &str,
    tz: &Tz,
    url: &str,
    body: Value,
) -> Result<Option<Comment>, String> {
    let Some(updated) =
        send_json_at(http, api_url, token, command, Method::POST, url, Some(body)).await?
    else {
        return Ok(None);
    };
    let updated: ApiComment = serde_json::from_value(updated).map_err(|e| {
        log_failure(
            command,
            TOKEN_USER,
            format!("Todoist の応答を読めません: {e}"),
        )
    })?;
    // The comment is the user's own, so only the user is looked up.
    let names = comment_names_at(
        http,
        api_url,
        token,
        command,
        std::slice::from_ref(&updated),
        None,
    )
    .await;
    Ok(Some(comment_of(tz, &updated, &names)))
}

/// `None` means a token is needed and nothing was updated.
#[tauri::command]
pub async fn todoist_update_comment(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
    content: String,
) -> Result<Option<Comment>, String> {
    let command = "todoist_update_comment";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = comment_api_url(&id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let body = update_comment_body(&content).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let Some(target) = state
        .active_target(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    else {
        return Ok(None);
    };
    let http = no_redirect_client().map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let updated = update_comment(
        &http,
        &target.api_url,
        &target.token,
        command,
        &Local,
        &url,
        body,
    )
    .await?;
    if updated.is_none() {
        state.forget_token(target.provider).await;
    }
    Ok(updated)
}

/// Todoist cannot undo it, so the screen asks twice.
/// Todoist's refusal comes back as the error. `None` means a token is needed.
#[tauri::command]
pub async fn todoist_delete_comment(
    app: AppHandle,
    state: State<'_, TodoistState>,
    id: String,
) -> Result<Option<bool>, String> {
    let command = "todoist_delete_comment";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let url = comment_api_url(&id).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let done = request(&dir, &state, command, Method::DELETE, &url, None).await?;
    Ok(done.map(|_| true))
}

fn open_task_url(dir: &Path, id: &str) -> Result<String, String> {
    if load_settings(dir).provider != TodoProvider::Todoist {
        return Err("Todoist に接続しているときのみ開けます".into());
    }
    task_web_url(id)
}

#[tauri::command]
pub fn todoist_open(app: AppHandle, id: String) -> Result<(), String> {
    let dir = config_dir(&app).map_err(|e| log_failure("todoist_open", TOKEN_USER, e))?;
    let url = open_task_url(&dir, &id).map_err(|e| log_failure("todoist_open", TOKEN_USER, e))?;
    app.opener().open_url(url, None::<&str>).map_err(|e| {
        log_failure(
            "todoist_open",
            TOKEN_USER,
            format!("ブラウザを開けません: {e}"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    #[test]
    fn the_token_service_has_an_old_one_to_move_from() {
        assert_eq!(
            keychain::old_service(TOKEN_SERVICE).as_deref(),
            Some("jp.mysis.cookapps.todoist")
        );
    }

    fn jst() -> FixedOffset {
        FixedOffset::east_opt(9 * 3600).unwrap()
    }

    fn date(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }

    #[test]
    fn migration_moves_the_old_entry_only_when_the_new_one_is_empty() {
        let (old, new) = (Some("o".to_owned()), Some("n".to_owned()));
        let m = migration(None, old.clone());
        assert_eq!(
            (m.token.as_deref(), m.copy, m.delete_old),
            (Some("o"), true, true)
        );
        let m = migration(new.clone(), old);
        assert_eq!(
            (m.token.as_deref(), m.copy, m.delete_old),
            (Some("n"), false, true)
        );
        let m = migration(new, None);
        assert_eq!(
            (m.token.as_deref(), m.copy, m.delete_old),
            (Some("n"), false, false)
        );
        let m = migration(None, None);
        assert_eq!((m.token, m.copy, m.delete_old), (None, false, false));
    }

    fn task(v: Value) -> ApiTask {
        serde_json::from_value(v).unwrap()
    }

    fn project(id: &str, name: &str, color: &str, inbox: bool, order: i64) -> ApiProject {
        ApiProject {
            id: id.into(),
            name: name.into(),
            color: color.into(),
            inbox_project: inbox,
            child_order: order,
            parent_id: None,
            is_archived: false,
            is_deleted: false,
        }
    }

    fn child(parent: &str, id: &str, order: i64) -> ApiProject {
        ApiProject {
            parent_id: Some(parent.into()),
            ..project(id, id, "charcoal", false, order)
        }
    }

    fn todo(tasks: Vec<ApiTask>, completed: Vec<ApiTask>) -> Todo {
        build_todo(
            vec![],
            vec![],
            tasks,
            &completed,
            &[],
            date("2026-10-29"),
            &jst(),
        )
    }

    #[test]
    fn color_names_map_to_hex() {
        assert_eq!(color_hex("berry_red"), "#B8255F");
        assert_eq!(color_hex("taupe"), "#8F7A69");
        assert_eq!(color_hex("charcoal"), "#808080");
    }

    #[test]
    fn unknown_color_is_charcoal() {
        assert_eq!(color_hex("teal2"), DEFAULT_COLOR);
        assert_eq!(color_hex(""), DEFAULT_COLOR);
        assert_eq!(color_hex("Berry_Red"), DEFAULT_COLOR);
    }

    #[test]
    fn priority_flips_between_api_and_apps() {
        assert_eq!(flip_priority(4), 1);
        assert_eq!(flip_priority(1), 4);
        assert_eq!(flip_priority(2), 3);
        assert_eq!(flip_priority(flip_priority(3)), 3);
    }

    #[test]
    fn priority_out_of_range_is_clamped() {
        assert_eq!(flip_priority(0), 4);
        assert_eq!(flip_priority(9), 1);
    }

    #[test]
    fn parses_a_full_day_due_date() {
        assert_eq!(
            parse_due(&jst(), "2026-10-29"),
            Some((date("2026-10-29"), None))
        );
    }

    #[test]
    fn floating_due_time_is_kept_as_written() {
        let (d, t) = parse_due(&jst(), "2026-10-29T15:00:00").unwrap();
        assert_eq!(
            (d, t),
            (date("2026-10-29"), NaiveTime::from_hms_opt(15, 0, 0))
        );
    }

    #[test]
    fn due_instant_is_shifted_to_local_time() {
        // 20:00 UTC is already the next day in JST.
        let (d, t) = parse_due(&jst(), "2026-10-29T20:30:00Z").unwrap();
        assert_eq!(
            (d, t),
            (date("2026-10-30"), NaiveTime::from_hms_opt(5, 30, 0))
        );
    }

    #[test]
    fn unreadable_due_date_is_none() {
        assert_eq!(parse_due(&jst(), ""), None);
        assert_eq!(parse_due(&jst(), "tomorrow"), None);
    }

    /// A zone with a gap: on 2026-03-29 the local clock jumps from 02:00 to 03:00, as a daylight saving change does.
    #[derive(Clone, Copy, Debug)]
    struct Spring;

    #[derive(Clone, Copy, Debug)]
    struct SpringOffset(i32);

    impl std::fmt::Display for SpringOffset {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{}", self.0)
        }
    }

    impl chrono::Offset for SpringOffset {
        fn fix(&self) -> FixedOffset {
            FixedOffset::east_opt(self.0).unwrap()
        }
    }

    impl TimeZone for Spring {
        type Offset = SpringOffset;

        fn from_offset(_: &SpringOffset) -> Spring {
            Spring
        }

        fn offset_from_local_date(&self, d: &NaiveDate) -> chrono::LocalResult<SpringOffset> {
            self.offset_from_local_datetime(&d.and_time(NaiveTime::MIN))
        }

        fn offset_from_local_datetime(
            &self,
            t: &NaiveDateTime,
        ) -> chrono::LocalResult<SpringOffset> {
            let (from, to) = (
                date("2026-03-29").and_hms_opt(2, 0, 0),
                date("2026-03-29").and_hms_opt(3, 0, 0),
            );
            if Some(*t) >= from && Some(*t) < to {
                chrono::LocalResult::None
            } else if Some(*t) < from {
                chrono::LocalResult::Single(SpringOffset(0))
            } else {
                chrono::LocalResult::Single(SpringOffset(3600))
            }
        }

        fn offset_from_utc_date(&self, d: &NaiveDate) -> SpringOffset {
            self.offset_from_utc_datetime(&d.and_time(NaiveTime::MIN))
        }

        fn offset_from_utc_datetime(&self, t: &NaiveDateTime) -> SpringOffset {
            SpringOffset(if Some(*t) < date("2026-03-29").and_hms_opt(2, 0, 0) {
                0
            } else {
                3600
            })
        }
    }

    fn due(date: &str, time: Option<&str>) -> Due {
        Due {
            date: date.into(),
            time: time.map(Into::into),
            string: date.into(),
            recurring: false,
        }
    }

    #[test]
    fn a_due_moment_is_the_local_date_and_time() {
        // 2026-10-29 15:00 JST is 06:00 UTC.
        assert_eq!(
            due_at(&jst(), &due("2026-10-29", Some("15:00"))),
            Some(1_793_253_600_000)
        );
        assert_eq!(
            due_at(&jst(), &due("2026-10-29", Some("15:00"))),
            Some(
                Utc.with_ymd_and_hms(2026, 10, 29, 6, 0, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
    }

    #[test]
    fn a_due_date_without_a_time_falls_at_local_midnight() {
        // 00:00 on the 29th in JST is 15:00 UTC on the 28th.
        assert_eq!(
            due_at(&jst(), &due("2026-10-29", None)),
            Some(
                Utc.with_ymd_and_hms(2026, 10, 28, 15, 0, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
    }

    #[test]
    fn a_due_moment_in_the_hour_the_clock_skips_is_an_hour_later() {
        // 02:30 does not exist on 2026-03-29, so it is read as 03:30, which is 02:30 UTC.
        assert_eq!(
            due_at(&Spring, &due("2026-03-29", Some("02:30"))),
            Some(
                Utc.with_ymd_and_hms(2026, 3, 29, 2, 30, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
        assert_eq!(
            due_at(&Spring, &due("2026-03-29", Some("01:30"))),
            Some(
                Utc.with_ymd_and_hms(2026, 3, 29, 1, 30, 0)
                    .unwrap()
                    .timestamp_millis()
            )
        );
    }

    #[test]
    fn an_unreadable_due_has_no_moment() {
        assert_eq!(due_at(&jst(), &due("tomorrow", None)), None);
        assert_eq!(due_at(&jst(), &due("2026-10-29", Some("noon"))), None);
    }

    #[test]
    fn every_task_carries_its_due_moment() {
        let t = todo(
            vec![
                task(
                    json!({"id": "A", "due": {"date": "2026-10-29T15:00:00", "string": "today 15:00"}}),
                ),
                task(json!({"id": "B", "due": {"date": "2026-10-30", "string": "tomorrow"}})),
                task(json!({"id": "C"})),
            ],
            vec![],
        );
        let got: Vec<_> = t.tasks.iter().map(|t| (t.id.as_str(), t.due_at)).collect();
        let at = |h, d| {
            Some(
                Utc.with_ymd_and_hms(2026, 10, d, h, 0, 0)
                    .unwrap()
                    .timestamp_millis(),
            )
        };
        assert_eq!(got, [("A", at(6, 29)), ("B", at(15, 29)), ("C", None)]);
        assert_eq!(
            serde_json::to_value(&t.tasks[0]).unwrap()["dueAt"],
            1_793_253_600_000_i64
        );
        assert!(serde_json::to_value(&t.tasks[2]).unwrap()["dueAt"].is_null());
    }

    #[test]
    fn a_picked_day_and_time_are_the_due_with_their_bucket_and_moment() {
        let today = date("2026-10-29");
        let got = picked_due(" 2026-10-30 15:00 ", today, &jst()).unwrap();
        assert_eq!(
            got.due,
            Some(due_with("2026-10-30", Some("15:00"), "2026-10-30 15:00"))
        );
        assert_eq!(got.bucket, Bucket::Upcoming);
        assert_eq!(got.due_at, due_at(&jst(), got.due.as_ref().unwrap()));
        let got = picked_due("2026-10-29", today, &jst()).unwrap();
        assert_eq!(got.due, Some(due_with("2026-10-29", None, "2026-10-29")));
        assert_eq!(got.bucket, Bucket::Today);
        assert!(got.due_at.is_some());
        assert_eq!(
            picked_due("2026-10-28", today, &jst()).unwrap().bucket,
            Bucket::Overdue
        );
    }

    fn due_with(date: &str, time: Option<&str>, string: &str) -> Due {
        Due {
            string: string.into(),
            ..due(date, time)
        }
    }

    #[test]
    fn an_empty_picked_text_clears_the_due() {
        let got = picked_due("  ", date("2026-10-29"), &jst()).unwrap();
        assert_eq!(
            got,
            PickedDue {
                due: None,
                bucket: Bucket::NoDue,
                due_at: None
            }
        );
    }

    #[test]
    fn other_text_is_left_to_todoist() {
        for text in [
            "明日",
            "every day",
            "2026-13-01",
            "2026-10-29 25:00",
            "2026-10-29 9:00",
            "2026-10-29T10:00",
        ] {
            assert_eq!(picked_due(text, date("2026-10-29"), &jst()), None, "{text}");
        }
    }

    #[test]
    fn buckets_split_at_local_today() {
        let today = date("2026-10-29");
        assert_eq!(bucket_of(Some(date("2026-10-28")), today), Bucket::Overdue);
        assert_eq!(bucket_of(Some(today), today), Bucket::Today);
        assert_eq!(bucket_of(Some(date("2026-10-30")), today), Bucket::Upcoming);
        assert_eq!(bucket_of(None, today), Bucket::NoDue);
    }

    #[test]
    fn project_urls_refuse_ids_that_are_not_alphanumeric() {
        assert_eq!(
            project_api_url("6XGgmFVcrG5RRjVr", Some("archive")).unwrap(),
            "/projects/6XGgmFVcrG5RRjVr/archive"
        );
        assert_eq!(project_api_url("6XGg", None).unwrap(), "/projects/6XGg");
        for id in ["", "a/b", "a?b", "../x", "6XGg/archive"] {
            assert!(project_api_url(id, None).is_err(), "{id}");
            assert!(project_api_url(id, Some("archive")).is_err(), "{id}");
        }
    }

    #[test]
    fn project_move_command_names_the_project_and_the_parent() {
        let uuid = "1ca42128-d12f-4a66-8413-4d6ff2838fde";
        let text =
            project_move_commands("6Jf8VQXxpwv56VQ7", Some("6X7fphhgwcXVGccJ"), uuid).unwrap();
        let commands: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            commands,
            json!([{
                "type": "project_move",
                "uuid": uuid,
                "args": { "id": "6Jf8VQXxpwv56VQ7", "parent_id": "6X7fphhgwcXVGccJ" }
            }])
        );
    }

    #[test]
    fn project_move_command_sends_a_null_parent_for_the_top() {
        let text = project_move_commands("6Jf8VQXxpwv56VQ7", None, "u").unwrap();
        let commands: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(commands[0]["args"]["parent_id"], Value::Null);
        assert_eq!(commands[0]["args"]["id"], "6Jf8VQXxpwv56VQ7");
    }

    #[test]
    fn project_move_command_refuses_bad_ids_and_a_project_under_itself() {
        for bad in ["", "a/b", "a\"b", "x y"] {
            assert!(project_move_commands(bad, None, "u").is_err(), "{bad}");
            assert!(
                project_move_commands("p1", Some(bad), "u").is_err(),
                "{bad}"
            );
        }
        assert!(project_move_commands("p1", Some("p1"), "u").is_err());
    }

    #[test]
    fn command_uuids_have_the_form_of_a_version_4_uuid() {
        assert_eq!(uuid_v4([0xff; 16]), "ffffffff-ffff-4fff-bfff-ffffffffffff");
        assert_eq!(uuid_v4([0; 16]), "00000000-0000-4000-8000-000000000000");
        let bytes = [
            0x1c, 0xa4, 0x21, 0x28, 0xd1, 0x2f, 0x4a, 0x66, 0x84, 0x13, 0x4d, 0x6f, 0xf2, 0x83,
            0x8f, 0xde,
        ];
        assert_eq!(uuid_v4(bytes), "1ca42128-d12f-4a66-8413-4d6ff2838fde");
    }

    #[test]
    fn sync_status_ok_is_a_success_and_anything_else_is_a_failure() {
        let ok = r#"{"sync_token":"t","sync_status":{"u1":"ok"}}"#;
        assert!(check_sync_status(ok, "u1").is_ok());

        let refused = r#"{"sync_status":{"u1":{"error_tag":"INVALID_ARGUMENT_VALUE","error_code":20,"error":"Invalid argument value","http_code":400,"error_extra":{"argument":"parent_id","explanation":"too deep"}}}}"#;
        let message = check_sync_status(refused, "u1").unwrap_err();
        assert!(message.contains("Invalid argument value"), "{message}");
        assert!(message.contains("too deep"), "{message}");

        let plain = r#"{"sync_status":{"u1":{"error_code":15,"error":"Invalid temporary id"}}}"#;
        assert!(check_sync_status(plain, "u1")
            .unwrap_err()
            .contains("Invalid temporary id"));

        assert!(check_sync_status(r#"{"sync_status":{"u2":"ok"}}"#, "u1").is_err());
        assert!(check_sync_status(r#"{"sync_token":"t"}"#, "u1").is_err());
        assert!(check_sync_status("not json", "u1").is_err());
        assert!(check_sync_status(r#"{"sync_status":{"u1":"nope"}}"#, "u1").is_err());
    }

    #[test]
    fn task_urls_refuse_ids_that_are_not_alphanumeric() {
        assert_eq!(
            task_api_url("6XGgmFVcrG5RRjVr", Some("close")).unwrap(),
            "/tasks/6XGgmFVcrG5RRjVr/close"
        );
        assert_eq!(task_api_url("6XGg", None).unwrap(), "/tasks/6XGg");
        for id in ["", "a/b", "a?b", "../x"] {
            assert!(task_api_url(id, None).is_err(), "{id}");
            assert!(task_web_url(id).is_err(), "{id}");
        }
        assert_eq!(
            task_web_url("6XGg").unwrap(),
            "https://app.todoist.com/app/task/6XGg"
        );
    }

    #[test]
    fn comment_urls_refuse_ids_that_are_not_alphanumeric() {
        assert_eq!(
            comment_api_url("6XGgmFVcrG5RRjVr").unwrap(),
            "/comments/6XGgmFVcrG5RRjVr"
        );
        for id in ["", "a/b", "a?b", "../x", "a b"] {
            assert_eq!(
                comment_api_url(id).unwrap_err(),
                "コメント IDが不正です",
                "{id}"
            );
        }
    }

    #[test]
    fn move_under_request_sends_only_the_parent() {
        assert_eq!(
            move_under_request("6XGg", "7YHh").unwrap(),
            ("/tasks/6XGg/move".to_owned(), json!({"parent_id": "7YHh"}))
        );
    }

    #[test]
    fn move_under_request_refuses_bad_ids_and_a_task_under_itself() {
        for (id, parent_id) in [
            ("", "7YHh"),
            ("6XGg", ""),
            ("a/b", "7YHh"),
            ("6XGg", "../x"),
        ] {
            assert!(
                move_under_request(id, parent_id).is_err(),
                "{id} {parent_id}"
            );
        }
        assert_eq!(
            move_under_request("6XGg", "6XGg").unwrap_err(),
            "タスクを自分自身のサブタスクにはできません"
        );
    }

    fn keyed(id: &str, parent: Option<&str>, order: i64, key: &str) -> ApiTask {
        task(json!({
            "id": id, "parent_id": parent, "project_id": "P1",
            "child_order": order, "order_key": key,
        }))
    }

    /// A project with `A`, `B` and `C` at the top, and `A1` and `A2` under `A`.
    fn placed() -> Vec<ApiTask> {
        vec![
            keyed("A", None, 1, "a0"),
            keyed("B", None, 2, "a1"),
            keyed("C", None, 3, "a2"),
            keyed("A1", Some("A"), 1, "a0"),
            keyed("A2", Some("A"), 2, "a1"),
            task(json!({"id": "X", "project_id": "P2", "child_order": 1, "order_key": "a0"})),
        ]
    }

    #[test]
    fn order_keys_are_made_between_two_keys() {
        for (a, b, want) in [
            (None, None, "a0"),
            (Some("a0"), None, "a1"),
            (Some("a1"), None, "a2"),
            (Some("a0"), Some("a1"), "a0V"),
            (Some("a1"), Some("a2"), "a1V"),
            (Some("a0V"), Some("a1"), "a0l"),
            (Some("Zz"), Some("a0"), "ZzV"),
            (Some("Zz"), Some("a1"), "a0"),
            (None, Some("Y00"), "Xzzz"),
            (Some("bzz"), None, "c000"),
            (Some("a0"), Some("a0V"), "a0G"),
            (Some("a0"), Some("a0G"), "a08"),
            (Some("b125"), Some("b129"), "b127"),
            (Some("a0"), Some("a1V"), "a1"),
            (Some("Zz"), Some("a01"), "a0"),
            (None, Some("a0V"), "a0"),
            (None, Some("b999"), "b99"),
            (None, Some("a0"), "Zz"),
            (None, Some("a1"), "a0"),
        ] {
            let key = generate_key_between(a, b).unwrap();
            assert_eq!(key, want, "{a:?} {b:?}");
            if let Some(a) = a {
                assert!(a < key.as_str(), "{a:?} {key}");
            }
            if let Some(b) = b {
                assert!(key.as_str() < b, "{key} {b:?}");
            }
        }
    }

    #[test]
    fn order_keys_refuse_keys_that_are_not_in_order_or_not_keys() {
        for (a, b) in [
            (Some("a1"), Some("a0")),
            (Some("a0"), Some("a0")),
            (Some(""), None),
            (Some("a"), None),
            (Some("a00"), None),
            (Some("a0$"), None),
            (None, Some("A00000000000000000000000000")),
            (Some("あ"), None),
        ] {
            assert!(generate_key_between(a, b).is_err(), "{a:?} {b:?}");
        }
    }

    #[test]
    fn a_task_placed_before_a_sibling_gets_a_key_between_its_neighbours() {
        let tasks = placed();
        let p = place_task(&tasks, "C", None, Some("P1"), Some("B")).unwrap();
        assert_eq!(p.order_key, "a0V");
        assert_eq!(p.move_body, None);
        let p = place_task(&tasks, "C", None, Some("P1"), Some("A")).unwrap();
        assert_eq!(p.order_key, "Zz");
        // Last: no sibling to go before; the moved task itself does not count as a sibling.
        let p = place_task(&tasks, "A", None, Some("P1"), None).unwrap();
        assert_eq!(p.order_key, "a3");
        assert_eq!(p.move_body, None);
    }

    #[test]
    fn a_task_placed_under_another_task_moves_there_and_takes_its_place_among_the_subtasks() {
        let tasks = placed();
        let p = place_task(&tasks, "C", Some("A"), None, Some("A2")).unwrap();
        assert_eq!(p.move_body, Some(json!({"parent_id": "A"})));
        assert_eq!(p.order_key, "a0V");
        let p = place_task(&tasks, "A1", Some("B"), None, None).unwrap();
        assert_eq!(p.move_body, Some(json!({"parent_id": "B"})));
        assert_eq!(p.order_key, "a0");
        let p = place_task(&tasks, "A2", Some("A"), None, Some("A1")).unwrap();
        assert_eq!(p.move_body, None);
        assert_eq!(p.order_key, "Zz");
    }

    #[test]
    fn a_subtask_placed_at_the_top_moves_to_the_project_and_one_in_a_section_too() {
        let tasks = placed();
        let p = place_task(&tasks, "A1", None, Some("P1"), Some("B")).unwrap();
        assert_eq!(p.move_body, Some(json!({"project_id": "P1"})));
        assert_eq!(p.order_key, "a0V");
        let p = place_task(&tasks, "X", None, Some("P1"), None).unwrap();
        assert_eq!(p.move_body, Some(json!({"project_id": "P1"})));
        assert_eq!(p.order_key, "a3");
        let mut in_section = placed();
        in_section[2] = task(json!({
            "id": "C", "project_id": "P1", "section_id": "S1", "child_order": 3, "order_key": "a2",
        }));
        in_section.push(task(json!({
            "id": "D", "project_id": "P1", "section_id": "S1", "child_order": 4, "order_key": "a9",
        })));
        let p = place_task(&in_section, "C", None, Some("P1"), None).unwrap();
        assert_eq!(p.move_body, Some(json!({"project_id": "P1"})));
        // The tasks of a section are not siblings of the top of the project: D is not the neighbour.
        assert_eq!(p.order_key, "a2");
    }

    #[test]
    fn a_task_is_not_placed_under_itself_or_below_itself() {
        let tasks = placed();
        assert_eq!(
            place_task(&tasks, "A", Some("A"), None, None).unwrap_err(),
            "タスクを自分自身のサブタスクにはできません"
        );
        assert_eq!(
            place_task(&tasks, "A", Some("A1"), None, None).unwrap_err(),
            "タスクを自分のサブタスクの下には入れられません"
        );
        let mut deep = placed();
        deep.push(keyed("A11", Some("A1"), 1, "a0"));
        assert_eq!(
            place_task(&deep, "A", Some("A11"), None, Some("A11")).unwrap_err(),
            "タスクを自分のサブタスクの下には入れられません"
        );
        let looped = vec![
            keyed("A", None, 1, "a0"),
            keyed("P", Some("Q"), 1, "a0"),
            keyed("Q", Some("P"), 1, "a0"),
        ];
        assert!(place_task(&looped, "A", Some("P"), None, None).is_ok());
    }

    #[test]
    fn a_task_is_not_placed_with_bad_values() {
        let tasks = placed();
        for (id, parent, project, before) in [
            ("", None, Some("P1"), None),
            ("a/b", None, Some("P1"), None),
            ("A", Some("../x"), None, None),
            ("A", None, Some("a b"), None),
            ("A", Some("B"), None, Some("")),
            ("A", Some("B"), None, Some("x/y")),
        ] {
            assert!(
                place_task(&tasks, id, parent, project, before).is_err(),
                "{id} {parent:?} {project:?} {before:?}"
            );
        }
        let say = |r: Result<Placement, String>| r.unwrap_err();
        assert_eq!(
            say(place_task(&tasks, "A", None, None, None)),
            "プロジェクトを指定してください"
        );
        assert_eq!(
            say(place_task(&tasks, "Z", None, Some("P1"), None)),
            "タスクが見つかりません。読み込み直してください"
        );
        assert_eq!(
            say(place_task(&tasks, "A", Some("Z"), None, None)),
            "タスクが見つかりません。読み込み直してください"
        );
        assert_eq!(
            say(place_task(&tasks, "A", None, Some("P1"), Some("A"))),
            "タスクを自分自身の前には置けません"
        );
        assert_eq!(
            say(place_task(&tasks, "C", Some("A"), None, Some("B"))),
            "並べる位置のタスクが、移動先にありません"
        );
    }

    #[test]
    fn a_task_is_not_placed_next_to_one_with_no_key() {
        let mut tasks = placed();
        tasks[1] = task(json!({"id": "B", "project_id": "P1", "child_order": 2}));
        // Before B, A is the neighbour that gives the key, and B is the one that lacks it.
        assert_eq!(
            place_task(&tasks, "C", None, Some("P1"), Some("B")).unwrap_err(),
            "並び順を読めません。読み込み直してください"
        );
        // Last: C is the neighbour, B is not read.
        assert!(place_task(&tasks, "A", None, Some("P1"), None).is_ok());
    }

    #[test]
    fn the_order_command_sets_only_the_key() {
        let text = task_order_commands("6XGg", "a0V", "u1").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&text).unwrap(),
            json!([{
                "type": "item_update", "uuid": "u1",
                "args": {"id": "6XGg", "order_key": "a0V"},
            }])
        );
        assert!(task_order_commands("a/b", "a0", "u1").is_err());
    }

    #[test]
    fn update_body_holds_only_the_given_fields() {
        assert_eq!(
            update_body(Some("a"), None, None, None, None).unwrap(),
            json!({"content": "a"})
        );
        assert_eq!(
            update_body(None, Some("memo"), Some("明日"), None, None).unwrap(),
            json!({"description": "memo", "due_string": "明日"})
        );
    }

    #[test]
    fn update_body_clears_the_due_date_with_an_empty_string() {
        assert_eq!(
            update_body(None, None, Some("  "), None, None).unwrap(),
            json!({"due_string": "no date"})
        );
    }

    #[test]
    fn update_body_keeps_an_empty_description() {
        assert_eq!(
            update_body(None, Some(""), None, None, None).unwrap(),
            json!({"description": ""})
        );
    }

    #[test]
    fn update_body_refuses_an_empty_name_and_no_fields() {
        assert!(update_body(Some(" "), None, None, None, None).is_err());
        assert!(update_body(None, None, None, None, None).is_err());
    }

    #[test]
    fn update_body_sends_the_labels_and_an_empty_list_removes_them_all() {
        let two = ["a".to_owned(), "b c".to_owned()];
        assert_eq!(
            update_body(None, None, None, Some(&two), None).unwrap(),
            json!({"labels": ["a", "b c"]})
        );
        assert_eq!(
            update_body(None, None, None, Some(&[]), None).unwrap(),
            json!({"labels": []})
        );
        assert_eq!(
            update_body(Some("x"), None, None, Some(&two[..1]), None).unwrap(),
            json!({"content": "x", "labels": ["a"]})
        );
    }

    #[test]
    fn update_body_flips_priority_and_refuses_out_of_range() {
        assert_eq!(
            update_body(None, None, None, None, Some(1)).unwrap(),
            json!({"priority": 4})
        );
        assert_eq!(
            update_body(None, None, None, None, Some(2)).unwrap(),
            json!({"priority": 3})
        );
        assert_eq!(
            update_body(None, None, None, None, Some(3)).unwrap(),
            json!({"priority": 2})
        );
        assert_eq!(
            update_body(None, None, None, None, Some(4)).unwrap(),
            json!({"priority": 1})
        );
        assert_eq!(
            update_body(None, None, None, None, Some(0)).unwrap_err(),
            "優先度は 1〜4 で指定してください"
        );
        assert_eq!(
            update_body(None, None, None, None, Some(5)).unwrap_err(),
            "優先度は 1〜4 で指定してください"
        );
        assert_eq!(
            update_body(Some("x"), None, Some("明日"), None, Some(2)).unwrap(),
            json!({"content": "x", "due_string": "明日", "priority": 3})
        );
    }

    #[test]
    fn a_label_name_is_trimmed_and_limited() {
        assert_eq!(label_name("  仕事 ").unwrap(), "仕事");
        assert!(label_name("").is_err());
        assert!(label_name(" \u{3000} ").is_err());
        assert!(label_name(&"あ".repeat(LABEL_LIMIT)).is_ok());
        assert_eq!(
            label_name(&"あ".repeat(LABEL_LIMIT + 1)).unwrap_err(),
            "ラベルの名前は 128 文字までです"
        );
    }

    fn api_label(id: &str, name: &str, color: &str, order: i64) -> ApiLabel {
        ApiLabel {
            id: id.into(),
            name: name.into(),
            color: color.into(),
            item_order: order,
            is_deleted: false,
        }
    }

    #[test]
    fn a_task_and_the_answer_carry_label_names() {
        let t = task(json!({"id": "A", "labels": ["x", "y"]}));
        assert_eq!(t.labels, ["x", "y"]);
        assert!(task(json!({"id": "A"})).labels.is_empty());
        let r = sync_res(json!({
            "sync_token": "t",
            "labels": [{"id": "L1", "name": "仕事", "color": "red", "item_order": 2, "is_deleted": false}],
        }));
        assert_eq!(r.labels[0].name, "仕事");
        assert_eq!(r.labels[0].item_order, 2);
        assert!(!r.is_unchanged());
    }

    #[test]
    fn labels_are_replaced_by_a_full_sync_and_upserted_otherwise() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "labels": [{"id": "L1", "name": "a"}, {"id": "L2", "name": "b"}],
        }));
        let names = |d: &SyncData| d.labels.iter().map(|l| l.name.clone()).collect::<Vec<_>>();
        assert_eq!(names(&data), ["a", "b"]);
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "labels": [{"id": "L1", "name": "a2"}, {"id": "L3", "name": "c"}],
            })),
        );
        assert_eq!(names(&data), ["a2", "b", "c"]);
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t3",
                "labels": [{"id": "L2", "is_deleted": true}, {"id": "L9", "name": "z", "is_deleted": true}],
            })),
        );
        assert_eq!(names(&data), ["a2", "c"]);
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t4", "full_sync": true,
                "labels": [{"id": "L5", "name": "e"}, {"id": "L6", "name": "f", "is_deleted": true}],
            })),
        );
        assert_eq!(names(&data), ["e"]);
    }

    #[test]
    fn the_labels_to_pick_are_the_personal_ones_then_the_shared_names_on_tasks() {
        let tasks = vec![
            task(json!({"id": "A", "labels": ["共有b", "仕事", "共有a"]})),
            task(json!({"id": "B", "labels": ["共有a", "メモ"]})),
        ];
        let personal = vec![
            api_label("L2", "メモ", "blue", 2),
            api_label("L1", "仕事", "berry_red", 1),
            api_label("L3", "未使用", "nope", 3),
        ];
        let t = build_todo(
            vec![],
            personal,
            tasks,
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        );
        let got: Vec<_> = t
            .labels
            .iter()
            .map(|l| (l.name.as_str(), l.color.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("仕事", "#B8255F"),
                ("メモ", "#4180FF"),
                ("未使用", "#808080"),
                ("共有a", "#808080"),
                ("共有b", "#808080"),
            ]
        );
        assert_eq!(t.tasks[0].labels, ["共有b", "仕事", "共有a"]);
    }

    #[test]
    fn a_cache_without_labels_still_reads() {
        let mut v = serde_json::to_value(cached_todo()).unwrap();
        v.as_object_mut().unwrap().remove("labels");
        for t in v["tasks"].as_array_mut().unwrap() {
            t.as_object_mut().unwrap().remove("labels");
        }
        let todo: Todo = serde_json::from_value(v).unwrap();
        assert!(todo.labels.is_empty());
        assert!(todo.tasks[0].labels.is_empty());
    }

    #[test]
    fn quick_add_task_in_another_project_is_moved() {
        let created = json!({"id": "T1", "project_id": "inbox"});
        assert_eq!(task_to_move(&created, Some("p1")), Some("T1".into()));
        assert_eq!(task_to_move(&created, Some("inbox")), None);
        assert_eq!(task_to_move(&created, None), None);
    }

    #[test]
    fn quick_add_task_without_a_due_date_is_found() {
        let due = json!({"date": "2026-10-31", "string": "tomorrow"});
        assert_eq!(task_without_due(&json!({"id": "T1"})), Some("T1".into()));
        assert_eq!(
            task_without_due(&json!({"id": "T1", "due": null})),
            Some("T1".into())
        );
        assert_eq!(task_without_due(&json!({"id": "T1", "due": due})), None);
        assert_eq!(task_without_due(&json!({"due": null})), None);
    }

    #[test]
    fn an_add_due_is_kept_only_in_a_plain_form() {
        assert_eq!(plain_due(None), Ok(None));
        assert_eq!(plain_due(Some("  ")), Ok(None));
        assert_eq!(plain_due(Some("2026-12-10")), Ok(Some("2026-12-10")));
        assert_eq!(
            plain_due(Some(" 2026-12-10 09:30 ")),
            Ok(Some("2026-12-10 09:30"))
        );
        for bad in [
            "today",
            "every day",
            "2026-12-10 9:30",
            "2026-13-01",
            "2026-12-10T09:30",
        ] {
            assert_eq!(
                plain_due(Some(bad)),
                Err(PLAIN_DUE_FORM.to_owned()),
                "{bad}"
            );
        }
    }

    #[test]
    fn an_add_due_is_set_only_on_a_task_without_a_due_date() {
        let none = json!({"id": "T1", "due": null});
        let dated = json!({"id": "T1", "due": {"date": "2026-10-31", "string": "tomorrow"}});
        assert_eq!(task_to_date(&none, Some("2026-12-10")), Some("T1".into()));
        assert_eq!(task_to_date(&dated, Some("2026-12-10")), None);
        assert_eq!(task_to_date(&none, None), None);
    }

    #[test]
    fn a_created_task_is_never_reported_as_needing_a_token() {
        assert!(moved(Ok(Some(true))));
        assert!(!moved(Ok(None)));
        assert!(!moved(Err("x".into())));
    }

    #[test]
    fn quick_add_answer_without_an_id_moves_nothing() {
        assert_eq!(task_to_move(&json!({}), Some("p1")), None);
    }

    #[test]
    fn only_top_level_tasks_are_listed_with_their_subtasks() {
        let t = todo(
            vec![
                task(json!({"id": "A", "content": "親", "project_id": "p"})),
                task(json!({"id": "B", "parent_id": "A", "content": "子", "child_order": 2})),
                task(json!({"id": "C", "parent_id": "B", "content": "孫"})),
            ],
            vec![],
        );
        let tops: Vec<_> = t.tasks.iter().filter(|t| t.parent.is_none()).collect();
        assert_eq!(tops.len(), 1);
        let a = tops[0];
        assert_eq!((a.sub_done, a.sub_total), (0, 1));
        assert_eq!(a.subtasks.len(), 1);
        assert_eq!(a.subtasks[0].id, "B");
        assert!(!a.subtasks[0].done);
    }

    #[test]
    fn every_subtask_is_a_row_so_its_detail_can_open() {
        let t = todo(
            vec![
                task(json!({"id": "A", "content": "親"})),
                task(json!({"id": "B", "parent_id": "A", "content": "子"})),
                task(json!({"id": "C", "parent_id": "B", "content": "孫"})),
            ],
            vec![task(json!({"id": "D", "parent_id": "B", "content": "済"}))],
        );
        let ids: Vec<_> = t.tasks.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["A", "B", "C"]);
        let b = &t.tasks[1];
        assert_eq!(b.bucket, Bucket::NoDue);
        assert_eq!((b.sub_done, b.sub_total), (1, 2));
        assert_eq!(
            b.parent,
            Some(ParentRef {
                id: "A".into(),
                content: "親".into()
            })
        );
    }

    #[test]
    fn a_subtask_carries_what_its_row_shows() {
        let t = todo(
            vec![
                task(json!({"id": "A"})),
                task(
                    json!({"id": "B", "parent_id": "A", "content": "子", "description": "https://example.com/pr/1\n二行目",
                            "labels": ["進行中"], "note_count": 3, "child_order": 1}),
                ),
                task(json!({"id": "C", "parent_id": "B", "child_order": 1})),
                task(json!({"id": "E", "parent_id": "B", "child_order": 2})),
                task(json!({"id": "F", "parent_id": "A", "child_order": 2})),
            ],
            vec![task(json!({"id": "D", "parent_id": "B", "content": "済"}))],
        );
        let b = &t.tasks[0].subtasks[0];
        assert_eq!(b.id, "B");
        assert_eq!(b.description, "https://example.com/pr/1\n二行目");
        assert_eq!(b.labels, ["進行中"]);
        assert_eq!(b.comment_count, 3);
        assert_eq!((b.sub_done, b.sub_total), (1, 3));
        let f = &t.tasks[0].subtasks[1];
        assert_eq!(f.id, "F");
        assert_eq!(
            (f.description.as_str(), f.comment_count, f.sub_total),
            ("", 0, 0)
        );
        assert!(f.labels.is_empty());
    }

    #[test]
    fn a_cache_written_before_the_row_fields_still_reads() {
        let s: Subtask =
            serde_json::from_value(json!({"id": "B", "content": "子", "done": false, "due": null}))
                .unwrap();
        assert_eq!(
            (
                s.description.as_str(),
                s.comment_count,
                s.sub_done,
                s.sub_total
            ),
            ("", 0, 0, 0)
        );
        assert!(s.labels.is_empty());
    }

    #[test]
    fn completed_subtasks_count_as_done_and_come_last() {
        let t = todo(
            vec![
                task(json!({"id": "A"})),
                task(json!({"id": "B", "parent_id": "A", "child_order": 5})),
            ],
            vec![
                task(json!({"id": "D", "parent_id": "A", "content": "済", "child_order": 1})),
                // A grandchild's or a stranger's completion is not A's.
                task(json!({"id": "E", "parent_id": "B"})),
                task(json!({"id": "F", "parent_id": "Z"})),
                task(json!({"id": "G"})),
            ],
        );
        let a = &t.tasks[0];
        assert_eq!((a.sub_done, a.sub_total), (1, 2));
        let ids: Vec<_> = a.subtasks.iter().map(|s| (s.id.as_str(), s.done)).collect();
        assert_eq!(ids, [("B", false), ("D", true)]);
    }

    #[test]
    fn a_recurring_subtask_is_not_counted_twice() {
        let t = todo(
            vec![
                task(json!({"id": "A"})),
                task(json!({"id": "B", "parent_id": "A"})),
            ],
            vec![task(json!({"id": "B", "parent_id": "A"}))],
        );
        assert_eq!((t.tasks[0].sub_done, t.tasks[0].sub_total), (0, 1));
    }

    #[test]
    fn a_subtask_is_a_row_of_its_own_whatever_its_due() {
        let t = todo(
            vec![
                task(json!({"id": "A", "content": "親", "project_id": "p"})),
                task(
                    json!({"id": "B", "parent_id": "A", "content": "今日", "project_id": "p", "priority": 4,
                            "due": {"date": "2026-10-29T09:00:00"}}),
                ),
                task(json!({"id": "C", "parent_id": "A", "due": {"date": "2026-10-27"}})),
                task(json!({"id": "D", "parent_id": "A", "due": {"date": "2026-10-30"}})),
                task(json!({"id": "E", "parent_id": "A"})),
            ],
            vec![],
        );
        let got: Vec<_> = t.tasks.iter().map(|t| (t.id.as_str(), t.bucket)).collect();
        assert_eq!(
            got,
            [
                ("C", Bucket::Overdue),
                ("B", Bucket::Today),
                ("D", Bucket::Upcoming),
                ("A", Bucket::NoDue),
                ("E", Bucket::NoDue)
            ]
        );
        let b = &t.tasks[1];
        assert_eq!(b.project_id, "p");
        assert_eq!(b.priority, 1);
        assert_eq!(
            b.parent,
            Some(ParentRef {
                id: "A".into(),
                content: "親".into()
            })
        );
        assert!(b.subtasks.is_empty());
        assert_eq!(t.tasks[3].parent, None);
        assert_eq!(t.tasks[3].sub_total, 4);
    }

    #[test]
    fn a_due_grandchild_points_at_its_own_parent() {
        let t = todo(
            vec![
                task(json!({"id": "A", "content": "親"})),
                task(json!({"id": "B", "parent_id": "A", "content": "子"})),
                task(json!({"id": "C", "parent_id": "B", "due": {"date": "2026-10-29"}})),
                task(json!({"id": "D", "parent_id": "Z", "due": {"date": "2026-10-29"}})),
            ],
            vec![],
        );
        let c = t.tasks.iter().find(|t| t.id == "C").unwrap();
        assert_eq!(
            c.parent,
            Some(ParentRef {
                id: "B".into(),
                content: "子".into()
            })
        );
        assert!(t.tasks.iter().all(|t| t.id != "D"));
    }

    #[test]
    fn completed_subtasks_are_not_rows() {
        let t = todo(
            vec![task(json!({"id": "A"}))],
            vec![task(
                json!({"id": "B", "parent_id": "A", "due": {"date": "2026-10-29"}}),
            )],
        );
        assert_eq!(t.tasks.len(), 1);
    }

    #[test]
    fn a_task_without_subtasks_counts_zero() {
        let t = todo(vec![task(json!({"id": "A"}))], vec![]);
        assert_eq!((t.tasks[0].sub_done, t.tasks[0].sub_total), (0, 0));
        assert!(t.tasks[0].subtasks.is_empty());
    }

    #[test]
    fn tasks_are_bucketed_and_ordered_by_due_date() {
        let t = todo(
            vec![
                task(json!({"id": "none", "child_order": 1})),
                task(json!({"id": "later", "due": {"date": "2026-11-02", "string": "11/2"}})),
                task(json!({"id": "late", "due": {"date": "2026-10-27"}})),
                task(json!({"id": "pm", "due": {"date": "2026-10-29T15:00:00"}})),
                task(json!({"id": "am", "due": {"date": "2026-10-29T09:00:00"}})),
                task(json!({"id": "day", "due": {"date": "2026-10-29"}})),
            ],
            vec![],
        );
        let got: Vec<_> = t.tasks.iter().map(|t| (t.id.as_str(), t.bucket)).collect();
        assert_eq!(
            got,
            [
                ("late", Bucket::Overdue),
                ("day", Bucket::Today),
                ("am", Bucket::Today),
                ("pm", Bucket::Today),
                ("later", Bucket::Upcoming),
                ("none", Bucket::NoDue),
            ]
        );
    }

    #[test]
    fn due_is_reported_in_local_time() {
        let t = todo(
            vec![task(
                json!({"id": "A", "due": {"date": "2026-10-29T20:30:00Z", "string": "every day"}}),
            )],
            vec![],
        );
        assert_eq!(
            t.tasks[0].due,
            Some(Due {
                date: "2026-10-30".into(),
                time: Some("05:30".into()),
                string: "every day".into(),
                recurring: false
            })
        );
        // Judged against the local date: 05:30 on the 30th is not today (the 29th).
        assert_eq!(t.tasks[0].bucket, Bucket::Upcoming);
    }

    #[test]
    fn due_reports_whether_it_recurs() {
        let t = todo(
            vec![task(
                json!({"id": "A", "due": {"date": "2026-10-30", "string": "every day", "is_recurring": true}}),
            )],
            vec![],
        );
        assert!(t.tasks[0].due.as_ref().unwrap().recurring);
    }

    #[test]
    fn task_fields_carry_priority_and_project() {
        let t = todo(
            vec![task(
                json!({"id": "A", "content": "件名", "priority": 4, "project_id": "p"}),
            )],
            vec![],
        );
        let a = &t.tasks[0];
        assert_eq!(a.priority, 1);
        assert_eq!(a.project_id, "p");
    }

    #[test]
    fn a_task_without_a_priority_is_natural() {
        let t = todo(vec![task(json!({"id": "A"}))], vec![]);
        assert_eq!(t.tasks[0].priority, 4);
    }

    #[test]
    fn projects_are_ordered_and_colored() {
        let t = build_todo(
            vec![
                project("b", "B", "unheard", false, 2),
                project("i", "受信箱", "charcoal", true, 0),
                project("a", "A", "berry_red", false, 1),
            ],
            vec![],
            vec![],
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        );
        let got: Vec<_> = t
            .projects
            .iter()
            .map(|p| (p.id.as_str(), p.color.as_str(), p.inbox))
            .collect();
        assert_eq!(
            got,
            [
                ("i", "#808080", true),
                ("a", "#B8255F", false),
                ("b", "#808080", false)
            ]
        );
    }

    #[test]
    fn projects_come_in_tree_order_with_siblings_by_child_order() {
        let got: Vec<_> = order_projects(vec![
            child("a", "a2", 2),
            project("b", "B", "", false, 2),
            child("a1", "a1x", 1),
            child("a", "a1", 1),
            project("a", "A", "", false, 1),
            child("gone", "orphan", 3),
        ])
        .into_iter()
        .map(|(p, depth)| (p.id, p.parent_id, depth))
        .collect();
        let got: Vec<_> = got
            .iter()
            .map(|(i, p, d)| (i.as_str(), p.as_deref(), *d))
            .collect();
        assert_eq!(
            got,
            [
                ("a", None, 0),
                ("a1", Some("a"), 1),
                ("a1x", Some("a1"), 2),
                ("a2", Some("a"), 1),
                ("b", None, 0),
                ("orphan", None, 0)
            ]
        );
    }

    #[test]
    fn a_project_item_carries_its_parent() {
        let t = build_todo(
            vec![project("a", "A", "", false, 1), child("a", "c", 1)],
            vec![],
            vec![],
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        );
        let got: Vec<_> = t
            .projects
            .iter()
            .map(|p| (p.id.as_str(), p.parent_id.as_deref()))
            .collect();
        assert_eq!(got, [("a", None), ("c", Some("a"))]);
    }

    #[test]
    fn pages_read_both_results_and_items() {
        let a: Page<ApiTask> =
            serde_json::from_value(json!({"results": [{"id": "A"}], "next_cursor": "c"})).unwrap();
        assert_eq!((a.results.len(), a.next_cursor.as_deref()), (1, Some("c")));
        let b: Page<ApiTask> = serde_json::from_value(
            json!({"items": [{"id": "A"}, {"id": "B"}], "next_cursor": null}),
        )
        .unwrap();
        assert_eq!((b.results.len(), b.next_cursor), (2, None));
    }

    fn sync_res(v: Value) -> SyncResponse {
        serde_json::from_value(v).unwrap()
    }

    fn ids(data: &SyncData) -> Vec<&str> {
        data.tasks.iter().map(|t| t.id.as_str()).collect()
    }

    fn synced(v: Value) -> (SyncData, Vec<ApiTask>) {
        let (mut data, mut done) = (SyncData::default(), vec![]);
        apply_sync(&mut data, &mut done, sync_res(v));
        (data, done)
    }

    #[test]
    fn a_full_sync_replaces_what_was_kept() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "items": [{"id": "A"}, {"id": "B"}],
            "projects": [{"id": "p1", "name": "古い"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2", "full_sync": true,
                "items": [{"id": "C"}],
                "projects": [{"id": "p2", "name": "新しい"}],
            })),
        );
        assert_eq!(ids(&data), ["C"]);
        assert_eq!(data.projects.len(), 1);
        assert_eq!(data.projects[0].id, "p2");
        assert_eq!(data.sync_token.as_deref(), Some("t2"));
    }

    #[test]
    fn an_incremental_sync_overwrites_by_id_in_place_and_adds() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "items": [{"id": "A", "content": "a"}, {"id": "B", "content": "b"}],
            "projects": [{"id": "p1", "name": "古い"}, {"id": "p2", "name": "別"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "items": [{"id": "A", "content": "直した"}, {"id": "C", "content": "c"}],
                "projects": [{"id": "p1", "name": "新しい"}],
            })),
        );
        assert_eq!(ids(&data), ["A", "B", "C"]);
        assert_eq!(data.tasks[0].content, "直した");
        assert_eq!(data.projects.len(), 2);
        assert_eq!(data.projects[0].name, "新しい");
    }

    #[test]
    fn an_answer_without_a_full_sync_flag_is_incremental() {
        let r = sync_res(json!({"sync_token": "t"}));
        assert!(!r.full_sync && r.items.is_empty() && r.projects.is_empty());
    }

    #[test]
    fn only_an_empty_incremental_answer_is_unchanged() {
        assert!(sync_res(json!({"sync_token": "t"})).is_unchanged());
        assert!(!sync_res(json!({"sync_token": "t", "full_sync": true})).is_unchanged());
        assert!(!sync_res(json!({"sync_token": "t", "items": [{"id": "A"}]})).is_unchanged());
        assert!(!sync_res(json!({"sync_token": "t", "projects": [{"id": "P"}]})).is_unchanged());
    }

    #[test]
    fn deleted_and_completed_tasks_drop_out() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "items": [{"id": "A"}, {"id": "B"}, {"id": "C"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "items": [
                    {"id": "A", "is_deleted": true},
                    {"id": "B", "checked": true},
                    {"id": "Z", "checked": true},
                ],
            })),
        );
        assert_eq!(ids(&data), ["C"]);
    }

    #[test]
    fn archived_and_deleted_projects_drop_out() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "projects": [{"id": "p1"}, {"id": "p2"}, {"id": "p3"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "projects": [{"id": "p1", "is_archived": true}, {"id": "p2", "is_deleted": true}],
            })),
        );
        assert_eq!(data.projects.len(), 1);
        assert_eq!(data.projects[0].id, "p3");
    }

    #[test]
    fn the_tasks_of_an_archived_or_deleted_project_drop_out() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1", "full_sync": true,
            "items": [
                {"id": "A", "project_id": "p1"},
                {"id": "B", "project_id": "p2"},
                {"id": "C", "project_id": "p3"},
            ],
            "projects": [{"id": "p1"}, {"id": "p2"}, {"id": "p3"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "projects": [{"id": "p1", "is_archived": true}, {"id": "p2", "is_deleted": true}],
            })),
        );
        assert_eq!(ids(&data), ["C"]);
    }

    #[test]
    fn a_completed_subtask_is_done_until_it_is_reopened() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1",
            "items": [
                {"id": "S", "parent_id": "A", "checked": true},
                {"id": "T", "checked": true},
            ],
        }));
        assert_eq!(
            done.iter().map(|t| &t.id[..]).collect::<Vec<_>>(),
            ["S", "T"]
        );
        assert!(data.tasks.is_empty());
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "items": [{"id": "S", "parent_id": "A", "checked": false}],
            })),
        );
        assert_eq!(done.iter().map(|t| &t.id[..]).collect::<Vec<_>>(), ["T"]);
        assert_eq!(ids(&data), ["S"]);
    }

    #[test]
    fn a_deleted_completed_subtask_is_no_longer_done() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1",
            "items": [{"id": "S", "parent_id": "A", "checked": true}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "items": [{"id": "S", "parent_id": "A", "checked": true, "is_deleted": true}],
            })),
        );
        assert!(done.is_empty());
    }

    #[test]
    fn a_completed_subtask_reported_again_is_kept_once() {
        let (mut data, mut done) = synced(json!({
            "sync_token": "t1",
            "items": [{"id": "S", "parent_id": "A", "checked": true, "content": "前"}],
        }));
        apply_sync(
            &mut data,
            &mut done,
            sync_res(json!({
                "sync_token": "t2",
                "items": [{"id": "S", "parent_id": "A", "checked": true, "content": "後"}],
            })),
        );
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].content, "後");
    }

    #[test]
    fn the_subtasks_a_sync_completes_count_in_the_todo() {
        let (data, done) = synced(json!({
            "sync_token": "t",
            "full_sync": true,
            "items": [{"id": "A", "content": "親"}, {"id": "S", "parent_id": "A", "checked": true}],
        }));
        let t = build_todo(
            vec![],
            vec![],
            data.tasks,
            &done,
            &[],
            date("2026-10-29"),
            &jst(),
        );
        assert_eq!(t.tasks.len(), 1);
        assert_eq!((t.tasks[0].sub_done, t.tasks[0].sub_total), (1, 1));
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-todoist-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn cached_todo() -> Todo {
        let projects = vec![project("p1", "Inbox", "red", true, 1)];
        let tasks = vec![task(
            json!({"id": "t1", "content": "a", "project_id": "p1", "priority": 4, "due": {"date": "2026-10-29", "string": "today"}}),
        )];
        build_todo(
            projects,
            vec![],
            tasks,
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        )
    }

    #[test]
    fn cache_round_trips_and_leaves_no_temporary_file() {
        let dir = temp_dir("cache");
        assert!(load_cache(&dir).is_none());
        let todo = cached_todo();
        save_cache(&dir, &todo, "2026-10-29T01:02:03Z").unwrap();
        let loaded = load_cache(&dir).unwrap();
        assert_eq!(loaded.fetched_at, "2026-10-29T01:02:03Z");
        assert_eq!(loaded.todo, todo);
        assert!(!dir.join("todoist-cache.json.tmp").exists());
        remove_cache(&dir).unwrap();
        assert!(load_cache(&dir).is_none());
        remove_cache(&dir).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn failed_cache_save_leaves_the_existing_file_untouched() {
        let dir = temp_dir("atomic");
        let todo = cached_todo();
        save_cache(&dir, &todo, "old").unwrap();
        // A directory in the temporary file's place makes the write fail before the rename.
        std::fs::create_dir(dir.join("todoist-cache.json.tmp")).unwrap();
        assert!(save_cache(&dir, &todo, "new").is_err());
        assert_eq!(load_cache(&dir).unwrap().fetched_at, "old");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_built_task_carries_its_web_url() {
        let t = todo(
            vec![
                task(json!({"id": "6XGg", "content": "a", "project_id": "p1", "priority": 4})),
                task(json!({"id": "a/b", "content": "b", "project_id": "p1", "priority": 4})),
            ],
            vec![],
        );
        assert_eq!(t.tasks[0].url, "https://app.todoist.com/app/task/6XGg");
        assert_eq!(t.tasks[1].url, "");
    }

    #[test]
    fn a_cache_written_without_task_urls_still_loads() {
        let dir = temp_dir("old-cache");
        std::fs::create_dir_all(&dir).unwrap();
        let mut file = json!({"fetched_at": "2026-10-29T01:02:03Z", "todo": cached_todo()});
        for t in file["todo"]["tasks"].as_array_mut().unwrap() {
            assert!(t.as_object_mut().unwrap().remove("url").is_some());
        }
        std::fs::write(dir.join(CACHE_FILE), file.to_string()).unwrap();
        let loaded = load_cache(&dir).unwrap();
        assert_eq!(loaded.todo.tasks[0].id, "t1");
        assert_eq!(loaded.todo.tasks[0].url, "");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn broken_cache_is_none() {
        let dir = temp_dir("broken");
        std::fs::create_dir_all(&dir).unwrap();
        for text in ["", "not json", r#"{"fetched_at": "x"}"#] {
            std::fs::write(dir.join(CACHE_FILE), text).unwrap();
            assert!(load_cache(&dir).is_none(), "{text}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_fetch_returns_the_cache_with_when_and_why() {
        let cached = CacheFile {
            fetched_at: "2026-10-29T01:02:03Z".into(),
            todo: cached_todo(),
        };
        let todo = offline_todo(Some(cached), "503".into(), date("2026-10-29"), &jst()).unwrap();
        assert_eq!(
            todo.offline,
            Some(Offline {
                fetched_at: "2026-10-29T01:02:03Z".into(),
                reason: "503".into()
            })
        );
        assert_eq!(todo.tasks, cached_todo().tasks);
        let sent = serde_json::to_value(&todo).unwrap();
        assert_eq!(sent["offline"]["fetchedAt"], "2026-10-29T01:02:03Z");
        assert_eq!(sent["offline"]["reason"], "503");
    }

    #[test]
    fn a_cached_today_task_is_overdue_the_next_day() {
        let cached = CacheFile {
            fetched_at: "2026-10-29T01:02:03Z".into(),
            todo: cached_todo(),
        };
        assert_eq!(cached.todo.tasks[0].bucket, Bucket::Today);
        let next_day = offline_todo(
            Some(cached.clone()),
            "503".into(),
            date("2026-10-30"),
            &jst(),
        )
        .unwrap();
        assert_eq!(next_day.tasks[0].bucket, Bucket::Overdue);
        let day_before =
            offline_todo(Some(cached), "503".into(), date("2026-10-28"), &jst()).unwrap();
        assert_eq!(day_before.tasks[0].bucket, Bucket::Upcoming);
    }

    #[test]
    fn a_cache_written_without_due_moments_gets_them_when_it_is_read() {
        let mut sent = serde_json::to_value(cached_todo()).unwrap();
        sent["tasks"][0].as_object_mut().unwrap().remove("dueAt");
        let old: Todo = serde_json::from_value(sent).unwrap();
        assert_eq!(old.tasks[0].due_at, None);
        let cached = CacheFile {
            fetched_at: "2026-10-29T01:02:03Z".into(),
            todo: old,
        };
        let todo = offline_todo(Some(cached), "503".into(), date("2026-10-29"), &jst()).unwrap();
        assert_eq!(todo.tasks[0].due_at, cached_todo().tasks[0].due_at);
        assert!(todo.tasks[0].due_at.is_some());
    }

    #[test]
    fn a_failed_fetch_without_a_cache_is_the_failure() {
        assert_eq!(
            offline_todo(None, "503".into(), date("2026-10-29"), &jst()).unwrap_err(),
            "503"
        );
    }

    #[test]
    fn a_fetched_todo_does_not_mention_offline() {
        let sent = serde_json::to_value(cached_todo()).unwrap();
        assert!(sent.get("offline").is_none());
    }

    fn summary(due: Option<&str>) -> Summary {
        Summary {
            content: "PR #482 のレビュー".into(),
            description: "- 認証まわりの変更".into(),
            due: due.map(str::to_owned),
            project_id: None,
            omitted: 0,
            target_cut: false,
            target_text: String::new(),
        }
    }

    fn body(
        content: &str,
        description: &str,
        due: &str,
        project: Option<&str>,
        today: bool,
    ) -> Result<Value, String> {
        slack_task_body(content, description, due, project, today)
    }

    #[test]
    fn a_slack_task_sends_its_trimmed_description_as_given() {
        assert_eq!(
            body(
                "PR #482 のレビュー",
                "  - 認証まわりの変更  ",
                "",
                None,
                false
            ),
            Ok(json!({
                "content": "PR #482 のレビュー",
                "description": "- 認証まわりの変更",
            }))
        );
    }

    #[test]
    fn a_slack_task_with_a_blank_description_omits_it() {
        for empty in ["", "  ", "\n"] {
            assert!(
                body("a", empty, "", None, false)
                    .unwrap()
                    .get("description")
                    .is_none(),
                "{empty:?}"
            );
        }
    }

    #[test]
    fn a_slack_task_takes_the_users_due_text_as_it_is() {
        for due in [
            "2026-11-01 15:00",
            "tomorrow",
            "every day",
            "来週の月曜 10時",
        ] {
            assert_eq!(body("a", "", due, None, false).unwrap()["due_string"], due);
            assert_eq!(body("a", "", due, None, true).unwrap()["due_string"], due);
        }
        assert_eq!(
            body("a", "", "  2026-11-01  ", None, false).unwrap()["due_string"],
            "2026-11-01"
        );
    }

    #[test]
    fn a_slack_task_with_no_due_is_due_today_only_in_today() {
        for empty in ["", "   "] {
            assert_eq!(
                body("a", "", empty, None, true).unwrap()["due_string"],
                "today"
            );
            assert!(body("a", "", empty, Some("P1"), false)
                .unwrap()
                .get("due_string")
                .is_none());
        }
    }

    #[test]
    fn a_slack_task_goes_to_the_given_project() {
        assert_eq!(
            body("a", "", "", Some("P1"), false).unwrap()["project_id"],
            "P1"
        );
        assert!(body("a", "", "", None, false)
            .unwrap()
            .get("project_id")
            .is_none());
    }

    #[test]
    fn a_slack_task_without_a_name_is_refused() {
        for empty in ["", "  ", "\n"] {
            assert!(body(empty, "x", "", None, false).is_err(), "{empty:?}");
        }
    }

    #[test]
    fn a_slack_task_name_is_trimmed_and_cut_at_the_limit() {
        let long = "あ".repeat(CONTENT_LIMIT + 10);
        let cut = body(&format!(" {long} "), "", "", None, false).unwrap();
        assert_eq!(
            cut["content"].as_str().unwrap().chars().count(),
            CONTENT_LIMIT
        );
        assert_eq!(body(" a ", "", "", None, false).unwrap()["content"], "a");
    }

    fn listed() -> Vec<(String, String)> {
        vec![("P1".into(), "仕事".into()), ("P2".into(), "家".into())]
    }

    fn draft_of(content: &str, due: Option<&str>, project: Option<&str>) -> TaskDraft {
        TaskDraft {
            content: content.to_owned(),
            due: due.map(str::to_owned),
            project_id: project.map(str::to_owned),
            ..TaskDraft::default()
        }
    }

    fn task_body(content: &str, due: Option<&str>, project: Option<&str>) -> Result<Value, String> {
        proposal_task_body(&draft_of(content, due, project), &listed())
    }

    fn extras_body(extras: TaskDraft) -> Result<Value, String> {
        proposal_task_body(
            &TaskDraft {
                content: "a".into(),
                ..extras
            },
            &listed(),
        )
    }

    #[test]
    fn a_proposed_task_carries_its_description_priority_and_labels() {
        // Priority is the numbering of the apps, so 1 (the most urgent) goes to the API as 4.
        assert_eq!(
            extras_body(TaskDraft {
                description: Some("  本文\n二行目 ".into()),
                priority: Some(1),
                labels: vec![" 仕事 ".into(), "急ぎ".into()],
                ..TaskDraft::default()
            }),
            Ok(json!({
                "content": "a",
                "description": "本文\n二行目",
                "priority": 4,
                "labels": ["仕事", "急ぎ"],
            }))
        );
        assert_eq!(
            extras_body(TaskDraft {
                priority: Some(4),
                ..TaskDraft::default()
            })
            .unwrap()["priority"],
            1
        );
        // What is left out, or blank, is not sent.
        assert_eq!(
            extras_body(TaskDraft {
                description: Some(" \n".into()),
                ..TaskDraft::default()
            }),
            Ok(json!({ "content": "a" }))
        );
    }

    #[test]
    fn a_priority_outside_one_to_four_is_refused() {
        for priority in [0, 5, 255] {
            assert_eq!(
                extras_body(TaskDraft {
                    priority: Some(priority),
                    ..TaskDraft::default()
                }),
                Err("優先度は 1〜4 で指定してください".into()),
                "{priority}"
            );
        }
    }

    #[test]
    fn a_description_past_the_limit_is_refused_and_the_limit_is_kept() {
        let with = |d: String| {
            extras_body(TaskDraft {
                description: Some(d),
                ..TaskDraft::default()
            })
        };
        assert_eq!(
            with("あ".repeat(DESCRIPTION_LIMIT + 1)),
            Err(format!("説明が長すぎます（{DESCRIPTION_LIMIT} 文字まで）"))
        );
        let edge = "あ".repeat(DESCRIPTION_LIMIT);
        assert_eq!(with(edge.clone()).unwrap()["description"], edge);
    }

    #[test]
    fn labels_that_break_the_limits_are_refused_and_the_limits_are_kept() {
        let with = |labels: Vec<String>| {
            extras_body(TaskDraft {
                labels,
                ..TaskDraft::default()
            })
        };
        let many = |n: usize| (0..n).map(|i| format!("l{i}")).collect::<Vec<_>>();
        assert_eq!(
            with(many(LABELS_MAX)).unwrap()["labels"],
            json!(many(LABELS_MAX))
        );
        assert_eq!(
            with(many(LABELS_MAX + 1)),
            Err(format!("ラベルは {LABELS_MAX} 件までです"))
        );
        for empty in ["", "  "] {
            assert_eq!(
                with(vec!["a".into(), empty.into()]),
                Err("ラベルの名前を入力してください".into()),
                "{empty:?}"
            );
        }
        let edge = "あ".repeat(LABEL_LIMIT);
        assert_eq!(with(vec![edge.clone()]).unwrap()["labels"], json!([edge]));
        assert_eq!(
            with(vec!["あ".repeat(LABEL_LIMIT + 1)]),
            Err(format!("ラベルの名前は {LABEL_LIMIT} 文字までです"))
        );
        for bad in ["a\nb", "a\u{7}", "\u{0}a"] {
            assert_eq!(
                with(vec![bad.into()]),
                Err("ラベルの名前に制御文字は使えません".into()),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_proposed_task_is_made_as_given() {
        assert_eq!(
            task_body(" 見積もりを送る ", Some("2026-11-15 09:30"), Some("P2")),
            Ok(json!({
                "content": "見積もりを送る",
                "due_string": "2026-11-15 09:30",
                "project_id": "P2",
            }))
        );
        assert_eq!(
            task_body("a", Some(" 2026-11-15 "), None),
            Ok(json!({ "content": "a", "due_string": "2026-11-15" }))
        );
    }

    #[test]
    fn a_proposed_task_without_a_date_or_project_sends_only_its_name() {
        let only = Ok(json!({ "content": "a" }));
        assert_eq!(task_body("a", None, None), only);
        assert_eq!(task_body("a", Some("  "), Some("")), only);
    }

    #[test]
    fn a_date_word_in_the_name_is_left_in_the_name() {
        // Todoist reads `due_string` only; Quick Add would take "明日" out of the name and make it the date.
        let body = task_body("明日 15時 に会議 every day", None, None).unwrap();
        assert_eq!(body["content"], "明日 15時 に会議 every day");
        assert!(body.get("due_string").is_none());
    }

    #[test]
    fn a_proposed_task_without_a_name_is_refused() {
        for empty in ["", "  ", "\n"] {
            assert_eq!(
                task_body(empty, None, None),
                Err("タスクの名前を入力してください".into()),
                "{empty:?}"
            );
        }
    }

    #[test]
    fn a_proposed_task_name_past_the_limit_is_refused_and_the_limit_is_kept() {
        let long = "あ".repeat(CONTENT_LIMIT + 1);
        assert_eq!(
            task_body(&format!(" {long} "), None, None),
            Err(format!(
                "タスクの名前が長すぎます（{CONTENT_LIMIT} 文字まで）"
            ))
        );
        let edge = "あ".repeat(CONTENT_LIMIT);
        assert_eq!(task_body(&edge, None, None).unwrap()["content"], edge);
    }

    #[test]
    fn a_proposed_task_date_must_be_a_plain_date_or_date_and_time() {
        for due in [
            "tomorrow",
            "every day",
            "2026-11-01T15:00",
            "2026-13-01",
            "2026-11-01 25:00",
            "2026-1-5",
        ] {
            assert_eq!(
                task_body("a", Some(due), None),
                Err("日付は YYYY-MM-DD か YYYY-MM-DD HH:MM の形で指定してください".into()),
                "{due}"
            );
        }
    }

    #[test]
    fn a_proposed_task_project_must_be_one_of_the_list() {
        for project in ["P9", "仕事", "p1"] {
            assert_eq!(
                task_body("a", None, Some(project)),
                Err("プロジェクトが見つかりません".into()),
                "{project}"
            );
        }
        assert_eq!(
            task_body("a", None, Some(" P1 ")).unwrap()["project_id"],
            "P1"
        );
        assert_eq!(
            proposal_task_body(&draft_of("a", None, Some("P1")), &[]),
            Err("プロジェクトが見つかりません".into())
        );
    }

    #[test]
    fn a_summary_keeps_only_a_date_or_a_date_and_time_as_due() {
        for due in ["2026-11-01", "2026-11-01 15:00"] {
            assert_eq!(with_plain_due(summary(Some(due))).due.as_deref(), Some(due));
        }
        for due in [
            "every day",
            "tomorrow",
            "2026-11-01T15:00",
            "2026-13-01",
            "2026-11-01 25:00",
            "2026-1-5",
            "",
        ] {
            assert_eq!(with_plain_due(summary(Some(due))).due, None, "{due}");
        }
        assert_eq!(with_plain_due(summary(None)).due, None);
    }

    fn api_comment(id: &str, uid: Option<&str>, at: Option<&str>) -> ApiComment {
        ApiComment {
            id: id.into(),
            posted_uid: uid.map(str::to_owned),
            content: format!("body {id}"),
            file_attachment: None,
            is_deleted: false,
            posted_at: at.map(str::to_owned),
        }
    }

    fn comment_ids(comments: &[ApiComment]) -> Vec<&str> {
        comments.iter().map(|c| c.id.as_str()).collect()
    }

    #[test]
    fn comments_drop_the_deleted_ones_and_come_oldest_first() {
        let mut gone = api_comment("c0", Some("1"), Some("2026-11-01T00:00:00Z"));
        gone.is_deleted = true;
        let live = live_comments(vec![
            api_comment("c3", Some("1"), Some("2026-11-03T10:00:00.123456Z")),
            gone,
            api_comment("c1", Some("1"), Some("2026-11-01T09:00:00Z")),
            api_comment("c2", Some("1"), Some("2026-11-02T23:30:00+09:00")),
            api_comment("c9", Some("1"), None),
        ]);
        assert_eq!(comment_ids(&live), ["c9", "c1", "c2", "c3"]);
    }

    #[test]
    fn comments_keep_their_order_when_posted_at_the_same_time() {
        let at = Some("2026-11-01T09:00:00Z");
        let live = live_comments(vec![
            api_comment("b", Some("1"), at),
            api_comment("a", Some("1"), at),
        ]);
        assert_eq!(comment_ids(&live), ["b", "a"]);
    }

    #[test]
    fn a_file_keeps_only_an_https_address_and_falls_back_on_a_name() {
        let file = |v: Value| file_of(&v);
        assert_eq!(
            file(json!({"file_name": "a.pdf", "file_url": "https://files.todoist.com/a.pdf"})),
            Some(CommentFile {
                file_name: "a.pdf".into(),
                file_url: Some("https://files.todoist.com/a.pdf".into()),
            })
        );
        for url in [
            "http://files.todoist.com/a.pdf",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "HTTPS://example.com/",
        ] {
            let kept = file(json!({"file_name": "a.pdf", "file_url": url})).unwrap();
            assert_eq!(kept.file_url, None, "{url}");
            assert_eq!(kept.file_name, "a.pdf");
        }
        let unnamed = file(json!({"file_url": "https://files.todoist.com/a.pdf"})).unwrap();
        assert_eq!(unnamed.file_name, UNNAMED_FILE);
        assert!(unnamed.file_url.is_some());
        let blank = file(json!({"file_name": "  ", "file_url": "https://example.com/x"})).unwrap();
        assert_eq!(blank.file_name, UNNAMED_FILE);
        assert_eq!(file(json!({})), None);
        assert_eq!(file(json!(null)), None);
        assert_eq!(file(json!("a.pdf")), None);
    }

    #[test]
    fn collaborators_are_needed_only_when_someone_else_wrote_a_comment() {
        let mine = [
            api_comment("a", Some("7"), None),
            api_comment("b", Some("7"), None),
        ];
        assert!(!needs_collaborators(&mine, Some("7")));
        assert!(!needs_collaborators(&[], Some("7")));
        let others = [
            api_comment("a", Some("7"), None),
            api_comment("b", Some("8"), None),
        ];
        assert!(needs_collaborators(&others, Some("7")));
        assert!(needs_collaborators(&mine, None));
        assert!(!needs_collaborators(&[api_comment("a", None, None)], None));
    }

    #[test]
    fn authors_are_named_by_the_user_then_the_collaborators_and_the_rest_are_unknown() {
        let names = author_names(
            Some(ApiUser {
                id: "7".into(),
                full_name: "Me Example".into(),
            }),
            vec![
                ApiCollaborator {
                    id: "7".into(),
                    name: "Me Old".into(),
                },
                ApiCollaborator {
                    id: "8".into(),
                    name: "Bob Example".into(),
                },
                ApiCollaborator {
                    id: "9".into(),
                    name: " ".into(),
                },
            ],
        );
        let author =
            |uid: Option<&str>| comment_of(&jst(), &api_comment("c", uid, None), &names).author;
        assert_eq!(author(Some("7")), "Me Example");
        assert_eq!(author(Some("8")), "Bob Example");
        assert_eq!(author(Some("9")), UNKNOWN_AUTHOR);
        assert_eq!(author(Some("10")), UNKNOWN_AUTHOR);
        assert_eq!(author(None), UNKNOWN_AUTHOR);
        assert!(author_names(None, vec![]).is_empty());
    }

    #[test]
    fn a_comment_carries_its_local_time_text_and_file() {
        let mut c = api_comment("c1", Some("7"), Some("2026-11-02T20:30:00.5Z"));
        c.file_attachment =
            Some(json!({"file_name": "a.pdf", "file_url": "https://example.com/a.pdf"}));
        let got = comment_of(&jst(), &c, &HashMap::new());
        assert_eq!(
            got.posted,
            Some(Posted {
                date: "2026-11-03".into(),
                time: Some("05:30".into()),
            })
        );
        assert_eq!(got.content, "body c1");
        assert_eq!(got.attachment.unwrap().file_name, "a.pdf");
        let none = comment_of(&jst(), &api_comment("c2", None, None), &HashMap::new());
        assert_eq!((none.posted, none.attachment), (None, None));
        let bad = comment_of(
            &jst(),
            &api_comment("c3", None, Some("soon")),
            &HashMap::new(),
        );
        assert_eq!(bad.posted, None);
    }

    #[test]
    fn a_comment_answer_is_read_with_its_unknown_fields_and_a_null_file() {
        let c: ApiComment = serde_json::from_value(json!({
            "id": "c1", "posted_uid": "7", "content": "hi", "file_attachment": null,
            "uids_to_notify": [], "is_deleted": false, "posted_at": "2026-11-02T10:00:00Z", "reactions": null,
        }))
        .unwrap();
        assert_eq!(c.file_attachment, None);
        let sparse: ApiComment = serde_json::from_value(json!({"id": "c2"})).unwrap();
        assert_eq!((sparse.content.as_str(), sparse.is_deleted), ("", false));
    }

    #[test]
    fn a_comment_body_trims_the_text_and_sends_the_task() {
        let file = json!({"file_name": "a.pdf", "file_url": "https://example.com/a.pdf"});
        assert_eq!(
            comment_body("k1", "  hello \n", None).unwrap(),
            json!({"task_id": "k1", "content": "hello"})
        );
        assert_eq!(
            comment_body("k1", "see", Some(&file)).unwrap(),
            json!({"task_id": "k1", "content": "see", "attachment": file})
        );
    }

    #[test]
    fn a_comment_of_only_a_file_sends_the_files_name_as_its_text() {
        let file = json!({"file_name": "報告.pdf"});
        assert_eq!(
            comment_body("k1", " \n", Some(&file)).unwrap()["content"],
            "報告.pdf"
        );
        assert_eq!(
            comment_body("k1", "", Some(&json!({"file_name": " "}))).unwrap()["content"],
            UNNAMED_FILE
        );
        assert_eq!(
            comment_body("k1", "", Some(&json!({}))).unwrap()["content"],
            UNNAMED_FILE
        );
    }

    #[test]
    fn a_comment_body_refuses_blank_text_without_a_file_and_a_file_that_is_not_an_object() {
        assert!(comment_body("k1", "  \n", None).is_err());
        for bad in [json!("a.pdf"), json!(["a"]), json!(null), json!(3)] {
            assert_eq!(
                comment_body("k1", "text", Some(&bad)),
                Err("添付ファイルが不正です".to_owned())
            );
        }
    }

    #[test]
    fn a_comment_body_refuses_text_over_the_limit_counted_in_characters() {
        let at_limit = "あ".repeat(COMMENT_LIMIT);
        assert!(comment_body("k1", &at_limit, None).is_ok());
        assert!(comment_body("k1", &format!(" {at_limit} "), None).is_ok());
        let over = comment_body("k1", &format!("{at_limit}あ"), None);
        assert!(over.unwrap_err().contains("15000"));
    }

    #[test]
    fn an_update_comment_body_trims_and_checks_blank_and_limit() {
        assert_eq!(
            update_comment_body("  直した文章 \n").unwrap(),
            json!({"content": "直した文章"})
        );
        assert_eq!(
            update_comment_body("  \n"),
            Err("コメントを入力してください".to_owned())
        );
        let at_limit = "あ".repeat(COMMENT_LIMIT);
        assert!(update_comment_body(&at_limit).is_ok());
        assert!(update_comment_body(&format!(" {at_limit} ")).is_ok());
        let over = update_comment_body(&format!("{at_limit}あ"));
        assert!(over.unwrap_err().contains("15000"));
    }

    #[test]
    fn an_add_project_body_trims_the_name_and_sends_the_parent_only_when_given() {
        assert_eq!(
            add_project_body("  買い物 \n", None).unwrap(),
            json!({"name": "買い物"})
        );
        assert_eq!(
            add_project_body("買い物", Some("p1")).unwrap(),
            json!({"name": "買い物", "parent_id": "p1"})
        );
    }

    #[test]
    fn an_add_project_body_refuses_a_blank_name_and_a_bad_parent_id() {
        assert_eq!(
            add_project_body(" \n ", None),
            Err("プロジェクト名を入力してください".to_owned())
        );
        assert!(add_project_body("買い物", Some("a/b")).is_err());
        assert!(add_project_body("買い物", Some("")).is_err());
    }

    #[test]
    fn a_created_project_takes_its_color_and_parent_from_the_reply() {
        let top = created_project(
            json!({"id": "p1", "name": "買い物", "color": "berry_red", "parent_id": null, "inbox_project": false}),
            TodoProvider::Todoist,
        )
        .unwrap();
        assert_eq!(top.id, "p1");
        assert_eq!(top.name, "買い物");
        assert_eq!(top.color, color_hex("berry_red"));
        assert!(!top.inbox);
        assert_eq!((top.parent_id, top.depth), (None, 0));
        assert_eq!(top.url, "https://app.todoist.com/app/project/p1");
        let sub = created_project(
            json!({"id": "p2", "name": "食品", "color": "unknown", "parent_id": "p1"}),
            TodoProvider::Custom,
        )
        .unwrap();
        assert_eq!(sub.color, DEFAULT_COLOR);
        assert_eq!((sub.parent_id.as_deref(), sub.depth), (Some("p1"), 1));
        assert_eq!(sub.url, "");
        assert!(created_project(json!({"name": "id がない"}), TodoProvider::Todoist).is_err());
    }

    #[tokio::test]
    async fn adding_a_project_posts_json_to_projects_and_reads_the_created_project() {
        let created =
            json!({"id": "p9", "name": "買い物", "color": "berry_red", "parent_id": "p1"})
                .to_string();
        let (api_url, seen) = serve_api(vec![http_response("200 OK", &created)]).await;
        let body = add_project_body("  買い物 ", Some("p1")).unwrap();
        let reply = send_json_at(
            &reqwest::Client::new(),
            &api_url,
            "tok123",
            "todoist_add_project",
            Method::POST,
            "/projects",
            Some(body),
        )
        .await
        .unwrap()
        .unwrap();
        let project = created_project(reply, TodoProvider::Todoist).unwrap();
        assert_eq!(
            (
                project.id.as_str(),
                project.parent_id.as_deref(),
                project.url.as_str()
            ),
            ("p9", Some("p1"), "https://app.todoist.com/app/project/p9")
        );
        let requests = seen.await.unwrap();
        assert!(requests[0].starts_with("POST /api/v1/projects "));
        assert!(requests[0].ends_with(r#"{"name":"買い物","parent_id":"p1"}"#));
    }

    #[test]
    fn update_project_body_trims_and_refuses_blank_and_invalid_id() {
        assert_eq!(
            update_project_body("  仕事  ").unwrap(),
            json!({"name": "仕事"})
        );
        assert_eq!(
            update_project_body("   ").unwrap_err(),
            "プロジェクト名を入力してください"
        );
        assert_eq!(
            update_project_body("").unwrap_err(),
            "プロジェクト名を入力してください"
        );
        assert_eq!(project_api_url("p1", None).unwrap(), "/projects/p1");
        assert!(project_api_url("p1/bad", None).is_err());
        assert!(project_api_url("", None).is_err());
    }

    #[tokio::test]
    async fn update_project_posts_json_to_projects_id() {
        let updated = json!({"id": "p1", "name": "仕事"}).to_string();
        let (api_url, seen) = serve_api(vec![http_response("200 OK", &updated)]).await;
        let url = project_api_url("p1", None).unwrap();
        let body = update_project_body("  仕事 ").unwrap();
        let reply = send_json_at(
            &reqwest::Client::new(),
            &api_url,
            "tok123",
            "todoist_update_project",
            Method::POST,
            &url,
            Some(body),
        )
        .await
        .unwrap();
        assert!(reply.is_some());
        let requests = seen.await.unwrap();
        assert!(requests[0].starts_with("POST /api/v1/projects/p1 "));
        assert!(requests[0].ends_with(r#"{"name":"仕事"}"#));
    }

    async fn serve_api(answers: Vec<String>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let seen = tokio::spawn(async move {
            let mut requests = Vec::new();
            for answer in answers {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buf = [0u8; 1024];
                loop {
                    if let Some(sep) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&request[..sep]).to_ascii_lowercase();
                        let wanted = head
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .and_then(|n| n.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if request.len() - (sep + 4) >= wanted {
                            break;
                        }
                    }
                    let n = socket.read(&mut buf).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..n]);
                }
                socket.write_all(answer.as_bytes()).await.unwrap();
                socket.shutdown().await.unwrap();
                requests.push(String::from_utf8(request).unwrap());
            }
            requests
        });
        (base, seen)
    }

    fn http_response(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[tokio::test]
    async fn updating_a_comment_posts_json_and_reads_the_updated_comment() {
        let updated = json!({
            "id": "c1",
            "posted_uid": "7",
            "content": "直した文章",
            "posted_at": "2026-11-02T20:30:00Z",
            "file_attachment": {"file_name": "a.pdf", "file_url": "https://example.com/a.pdf"}
        })
        .to_string();
        let user = json!({"id": "7", "full_name": "佐藤"}).to_string();
        let (api_url, seen) = serve_api(vec![
            http_response("200 OK", &updated),
            http_response("200 OK", &user),
        ])
        .await;
        let url = comment_api_url("c1").unwrap();
        let body = update_comment_body("  直した文章 \n").unwrap();
        let got = update_comment(
            &reqwest::Client::new(),
            &api_url,
            "tok123",
            "todoist_update_comment",
            &jst(),
            &url,
            body,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(
            got,
            Comment {
                id: "c1".into(),
                author: "佐藤".into(),
                posted: Some(Posted {
                    date: "2026-11-03".into(),
                    time: Some("05:30".into()),
                }),
                content: "直した文章".into(),
                attachment: Some(CommentFile {
                    file_name: "a.pdf".into(),
                    file_url: Some("https://example.com/a.pdf".into()),
                }),
            }
        );

        let requests = seen.await.unwrap();
        assert_eq!(requests.len(), 2);
        let (head, raw_body) = requests[0].split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("POST /api/v1/comments/c1 HTTP/1.1\r\n"));
        let lower = head.to_ascii_lowercase();
        assert!(lower.contains("authorization: bearer tok123\r\n"));
        assert!(lower.contains("content-type: application/json\r\n"));
        assert_eq!(
            serde_json::from_str::<Value>(raw_body).unwrap(),
            json!({"content": "直した文章"})
        );
        assert!(requests[1].starts_with("GET /api/v1/user HTTP/1.1\r\n"));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("authorization: bearer tok123\r\n"));
    }

    #[tokio::test]
    async fn updating_a_comment_returns_none_on_401_and_errors_on_failure_or_bad_body() {
        let http = reqwest::Client::new();
        let url = comment_api_url("c1").unwrap();

        let (api_url, seen) = serve_api(vec![http_response("401 Unauthorized", "")]).await;
        let res = update_comment(
            &http,
            &api_url,
            "bad",
            "todoist_update_comment",
            &jst(),
            &url,
            update_comment_body("hi").unwrap(),
        )
        .await;
        assert_eq!(res, Ok(None));
        assert_eq!(seen.await.unwrap().len(), 1);

        let (api_url, seen) = serve_api(vec![http_response("403 Forbidden", "denied")]).await;
        let err = update_comment(
            &http,
            &api_url,
            "tok",
            "todoist_update_comment",
            &jst(),
            &url,
            update_comment_body("hi").unwrap(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("403") && err.contains("denied"));
        assert_eq!(seen.await.unwrap().len(), 1);

        let (api_url, seen) = serve_api(vec![http_response("200 OK", "{}")]).await;
        let err = update_comment(
            &http,
            &api_url,
            "tok",
            "todoist_update_comment",
            &jst(),
            &url,
            update_comment_body("hi").unwrap(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("Todoist の応答を読めません"));
        assert_eq!(seen.await.unwrap().len(), 1);

        let updated = json!({"id": "c1", "posted_uid": "7", "content": "hi"}).to_string();
        let (api_url, seen) = serve_api(vec![
            http_response("200 OK", &updated),
            http_response("500 Internal Server Error", "oops"),
        ])
        .await;
        let got = update_comment(
            &http,
            &api_url,
            "tok",
            "todoist_update_comment",
            &jst(),
            &url,
            update_comment_body("hi").unwrap(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(got.author, UNKNOWN_AUTHOR);
        assert_eq!(got.content, "hi");
        assert_eq!(seen.await.unwrap().len(), 2);
    }

    #[test]
    fn an_upload_needs_raw_bytes_and_a_name_that_is_decoded() {
        let raw = tauri::ipc::InvokeBody::Raw(vec![1, 2, 3]);
        assert_eq!(
            upload_parts(Some("%E5%A0%B1%E5%91%8A%20a.pdf"), &raw).unwrap(),
            ("報告 a.pdf".to_owned(), &[1u8, 2, 3][..])
        );
        assert_eq!(upload_parts(Some("a%2Bb.txt"), &raw).unwrap().0, "a+b.txt");
        for name in [None, Some(""), Some("%20%20")] {
            assert_eq!(
                upload_parts(name, &raw),
                Err("ファイル名がありません".to_owned())
            );
        }
        let json = tauri::ipc::InvokeBody::Json(json!([1, 2, 3]));
        assert_eq!(
            upload_parts(Some("a.txt"), &json),
            Err("ファイルを読めません".to_owned())
        );
        // An empty file is Todoist's to refuse.
        let empty = tauri::ipc::InvokeBody::Raw(vec![]);
        assert!(upload_parts(Some("a.txt"), &empty).unwrap().1.is_empty());
    }

    // The checks of `add_task` come before any request, so a client that reaches nothing shows that a refusal is made by the same check as the command's.
    #[tokio::test]
    async fn adding_a_task_refuses_the_values_before_any_request() {
        let http = reqwest::Client::new();
        let add = |content: &str, due: Option<&str>, project: Option<&str>| {
            let http = http.clone();
            let draft = draft_of(content, due, project);
            async move { add_task(&http, API_URL, "t", "todoist_add_task", &draft, &listed()).await }
        };
        assert_eq!(
            add("  ", None, None).await,
            Err("タスクの名前を入力してください".into())
        );
        assert_eq!(
            add(&"あ".repeat(CONTENT_LIMIT + 1), None, None).await,
            Err(format!(
                "タスクの名前が長すぎます（{CONTENT_LIMIT} 文字まで）"
            ))
        );
        assert_eq!(
            add("a", Some("tomorrow"), None).await,
            Err("日付は YYYY-MM-DD か YYYY-MM-DD HH:MM の形で指定してください".into())
        );
        assert_eq!(
            add("a", None, Some("P9")).await,
            Err("プロジェクトが見つかりません".into())
        );
    }

    fn two_projects_todo() -> Todo {
        build_todo(
            vec![
                project("P1", "仕事", "berry_red", false, 2),
                child("P1", "P3", 1),
                project("P0", "Inbox", "charcoal", true, 0),
            ],
            vec![],
            vec![
                task(
                    json!({"id": "k1", "project_id": "P1", "content": "請求書を送る", "description": "メモ", "priority": 4, "labels": ["a"], "due": {"date": "2026-10-30", "string": "明日"}}),
                ),
                task(
                    json!({"id": "k2", "project_id": "P1", "parent_id": "k1", "content": "下書き"}),
                ),
            ],
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        )
    }

    #[test]
    fn the_projects_to_check_against_are_the_ids_and_names_in_tree_order() {
        assert_eq!(
            listed_projects(&two_projects_todo()),
            [
                ("P0".to_owned(), "Inbox".to_owned()),
                ("P1".to_owned(), "仕事".to_owned()),
                ("P3".to_owned(), "P3".to_owned()),
            ]
        );
    }

    #[test]
    fn the_projects_answer_has_the_tree_and_the_inbox() {
        let answer = projects_answer(&two_projects_todo());
        let names: Vec<_> = answer
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                (
                    p["id"].as_str().unwrap(),
                    p["inbox"].as_bool().unwrap(),
                    p["depth"].as_u64().unwrap(),
                )
            })
            .collect();
        assert_eq!(names, [("P0", true, 0), ("P1", false, 0), ("P3", false, 1)]);
        assert_eq!(answer[1]["name"], "仕事");
        assert_eq!(answer[2]["parentId"], "P1");
    }

    #[test]
    fn the_tasks_answer_has_the_fields_claude_needs_and_a_subtask_names_its_parent() {
        let answer = tasks_answer(&two_projects_todo());
        let tasks = answer.as_array().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(
            tasks[0],
            json!({
                "id": "k1",
                "content": "請求書を送る",
                "description": "メモ",
                "projectId": "P1",
                "parentId": null,
                "priority": 1,
                "due": {"date": "2026-10-30", "time": null, "string": "明日", "recurring": false},
                "labels": ["a"],
                "reminders": [],
            })
        );
        assert_eq!(tasks[1]["id"], "k2");
        assert_eq!(tasks[1]["parentId"], "k1");
        assert_eq!(tasks[1]["due"], Value::Null);
    }

    fn search_todo_of(tasks: Vec<ApiTask>) -> Todo {
        build_todo(
            vec![
                project("P1", "仕事", "charcoal", false, 0),
                project("P2", "Home", "charcoal", false, 1),
            ],
            vec![],
            tasks,
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
        )
    }

    fn span(start: u32, end: u32) -> HitSpan {
        HitSpan { start, end }
    }

    #[test]
    fn a_search_hits_the_name_the_description_and_the_labels_without_regard_to_capitals() {
        let todo = search_todo_of(vec![
            task(json!({"id": "a", "project_id": "P1", "content": "Pay the Invoice"})),
            task(
                json!({"id": "b", "project_id": "P2", "content": "x", "description": "the invoice is late"}),
            ),
            task(json!({"id": "c", "content": "y", "labels": ["urgent", "INVOICE-2"]})),
            task(json!({"id": "d", "content": "unrelated", "description": "none"})),
        ]);
        let hits = search_todo(&todo, "invoice");
        let ids: Vec<_> = hits.iter().map(|h| h.task_id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        assert_eq!(hits[0].name, [span(8, 15)]);
        assert_eq!(hits[0].description, []);
        assert_eq!(hits[1].name, []);
        assert_eq!(hits[1].description, [span(4, 11)]);
        assert_eq!(hits[2].labels, [vec![], vec![span(0, 7)]]);
    }

    #[test]
    fn a_search_names_the_project_of_each_hit() {
        let todo = search_todo_of(vec![
            task(json!({"id": "a", "project_id": "P1", "content": "請求書"})),
            task(json!({"id": "b", "project_id": "P2", "content": "請求書"})),
            task(json!({"id": "c", "project_id": "gone", "content": "請求書"})),
        ]);
        let projects: Vec<_> = search_todo(&todo, "請求")
            .into_iter()
            .map(|h| h.project)
            .collect();
        assert_eq!(projects, ["仕事", "Home", ""]);
    }

    #[test]
    fn a_search_needs_every_word_but_each_may_hit_in_another_field() {
        let todo = search_todo_of(vec![
            task(json!({"id": "a", "content": "請求書を送る", "description": "田中さん宛"})),
            task(json!({"id": "b", "content": "請求書を送る"})),
            task(json!({"id": "c", "content": "田中さんに電話", "labels": ["請求書"]})),
        ]);
        // The ideographic space splits the words too.
        for query in ["請求書 田中", "田中　請求書"] {
            let ids: Vec<_> = search_todo(&todo, query)
                .into_iter()
                .map(|h| h.task_id)
                .collect();
            assert_eq!(ids, ["a", "c"], "{query}");
        }
    }

    #[test]
    fn a_search_with_no_word_or_no_hit_finds_nothing() {
        let todo = search_todo_of(vec![task(json!({"id": "a", "content": "請求書"}))]);
        assert!(search_todo(&todo, "").is_empty());
        assert!(search_todo(&todo, " \u{3000}\t").is_empty());
        assert!(search_todo(&todo, "領収書").is_empty());
        assert!(search_todo(&search_todo_of(vec![]), "請求").is_empty());
    }

    #[test]
    fn spans_count_utf16_units_so_a_text_can_be_cut_by_them() {
        // The emoji is two units, so the hit starts at 3 although it is the third character.
        let todo = search_todo_of(vec![task(json!({"id": "a", "content": "😀 abc ABC"}))]);
        let hit = &search_todo(&todo, "abc")[0];
        assert_eq!(hit.name, [span(3, 6), span(7, 10)]);
        let units: Vec<u16> = todo.tasks[0].content.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[3..6]).unwrap(), "abc");
    }

    #[test]
    fn spans_of_words_that_overlap_or_touch_are_joined_and_the_repeats_are_apart() {
        let todo = search_todo_of(vec![task(json!({"id": "a", "content": "aaaa abcd"}))]);
        assert_eq!(search_todo(&todo, "aa")[0].name, [span(0, 4)]);
        assert_eq!(search_todo(&todo, "ab bc")[0].name, [span(5, 8)]);
        assert_eq!(search_todo(&todo, "ab cd")[0].name, [span(5, 9)]);
    }

    #[test]
    fn a_subtask_row_is_found_and_a_completed_one_is_not() {
        let todo = {
            let parent = task(json!({"id": "p", "content": "引っ越し"}));
            let sub = task(json!({"id": "s", "parent_id": "p", "content": "電気の手続き"}));
            let done = task(json!({"id": "d", "parent_id": "p", "content": "ガスの手続き"}));
            build_todo(
                vec![],
                vec![],
                vec![parent, sub],
                &[done],
                &[],
                date("2026-10-29"),
                &jst(),
            )
        };
        let hits = search_todo(&todo, "手続き");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].task_id, "s");
    }

    #[test]
    fn reminders_sync_full_incremental_and_unchanged() {
        let mut data = SyncData::default();
        let mut done = Vec::new();
        let full = sync_res(json!({
            "sync_token": "t1",
            "full_sync": true,
            "items": [{"id": "k1", "content": "task"}],
            "reminders": [
                {"id": "r1", "item_id": "k1", "type": "relative", "minute_offset": 30},
                {"id": "r2", "item_id": "k1", "type": "absolute", "due": {"date": "2026-11-05T15:00:00"}},
                {"id": "r3", "item_id": "k1", "type": "relative", "minute_offset": 10, "is_deleted": true},
            ],
        }));
        assert!(!full.is_unchanged());
        apply_sync(&mut data, &mut done, full);
        let ids: Vec<_> = data.reminders.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["r1", "r2"]);

        let empty = sync_res(json!({"sync_token": "t2", "full_sync": false}));
        assert!(empty.is_unchanged());

        let inc = sync_res(json!({
            "sync_token": "t3",
            "full_sync": false,
            "reminders": [
                {"id": "r1", "item_id": "k1", "type": "relative", "minute_offset": 60},
                {"id": "r2", "item_id": "k1", "type": "absolute", "is_deleted": true},
                {"id": "r4", "item_id": "k1", "type": "relative", "minute_offset": 0},
            ],
        }));
        assert!(!inc.is_unchanged());
        apply_sync(&mut data, &mut done, inc);
        let got: Vec<_> = data
            .reminders
            .iter()
            .map(|r| (r.id.as_str(), r.minute_offset))
            .collect();
        assert_eq!(got, [("r1", Some(60)), ("r4", Some(0))]);
    }

    #[test]
    fn build_todo_attaches_relative_and_absolute_reminders_and_skips_location() {
        let reminders: Vec<ApiReminder> = serde_json::from_value(json!([
            {"id": "r1", "item_id": "k1", "type": "relative", "minute_offset": 30},
            {"id": "r2", "item_id": "k1", "type": "absolute", "due": {"date": "2026-11-05T15:30:00"}},
            {"id": "r3", "item_id": "k1", "type": "location"},
            {"id": "r4", "item_id": "k2", "type": "absolute", "due": {"date": "2026-11-06"}},
        ]))
        .unwrap();
        let todo = build_todo(
            vec![],
            vec![],
            vec![
                task(json!({"id": "k1", "content": "A"})),
                task(json!({"id": "k2", "content": "B"})),
            ],
            &[],
            &reminders,
            date("2026-10-29"),
            &jst(),
        );
        assert_eq!(
            todo.tasks[0].reminders,
            vec![
                ReminderItem {
                    id: "r1".into(),
                    kind: "relative".into(),
                    minute_offset: Some(30),
                    due_date: None,
                    due_time: None,
                },
                ReminderItem {
                    id: "r2".into(),
                    kind: "absolute".into(),
                    minute_offset: None,
                    due_date: Some("2026-11-05".into()),
                    due_time: Some("15:30".into()),
                },
            ]
        );
        assert_eq!(
            todo.tasks[1].reminders,
            vec![ReminderItem {
                id: "r4".into(),
                kind: "absolute".into(),
                minute_offset: None,
                due_date: Some("2026-11-06".into()),
                due_time: None,
            }]
        );
    }

    #[test]
    fn old_cache_without_reminders_reads_as_empty() {
        let raw = json!({
            "fetched_at": "2026-10-29T00:00:00Z",
            "todo": {
                "projects": [],
                "tasks": [{
                    "id": "k1",
                    "content": "old",
                    "description": "",
                    "projectId": "p1",
                    "priority": 4,
                    "due": null,
                    "bucket": "none",
                    "subtasks": [],
                    "subDone": 0,
                    "subTotal": 0,
                    "mail": null,
                    "parent": null,
                }]
            }
        });
        let cached: CacheFile = serde_json::from_value(raw).unwrap();
        assert!(cached.todo.tasks[0].reminders.is_empty());
    }

    #[test]
    fn reminder_add_commands_builds_relative_and_absolute_payloads() {
        let rel = reminder_add_commands("k1", "relative", Some(30), None, "u1", "t1").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&rel).unwrap(),
            json!([{
                "type": "reminder_add",
                "temp_id": "t1",
                "uuid": "u1",
                "args": { "item_id": "k1", "type": "relative", "minute_offset": 30 },
            }])
        );

        let abs_dt = reminder_add_commands(
            "k1",
            "absolute",
            None,
            Some("2026-12-05T15:00:00"),
            "u2",
            "t2",
        )
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&abs_dt).unwrap(),
            json!([{
                "type": "reminder_add",
                "temp_id": "t2",
                "uuid": "u2",
                "args": { "item_id": "k1", "type": "absolute", "due": { "date": "2026-12-05T15:00:00" } },
            }])
        );

        let abs_hm =
            reminder_add_commands("k1", "absolute", None, Some("2026-12-05 09:30"), "u3", "t3")
                .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&abs_hm).unwrap()[0]["args"]["due"]["date"],
            "2026-12-05T09:30:00"
        );

        let abs_d =
            reminder_add_commands("k1", "absolute", None, Some("2026-12-05"), "u4", "t4").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&abs_d).unwrap()[0]["args"]["due"]["date"],
            "2026-12-05"
        );
    }

    #[test]
    fn reminder_commands_reject_invalid_ids_and_values() {
        for bad in ["", "../x", "a b"] {
            assert!(reminder_add_commands(bad, "relative", Some(10), None, "u", "t").is_err());
            assert!(reminder_delete_commands(bad, "u").is_err());
        }
        assert!(reminder_add_commands("k1", "location", Some(10), None, "u", "t").is_err());
        assert!(reminder_add_commands("k1", "relative", None, None, "u", "t").is_err());
        assert!(reminder_add_commands("k1", "relative", Some(-1), None, "u", "t").is_err());
        assert!(reminder_add_commands(
            "k1",
            "relative",
            Some(MAX_REMINDER_OFFSET + 1),
            None,
            "u",
            "t"
        )
        .is_err());
        assert!(reminder_add_commands("k1", "absolute", None, None, "u", "t").is_err());
        assert!(reminder_add_commands("k1", "absolute", None, Some(""), "u", "t").is_err());
        assert!(reminder_add_commands("k1", "absolute", None, Some("tomorrow"), "u", "t").is_err());
        assert!(
            reminder_add_commands("k1", "absolute", None, Some("2026-13-40"), "u", "t").is_err()
        );

        let del = reminder_delete_commands("r123", "u5").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&del).unwrap(),
            json!([{
                "type": "reminder_delete",
                "uuid": "u5",
                "args": { "id": "r123" },
            }])
        );
    }

    #[test]
    fn custom_endpoint_validation_accepts_https_and_loopback_http_and_strips_trailing_slash() {
        assert_eq!(
            validate_custom_endpoint("  https://example.com/api/v1/  ").unwrap(),
            "https://example.com/api/v1"
        );
        assert_eq!(
            validate_custom_endpoint("https://example.com/").unwrap(),
            "https://example.com"
        );
        assert_eq!(
            validate_custom_endpoint("https://example.com").unwrap(),
            "https://example.com"
        );
        assert_eq!(
            validate_custom_endpoint("https://example.com/api/v1///").unwrap(),
            "https://example.com/api/v1"
        );
        assert_eq!(
            validate_custom_endpoint("http://localhost:8080/api/v1/").unwrap(),
            "http://localhost:8080/api/v1"
        );
        assert_eq!(
            validate_custom_endpoint("http://LOCALHOST/").unwrap(),
            "http://localhost"
        );
        assert_eq!(
            validate_custom_endpoint("http://127.0.0.1:3000/v1/").unwrap(),
            "http://127.0.0.1:3000/v1"
        );
        assert_eq!(
            validate_custom_endpoint("http://[::1]:3000/v1/").unwrap(),
            "http://[::1]:3000/v1"
        );
    }

    #[test]
    fn custom_endpoint_validation_rejects_invalid_urls() {
        for bad in [
            "",
            "   ",
            "not-a-url",
            "http://example.com/api/v1",
            "http://192.168.1.10/api/v1",
            "ftp://example.com/api/v1",
            "file:///tmp/todo",
            "javascript:alert(1)",
            "https://user:pass@example.com/api/v1",
            "https://user@example.com/api/v1",
            "https://example.com/api/v1?foo=bar",
            "https://example.com/api/v1?",
            "https://example.com/api/v1#frag",
            "https://example.com/api/v1#",
        ] {
            assert!(
                validate_custom_endpoint(bad).is_err(),
                "expected rejection for {bad:?}"
            );
        }
    }

    #[test]
    fn todo_settings_round_trip_and_fallback_on_missing_or_corrupt() {
        let dir = temp_dir("settings-roundtrip");
        // Missing file falls back to Todoist + None.
        assert_eq!(load_settings(&dir), TodoSettings::default());

        let saved = TodoSettings {
            provider: TodoProvider::Custom,
            custom_endpoint: Some("https://todo.example.com/api/v1".into()),
        };
        save_settings(&dir, &saved).unwrap();
        assert_eq!(load_settings(&dir), saved);

        // Corrupt JSON falls back to default.
        std::fs::write(dir.join(SETTINGS_FILE), "{not json").unwrap();
        assert_eq!(load_settings(&dir), TodoSettings::default());

        // Unknown provider falls back to default.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"provider":"unknown","customEndpoint":"https://todo.example.com"}"#,
        )
        .unwrap();
        assert_eq!(load_settings(&dir), TodoSettings::default());

        // Invalid customEndpoint falls back to default.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"provider":"custom","customEndpoint":"http://example.com/insecure"}"#,
        )
        .unwrap();
        assert_eq!(load_settings(&dir), TodoSettings::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_provider_omits_task_web_url_and_refuses_open() {
        let dir = temp_dir("open-url");
        let built_todoist = build_todo_for(
            vec![project("p1", "仕事", "berry_red", false, 1)],
            vec![],
            vec![task(json!({"id": "t1", "content": "A"}))],
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
            TodoProvider::Todoist,
        );
        assert_eq!(
            built_todoist.tasks[0].url,
            "https://app.todoist.com/app/task/t1"
        );
        assert_eq!(
            built_todoist.projects[0].url,
            "https://app.todoist.com/app/project/p1"
        );

        let built_custom = build_todo_for(
            vec![project("p1", "仕事", "berry_red", false, 1)],
            vec![],
            vec![task(json!({"id": "t1", "content": "A"}))],
            &[],
            &[],
            date("2026-10-29"),
            &jst(),
            TodoProvider::Custom,
        );
        assert_eq!(built_custom.tasks[0].url, "");
        assert_eq!(built_custom.projects[0].url, "");

        assert_eq!(
            open_task_url(&dir, "t1").unwrap(),
            "https://app.todoist.com/app/task/t1"
        );
        save_settings(
            &dir,
            &TodoSettings {
                provider: TodoProvider::Custom,
                custom_endpoint: Some("https://todo.example.com".into()),
            },
        )
        .unwrap();
        assert!(open_task_url(&dir, "t1").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn seed_sync_state(state: &TodoistState, dir: &Path) {
        let sample = todo(vec![task(json!({"id": "k1", "content": "seeded"}))], vec![]);
        save_cache(dir, &sample, "2026-10-29T00:00:00Z").unwrap();
        *state.cache.lock().unwrap() = Some(CacheFile {
            fetched_at: "2026-10-29T00:00:00Z".into(),
            todo: sample.clone(),
        });
        *state.done.lock().unwrap() = Arc::new(vec![task(json!({"id": "d1", "content": "done"}))]);
        *state.projects.lock().unwrap() = Arc::new(vec![("p1".into(), "Work".into())]);
        let mut sync = state.sync.lock().await;
        sync.sync_token = Some("st1".into());
        sync.tasks = vec![task(json!({"id": "k1", "content": "seeded"}))];
        *state.snapshot.lock().unwrap() = Some(Arc::new(sample));
    }

    #[tokio::test]
    async fn set_provider_preserves_endpoint_and_resets_sync_state_and_cache() {
        let dir = temp_dir("set-provider");
        let state = TodoistState::default();
        save_settings(
            &dir,
            &TodoSettings {
                provider: TodoProvider::Todoist,
                custom_endpoint: Some("https://todo.example.com/api/v1".into()),
            },
        )
        .unwrap();
        seed_sync_state(&state, &dir).await;

        let conn = state
            .set_provider_with(
                &dir,
                TodoProvider::Custom,
                || Ok(Some("t-tok".into())),
                || Ok(Some("c-tok".into())),
            )
            .await
            .unwrap();
        assert_eq!(
            conn,
            TodoConnectionState {
                provider: TodoProvider::Custom,
                todoist_connected: true,
                custom_connected: true,
                custom_endpoint: Some("https://todo.example.com/api/v1".into()),
            }
        );
        assert!(!dir.join(CACHE_FILE).exists());
        assert!(state.cache.lock().unwrap().is_none());
        assert!(state.done.lock().unwrap().is_empty());
        assert!(state.projects.lock().unwrap().is_empty());
        assert!(state.snapshot.lock().unwrap().is_none());
        assert!(state.sync.lock().await.sync_token.is_none());
        assert!(state.sync.lock().await.tasks.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn disconnect_inactive_provider_keeps_cache_and_sync_state_while_active_clears_them() {
        let dir = temp_dir("disconnect-provider");
        let state = TodoistState::default();
        save_settings(
            &dir,
            &TodoSettings {
                provider: TodoProvider::Todoist,
                custom_endpoint: Some("https://todo.example.com/api/v1".into()),
            },
        )
        .unwrap();
        {
            let mut tokens = state.tokens.lock().await;
            tokens.todoist = Some("t-tok".into());
            tokens.custom = Some("c-tok".into());
        }
        seed_sync_state(&state, &dir).await;

        // Disconnecting Custom while Todoist is active keeps cache and sync state intact.
        let conn = state
            .disconnect_provider_with(&dir, TodoProvider::Custom, |_| Ok(()), |_| Ok(None))
            .await
            .unwrap();
        assert_eq!(
            conn,
            TodoConnectionState {
                provider: TodoProvider::Todoist,
                todoist_connected: true,
                custom_connected: false,
                custom_endpoint: None,
            }
        );
        assert!(dir.join(CACHE_FILE).exists());
        assert!(state.cache.lock().unwrap().is_some());
        assert!(!state.done.lock().unwrap().is_empty());
        assert!(state.snapshot.lock().unwrap().is_some());
        assert_eq!(state.sync.lock().await.sync_token.as_deref(), Some("st1"));
        assert!(state.tokens.lock().await.custom.is_none());
        assert_eq!(state.tokens.lock().await.todoist.as_deref(), Some("t-tok"));

        // Disconnecting the active Todoist provider clears cache and sync state.
        let conn = state
            .disconnect_provider_with(&dir, TodoProvider::Todoist, |_| Ok(()), |_| Ok(None))
            .await
            .unwrap();
        assert_eq!(
            conn,
            TodoConnectionState {
                provider: TodoProvider::Todoist,
                todoist_connected: false,
                custom_connected: false,
                custom_endpoint: None,
            }
        );
        assert!(!dir.join(CACHE_FILE).exists());
        assert!(state.cache.lock().unwrap().is_none());
        assert!(state.done.lock().unwrap().is_empty());
        assert!(state.projects.lock().unwrap().is_empty());
        assert!(state.snapshot.lock().unwrap().is_none());
        assert!(state.sync.lock().await.sync_token.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn save_custom_resets_cache_only_when_custom_is_active() {
        let dir = temp_dir("save-custom");
        let state = TodoistState::default();
        seed_sync_state(&state, &dir).await;

        // Active provider is Todoist: saving custom endpoint/token preserves Todoist cache.
        let conn = state
            .save_custom_with(
                &dir,
                "https://todo.example.com/api/v1/",
                "custom-secret",
                |_| Ok(()),
                || Ok(Some("t-tok".into())),
            )
            .await
            .unwrap();
        assert_eq!(
            conn,
            TodoConnectionState {
                provider: TodoProvider::Todoist,
                todoist_connected: true,
                custom_connected: true,
                custom_endpoint: Some("https://todo.example.com/api/v1".into()),
            }
        );
        assert!(dir.join(CACHE_FILE).exists());
        assert!(state.snapshot.lock().unwrap().is_some());

        // Switch to Custom, re-seed cache, then save new custom settings: cache & sync state reset.
        save_settings(
            &dir,
            &TodoSettings {
                provider: TodoProvider::Custom,
                custom_endpoint: Some("https://todo.example.com/api/v1".into()),
            },
        )
        .unwrap();
        seed_sync_state(&state, &dir).await;
        let conn = state
            .save_custom_with(
                &dir,
                "http://127.0.0.1:8080/api/v1/",
                "custom-secret-2",
                |_| Ok(()),
                || Ok(Some("t-tok".into())),
            )
            .await
            .unwrap();
        assert_eq!(
            conn,
            TodoConnectionState {
                provider: TodoProvider::Custom,
                todoist_connected: true,
                custom_connected: true,
                custom_endpoint: Some("http://127.0.0.1:8080/api/v1".into()),
            }
        );
        assert!(!dir.join(CACHE_FILE).exists());
        assert!(state.snapshot.lock().unwrap().is_none());
        assert!(state.sync.lock().await.sync_token.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn custom_endpoint_serves_sync_and_add_task_requests() {
        let sync_body = json!({
            "sync_token": "custom-sync-1",
            "full_sync": true,
            "projects": [{"id": "p1", "name": "Custom Inbox", "color": "blue", "inbox_project": true, "child_order": 1}],
            "labels": [],
            "reminders": [],
            "items": [{"id": "t1", "project_id": "p1", "content": "Custom task", "priority": 4, "child_order": 1}]
        })
        .to_string();
        let created_body = json!({"id": "t2", "content": "Added task"}).to_string();
        let (api_url, seen) = serve_api(vec![
            http_response("200 OK", &sync_body),
            http_response("200 OK", &created_body),
        ])
        .await;
        let normalized = validate_custom_endpoint(&format!("{api_url}/")).unwrap();
        let http = reqwest::Client::new();

        let todo = read_with(
            &http,
            &normalized,
            "custom-tok",
            TodoProvider::Custom,
            "todoist_read",
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(todo.projects.len(), 1);
        assert_eq!(todo.projects[0].name, "Custom Inbox");
        assert_eq!(todo.tasks.len(), 1);
        assert_eq!(todo.tasks[0].content, "Custom task");
        assert_eq!(todo.tasks[0].url, "");

        let added = add_task(
            &http,
            &normalized,
            "custom-tok",
            "todoist_add_task",
            &draft_of("Added task", None, None),
            &[],
        )
        .await
        .unwrap();
        assert!(added.is_some());

        let requests = seen.await.unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].starts_with("POST /api/v1/sync HTTP/1.1\r\n"));
        assert!(requests[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer custom-tok\r\n"));
        assert!(requests[1].starts_with("POST /api/v1/tasks HTTP/1.1\r\n"));
        assert!(requests[1]
            .to_ascii_lowercase()
            .contains("authorization: bearer custom-tok\r\n"));
    }

    fn target(provider: TodoProvider, api_url: &str) -> ActiveTarget {
        ActiveTarget {
            provider,
            api_url: api_url.to_owned(),
            token: format!("{}-tok", provider.label()),
        }
    }

    fn sync_answer(project: &str, task: &str) -> String {
        http_response(
            "200 OK",
            &json!({
                "sync_token": "s",
                "full_sync": true,
                "projects": [{"id": "p1", "name": project, "color": "blue", "inbox_project": true, "child_order": 1}],
                "labels": [],
                "reminders": [],
                "items": [{"id": "t1", "project_id": "p1", "content": task, "priority": 4, "child_order": 1}]
            })
            .to_string(),
        )
    }

    #[test]
    fn only_a_provider_with_a_token_and_for_the_custom_api_an_endpoint_is_connected() {
        let dir = temp_dir("connected");
        let never =
            || -> Result<Option<String>, String> { panic!("read the keychain for nothing") };
        let token = || Ok(Some("t".to_owned()));
        let none = || Ok(None);
        let providers = |c: Connected| c.providers();

        // No settings file: Todoist is selected and the custom API has no endpoint, so its token is not even read.
        assert_eq!(
            providers(connected_with(&dir, token, never).unwrap()),
            [TodoProvider::Todoist]
        );
        assert_eq!(providers(connected_with(&dir, none, never).unwrap()), []);

        save_settings(
            &dir,
            &TodoSettings {
                provider: TodoProvider::Custom,
                custom_endpoint: Some("https://todo.example.com/api/v1/".into()),
            },
        )
        .unwrap();
        let both = connected_with(&dir, token, token).unwrap();
        assert_eq!(
            both.providers(),
            [TodoProvider::Todoist, TodoProvider::Custom]
        );
        assert_eq!(both.targets[1].api_url, "https://todo.example.com/api/v1");
        assert_eq!(both.active, TodoProvider::Custom);
        assert_eq!(
            providers(connected_with(&dir, none, token).unwrap()),
            [TodoProvider::Custom]
        );
        assert_eq!(
            providers(connected_with(&dir, token, none).unwrap()),
            [TodoProvider::Todoist]
        );
        assert_eq!(providers(connected_with(&dir, none, none).unwrap()), []);
        assert_eq!(
            connected_with(&dir, || Err("keychain".into()), token).unwrap_err(),
            "keychain"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_goes_to_the_named_provider_else_the_only_one_else_the_selected_one() {
        let two = |active| Connected {
            targets: vec![
                target(TodoProvider::Todoist, "http://a"),
                target(TodoProvider::Custom, "http://b"),
            ],
            active,
        };
        let only = |p| Connected {
            targets: vec![target(p, "http://a")],
            active: TodoProvider::Todoist,
        };
        let to = |c: &Connected, p| c.writable(p).map(|t| t.provider);
        assert_eq!(
            to(&two(TodoProvider::Todoist), None),
            Ok(TodoProvider::Todoist)
        );
        assert_eq!(
            to(&two(TodoProvider::Custom), None),
            Ok(TodoProvider::Custom)
        );
        assert_eq!(
            to(&two(TodoProvider::Todoist), Some(TodoProvider::Custom)),
            Ok(TodoProvider::Custom)
        );
        // The only provider connected is used though the other is selected.
        assert_eq!(
            to(&only(TodoProvider::Custom), None),
            Ok(TodoProvider::Custom)
        );
        assert_eq!(
            to(&only(TodoProvider::Custom), Some(TodoProvider::Todoist)),
            Err(not_connected_text(Some(TodoProvider::Todoist)))
        );
        assert_eq!(
            to(&Connected::default(), None),
            Err(not_connected_text(None))
        );
    }

    #[test]
    fn a_read_names_no_provider_that_is_not_connected() {
        let c = Connected {
            targets: vec![target(TodoProvider::Custom, "http://b")],
            active: TodoProvider::Todoist,
        };
        assert_eq!(c.readable(None).unwrap().len(), 1);
        assert!(c.readable(Some(TodoProvider::Custom)).is_ok());
        assert_eq!(
            c.readable(Some(TodoProvider::Todoist)).unwrap_err(),
            not_connected_text(Some(TodoProvider::Todoist))
        );
        assert!(not_connected_text(Some(TodoProvider::Todoist)).contains("Todoist"));
        assert!(not_connected_text(Some(TodoProvider::Custom)).contains("カスタム API"));
    }

    #[tokio::test]
    async fn the_lists_of_every_connected_provider_come_with_the_provider_of_each_row() {
        let (todoist_url, todoist_seen) =
            serve_api(vec![sync_answer("仕事", "Todoist の件")]).await;
        let (custom_url, custom_seen) = serve_api(vec![sync_answer("家", "自前の件")]).await;
        let both = Connected {
            targets: vec![
                target(TodoProvider::Todoist, &todoist_url),
                target(TodoProvider::Custom, &custom_url),
            ],
            active: TodoProvider::Todoist,
        };
        let tasks = both.read_tasks(None).await.unwrap();
        assert_eq!(tasks["providers"], json!(["todoist", "custom"]));
        let rows = tasks["tasks"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            (rows[0]["provider"].as_str(), rows[0]["content"].as_str()),
            (Some("todoist"), Some("Todoist の件"))
        );
        assert_eq!(
            (rows[1]["provider"].as_str(), rows[1]["content"].as_str()),
            (Some("custom"), Some("自前の件"))
        );
        // Each provider was asked with its own token, and no token is in the answer.
        assert!(todoist_seen.await.unwrap()[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer todoist-tok\r\n"));
        assert!(custom_seen.await.unwrap()[0]
            .to_ascii_lowercase()
            .contains("authorization: bearer カスタム api-tok\r\n"));
        assert!(!tasks.to_string().contains("-tok"));
    }

    #[tokio::test]
    async fn a_named_provider_alone_is_asked_and_the_other_is_still_listed_as_connected() {
        let (custom_url, custom_seen) = serve_api(vec![sync_answer("家", "自前の件")]).await;
        let both = Connected {
            targets: vec![
                // Never asked: nothing listens there.
                target(TodoProvider::Todoist, "http://127.0.0.1:1/api/v1"),
                target(TodoProvider::Custom, &custom_url),
            ],
            active: TodoProvider::Todoist,
        };
        let projects = both
            .read_projects(Some(TodoProvider::Custom))
            .await
            .unwrap();
        assert_eq!(projects["providers"], json!(["todoist", "custom"]));
        assert_eq!(projects["projects"].as_array().unwrap().len(), 1);
        assert_eq!(projects["projects"][0]["name"], "家");
        assert_eq!(projects["projects"][0]["provider"], "custom");
        assert_eq!(custom_seen.await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_task_is_added_to_the_selected_provider_with_its_description_priority_and_labels() {
        let (todoist_url, _todoist_seen) = serve_api(vec![]).await;
        let (custom_url, custom_seen) = serve_api(vec![
            sync_answer("家", "x"),
            http_response("200 OK", &json!({"id": "t2"}).to_string()),
        ])
        .await;
        let both = Connected {
            targets: vec![
                target(TodoProvider::Todoist, &todoist_url),
                target(TodoProvider::Custom, &custom_url),
            ],
            active: TodoProvider::Custom,
        };
        let draft = TaskDraft {
            content: "牛乳".into(),
            project_id: Some("p1".into()),
            description: Some("二本".into()),
            priority: Some(2),
            labels: vec!["買い物".into()],
            ..TaskDraft::default()
        };
        let (added_provider, _id) = both.add_task(None, &draft).await.unwrap();
        assert_eq!(added_provider, TodoProvider::Custom);
        let requests = custom_seen.await.unwrap();
        // The project is looked up in the provider that gets the task, then the task is posted.
        assert!(requests[0].starts_with("POST /api/v1/sync HTTP/1.1\r\n"));
        assert!(requests[1].starts_with("POST /api/v1/tasks HTTP/1.1\r\n"));
        let sent: Value =
            serde_json::from_str(requests[1].split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(
            sent,
            json!({
                "content": "牛乳",
                "project_id": "p1",
                "description": "二本",
                "priority": 3,
                "labels": ["買い物"],
            })
        );
    }

    #[tokio::test]
    async fn an_add_is_refused_before_any_request_when_a_value_breaks_a_rule_or_nothing_is_connected(
    ) {
        let c = Connected {
            targets: vec![target(TodoProvider::Todoist, "http://127.0.0.1:1/api/v1")],
            active: TodoProvider::Todoist,
        };
        let bad = TaskDraft {
            content: "a".into(),
            priority: Some(9),
            ..TaskDraft::default()
        };
        assert_eq!(
            c.add_task(None, &bad).await,
            Err("優先度は 1〜4 で指定してください".into())
        );
        assert_eq!(
            Connected::default().add_task(None, &bad).await,
            Err(not_connected_text(None))
        );
    }

    #[tokio::test]
    async fn a_rejected_token_is_an_error_that_names_the_provider() {
        let (url, _seen) = serve_api(vec![http_response("401 Unauthorized", "{}")]).await;
        let c = Connected {
            targets: vec![target(TodoProvider::Custom, &url)],
            active: TodoProvider::Custom,
        };
        assert_eq!(
            c.read_tasks(None).await,
            Err(rejected_text(TodoProvider::Custom))
        );
    }

    #[test]
    fn active_target_debug_masks_token() {
        let target = ActiveTarget {
            provider: TodoProvider::Custom,
            api_url: "https://todo.example.com/api/v1".into(),
            token: "super-secret-token-value".into(),
        };
        let debug = format!("{target:?}");
        assert!(debug.contains("***"));
        assert!(!debug.contains("super-secret-token-value"));
    }

    #[tokio::test]
    async fn no_redirect_client_does_not_follow_302() {
        let redirect_response = concat!(
            "HTTP/1.1 302 Found\r\n",
            "Location: http://169.254.169.254/latest/meta-data/\r\n",
            "Content-Length: 0\r\n",
            "Connection: close\r\n\r\n",
        )
        .to_owned();
        let (api_url, seen) = serve_api(vec![redirect_response]).await;
        let http = no_redirect_client().unwrap();
        let err = send_at(&http, &api_url, Method::GET, "tok", "/tasks", &[], None)
            .await
            .unwrap_err();
        assert_eq!(err.status, Some(302));
        let requests = seen.await.unwrap();
        assert_eq!(requests.len(), 1);
    }

    #[test]
    fn completed_tasks_are_sorted_newest_first_and_skip_active_recurring() {
        let active = vec![task(json!({
            "id": "rec",
            "project_id": "p1",
            "content": "Daily standup",
            "priority": 1,
        }))];
        let done = vec![
            task(json!({
                "id": "old",
                "project_id": "p1",
                "content": "Older done",
                "description": "first line",
                "priority": 4,
                "completed_at": "2026-10-29T10:00:00Z",
            })),
            task(json!({
                "id": "new",
                "project_id": "p1",
                "content": "Newer done",
                "priority": 2,
                "completed_at": "2026-10-29T20:30:00Z",
            })),
            task(json!({
                "id": "rec",
                "project_id": "p1",
                "content": "Daily standup",
                "completed_at": "2026-10-29T21:00:00Z",
            })),
            task(json!({
                "id": "notime",
                "project_id": "p1",
                "content": "No timestamp",
            })),
        ];
        let built = todo(active, done);
        let ids: Vec<_> = built.completed.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["new", "old", "notime"]);
        // 20:30 UTC -> 05:30 next day in JST
        assert_eq!(
            built.completed[0].completed_date.as_deref(),
            Some("2026-10-30")
        );
        assert_eq!(built.completed[0].completed_time.as_deref(), Some("05:30"));
        assert_eq!(built.completed[0].priority, 3);
        assert_eq!(built.completed[1].priority, 1);
        assert_eq!(built.completed[1].description, "first line");
        assert_eq!(built.completed[2].completed_date, None);
    }

    #[test]
    fn apply_sync_keeps_top_level_completed_and_drops_on_reopen_or_project_archive() {
        let mut data = SyncData::default();
        let mut done: Vec<ApiTask> = Vec::new();
        let full: SyncResponse = serde_json::from_value(json!({
            "sync_token": "t1",
            "full_sync": true,
            "projects": [{"id": "p1", "name": "Work"}, {"id": "p2", "name": "Old"}],
            "items": [
                {"id": "a", "project_id": "p1", "content": "Open"},
                {"id": "b", "project_id": "p1", "content": "Done top", "checked": true, "completed_at": "2026-10-29T12:00:00Z"},
                {"id": "c", "project_id": "p2", "content": "Done in p2", "checked": true, "completed_at": "2026-10-29T11:00:00Z"}
            ]
        }))
        .unwrap();
        apply_sync(&mut data, &mut done, full);
        let ids: Vec<_> = done.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "c"]);

        let inc: SyncResponse = serde_json::from_value(json!({
            "sync_token": "t2",
            "full_sync": false,
            "projects": [{"id": "p2", "name": "Old", "is_archived": true}],
            "items": [
                {"id": "b", "project_id": "p1", "content": "Done top", "checked": false}
            ]
        }))
        .unwrap();
        apply_sync(&mut data, &mut done, inc);
        assert!(done.is_empty());
        assert!(data.tasks.iter().any(|t| t.id == "b"));
    }

    #[test]
    fn proposal_task_body_accepts_parent_id_and_refuses_bad_one() {
        let draft = TaskDraft {
            content: "子タスク".into(),
            parent_id: Some("T1".into()),
            ..TaskDraft::default()
        };
        let body = proposal_task_body(&draft, &[]).unwrap();
        assert_eq!(body["parent_id"], "T1");

        let bad = TaskDraft {
            content: "子タスク".into(),
            parent_id: Some("../bad".into()),
            ..TaskDraft::default()
        };
        assert!(proposal_task_body(&bad, &[]).is_err());
    }

    #[test]
    fn mcp_update_body_validates_fields_and_clears_due_and_description() {
        assert!(mcp_update_body(&TaskUpdate::default()).is_err());
        let cleared = mcp_update_body(&TaskUpdate {
            description: Some("".into()),
            due: Some("".into()),
            labels: Some(vec![]),
            ..TaskUpdate::default()
        })
        .unwrap();
        assert_eq!(
            cleared,
            json!({ "description": "", "due_string": "no date", "labels": [] })
        );

        let full = mcp_update_body(&TaskUpdate {
            content: Some("更新後".into()),
            description: Some("新しい説明".into()),
            due: Some("2026-12-20 10:00".into()),
            labels: Some(vec!["仕事".into()]),
            priority: Some(1),
        })
        .unwrap();
        assert_eq!(
            full,
            json!({
                "content": "更新後",
                "description": "新しい説明",
                "due_string": "2026-12-20 10:00",
                "labels": ["仕事"],
                "priority": 4,
            })
        );

        assert!(mcp_update_body(&TaskUpdate {
            due: Some("tomorrow".into()),
            ..TaskUpdate::default()
        })
        .is_err());
        assert!(mcp_update_body(&TaskUpdate {
            content: Some("  ".into()),
            ..TaskUpdate::default()
        })
        .is_err());
        assert!(mcp_update_body(&TaskUpdate {
            priority: Some(5),
            ..TaskUpdate::default()
        })
        .is_err());
    }
}
