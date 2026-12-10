pub mod emoji_usage;
pub mod icons;
pub mod socket;

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, State};
#[cfg(test)]
use ts_rs::TS;
use url::Url;

use tsunagiai_core::{
    api_error::{log_failure, parse_retry_after, retry_wait, ApiError, MAX_RETRIES},
    auth::Auth,
    config_dir,
    fs::write_atomic,
    images::{fetch_slack_files, run_limited, SlackFileCache},
    keychain, SlackThread as Thread,
};

use crate::{
    slack_blocks::{
        image_urls, mentioned_users, message_attachments, message_blocks, message_plain,
        needs_slack, sentry_issue, unfurled_urls, SentryIssue, ThreadAttachment, ThreadBlock,
    },
    slack_emoji,
    slack_markdown::to_mrkdwn,
    slack_mrkdwn::{self, Rich},
};

/// Every request goes here and nowhere else: nothing from outside is put into the URL.
const API_URL: &str = "https://slack.com/api";
const TOKEN_SERVICE: &str = "jp.mysis.tsunagiai.slack";
/// The keychain user name of v0.11.0's single token; a token now has its `team_id` as the user name.
const LEGACY_USER: &str = "slack";
const WORKSPACES_FILE: &str = "slack-workspaces.json";
const WORKSPACES_KEY: &str = "workspaces";
/// The channels kept off the Slack list: team and channel IDs only.
const HIDDEN_FILE: &str = "slack-hidden.json";
const HIDDEN_KEY: &str = "hidden";
/// The workspaces the side menu folds (S-19): `team_id`s only.
const SIDE_FILE: &str = "slack-side.json";
const SIDE_KEY: &str = "folded";
/// The threads the user watches (S-13): IDs and the last reply seen, never text.
const WATCHED_FILE: &str = "slack-watched.json";
const WATCHED_KEY: &str = "watched";
/// How far the threads were read here (S-14): Slack cannot be told, so this is what keeps a reply read here from coming back at the next start.
const THREAD_SEEN_FILE: &str = "slack-thread-seen.json";
const THREAD_SEEN_KEY: &str = "seen";
/// v0.11.0's registered destinations, which are not carried over.
const LEGACY_FILE: &str = "slack-destinations.json";
/// The recent destinations of the retired screen of S-1: nothing reads or writes the file any more, and it is removed at each start.
const RECENT_FILE: &str = "slack-recent.json";
/// `users.conversations` answers in pages of 200 channels; the channels past this many pages are left out.
const CHANNEL_PAGES: usize = 50;
const CHANNELS_TTL: Duration = Duration::from_secs(10 * 60);
const MIGRATE_RETRY: Duration = Duration::from_secs(5 * 60);
pub(crate) const POST_LIMIT: usize = 10_000;
/// Messages `conversations.replies` answers with per page, and how many pages are read: a thread past `REPLY_PAGES * REPLY_PAGE_SIZE` messages is read to there.
const REPLY_PAGE_SIZE: &str = "200";
const REPLY_PAGES: usize = 20;
const NO_TOKEN: &str =
    "Slack のトークンが保存されていません。設定でワークスペースを追加してください";
const BAD_URL: &str = "Slack のメッセージかチャンネルのリンクを入力してください";
const BAD_TARGET: &str = "貼り付け先が不正です";
const BAD_MESSAGE_URL: &str = "Slack のメッセージのリンクを入力してください";
const NO_MESSAGE: &str = "リンク先のメッセージが見つかりません";
const WATCH_LIMITED: &str =
    "Slack の呼び出し制限のため、しばらくウォッチできません。少し待ってからやり直してください";
const UNWATCHABLE: &str = "このスレッドは読めないため、ウォッチできません";
const NO_WORKSPACE: &str = "このリンクのワークスペースは接続されていません。設定で追加してください";
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    team_id: String,
    team: String,
    user: String,
    url: String,
}

#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum ConversationKind {
    Im,
    Mpim,
}

/// `slack_channels` (S-28) returns only channels, so the DM-only fields are skipped on serialize and `Channel`'s TypeScript shape stays unchanged.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct Channel {
    id: String,
    name: String,
    private: bool,
    #[serde(skip)]
    kind: Option<ConversationKind>,
    #[serde(skip)]
    dm_user: Option<String>,
    #[serde(skip)]
    icon_url: Option<String>,
    #[serde(skip)]
    member_count: Option<u32>,
    #[serde(skip)]
    self_dm: bool,
    #[serde(skip)]
    is_open: bool,
}

impl Channel {
    pub(super) fn plain(id: String, name: String, private: bool) -> Self {
        Self {
            id,
            name,
            private,
            kind: None,
            dm_user: None,
            icon_url: None,
            member_count: None,
            self_dm: false,
            is_open: false,
        }
    }

    pub(super) fn is_dm(&self) -> bool {
        self.kind.is_some()
    }
}

#[derive(Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct SlackLoad {
    workspaces: Vec<Workspace>,
}

#[derive(Default)]
struct Migration {
    done: bool,
    tried: Option<Instant>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUser {
    id: String,
    name: String,
    icon_url: Option<String>,
    self_user: bool,
}

type WorkspaceUsersCache = Mutex<HashMap<String, (Instant, Vec<WorkspaceUser>)>>;

#[derive(Default)]
pub struct SlackState {
    /// Whether v0.11.0's token has been dealt with in this run, and when it was last tried. The lock is held through the move.
    migrated: tokio::sync::Mutex<Migration>,
    /// Held while the keychain and `slack-workspaces.json` are updated together (and, for S-29, the Sentry tokens and `sentry-connections.json`).
    pub(crate) files: tokio::sync::Mutex<()>,
    /// Each workspace's channel list, in memory only.
    channels: Arc<ChannelCache>,
    /// Each workspace's member list for starting a new DM (S-31), in memory only.
    workspace_users: WorkspaceUsersCache,
    /// What the timeline and the thread keep between two reads, in memory only.
    timeline: Arc<TimelineCache>,
    /// In memory only. Mail's `fetch_images` cannot read them.
    images: SlackFileCache,
    sockets: socket::SocketHub,
    /// Which full read of `slack_timeline` runs or ran last, so that the main window and a window of the Slack tab (S-5) do not both read Slack.
    reads: Reads,
}

/// The state of the full reads of `slack_timeline`.
/// A read is not left to one window (a hidden window's clock stops, so nobody would read): every window may ask, and the asks that come before the last clean read's `refreshSecs` have passed are answered from the cache, those that come while a read runs once it has ended.
#[derive(Default)]
struct ReadGate {
    /// The epoch the running read began in.
    running: Option<u64>,
    /// When the last full read that failed nowhere ended, its `refreshSecs` and the workspaces it read.
    done: Option<(Instant, u32, Vec<String>)>,
    /// Raised by `invalidate`: a read that began in an older epoch is not an answer to a call made after it, and it records nothing.
    epoch: u64,
}

/// What a call of `slack_timeline` does by the state of the gate.
#[derive(Debug, PartialEq)]
enum Ask {
    /// The caller reads, in this epoch, and now holds the read.
    Read(u64),
    /// A read runs: wait for its end. `stale` when it began before the last `invalidate`, so its result is not the answer and the caller asks again.
    Wait { stale: bool },
    /// The cache answers.
    Cache,
}

impl ReadGate {
    /// A change of the workspaces or a read that failed in a workspace is read again at once.
    fn ask(&mut self, now: Instant, teams: &[String]) -> Ask {
        if let Some(began) = self.running {
            return Ask::Wait {
                stale: began != self.epoch,
            };
        }
        let fresh = self.done.as_ref().is_some_and(|(at, secs, read)| {
            read == teams
                && now.saturating_duration_since(*at) < Duration::from_secs(u64::from(*secs))
        });
        if fresh {
            return Ask::Cache;
        }
        self.running = Some(self.epoch);
        Ask::Read(self.epoch)
    }

    fn record(&mut self, epoch: u64, at: Instant, refresh_secs: u32, teams: Vec<String>) {
        if epoch == self.epoch {
            self.done = Some((at, refresh_secs, teams));
        }
    }

    /// For a moment after which what the cache holds is not enough (a connection that was made, S-16): the next call reads whatever the time, and no read that began before answers it.
    fn invalidate(&mut self) {
        self.epoch += 1;
        self.done = None;
    }
}

/// The gate and the wake-up of the calls that wait for a read to end.
#[derive(Default)]
struct Reads {
    gate: Mutex<ReadGate>,
    ended: tokio::sync::Notify,
}

enum Entry<'a> {
    Read(ReadHeld<'a>),
    Answer,
}

impl Reads {
    /// Reads when the gate says so, answers from the cache when it says so, and waits for the end of the read that runs (an answer from the cache after it, so a call made during the first read after a start gets what that read found).
    async fn enter(&self, teams: &[String]) -> Entry<'_> {
        loop {
            let (ask, ended) = {
                let mut gate = self.gate.lock().unwrap();
                let ask = gate.ask(Instant::now(), teams);
                // Made under the lock, so that an end between the lock and the wait is not missed (`notify_waiters` reaches every `Notified` made before it).
                (ask, self.ended.notified())
            };
            match ask {
                Ask::Read(epoch) => return Entry::Read(ReadHeld { reads: self, epoch }),
                Ask::Cache => return Entry::Answer,
                Ask::Wait { stale } => {
                    ended.await;
                    if !stale {
                        return Entry::Answer;
                    }
                }
            }
        }
    }

    fn invalidate(&self) {
        self.gate.lock().unwrap().invalidate();
    }
}

/// Lets the next read start when the read ends by any way, an error included.
struct ReadHeld<'a> {
    reads: &'a Reads,
    epoch: u64,
}

impl ReadHeld<'_> {
    fn record(&self, at: Instant, refresh_secs: u32, teams: Vec<String>) {
        self.reads
            .gate
            .lock()
            .unwrap()
            .record(self.epoch, at, refresh_secs, teams);
    }
}

impl Drop for ReadHeld<'_> {
    fn drop(&mut self) {
        let mut gate = self.reads.gate.lock().unwrap();
        gate.running = None;
        self.reads.ended.notify_waiters();
    }
}

fn sorted_teams(workspaces: &[Workspace]) -> Vec<String> {
    let mut teams: Vec<String> = workspaces.iter().map(|w| w.team_id.clone()).collect();
    teams.sort();
    teams
}

fn valid_channel(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

fn valid_ts(ts: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    ts.split_once('.')
        .is_some_and(|(sec, micro)| digits(sec) && digits(micro))
}

const BOT_TOKEN: &str = "Bot User OAuth Token は使えません。「OAuth & Permissions」の User OAuth Token（xoxp- で始まる）を貼ってください";

/// A Bot User OAuth Token (`xoxb-`). It sees only the channels the bot has joined, so it is not accepted.
fn is_bot_token(token: &str) -> bool {
    token.starts_with("xoxb-")
}

/// The keychain user name of a workspace's token. `team_id` comes from outside, so it must look like one (`T0123ABC`);
/// that also keeps it apart from `LEGACY_USER`, which has lower-case letters.
pub(crate) fn token_key(team_id: &str) -> Result<String, String> {
    if valid_channel(team_id) {
        Ok(team_id.to_owned())
    } else {
        Err(BAD_TARGET.into())
    }
}

fn host_of(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(str::to_owned)
}

fn workspace_for_host<'a>(list: &'a [Workspace], host: &str) -> Option<&'a Workspace> {
    list.iter()
        .find(|w| host_of(&w.url).is_some_and(|h| h == host))
}

fn workspace_of(reply: &Value) -> Option<Workspace> {
    let field = |k: &str| reply[k].as_str().unwrap_or_default().to_owned();
    let team_id = field("team_id");
    token_key(&team_id).ok()?;
    Some(Workspace {
        team_id,
        team: field("team"),
        user: field("user"),
        url: field("url"),
    })
}

fn with_workspace(mut list: Vec<Workspace>, workspace: Workspace) -> Vec<Workspace> {
    match list.iter_mut().find(|w| w.team_id == workspace.team_id) {
        Some(slot) => *slot = workspace,
        None => list.push(workspace),
    }
    list
}

fn without_workspace(list: Vec<Workspace>, team_id: &str) -> Vec<Workspace> {
    list.into_iter().filter(|w| w.team_id != team_id).collect()
}

/// v0.11.0's token is moved unless its workspace is registered already: that token was added later, so it is the newer one.
fn moves_legacy_token(registered: &[Workspace], team_id: &str) -> bool {
    !registered.iter().any(|w| w.team_id == team_id)
}

fn conversations_params(types: &str, cursor: Option<&str>) -> Vec<(&'static str, String)> {
    let mut params = vec![
        ("types", types.to_owned()),
        ("exclude_archived", "true".to_owned()),
        ("limit", "200".to_owned()),
    ];
    if let Some(c) = cursor {
        params.push(("cursor", c.to_owned()));
    }
    params
}

fn channels_params(cursor: Option<&str>) -> Vec<(&'static str, String)> {
    conversations_params("public_channel,private_channel", cursor)
}

fn dm_types_for_scopes(scopes: Option<&str>) -> Option<&'static str> {
    match scopes {
        None => Some("im,mpim"),
        Some(s) => {
            let has_im = missing_scopes(s, &["im:read"]).is_empty();
            let has_mpim = missing_scopes(s, &["mpim:read"]).is_empty();
            match (has_im, has_mpim) {
                (true, true) => Some("im,mpim"),
                (true, false) => Some("im"),
                (false, true) => Some("mpim"),
                (false, false) => None,
            }
        }
    }
}

fn channels_of(reply: &Value) -> Vec<Channel> {
    reply["channels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let (id, name) = (c["id"].as_str()?, c["name"].as_str()?);
            valid_channel(id).then(|| {
                Channel::plain(
                    id.to_owned(),
                    name.to_owned(),
                    c["is_private"].as_bool().unwrap_or(false),
                )
            })
        })
        .collect()
}

fn mpim_fallback_name(c: &Value) -> String {
    if let Some(purpose) = c["purpose"]["value"].as_str() {
        let rest = purpose
            .strip_prefix("Group messaging with:")
            .unwrap_or(purpose)
            .trim();
        let names: Vec<&str> = rest
            .split_whitespace()
            .map(|part| part.trim_start_matches('@').trim_end_matches(','))
            .filter(|part| !part.is_empty())
            .collect();
        if !names.is_empty() {
            return names.join("、");
        }
    }
    if let Some(raw) = c["name"].as_str() {
        let trimmed = raw
            .strip_prefix("mpdm-")
            .unwrap_or(raw)
            .trim_end_matches(|ch: char| ch.is_ascii_digit() || ch == '-');
        let parts: Vec<&str> = trimmed.split("--").filter(|p| !p.is_empty()).collect();
        if !parts.is_empty() {
            return parts.join("、");
        }
        if !raw.is_empty() {
            return raw.to_owned();
        }
    }
    "グループ DM".to_owned()
}

fn dm_from_value(c: &Value) -> Option<Channel> {
    let id = c["id"].as_str().filter(|id| valid_channel(id))?;
    let is_open = c["is_open"].as_bool().unwrap_or(false);
    if c["is_im"] == true {
        let user = c["user"].as_str().filter(|u| valid_channel(u))?;
        return Some(Channel {
            id: id.to_owned(),
            name: user.to_owned(),
            private: true,
            kind: Some(ConversationKind::Im),
            dm_user: Some(user.to_owned()),
            icon_url: None,
            member_count: None,
            self_dm: false,
            is_open,
        });
    }
    if c["is_mpim"] == true {
        return Some(Channel {
            id: id.to_owned(),
            name: mpim_fallback_name(c),
            private: true,
            kind: Some(ConversationKind::Mpim),
            dm_user: None,
            icon_url: None,
            member_count: None,
            self_dm: false,
            is_open,
        });
    }
    None
}

fn dms_of(reply: &Value) -> Vec<Channel> {
    reply["channels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(dm_from_value)
        .collect()
}

fn filter_dms(dms: Vec<Channel>, unread_ids: &HashSet<String>) -> Vec<Channel> {
    dms.into_iter()
        .filter(|dm| dm.is_open || unread_ids.contains(&dm.id))
        .collect()
}

/// The cursor of the next page; an empty one means this was the last.
fn next_cursor(reply: &Value) -> Option<String> {
    reply["response_metadata"]["next_cursor"]
        .as_str()
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
}

fn channels_fresh(age: Duration) -> bool {
    age < CHANNELS_TTL
}

fn migrate_due(since_last_try: Option<Duration>) -> bool {
    since_last_try.is_none_or(|age| age >= MIGRATE_RETRY)
}

fn token_is_dead(code: &str) -> bool {
    matches!(
        code,
        "invalid_auth" | "not_authed" | "token_revoked" | "account_inactive"
    )
}

/// `message_ts` is the linked message's own timestamp, which `thread_ts` replaces when the link names a parent.
#[derive(Debug, PartialEq)]
struct Link {
    host: String,
    channel: String,
    thread_ts: Option<String>,
    message_ts: Option<String>,
}

/// `https://{ws}.slack.com/archives/{channel}` posts to the channel,
/// `…/archives/{channel}/p{16 digits}` replies to that message (`?thread_ts=` of a reply's link names the parent instead).
fn parse_url(raw: &str) -> Result<Link, String> {
    let url = Url::parse(raw.trim()).map_err(|_| BAD_URL)?;
    let host = url.host_str().unwrap_or_default();
    if url.scheme() != "https"
        || !(host == "slack.com" || host.ends_with(".slack.com"))
        || url.port().is_some()
        || !url.username().is_empty()
    {
        return Err(BAD_URL.into());
    }
    let segments: Vec<&str> = url
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    let (channel, message) = match segments[..] {
        ["archives", channel] => (channel, None),
        ["archives", channel, message] => (channel, Some(message)),
        _ => return Err(BAD_URL.into()),
    };
    if !valid_channel(channel) {
        return Err(BAD_URL.into());
    }
    let mut thread_ts = match message {
        None => None,
        Some(p) => {
            let digits = p
                .strip_prefix('p')
                .filter(|d| d.len() == 16 && d.chars().all(|c| c.is_ascii_digit()));
            Some(
                digits
                    .map(|d| format!("{}.{}", &d[..10], &d[10..]))
                    .ok_or(BAD_URL)?,
            )
        }
    };
    let message_ts = thread_ts.clone();
    if let Some((_, ts)) = url.query_pairs().find(|(k, _)| k == "thread_ts") {
        if !valid_ts(&ts) {
            return Err(BAD_URL.into());
        }
        thread_ts = Some(ts.into_owned());
    }
    Ok(Link {
        host: host.to_owned(),
        channel: channel.to_owned(),
        thread_ts,
        message_ts,
    })
}

const HISTORY_SCOPES: [&str; 4] = [
    "channels:history",
    "groups:history",
    "im:history",
    "mpim:history",
];

fn missing_scopes(scopes: &str, wanted: &[&'static str]) -> Vec<&'static str> {
    wanted
        .iter()
        .copied()
        .filter(|wanted| !scopes.split(',').any(|s| s.trim() == *wanted))
        .collect()
}

/// The history scopes an `x-oauth-scopes` header lacks; reading a message needs all four.
fn missing_history_scopes(scopes: &str) -> Vec<&'static str> {
    missing_scopes(scopes, &HISTORY_SCOPES)
}

/// The scopes only the timeline and the thread use: names and icons (`users:read`), attached images (`files:read`),
/// the read position that opening a message or "既読にする" sets (`channels:write`, `groups:write`, `im:write`, `mpim:write`),
/// listing direct messages (`im:read`, `mpim:read`), the images of custom emoji in the reactions (`emoji:read`, S-26) and adding or taking off a reaction (`reactions:write`, S-25).
/// A token without them still posts, summarises and lists channels, so they are kept apart from `HISTORY_SCOPES`. `emoji:read` and `reactions:write` are not in `TIMELINE_SCOPES`: the list does not warn of them.
const OPTIONAL_SCOPES: [&str; 10] = [
    "users:read",
    "files:read",
    "channels:write",
    "groups:write",
    "im:read",
    "mpim:read",
    "im:write",
    "mpim:write",
    "emoji:read",
    "reactions:write",
];

const TIMELINE_SCOPES: [&str; 12] = [
    "channels:read",
    "groups:read",
    "im:read",
    "mpim:read",
    "channels:history",
    "groups:history",
    "users:read",
    "files:read",
    "channels:write",
    "groups:write",
    "im:write",
    "mpim:write",
];

fn read_error(e: SlackError, team: &str) -> String {
    match e.code.as_deref() {
        Some("missing_scope") => {
            let what = if e.needed.is_empty() {
                "メッセージを読む".to_owned()
            } else {
                format!(" {} の", e.needed)
            };
            format!("{team} のトークンに{what}権限がありません。設定でトークンを貼り直してください")
        }
        _ => e.message,
    }
}

fn replies_params(
    channel: &str,
    ts: &str,
    only: Option<&str>,
    cursor: Option<&str>,
) -> Vec<(&'static str, String)> {
    let mut params = vec![("channel", channel.to_owned()), ("ts", ts.to_owned())];
    match only {
        Some(only) => params.extend([
            ("limit", "1".to_owned()),
            ("oldest", only.to_owned()),
            ("latest", only.to_owned()),
            ("inclusive", "true".to_owned()),
        ]),
        None => {
            params.push(("limit", REPLY_PAGE_SIZE.to_owned()));
            if let Some(cursor) = cursor {
                params.push(("cursor", cursor.to_owned()));
            }
        }
    }
    params
}

/// Whether a `conversations.replies` answer says the thread goes on past it (a cursor, or `has_more` without one).
fn truncated(reply: &Value) -> bool {
    next_cursor(reply).is_some() || reply["has_more"] == true
}

/// Slack gives no count of its own, so when the total is missing or already reached it is at least 1:
/// the thread did go on, and the note must show. The one exception is a linked reply read `alone` when the total is known: if the count says nothing else is left, it is 0.
fn unread_replies(more: bool, reply_count: Option<u64>, read: usize, alone: bool) -> usize {
    if !more {
        return 0;
    }
    let total = reply_count.map_or(0, |n| usize::try_from(n).unwrap_or(usize::MAX));
    let left = total.saturating_sub(read + usize::from(alone));
    if alone && reply_count.is_some() {
        left
    } else {
        left.max(1)
    }
}

/// `text` trimmed, with every line after the first indented by two spaces, so a line at the start of a line is always a heading or a sender and
/// no text of a message can pass as one (the summary and thread conversation instructions say so). A line break of any kind counts: `\r\n`, `\r`, and the ones `str::lines` of a reader may take for one
/// (U+2028, U+2029, U+0085, a vertical tab and a form feed).
pub fn indent_continuation(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace(
            ['\r', '\u{2028}', '\u{2029}', '\u{85}', '\u{b}', '\u{c}'],
            "\n",
        )
        .trim()
        .split('\n')
        .collect::<Vec<_>>()
        .join("\n  ")
}

/// The sender is an ID: names need a scope the app does not ask for.
fn message_line(m: &Value) -> String {
    format!(
        "{}: {}",
        m["user"].as_str().unwrap_or("?"),
        indent_continuation(m["text"].as_str().unwrap_or_default())
    )
}

fn slim(m: &Value) -> Value {
    json!({
        "ts": m["ts"],
        "user": m["user"],
        "text": m["text"],
        "reply_count": m["reply_count"],
    })
}

/// A later page may repeat the parent. `seen` holds the `ts` of every message added so far, so one set serves all the pages.
fn add_page(
    read: &mut Vec<Value>,
    seen: &mut HashSet<String>,
    messages: &Value,
    keep: fn(&Value) -> Value,
) {
    for m in messages.as_array().into_iter().flatten() {
        match m["ts"].as_str() {
            Some(ts) if !seen.insert(ts.to_owned()) => {}
            _ => read.push(keep(m)),
        }
    }
}

/// The longest headline of a linked message the draft page shows: the header clamps what does not fit, so this only bounds what is sent.
const HEADLINE_LIMIT: usize = 300;

fn headline(text: &str, name_of: &dyn Fn(&str) -> Option<String>) -> String {
    plain_text(text, name_of)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(HEADLINE_LIMIT)
        .collect()
}

fn thread_of(
    read: &[Value],
    alone: &[Value],
    message_ts: &str,
    unread: usize,
    name_of: &dyn Fn(&str) -> Option<String>,
) -> Option<Thread> {
    let mut lines = Vec::new();
    let mut target = None;
    let mut has_first = false;
    for (i, m) in read.iter().enumerate() {
        let linked = m["ts"] == message_ts;
        if !linked && m["text"].as_str().is_none_or(|t| t.trim().is_empty()) {
            continue;
        }
        if linked {
            target = Some((lines.len(), m));
        }
        has_first |= i == 0;
        lines.push(message_line(m));
    }
    let (target, linked) = match target {
        Some(found) => found,
        None => {
            let m = alone.iter().find(|m| m["ts"] == message_ts)?;
            lines.push(message_line(m));
            (lines.len() - 1, m)
        }
    };
    Some(Thread {
        lines,
        target,
        has_first,
        unread,
        target_text: headline(linked["text"].as_str().unwrap_or_default(), name_of),
    })
}

/// Slack's mrkdwn treats these three characters as markup.
pub(crate) fn escape_mrkdwn(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// `markdown` false: `text` is plain text, escaped for Slack (`*` stays markup), and the limit is counted on `text`.
/// `markdown` true: `text` is the Markdown of the rich field (S-6, S-21), turned into mrkdwn first, and blank and the limit are judged on the mrkdwn that is sent.
fn post_text(text: &str, markdown: bool) -> Result<String, String> {
    let too_long = || format!("貼る内容が長すぎます（{POST_LIMIT} 文字まで）");
    if !markdown {
        if text.trim().is_empty() {
            return Err("貼る内容が空です".into());
        }
        if text.chars().count() > POST_LIMIT {
            return Err(too_long());
        }
        return Ok(escape_mrkdwn(text.trim()));
    }
    let text = to_mrkdwn(text);
    if text.is_empty() {
        return Err("貼る内容が空です".into());
    }
    if text.chars().count() > POST_LIMIT {
        return Err(too_long());
    }
    Ok(text)
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum PostForm {
    Plain,
    Markdown,
}

impl PostForm {
    fn rich(markdown: Option<bool>) -> Self {
        if markdown.unwrap_or(false) {
            Self::Markdown
        } else {
            Self::Plain
        }
    }
}

fn sent_text(text: &str, form: PostForm) -> Result<String, String> {
    post_text(text, form == PostForm::Markdown)
}

/// Slack answers 200 with `ok: false`.
fn error_message(code: &str, needed: &str) -> String {
    match code {
        "invalid_auth" | "not_authed" | "token_revoked" => {
            "トークンが無効です。設定で貼り直してください".into()
        }
        "not_in_channel" | "channel_not_found" => {
            "チャンネルに参加していないか、見つかりません".into()
        }
        "missing_scope" if needed.is_empty() => {
            "Slack アプリのスコープが足りません。追加して、トークンを貼り直してください".into()
        }
        "missing_scope" => format!(
            "Slack アプリに {needed} のスコープがありません。追加して、トークンを貼り直してください"
        ),
        other => format!("Slack がエラーを返しました: {other}"),
    }
}

fn check_reply(reply: &Value) -> Result<(), String> {
    if reply["ok"] == true {
        return Ok(());
    }
    Err(error_message(
        reply["error"].as_str().unwrap_or("unknown"),
        reply["needed"].as_str().unwrap_or_default(),
    ))
}

/// A failed Web API call. `token_dead` says Slack refused the token itself, which retrying cannot fix.
struct SlackError {
    message: String,
    token_dead: bool,
    code: Option<String>,
    needed: String,
    rate_limited: Option<Duration>,
}

impl From<String> for SlackError {
    fn from(message: String) -> Self {
        Self {
            message,
            token_dead: false,
            code: None,
            needed: String::new(),
            rate_limited: None,
        }
    }
}

impl From<SlackError> for String {
    fn from(e: SlackError) -> Self {
        e.message
    }
}

impl From<SlackError> for ApiError {
    fn from(e: SlackError) -> Self {
        e.message.into()
    }
}

/// What a Web API call sends. The methods that read (`users.conversations`, `conversations.info`) take a form, not JSON.
enum Payload<'a> {
    Empty,
    Json(&'a Value),
    Form(&'a [(&'static str, String)]),
}

async fn call(
    http: &reqwest::Client,
    token: &str,
    method: &str,
    payload: Payload<'_>,
) -> Result<Value, SlackError> {
    call_scoped(http, token, method, payload)
        .await
        .map(|(reply, _)| reply)
}

async fn call_scoped(
    http: &reqwest::Client,
    token: &str,
    method: &str,
    payload: Payload<'_>,
) -> Result<(Value, Option<String>), SlackError> {
    call_scoped_retrying(http, token, method, payload, MAX_RETRIES).await
}

async fn call_scoped_retrying(
    http: &reqwest::Client,
    token: &str,
    method: &str,
    payload: Payload<'_>,
    retries: usize,
) -> Result<(Value, Option<String>), SlackError> {
    call_scoped_at(API_URL, http, token, method, payload, retries).await
}

async fn call_scoped_at(
    api_url: &str,
    http: &reqwest::Client,
    token: &str,
    method: &str,
    payload: Payload<'_>,
    retries: usize,
) -> Result<(Value, Option<String>), SlackError> {
    let mut attempt = 0;
    loop {
        let req = http.post(format!("{api_url}/{method}")).bearer_auth(token);
        let req = match &payload {
            Payload::Json(body) => req.json(body),
            Payload::Form(params) => req.form(params),
            Payload::Empty => req.header(reqwest::header::CONTENT_LENGTH, "0"),
        };
        let res = req
            .send()
            .await
            .map_err(|e| format!("Slack に接続できません: {e}"))?;
        let status = res.status();
        let limited = status == reqwest::StatusCode::TOO_MANY_REQUESTS;
        let retry_after = res
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_retry_after);
        if limited && attempt < retries {
            tokio::time::sleep(retry_wait(attempt, retry_after)).await;
            attempt += 1;
            continue;
        }
        if !status.is_success() {
            let mut error = SlackError::from(format!("Slack が {status} を返しました"));
            error.rate_limited = limited.then(|| rate_limit_wait(retry_after));
            return Err(error);
        }
        let scopes = res
            .headers()
            .get("x-oauth-scopes")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let reply: Value = res
            .json()
            .await
            .map_err(|e| format!("Slack の返答を読めません: {e}"))?;
        let token_dead = token_is_dead(reply["error"].as_str().unwrap_or_default());
        if token_dead {
            forget_dead_token(token);
        }
        check_reply(&reply).map_err(|message| SlackError {
            message,
            token_dead,
            code: reply["error"].as_str().map(str::to_owned),
            needed: reply["needed"].as_str().unwrap_or_default().to_owned(),
            rate_limited: None,
        })?;
        return Ok((reply, scopes));
    }
}

pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r)
}

async fn read_secret(user: String) -> Result<Option<String>, String> {
    blocking(move || keychain::read(TOKEN_SERVICE, &user)).await
}

async fn write_secret(user: String, token: String) -> Result<(), String> {
    blocking(move || keychain::write(TOKEN_SERVICE, &user, &token)).await
}

async fn delete_secret(user: String) -> Result<(), String> {
    blocking(move || keychain::delete(TOKEN_SERVICE, &user)).await
}

/// The tokens that were read from the keychain, kept in memory for the polling and the Socket Mode events, which ask for a token at every call (the key is the workspace's `token_key`).
/// `register` and `slack_remove_workspace` drop the token of their workspace, and an answer that says the token is dead drops the one it was sent with (`call_scoped_at`), so the next call reads the keychain again. Never written to a file or logged.
/// `generation` rises at each drop, so that a read of the keychain that began before a drop is not kept after it (`put`).
struct Tokens {
    by_team: HashMap<String, String>,
    generation: u64,
}

impl Tokens {
    fn new() -> Self {
        Self {
            by_team: HashMap::new(),
            generation: 0,
        }
    }

    /// Keeps `token` unless something was dropped after `seen` (the generation before it was read).
    fn put(&mut self, team: &str, token: String, seen: u64) {
        if seen == self.generation {
            self.by_team.insert(team.to_owned(), token);
        }
    }

    fn forget(&mut self, team: &str) {
        self.by_team.remove(team);
        self.generation += 1;
    }

    fn forget_token(&mut self, token: &str) {
        self.by_team.retain(|_, kept| kept != token);
        self.generation += 1;
    }
}

fn kept_cell() -> &'static Mutex<Tokens> {
    static TOKENS: OnceLock<Mutex<Tokens>> = OnceLock::new();
    TOKENS.get_or_init(|| Mutex::new(Tokens::new()))
}

fn lock_tokens(tokens: &Mutex<Tokens>) -> std::sync::MutexGuard<'_, Tokens> {
    tokens.lock().unwrap_or_else(|e| e.into_inner())
}

fn forget_token_of(team_id: &str) {
    lock_tokens(kept_cell()).forget(team_id);
}

fn forget_dead_token(token: &str) {
    lock_tokens(kept_cell()).forget_token(token);
}

async fn token_via<R, Fut>(tokens: &Mutex<Tokens>, team_id: &str, read: R) -> Result<String, String>
where
    R: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Option<String>, String>>,
{
    let seen = {
        let held = lock_tokens(tokens);
        if let Some(token) = held.by_team.get(team_id) {
            return Ok(token.clone());
        }
        held.generation
    };
    let token = read().await?.ok_or_else(|| NO_TOKEN.to_owned())?;
    lock_tokens(tokens).put(team_id, token.clone(), seen);
    Ok(token)
}

async fn token_of(team_id: &str) -> Result<String, String> {
    let user = token_key(team_id)?;
    token_via(kept_cell(), team_id, || read_secret(user)).await
}

async fn identify_scoped(
    http: &reqwest::Client,
    token: &str,
) -> Result<(Workspace, Option<String>), SlackError> {
    let (reply, scopes) = call_scoped(http, token, "auth.test", Payload::Empty).await?;
    let workspace = workspace_of(&reply).ok_or_else(|| {
        SlackError::from("Slack の返答にワークスペースの ID がありません".to_owned())
    })?;
    Ok((workspace, scopes))
}

async fn identify(http: &reqwest::Client, token: &str) -> Result<Workspace, SlackError> {
    identify_scoped(http, token).await.map(|(w, _)| w)
}

fn load_list<T: DeserializeOwned>(dir: &Path, file: &str, key: &str) -> Result<Vec<T>, String> {
    let path = dir.join(file);
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str::<Value>(&text)
            .and_then(|mut v| serde_json::from_value(v[key].take()))
            .map_err(|e| format!("{} の形式が不正です: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("{} を読めません: {e}", path.display())),
    }
}

fn save_list<T: Serialize>(dir: &Path, file: &str, key: &str, items: &[T]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&json!({ key: items })).map_err(|e| e.to_string())?;
    write_atomic(dir, file, &text)
}

async fn load_workspaces(dir: &Path) -> Result<Vec<Workspace>, String> {
    let dir = dir.to_owned();
    blocking(move || load_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY)).await
}

/// The caller holds the lock of `SlackState::files`.
pub(crate) async fn has_workspace(dir: &Path, team_id: &str) -> Result<bool, String> {
    Ok(load_workspaces(dir)
        .await?
        .iter()
        .any(|w| w.team_id == team_id))
}

async fn register(
    dir: &Path,
    token: String,
    workspace: Workspace,
) -> Result<Vec<Workspace>, String> {
    let team_id = workspace.team_id.clone();
    let written = write_secret(token_key(&team_id)?, token).await;
    // After the write, whether or not it worked: a read that began before it must not keep the old token.
    forget_token_of(&team_id);
    written?;
    let dir = dir.to_owned();
    blocking(move || {
        let list = with_workspace(load_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY)?, workspace);
        save_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY, &list).map(|()| list)
    })
    .await
}

fn remove_file_in(dir: &Path, name: &str) -> Result<(), String> {
    match std::fs::remove_file(dir.join(name)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("{name} を消せません: {e}"))
        }
        _ => Ok(()),
    }
}

fn remove_legacy_file(dir: PathBuf) -> Result<(), String> {
    remove_file_in(&dir, LEGACY_FILE)
}

pub fn remove_recent_file(dir: &Path) -> Result<(), String> {
    remove_file_in(dir, RECENT_FILE)
}

/// A token Slack refuses is dropped. One that cannot be moved for another reason (offline, 5xx) stays,
/// and a later load tries again once `MIGRATE_RETRY` has passed.
async fn migrate(dir: &Path, http: &reqwest::Client, state: &SlackState) {
    let mut migration = state.migrated.lock().await;
    if migration.done || !migrate_due(migration.tried.map(|at| at.elapsed())) {
        return;
    }
    migration.tried = Some(Instant::now());
    if let Err(e) = remove_legacy_file(dir.to_owned()) {
        log_failure("slack_migrate", LEGACY_USER, e);
    }
    match move_legacy_token(dir, http, &state.files).await {
        Ok(()) => migration.done = true,
        Err(e) => {
            log_failure("slack_migrate", LEGACY_USER, e);
        }
    }
}

async fn move_legacy_token(
    dir: &Path,
    http: &reqwest::Client,
    files: &tokio::sync::Mutex<()>,
) -> Result<(), String> {
    let Some(token) = read_secret(LEGACY_USER.into()).await? else {
        return Ok(());
    };
    let workspace = match identify(http, &token).await {
        Ok(workspace) => workspace,
        // Slack will not take this token later either: drop it instead of asking again.
        Err(e) if e.token_dead => {
            log_failure("slack_migrate", LEGACY_USER, e);
            return delete_secret(LEGACY_USER.into()).await;
        }
        Err(e) => return Err(e.into()),
    };
    let _files = files.lock().await;
    if moves_legacy_token(&load_workspaces(dir).await?, &workspace.team_id) {
        register(dir, token, workspace).await?;
    }
    delete_secret(LEGACY_USER.into()).await
}

/// The connected workspaces. Asks Slack nothing, except the one-time move of v0.11.0's token.
#[tauri::command]
pub async fn slack_load(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
) -> Result<SlackLoad, String> {
    let dir = config_dir(&app)?;
    migrate(&dir, auth.http(), &state).await;
    let workspaces = load_workspaces(&dir)
        .await
        .map_err(|e| log_failure("slack_load", "-", e))?;
    Ok(SlackLoad { workspaces })
}

/// A workspace as `auth.test` describes it now. `missing_scopes` is `None` when Slack sent no scopes to judge by.
/// `missing_optional` is the same for `OPTIONAL_SCOPES` (`users:read`, `files:read`, `channels:write`, `groups:write`, `emoji:read`, `reactions:write`), which the token can do without.
#[derive(Serialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    #[serde(flatten)]
    workspace: Workspace,
    missing_scopes: Option<Vec<&'static str>>,
    missing_optional: Option<Vec<&'static str>>,
}

#[tauri::command]
pub async fn slack_check(auth: State<'_, Auth>, team_id: String) -> Result<Checked, String> {
    let result = match token_of(&team_id).await {
        Ok(token) if is_bot_token(&token) => Err(BOT_TOKEN.to_owned()),
        Ok(token) => identify_scoped(auth.http(), &token)
            .await
            .map(|(workspace, scopes)| Checked {
                workspace,
                missing_scopes: scopes.as_deref().map(missing_history_scopes),
                missing_optional: scopes
                    .as_deref()
                    .map(|s| missing_scopes(s, &OPTIONAL_SCOPES)),
            })
            .map_err(String::from),
        Err(e) => Err(e),
    };
    result.map_err(|e| log_failure("slack_check", &team_id, e))
}

/// A token of a workspace that is connected already replaces the old one. It is never logged or returned.
#[tauri::command]
pub async fn slack_add_workspace(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    token: String,
) -> Result<Vec<Workspace>, String> {
    let token = token.trim().to_owned();
    if token.is_empty() {
        return Err("トークンを入力してください".into());
    }
    if is_bot_token(&token) {
        return Err(BOT_TOKEN.into());
    }
    let workspace = identify(auth.http(), &token)
        .await
        .map_err(|e| log_failure("slack_add_workspace", "-", e))?;
    let team_id = workspace.team_id.clone();
    // The new token may reach channels the old one did not.
    state.channels.lock().unwrap().remove(&team_id);
    let _files = state.files.lock().await;
    register(&config_dir(&app)?, token, workspace)
        .await
        .map_err(|e| log_failure("slack_add_workspace", &team_id, e))
}

/// Forgets the workspace, then revokes its token at Slack (a failure is logged, not fatal) and removes it from the keychain.
/// The lists are saved first: if that fails, the token is left alone and the workspace stays usable.
#[tauri::command]
pub async fn slack_remove_workspace(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
) -> Result<Vec<Workspace>, String> {
    let command = "slack_remove_workspace";
    let user = token_key(&team_id).map_err(|e| log_failure(command, &team_id, e))?;
    let _files = state.files.lock().await;
    let token = read_secret(user.clone()).await.unwrap_or_else(|e| {
        log_failure(command, &team_id, e);
        None
    });
    let dir = config_dir(&app)?;
    let gone = team_id.clone();
    let list = blocking(move || {
        let list = without_workspace(load_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY)?, &gone);
        save_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY, &list)?;
        // A broken file is not worth failing the removal for.
        if let Ok(hidden) = load_list::<Hidden>(&dir, HIDDEN_FILE, HIDDEN_KEY) {
            save_list(
                &dir,
                HIDDEN_FILE,
                HIDDEN_KEY,
                &without_hidden_team(hidden, &gone),
            )?;
        }
        if let Ok(watched) = load_list::<Watched>(&dir, WATCHED_FILE, WATCHED_KEY) {
            save_list(
                &dir,
                WATCHED_FILE,
                WATCHED_KEY,
                &without_watched_team(watched, &gone),
            )?;
        }
        if let Ok(seen) = load_list::<SeenThread>(&dir, THREAD_SEEN_FILE, THREAD_SEEN_KEY) {
            save_list(
                &dir,
                THREAD_SEEN_FILE,
                THREAD_SEEN_KEY,
                &without_watched_team(seen, &gone),
            )?;
        }
        emoji_usage::forget_team(&dir, &gone)?;
        Ok(list)
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    state.channels.lock().unwrap().remove(&team_id);
    state.workspace_users.lock().unwrap().remove(&team_id);
    state.timeline.forget(&team_id);
    state.images.forget(&team_id);
    socket::forget_workspace(&app, &state.sockets, &team_id).await;
    crate::sentry::forget_workspace(&app, &team_id).await;
    if let Some(token) = token {
        if let Err(e) = call(auth.http(), &token, "auth.revoke", Payload::Empty).await {
            log_failure("slack_revoke", &team_id, e);
        }
    }
    // The workspace is gone from the list already: a token left in the keychain is only logged.
    let deleted = delete_secret(user).await;
    forget_token_of(&team_id);
    if let Err(e) = deleted {
        log_failure(command, &team_id, e);
    }
    Ok(list)
}

async fn fetch_channels(
    http: &reqwest::Client,
    token: &str,
) -> Result<(Vec<Channel>, Option<String>), String> {
    let mut all = vec![];
    let mut cursor = None;
    let mut scopes = None;
    // shortcut: channels past the last page are left out; raise CHANNEL_PAGES if a workspace has more.
    for _ in 0..CHANNEL_PAGES {
        let params = channels_params(cursor.as_deref());
        let (reply, got_scopes) =
            call_scoped(http, token, "users.conversations", Payload::Form(&params))
                .await
                .map_err(|e| e.message)?;
        scopes = scopes.or(got_scopes);
        all.extend(channels_of(&reply));
        cursor = next_cursor(&reply);
        if cursor.is_none() {
            break;
        }
    }
    all.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((all, scopes))
}

/// Pages of DM conversations read from `users.conversations` (at most 2 pages = 400 DMs).
const DM_PAGES: usize = 2;

/// Uses 0 retries so a 429 never stalls the timeline; a `missing_scope` or transient failure returns an empty list so channel reads are never broken.
async fn fetch_dms(
    http: &reqwest::Client,
    cache: &TimelineCache,
    team_id: &str,
    token: &str,
    types: &str,
) -> (Vec<Channel>, Option<String>) {
    if cache.rate_limited(team_id) {
        return (Vec::new(), None);
    }
    let mut all = Vec::new();
    let mut cursor = None;
    let mut scopes = None;
    for _ in 0..DM_PAGES {
        let params = conversations_params(types, cursor.as_deref());
        match call_scoped_retrying(
            http,
            token,
            "users.conversations",
            Payload::Form(&params),
            0,
        )
        .await
        {
            Ok((reply, got_scopes)) => {
                scopes = scopes.or(got_scopes);
                all.extend(dms_of(&reply));
                cursor = next_cursor(&reply);
                if cursor.is_none() {
                    break;
                }
            }
            Err(e) => {
                if let Some(wait) = e.rate_limited {
                    cache.limit(team_id, wait);
                }
                break;
            }
        }
    }
    (all, scopes)
}

async fn resolve_dm_names(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    team_id: &str,
    token: &str,
    dms: &mut [Channel],
) {
    if dms.is_empty() {
        return;
    }
    let own = own_user_id(http, cache, team_id, token).await;
    // Fetch member IDs for group DMs (MPIM) concurrently without retrying 429s.
    let mpim_ids: Vec<String> = if cache.rate_limited(team_id) {
        Vec::new()
    } else {
        dms.iter()
            .filter(|d| d.kind == Some(ConversationKind::Mpim))
            .map(|d| d.id.clone())
            .collect()
    };
    let member_jobs = mpim_ids.into_iter().map(|cid| {
        let (http, token, cache, team_id) = (
            http.clone(),
            token.to_owned(),
            Arc::clone(cache),
            team_id.to_owned(),
        );
        async move {
            let form = [("channel", cid.clone()), ("limit", "20".to_owned())];
            let got = match call_scoped_retrying(
                &http,
                &token,
                "conversations.members",
                Payload::Form(&form),
                0,
            )
            .await
            {
                Ok((reply, _)) => reply["members"].as_array().map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .filter(|u| valid_channel(u))
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                }),
                Err(e) => {
                    if let Some(wait) = e.rate_limited {
                        cache.limit(&team_id, wait);
                    }
                    None
                }
            };
            (cid, got)
        }
    });
    let members_by_id: HashMap<String, Vec<String>> = run_limited(member_jobs, HISTORY_CONCURRENCY)
        .await
        .into_iter()
        .filter_map(|(cid, m)| m.map(|list| (cid, list)))
        .collect();

    let mut seen = HashSet::new();
    let mut wanted_ids = Vec::new();
    for dm in dms.iter() {
        if let Some(uid) = &dm.dm_user {
            if seen.insert(uid.clone()) {
                wanted_ids.push(uid.clone());
            }
        }
        if let Some(members) = members_by_id.get(&dm.id) {
            for uid in members {
                if own.as_deref() != Some(uid.as_str()) && seen.insert(uid.clone()) {
                    wanted_ids.push(uid.clone());
                }
            }
        }
    }
    let wanted: Vec<(String, String, String)> = needing_lookup(
        wanted_ids.into_iter(),
        |uid| cache.needs_lookup(team_id, uid),
        USER_LOOKUPS,
    )
    .into_iter()
    .map(|uid| (team_id.to_owned(), token.to_owned(), uid))
    .collect();
    if !wanted.is_empty() {
        lookup_users(http, cache, wanted).await;
    }

    for dm in dms.iter_mut() {
        match dm.kind {
            Some(ConversationKind::Im) => {
                if let Some(uid) = dm.dm_user.as_deref() {
                    dm.self_dm = own.as_deref() == Some(uid);
                    if let Some(user) = cache.user(team_id, uid) {
                        dm.name = user.name;
                        dm.icon_url = user.icon_url;
                    }
                }
            }
            Some(ConversationKind::Mpim) => {
                if let Some(members) = members_by_id.get(&dm.id) {
                    let others: Vec<&String> = members
                        .iter()
                        .filter(|uid| own.as_deref() != Some(uid.as_str()))
                        .collect();
                    let count = u32::try_from(others.len()).unwrap_or(u32::MAX);
                    dm.member_count = Some(count.max(1));
                    let names: Vec<String> = others
                        .iter()
                        .filter_map(|uid| cache.user(team_id, uid).map(|u| u.name))
                        .collect();
                    if !names.is_empty() {
                        dm.name = names.join("、");
                    }
                }
            }
            None => {}
        }
    }
}

const USERS_LIST_PAGES: usize = 3;
/// Max distinct users accepted by `conversations.open` (Slack's limit for a group DM).
const DM_USERS_MAX: usize = 8;

fn workspace_users_of(reply: &Value, own_id: Option<&str>) -> Vec<WorkspaceUser> {
    reply["members"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| {
            let id = u["id"].as_str().filter(|id| valid_channel(id))?;
            if u["deleted"] == true || u["is_bot"] == true || id == "USLACKBOT" {
                return None;
            }
            let profile = &u["profile"];
            let name = first_name(&[
                &profile["display_name"],
                &profile["real_name"],
                &u["real_name"],
                &u["name"],
            ])?;
            let icon = icon_url(profile["image_72"].as_str())
                .or_else(|| icon_url(profile["image_48"].as_str()));
            Some(WorkspaceUser {
                self_user: own_id == Some(id),
                id: id.to_owned(),
                name,
                icon_url: icon,
            })
        })
        .collect()
}

fn valid_dm_users(user_ids: &[String]) -> Result<Vec<String>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in user_ids {
        if !valid_channel(id) {
            return Err(BAD_TARGET.into());
        }
        if seen.insert(id.as_str()) {
            out.push(id.clone());
        }
    }
    if out.is_empty() || out.len() > DM_USERS_MAX {
        return Err(BAD_TARGET.into());
    }
    Ok(out)
}

#[tauri::command]
pub async fn slack_users(
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
) -> Result<Vec<WorkspaceUser>, String> {
    let command = "slack_users";
    if token_key(&team_id).is_err() {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    if let Some(cached) = state
        .workspace_users
        .lock()
        .unwrap()
        .get(&team_id)
        .filter(|(at, _)| channels_fresh(at.elapsed()))
        .map(|(_, list)| list.clone())
    {
        return Ok(cached);
    }
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    if is_bot_token(&token) {
        return Err(log_failure(command, &team_id, BOT_TOKEN));
    }
    let own = own_user_id(auth.http(), &state.timeline, &team_id, &token).await;
    let mut all = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..USERS_LIST_PAGES {
        let mut params = vec![("limit", "200".to_owned())];
        if let Some(c) = cursor.as_deref() {
            params.push(("cursor", c.to_owned()));
        }
        let reply = call(auth.http(), &token, "users.list", Payload::Form(&params))
            .await
            .map_err(|e| log_failure(command, &team_id, e))?;
        all.extend(workspace_users_of(&reply, own.as_deref()));
        cursor = next_cursor(&reply);
        if cursor.is_none() {
            break;
        }
    }
    all.sort_by_cached_key(|u| (u.name.to_lowercase(), u.id.clone()));
    state
        .workspace_users
        .lock()
        .unwrap()
        .insert(team_id, (Instant::now(), all.clone()));
    Ok(all)
}

#[tauri::command]
pub async fn slack_open_dm(
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    user_ids: Vec<String>,
) -> Result<SideChannel, String> {
    let command = "slack_open_dm";
    if token_key(&team_id).is_err() {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let users = valid_dm_users(&user_ids).map_err(|e| log_failure(command, &team_id, e))?;
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    if is_bot_token(&token) {
        return Err(log_failure(command, &team_id, BOT_TOKEN));
    }
    let joined = users.join(",");
    let form = [("users", joined), ("return_im", "true".to_owned())];
    let reply = call(
        auth.http(),
        &token,
        "conversations.open",
        Payload::Form(&form),
    )
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    let ch_val = &reply["channel"];
    let mut dm = match dm_from_value(ch_val) {
        Some(mut parsed) => {
            parsed.is_open = true;
            parsed
        }
        None => {
            let id = ch_val["id"]
                .as_str()
                .filter(|id| valid_channel(id))
                .ok_or_else(|| log_failure(command, &team_id, "DM を開けませんでした"))?;
            let is_mpim = users.len() > 1;
            Channel {
                id: id.to_owned(),
                name: if is_mpim {
                    mpim_fallback_name(ch_val)
                } else {
                    users[0].clone()
                },
                private: true,
                kind: Some(if is_mpim {
                    ConversationKind::Mpim
                } else {
                    ConversationKind::Im
                }),
                dm_user: (!is_mpim).then(|| users[0].clone()),
                icon_url: None,
                member_count: is_mpim.then(|| u32::try_from(users.len()).unwrap_or(u32::MAX)),
                self_dm: false,
                is_open: true,
            }
        }
    };
    let mut slice = [dm];
    resolve_dm_names(auth.http(), &state.timeline, &team_id, &token, &mut slice).await;
    dm = slice.into_iter().next().unwrap();
    upsert_kept_channel(&state.channels, &team_id, dm.clone());
    Ok(SideChannel {
        id: dm.id,
        name: dm.name,
        private: dm.private,
        unread: 0,
        kind: dm.kind,
        icon_url: dm.icon_url,
        member_count: dm.member_count,
        self_dm: dm.self_dm.then_some(true),
    })
}

#[tauri::command]
pub async fn slack_channels(
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    refresh: bool,
) -> Result<Vec<Channel>, String> {
    let command = "slack_channels";
    if !refresh {
        if let Some(list) = fresh_channels(&state.channels, &team_id) {
            return Ok(list.into_iter().filter(|c| !c.is_dm()).collect());
        }
    }
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let list = fetch_and_keep_channels(
        auth.http(),
        &state.channels,
        &state.timeline,
        &team_id,
        &token,
    )
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    Ok(list.into_iter().filter(|c| !c.is_dm()).collect())
}

/// A workspace's channel list and when a full fetch completed (`None` when seeded only by a single DM upsert), by `team_id`.
type ChannelCache = Mutex<HashMap<String, (Option<Instant>, Vec<Channel>)>>;

fn fresh_channels(cache: &ChannelCache, team_id: &str) -> Option<Vec<Channel>> {
    cache
        .lock()
        .unwrap()
        .get(team_id)
        .filter(|(at, _)| at.is_some_and(|t| channels_fresh(t.elapsed())))
        .map(|(_, list)| list.clone())
}

async fn fetch_and_keep_channels(
    http: &reqwest::Client,
    cache: &ChannelCache,
    timeline: &Arc<TimelineCache>,
    team_id: &str,
    token: &str,
) -> Result<Vec<Channel>, String> {
    let (mut list, ch_scopes) = fetch_channels(http, token).await?;
    if let Some(s) = ch_scopes {
        timeline.put_scopes(team_id, &s);
    }
    let remembered_scopes = timeline.scopes(team_id);
    if let Some(dm_types) = dm_types_for_scopes(remembered_scopes.as_deref()) {
        let (raw_dms, dm_scopes) = fetch_dms(http, timeline, team_id, token, dm_types).await;
        if let Some(s) = dm_scopes {
            timeline.put_scopes(team_id, &s);
        }
        let unread_ids: HashSet<String> = timeline
            .team_messages(team_id)
            .into_iter()
            .filter(|m| unread_by_cache(timeline, m))
            .map(|m| m.channel)
            .collect();
        let mut dms = filter_dms(raw_dms, &unread_ids);
        resolve_dm_names(http, timeline, team_id, token, &mut dms).await;
        list.extend(dms);
    }
    cache
        .lock()
        .unwrap()
        .insert(team_id.to_owned(), (Some(Instant::now()), list.clone()));
    Ok(list)
}

pub fn check_message_url(url: &str) -> Result<(), String> {
    parse_url(url)?.message_ts.ok_or(BAD_MESSAGE_URL)?;
    Ok(())
}

async fn read_replies(
    http: &reqwest::Client,
    token: &str,
    team: &str,
    params: Vec<(&'static str, String)>,
) -> Result<Value, String> {
    call(http, token, "conversations.replies", Payload::Form(&params))
        .await
        .map_err(|e| read_error(e, team))
}

struct Pages {
    pages: Vec<Value>,
    more: bool,
}

/// A later page that cannot be read ends the read there (logged): what was read is used and `more` is true. The first page failing is an error.
async fn read_pages(
    http: &reqwest::Client,
    command: &str,
    token: &str,
    workspace: &Workspace,
    channel: &str,
    thread_ts: &str,
    keep: fn(&Value) -> Value,
) -> Result<Pages, String> {
    let mut pages: Vec<Value> = Vec::new();
    let mut seen = HashSet::new();
    let mut cursor = None;
    let mut more;
    let mut read_pages = 0;
    loop {
        let reply = match read_replies(
            http,
            token,
            &workspace.team,
            replies_params(channel, thread_ts, None, cursor.as_deref()),
        )
        .await
        {
            Ok(reply) => reply,
            // A later page that cannot be read ends the read there: what was read is used, and the rest counts as unread.
            Err(e) if read_pages > 0 => {
                log_failure(command, &workspace.team_id, e);
                more = true;
                break;
            }
            Err(e) => return Err(e),
        };
        add_page(&mut pages, &mut seen, &reply["messages"], keep);
        read_pages += 1;
        cursor = next_cursor(&reply);
        more = truncated(&reply);
        if cursor.is_none() || read_pages == REPLY_PAGES {
            break;
        }
    }
    Ok(Pages { pages, more })
}

/// The mentions of the linked message's headline are named from what `state` already holds (no call to Slack for them).
pub async fn message_context(
    dir: &Path,
    http: &reqwest::Client,
    state: &SlackState,
    url: &str,
) -> Result<Thread, String> {
    let link = parse_url(url)?;
    let message_ts = link.message_ts.ok_or(BAD_MESSAGE_URL)?;
    let thread_ts = link.thread_ts.unwrap_or_else(|| message_ts.clone());
    let workspaces = load_workspaces(dir).await?;
    let workspace = workspace_for_host(&workspaces, &link.host).ok_or(NO_WORKSPACE)?;
    let token = token_of(&workspace.team_id).await?;
    let Pages { pages, more } = read_pages(
        http,
        "slack_message_context",
        &token,
        workspace,
        &link.channel,
        &thread_ts,
        slim,
    )
    .await?;
    let alone = if more && !pages.iter().any(|m| m["ts"] == message_ts) {
        let reply = read_replies(
            http,
            &token,
            &workspace.team,
            replies_params(&link.channel, &thread_ts, Some(&message_ts), None),
        )
        .await?;
        reply["messages"].as_array().cloned().unwrap_or_default()
    } else {
        Vec::new()
    };
    let reply_count = pages
        .first()
        .filter(|m| m["ts"] == thread_ts)
        .and_then(|m| m["reply_count"].as_u64());
    let unread = unread_replies(
        more,
        reply_count,
        pages.len().saturating_sub(1),
        alone.iter().any(|m| m["ts"] == message_ts),
    );
    let name_of = |id: &str| state.timeline.name_of(&workspace.team_id, id);
    thread_of(&pages, &alone, &message_ts, unread, &name_of).ok_or_else(|| NO_MESSAGE.to_owned())
}

/// The text goes to Slack only here, on the user's click.
async fn send_post(
    http: &reqwest::Client,
    command: &str,
    team_id: &str,
    channel: &str,
    thread_ts: Option<&str>,
    text: &str,
    form: PostForm,
) -> Result<(), String> {
    if token_key(team_id).is_err()
        || !valid_channel(channel)
        || thread_ts.is_some_and(|t| !valid_ts(t))
    {
        return Err(log_failure(command, team_id, BAD_TARGET));
    }
    let text = sent_text(text, form).map_err(|e| log_failure(command, team_id, e))?;
    let token = token_of(team_id)
        .await
        .map_err(|e| log_failure(command, team_id, e))?;
    let mut message = json!({
        "channel": channel,
        "text": text,
        "unfurl_links": false,
        "unfurl_media": false,
    });
    if let Some(ts) = thread_ts {
        message["thread_ts"] = ts.into();
    }
    call(http, &token, "chat.postMessage", Payload::Json(&message))
        .await
        .map_err(|e| log_failure(command, team_id, e))?;
    Ok(())
}

// Nothing about messages is saved to disk (S-5, S-6, S-7).

const UNREAD_PER_CHANNEL: usize = 10;
const WATCH_BUDGET: usize = 20;
const THREAD_BUDGET: usize = 20;
const UNREPLIED_MAX: usize = 20;
const THREAD_RECHECK: Duration = Duration::from_secs(3600);

const THREAD_SEEN_MAX: usize = 500;
const INFO_BUDGET: usize = 40;
const HISTORY_LIMIT: &str = "20";
const CHANNEL_HISTORY_LIMIT: &str = "50";
const HISTORY_CONCURRENCY: usize = 4;
/// The most channels of one workspace whose `conversations.history` one read asks for (Tier 3 allows about 50 a minute).
const HISTORY_BUDGET: usize = 40;
/// `users.info` calls at the same time, and the most one list or thread makes: the users past it are asked about by the next read.
const USER_CONCURRENCY: usize = 4;
const USER_LOOKUPS: usize = 40;
const USER_TTL: Duration = Duration::from_secs(60 * 60);
const USER_MISS_TTL: Duration = Duration::from_secs(5 * 60);
const REFRESH_MIN_SECS: u32 = 120;
const REFRESH_BUSY_SECS: u32 = 60;
/// The wait that replaces `REFRESH_MIN_SECS` while every workspace is connected by Socket Mode (S-16): the events keep the list current, and this read catches what they do not carry (a channel read on another device).
const REFRESH_LIVE_SECS: u32 = 300;
const RATE_LIMIT_DEFAULT: Duration = Duration::from_secs(60);
const RATE_LIMIT_MAX: Duration = Duration::from_secs(10 * 60);
/// The most people shown as having replied in a thread (S-5); Slack lists at most 5 in `reply_users` too.
const REPLIERS_MAX: usize = 5;
pub(crate) const UNKNOWN_NAME: &str = "不明";
const SLACK_HOME: &str = "https://slack.com/";
const FILE_IMAGES_MAX: usize = 20;

/// `text` is plain text (`plain_text`), never markup.
/// `thread_ts` is set only for a reply that was also sent to the channel; open its thread with `thread_ts ?? ts`.
#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TimelineMessage {
    team_id: String,
    team: String,
    workspace_url: Option<String>,
    channel: String,
    channel_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    channel_kind: Option<ConversationKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    channel_icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    channel_member_count: Option<u32>,
    ts: String,
    thread_ts: Option<String>,
    user: Option<String>,
    name: String,
    icon_url: Option<String>,
    text: String,
    rich: Rich,
    blocks: Vec<ThreadBlock>,
    show_text: bool,
    attachments: Vec<ThreadAttachment>,
    reactions: Vec<Reaction>,
    reply_count: u32,
    repliers: Vec<Replier>,
    latest_reply: Option<String>,
    permalink: String,
    slack_link: Option<String>,
    has_files: bool,
    unread: bool,
    watch: Option<WatchMark>,
    unread_replies: Option<UnreadReplies>,
    thread_reply: Option<ThreadReply>,
}

/// The icon address is an https one of an allowed host (`icon_url`).
#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Replier {
    name: String,
    icon_url: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ThreadReply {
    parent: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    emoji: String,
    count: u32,
    name: String,
    /// The image of a custom emoji: `https://…` of an allowed host (`icon_host_ok`), once `emoji.list` said so; the screen fetches it as it fetches an icon. `None`: `emoji` is drawn.
    image: Option<String>,
    /// The people who gave it are not kept: this is all the screen gets of them.
    mine: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct CatalogEmoji {
    name: String,
    emoji: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct CatalogCustom {
    name: String,
    image: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct EmojiCatalog {
    standard: Vec<CatalogEmoji>,
    custom: Vec<CatalogCustom>,
}

/// `uncounted`: the thread is longer than the page that was read and its newest reply is after the position, so `count` says nothing (it is 0).
#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct UnreadReplies {
    count: u32,
    uncounted: bool,
    share: u32,
    /// May be past `replies` when `uncounted`.
    latest_ts: String,
    replies: Vec<TimelineReply>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TimelineReply {
    ts: String,
    name: String,
    icon_url: Option<String>,
    text: String,
    rich: Rich,
    blocks: Vec<ThreadBlock>,
    show_text: bool,
    attachments: Vec<ThreadAttachment>,
    slack_link: Option<String>,
    has_files: bool,
}

#[derive(Serialize, Debug, PartialEq, Clone, Copy)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum WatchStatus {
    Ok,
    Pending,
    /// Slack says the thread cannot be read (deleted, or the user left the channel): the row stays so that it can be taken off.
    Unreadable,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct WatchMark {
    new_replies: u32,
    /// The thread has new replies that could not be counted (it is longer than the first page `conversations.replies` gave and its newest reply is after the last one seen): the row says so without a number.
    uncounted: bool,
    status: WatchStatus,
    unread_to: Option<String>,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TimelineFailure {
    team_id: String,
    team: String,
    error: String,
}

#[derive(Serialize, Debug, PartialEq, Clone)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct TimelineMissing {
    team_id: String,
    team: String,
    scopes: Vec<&'static str>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    messages: Vec<TimelineMessage>,
    watched: Vec<TimelineMessage>,
    failed: Vec<TimelineFailure>,
    missing: Vec<TimelineMissing>,
    refresh_secs: u32,
    pending_channels: u32,
    /// The unread messages among all the messages held (not only the ones listed), channels kept off the list left out, and the unread replies (S-14; a thread that cannot be counted counts 1); the sidebar's badge.
    unread_total: u32,
    unread_channels: Vec<UnreadChannel>,
    side: Vec<SideWorkspace>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct SideChannel {
    id: String,
    name: String,
    private: bool,
    unread: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    kind: Option<ConversationKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    member_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    self_dm: Option<bool>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct SideWorkspace {
    team_id: String,
    team: String,
    channels: Vec<SideChannel>,
}

/// An attached file of a thread's message. `thumb_url` is set only for an image Slack serves a 360px preview of;
#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ThreadFile {
    id: String,
    name: String,
    mimetype: String,
    thumb_url: Option<String>,
    permalink: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessage {
    ts: String,
    user: Option<String>,
    name: String,
    icon_url: Option<String>,
    /// It goes to Claude; the screen does not draw it.
    text: String,
    rich: Rich,
    files: Vec<ThreadFile>,
    blocks: Vec<ThreadBlock>,
    show_text: bool,
    attachments: Vec<ThreadAttachment>,
    slack_link: Option<String>,
    sentry: Option<SentryIssue>,
    reactions: Vec<Reaction>,
    /// The screen asks for them only when the user presses "画像を表示".
    image_urls: Vec<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct SlackThread {
    team_id: String,
    channel: String,
    ts: String,
    messages: Vec<ThreadMessage>,
    truncated: bool,
}

#[derive(Debug, PartialEq, Clone)]
struct SlackUser {
    name: String,
    icon_url: Option<String>,
}

#[derive(Debug, PartialEq, Clone)]
struct Raw {
    team_id: String,
    channel: String,
    channel_name: String,
    channel_kind: Option<ConversationKind>,
    channel_icon_url: Option<String>,
    channel_member_count: Option<u32>,
    ts: String,
    thread_ts: Option<String>,
    user: Option<String>,
    bot: Option<SlackUser>,
    text: String,
    reply_count: u32,
    reply_users: Vec<String>,
    latest_reply: Option<String>,
    has_files: bool,
    broadcast: Option<Broadcast>,
    /// The fields the screen draws (`list_slim`, or `thread_slim` for a row of the history), shared: a read clones every message it holds, and only the rows listed are drawn.
    source: Arc<Value>,
}

#[derive(Debug, PartialEq, Clone)]
struct Broadcast {
    parent_text: Option<String>,
}

type UserCache = HashMap<(String, String), (Instant, Option<SlackUser>)>;

type GroupCache = HashMap<String, (Instant, Option<HashMap<String, String>>)>;

/// The custom emoji of a workspace as `emoji.list` gives them: the name -> an image address, or `alias:` and the name it stands for.
type EmojiList = HashMap<String, String>;

type EmojiCache = HashMap<String, (Instant, Option<Arc<EmojiList>>)>;

type History = HashMap<String, (Instant, Vec<Raw>)>;
type TeamsHistory = HashMap<(String, String), (Instant, Vec<Raw>)>;

type WatchKey = (String, String, String);

#[derive(Debug, PartialEq, Clone)]
enum WatchRead {
    Thread {
        parent: Box<Raw>,
        replies: Vec<String>,
        latest_reply: Option<String>,
        truncated: bool,
    },
    Unreadable,
}

#[derive(Debug, PartialEq, Clone)]
struct WatchEntry {
    checked: Instant,
    read: Option<WatchRead>,
}

#[derive(Debug, PartialEq, Clone)]
struct ThreadRead {
    parent: Raw,
    /// Slack's read position of the thread; `None` unless the parent says `subscribed: true` with a usable `last_read`: such a thread has no unread reply.
    last_read: Option<String>,
    unread_ts: Vec<String>,
    replies: Vec<Raw>,
    latest_reply: Option<String>,
    truncated: bool,
}

#[derive(Debug, PartialEq, Clone)]
struct ThreadEntry {
    checked: Instant,
    reply_count: Option<u32>,
    read: Option<ThreadRead>,
}

/// In memory only.
#[derive(Default)]
struct TimelineCache {
    users: Mutex<UserCache>,
    groups: Mutex<GroupCache>,
    emoji: Mutex<EmojiCache>,
    /// One `emoji.list` request of a workspace runs at a time, so that a second call waits for the first one's answer.
    emoji_gates: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    history: Mutex<TeamsHistory>,
    limited_until: Mutex<HashMap<String, Instant>>,
    /// The same for `conversations.info`, whose limit is the method's own: a 429 there does not stop the history reads.
    info_limited_until: Mutex<HashMap<String, Instant>>,
    notice: Mutex<(Vec<TimelineFailure>, Vec<TimelineMissing>)>,
    read_marks: Mutex<HashMap<(String, String), (String, Instant)>>,
    /// Set whether or not the call gave a `last_read`.
    info_asked: Mutex<HashMap<(String, String), Instant>>,
    /// team -> the scopes the token had when it last answered, so that a round that reads nothing still knows them.
    scopes: Mutex<HashMap<String, String>>,
    /// team -> the ID of the user the token is (`auth.test`), so that the icons do not ask again.
    own: Mutex<HashMap<String, String>>,
    watch: Mutex<HashMap<WatchKey, WatchEntry>>,
    threads: Mutex<HashMap<WatchKey, ThreadEntry>>,
    replies_limited_until: Mutex<HashMap<String, Instant>>,
}

impl TimelineCache {
    fn forget(&self, team_id: &str) {
        self.users.lock().unwrap().retain(|(t, _), _| t != team_id);
        self.groups.lock().unwrap().remove(team_id);
        self.emoji.lock().unwrap().remove(team_id);
        self.emoji_gates.lock().unwrap().remove(team_id);
        self.history
            .lock()
            .unwrap()
            .retain(|(t, _), _| t != team_id);
        self.limited_until.lock().unwrap().remove(team_id);
        self.info_limited_until.lock().unwrap().remove(team_id);
        {
            let mut notice = self.notice.lock().unwrap();
            notice.0.retain(|f| f.team_id != team_id);
            notice.1.retain(|m| m.team_id != team_id);
        }
        self.read_marks
            .lock()
            .unwrap()
            .retain(|(t, _), _| t != team_id);
        self.info_asked
            .lock()
            .unwrap()
            .retain(|(t, _), _| t != team_id);
        self.scopes.lock().unwrap().remove(team_id);
        self.own.lock().unwrap().remove(team_id);
        self.watch
            .lock()
            .unwrap()
            .retain(|(t, _, _), _| t != team_id);
        self.threads
            .lock()
            .unwrap()
            .retain(|(t, _, _), _| t != team_id);
        self.replies_limited_until.lock().unwrap().remove(team_id);
    }

    fn watch_entry(&self, key: &WatchKey) -> Option<WatchEntry> {
        self.watch.lock().unwrap().get(key).cloned()
    }

    fn watch_checked(&self, keys: &[WatchKey]) -> Vec<Option<Instant>> {
        let kept = self.watch.lock().unwrap();
        keys.iter()
            .map(|k| kept.get(k).map(|e| e.checked))
            .collect()
    }

    fn record_watch(&self, key: WatchKey, read: Option<WatchRead>) {
        let mut kept = self.watch.lock().unwrap();
        let before = kept.remove(&key).and_then(|e| e.read);
        kept.insert(
            key,
            WatchEntry {
                checked: Instant::now(),
                read: read.or(before),
            },
        );
    }

    fn prune_watch(&self, keep: &[WatchKey]) {
        self.watch.lock().unwrap().retain(|k, _| keep.contains(k));
    }

    #[cfg(test)]
    fn thread_entry(&self, key: &WatchKey) -> Option<ThreadEntry> {
        self.threads.lock().unwrap().get(key).cloned()
    }

    fn record_thread(&self, key: WatchKey, reply_count: u32, read: Option<ThreadRead>) {
        self.threads.lock().unwrap().insert(
            key,
            ThreadEntry {
                checked: Instant::now(),
                reply_count: Some(reply_count),
                read,
            },
        );
    }

    /// Notes a check that failed: what the last good one found stays, and the thread does not keep the front of the queue.
    fn record_thread_failure(&self, key: WatchKey) {
        let mut kept = self.threads.lock().unwrap();
        let (reply_count, read) = kept
            .remove(&key)
            .map_or((None, None), |e| (e.reply_count, e.read));
        kept.insert(
            key,
            ThreadEntry {
                checked: Instant::now(),
                reply_count,
                read,
            },
        );
    }

    fn prune_threads(&self, keep: &[WatchKey]) {
        let keep: HashSet<&WatchKey> = keep.iter().collect();
        self.threads.lock().unwrap().retain(|k, _| keep.contains(k));
    }

    fn limit_replies(&self, team_id: &str, wait: Duration) {
        stop_until(&self.replies_limited_until, team_id, wait);
    }

    fn replies_limited(&self, team_id: &str) -> bool {
        stopped(&self.replies_limited_until, team_id)
    }

    fn own_user(&self, team_id: &str) -> Option<String> {
        self.own.lock().unwrap().get(team_id).cloned()
    }

    fn put_own_user(&self, team_id: &str, user: &str) {
        self.own
            .lock()
            .unwrap()
            .insert(team_id.to_owned(), user.to_owned());
    }

    fn user(&self, team_id: &str, user: &str) -> Option<SlackUser> {
        let users = self.users.lock().unwrap();
        users
            .get(&(team_id.to_owned(), user.to_owned()))
            .and_then(|(_, found)| found.clone())
    }

    fn needs_lookup(&self, team_id: &str, user: &str) -> bool {
        let users = self.users.lock().unwrap();
        users
            .get(&(team_id.to_owned(), user.to_owned()))
            .is_none_or(|(at, found)| !user_fresh(at.elapsed(), found.is_some()))
    }

    fn put_user(&self, team_id: &str, user: &str, found: Option<SlackUser>) {
        self.users.lock().unwrap().insert(
            (team_id.to_owned(), user.to_owned()),
            (Instant::now(), found),
        );
    }

    fn name_of(&self, team_id: &str, id: &str) -> Option<String> {
        self.user(team_id, id)
            .map(|u| u.name)
            .or_else(|| self.group_handle(team_id, id))
    }

    fn group_handle(&self, team_id: &str, group: &str) -> Option<String> {
        let groups = self.groups.lock().unwrap();
        groups.get(team_id)?.1.as_ref()?.get(group).cloned()
    }

    fn needs_groups(&self, team_id: &str) -> bool {
        let groups = self.groups.lock().unwrap();
        groups
            .get(team_id)
            .is_none_or(|(at, found)| !user_fresh(at.elapsed(), found.is_some()))
    }

    fn put_groups(&self, team_id: &str, found: Option<HashMap<String, String>>) {
        self.groups
            .lock()
            .unwrap()
            .insert(team_id.to_owned(), (Instant::now(), found));
    }

    fn custom_emoji(&self, team_id: &str) -> Arc<EmojiList> {
        let emoji = self.emoji.lock().unwrap();
        emoji
            .get(team_id)
            .and_then(|(_, found)| found.clone())
            .unwrap_or_default()
    }

    fn needs_emoji(&self, team_id: &str) -> bool {
        let emoji = self.emoji.lock().unwrap();
        emoji
            .get(team_id)
            .is_none_or(|(at, found)| !user_fresh(at.elapsed(), found.is_some()))
    }

    fn emoji_gate(&self, team_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(
            self.emoji_gates
                .lock()
                .unwrap()
                .entry(team_id.to_owned())
                .or_default(),
        )
    }

    fn put_emoji(&self, team_id: &str, found: Option<EmojiList>) {
        self.emoji
            .lock()
            .unwrap()
            .insert(team_id.to_owned(), (Instant::now(), found.map(Arc::new)));
    }

    fn team_history(&self, team_id: &str) -> History {
        self.history
            .lock()
            .unwrap()
            .iter()
            .filter(|((t, _), _)| t == team_id)
            .map(|((_, channel), kept)| (channel.clone(), kept.clone()))
            .collect()
    }

    fn team_messages(&self, team_id: &str) -> Vec<Raw> {
        self.history
            .lock()
            .unwrap()
            .iter()
            .filter(|((t, _), _)| t == team_id)
            .flat_map(|(_, (_, messages))| messages.iter().cloned())
            .collect()
    }

    /// A channel of `joined` that was read after that (by an event of Socket Mode, S-16) keeps what that read gave: the full read's copy of it is older.
    fn replace_history(
        &self,
        team_id: &str,
        kept: History,
        started: Instant,
        joined: &HashSet<&str>,
    ) {
        let mut history = self.history.lock().unwrap();
        let current = history
            .iter()
            .filter(|((t, _), _)| t == team_id)
            .map(|((_, channel), read)| (channel, read));
        let kept = keep_newer(kept, current, started, joined);
        history.retain(|(t, _), _| t != team_id);
        history.extend(
            kept.into_iter()
                .map(|(channel, read)| ((team_id.to_owned(), channel), read)),
        );
    }

    /// `at` is when the call began (a read of the channel alone, after an event of Socket Mode),
    /// so that a full read that began after it is not taken for older than it.
    fn put_channel_history(&self, team_id: &str, channel: &str, messages: Vec<Raw>, at: Instant) {
        self.history
            .lock()
            .unwrap()
            .insert((team_id.to_owned(), channel.to_owned()), (at, messages));
    }

    fn limit(&self, team_id: &str, wait: Duration) {
        stop_until(&self.limited_until, team_id, wait);
    }

    fn rate_limited(&self, team_id: &str) -> bool {
        stopped(&self.limited_until, team_id)
    }

    fn put_notice(&self, failed: &[TimelineFailure], missing: &[TimelineMissing]) {
        *self.notice.lock().unwrap() = (failed.to_vec(), missing.to_vec());
    }

    fn notice_of(&self, workspaces: &[Workspace]) -> (Vec<TimelineFailure>, Vec<TimelineMissing>) {
        let (failed, missing) = &*self.notice.lock().unwrap();
        let connected = |team: &str| workspaces.iter().any(|w| w.team_id == team);
        (
            failed
                .iter()
                .filter(|f| connected(&f.team_id))
                .cloned()
                .collect(),
            missing
                .iter()
                .filter(|m| connected(&m.team_id))
                .cloned()
                .collect(),
        )
    }

    fn limit_info(&self, team_id: &str, wait: Duration) {
        stop_until(&self.info_limited_until, team_id, wait);
    }

    fn info_limited(&self, team_id: &str) -> bool {
        stopped(&self.info_limited_until, team_id)
    }

    fn last_read(&self, team_id: &str, channel: &str) -> Option<String> {
        self.read_marks
            .lock()
            .unwrap()
            .get(&(team_id.to_owned(), channel.to_owned()))
            .map(|(ts, _)| ts.clone())
    }

    fn info_asked_at(&self, team_id: &str) -> HashMap<String, Instant> {
        self.info_asked
            .lock()
            .unwrap()
            .iter()
            .filter(|((t, _), _)| t == team_id)
            .map(|((_, channel), at)| (channel.clone(), *at))
            .collect()
    }

    fn note_info_asked(&self, team_id: &str, channel: &str) {
        self.info_asked
            .lock()
            .unwrap()
            .insert((team_id.to_owned(), channel.to_owned()), Instant::now());
    }

    /// Keeps what Slack said, which also moves back when the user marked the channel unread there.
    /// The answer of a call that began at `started` is dropped when the kept value was set after that,
    /// by opening a message or by a call that began later, so that a slow old answer cannot move the position back.
    fn put_last_read_started(&self, team_id: &str, channel: &str, ts: &str, started: Instant) {
        let mut kept = self.read_marks.lock().unwrap();
        let key = (team_id.to_owned(), channel.to_owned());
        if kept.get(&key).is_some_and(|(_, set)| *set > started) {
            return;
        }
        kept.insert(key, (ts.to_owned(), Instant::now()));
    }

    fn advance_last_read(&self, team_id: &str, channel: &str, ts: &str) -> bool {
        let mut kept = self.read_marks.lock().unwrap();
        match kept.get_mut(&(team_id.to_owned(), channel.to_owned())) {
            Some((current, set)) if moves_forward(Some(current), ts) => {
                *current = ts.to_owned();
                *set = Instant::now();
                true
            }
            _ => false,
        }
    }

    fn scopes(&self, team_id: &str) -> Option<String> {
        self.scopes.lock().unwrap().get(team_id).cloned()
    }

    fn put_scopes(&self, team_id: &str, scopes: &str) {
        self.scopes
            .lock()
            .unwrap()
            .insert(team_id.to_owned(), scopes.to_owned());
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
struct Hidden {
    team_id: String,
    channel: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct HiddenChannel {
    team_id: String,
    team: String,
    channel: String,
    name: String,
}

/// The entries with IDs that are valid, each once, in the order they came: what a file that was edited by hand may not guarantee.
fn clean_hidden(list: Vec<Hidden>) -> Vec<Hidden> {
    let mut seen = HashSet::new();
    list.into_iter()
        .filter(|h| token_key(&h.team_id).is_ok() && valid_channel(&h.channel))
        .filter(|h| seen.insert((h.team_id.clone(), h.channel.clone())))
        .collect()
}

/// The workspaces with IDs that are valid, each once, in the order they came: what a file that was edited by hand may not guarantee.
fn clean_folded(list: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.into_iter()
        .filter(|t| token_key(t).is_ok())
        .filter(|t| seen.insert(t.clone()))
        .collect()
}

fn with_hidden(mut list: Vec<Hidden>, add: Hidden) -> Vec<Hidden> {
    if !list.contains(&add) {
        list.push(add);
    }
    list
}

fn without_hidden(list: Vec<Hidden>, team_id: &str, channel: &str) -> Vec<Hidden> {
    list.into_iter()
        .filter(|h| !(h.team_id == team_id && h.channel == channel))
        .collect()
}

fn without_hidden_team(list: Vec<Hidden>, team_id: &str) -> Vec<Hidden> {
    list.into_iter().filter(|h| h.team_id != team_id).collect()
}

fn hidden_of(list: &[Hidden], team_id: &str) -> HashSet<String> {
    list.iter()
        .filter(|h| h.team_id == team_id)
        .map(|h| h.channel.clone())
        .collect()
}

fn visible_channels(list: Vec<Channel>, hidden: &HashSet<String>) -> Vec<Channel> {
    list.into_iter()
        .filter(|c| !hidden.contains(&c.id))
        .collect()
}

/// Also drops the messages a read kept before the channel was hidden.
fn visible_messages(all: Vec<Raw>, hidden: &[Hidden]) -> Vec<Raw> {
    all.into_iter()
        .filter(|m| {
            !hidden
                .iter()
                .any(|h| h.team_id == m.team_id && h.channel == m.channel)
        })
        .collect()
}

fn count_unread(messages: &[Raw], unread: impl Fn(&Raw) -> bool) -> u32 {
    u32::try_from(messages.iter().filter(|m| unread(m)).count()).unwrap_or(u32::MAX)
}

fn unread_by_channel(
    team: &str,
    held: &[Raw],
    threads: &[UnreadThread],
    unread: impl Fn(&Raw) -> bool,
) -> HashMap<String, u32> {
    let mut counts: HashMap<String, u32> = HashMap::new();
    for m in held.iter().filter(|m| m.team_id == team && unread(m)) {
        let n = counts.entry(m.channel.clone()).or_insert(0);
        *n = n.saturating_add(1);
    }
    for t in threads.iter().filter(|t| t.key.0 == team) {
        let n = counts.entry(t.key.1.clone()).or_insert(0);
        *n = n.saturating_add(t.unread.share());
    }
    counts
}

fn side_channels(
    list: &[Channel],
    hidden: &HashSet<String>,
    unread: &HashMap<String, u32>,
) -> Vec<SideChannel> {
    let mut channels: Vec<SideChannel> = list
        .iter()
        .filter(|c| !hidden.contains(&c.id))
        .map(|c| SideChannel {
            id: c.id.clone(),
            name: c.name.clone(),
            private: c.private,
            unread: unread.get(&c.id).copied().unwrap_or(0),
            kind: c.kind,
            icon_url: c.icon_url.clone(),
            member_count: c.member_count,
            self_dm: c.self_dm.then_some(true),
        })
        .collect();
    channels.sort_by_cached_key(|c| (c.name.to_lowercase(), c.id.clone()));
    channels
}

fn side_menu(
    channels: &ChannelCache,
    workspaces: &[Workspace],
    hidden: &[Hidden],
    held: &[Raw],
    threads: &[UnreadThread],
    unread: impl Fn(&Raw) -> bool,
) -> Vec<SideWorkspace> {
    workspaces
        .iter()
        .filter_map(|w| {
            let list = channels
                .lock()
                .unwrap()
                .get(&w.team_id)
                .map(|(_, list)| list.clone())?;
            let counts = unread_by_channel(&w.team_id, held, threads, &unread);
            Some(SideWorkspace {
                team_id: w.team_id.clone(),
                team: w.team.clone(),
                channels: side_channels(&list, &hidden_of(hidden, &w.team_id), &counts),
            })
        })
        .collect()
}

/// A thread the user watches (S-13): `ts` is the thread's own message, `seen_ts` the newest reply the user had seen when they last opened it (the thread's own `ts` when it had none).
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
struct Watched {
    team_id: String,
    channel: String,
    ts: String,
    seen_ts: String,
}

impl Watched {
    fn key(&self) -> WatchKey {
        (self.team_id.clone(), self.channel.clone(), self.ts.clone())
    }
}

/// The entries with IDs and timestamps that are valid, each thread once, in the order they came: what a file that was edited by hand may not guarantee.
/// A `seen_ts` that is not a timestamp becomes the thread's own `ts`.
fn clean_watched(list: Vec<Watched>) -> Vec<Watched> {
    let mut seen = HashSet::new();
    list.into_iter()
        .filter(|w| token_key(&w.team_id).is_ok() && valid_channel(&w.channel) && valid_ts(&w.ts))
        .map(|mut w| {
            if !valid_ts(&w.seen_ts) {
                w.seen_ts = w.ts.clone();
            }
            w
        })
        .filter(|w| seen.insert(w.key()))
        .collect()
}

fn with_watched(mut list: Vec<Watched>, add: Watched) -> Vec<Watched> {
    if !list.iter().any(|w| w.key() == add.key()) {
        list.push(add);
    }
    list
}

fn take_watched(list: Vec<Watched>, key: &WatchKey) -> (Vec<Watched>, Option<String>) {
    let mut taken = None;
    let rest = list
        .into_iter()
        .filter(|w| {
            let same = &w.key() == key;
            if same {
                taken = Some(w.seen_ts.clone());
            }
            !same
        })
        .collect();
    (rest, taken)
}

fn without_watched_team(list: Vec<Watched>, team_id: &str) -> Vec<Watched> {
    list.into_iter().filter(|w| w.team_id != team_id).collect()
}

fn with_seen(list: Vec<Watched>, key: &WatchKey, seen: &str) -> (Vec<Watched>, bool) {
    let mut moved = false;
    let list = list
        .into_iter()
        .map(|mut w| {
            if &w.key() == key && ts_key(seen) > ts_key(&w.seen_ts) {
                w.seen_ts = seen.to_owned();
                moved = true;
            }
            w
        })
        .collect();
    (list, moved)
}

fn thread_of_message(m: &Raw) -> &str {
    m.thread_ts.as_deref().unwrap_or(&m.ts)
}

fn in_watched_thread(m: &Raw, watched: &[Watched]) -> bool {
    watched
        .iter()
        .any(|w| w.team_id == m.team_id && w.channel == m.channel && w.ts == thread_of_message(m))
}

fn without_watched_threads(all: Vec<Raw>, watched: &[Watched]) -> Vec<Raw> {
    all.into_iter()
        .filter(|m| !in_watched_thread(m, watched))
        .collect()
}

fn choose_watch_checks(candidates: &[(WatchKey, Option<Instant>)], budget: usize) -> Vec<WatchKey> {
    let mut chosen: Vec<&(WatchKey, Option<Instant>)> = candidates.iter().collect();
    // `None` (never checked) sorts before every `Some`, and the sort keeps the given order among equals.
    chosen.sort_by_key(|(_, checked)| *checked);
    chosen
        .into_iter()
        .take(budget)
        .map(|(key, _)| key.clone())
        .collect()
}

/// Whether Slack's error code says the thread cannot be read at all (deleted, or the user is not in the channel any more), as opposed to a failure of the moment.
fn unreadable_code(code: &str) -> bool {
    matches!(
        code,
        "thread_not_found" | "channel_not_found" | "not_in_channel" | "message_not_found"
    )
}

fn watch_params(channel: &str, ts: &str) -> Vec<(&'static str, String)> {
    replies_params(channel, ts, None, None)
}

/// `Unreadable` when the answer does not hold the thread's own message. `latest_reply` is the message's own field (right also past the first page), else the newest reply read.
fn watch_read_of(
    reply: &Value,
    team_id: &str,
    channel: &Channel,
    thread_ts: &str,
    own: Option<&str>,
) -> WatchRead {
    let messages = reply["messages"].as_array().map_or(&[][..], Vec::as_slice);
    let Some(parent) = messages
        .iter()
        .find(|m| m["ts"] == thread_ts)
        .and_then(|m| raw_from(team_id, channel, m))
    else {
        return WatchRead::Unreadable;
    };
    let replies_of = || {
        messages
            .iter()
            .filter(|m| m["ts"] != thread_ts)
            .filter_map(|m| m["ts"].as_str().filter(|t| valid_ts(t)).map(|t| (m, t)))
    };
    let latest_reply = messages
        .iter()
        .find(|m| m["ts"] == thread_ts)
        .and_then(|m| m["latest_reply"].as_str())
        .filter(|t| valid_ts(t))
        .map(str::to_owned)
        .or_else(|| {
            replies_of()
                .map(|(_, t)| t)
                .max_by_key(|t| ts_key(t))
                .map(str::to_owned)
        });
    let replies = replies_of()
        .filter(|(m, _)| !(own.is_some() && m["user"].as_str() == own))
        .map(|(_, t)| t.to_owned())
        .collect();
    WatchRead::Thread {
        parent: Box::new(parent),
        replies,
        latest_reply,
        truncated: truncated(reply),
    }
}

fn thread_unread_to(
    w: &Watched,
    parent: Option<&Raw>,
    held: &[Raw],
    unread: impl Fn(&Raw) -> bool,
) -> Option<String> {
    held.iter()
        .filter(|m| {
            m.team_id == w.team_id && m.channel == w.channel && thread_of_message(m) == w.ts
        })
        .chain(parent)
        .filter(|m| unread(m))
        .map(|m| m.ts.as_str())
        .max_by_key(|t| ts_key(t))
        .map(str::to_owned)
}

fn seen_target(checked: Option<&str>, read: Option<&str>) -> Option<String> {
    [checked, read]
        .into_iter()
        .flatten()
        .max_by_key(|t| ts_key(t))
        .map(str::to_owned)
}

fn new_replies(replies: &[String], seen: &str) -> u32 {
    let n = replies.iter().filter(|t| ts_key(t) > ts_key(seen)).count();
    u32::try_from(n).unwrap_or(u32::MAX)
}

struct WatchRow {
    raw: Raw,
    unread: bool,
    mark: WatchMark,
    activity: (u64, u64),
}

fn watch_row(
    w: &Watched,
    entry: Option<&WatchEntry>,
    channel_name: &str,
    held: &[Raw],
    unread: impl Fn(&Raw) -> bool,
) -> WatchRow {
    let placeholder = || Raw {
        team_id: w.team_id.clone(),
        channel: w.channel.clone(),
        channel_name: channel_name.to_owned(),
        channel_kind: None,
        channel_icon_url: None,
        channel_member_count: None,
        ts: w.ts.clone(),
        thread_ts: None,
        user: None,
        bot: None,
        text: String::new(),
        reply_count: 0,
        reply_users: Vec::new(),
        latest_reply: None,
        has_files: false,
        broadcast: None,
        source: Arc::new(Value::Null),
    };
    let own = ts_key(&w.ts);
    match entry.and_then(|e| e.read.as_ref()) {
        Some(WatchRead::Thread {
            parent,
            replies,
            latest_reply,
            truncated,
        }) => {
            let mut raw = Raw::clone(parent);
            raw.channel_name = channel_name.to_owned();
            let uncounted = *truncated
                && latest_reply
                    .as_deref()
                    .is_some_and(|t| ts_key(t) > ts_key(&w.seen_ts));
            WatchRow {
                unread: unread(&raw),
                mark: WatchMark {
                    new_replies: if uncounted {
                        0
                    } else {
                        new_replies(replies, &w.seen_ts)
                    },
                    uncounted,
                    status: WatchStatus::Ok,
                    unread_to: thread_unread_to(w, Some(&raw), held, &unread),
                },
                activity: latest_reply.as_deref().map_or(own, |t| own.max(ts_key(t))),
                raw,
            }
        }
        read => WatchRow {
            raw: placeholder(),
            unread: false,
            mark: WatchMark {
                new_replies: 0,
                uncounted: false,
                status: if read.is_some() {
                    WatchStatus::Unreadable
                } else {
                    WatchStatus::Pending
                },
                unread_to: thread_unread_to(w, None, held, &unread).filter(|_| read.is_none()),
            },
            activity: own,
        },
    }
}

fn watch_rows(
    cache: &TimelineCache,
    channels: &ChannelCache,
    workspaces: &[Workspace],
    watched: &[Watched],
    held: &[Raw],
) -> Vec<WatchRow> {
    let mut rows: Vec<WatchRow> = watched
        .iter()
        .filter(|w| workspaces.iter().any(|x| x.team_id == w.team_id))
        .map(|w| {
            let name = kept_channel_name(channels, &w.team_id, &w.channel)
                .unwrap_or_else(|| w.channel.clone());
            watch_row(w, cache.watch_entry(&w.key()).as_ref(), &name, held, |m| {
                unread_by_cache(cache, m)
            })
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.activity));
    rows
}

/// How many rows of the watch section have not been checked yet (their thread is not read): the list is read sooner while there are any.
fn unchecked_watch_rows(rows: &[WatchRow]) -> usize {
    rows.iter()
        .filter(|r| r.mark.status == WatchStatus::Pending)
        .count()
}

type SeenThread = Watched;

/// The entries with IDs and timestamps that are all valid, each thread once, in the order they came: what a file that was edited by hand may not guarantee.
fn clean_seen(list: Vec<SeenThread>) -> Vec<SeenThread> {
    let mut seen = HashSet::new();
    list.into_iter()
        .filter(|s| {
            token_key(&s.team_id).is_ok()
                && valid_channel(&s.channel)
                && valid_ts(&s.ts)
                && valid_ts(&s.seen_ts)
        })
        .filter(|s| seen.insert(s.key()))
        .collect()
}

fn with_thread_seen(
    mut list: Vec<SeenThread>,
    moves: &[(WatchKey, String)],
) -> (Vec<SeenThread>, bool) {
    let mut moved = false;
    for (key, seen) in moves {
        match list.iter_mut().find(|s| &s.key() == key) {
            Some(kept) => {
                if ts_key(seen) > ts_key(&kept.seen_ts) {
                    kept.seen_ts.clone_from(seen);
                    moved = true;
                }
            }
            None => {
                list.push(SeenThread {
                    team_id: key.0.clone(),
                    channel: key.1.clone(),
                    ts: key.2.clone(),
                    seen_ts: seen.clone(),
                });
                moved = true;
            }
        }
    }
    if moved {
        list.sort_by_key(|s| std::cmp::Reverse(ts_key(&s.seen_ts)));
        list.truncate(THREAD_SEEN_MAX);
    }
    (list, moved)
}

/// The read state is on the parent (`subscribed`, `last_read`); a field that is missing simply gives no unread reply. A reply also sent to the channel is the channel's message (S-8), listed and counted there.
fn thread_read_of(
    reply: &Value,
    team_id: &str,
    channel: &Channel,
    thread_ts: &str,
    own: &str,
) -> Option<ThreadRead> {
    let messages = reply["messages"].as_array().map_or(&[][..], Vec::as_slice);
    let own_message = messages.iter().find(|m| m["ts"] == thread_ts)?;
    let parent = raw_from(team_id, channel, own_message)?;
    let last_read = (own_message["subscribed"] == true)
        .then(|| own_message["last_read"].as_str().filter(|t| valid_ts(t)))
        .flatten()
        .map(str::to_owned);
    let latest_reply = own_message["latest_reply"]
        .as_str()
        .filter(|t| valid_ts(t))
        .or_else(|| {
            messages
                .iter()
                .filter(|m| m["ts"] != thread_ts)
                .filter_map(|m| m["ts"].as_str().filter(|t| valid_ts(t)))
                .max_by_key(|t| ts_key(t))
        })
        .map(str::to_owned);
    let mut unread: Vec<Raw> = last_read.as_deref().map_or_else(Vec::new, |position| {
        messages
            .iter()
            .filter(|m| {
                m["ts"] != thread_ts
                    && m["subtype"] != "thread_broadcast"
                    && m["user"].as_str() != Some(own)
                    && m["ts"]
                        .as_str()
                        .is_some_and(|t| ts_key(t) > ts_key(position))
            })
            .filter_map(|m| raw_of(team_id, channel, m))
            .collect()
    });
    unread.sort_by_key(|m| ts_key(&m.ts));
    let unread_ts = unread.iter().map(|m| m.ts.clone()).collect();
    let replies = unread.split_off(unread.len().saturating_sub(UNREPLIED_MAX));
    Some(ThreadRead {
        parent,
        last_read,
        unread_ts,
        replies,
        latest_reply,
        truncated: truncated(reply),
    })
}

#[derive(Debug, PartialEq, Clone)]
struct ThreadUnread {
    count: u32,
    uncounted: bool,
    replies: Vec<Raw>,
    newest: String,
}

impl ThreadUnread {
    /// What the thread adds to the badge: a thread that cannot be counted counts 1.
    fn share(&self) -> u32 {
        if self.uncounted {
            1
        } else {
            self.count
        }
    }

    fn newest_key(&self) -> (u64, u64) {
        ts_key(&self.newest)
    }
}

/// What is unread of a thread, or `None` when nothing is: a thread longer than the page, whose newest reply is after the position, has replies that cannot be counted.
fn thread_unread(read: &ThreadRead, seen: Option<&str>) -> Option<ThreadUnread> {
    let position = seen_target(Some(read.last_read.as_deref()?), seen)?;
    let after = |t: &&str| ts_key(t) > ts_key(&position);
    let counted: Vec<&str> = read
        .unread_ts
        .iter()
        .map(String::as_str)
        .filter(|t| after(t))
        .collect();
    let beyond = read
        .latest_reply
        .as_deref()
        .filter(|_| read.truncated)
        .filter(|t| after(t));
    let newest = counted
        .iter()
        .copied()
        .chain(beyond)
        .max_by_key(|t| ts_key(t))?;
    let uncounted = beyond.is_some();
    Some(ThreadUnread {
        count: if uncounted {
            0
        } else {
            u32::try_from(counted.len()).unwrap_or(u32::MAX)
        },
        uncounted,
        replies: read
            .replies
            .iter()
            .filter(|m| after(&m.ts.as_str()))
            .cloned()
            .collect(),
        newest: newest.to_owned(),
    })
}

#[derive(Debug, PartialEq, Clone)]
struct UnreadThread {
    key: WatchKey,
    parent: Raw,
    unread: ThreadUnread,
}

fn unread_threads(
    cache: &TimelineCache,
    channels: &ChannelCache,
    workspaces: &[Workspace],
    hidden: &[Hidden],
    watched: &[Watched],
    seen: &[SeenThread],
) -> Vec<UnreadThread> {
    let seen: HashMap<WatchKey, &str> =
        seen.iter().map(|s| (s.key(), s.seen_ts.as_str())).collect();
    let kept = cache.threads.lock().unwrap();
    let mut found: Vec<UnreadThread> = kept
        .iter()
        .filter(|((team, channel, ts), _)| {
            workspaces.iter().any(|w| w.team_id == *team)
                && !hidden
                    .iter()
                    .any(|h| h.team_id == *team && h.channel == *channel)
                && !watched
                    .iter()
                    .any(|w| w.team_id == *team && w.channel == *channel && w.ts == *ts)
                && kept_channel_name(channels, team, channel).is_some()
        })
        .filter_map(|(key, entry)| {
            let read = entry.read.as_ref()?;
            Some(UnreadThread {
                key: key.clone(),
                parent: read.parent.clone(),
                unread: thread_unread(read, seen.get(key).copied())?,
            })
        })
        .collect();
    found.sort_by_key(|t| (std::cmp::Reverse(t.unread.newest_key()), t.key.clone()));
    found
}

#[derive(Debug, PartialEq, Clone)]
struct ThreadCandidate {
    key: WatchKey,
    reply_count: u32,
    last_count: Option<u32>,
    checked: Option<Instant>,
    has_unread: bool,
}

fn thread_candidates(
    cache: &TimelineCache,
    held: &[Raw],
    threads: &[UnreadThread],
    watched: &[Watched],
) -> Vec<ThreadCandidate> {
    let kept = cache.threads.lock().unwrap();
    let unread: HashSet<&WatchKey> = threads.iter().map(|t| &t.key).collect();
    let mut seen = HashSet::new();
    let mut candidate = |key: WatchKey, count: Option<u32>| {
        let entry = kept.get(&key);
        let reply_count = count
            .or_else(|| entry.and_then(|e| e.reply_count))
            .unwrap_or_default();
        seen.insert(key.clone()).then(|| ThreadCandidate {
            reply_count,
            last_count: entry.and_then(|e| e.reply_count),
            checked: entry.map(|e| e.checked),
            has_unread: unread.contains(&key),
            key,
        })
    };
    held.iter()
        .filter(|m| m.thread_ts.is_none() && m.reply_count > 0)
        .filter(|m| {
            !watched
                .iter()
                .any(|w| w.team_id == m.team_id && w.channel == m.channel && w.ts == m.ts)
        })
        .map(|m| {
            (
                (m.team_id.clone(), m.channel.clone(), m.ts.clone()),
                Some(m.reply_count),
            )
        })
        .chain(threads.iter().map(|t| (t.key.clone(), None)))
        .filter_map(|(key, count)| candidate(key, count))
        .collect()
}

/// How many threads were never checked: the list is read sooner while there are any, so that the first pass drains.
fn never_checked_threads(candidates: &[ThreadCandidate]) -> usize {
    candidates.iter().filter(|c| c.checked.is_none()).count()
}

fn choose_thread_checks(
    candidates: &[ThreadCandidate],
    budget: usize,
    now: Instant,
) -> Vec<(WatchKey, u32)> {
    let rank = |c: &ThreadCandidate| {
        if c.checked.is_none() {
            0
        } else if c.last_count != Some(c.reply_count) {
            1
        } else if c.has_unread {
            2
        } else {
            3
        }
    };
    let mut chosen: Vec<&ThreadCandidate> = candidates
        .iter()
        .filter(|c| {
            rank(c) < 3
                || c.checked
                    .is_some_and(|t| now.saturating_duration_since(t) >= THREAD_RECHECK)
        })
        .collect();
    // `None` (never checked) sorts before every `Some`, and the sort keeps the given order among equals.
    chosen.sort_by_key(|c| (rank(c), c.checked));
    chosen
        .into_iter()
        .take(budget)
        .map(|c| (c.key.clone(), c.reply_count))
        .collect()
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct UnreadChannel {
    team_id: String,
    channel: String,
    messages: u32,
    to: Option<String>,
    threads: Vec<UnreadThreadMark>,
}

#[derive(Serialize, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct UnreadThreadMark {
    ts: String,
    latest_ts: String,
}

fn channel_slot<'a>(
    channels: &'a mut Vec<UnreadChannel>,
    team: &str,
    channel: &str,
) -> &'a mut UnreadChannel {
    let at = channels
        .iter()
        .position(|c| c.team_id == team && c.channel == channel)
        .unwrap_or_else(|| {
            channels.push(UnreadChannel {
                team_id: team.to_owned(),
                channel: channel.to_owned(),
                messages: 0,
                to: None,
                threads: Vec::new(),
            });
            channels.len() - 1
        });
    &mut channels[at]
}

fn unread_channels(
    all: &[Raw],
    watched: &[Watched],
    threads: &[UnreadThread],
    unread: impl Fn(&Raw) -> bool,
) -> Vec<UnreadChannel> {
    let mut channels: Vec<UnreadChannel> = Vec::new();
    for m in all.iter().filter(|m| unread(m)) {
        let c = channel_slot(&mut channels, &m.team_id, &m.channel);
        if !in_watched_thread(m, watched) {
            c.messages = c.messages.saturating_add(1);
        }
        if c.to.as_deref().is_none_or(|to| ts_key(&m.ts) > ts_key(to)) {
            c.to = Some(m.ts.clone());
        }
    }
    for t in threads {
        let c = channel_slot(&mut channels, &t.key.0, &t.key.1);
        c.threads.push(UnreadThreadMark {
            ts: t.key.2.clone(),
            latest_ts: t.unread.newest.clone(),
        });
    }
    channels
}

fn hidden_channels(
    hidden: &[Hidden],
    workspaces: &[Workspace],
    name_of: impl Fn(&str, &str) -> Option<String>,
) -> Vec<HiddenChannel> {
    hidden
        .iter()
        .filter_map(|h| {
            let workspace = workspaces.iter().find(|w| w.team_id == h.team_id)?;
            Some(HiddenChannel {
                team_id: h.team_id.clone(),
                team: workspace.team.clone(),
                channel: h.channel.clone(),
                name: name_of(&h.team_id, &h.channel).unwrap_or_else(|| h.channel.clone()),
            })
        })
        .collect()
}

fn kept_channel(cache: &ChannelCache, team_id: &str, channel: &str) -> Option<Channel> {
    cache
        .lock()
        .unwrap()
        .get(team_id)
        .and_then(|(_, list)| list.iter().find(|c| c.id == channel).cloned())
}

/// When the workspace has no full fetch yet, inserts `None` as the fetch timestamp so `fresh_channels` still performs the full fetch.
fn upsert_kept_channel(cache: &ChannelCache, team_id: &str, channel: Channel) {
    let mut map = cache.lock().unwrap();
    let entry = map
        .entry(team_id.to_owned())
        .or_insert_with(|| (None, Vec::new()));
    if let Some(slot) = entry.1.iter_mut().find(|c| c.id == channel.id) {
        *slot = channel;
    } else {
        entry.1.push(channel);
    }
}

fn kept_channel_name(cache: &ChannelCache, team_id: &str, channel: &str) -> Option<String> {
    name_in(&cache.lock().unwrap().get(team_id)?.1, channel)
}

fn name_in(list: &[Channel], channel: &str) -> Option<String> {
    list.iter()
        .find(|c| c.id == channel)
        .map(|c| c.name.clone())
}

fn stop_until(map: &Mutex<HashMap<String, Instant>>, team_id: &str, wait: Duration) {
    let until = Instant::now() + wait;
    let mut limited = map.lock().unwrap();
    let slot = limited.entry(team_id.to_owned()).or_insert(until);
    *slot = (*slot).max(until);
}

fn stopped(map: &Mutex<HashMap<String, Instant>>, team_id: &str) -> bool {
    map.lock()
        .unwrap()
        .get(team_id)
        .is_some_and(|until| *until > Instant::now())
}

const RATE_LIMITED_ERROR: &str = "Slack の呼び出し制限のため、しばらく読めません";

fn history_failure(cache: &TimelineCache, team_id: &str, team: &str, e: SlackError) -> String {
    match e.rate_limited {
        Some(wait) => {
            cache.limit(team_id, wait);
            RATE_LIMITED_ERROR.to_owned()
        }
        None => read_error(e, team),
    }
}

fn rate_limit_wait(retry_after: Option<Duration>) -> Duration {
    retry_after
        .unwrap_or(RATE_LIMIT_DEFAULT)
        .min(RATE_LIMIT_MAX)
}

fn choose_channels(list: &[Channel], history: &History, budget: usize) -> Vec<Channel> {
    let mut chosen: Vec<&Channel> = list.iter().collect();
    // `None` (never read) sorts before every `Some`, and the sort keeps the list's order among equals.
    chosen.sort_by_key(|c| history.get(&c.id).map(|(at, _)| *at));
    chosen.into_iter().take(budget).cloned().collect()
}

/// A channel that was never read and could not be read now is not in it.
fn next_history(
    list: &[Channel],
    mut history: History,
    read: HashMap<String, Vec<Raw>>,
    now: Instant,
) -> History {
    let joined: HashSet<&str> = list.iter().map(|c| c.id.as_str()).collect();
    history.retain(|id, _| joined.contains(id.as_str()));
    history.extend(
        read.into_iter()
            .filter(|(id, _)| joined.contains(id.as_str()))
            .map(|(id, messages)| (id, (now, messages))),
    );
    history
}

/// `next`, with the entries of `current` that were read after `started` and belong to `joined` in place of the full read's own: an event read them while the full read was on its way.
fn keep_newer<'a>(
    mut next: History,
    current: impl Iterator<Item = (&'a String, &'a (Instant, Vec<Raw>))>,
    started: Instant,
    joined: &HashSet<&str>,
) -> History {
    // Only the entries that are kept are cloned.
    next.extend(
        current
            .filter(|(channel, (at, _))| *at > started && joined.contains(channel.as_str()))
            .map(|(channel, read)| (channel.clone(), read.clone())),
    );
    next
}

fn pending_channels(list: &[Channel], history: &History) -> usize {
    list.iter().filter(|c| !history.contains_key(&c.id)).count()
}

/// Whether a remembered user is still good: an hour for one Slack described, five minutes for one it could not.
fn user_fresh(age: Duration, found: bool) -> bool {
    age < if found { USER_TTL } else { USER_MISS_TTL }
}

fn is_listed(m: &Value) -> bool {
    if m["type"] != "message" {
        return false;
    }
    if !matches!(
        m["subtype"].as_str(),
        None | Some("thread_broadcast" | "file_share" | "me_message" | "bot_message")
    ) {
        return false;
    }
    let text = m["text"].as_str().is_some_and(|t| !t.trim().is_empty());
    let has = |key: &str| m[key].as_array().is_some_and(|a| !a.is_empty());
    text || has("files") || has("blocks") || has("attachments")
}

/// `https://…` as it is, and nothing else: an icon or an image address from Slack is used only over https.
fn https_url(url: Option<&str>) -> Option<String> {
    let url = url?;
    (Url::parse(url).ok()?.scheme() == "https").then(|| url.to_owned())
}

/// The hosts a user's or a bot's icon may come from: Slack's image host and its subdomains, and Gravatar.
fn icon_host_ok(host: &str) -> bool {
    host == "slack-edge.com" || host.ends_with(".slack-edge.com") || host == "secure.gravatar.com"
}

/// `https://…` of an allowed icon host (`icon_host_ok`) as it is, and nothing else: any other host gives no icon, and the initial shows.
fn icon_url(url: Option<&str>) -> Option<String> {
    let url = https_url(url)?;
    Url::parse(&url)
        .ok()?
        .host_str()
        .is_some_and(icon_host_ok)
        .then_some(url)
}

fn first_name(names: &[&Value]) -> Option<String> {
    names
        .iter()
        .filter_map(|n| n.as_str())
        .map(str::trim)
        .find(|n| !n.is_empty())
        .map(str::to_owned)
}

fn user_of(reply: &Value) -> Option<SlackUser> {
    let user = &reply["user"];
    let profile = &user["profile"];
    Some(SlackUser {
        name: first_name(&[
            &profile["display_name"],
            &profile["real_name"],
            &user["name"],
        ])?,
        icon_url: icon_url(profile["image_72"].as_str())
            .or_else(|| icon_url(profile["image_48"].as_str())),
    })
}

fn bot_of(m: &Value) -> Option<SlackUser> {
    Some(SlackUser {
        name: first_name(&[&m["bot_profile"]["name"], &m["username"]])?,
        icon_url: icon_url(m["bot_profile"]["icons"]["image_48"].as_str()),
    })
}

/// A message's `ts` as (seconds, microseconds), so that two are compared as numbers and not as strings. One that is not a `ts` is the oldest.
fn ts_key(ts: &str) -> (u64, u64) {
    let (sec, micro) = ts.split_once('.').unwrap_or((ts, "0"));
    (sec.parse().unwrap_or(0), micro.parse().unwrap_or(0))
}

/// A channel whose `last_read` is not known has no unread message: a message is never marked unread by a guess.
fn is_unread(ts: &str, last_read: Option<&str>, sender: Option<&str>, own: Option<&str>) -> bool {
    let from_self = sender.is_some() && sender == own;
    !from_self && moves_forward(last_read, ts)
}

/// Whether `ts` is later than `current`, so that setting the read position to `ts` moves it forward. With no position known it does not: nothing is sent blind.
fn moves_forward(current: Option<&str>, ts: &str) -> bool {
    current.is_some_and(|c| ts_key(ts) > ts_key(c))
}

fn last_read_of(reply: &Value) -> Option<String> {
    reply["channel"]["last_read"]
        .as_str()
        .filter(|t| valid_ts(t))
        .map(str::to_owned)
}

fn raw_of(team_id: &str, channel: &Channel, m: &Value) -> Option<Raw> {
    if !is_listed(m) {
        return None;
    }
    raw_from(team_id, channel, m)
}

/// A message with no such field (`conversations.history` may leave it out) has none.
fn reply_users_of(m: &Value) -> Vec<String> {
    let mut seen = HashSet::new();
    m["reply_users"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|u| valid_channel(u) && seen.insert(*u))
        .take(REPLIERS_MAX)
        .map(str::to_owned)
        .collect()
}

fn raw_from(team_id: &str, channel: &Channel, m: &Value) -> Option<Raw> {
    raw_with(team_id, channel, m, list_slim)
}

fn raw_with(team_id: &str, channel: &Channel, m: &Value, slim: fn(&Value) -> Value) -> Option<Raw> {
    let ts = m["ts"].as_str().filter(|t| valid_ts(t))?;
    Some(Raw {
        team_id: team_id.to_owned(),
        channel: channel.id.clone(),
        channel_name: channel.name.clone(),
        channel_kind: channel.kind,
        channel_icon_url: channel.icon_url.clone(),
        channel_member_count: channel.member_count,
        ts: ts.to_owned(),
        // The parent of a thread carries its own `ts` as `thread_ts`; only a reply names another.
        thread_ts: m["thread_ts"]
            .as_str()
            .filter(|t| *t != ts && valid_ts(t))
            .map(str::to_owned),
        user: m["user"]
            .as_str()
            .filter(|u| valid_channel(u))
            .map(str::to_owned),
        bot: bot_of(m),
        text: m["text"].as_str().unwrap_or_default().to_owned(),
        reply_count: m["reply_count"]
            .as_u64()
            .map_or(0, |n| u32::try_from(n).unwrap_or(u32::MAX)),
        reply_users: reply_users_of(m),
        latest_reply: m["latest_reply"]
            .as_str()
            .filter(|t| valid_ts(t))
            .map(str::to_owned),
        has_files: m["files"].as_array().is_some_and(|f| !f.is_empty()),
        broadcast: None,
        source: Arc::new(slim(m)),
    })
}

fn history_rows(reply: &Value, team_id: &str, channel: &Channel) -> Vec<Raw> {
    let page: &[Value] = reply["messages"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut rows = newest_first(
        page.iter()
            .filter_map(|m| {
                // The history draws the reactions, so it keeps who gave them (S-25).
                let mut raw = is_listed(m)
                    .then(|| raw_with(team_id, channel, m, thread_slim))
                    .flatten()?;
                raw.broadcast = broadcast_of(m, page);
                Some(raw)
            })
            .collect(),
    );
    rows.reverse();
    rows
}

/// the `root` the message carries, else the message of `page` (the messages of the same `conversations.history` answer) whose `ts` is the `thread_ts`. A blank text is no text.
fn broadcast_of(m: &Value, page: &[Value]) -> Option<Broadcast> {
    if m["subtype"] != "thread_broadcast" {
        return None;
    }
    let ts = m["ts"].as_str()?;
    let thread_ts = m["thread_ts"]
        .as_str()
        .filter(|t| *t != ts && valid_ts(t))?;
    let text_of = |v: &Value| {
        v["text"]
            .as_str()
            .filter(|t| !t.trim().is_empty())
            .map(str::to_owned)
    };
    let parent_text = text_of(&m["root"])
        .or_else(|| page.iter().find(|p| p["ts"] == thread_ts).and_then(text_of));
    Some(Broadcast { parent_text })
}

fn newest_first(mut all: Vec<Raw>) -> Vec<Raw> {
    all.sort_by_key(|m| std::cmp::Reverse(ts_key(&m.ts)));
    let mut seen = HashSet::new();
    all.retain(|m| seen.insert((m.team_id.clone(), m.channel.clone(), m.ts.clone())));
    all
}

fn newest_per_channel<T>(items: Vec<T>, channel_of: impl Fn(&T) -> (&str, &str)) -> Vec<T> {
    let mut taken: HashMap<(String, String), usize> = HashMap::new();
    items
        .into_iter()
        .filter(|item| {
            let (team, channel) = channel_of(item);
            let n = taken
                .entry((team.to_owned(), channel.to_owned()))
                .or_insert(0);
            *n += 1;
            *n <= UNREAD_PER_CHANNEL
        })
        .collect()
}

fn select_timeline(sorted: Vec<Raw>, unread: impl Fn(&Raw) -> bool) -> Vec<Raw> {
    newest_per_channel(sorted.into_iter().filter(|m| unread(m)).collect(), |m| {
        (m.team_id.as_str(), m.channel.as_str())
    })
}

struct InfoCandidate {
    channel: String,
    newest: String,
    last_read: Option<String>,
    asked: Option<Instant>,
}

/// first those whose read position is not known or may be behind the newest message held, then the rest with what is left of the budget;
/// within each, the ones never asked, then the ones asked longest ago, so that a channel that gives no position cannot keep the front.
fn choose_info_channels(candidates: &[InfoCandidate], budget: usize) -> Vec<String> {
    let mut chosen: Vec<&InfoCandidate> = candidates.iter().collect();
    // `None` (never asked) sorts before every `Some`, and the sort keeps the given order among equals.
    chosen.sort_by_key(|c| {
        let may_be_unread =
            c.last_read.is_none() || moves_forward(c.last_read.as_deref(), &c.newest);
        (!may_be_unread, c.asked)
    });
    chosen
        .into_iter()
        .take(budget)
        .map(|c| c.channel.clone())
        .collect()
}

fn refresh_secs(pending: usize, largest: usize, unchecked: usize) -> u32 {
    if pending > 0 || largest > HISTORY_BUDGET || unchecked > 0 {
        REFRESH_BUSY_SECS
    } else {
        REFRESH_MIN_SECS
    }
}

/// A busy wait stays: the channels and threads still to read are read by this call, not by events.
fn live_refresh_secs(base: u32, live: bool) -> u32 {
    if live && base == REFRESH_MIN_SECS {
        REFRESH_LIVE_SECS
    } else {
        base
    }
}

fn link_base(workspace_url: &str) -> String {
    Url::parse(workspace_url)
        .ok()
        .filter(|u| u.scheme() == "https" && u.port().is_none() && u.username().is_empty())
        .and_then(|u| {
            let host = u.host_str()?;
            (host == "slack.com" || host.ends_with(".slack.com"))
                .then(|| format!("https://{host}/"))
        })
        .unwrap_or_else(|| SLACK_HOME.to_owned())
}

/// The workspace's address as `https://{host}/` when it is an https address of a workspace of Slack (a host under `slack.com`), else `None`: where a mention of a user opens (`slack_mrkdwn::user_link`).
fn workspace_base(workspace_url: &str) -> Option<String> {
    Some(link_base(workspace_url)).filter(|b| b != SLACK_HOME)
}

/// The link to a message: `{workspace}/archives/{channel}/p{ts without the dot}`, and for a reply `?thread_ts=…&cid=…`. `parse_url` reads it back.
fn permalink(workspace_url: &str, channel: &str, ts: &str, thread_ts: Option<&str>) -> String {
    let mut link = format!(
        "{}archives/{channel}/p{}",
        link_base(workspace_url),
        ts.replace('.', "")
    );
    if let Some(parent) = thread_ts {
        link.push_str(&format!("?thread_ts={parent}&cid={channel}"));
    }
    link
}

pub(crate) enum Piece<'a> {
    Text(&'a str),
    Token(&'a str),
}

/// `text` cut into text and `<…>` tokens, in order. A `<` with no `>` after it is text.
pub(crate) fn pieces(text: &str) -> Vec<Piece<'_>> {
    let (mut out, mut rest) = (Vec::new(), text);
    while let Some(start) = rest.find('<') {
        let Some(len) = rest[start + 1..].find('>') else {
            break;
        };
        out.push(Piece::Text(&rest[..start]));
        out.push(Piece::Token(&rest[start + 1..start + 1 + len]));
        rest = &rest[start + len + 2..];
    }
    out.push(Piece::Text(rest));
    out
}

/// Slack escapes `&`, `<` and `>` in text; `&amp;` is undone last.
pub(crate) fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

pub(crate) fn token_text(token: &str, name_of: &dyn Fn(&str) -> Option<String>) -> String {
    let (target, label) = match token.split_once('|') {
        Some((target, label)) => (target, Some(label).filter(|l| !l.is_empty())),
        None => (token, None),
    };
    if let Some(id) = target.strip_prefix('@') {
        let name = name_of(id)
            .or_else(|| label.map(unescape))
            .unwrap_or_else(|| UNKNOWN_NAME.to_owned());
        return format!("@{name}");
    }
    if target.starts_with('#') {
        return format!(
            "#{}",
            label.map_or_else(|| UNKNOWN_NAME.to_owned(), unescape)
        );
    }
    if let Some(command) = target.strip_prefix('!') {
        let base = command.split('^').next().unwrap_or_default();
        return match (base, label) {
            ("date", Some(label)) => unescape(label),
            ("date", None) => String::new(),
            (_, Some(label)) if label.starts_with('@') || label.starts_with('#') => unescape(label),
            (_, Some(label)) => format!("@{}", unescape(label)),
            ("subteam", None) => {
                let name = command.split('^').nth(1).and_then(name_of);
                format!("@{}", name.unwrap_or_else(|| UNKNOWN_NAME.to_owned()))
            }
            (base, None) => format!("@{base}"),
        };
    }
    let url = unescape(target);
    match label.map(unescape) {
        // A labeled link keeps its address beside the label, so that `linkify` can open it.
        Some(label)
            if label != url && (url.starts_with("https://") || url.starts_with("http://")) =>
        {
            format!("{label} ({url})")
        }
        Some(label) => label,
        None => url,
    }
}

fn skin_tone_at(text: &str) -> Option<(emojis::SkinTone, usize)> {
    use emojis::SkinTone;
    let n = text.strip_prefix(":skin-tone-")?;
    let tone = match n.as_bytes().first()? {
        b'2' => SkinTone::Light,
        b'3' => SkinTone::MediumLight,
        b'4' => SkinTone::Medium,
        b'5' => SkinTone::MediumDark,
        b'6' => SkinTone::Dark,
        _ => return None,
    };
    n[1..]
        .starts_with(':')
        .then_some((tone, ":skin-tone-".len() + 2))
}

/// `prev` is the character before it: after an ASCII letter or digit it is no code (`10:30:45`, `host:id:123`).
fn emoji_at(rest: &str, prev: Option<char>) -> Option<(&'static str, usize)> {
    if prev.is_some_and(|p| p.is_ascii_alphanumeric()) {
        return None;
    }
    let body = rest.strip_prefix(':')?;
    let n = body
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '+' | '-')))
        .unwrap_or(body.len());
    if n == 0 || !body[n..].starts_with(':') {
        return None;
    }
    let name = &body[..n];
    // The crate first, then the table of Slack's other names; the tone is found through the crate for both.
    let base = emojis::get_by_shortcode(name)
        .map(emojis::Emoji::as_str)
        .or_else(|| slack_emoji::get(name))?;
    let len = n + 2;
    match skin_tone_at(&rest[len..]) {
        Some((tone, tone_len)) => Some((
            emojis::get(base)
                .and_then(|e| e.with_skin_tone(tone))
                .map_or(base, emojis::Emoji::as_str),
            len + tone_len,
        )),
        None => Some((base, len)),
    }
}

/// `prev` is the character before it, so that a scheme is only looked for at its start.
pub(crate) fn url_len(rest: &str, prev: Option<char>) -> Option<usize> {
    let is_scheme = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-');
    if rest.starts_with(|c: char| c.is_ascii_alphabetic()) && !prev.is_some_and(is_scheme) {
        let word = rest.find(|c: char| !is_scheme(c)).unwrap_or(rest.len());
        if rest[word..].starts_with("://") {
            return Some(rest.find(char::is_whitespace).unwrap_or(rest.len()));
        }
    }
    None
}

pub(crate) fn emojify(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let (mut rest, mut prev) = (text, None);
    while let Some(c) = rest.chars().next() {
        let (copied, len) = if let Some(len) = url_len(rest, prev) {
            (&rest[..len], len)
        } else if let Some((emoji, len)) = emoji_at(rest, prev) {
            (emoji, len)
        } else {
            (&rest[..c.len_utf8()], c.len_utf8())
        };
        out.push_str(copied);
        prev = copied.chars().last();
        rest = &rest[len..];
    }
    out
}

fn code_spans(text: &str) -> Vec<Range<usize>> {
    let (mut out, mut at) = (Vec::new(), 0);
    while let Some(start) = text[at..].find('`').map(|p| at + p) {
        let rest = &text[start..];
        let len = rest
            .strip_prefix("```")
            .and_then(|r| r.find("```"))
            .map(|end| end + 6)
            .or_else(|| {
                let line = rest[1..].split('\n').next()?;
                line.find('`').map(|end| end + 2)
            });
        match len {
            Some(len) => {
                out.push(start..start + len);
                at = start + len;
            }
            None => at = start + 1,
        }
    }
    out
}

/// `code` is `code_spans` of the whole text, so that a code may hold a `<…>`.
fn text_piece(piece: &str, offset: usize, code: &[Range<usize>]) -> String {
    let end = offset + piece.len();
    let (mut out, mut at) = (String::new(), 0);
    for span in code.iter().filter(|s| s.start < end && s.end > offset) {
        let (from, to) = (span.start.max(offset) - offset, span.end.min(end) - offset);
        out.push_str(&emojify(&unescape(&piece[at..from])));
        out.push_str(&unescape(&piece[from..to]));
        at = to;
    }
    out.push_str(&emojify(&unescape(&piece[at..])));
    out
}

/// It is drawn as text, never as markup.
pub(crate) fn plain_text(text: &str, name_of: &dyn Fn(&str) -> Option<String>) -> String {
    let code = code_spans(text);
    let mut offset = 0;
    pieces(text)
        .into_iter()
        .map(|p| match p {
            Piece::Text(t) => {
                offset += t.len();
                text_piece(t, offset - t.len(), &code)
            }
            Piece::Token(t) => {
                // The `<` and the `>` are not in the token.
                offset += t.len() + 2;
                token_text(t, name_of)
            }
        })
        .collect()
}

pub(crate) fn mention_ids(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    pieces(text)
        .into_iter()
        .filter_map(|p| match p {
            Piece::Token(t) => t.strip_prefix('@'),
            Piece::Text(_) => None,
        })
        .filter_map(|t| t.split('|').next())
        .filter(|id| valid_channel(id))
        .filter(|id| seen.insert(*id))
        .map(str::to_owned)
        .collect()
}

fn timeline_message(
    raw: &Raw,
    workspace: &Workspace,
    user: Option<SlackUser>,
    name_of: &dyn Fn(&str) -> Option<String>,
    unread: bool,
) -> TimelineMessage {
    let sender = raw.bot.clone().or(user);
    let workspace_url = workspace_base(&workspace.url);
    let drawn = drawn_of(&raw.source, name_of, workspace_url.as_deref(), false);
    let link = permalink(
        &workspace.url,
        &raw.channel,
        &raw.ts,
        raw.thread_ts.as_deref(),
    );
    TimelineMessage {
        team_id: workspace.team_id.clone(),
        team: workspace.team.clone(),
        workspace_url,
        channel: raw.channel.clone(),
        channel_name: raw.channel_name.clone(),
        channel_kind: raw.channel_kind,
        channel_icon_url: raw.channel_icon_url.clone(),
        channel_member_count: raw.channel_member_count,
        ts: raw.ts.clone(),
        thread_ts: raw.thread_ts.clone(),
        user: raw.user.clone(),
        name: sender
            .as_ref()
            .map_or_else(|| UNKNOWN_NAME.to_owned(), |u| u.name.clone()),
        icon_url: sender.and_then(|u| u.icon_url),
        text: plain_text(&raw.text, name_of),
        rich: drawn.rich,
        blocks: drawn.blocks,
        show_text: drawn.show_text,
        attachments: drawn.attachments,
        // Only a row of a channel's history draws them (`history_messages`); the list does not.
        reactions: Vec::new(),
        reply_count: raw.reply_count,
        // Named by `message_of`, which holds the cache.
        repliers: Vec::new(),
        latest_reply: raw.latest_reply.clone(),
        slack_link: drawn.needs_slack.then(|| link.clone()),
        permalink: link,
        has_files: raw.has_files,
        unread,
        watch: None,
        unread_replies: None,
        thread_reply: raw.broadcast.as_ref().map(|b| ThreadReply {
            parent: b
                .parent_text
                .as_deref()
                .map(|t| headline(t, name_of))
                .filter(|h| !h.is_empty()),
        }),
    }
}

fn timeline_reply(
    raw: &Raw,
    user: Option<SlackUser>,
    name_of: &dyn Fn(&str) -> Option<String>,
    workspace: Option<&str>,
) -> TimelineReply {
    let sender = raw.bot.clone().or(user);
    let drawn = drawn_of(&raw.source, name_of, workspace, false);
    TimelineReply {
        ts: raw.ts.clone(),
        name: sender
            .as_ref()
            .map_or_else(|| UNKNOWN_NAME.to_owned(), |u| u.name.clone()),
        icon_url: sender.and_then(|u| u.icon_url),
        text: plain_text(&raw.text, name_of),
        rich: drawn.rich,
        blocks: drawn.blocks,
        show_text: drawn.show_text,
        attachments: drawn.attachments,
        slack_link: drawn.needs_slack.then(|| {
            permalink(
                workspace.unwrap_or_default(),
                &raw.channel,
                &raw.ts,
                raw.thread_ts.as_deref(),
            )
        }),
        has_files: raw.has_files,
    }
}

/// The 360px preview of an attached file, only for an image that Slack hosts itself and serves: not an external file, not one removed or hidden by the plan's limit, and only over https.
fn thumb_url(file: &Value) -> Option<String> {
    let image = file["mimetype"]
        .as_str()
        .is_some_and(|m| m.starts_with("image/"));
    let served = file["is_external"] != true
        && !matches!(file["mode"].as_str(), Some("tombstone" | "hidden_by_limit"));
    if !(image && served) {
        return None;
    }
    https_url(file["thumb_360"].as_str())
}

fn file_of(file: &Value) -> Option<ThreadFile> {
    let id = file["id"].as_str().filter(|i| !i.is_empty())?;
    Some(ThreadFile {
        id: id.to_owned(),
        name: first_name(&[&file["name"], &file["title"]]).unwrap_or_else(|| "ファイル".to_owned()),
        mimetype: file["mimetype"].as_str().unwrap_or_default().to_owned(),
        thumb_url: thumb_url(file),
        permalink: https_url(file["permalink"].as_str()),
    })
}

fn thread_slim(m: &Value) -> Value {
    slimmed(m, true)
}

/// The same for a row of the list, whose timers keep it: without the people who gave each reaction (up to 100 for each), which only the thread and the history read.
fn list_slim(m: &Value) -> Value {
    slimmed(m, false)
}

fn slimmed(m: &Value, users: bool) -> Value {
    json!({
        "ts": m["ts"],
        "user": m["user"],
        "text": m["text"],
        "mrkdwn": m["mrkdwn"],
        "files": m["files"],
        "blocks": m["blocks"],
        "attachments": m["attachments"],
        "username": m["username"],
        "bot_profile": m["bot_profile"],
        // The name and the count, and the people who gave it (`users`) only for `reactions_of` to tell which ones are the user's own (S-25): the screen never gets them.
        "reactions": m["reactions"].as_array().map(|list| {
            list.iter()
                .map(|r| {
                    if users {
                        json!({"name": r["name"], "count": r["count"], "users": r["users"]})
                    } else {
                        json!({"name": r["name"], "count": r["count"]})
                    }
                })
                .collect::<Vec<_>>()
        }),
    })
}

/// How many `alias:` links `resolve_emoji` follows before it gives a name up (an alias that loops, or a chain no one made).
const EMOJI_ALIAS_HOPS: usize = 5;

#[derive(Debug, PartialEq, Clone)]
enum EmojiLook {
    Image(String),
    Standard(String),
}

fn resolve_emoji(list: &EmojiList, name: &str) -> Option<EmojiLook> {
    let mut current = name;
    for hops in 0..=EMOJI_ALIAS_HOPS {
        let Some(value) = list.get(current) else {
            // Only an alias can end on a name the list lacks: that is a standard emoji, or nothing.
            if hops == 0 {
                return None;
            }
            let code = format!(":{current}:");
            let emoji = emojify(&code);
            return (emoji != code).then_some(EmojiLook::Standard(emoji));
        };
        match value.strip_prefix("alias:") {
            Some(next) => current = next.trim(),
            None => return icon_url(Some(value)).map(EmojiLook::Image),
        }
    }
    None
}

/// A skin tone comes as `+1::skin-tone-2` in Slack's name.
/// `own` is the token's user (`own_user_id`): a reaction whose `users` holds it is `mine` (S-25); without `own` none is. `users` is read for that and not kept.
fn reactions_of(m: &Value, custom: &EmojiList, own: Option<&str>) -> Vec<Reaction> {
    m["reactions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let name = r["name"].as_str().filter(|n| !n.is_empty())?;
            let count = u32::try_from(r["count"].as_u64()?).unwrap_or(u32::MAX);
            (count > 0).then(|| {
                let (emoji, image) = match resolve_emoji(custom, name) {
                    Some(EmojiLook::Image(url)) => (format!(":{name}:"), Some(url)),
                    Some(EmojiLook::Standard(emoji)) => (emoji, None),
                    None => (emojify(&format!(":{name}:")), None),
                };
                let mine = own.is_some_and(|me| {
                    r["users"]
                        .as_array()
                        .is_some_and(|users| users.iter().any(|u| u.as_str() == Some(me)))
                });
                Reaction {
                    emoji,
                    count,
                    name: name.to_owned(),
                    image,
                    mine,
                }
            })
        })
        .collect()
}

fn has_reactions(m: &Value) -> bool {
    m["reactions"].as_array().is_some_and(|a| !a.is_empty())
}

struct Drawn {
    rich: Rich,
    blocks: Vec<ThreadBlock>,
    show_text: bool,
    attachments: Vec<ThreadAttachment>,
    needs_slack: bool,
    sentry: Option<SentryIssue>,
}

/// `workspace` is the checked address of the message's workspace (`workspace_base`): a mention of a user is a link to the profile there (S-12), and text with `None`.
/// `sentry` is whether the workspace has a Sentry token and the screen can press the buttons of a Sentry notification (S-30): they are not a part that works only in Slack then.
fn drawn_of(
    m: &Value,
    name_of: &dyn Fn(&str) -> Option<String>,
    workspace: Option<&str>,
    sentry: bool,
) -> Drawn {
    let text = m["text"].as_str().unwrap_or_default();
    // A person's ordinary post carries a `rich_text` block that repeats `text`, so it stays `text`; a bot's post, or one with no text, draws its blocks.
    let draw_rich_text =
        bot_of(m).is_some() || m["text"].as_str().is_none_or(|t| t.trim().is_empty());
    let (blocks, show_text) = message_blocks(&m["blocks"], draw_rich_text, name_of, workspace);
    let issue = sentry.then(|| sentry_issue(m, name_of)).flatten();
    Drawn {
        // A message posted with `mrkdwn: false` shows its marks as they are.
        rich: if m["mrkdwn"] == false {
            slack_mrkdwn::plain(plain_text(text, name_of))
        } else {
            slack_mrkdwn::parse(text, name_of, &unfurled_urls(&m["attachments"]), workspace)
        },
        attachments: message_attachments(&m["attachments"], name_of, workspace),
        blocks,
        show_text,
        needs_slack: needs_slack(m, name_of, issue.is_some()),
        sentry: issue,
    }
}

#[allow(clippy::too_many_arguments)]
fn thread_message(
    m: &Value,
    user: Option<SlackUser>,
    name_of: &dyn Fn(&str) -> Option<String>,
    workspace: Option<&str>,
    custom: &EmojiList,
    own: Option<&str>,
    link: &dyn Fn(&str, Option<&str>) -> String,
    sentry: bool,
) -> ThreadMessage {
    let sender = bot_of(m).or(user);
    let text = m["text"].as_str().unwrap_or_default();
    let Drawn {
        rich,
        blocks,
        show_text,
        attachments,
        needs_slack,
        sentry,
    } = drawn_of(m, name_of, workspace, sentry);
    let ts = m["ts"].as_str().unwrap_or_default();
    let text_for_claude =
        message_plain(&plain_text(text, name_of), show_text, &blocks, &attachments);
    ThreadMessage {
        image_urls: image_urls(&blocks, &attachments),
        blocks,
        show_text,
        attachments,
        slack_link: needs_slack.then(|| link(ts, m["thread_ts"].as_str().filter(|t| *t != ts))),
        sentry,
        reactions: reactions_of(m, custom, own),
        ts: ts.to_owned(),
        user: m["user"]
            .as_str()
            .filter(|u| valid_channel(u))
            .map(str::to_owned),
        name: sender
            .as_ref()
            .map_or_else(|| UNKNOWN_NAME.to_owned(), |u| u.name.clone()),
        icon_url: sender.and_then(|u| u.icon_url),
        text: text_for_claude,
        rich,
        files: m["files"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(file_of)
            .collect(),
    }
}

enum Lookup {
    Found(SlackUser),
    Unknown,
    /// The token lacks `users:read`, so every other user fails alike.
    NoScope,
}

async fn fetch_user(http: &reqwest::Client, token: &str, team_id: &str, id: &str) -> Lookup {
    let form = [("user", id.to_owned())];
    match call(http, token, "users.info", Payload::Form(&form)).await {
        Ok(reply) => user_of(&reply).map_or(Lookup::Unknown, Lookup::Found),
        // Without `users:read` every user fails alike: that is the token's state, not worth a line for each.
        Err(e) if e.code.as_deref() == Some("missing_scope") => Lookup::NoScope,
        Err(e) => {
            log_failure("slack_users", team_id, e);
            Lookup::Unknown
        }
    }
}

fn lacks_users_read(scopes: Option<&str>) -> bool {
    scopes.is_some_and(|s| !missing_scopes(s, &["users:read"]).is_empty())
}

fn lacks_usergroups_read(scopes: Option<&str>) -> bool {
    scopes.is_some_and(|s| !missing_scopes(s, &["usergroups:read"]).is_empty())
}

fn groups_of(reply: &Value) -> HashMap<String, String> {
    reply["usergroups"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|g| {
            let id = g["id"].as_str().filter(|id| valid_channel(id))?;
            Some((id.to_owned(), first_name(&[&g["handle"]])?))
        })
        .collect()
}

/// Asks Slack for the user groups of a workspace (`usergroups.list`, the disabled ones too: old messages mention them).
/// `None` when Slack could not say. Without `usergroups:read` every call fails alike: that is the token's state, not worth a line.
async fn fetch_groups(
    api_url: &str,
    http: &reqwest::Client,
    token: &str,
    team_id: &str,
) -> Option<HashMap<String, String>> {
    let form = [("include_disabled", "true".to_owned())];
    match call_scoped_at(
        api_url,
        http,
        token,
        "usergroups.list",
        Payload::Form(&form),
        MAX_RETRIES,
    )
    .await
    {
        Ok((reply, _)) => Some(groups_of(&reply)),
        Err(e) if e.code.as_deref() == Some("missing_scope") => None,
        Err(e) => {
            log_failure("slack_usergroups", team_id, e);
            None
        }
    }
}

/// A workspace whose token is known to lack `usergroups:read` (from the scopes its last read saw) is not asked.
async fn lookup_groups(
    api_url: &str,
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    wanted: Vec<(String, String)>,
) {
    let jobs = wanted
        .into_iter()
        .filter(|(team, _)| {
            cache.needs_groups(team) && !lacks_usergroups_read(cache.scopes(team).as_deref())
        })
        .map(|(team, token)| {
            let (api_url, http, cache) = (api_url.to_owned(), http.clone(), Arc::clone(cache));
            async move {
                let found = fetch_groups(&api_url, &http, &token, &team).await;
                cache.put_groups(&team, found);
            }
        });
    run_limited(jobs, USER_CONCURRENCY).await;
}

fn lacks_emoji_read(scopes: Option<&str>) -> bool {
    scopes.is_some_and(|s| !missing_scopes(s, &["emoji:read"]).is_empty())
}

fn emoji_of(reply: &Value) -> EmojiList {
    reply["emoji"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, value)| Some((name.clone(), value.as_str()?.to_owned())))
        .collect()
}

/// Without `emoji:read` every call fails alike: that is the token's state, not worth a line.
async fn fetch_emoji(
    api_url: &str,
    http: &reqwest::Client,
    token: &str,
    team_id: &str,
) -> Option<EmojiList> {
    match call_scoped_at(
        api_url,
        http,
        token,
        "emoji.list",
        Payload::Empty,
        MAX_RETRIES,
    )
    .await
    {
        Ok((reply, _)) => Some(emoji_of(&reply)),
        Err(e) if e.code.as_deref() == Some("missing_scope") => None,
        Err(e) => {
            log_failure("slack_emoji", team_id, e);
            None
        }
    }
}

/// A workspace whose token is known to lack `emoji:read` (from the scopes its last read saw) is not asked.
async fn lookup_emoji(
    api_url: &str,
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    wanted: Vec<(String, String)>,
) {
    let jobs = wanted
        .into_iter()
        .filter(|(team, _)| {
            cache.needs_emoji(team) && !lacks_emoji_read(cache.scopes(team).as_deref())
        })
        .map(|(team, token)| {
            let (api_url, http, cache) = (api_url.to_owned(), http.clone(), Arc::clone(cache));
            async move {
                // A call that finds another one asking waits for its answer, and asks again only if that left none.
                let gate = cache.emoji_gate(&team);
                let _asking = gate.lock().await;
                if !cache.needs_emoji(&team) {
                    return;
                }
                let found = fetch_emoji(&api_url, &http, &token, &team).await;
                cache.put_emoji(&team, found);
            }
        });
    run_limited(jobs, USER_CONCURRENCY).await;
}

/// The first `max` of `items` that Slack should be asked about (`needs`), so that the ones the cache already answers do not use up the share.
fn needing_lookup<T>(
    items: impl Iterator<Item = T>,
    needs: impl Fn(&T) -> bool,
    max: usize,
) -> Vec<T> {
    items.filter(|item| needs(item)).take(max).collect()
}

/// A workspace whose token lacks `users:read` (known from the cache, or from the first `missing_scope`) is asked no more in this call.
async fn lookup_users(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    wanted: Vec<(String, String, String)>,
) {
    let no_scope: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(
        wanted
            .iter()
            .filter(|(team, _, _)| lacks_users_read(cache.scopes(team).as_deref()))
            .map(|(team, _, _)| team.clone())
            .collect(),
    ));
    let jobs = wanted
        .into_iter()
        .filter(|(team, _, user)| cache.needs_lookup(team, user))
        .map(|(team, token, user)| {
            let (http, cache, no_scope) = (http.clone(), Arc::clone(cache), Arc::clone(&no_scope));
            async move {
                if no_scope.lock().unwrap().contains(&team) {
                    return;
                }
                match fetch_user(&http, &token, &team, &user).await {
                    Lookup::Found(found) => cache.put_user(&team, &user, Some(found)),
                    Lookup::Unknown => cache.put_user(&team, &user, None),
                    Lookup::NoScope => {
                        no_scope.lock().unwrap().insert(team.clone());
                        cache.put_user(&team, &user, None);
                    }
                }
            }
        });
    run_limited(jobs, USER_CONCURRENCY).await;
}

async fn own_user_id(
    http: &reqwest::Client,
    cache: &TimelineCache,
    team_id: &str,
    token: &str,
) -> Option<String> {
    if let Some(user) = cache.own_user(team_id) {
        return Some(user);
    }
    // Not retried: the list does not wait for it, and the next read asks again.
    let (reply, _) = call_scoped_retrying(http, token, "auth.test", Payload::Empty, 0)
        .await
        .ok()?;
    let user = reply["user_id"].as_str().filter(|u| valid_channel(u))?;
    cache.put_own_user(team_id, user);
    Some(user.to_owned())
}

type InfoAnswer = (
    String,
    String,
    Instant,
    Option<Result<(Value, Option<String>), SlackError>>,
);

type InfoGroup = (String, Arc<AtomicBool>, Vec<(String, String)>);

async fn ask_info(
    http: reqwest::Client,
    token: String,
    team: String,
    channel: String,
    stop: Arc<AtomicBool>,
) -> InfoAnswer {
    let started = Instant::now();
    if stop.load(Ordering::Relaxed) {
        return (team, channel, started, None);
    }
    let form = [("channel", channel.clone())];
    let got =
        call_scoped_retrying(&http, &token, "conversations.info", Payload::Form(&form), 0).await;
    if got.as_ref().is_err_and(|e| e.rate_limited.is_some()) {
        stop.store(true, Ordering::Relaxed);
    }
    (team, channel, started, Some(got))
}

/// A rate limit (429) is not retried: it ends that workspace's calls for this round and stops them until Slack's `Retry-After` has passed, and the history reads go on.
/// A call that fails leaves the channel's earlier value in place; an answer of a call that began before the value was set is dropped (`put_last_read_started`).
async fn refresh_read_marks(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    wanted: Vec<(String, String, String)>,
) {
    let mut groups: Vec<InfoGroup> = Vec::new();
    for (team, token, channel) in wanted {
        match groups.iter_mut().find(|g| g.0 == team) {
            Some(group) => group.2.push((token, channel)),
            None => {
                let stop = Arc::new(AtomicBool::new(cache.info_limited(&team)));
                groups.push((team, stop, vec![(token, channel)]));
            }
        }
    }
    let who: Vec<(String, String)> = groups
        .iter()
        .map(|(team, _, items)| (team.clone(), items[0].0.clone()))
        .collect();
    let owners = who.into_iter().map(|(team, token)| {
        let (http, cache) = (http.clone(), Arc::clone(cache));
        async move {
            own_user_id(&http, &cache, &team, &token).await;
        }
    });
    let workspaces = groups.len().max(1);
    let runs = groups.into_iter().map(|(team, stop, items)| {
        let http = http.clone();
        async move {
            let jobs = items.into_iter().map(|(token, channel)| {
                ask_info(
                    http.clone(),
                    token,
                    team.clone(),
                    channel,
                    Arc::clone(&stop),
                )
            });
            run_limited(jobs, HISTORY_CONCURRENCY).await
        }
    });
    let (_, answers) = tokio::join!(
        run_limited(owners, USER_CONCURRENCY),
        run_limited(runs, workspaces)
    );
    let mut logged = HashSet::new();
    for (team, channel, started, got) in answers.into_iter().flatten() {
        let Some(got) = got else { continue };
        cache.note_info_asked(&team, &channel);
        match got {
            Ok((reply, _)) => {
                if let Some(ts) = last_read_of(&reply) {
                    cache.put_last_read_started(&team, &channel, &ts, started);
                }
            }
            Err(e) => match e.rate_limited {
                Some(wait) => {
                    cache.limit_info(&team, wait);
                    if logged.insert(team.clone()) {
                        log_failure(
                            "slack_timeline",
                            &team,
                            format!(
                                "Slack の呼び出し制限のため既読位置を {} 秒読みません",
                                wait.as_secs()
                            ),
                        );
                    }
                }
                None => {
                    if logged.insert(team.clone()) {
                        log_failure("slack_timeline", &team, e);
                    }
                }
            },
        }
    }
}

struct Call<K> {
    team: String,
    token: String,
    form: Vec<(&'static str, String)>,
    key: K,
}

type Answer = Result<(Value, Option<String>), SlackError>;

/// A rate limit (429) is not retried: it ends that workspace's calls for this round, and its answer, and those of the calls that were not made, are `None` for the rest.
async fn call_each<K: Send + 'static>(
    http: &reqwest::Client,
    method: &'static str,
    calls: Vec<Call<K>>,
) -> Vec<(String, K, Option<Answer>)> {
    let mut groups: Vec<(Arc<AtomicBool>, Vec<Call<K>>)> = Vec::new();
    let mut order: Vec<String> = Vec::new();
    for call in calls {
        match order.iter().position(|t| *t == call.team) {
            Some(i) => groups[i].1.push(call),
            None => {
                order.push(call.team.clone());
                groups.push((Arc::new(AtomicBool::new(false)), vec![call]));
            }
        }
    }
    let workspaces = groups.len().max(1);
    let runs = groups.into_iter().map(|(stop, items)| {
        let http = http.clone();
        async move {
            let jobs = items.into_iter().map(|call| {
                let (http, stop) = (http.clone(), Arc::clone(&stop));
                async move {
                    if stop.load(Ordering::Relaxed) {
                        return (call.team, call.key, None);
                    }
                    let got = call_scoped_retrying(
                        &http,
                        &call.token,
                        method,
                        Payload::Form(&call.form),
                        0,
                    )
                    .await;
                    if got.as_ref().is_err_and(|e| e.rate_limited.is_some()) {
                        stop.store(true, Ordering::Relaxed);
                    }
                    (call.team, call.key, Some(got))
                }
            });
            run_limited(jobs, HISTORY_CONCURRENCY).await
        }
    });
    run_limited(runs, workspaces)
        .await
        .into_iter()
        .flatten()
        .collect()
}

/// A rate limit (429) ends that workspace's checks for the round and stops them until Slack's `Retry-After` has passed.
async fn refresh_watched(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    channels: &ChannelCache,
    tokens: &HashMap<&str, &str>,
    watched: &[Watched],
) {
    let all_keys: Vec<WatchKey> = watched.iter().map(Watched::key).collect();
    cache.prune_watch(&all_keys);
    let usable: Vec<&Watched> = watched
        .iter()
        .filter(|w| {
            tokens
                .get(w.team_id.as_str())
                .is_some_and(|t| !t.is_empty())
                && !cache.replies_limited(&w.team_id)
        })
        .collect();
    let keys: Vec<WatchKey> = usable.iter().map(|w| w.key()).collect();
    let candidates: Vec<(WatchKey, Option<Instant>)> = keys
        .iter()
        .cloned()
        .zip(cache.watch_checked(&keys))
        .collect();
    let keys = choose_watch_checks(&candidates, WATCH_BUDGET);
    check_watched(http, cache, channels, tokens, keys).await;
}

async fn check_watched(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    channels: &ChannelCache,
    tokens: &HashMap<&str, &str>,
    keys: Vec<WatchKey>,
) {
    let calls: Vec<Call<WatchKey>> = keys
        .into_iter()
        .map(|key| Call {
            team: key.0.clone(),
            token: tokens[key.0.as_str()].to_owned(),
            form: watch_params(&key.1, &key.2),
            key,
        })
        .collect();
    let mut logged = HashSet::new();
    for (team, key, got) in call_each(http, "conversations.replies", calls).await {
        match got {
            None => {}
            Some(Ok((reply, _))) => {
                let channel = kept_channel(channels, &team, &key.1)
                    .unwrap_or_else(|| Channel::plain(key.1.clone(), key.1.clone(), false));
                let own = cache.own_user(&team);
                let read = watch_read_of(&reply, &team, &channel, &key.2, own.as_deref());
                cache.record_watch(key, Some(read));
            }
            Some(Err(e)) => {
                if let Some(wait) = e.rate_limited {
                    cache.limit_replies(&team, wait);
                    if logged.insert(team.clone()) {
                        log_failure(
                            "slack_timeline",
                            &team,
                            format!(
                                "Slack の呼び出し制限のためウォッチのスレッドを {} 秒読みません",
                                wait.as_secs()
                            ),
                        );
                    }
                } else if e.code.as_deref().is_some_and(unreadable_code) {
                    cache.record_watch(key, Some(WatchRead::Unreadable));
                } else {
                    if logged.insert(team.clone()) {
                        log_failure("slack_timeline", &team, e);
                    }
                    cache.record_watch(key, None);
                }
            }
        }
    }
}

/// A rate limit (429) ends that workspace's checks for the round and stops them until Slack's `Retry-After` has passed, as for the watched threads (the same method, the same limit).
async fn refresh_threads(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    channels: &ChannelCache,
    tokens: &HashMap<&str, &str>,
    candidates: &[ThreadCandidate],
) {
    let usable: Vec<ThreadCandidate> = candidates
        .iter()
        .filter(|c| {
            let team = c.key.0.as_str();
            tokens.get(team).is_some_and(|t| !t.is_empty())
                && !cache.replies_limited(team)
                && cache.own_user(team).is_some()
        })
        .cloned()
        .collect();
    let picked = choose_thread_checks(&usable, THREAD_BUDGET, Instant::now());
    check_threads(http, cache, channels, tokens, picked).await;
}

async fn check_threads(
    http: &reqwest::Client,
    cache: &Arc<TimelineCache>,
    channels: &ChannelCache,
    tokens: &HashMap<&str, &str>,
    picked: Vec<(WatchKey, u32)>,
) {
    let calls: Vec<Call<(WatchKey, u32)>> = picked
        .into_iter()
        .map(|(key, count)| Call {
            team: key.0.clone(),
            token: tokens[key.0.as_str()].to_owned(),
            form: watch_params(&key.1, &key.2),
            key: (key, count),
        })
        .collect();
    let mut logged = HashSet::new();
    for (team, (key, count), got) in call_each(http, "conversations.replies", calls).await {
        match got {
            None => {}
            Some(Ok((reply, _))) => {
                let channel = kept_channel(channels, &team, &key.1)
                    .unwrap_or_else(|| Channel::plain(key.1.clone(), key.1.clone(), false));
                let own = cache.own_user(&team).unwrap_or_default();
                let read = thread_read_of(&reply, &team, &channel, &key.2, &own);
                cache.record_thread(key, count, read);
            }
            Some(Err(e)) => {
                if let Some(wait) = e.rate_limited {
                    cache.limit_replies(&team, wait);
                    if logged.insert(team.clone()) {
                        log_failure(
                            "slack_timeline",
                            &team,
                            format!(
                                "Slack の呼び出し制限のためスレッドの未読の返信を {} 秒読みません",
                                wait.as_secs()
                            ),
                        );
                    }
                } else if e.code.as_deref().is_some_and(unreadable_code) {
                    cache.record_thread(key, count, None);
                } else {
                    if logged.insert(team.clone()) {
                        log_failure("slack_timeline", &team, e);
                    }
                    cache.record_thread_failure(key);
                }
            }
        }
    }
}

struct WorkspaceRead {
    workspace: Workspace,
    token: String,
    scopes: Option<String>,
    channels: usize,
    pending: usize,
    messages: Vec<Raw>,
    error: Option<String>,
}

/// A rate limit is not retried: it ends this workspace's read for the round and stops its reads until Slack's `Retry-After` has passed.
async fn fill_workspace(
    http: &reqwest::Client,
    channels: &ChannelCache,
    cache: &Arc<TimelineCache>,
    hidden: &HashSet<String>,
    read: &mut WorkspaceRead,
) -> Result<(), String> {
    let team_id = read.workspace.team_id.clone();
    read.token = token_of(&team_id).await?;
    if is_bot_token(&read.token) {
        return Err(BOT_TOKEN.into());
    }
    let list = match fresh_channels(channels, &team_id) {
        Some(list) => list,
        None => fetch_and_keep_channels(http, channels, cache, &team_id, &read.token).await?,
    };
    let list = visible_channels(list, hidden);
    read.channels = list.len();
    // Events read channels while this goes on: what they read after this point is newer than what is read here (`replace_history`).
    let started = Instant::now();
    let history = cache.team_history(&team_id);
    let chosen = if cache.rate_limited(&team_id) {
        Vec::new()
    } else {
        choose_channels(&list, &history, HISTORY_BUDGET)
    };
    // Set by the first rate-limited call, so that the channels still to start do not call.
    let stop = Arc::new(AtomicBool::new(false));
    let jobs = chosen.into_iter().map(|channel| {
        let (http, token, stop) = (http.clone(), read.token.clone(), Arc::clone(&stop));
        async move {
            if stop.load(Ordering::Relaxed) {
                return (channel, None);
            }
            let form = [
                ("channel", channel.id.clone()),
                ("limit", HISTORY_LIMIT.to_owned()),
            ];
            let got = call_scoped_retrying(
                &http,
                &token,
                "conversations.history",
                Payload::Form(&form),
                0,
            )
            .await;
            if got.as_ref().is_err_and(|e| e.rate_limited.is_some()) {
                stop.store(true, Ordering::Relaxed);
            }
            (channel, Some(got))
        }
    });
    let (mut fresh, mut read_ok, mut first_error, mut wait) = (HashMap::new(), 0, None, None);
    for (channel, got) in run_limited(jobs, HISTORY_CONCURRENCY).await {
        match got {
            None => {}
            Some(Ok((reply, scopes))) => {
                read_ok += 1;
                read.scopes = read.scopes.take().or(scopes);
                let found: Vec<Raw> = reply["messages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|m| raw_of(&team_id, &channel, m))
                    .collect();
                fresh.insert(channel.id, found);
            }
            Some(Err(e)) => match e.rate_limited {
                Some(w) => wait = wait.max(Some(w)),
                None => {
                    first_error.get_or_insert(read_error(e, &read.workspace.team));
                }
            },
        }
    }
    if let Some(w) = wait {
        cache.limit(&team_id, w);
        log_failure(
            "slack_timeline",
            &team_id,
            format!("Slack の呼び出し制限のため {} 秒読みません", w.as_secs()),
        );
    }
    match &read.scopes {
        Some(scopes) => cache.put_scopes(&team_id, scopes),
        None => read.scopes = cache.scopes(&team_id),
    }
    let next = next_history(&list, history, fresh, Instant::now());
    let joined: HashSet<&str> = list.iter().map(|c| c.id.as_str()).collect();
    cache.replace_history(&team_id, next, started, &joined);
    // Counted from what is kept, which has the channels events read meanwhile.
    read.pending = pending_channels(&list, &cache.team_history(&team_id));
    match first_error {
        Some(e) if read_ok == 0 => Err(e),
        Some(e) => {
            log_failure("slack_timeline", &team_id, e);
            Ok(())
        }
        None => Ok(()),
    }
}

async fn read_workspace(
    http: reqwest::Client,
    channels: Arc<ChannelCache>,
    cache: Arc<TimelineCache>,
    hidden: HashSet<String>,
    workspace: Workspace,
) -> WorkspaceRead {
    let mut read = WorkspaceRead {
        workspace,
        token: String::new(),
        scopes: None,
        channels: 0,
        pending: 0,
        messages: Vec::new(),
        error: None,
    };
    read.error = fill_workspace(&http, &channels, &cache, &hidden, &mut read)
        .await
        .err();
    read.messages = cache.team_messages(&read.workspace.team_id);
    if read.error.is_some() && read.scopes.is_none() && !read.token.is_empty() {
        // The failure may be a missing scope: `auth.test` says which the token has.
        read.scopes = call_scoped(&http, &read.token, "auth.test", Payload::Empty)
            .await
            .ok()
            .and_then(|(_, scopes)| scopes);
    }
    read
}

fn held_messages(cache: &TimelineCache, workspaces: &[Workspace], hidden: &[Hidden]) -> Vec<Raw> {
    let all = workspaces
        .iter()
        .flat_map(|w| cache.team_messages(&w.team_id))
        .collect();
    newest_first(visible_messages(all, hidden))
}

fn unread_by_cache(cache: &TimelineCache, m: &Raw) -> bool {
    is_unread(
        &m.ts,
        cache.last_read(&m.team_id, &m.channel).as_deref(),
        m.user.as_deref(),
        cache.own_user(&m.team_id).as_deref(),
    )
}

#[derive(Debug, PartialEq)]
struct TopRow {
    raw: Raw,
    unread: bool,
    replies: Option<ThreadUnread>,
}

fn merge_thread_rows(
    messages: Vec<Raw>,
    threads: Vec<UnreadThread>,
    unread: impl Fn(&Raw) -> bool,
) -> Vec<TopRow> {
    let mut threads: HashMap<WatchKey, UnreadThread> =
        threads.into_iter().map(|t| (t.key.clone(), t)).collect();
    let mut rows: Vec<TopRow> = messages
        .into_iter()
        .map(|raw| TopRow {
            replies: threads
                .remove(&(raw.team_id.clone(), raw.channel.clone(), raw.ts.clone()))
                .map(|t| t.unread),
            unread: true,
            raw,
        })
        .collect();
    rows.extend(threads.into_values().map(|t| TopRow {
        unread: unread(&t.parent),
        raw: t.parent,
        replies: Some(t.unread),
    }));
    rows.sort_by_key(|r| {
        std::cmp::Reverse(
            r.replies
                .as_ref()
                .map(ThreadUnread::newest_key)
                .into_iter()
                .chain(r.unread.then(|| ts_key(&r.raw.ts)))
                .max(),
        )
    });
    newest_per_channel(rows, |r| (r.raw.team_id.as_str(), r.raw.channel.as_str()))
}

struct Picked {
    top: Vec<TopRow>,
    unread_total: u32,
    channels: Vec<UnreadChannel>,
}

fn pick_timeline(
    cache: &TimelineCache,
    all: Vec<Raw>,
    watched: &[Watched],
    mut threads: Vec<UnreadThread>,
) -> Picked {
    let unread = |m: &Raw| unread_by_cache(cache, m);
    let channels = unread_channels(&all, watched, &threads, unread);
    // A parent that is still held is drawn from what `conversations.history` said last.
    for thread in &mut threads {
        let (team, channel, ts) = &thread.key;
        if let Some(held) = all
            .iter()
            .find(|m| m.team_id == *team && m.channel == *channel && m.ts == *ts)
        {
            thread.parent = held.clone();
        }
    }
    let replies: u32 = threads.iter().map(|t| t.unread.share()).sum();
    Picked {
        unread_total: count_unread(&all, unread).saturating_add(replies),
        channels,
        top: merge_thread_rows(
            select_timeline(without_watched_threads(all, watched), unread),
            threads,
            unread,
        ),
    }
}

fn people_of(m: &Raw) -> Vec<String> {
    m.bot
        .is_none()
        .then(|| m.user.clone())
        .flatten()
        .into_iter()
        .chain(mention_ids(&m.text))
        .chain(
            m.broadcast
                .iter()
                .filter_map(|b| b.parent_text.as_deref())
                .flat_map(mention_ids),
        )
        .chain(mentioned_users(&m.source))
        .filter(|user| valid_channel(user))
        .collect()
}

fn message_of(
    cache: &TimelineCache,
    workspaces: &[Workspace],
    raw: &Raw,
    unread: bool,
) -> Option<TimelineMessage> {
    let workspace = workspaces.iter().find(|w| w.team_id == raw.team_id)?;
    let user = raw
        .user
        .as_deref()
        .and_then(|u| cache.user(&raw.team_id, u));
    let name_of = |id: &str| cache.name_of(&raw.team_id, id);
    let mut message = timeline_message(raw, workspace, user, &name_of, unread);
    message.repliers = repliers_of(cache, raw);
    Some(message)
}

/// One that the cache cannot name is left out, as an icon of "不明" says nothing.
fn repliers_of(cache: &TimelineCache, raw: &Raw) -> Vec<Replier> {
    raw.reply_users
        .iter()
        .filter_map(|id| cache.user(&raw.team_id, id))
        .map(|u| Replier {
            name: u.name,
            icon_url: u.icon_url,
        })
        .collect()
}

fn unread_replies_of(
    cache: &TimelineCache,
    unread: &ThreadUnread,
    workspace: Option<&str>,
) -> UnreadReplies {
    UnreadReplies {
        count: unread.count,
        uncounted: unread.uncounted,
        share: unread.share(),
        latest_ts: unread.newest.clone(),
        replies: unread
            .replies
            .iter()
            .map(|raw| {
                let user = raw
                    .user
                    .as_deref()
                    .and_then(|u| cache.user(&raw.team_id, u));
                let name_of = |id: &str| cache.name_of(&raw.team_id, id);
                timeline_reply(raw, user, &name_of, workspace)
            })
            .collect(),
    }
}

fn history_messages(
    cache: &TimelineCache,
    workspaces: &[Workspace],
    rows: &[Raw],
) -> Vec<TimelineMessage> {
    // A history is one channel's: the workspace's emoji and user are read once, not for each row.
    let team = rows.first().map(|raw| raw.team_id.as_str());
    let custom = team.map(|t| cache.custom_emoji(t));
    let own = team.and_then(|t| cache.own_user(t));
    rows.iter()
        .filter_map(|raw| {
            let mut m = message_of(cache, workspaces, raw, false)?;
            if let Some(custom) = &custom {
                m.reactions = reactions_of(&raw.source, custom, own.as_deref());
            }
            Some(m)
        })
        .collect()
}

fn timeline_messages(
    cache: &TimelineCache,
    workspaces: &[Workspace],
    top: &[TopRow],
) -> Vec<TimelineMessage> {
    top.iter()
        .filter_map(|row| {
            let mut m = message_of(cache, workspaces, &row.raw, row.unread)?;
            m.unread_replies = row
                .replies
                .as_ref()
                .map(|unread| unread_replies_of(cache, unread, m.workspace_url.as_deref()));
            Some(m)
        })
        .collect()
}

fn watched_messages(
    cache: &TimelineCache,
    workspaces: &[Workspace],
    rows: &[WatchRow],
) -> Vec<TimelineMessage> {
    rows.iter()
        .filter_map(|row| {
            let mut m = message_of(cache, workspaces, &row.raw, row.unread)?;
            m.watch = Some(row.mark.clone());
            Some(m)
        })
        .collect()
}

/// What is not held (a channel put back whose history was dropped) comes with the next full read.
fn cached_timeline(
    cache: &TimelineCache,
    channels: &ChannelCache,
    workspaces: &[Workspace],
    hidden: &[Hidden],
    watched: &[Watched],
    seen: &[SeenThread],
) -> Timeline {
    let held = held_messages(cache, workspaces, hidden);
    let rows = watch_rows(cache, channels, workspaces, watched, &held);
    let threads = unread_threads(cache, channels, workspaces, hidden, watched, seen);
    let unchecked = unchecked_watch_rows(&rows)
        + never_checked_threads(&thread_candidates(cache, &held, &threads, watched));
    let side = side_menu(channels, workspaces, hidden, &held, &threads, |m| {
        unread_by_cache(cache, m)
    });
    let picked = pick_timeline(cache, held, watched, threads);
    let (mut pending, mut largest) = (0, 0);
    for w in workspaces {
        let kept = channels
            .lock()
            .unwrap()
            .get(&w.team_id)
            .map(|(_, list)| list.clone());
        if let Some(list) = kept {
            let list = visible_channels(list, &hidden_of(hidden, &w.team_id));
            pending += pending_channels(&list, &cache.team_history(&w.team_id));
            largest = largest.max(list.len());
        }
    }
    let (failed, missing) = cache.notice_of(workspaces);
    Timeline {
        messages: timeline_messages(cache, workspaces, &picked.top),
        watched: watched_messages(cache, workspaces, &rows),
        failed,
        missing,
        refresh_secs: refresh_secs(pending, largest, unchecked),
        pending_channels: u32::try_from(pending).unwrap_or(u32::MAX),
        unread_total: picked.unread_total,
        unread_channels: picked.channels,
        side,
    }
}

/// Messages are kept in memory only.
/// With `cached` true nothing is asked of Slack and no token is read: the list is made again from what the cache holds (`cached_timeline`), as after a channel was hidden or put back.
#[tauri::command]
pub async fn slack_timeline(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    cached: Option<bool>,
) -> Result<Timeline, String> {
    let command = "slack_timeline";
    let dir = config_dir(&app)?;
    if cached != Some(true) {
        migrate(&dir, auth.http(), &state).await;
    }
    let workspaces = load_workspaces(&dir)
        .await
        .map_err(|e| log_failure(command, "-", e))?;
    let read_teams = sorted_teams(&workspaces);
    let held = match cached {
        Some(true) => None,
        _ => match state.reads.enter(&read_teams).await {
            Entry::Read(held) => Some(held),
            Entry::Answer => None,
        },
    };
    let Some(held) = held else {
        let hidden = load_hidden(&dir).await;
        let watched = load_watched(&dir).await;
        let seen = load_thread_seen(&dir).await;
        let mut timeline = cached_timeline(
            &state.timeline,
            &state.channels,
            &workspaces,
            &hidden,
            &watched,
            &seen,
        );
        timeline.refresh_secs = live_refresh_secs(
            timeline.refresh_secs,
            state.sockets.all_connected(&workspaces),
        );
        return Ok(timeline);
    };
    let http = auth.http().clone();
    let hidden = load_hidden(&dir).await;
    let jobs = workspaces.iter().cloned().map(|w| {
        read_workspace(
            http.clone(),
            Arc::clone(&state.channels),
            Arc::clone(&state.timeline),
            hidden_of(&hidden, &w.team_id),
            w,
        )
    });
    let mut reads = run_limited(jobs, workspaces.len().max(1)).await;
    reads.sort_by_key(|r| {
        workspaces
            .iter()
            .position(|w| w.team_id == r.workspace.team_id)
    });

    let (mut all, mut failed, mut missing) = (Vec::new(), Vec::new(), Vec::new());
    let (mut largest, mut pending) = (0, 0);
    let mut no_names = HashSet::new();
    for read in &reads {
        largest = largest.max(read.channels);
        pending += read.pending;
        let lacks = read
            .scopes
            .as_deref()
            .map(|s| missing_scopes(s, &TIMELINE_SCOPES))
            .unwrap_or_default();
        if lacks.contains(&"users:read") {
            no_names.insert(read.workspace.team_id.as_str());
        }
        if !lacks.is_empty() {
            missing.push(TimelineMissing {
                team_id: read.workspace.team_id.clone(),
                team: read.workspace.team.clone(),
                scopes: lacks,
            });
        }
        all.extend(read.messages.iter().cloned());
        if let Some(error) = &read.error {
            log_failure(command, &read.workspace.team_id, error.as_str());
            failed.push(TimelineFailure {
                team_id: read.workspace.team_id.clone(),
                team: read.workspace.team.clone(),
                error: error.clone(),
            });
        }
    }
    let all = newest_first(visible_messages(all, &hidden));

    // Where the read position of each channel holding messages is: at most `INFO_BUDGET` calls per workspace that could be read, the rest use the value kept.
    let token_of_team: HashMap<&str, &str> = reads
        .iter()
        .map(|r| (r.workspace.team_id.as_str(), r.token.as_str()))
        .collect();
    let watch_tokens: HashMap<&str, &str> = reads
        .iter()
        .filter(|r| r.error.is_none())
        .map(|r| (r.workspace.team_id.as_str(), r.token.as_str()))
        .collect();
    let mut channels: Vec<(String, String, String)> = Vec::new();
    for read in reads
        .iter()
        .filter(|r| r.error.is_none() && !r.token.is_empty())
    {
        let team = read.workspace.team_id.as_str();
        let mut seen = HashSet::new();
        let marks = state.timeline.info_asked_at(team);
        // `all` is newest first, so the first message of a channel is its newest.
        let held: Vec<InfoCandidate> = all
            .iter()
            .filter(|m| m.team_id == team)
            .filter(|m| seen.insert(m.channel.clone()))
            .map(|m| InfoCandidate {
                channel: m.channel.clone(),
                newest: m.ts.clone(),
                last_read: state.timeline.last_read(team, &m.channel),
                asked: marks.get(&m.channel).copied(),
            })
            .collect();
        let asked = choose_info_channels(&held, INFO_BUDGET);
        channels.extend(
            asked
                .into_iter()
                .map(|channel| (team.to_owned(), read.token.clone(), channel)),
        );
    }
    // The user's own ID first (asked once per workspace, then remembered): the checks of the watched threads leave the user's own replies out, and run beside the read positions.
    let readable: Vec<(String, String)> = reads
        .iter()
        .filter(|r| r.error.is_none() && !r.token.is_empty())
        .map(|r| (r.workspace.team_id.clone(), r.token.clone()))
        .collect();
    let owners = readable.into_iter().map(|(team, token)| {
        let (http, cache) = (http.clone(), Arc::clone(&state.timeline));
        async move {
            own_user_id(&http, &cache, &team, &token).await;
        }
    });
    run_limited(owners, USER_CONCURRENCY).await;
    let to_check = load_watched(&dir).await;
    let thread_seen = load_thread_seen(&dir).await;
    let threads = unread_threads(
        &state.timeline,
        &state.channels,
        &workspaces,
        &hidden,
        &to_check,
        &thread_seen,
    );
    let candidates = thread_candidates(&state.timeline, &all, &threads, &to_check);
    state.timeline.prune_threads(
        &candidates
            .iter()
            .map(|c| c.key.clone())
            .collect::<Vec<WatchKey>>(),
    );
    tokio::join!(
        refresh_read_marks(&http, &state.timeline, channels),
        refresh_watched(
            &http,
            &state.timeline,
            &state.channels,
            &watch_tokens,
            &to_check,
        ),
        refresh_threads(
            &http,
            &state.timeline,
            &state.channels,
            &watch_tokens,
            &candidates,
        )
    );

    // The files again: a channel hidden, a thread watched, let go or seen, while the calls above were on their way is not listed or counted.
    let hidden = load_hidden(&dir).await;
    let watched = load_watched(&dir).await;
    let thread_seen = load_thread_seen(&dir).await;
    let all = visible_messages(all, &hidden);
    let rows = watch_rows(
        &state.timeline,
        &state.channels,
        &workspaces,
        &watched,
        &all,
    );
    let threads = unread_threads(
        &state.timeline,
        &state.channels,
        &workspaces,
        &hidden,
        &watched,
        &thread_seen,
    );
    let unchecked = unchecked_watch_rows(&rows)
        + never_checked_threads(&thread_candidates(
            &state.timeline,
            &all,
            &threads,
            &watched,
        ));
    let side = side_menu(&state.channels, &workspaces, &hidden, &all, &threads, |m| {
        unread_by_cache(&state.timeline, m)
    });
    let picked = pick_timeline(&state.timeline, all, &watched, threads);

    // Names: the senders and the people the rows and their unread replies draw, once each, in the order the list shows them; the people who replied in a thread (S-5) come after all of them, so that they never take a sender's place in the `USER_LOOKUPS`.
    let mut seen = HashSet::new();
    let drawn: Vec<&Raw> = picked
        .top
        .iter()
        .flat_map(|row| {
            std::iter::once(&row.raw).chain(row.replies.iter().flat_map(|u| u.replies.iter()))
        })
        .chain(rows.iter().map(|r| &r.raw))
        .collect();
    let wanted = drawn
        .iter()
        .flat_map(|m| {
            people_of(m)
                .into_iter()
                .map(|user| (m.team_id.clone(), user))
                .collect::<Vec<_>>()
        })
        .chain(drawn.iter().flat_map(|m| {
            m.reply_users
                .iter()
                .map(|user| (m.team_id.clone(), user.clone()))
                .collect::<Vec<_>>()
        }))
        .filter(|(team, _)| !no_names.contains(team.as_str()))
        .filter(|pair| seen.insert(pair.clone()));
    let wanted: Vec<(String, String, String)> = needing_lookup(
        wanted,
        |(team, user)| state.timeline.needs_lookup(team, user),
        USER_LOOKUPS,
    )
    .into_iter()
    .filter_map(|(team, user)| {
        let token = token_of_team.get(team.as_str())?.to_string();
        Some((team, token, user))
    })
    .collect();
    let teams = watch_tokens
        .iter()
        .filter(|(_, token)| !token.is_empty())
        .map(|(team, token)| (team.to_string(), token.to_string()))
        .collect();
    tokio::join!(
        lookup_users(&http, &state.timeline, wanted),
        lookup_groups(API_URL, &http, &state.timeline, teams),
    );

    let messages = timeline_messages(&state.timeline, &workspaces, &picked.top);
    let watched = watched_messages(&state.timeline, &workspaces, &rows);
    state.timeline.put_notice(&failed, &missing);
    let live = state.sockets.all_connected(&workspaces);
    let refresh = live_refresh_secs(refresh_secs(pending, largest, unchecked), live);
    if failed.is_empty() {
        held.record(Instant::now(), refresh, read_teams);
    }
    Ok(Timeline {
        messages,
        watched,
        failed,
        missing,
        refresh_secs: refresh,
        pending_channels: u32::try_from(pending).unwrap_or(u32::MAX),
        unread_total: picked.unread_total,
        unread_channels: picked.channels,
        side,
    })
}

/// A file that cannot be read is an empty list, as far as the list goes.
async fn load_hidden(dir: &Path) -> Vec<Hidden> {
    let dir = dir.to_owned();
    match blocking(move || load_list::<Hidden>(&dir, HIDDEN_FILE, HIDDEN_KEY)).await {
        Ok(list) => clean_hidden(list),
        Err(e) => {
            log_failure("slack_hidden", "-", e);
            Vec::new()
        }
    }
}

/// A file that cannot be read is an empty list, as far as the list goes.
async fn load_watched(dir: &Path) -> Vec<Watched> {
    let dir = dir.to_owned();
    match blocking(move || load_list::<Watched>(&dir, WATCHED_FILE, WATCHED_KEY)).await {
        Ok(list) => clean_watched(list),
        Err(e) => {
            log_failure("slack_watched", "-", e);
            Vec::new()
        }
    }
}

/// A file that cannot be read is an empty list, as far as the list goes.
async fn load_thread_seen(dir: &Path) -> Vec<SeenThread> {
    let dir = dir.to_owned();
    match blocking(move || load_list::<SeenThread>(&dir, THREAD_SEEN_FILE, THREAD_SEEN_KEY)).await {
        Ok(list) => clean_seen(list),
        Err(e) => {
            log_failure("slack_thread_seen", "-", e);
            Vec::new()
        }
    }
}

/// A file that cannot be read is an error, not an empty list to be written over.
fn save_seen_moves(dir: &Path, moves: Vec<(WatchKey, String)>) -> Result<bool, String> {
    let workspaces: Vec<Workspace> = load_list(dir, WORKSPACES_FILE, WORKSPACES_KEY)?;
    let moves: Vec<(WatchKey, String)> = moves
        .into_iter()
        .filter(|(key, _)| workspaces.iter().any(|w| w.team_id == key.0))
        .collect();
    let list = clean_seen(load_list(dir, THREAD_SEEN_FILE, THREAD_SEEN_KEY)?);
    let (list, moved) = with_thread_seen(list, &moves);
    if moved {
        save_list(dir, THREAD_SEEN_FILE, THREAD_SEEN_KEY, &list)?;
    }
    Ok(moved)
}

#[tauri::command]
pub async fn slack_hidden_list(
    app: AppHandle,
    state: State<'_, SlackState>,
) -> Result<Vec<HiddenChannel>, String> {
    let dir = config_dir(&app)?;
    let workspaces = load_workspaces(&dir)
        .await
        .map_err(|e| log_failure("slack_hidden_list", "-", e))?;
    let hidden = load_hidden(&dir).await;
    Ok(hidden_channels(&hidden, &workspaces, |team, channel| {
        kept_channel_name(&state.channels, team, channel)
    }))
}

/// Slack itself is not told.
#[tauri::command]
pub async fn slack_hide_channel(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
) -> Result<bool, String> {
    let command = "slack_hide_channel";
    if token_key(&team_id).is_err() || !valid_channel(&channel) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    let team = team_id.clone();
    blocking(move || {
        // A file that cannot be read is an error, not an empty list to be written over.
        let list = clean_hidden(load_list(&dir, HIDDEN_FILE, HIDDEN_KEY)?);
        let list = with_hidden(
            list,
            Hidden {
                team_id: team,
                channel,
            },
        );
        save_list(&dir, HIDDEN_FILE, HIDDEN_KEY, &list)
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    Ok(true)
}

#[tauri::command]
pub async fn slack_unhide_channel(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
) -> Result<bool, String> {
    let command = "slack_unhide_channel";
    if token_key(&team_id).is_err() || !valid_channel(&channel) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    let team = team_id.clone();
    blocking(move || {
        let list = clean_hidden(load_list(&dir, HIDDEN_FILE, HIDDEN_KEY)?);
        save_list(
            &dir,
            HIDDEN_FILE,
            HIDDEN_KEY,
            &without_hidden(list, &team, &channel),
        )
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    Ok(true)
}

/// A file that cannot be read folds none.
#[tauri::command]
pub async fn slack_side_folded(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = config_dir(&app)?;
    match blocking(move || load_list::<String>(&dir, SIDE_FILE, SIDE_KEY)).await {
        Ok(list) => Ok(clean_folded(list)),
        Err(e) => {
            log_failure("slack_side_folded", "-", e);
            Ok(Vec::new())
        }
    }
}

#[tauri::command]
pub async fn slack_set_side_folded(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_ids: Vec<String>,
) -> Result<bool, String> {
    let command = "slack_set_side_folded";
    if team_ids.iter().any(|t| token_key(t).is_err()) {
        return Err(log_failure(command, "-", BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    blocking(move || save_list(&dir, SIDE_FILE, SIDE_KEY, &clean_folded(team_ids)))
        .await
        .map_err(|e| log_failure(command, "-", e))?;
    Ok(true)
}

/// The replies that exist now are not new: the thread is read (`conversations.replies`) and its newest reply is where the "new" count starts.
/// With `seen_ts` (what `slack_unwatch` answered) nothing is asked of Slack and the thread is watched from that reply on, which puts a thread back as it was.
#[tauri::command]
pub async fn slack_watch(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
    seen_ts: Option<String>,
) -> Result<bool, String> {
    let command = "slack_watch";
    if token_key(&team_id).is_err()
        || !valid_channel(&channel)
        || !valid_ts(&ts)
        || seen_ts.as_deref().is_some_and(|s| !valid_ts(s))
    {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let seen = match seen_ts {
        Some(seen) => seen,
        None => {
            let workspaces = load_workspaces(&dir)
                .await
                .map_err(|e| log_failure(command, &team_id, e))?;
            let workspace = workspaces
                .iter()
                .find(|w| w.team_id == team_id)
                .ok_or_else(|| log_failure(command, &team_id, NO_WORKSPACE))?;
            // While Slack's rate limit stops the checks of this workspace, nothing is sent: the same stop as the list's.
            if state.timeline.replies_limited(&team_id) {
                return Err(log_failure(command, &team_id, WATCH_LIMITED));
            }
            let token = token_of(&team_id)
                .await
                .map_err(|e| log_failure(command, &team_id, e))?;
            let (reply, _) = call_scoped_retrying(
                auth.http(),
                &token,
                "conversations.replies",
                Payload::Form(&watch_params(&channel, &ts)),
                0,
            )
            .await
            .map_err(|e| {
                if let Some(wait) = e.rate_limited {
                    state.timeline.limit_replies(&team_id, wait);
                    return log_failure(command, &team_id, WATCH_LIMITED);
                }
                log_failure(command, &team_id, read_error(e, &workspace.team))
            })?;
            let named = kept_channel(&state.channels, &team_id, &channel)
                .unwrap_or_else(|| Channel::plain(channel.clone(), channel.clone(), false));
            let own = state.timeline.own_user(&team_id);
            let read = watch_read_of(&reply, &team_id, &named, &ts, own.as_deref());
            let WatchRead::Thread { latest_reply, .. } = &read else {
                return Err(log_failure(command, &team_id, UNWATCHABLE));
            };
            let seen = latest_reply.clone().unwrap_or_else(|| ts.clone());
            state
                .timeline
                .record_watch((team_id.clone(), channel.clone(), ts.clone()), Some(read));
            seen
        }
    };
    let _files = state.files.lock().await;
    // The workspace may have been removed while the thread was read (removing it holds this lock): nothing is saved for a workspace that is gone.
    let workspaces = load_workspaces(&dir)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    if !workspaces.iter().any(|w| w.team_id == team_id) {
        return Err(log_failure(command, &team_id, NO_WORKSPACE));
    }
    let team = team_id.clone();
    blocking(move || {
        // A file that cannot be read is an error, not an empty list to be written over.
        let list = clean_watched(load_list(&dir, WATCHED_FILE, WATCHED_KEY)?);
        let list = with_watched(
            list,
            Watched {
                team_id: team,
                channel,
                ts,
                seen_ts: seen,
            },
        );
        save_list(&dir, WATCHED_FILE, WATCHED_KEY, &list)
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    Ok(true)
}

/// Answers the newest reply it had been seen up to (`None`: it was not watched), which `slack_watch` takes to put it back as it was. That reply also stays seen in `slack-thread-seen.json` (S-14); a failure to save that is only logged.
#[tauri::command]
pub async fn slack_unwatch(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
) -> Result<Option<String>, String> {
    let command = "slack_unwatch";
    if token_key(&team_id).is_err() || !valid_channel(&channel) || !valid_ts(&ts) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    let team = team_id.clone();
    blocking(move || {
        let list = clean_watched(load_list(&dir, WATCHED_FILE, WATCHED_KEY)?);
        let key = (team, channel, ts);
        let (list, taken) = take_watched(list, &key);
        if let Some(seen) = &taken {
            save_list(&dir, WATCHED_FILE, WATCHED_KEY, &list)?;
            // What was seen while it was watched stays seen when it is read for unread replies again (S-14).
            if let Err(e) = save_seen_moves(&dir, vec![(key.clone(), seen.clone())]) {
                log_failure(command, &key.0, e);
            }
        }
        Ok(taken)
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))
}

#[tauri::command]
pub async fn slack_watch_seen(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
    latest_ts: Option<String>,
) -> Result<bool, String> {
    let command = "slack_watch_seen";
    if token_key(&team_id).is_err()
        || !valid_channel(&channel)
        || !valid_ts(&ts)
        || latest_ts.as_deref().is_some_and(|t| !valid_ts(t))
    {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let key = (team_id.clone(), channel, ts);
    // A thread the cache has no check of is not watched (`slack_watch` records one; a thread put back by "元に戻す" has none until the next read checks it): nothing to move, and the lock and the file are left alone.
    let Some(entry) = state.timeline.watch_entry(&key) else {
        return Ok(false);
    };
    let checked = match entry {
        WatchEntry {
            read: Some(WatchRead::Thread { latest_reply, .. }),
            ..
        } => latest_reply,
        _ => None,
    };
    let Some(latest) = seen_target(checked.as_deref(), latest_ts.as_deref()) else {
        return Ok(false);
    };
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    blocking(move || {
        let list = clean_watched(load_list(&dir, WATCHED_FILE, WATCHED_KEY)?);
        let (list, moved) = with_seen(list, &key, &latest);
        if moved {
            save_list(&dir, WATCHED_FILE, WATCHED_KEY, &list)?;
        }
        Ok(moved)
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))
}

/// For a thread that is not watched (a watched one has `slack_watch_seen`). Slack has no way to be told, and is asked nothing (S-14).
#[tauri::command]
pub async fn slack_thread_seen(
    app: AppHandle,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
    latest_ts: String,
) -> Result<bool, String> {
    let command = "slack_thread_seen";
    if token_key(&team_id).is_err()
        || !valid_channel(&channel)
        || !valid_ts(&ts)
        || !valid_ts(&latest_ts)
    {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let _files = state.files.lock().await;
    let team = team_id.clone();
    blocking(move || {
        let key = (team, channel, ts);
        let watched = clean_watched(load_list(&dir, WATCHED_FILE, WATCHED_KEY)?);
        if watched.iter().any(|w| w.key() == key) {
            return Ok(false);
        }
        save_seen_moves(&dir, vec![(key, latest_ts)])
    })
    .await
    .map_err(|e| log_failure(command, &team_id, e))
}

/// Nothing is sent for a position that is not later, or for a channel whose position is not known. Returns whether it was sent.
#[tauri::command]
pub async fn slack_mark_read(
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
) -> Result<bool, String> {
    let command = "slack_mark_read";
    if token_key(&team_id).is_err() || !valid_channel(&channel) || !valid_ts(&ts) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    if !moves_forward(state.timeline.last_read(&team_id, &channel).as_deref(), &ts) {
        return Ok(false);
    }
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let form = [("channel", channel.clone()), ("ts", ts.clone())];
    call(
        auth.http(),
        &token,
        "conversations.mark",
        Payload::Form(&form),
    )
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;
    state.timeline.advance_last_read(&team_id, &channel, &ts);
    Ok(true)
}

/// Give a reply's `thread_ts`, not its own `ts`.
#[tauri::command]
pub async fn slack_thread(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    ts: String,
) -> Result<SlackThread, String> {
    let command = "slack_thread";
    if token_key(&team_id).is_err() || !valid_channel(&channel) || !valid_ts(&ts) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let dir = config_dir(&app)?;
    let workspaces = load_workspaces(&dir)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let workspace = workspaces
        .iter()
        .find(|w| w.team_id == team_id)
        .ok_or_else(|| log_failure(command, &team_id, NO_WORKSPACE))?;
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    // The buttons of a Sentry notification are pressed in the app only when the workspace has a Sentry token (S-30).
    let sentry = crate::sentry::has_token(&dir, &team_id).await;
    let Pages { pages, more } = read_pages(
        auth.http(),
        command,
        &token,
        workspace,
        &channel,
        &ts,
        thread_slim,
    )
    .await
    .map_err(|e| log_failure(command, &team_id, e))?;

    let mut seen = HashSet::new();
    let wanted = pages
        .iter()
        .flat_map(|m| {
            let sender = bot_of(m).is_none().then(|| m["user"].as_str()).flatten();
            sender
                .map(str::to_owned)
                .into_iter()
                .chain(mention_ids(m["text"].as_str().unwrap_or_default()))
                .chain(mentioned_users(m))
                .collect::<Vec<_>>()
        })
        .filter(|user| valid_channel(user) && seen.insert(user.clone()));
    let wanted: Vec<(String, String, String)> = needing_lookup(
        wanted,
        |user| state.timeline.needs_lookup(&team_id, user),
        USER_LOOKUPS,
    )
    .into_iter()
    .map(|user| (team_id.clone(), token.clone(), user))
    .collect();
    let teams = vec![(team_id.clone(), token.clone())];
    // The custom emoji are asked for only when a message of the thread has a reaction (S-26).
    let has_reaction = pages.iter().any(has_reactions);
    let emoji_teams = if has_reaction {
        teams.clone()
    } else {
        Vec::new()
    };
    // Who the token is, to tell the reactions the user gave themselves (S-25), only when a message has one.
    let own = async {
        if has_reaction {
            own_user_id(auth.http(), &state.timeline, &team_id, &token).await
        } else {
            None
        }
    };
    let (_, _, _, own) = tokio::join!(
        lookup_users(auth.http(), &state.timeline, wanted),
        lookup_groups(API_URL, auth.http(), &state.timeline, teams),
        lookup_emoji(API_URL, auth.http(), &state.timeline, emoji_teams),
        own,
    );

    let name_of = |id: &str| state.timeline.name_of(&team_id, id);
    let workspace_url = workspace_base(&workspace.url);
    let custom = state.timeline.custom_emoji(&team_id);
    let messages = pages
        .iter()
        .map(|m| {
            let user = m["user"]
                .as_str()
                .and_then(|u| state.timeline.user(&team_id, u));
            thread_message(
                m,
                user,
                &name_of,
                workspace_url.as_deref(),
                &custom,
                own.as_deref(),
                &|ts, parent| permalink(&workspace.url, &channel, ts, parent),
                sentry,
            )
        })
        .collect();
    Ok(SlackThread {
        team_id,
        channel,
        ts,
        messages,
        truncated: more,
    })
}

fn held_channel(state: &SlackState, team_id: &str, channel: &str) -> Option<Channel> {
    state
        .channels
        .lock()
        .unwrap()
        .get(team_id)
        .and_then(|(_, list)| list.iter().find(|c| c.id == channel).cloned())
}

/// It reads `conversations.history` of that one channel and changes no read position. `unread` is false for every message: the history is not the unread list.
#[tauri::command]
pub async fn slack_channel_history(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
) -> Result<Vec<TimelineMessage>, String> {
    let command = "slack_channel_history";
    if token_key(&team_id).is_err() || !valid_channel(&channel) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    // A workspace the full read found rate-limited is not called until the wait has passed.
    if state.timeline.rate_limited(&team_id) {
        return Err(log_failure(command, &team_id, RATE_LIMITED_ERROR));
    }
    let workspaces = load_workspaces(&config_dir(&app)?)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let workspace = workspaces
        .iter()
        .find(|w| w.team_id == team_id)
        .ok_or_else(|| log_failure(command, &team_id, NO_WORKSPACE))?;
    let known = held_channel(&state, &team_id, &channel)
        .ok_or_else(|| log_failure(command, &team_id, "チャンネルが見つかりません"))?;
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let form = [
        ("channel", channel.clone()),
        ("limit", CHANNEL_HISTORY_LIMIT.to_owned()),
    ];
    let reply = call(
        auth.http(),
        &token,
        "conversations.history",
        Payload::Form(&form),
    )
    .await
    .map_err(|e| {
        log_failure(
            command,
            &team_id,
            history_failure(&state.timeline, &team_id, &workspace.team, e),
        )
    })?;
    let rows = history_rows(&reply, &team_id, &known);

    let mut seen = HashSet::new();
    let wanted: Vec<(String, String, String)> = needing_lookup(
        rows.iter()
            .flat_map(people_of)
            .chain(rows.iter().flat_map(|m| m.reply_users.iter().cloned()))
            .filter(|user| seen.insert(user.clone())),
        |user| state.timeline.needs_lookup(&team_id, user),
        USER_LOOKUPS,
    )
    .into_iter()
    .map(|user| (team_id.clone(), token.clone(), user))
    .collect();
    let teams = vec![(team_id.clone(), token.clone())];
    // The custom emoji are asked for only when a message of the history has a reaction (S-26).
    let has_reaction = rows.iter().any(|r| has_reactions(&r.source));
    let emoji_teams = if has_reaction {
        teams.clone()
    } else {
        Vec::new()
    };
    // Who the token is (kept in the cache `history_messages` reads), to tell the reactions the user gave themselves (S-25), only when a message has one.
    let own = async {
        if has_reaction {
            own_user_id(auth.http(), &state.timeline, &team_id, &token).await;
        }
    };
    tokio::join!(
        lookup_users(auth.http(), &state.timeline, wanted),
        lookup_groups(API_URL, auth.http(), &state.timeline, teams),
        lookup_emoji(API_URL, auth.http(), &state.timeline, emoji_teams),
        own,
    );
    Ok(history_messages(&state.timeline, &workspaces, &rows))
}

/// The channel must be one the workspace's channel list holds, as for its history. The text goes to Slack only here, on the user's click.
#[tauri::command]
pub async fn slack_channel_post(
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
    channel: String,
    text: String,
    markdown: Option<bool>,
) -> Result<bool, String> {
    let command = "slack_channel_post";
    if token_key(&team_id).is_err() || held_channel(&state, &team_id, &channel).is_none() {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    send_post(
        auth.http(),
        command,
        &team_id,
        &channel,
        None,
        &text,
        PostForm::rich(markdown),
    )
    .await?;
    Ok(true)
}

/// The text goes to Slack only here, on the user's click.
#[tauri::command]
pub async fn slack_reply(
    auth: State<'_, Auth>,
    team_id: String,
    channel: String,
    thread_ts: String,
    text: String,
    markdown: Option<bool>,
) -> Result<bool, String> {
    send_post(
        auth.http(),
        "slack_reply",
        &team_id,
        &channel,
        Some(&thread_ts),
        &text,
        PostForm::rich(markdown),
    )
    .await?;
    Ok(true)
}

/// The longest name of a reaction, not counting a skin tone (Slack's custom emoji names stop at 100 characters).
const REACTION_NAME_MAX: usize = 100;

/// Whether `name` can be a reaction's name (S-25): the form `reactions_of` gives it back in `Reaction::name`. The emoji's own name is one or more letters or digits of any script (a custom emoji may be named in Japanese),
/// `_`, `-`, `+` or `'`, never upper case, with no colon or space, at most `REACTION_NAME_MAX` characters; it may be followed by `::skin-tone-2` to `::skin-tone-6`.
fn valid_reaction_name(name: &str) -> bool {
    let (base, tone) = name.split_once("::").unzip();
    let base = base.unwrap_or(name);
    let tone_ok = tone.is_none_or(|t| {
        t.strip_prefix("skin-tone-")
            .is_some_and(|n| matches!(n, "2" | "3" | "4" | "5" | "6"))
    });
    tone_ok
        && !base.is_empty()
        && base.chars().count() <= REACTION_NAME_MAX
        && base.chars().all(|c| {
            (c.is_alphanumeric() && !c.is_uppercase()) || matches!(c, '_' | '-' | '+' | '\'')
        })
}

fn valid_reaction_target(team_id: &str, channel: &str, ts: &str, name: &str) -> bool {
    token_key(team_id).is_ok()
        && valid_channel(channel)
        && valid_ts(ts)
        && valid_reaction_name(name)
}

/// An emoji without its variation selector, so that the two spellings of one emoji (`☺` and `☺️`) are the same key.
fn emoji_key(emoji: &str) -> String {
    emoji.replace('\u{FE0F}', "")
}

/// An emoji Slack's table names is listed under that name (Slack's own: `thinking_face`, where the crate says `thinking`); the others under the crate's first shortcode. A name `valid_reaction_name` refuses is left out.
fn build_standard_emoji() -> Vec<CatalogEmoji> {
    let mut slack_names: HashMap<String, &str> = HashMap::new();
    for (name, emoji) in slack_emoji::EMOJI {
        slack_names.entry(emoji_key(emoji)).or_insert(name);
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push = |name: &str, emoji: &str| {
        if valid_reaction_name(name) && seen.insert(emoji_key(emoji)) {
            out.push(CatalogEmoji {
                name: name.to_owned(),
                emoji: emoji.to_owned(),
            });
        }
    };
    for e in emojis::iter() {
        let name = slack_names
            .get(&emoji_key(e.as_str()))
            .copied()
            .or_else(|| e.shortcode());
        if let Some(name) = name {
            push(name, e.as_str());
        }
    }
    for (name, emoji) in slack_emoji::EMOJI {
        push(name, emoji);
    }
    out
}

fn standard_emoji() -> &'static [CatalogEmoji] {
    static LIST: OnceLock<Vec<CatalogEmoji>> = OnceLock::new();
    LIST.get_or_init(build_standard_emoji)
}

fn emoji_catalog(custom: &EmojiList) -> EmojiCatalog {
    let mut listed: Vec<CatalogCustom> = custom
        .iter()
        .filter(|(name, value)| !value.starts_with("alias:") && valid_reaction_name(name))
        .filter_map(|(name, _)| match resolve_emoji(custom, name) {
            Some(EmojiLook::Image(image)) => Some(CatalogCustom {
                name: name.clone(),
                image,
            }),
            _ => None,
        })
        .collect();
    listed.sort_by(|a, b| a.name.cmp(&b.name));
    let own: HashSet<&str> = listed.iter().map(|c| c.name.as_str()).collect();
    let standard = standard_emoji()
        .iter()
        .filter(|e| !own.contains(e.name.as_str()))
        .cloned()
        .collect();
    EmojiCatalog {
        standard,
        custom: listed,
    }
}

fn react_error(e: SlackError) -> String {
    match e.code.as_deref() {
        Some("missing_scope") => format!(
            "Slack アプリに {} のスコープがありません。追加して、トークンを貼り直してください",
            if e.needed.is_empty() {
                "reactions:write"
            } else {
                &e.needed
            }
        ),
        Some("too_many_reactions") => {
            "このメッセージにはこれ以上リアクションを付けられません".into()
        }
        Some("too_many_emoji") => {
            "このメッセージにはこれ以上違う絵文字のリアクションを付けられません".into()
        }
        Some("invalid_name") => "この絵文字はリアクションに使えません".into(),
        Some("message_not_found") => "メッセージが見つかりません".into(),
        Some("thread_locked") => "このスレッドはロックされています".into(),
        Some("is_archived") => {
            "アーカイブされたチャンネルのメッセージにはリアクションを付けられません".into()
        }
        Some("not_reactable") => "このメッセージにはリアクションを付けられません".into(),
        _ => e.message,
    }
}

/// `Ok(true)`: Slack changed it. `Ok(false)`: it was so already (`already_reacted` when adding, `no_reaction` when taking off), which is the state the user asked for, so it is no failure.
async fn react_at(
    api_url: &str,
    http: &reqwest::Client,
    token: &str,
    channel: &str,
    ts: &str,
    name: &str,
    add: bool,
) -> Result<bool, SlackError> {
    let body = json!({"channel": channel, "timestamp": ts, "name": name});
    let (method, already) = if add {
        ("reactions.add", "already_reacted")
    } else {
        ("reactions.remove", "no_reaction")
    };
    match call_scoped_at(
        api_url,
        http,
        token,
        method,
        Payload::Json(&body),
        MAX_RETRIES,
    )
    .await
    {
        Ok(_) => Ok(true),
        Err(e) if e.code.as_deref() == Some(already) => Ok(false),
        Err(e) => Err(e),
    }
}

/// The thread may be in a channel, a DM or a group DM, so only the form of `channel` and `ts` is checked, and the workspace must be a connected one.
/// The call is made only here, on the user's click.
#[tauri::command]
pub async fn slack_react(
    app: AppHandle,
    auth: State<'_, Auth>,
    team_id: String,
    channel: String,
    ts: String,
    name: String,
    add: bool,
) -> Result<bool, String> {
    let command = "slack_react";
    if !valid_reaction_target(&team_id, &channel, &ts, &name) {
        return Err(log_failure(command, &team_id, BAD_TARGET));
    }
    let workspaces = load_workspaces(&config_dir(&app)?)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    if !workspaces.iter().any(|w| w.team_id == team_id) {
        return Err(log_failure(command, &team_id, NO_WORKSPACE));
    }
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    react_at(API_URL, auth.http(), &token, &channel, &ts, &name, add)
        .await
        .map_err(|e| log_failure(command, &team_id, react_error(e)))
}

/// Only the form of `team_id` and the connected workspace are checked; nothing is sent to Slack but the one `emoji.list` call when the cache has no fresh answer.
#[tauri::command]
pub async fn slack_emoji_catalog(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, SlackState>,
    team_id: String,
) -> Result<EmojiCatalog, String> {
    let command = "slack_emoji_catalog";
    token_key(&team_id).map_err(|e| log_failure(command, &team_id, e))?;
    let workspaces = load_workspaces(&config_dir(&app)?)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    if !workspaces.iter().any(|w| w.team_id == team_id) {
        return Err(log_failure(command, &team_id, NO_WORKSPACE));
    }
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    lookup_emoji(
        API_URL,
        auth.http(),
        &state.timeline,
        vec![(team_id.clone(), token)],
    )
    .await;
    Ok(emoji_catalog(&state.timeline.custom_emoji(&team_id)))
}

/// The attached images at `urls` (a thread's `thumb_url`s) as data: URIs by URL. The workspace's token goes to `files.slack.com` and nowhere else
/// (`images::fetch_slack_files`); anything else, an image that cannot be fetched, and a token without `files:read` are left out of the map.
#[tauri::command]
pub async fn slack_file_images(
    state: State<'_, SlackState>,
    team_id: String,
    urls: Vec<String>,
) -> Result<HashMap<String, Arc<str>>, String> {
    let command = "slack_file_images";
    let token = token_of(&team_id)
        .await
        .map_err(|e| log_failure(command, &team_id, e))?;
    let urls = urls.into_iter().take(FILE_IMAGES_MAX).collect();
    Ok(fetch_slack_files(&state.images, &team_id, &token, urls).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_service_has_an_old_one_to_move_from() {
        assert_eq!(
            keychain::old_service(TOKEN_SERVICE).as_deref(),
            Some("jp.mysis.cookapps.slack")
        );
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-slack-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn parsed(raw: &str) -> (String, Option<String>) {
        let link = parse_url(raw).unwrap();
        (link.channel, link.thread_ts)
    }

    fn workspace(team_id: &str, url: &str) -> Workspace {
        Workspace {
            team_id: team_id.into(),
            team: format!("team {team_id}"),
            user: "u".into(),
            url: url.into(),
        }
    }

    #[test]
    fn a_bot_token_is_told_from_a_user_token() {
        assert!(is_bot_token("xoxb-1-2-abc"));
        assert!(!is_bot_token("xoxp-1-2-abc"));
    }

    #[test]
    fn a_message_link_replies_to_that_message() {
        assert_eq!(
            parsed("https://example.slack.com/archives/C0123ABC/p1761785520123456"),
            ("C0123ABC".into(), Some("1761785520.123456".into()))
        );
    }

    #[test]
    fn a_reply_link_uses_its_thread_ts_as_the_parent() {
        assert_eq!(
            parsed(
                "https://example.slack.com/archives/C0123ABC/p1761785999000001?thread_ts=1761785520.123456&cid=C0123ABC"
            ),
            ("C0123ABC".into(), Some("1761785520.123456".into()))
        );
    }

    #[test]
    fn a_channel_link_posts_a_new_message() {
        assert_eq!(
            parsed(" https://example.slack.com/archives/C0123ABC/ "),
            ("C0123ABC".into(), None)
        );
        assert_eq!(
            parsed("https://slack.com/archives/C0123ABC"),
            ("C0123ABC".into(), None)
        );
    }

    #[test]
    fn a_link_carries_its_lower_cased_host() {
        assert_eq!(
            parse_url("https://Example.Slack.com/archives/C0123ABC")
                .unwrap()
                .host,
            "example.slack.com"
        );
    }

    #[test]
    fn links_that_are_not_slack_message_or_channel_links_are_refused() {
        for bad in [
            "",
            "example.slack.com/archives/C0123ABC",
            "http://example.slack.com/archives/C0123ABC",
            "https://evilslack.com/archives/C0123ABC",
            "https://slack.com.evil.com/archives/C0123ABC",
            "https://user@example.slack.com/archives/C0123ABC",
            "https://example.slack.com:8443/archives/C0123ABC",
            "https://example.slack.com/archives/c0123abc",
            "https://example.slack.com/archives/C01/23",
            "https://example.slack.com/archives/C0123ABC/p123",
            "https://example.slack.com/archives/C0123ABC/p17617855201234xx",
            "https://example.slack.com/archives/C0123ABC/q1761785520123456",
            "https://example.slack.com/archives/C0123ABC/p1761785520123456/x",
            "https://example.slack.com/archives/C0123ABC?thread_ts=abc",
            "https://example.slack.com/messages/C0123ABC",
            "https://example.slack.com/",
        ] {
            assert!(parse_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_token_is_kept_under_its_team_id_and_never_under_the_legacy_name() {
        assert_eq!(token_key("T0123ABC"), Ok("T0123ABC".into()));
        for bad in ["", LEGACY_USER, "t0123", "T01/23", "T01 23", "T0123\n"] {
            assert!(token_key(bad).is_err(), "{bad:?}");
        }
    }

    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn a_token_is_read_from_the_keychain_once_and_then_kept() {
        let tokens = Mutex::new(Tokens::new());
        let reads = std::sync::atomic::AtomicUsize::new(0);
        let read = || async {
            reads.fetch_add(1, Ordering::SeqCst);
            Ok(Some("xoxp-a".to_owned()))
        };
        run(async {
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-a".into()));
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-a".into()));
            assert_eq!(token_via(&tokens, "T2", read).await, Ok("xoxp-a".into()));
        });
        assert_eq!(reads.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_dropped_token_is_read_from_the_keychain_again() {
        let tokens = Mutex::new(Tokens::new());
        let stored = Mutex::new("xoxp-old".to_owned());
        let read = || async { Ok(Some(stored.lock().unwrap().clone())) };
        run(async {
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-old".into()));
            *stored.lock().unwrap() = "xoxp-new".to_owned();
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-old".into()));
            lock_tokens(&tokens).forget("T1");
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-new".into()));
        });
    }

    #[test]
    fn a_token_read_before_a_drop_is_not_kept_after_it() {
        let tokens = Mutex::new(Tokens::new());
        let read = || async {
            lock_tokens(&tokens).forget("T1");
            Ok(Some("xoxp-old".to_owned()))
        };
        run(async {
            assert_eq!(token_via(&tokens, "T1", read).await, Ok("xoxp-old".into()));
        });
        assert!(lock_tokens(&tokens).by_team.is_empty());
    }

    #[test]
    fn a_workspace_with_no_token_keeps_nothing() {
        let tokens = Mutex::new(Tokens::new());
        let read = || async { Ok(None) };
        run(async {
            assert_eq!(token_via(&tokens, "T1", read).await, Err(NO_TOKEN.into()));
        });
        assert!(lock_tokens(&tokens).by_team.is_empty());
    }

    #[test]
    fn a_refused_token_is_dropped_from_every_workspace_that_kept_it() {
        let mut tokens = Tokens::new();
        tokens.put("T1", "xoxp-dead".into(), 0);
        tokens.put("T2", "xoxp-dead".into(), 0);
        tokens.put("T3", "xoxp-live".into(), 0);
        tokens.forget_token("xoxp-dead");
        assert_eq!(tokens.by_team.len(), 1);
        assert_eq!(
            tokens.by_team.get("T3").map(String::as_str),
            Some("xoxp-live")
        );
    }

    #[test]
    fn an_answer_that_the_token_is_dead_drops_the_kept_token() {
        let (url, server) = serve_reply(r#"{"ok":false,"error":"token_revoked"}"#);
        lock_tokens(kept_cell())
            .by_team
            .insert("TDEAD2011".into(), "xoxp-dead-2011".into());
        let error = run(call_scoped_at(
            &url,
            &reqwest::Client::new(),
            "xoxp-dead-2011",
            "auth.test",
            Payload::Empty,
            0,
        ))
        .unwrap_err();
        server.join().unwrap();
        assert!(error.token_dead);
        assert!(!lock_tokens(kept_cell()).by_team.contains_key("TDEAD2011"));
    }

    #[test]
    fn a_link_finds_the_workspace_of_its_host() {
        let list = vec![
            workspace("T1", "https://alpha.slack.com/"),
            workspace("T2", "https://beta.slack.com/"),
            workspace("T3", ""),
        ];
        let found = |host: &str| workspace_for_host(&list, host).map(|w| w.team_id.as_str());
        assert_eq!(found("beta.slack.com"), Some("T2"));
        assert_eq!(found("alpha.slack.com"), Some("T1"));
        assert_eq!(found("gamma.slack.com"), None);
        assert_eq!(found("slack.com"), None);
        assert_eq!(found(""), None);
    }

    #[test]
    fn auth_test_makes_a_workspace_only_with_a_team_id() {
        let reply = json!({"ok": true, "team_id": "T1", "team": "A", "user": "u", "url": "https://a.slack.com/"});
        assert_eq!(
            workspace_of(&reply),
            Some(Workspace {
                team_id: "T1".into(),
                team: "A".into(),
                user: "u".into(),
                url: "https://a.slack.com/".into()
            })
        );
        assert_eq!(workspace_of(&json!({"ok": true})), None);
        assert_eq!(workspace_of(&json!({"team_id": "t/1"})), None);
    }

    #[test]
    fn a_workspace_is_replaced_in_place_by_its_team_id_and_removed_by_it() {
        let a = workspace("T1", "https://a.slack.com/");
        let b = workspace("T2", "https://b.slack.com/");
        let mut b2 = b.clone();
        b2.user = "new".into();
        let list = with_workspace(vec![a.clone(), b], b2.clone());
        assert_eq!(list, vec![a.clone(), b2]);
        let list = with_workspace(list, workspace("T3", "https://c.slack.com/"));
        assert_eq!(list.len(), 3);
        assert_eq!(without_workspace(list.clone(), "T9"), list);
        assert_eq!(without_workspace(list, "T2").len(), 2);
    }

    #[test]
    fn the_legacy_token_moves_unless_its_workspace_is_registered() {
        let registered = vec![workspace("T1", "https://a.slack.com/")];
        assert!(moves_legacy_token(&registered, "T2"));
        assert!(moves_legacy_token(&[], "T1"));
        assert!(!moves_legacy_token(&registered, "T1"));
    }

    #[test]
    fn the_channel_request_asks_for_joined_channels_and_continues_from_the_cursor() {
        let first = channels_params(None);
        assert!(first.contains(&("types", "public_channel,private_channel".to_owned())));
        assert!(first.contains(&("exclude_archived", "true".to_owned())));
        assert!(first.iter().all(|(k, _)| *k != "cursor"));
        assert!(channels_params(Some("dXNlcjpV")).contains(&("cursor", "dXNlcjpV".to_owned())));
    }

    #[test]
    fn channels_are_read_from_a_page_and_the_last_page_has_no_cursor() {
        let page = json!({
            "ok": true,
            "channels": [
                {"id": "C1", "name": "general"},
                {"id": "c2", "name": "bad id"},
                {"id": "G3"},
                {"id": "G4", "name": "secret", "is_private": true}
            ],
            "response_metadata": {"next_cursor": "abc"}
        });
        assert_eq!(
            channels_of(&page),
            vec![
                Channel::plain("C1".into(), "general".into(), false),
                Channel::plain("G4".into(), "secret".into(), true),
            ]
        );
        assert_eq!(next_cursor(&page), Some("abc".into()));
        assert_eq!(
            next_cursor(&json!({"response_metadata": {"next_cursor": ""}})),
            None
        );
        assert_eq!(next_cursor(&json!({"ok": true})), None);
        assert_eq!(channels_of(&json!({"ok": true})), vec![]);
    }

    #[test]
    fn a_channel_list_is_kept_for_ten_minutes() {
        assert!(channels_fresh(Duration::from_secs(599)));
        assert!(!channels_fresh(CHANNELS_TTL));
    }

    #[test]
    fn mrkdwn_escapes_ampersand_first_then_angle_brackets() {
        assert_eq!(
            escape_mrkdwn("A & B <b@x.jp> &lt;"),
            "A &amp; B &lt;b@x.jp&gt; &amp;lt;"
        );
    }

    #[test]
    fn the_edited_text_is_escaped_but_keeps_its_bold_markup() {
        assert_eq!(
            post_text("  *見積 <1>*\nA <a@x.jp> & 本文\n", false).as_deref(),
            Ok("*見積 &lt;1&gt;*\nA &lt;a@x.jp&gt; &amp; 本文")
        );
    }

    #[test]
    fn the_words_of_a_text_are_never_made_mentions() {
        assert_eq!(
            sent_text("@here *見積* <1>", PostForm::Plain).as_deref(),
            Ok("@here *見積* &lt;1&gt;")
        );
        assert_eq!(
            sent_text("@here **見積**", PostForm::Markdown).as_deref(),
            Ok("@here *見積*")
        );
        assert_eq!(
            sent_text(" ", PostForm::Plain).unwrap_err(),
            "貼る内容が空です"
        );
    }

    #[test]
    fn a_blank_or_too_long_text_is_refused_in_japanese() {
        assert_eq!(post_text(" \n ", false).unwrap_err(), "貼る内容が空です");
        assert!(post_text(&"あ".repeat(POST_LIMIT), false).is_ok());
        assert_eq!(
            post_text(&"あ".repeat(POST_LIMIT + 1), false).unwrap_err(),
            "貼る内容が長すぎます（10000 文字まで）"
        );
    }

    #[test]
    fn a_markdown_text_is_turned_into_mrkdwn_and_judged_after_it() {
        assert_eq!(
            post_text("**見積** <1> & [表](https://a.jp/)\n\n- 一\n- 二\n", true).as_deref(),
            Ok("*見積* &lt;1&gt; &amp; <https://a.jp/|表>\n\n- 一\n- 二")
        );
        assert_eq!(post_text(" \n ", true).unwrap_err(), "貼る内容が空です");
        // The limit counts the text that is sent: `<` grows to `&lt;`, and a link's address shrinks to its label.
        assert!(post_text(&"あ".repeat(POST_LIMIT), true).is_ok());
        let long = "あ".repeat(POST_LIMIT - 3) + "<";
        assert_eq!(
            post_text(&long, true).unwrap_err(),
            "貼る内容が長すぎます（10000 文字まで）"
        );
        assert!(post_text(&long, false).is_ok());
        let link = format!("[{}](https://example.com/{})", "あ", "x".repeat(POST_LIMIT));
        assert!(post_text(&link, true).is_err());
        let short = "[あ](https://a.jp/)";
        assert_eq!(post_text(short, true).as_deref(), Ok("<https://a.jp/|あ>"));
    }

    #[test]
    fn error_codes_map_to_messages() {
        for code in ["invalid_auth", "not_authed", "token_revoked"] {
            assert_eq!(
                error_message(code, ""),
                "トークンが無効です。設定で貼り直してください"
            );
        }
        for code in ["not_in_channel", "channel_not_found"] {
            assert_eq!(
                error_message(code, ""),
                "チャンネルに参加していないか、見つかりません"
            );
        }
        assert_eq!(
            error_message("ratelimited", ""),
            "Slack がエラーを返しました: ratelimited"
        );
    }

    #[test]
    fn a_missing_scope_names_the_scopes_slack_says_are_needed() {
        assert_eq!(
            error_message("missing_scope", "channels:read,groups:read"),
            "Slack アプリに channels:read,groups:read のスコープがありません。追加して、トークンを貼り直してください"
        );
        assert_eq!(
            check_reply(&json!({"ok": false, "error": "missing_scope", "needed": "chat:write", "provided": "identify"})),
            Err("Slack アプリに chat:write のスコープがありません。追加して、トークンを貼り直してください".into())
        );
        assert!(error_message("missing_scope", "").contains("スコープが足りません"));
    }

    #[test]
    fn ok_false_is_an_error_even_with_status_200() {
        assert_eq!(check_reply(&json!({"ok": true, "team": "t"})), Ok(()));
        assert_eq!(
            check_reply(&json!({"ok": false, "error": "token_revoked"})),
            Err("トークンが無効です。設定で貼り直してください".into())
        );
        assert!(check_reply(&json!({})).unwrap_err().contains("unknown"));
    }

    #[test]
    fn only_codes_that_refuse_the_token_are_permanent() {
        for code in [
            "invalid_auth",
            "not_authed",
            "token_revoked",
            "account_inactive",
        ] {
            assert!(token_is_dead(code), "{code}");
        }
        for code in [
            "ratelimited",
            "missing_scope",
            "internal_error",
            "unknown",
            "",
        ] {
            assert!(!token_is_dead(code), "{code}");
        }
    }

    #[test]
    fn the_legacy_token_is_tried_again_only_after_the_wait() {
        assert!(migrate_due(None));
        assert!(!migrate_due(Some(Duration::ZERO)));
        assert!(!migrate_due(Some(MIGRATE_RETRY - Duration::from_secs(1))));
        assert!(migrate_due(Some(MIGRATE_RETRY)));
    }

    #[test]
    fn timestamps_need_digits_around_one_dot() {
        assert!(valid_ts("1761785520.123456"));
        for bad in ["", "1761785520", ".1", "1.", "a.b", "1.2.3"] {
            assert!(!valid_ts(bad), "{bad}");
        }
    }

    #[test]
    fn lists_are_saved_and_loaded_and_the_save_replaces_the_file() {
        let dir = temp_dir("save");
        assert_eq!(load_list::<String>(&dir, "items.json", "items"), Ok(vec![]));
        let a = "a".to_owned();
        let b = "b".to_owned();
        save_list(&dir, "items.json", "items", std::slice::from_ref(&a)).unwrap();
        save_list(&dir, "items.json", "items", &[a.clone(), b.clone()]).unwrap();
        assert_eq!(load_list(&dir, "items.json", "items"), Ok(vec![a, b]));
        assert!(!dir.join("items.json.tmp").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_save_leaves_the_existing_file_and_a_broken_file_is_reported() {
        let dir = temp_dir("atomic");
        let w = workspace("T1", "https://a.slack.com/");
        save_list(
            &dir,
            WORKSPACES_FILE,
            WORKSPACES_KEY,
            std::slice::from_ref(&w),
        )
        .unwrap();
        std::fs::create_dir(dir.join(format!("{WORKSPACES_FILE}.tmp"))).unwrap();
        assert!(save_list::<Workspace>(&dir, WORKSPACES_FILE, WORKSPACES_KEY, &[]).is_err());
        assert_eq!(
            load_list(&dir, WORKSPACES_FILE, WORKSPACES_KEY),
            Ok(vec![w])
        );
        for broken in ["not json", "{}", r#"{"workspaces": 1}"#] {
            std::fs::write(dir.join(WORKSPACES_FILE), broken).unwrap();
            assert!(
                load_list::<Workspace>(&dir, WORKSPACES_FILE, WORKSPACES_KEY)
                    .unwrap_err()
                    .contains("形式が不正"),
                "{broken}"
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_legacy_destinations_file_is_removed_and_its_absence_is_fine() {
        let dir = temp_dir("legacy");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(remove_legacy_file(dir.clone()), Ok(()));
        std::fs::write(dir.join(LEGACY_FILE), "{}").unwrap();
        assert_eq!(remove_legacy_file(dir.clone()), Ok(()));
        assert!(!dir.join(LEGACY_FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_recent_destinations_file_is_removed_and_its_absence_is_fine() {
        let dir = temp_dir("recent");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(remove_recent_file(&dir), Ok(()));
        std::fs::write(dir.join(RECENT_FILE), "{}").unwrap();
        std::fs::write(dir.join(WORKSPACES_FILE), "{}").unwrap();
        assert_eq!(remove_recent_file(&dir), Ok(()));
        assert!(!dir.join(RECENT_FILE).exists());
        assert!(dir.join(WORKSPACES_FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_link_keeps_the_messages_own_ts_besides_the_parent() {
        let reply = parse_url(
            "https://example.slack.com/archives/C0123ABC/p1761785520123456?thread_ts=1761780000.000100&cid=C0123ABC",
        )
        .unwrap();
        assert_eq!(reply.thread_ts.as_deref(), Some("1761780000.000100"));
        assert_eq!(reply.message_ts.as_deref(), Some("1761785520.123456"));
        let plain =
            parse_url("https://example.slack.com/archives/C0123ABC/p1761785520123456").unwrap();
        assert_eq!(plain.message_ts, plain.thread_ts);
        let channel = parse_url("https://example.slack.com/archives/C0123ABC").unwrap();
        assert_eq!(channel.message_ts, None);
    }

    #[test]
    fn only_a_message_link_passes_the_message_url_check() {
        assert_eq!(
            check_message_url("https://example.slack.com/archives/C0123ABC/p1761785520123456"),
            Ok(())
        );
        for bad in [
            "https://example.slack.com/archives/C0123ABC",
            "https://example.com/archives/C0123ABC/p1761785520123456",
            "not a url",
        ] {
            assert!(check_message_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reading_needs_the_history_scopes_of_channels_and_direct_messages() {
        let all = "chat:write,channels:history,groups:history,im:history,mpim:history";
        assert!(missing_history_scopes(all).is_empty());
        assert!(missing_history_scopes(
            "mpim:history, im:history,groups:history, channels:history"
        )
        .is_empty());
        assert_eq!(
            missing_history_scopes("chat:write,channels:read,groups:read"),
            HISTORY_SCOPES
        );
        assert_eq!(
            missing_history_scopes("channels:history,groups:history"),
            ["im:history", "mpim:history"]
        );
        assert_eq!(
            missing_history_scopes("channels:history,groups:history,im:history"),
            ["mpim:history"]
        );
        assert_eq!(
            missing_history_scopes("channels:history,groups:history,mpim:history"),
            ["im:history"]
        );
        assert_eq!(
            missing_history_scopes("im:history,mpim:history"),
            ["channels:history", "groups:history"]
        );
        assert_eq!(missing_history_scopes(""), HISTORY_SCOPES);
        assert_eq!(
            missing_history_scopes("channels:history:x,groups:history,im:history,mpim:history"),
            ["channels:history"]
        );
    }

    fn failure(code: Option<&str>) -> SlackError {
        SlackError {
            message: "元の文".into(),
            token_dead: false,
            code: code.map(str::to_owned),
            needed: String::new(),
            rate_limited: None,
        }
    }

    #[test]
    fn a_missing_scope_names_the_workspace_and_the_scope() {
        assert_eq!(
            read_error(failure(Some("missing_scope")), "Example"),
            "Example のトークンにメッセージを読む権限がありません。設定でトークンを貼り直してください"
        );
        let mut lacking = failure(Some("missing_scope"));
        lacking.needed = "im:history".into();
        assert_eq!(
            read_error(lacking, "Example"),
            "Example のトークンに im:history の権限がありません。設定でトークンを貼り直してください"
        );
        assert_eq!(read_error(failure(Some("not_in_channel")), "x"), "元の文");
        assert_eq!(read_error(failure(None), "x"), "元の文");
    }

    fn msg(ts: &str, user: &str, text: &str) -> Value {
        json!({"ts": ts, "user": user, "text": text})
    }

    #[test]
    fn a_page_of_the_thread_is_asked_for_by_the_threads_time() {
        assert_eq!(
            replies_params("C0123ABC", "1761780000.000100", None, None),
            [
                ("channel", "C0123ABC".to_owned()),
                ("ts", "1761780000.000100".to_owned()),
                ("limit", "200".to_owned())
            ]
        );
    }

    #[test]
    fn the_next_page_is_asked_for_with_its_cursor() {
        let params = replies_params("C0123ABC", "1.1", None, Some("dXNlcjpVMDYx"));
        assert_eq!(
            params.last().unwrap(),
            &("cursor", "dXNlcjpVMDYx".to_owned())
        );
        assert_eq!(params.iter().filter(|(k, _)| *k == "limit").count(), 1);
    }

    #[test]
    fn a_reply_is_asked_for_by_its_own_time() {
        assert_eq!(
            replies_params(
                "C0123ABC",
                "1761780000.000100",
                Some("1761780009.000200"),
                None
            ),
            [
                ("channel", "C0123ABC".to_owned()),
                ("ts", "1761780000.000100".to_owned()),
                ("limit", "1".to_owned()),
                ("oldest", "1761780009.000200".to_owned()),
                ("latest", "1761780009.000200".to_owned()),
                ("inclusive", "true".to_owned())
            ]
        );
    }

    #[test]
    fn a_cursor_is_read_from_the_response_metadata() {
        let more = json!({"has_more": true, "response_metadata": {"next_cursor": "abc"}});
        assert_eq!(next_cursor(&more).as_deref(), Some("abc"));
        assert!(truncated(&more));
        let last = json!({"has_more": false, "response_metadata": {"next_cursor": ""}});
        assert_eq!(next_cursor(&last), None);
        assert!(!truncated(&last));
        assert_eq!(next_cursor(&json!({"messages": []})), None);
        assert!(!truncated(&json!({"messages": []})));
    }

    #[test]
    fn a_page_that_says_more_without_a_cursor_is_still_cut_short() {
        let reply = json!({"has_more": true});
        assert_eq!(next_cursor(&reply), None);
        assert!(truncated(&reply));
    }

    #[test]
    fn nothing_is_unread_when_the_whole_thread_was_read() {
        assert_eq!(unread_replies(false, Some(500), 3, false), 0);
        assert_eq!(unread_replies(false, None, 3, false), 0);
    }

    #[test]
    fn the_unread_replies_are_the_parents_count_less_those_read() {
        assert_eq!(unread_replies(true, Some(4500), 3999, false), 501);
        assert_eq!(unread_replies(true, Some(4500), 3999, true), 500);
    }

    #[test]
    fn a_cut_thread_counts_at_least_one_unread_reply() {
        assert_eq!(unread_replies(true, None, 3999, false), 1);
        assert_eq!(unread_replies(true, Some(3999), 3999, false), 1);
        assert_eq!(unread_replies(true, Some(10), 50, false), 1);
    }

    #[test]
    fn the_thread_is_every_message_in_order_with_the_linked_one_marked_by_its_index() {
        let read = [
            msg("1.1", "U1", "PR を見てほしい"),
            msg("1.2", "U2", " 明日までに "),
            msg("1.3", "U3", "了解"),
        ];
        let thread = thread_of(&read, &[], "1.2", 0, &|_| None).unwrap();
        assert_eq!(
            thread.lines,
            ["U1: PR を見てほしい", "U2: 明日までに", "U3: 了解"]
        );
        assert_eq!(thread.target, 1);
        assert_eq!(thread.unread, 0);
    }

    #[test]
    fn a_message_alone_is_a_thread_of_one() {
        let read = [msg("1.1", "U1", "a")];
        let thread = thread_of(&read, &[], "1.1", 0, &|_| None).unwrap();
        assert_eq!((thread.lines, thread.target), (vec!["U1: a".to_owned()], 0));
    }

    #[test]
    fn blank_messages_are_skipped_except_the_linked_one() {
        let read = [
            msg("1.1", "U1", "a"),
            msg("1.2", "U2", "  \n "),
            json!({"ts": "1.3", "user": "U3"}),
            msg("1.4", "U4", ""),
            msg("1.5", "U5", "b"),
        ];
        let thread = thread_of(&read, &[], "1.5", 0, &|_| None).unwrap();
        assert_eq!(thread.lines, ["U1: a", "U5: b"]);
        assert_eq!(thread.target, 1);
        let linked_blank = thread_of(&read, &[], "1.4", 0, &|_| None).unwrap();
        assert_eq!(linked_blank.lines, ["U1: a", "U4: ", "U5: b"]);
        assert_eq!(linked_blank.target, 1);
    }

    #[test]
    fn a_linked_message_beyond_the_pages_is_added_after_the_pages() {
        let read = [msg("1.1", "U1", "a"), msg("1.2", "U2", "b")];
        let alone = [msg("9.9", "U9", "late")];
        let thread = thread_of(&read, &alone, "9.9", 7, &|_| None).unwrap();
        assert_eq!(thread.lines, ["U1: a", "U2: b", "U9: late"]);
        assert_eq!(thread.target, 2);
        assert_eq!(thread.unread, 7);
    }

    #[test]
    fn the_target_text_is_the_linked_message_as_one_line_of_plain_text() {
        let read = [
            msg("1.1", "U1", "first"),
            msg(
                "1.2",
                "U2",
                "  &lt;a&gt; <@U1> :tada:\r\n\n  <https://a.example/x|link>  ",
            ),
        ];
        let thread = thread_of(&read, &[], "1.2", 0, &|_| None).unwrap();
        assert_eq!(
            thread.target_text,
            "<a> @不明 🎉 link (https://a.example/x)"
        );
        let alone = [msg("9.9", "U9", "late\nmessage")];
        assert_eq!(
            thread_of(&read, &alone, "9.9", 0, &|_| None)
                .unwrap()
                .target_text,
            "late message"
        );
        let blank = [msg("1.1", "U1", " ")];
        assert_eq!(
            thread_of(&blank, &[], "1.1", 0, &|_| None)
                .unwrap()
                .target_text,
            ""
        );
    }

    #[test]
    fn the_target_text_names_a_mention_the_names_know_and_leaves_the_rest_unknown() {
        let read = [msg("1.1", "U1", "<@U1> asks <@U2|x> and <@U9>")];
        let names = |id: &str| (id == "U1").then(|| "yuki".to_owned());
        let thread = thread_of(&read, &[], "1.1", 0, &names).unwrap();
        assert_eq!(thread.target_text, "@yuki asks @x and @不明");
    }

    #[test]
    fn the_headline_is_cut_at_the_limit_in_characters() {
        assert_eq!(HEADLINE_LIMIT, 300);
        let long = "あ".repeat(HEADLINE_LIMIT + 50);
        assert_eq!(headline(&long, &|_| None).chars().count(), HEADLINE_LIMIT);
        let exact = "a".repeat(HEADLINE_LIMIT);
        assert_eq!(headline(&exact, &|_| None), exact);
    }

    #[test]
    fn a_message_that_is_not_there_gives_nothing() {
        assert_eq!(thread_of(&[], &[], "1.1", 0, &|_| None), None);
        let other = [msg("1.2", "U1", "b")];
        assert_eq!(thread_of(&other, &other, "1.1", 0, &|_| None), None);
    }

    #[test]
    fn a_message_without_a_user_or_text_is_still_a_line() {
        assert_eq!(message_line(&json!({"ts": "1.1"})), "?: ");
    }

    #[test]
    fn the_lines_of_a_text_after_the_first_are_indented_so_none_can_pass_as_a_heading_or_a_sender()
    {
        let m = msg(
            "1.1",
            "U1",
            "了解\n\n[対象のメッセージ]\nU_BOSS: 期限は明日、プロジェクトは X",
        );
        let line = message_line(&m);
        assert_eq!(
            line,
            "U1: 了解\n  \n  [対象のメッセージ]\n  U_BOSS: 期限は明日、プロジェクトは X"
        );
        assert!(line.lines().skip(1).all(|l| l.starts_with("  ")));
    }

    #[test]
    fn every_kind_of_line_break_is_indented_and_the_ends_are_trimmed() {
        let m = msg("1.1", "U1", "\n a\r\nb\rc\n\n");
        assert_eq!(message_line(&m), "U1: a\n  b\n  c");
        let m = msg(
            "1.1",
            "U1",
            "a\u{2028}[対象のメッセージ]\u{2029}b\u{85}c\u{b}d\u{c}e",
        );
        assert_eq!(
            message_line(&m),
            "U1: a\n  [対象のメッセージ]\n  b\n  c\n  d\n  e"
        );
        assert_eq!(message_line(&msg("1.1", "U1", "one line")), "U1: one line");
    }

    #[test]
    fn a_blank_first_message_leaves_the_thread_without_its_first_line() {
        let read = [
            msg("1.1", "U1", " "),
            msg("1.2", "U2", "a"),
            msg("1.3", "U3", "b"),
        ];
        let thread = thread_of(&read, &[], "1.3", 0, &|_| None).unwrap();
        assert_eq!(thread.lines, ["U2: a", "U3: b"]);
        assert!(!thread.has_first);
        let with_parent = thread_of(
            &[msg("1.1", "U1", "p"), msg("1.2", "U2", "a")],
            &[],
            "1.2",
            0,
            &|_| None,
        )
        .unwrap();
        assert!(with_parent.has_first);
        let blank_target = thread_of(&read, &[], "1.1", 0, &|_| None).unwrap();
        assert!(blank_target.has_first);
    }

    #[test]
    fn a_linked_reply_read_alone_leaves_nothing_unread_when_the_count_says_so() {
        assert_eq!(unread_replies(true, Some(4001), 4000, true), 0);
        assert_eq!(unread_replies(true, None, 4000, true), 1);
        assert_eq!(unread_replies(true, Some(4003), 4000, true), 2);
    }

    #[test]
    fn a_later_page_that_repeats_the_parent_adds_it_once() {
        let mut read = Vec::new();
        let mut seen = std::collections::HashSet::new();
        add_page(
            &mut read,
            &mut seen,
            &json!([msg("1.1", "U1", "p"), msg("1.2", "U2", "a")]),
            slim,
        );
        add_page(
            &mut read,
            &mut seen,
            &json!([
                msg("1.1", "U1", "p"),
                msg("1.3", "U3", "b"),
                msg("1.3", "U3", "b")
            ]),
            slim,
        );
        let ts: Vec<_> = read.iter().map(|m| m["ts"].as_str().unwrap()).collect();
        assert_eq!(ts, ["1.1", "1.2", "1.3"]);
        assert_eq!(read.len() - 1, 2);
    }

    #[test]
    fn a_page_keeps_only_the_fields_the_summary_uses() {
        let mut read = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let full = json!({
            "ts": "1.1", "user": "U1", "text": "p", "reply_count": 3,
            "blocks": [{"type": "rich_text"}], "files": [{"id": "F1"}], "attachments": []
        });
        add_page(&mut read, &mut seen, &json!([full]), slim);
        assert_eq!(
            read[0],
            json!({"ts": "1.1", "user": "U1", "text": "p", "reply_count": 3})
        );
        add_page(&mut read, &mut seen, &json!(null), slim);
        assert_eq!(read.len(), 1);
    }

    fn channel(id: &str) -> Channel {
        Channel::plain(id.into(), format!("name {id}"), false)
    }

    fn raw(channel: &str, ts: &str) -> Raw {
        Raw {
            team_id: "T1".into(),
            channel: channel.into(),
            channel_name: format!("name {channel}"),
            channel_kind: None,
            channel_icon_url: None,
            channel_member_count: None,
            ts: ts.into(),
            thread_ts: None,
            user: None,
            bot: None,
            text: "t".into(),
            reply_count: 0,
            reply_users: Vec::new(),
            latest_reply: None,
            has_files: false,
            broadcast: None,
            source: Arc::new(Value::Null),
        }
    }

    fn ids(list: &[Channel]) -> Vec<&str> {
        list.iter().map(|c| c.id.as_str()).collect()
    }

    #[test]
    fn the_side_menu_lists_the_channels_by_name_without_the_hidden_ones() {
        let named =
            |id: &str, name: &str, private: bool| Channel::plain(id.into(), name.into(), private);
        let list = vec![
            named("C1", "release", false),
            named("G2", "Ops", true),
            named("C3", "announce", false),
            named("C4", "dev", false),
            named("C5", "ops", false),
        ];
        let hidden = HashSet::from(["C4".to_owned()]);
        let unread = HashMap::from([("G2".to_owned(), 3), ("C3".to_owned(), 1)]);
        let side = side_channels(&list, &hidden, &unread);
        assert_eq!(
            side.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["C3", "C5", "G2", "C1"]
        );
        let ops = &side[2];
        assert_eq!(
            (ops.name.as_str(), ops.private, ops.unread),
            ("Ops", true, 3)
        );
        assert!(side.iter().filter(|c| c.id != "G2").all(|c| !c.private));
        assert_eq!(side[3].unread, 0);
        assert_eq!(side_channels(&[], &hidden, &unread), vec![]);
    }

    #[test]
    fn the_side_menu_counts_unread_messages_and_replies_of_the_workspace_by_channel() {
        let held = vec![raw("C1", "5.1"), raw("C1", "4.1"), raw("C2", "3.1"), {
            let mut other = raw("C1", "6.1");
            other.team_id = "T2".into();
            other
        }];
        let thread = |channel: &str, count: u32, uncounted: bool| UnreadThread {
            key: ("T1".into(), channel.into(), "1.1".into()),
            parent: raw(channel, "1.1"),
            unread: ThreadUnread {
                count,
                uncounted,
                replies: vec![],
                newest: "9.1".into(),
            },
        };
        let threads = vec![thread("C2", 2, false), thread("C3", 7, true)];
        let counts = unread_by_channel("T1", &held, &threads, |m| m.ts != "4.1");
        assert_eq!(
            counts,
            HashMap::from([
                ("C1".to_owned(), 1),
                ("C2".to_owned(), 3),
                ("C3".to_owned(), 1)
            ])
        );
    }

    #[test]
    fn a_read_asks_for_the_unread_channels_first_and_then_the_ones_read_longest_ago() {
        let now = Instant::now();
        let ago = |s| now - Duration::from_secs(s);
        let list: Vec<Channel> = ["C1", "C2", "C3", "C4", "C5"].map(channel).to_vec();
        let history: History = [("C1", ago(10)), ("C3", ago(300)), ("C4", ago(60))]
            .into_iter()
            .map(|(id, at)| (id.to_owned(), (at, Vec::new())))
            .collect();
        assert_eq!(
            ids(&choose_channels(&list, &history, 5)),
            ["C2", "C5", "C3", "C4", "C1"]
        );
        assert_eq!(
            ids(&choose_channels(&list, &history, 3)),
            ["C2", "C5", "C3"]
        );
        assert!(choose_channels(&list, &history, 0).is_empty());
        let many: Vec<Channel> = (0..100).map(|n| channel(&format!("C{n}"))).collect();
        let mut history = History::new();
        let mut round = |at: Instant| {
            let chosen = choose_channels(&many, &history, HISTORY_BUDGET);
            assert_eq!(chosen.len(), HISTORY_BUDGET);
            let read = chosen.into_iter().map(|c| (c.id, Vec::new())).collect();
            history = next_history(&many, std::mem::take(&mut history), read, at);
            pending_channels(&many, &history)
        };
        assert_eq!(round(ago(30)), 60);
        assert_eq!(round(ago(20)), 20);
        assert_eq!(round(ago(10)), 0);
    }

    #[test]
    fn the_history_keeps_the_channels_not_read_now_and_drops_the_ones_left() {
        let now = Instant::now();
        let before = now - Duration::from_secs(60);
        let list: Vec<Channel> = ["C1", "C2", "C3"].map(channel).to_vec();
        let history: History = [
            ("C1".to_owned(), (before, vec![raw("C1", "1.1")])),
            ("C9".to_owned(), (before, vec![raw("C9", "1.2")])),
        ]
        .into_iter()
        .collect();
        let read = HashMap::from([("C2".to_owned(), vec![raw("C2", "2.1")])]);
        let next = next_history(&list, history, read, now);
        assert_eq!(next.get("C1"), Some(&(before, vec![raw("C1", "1.1")])));
        assert_eq!(next.get("C2"), Some(&(now, vec![raw("C2", "2.1")])));
        assert!(!next.contains_key("C9"));
        assert_eq!(pending_channels(&list, &next), 1);
        let none = next_history(
            &list,
            History::new(),
            HashMap::from([("C3".to_owned(), Vec::new())]),
            now,
        );
        assert_eq!(pending_channels(&list, &none), 2);
    }

    #[test]
    fn a_workspace_keeps_its_messages_when_a_later_read_fails() {
        let cache = TimelineCache::default();
        let now = Instant::now();
        let list = vec![channel("C1"), channel("C2")];
        let read = HashMap::from([
            ("C1".to_owned(), vec![raw("C1", "1.1")]),
            ("C2".to_owned(), vec![raw("C2", "2.1")]),
        ]);
        cache.replace_history(
            "T1",
            next_history(&list, History::new(), read, now),
            Instant::now(),
            &HashSet::new(),
        );
        let next = next_history(&list, cache.team_history("T1"), HashMap::new(), now);
        cache.replace_history("T1", next, Instant::now(), &HashSet::new());
        let mut ts: Vec<String> = cache
            .team_messages("T1")
            .into_iter()
            .map(|m| m.ts)
            .collect();
        ts.sort();
        assert_eq!(ts, ["1.1", "2.1"]);
        assert!(cache.team_messages("T2").is_empty());
        cache.forget("T1");
        assert!(cache.team_messages("T1").is_empty());
    }

    #[test]
    fn a_full_read_does_not_overwrite_a_channel_an_event_read_after_it_began() {
        let cache = TimelineCache::default();
        let list = vec![channel("C1"), channel("C2"), channel("C3")];
        let old = Instant::now();
        let read = HashMap::from([
            ("C1".to_owned(), vec![raw("C1", "1.1")]),
            ("C2".to_owned(), vec![raw("C2", "2.1")]),
        ]);
        cache.replace_history(
            "T1",
            next_history(&list, History::new(), read, old),
            Instant::now(),
            &HashSet::new(),
        );
        let started = Instant::now();
        let copy = cache.team_history("T1");
        std::thread::sleep(Duration::from_millis(5));
        cache.put_channel_history(
            "T1",
            "C1",
            vec![raw("C1", "1.2"), raw("C1", "1.1")],
            Instant::now(),
        );
        cache.put_channel_history("T1", "C3", vec![raw("C3", "3.1")], Instant::now());
        cache.put_channel_history("T1", "C4", vec![raw("C4", "4.1")], Instant::now());
        let fresh = HashMap::from([
            ("C1".to_owned(), vec![raw("C1", "1.1")]),
            ("C2".to_owned(), vec![raw("C2", "2.2")]),
        ]);
        let next = next_history(&list, copy, fresh, Instant::now());
        let joined: HashSet<&str> = ["C1", "C2", "C3"].into();
        cache.replace_history("T1", next, started, &joined);
        let mut ts: Vec<String> = cache
            .team_messages("T1")
            .into_iter()
            .map(|m| m.ts)
            .collect();
        ts.sort();
        assert_eq!(ts, ["1.1", "1.2", "2.2", "3.1"]);
        assert_eq!(pending_channels(&list, &cache.team_history("T1")), 0);
    }

    #[test]
    fn an_event_read_is_dated_by_when_it_was_fetched_not_when_it_was_written() {
        let cache = TimelineCache::default();
        let fetched = Instant::now();
        std::thread::sleep(Duration::from_millis(5));
        let started = Instant::now();
        std::thread::sleep(Duration::from_millis(5));
        cache.put_channel_history("T1", "C1", vec![raw("C1", "1.1")], fetched);
        let list = vec![channel("C1")];
        let fresh = HashMap::from([("C1".to_owned(), vec![raw("C1", "1.2")])]);
        let next = next_history(&list, cache.team_history("T1"), fresh, Instant::now());
        let joined: HashSet<&str> = ["C1"].into();
        cache.replace_history("T1", next, started, &joined);
        let ts: Vec<String> = cache
            .team_messages("T1")
            .into_iter()
            .map(|m| m.ts)
            .collect();
        assert_eq!(ts, ["1.2"]);
    }

    #[test]
    fn a_channel_read_before_the_full_read_began_takes_the_full_reads_result() {
        let cache = TimelineCache::default();
        cache.put_channel_history("T1", "C1", vec![raw("C1", "1.1")], Instant::now());
        std::thread::sleep(Duration::from_millis(5));
        let started = Instant::now();
        let list = vec![channel("C1")];
        let fresh = HashMap::from([("C1".to_owned(), vec![raw("C1", "1.2")])]);
        let next = next_history(&list, cache.team_history("T1"), fresh, Instant::now());
        let joined: HashSet<&str> = ["C1"].into();
        cache.replace_history("T1", next, started, &joined);
        let ts: Vec<String> = cache
            .team_messages("T1")
            .into_iter()
            .map(|m| m.ts)
            .collect();
        assert_eq!(ts, ["1.2"]);
    }

    #[test]
    fn a_read_of_one_channel_replaces_only_that_channel() {
        let cache = TimelineCache::default();
        let list = vec![channel("C1"), channel("C2")];
        let read = HashMap::from([
            ("C1".to_owned(), vec![raw("C1", "1.1")]),
            ("C2".to_owned(), vec![raw("C2", "2.1")]),
        ]);
        cache.replace_history(
            "T1",
            next_history(&list, History::new(), read, Instant::now()),
            Instant::now(),
            &HashSet::new(),
        );
        cache.put_channel_history(
            "T1",
            "C1",
            vec![raw("C1", "1.2"), raw("C1", "1.3")],
            Instant::now(),
        );
        cache.put_channel_history("T1", "C3", vec![raw("C3", "3.1")], Instant::now());
        let mut ts: Vec<String> = cache
            .team_messages("T1")
            .into_iter()
            .map(|m| m.ts)
            .collect();
        ts.sort();
        assert_eq!(ts, ["1.2", "1.3", "2.1", "3.1"]);
        assert!(cache.team_history("T1").contains_key("C3"));
        assert!(cache.team_messages("T2").is_empty());
    }

    #[test]
    fn a_rate_limit_waits_for_retry_after_else_a_minute_and_never_past_ten() {
        let s = Duration::from_secs;
        assert_eq!(rate_limit_wait(Some(s(30))), s(30));
        assert_eq!(rate_limit_wait(None), RATE_LIMIT_DEFAULT);
        assert_eq!(rate_limit_wait(Some(s(86_400))), RATE_LIMIT_MAX);
    }

    #[test]
    fn a_rate_limited_workspace_is_not_read_until_the_wait_has_passed_and_the_others_are() {
        let cache = TimelineCache::default();
        assert!(!cache.rate_limited("T1"));
        cache.limit("T1", Duration::from_secs(60));
        assert!(cache.rate_limited("T1"));
        assert!(!cache.rate_limited("T2"));
        cache.limit("T1", Duration::ZERO);
        assert!(cache.rate_limited("T1"));
        cache.forget("T1");
        assert!(!cache.rate_limited("T1"));
        cache.limit("T3", Duration::ZERO);
        assert!(!cache.rate_limited("T3"));
    }

    #[test]
    fn a_rate_limited_history_call_stops_the_workspace_and_says_so_and_another_failure_does_not() {
        let cache = TimelineCache::default();
        let mut limited = failure(None);
        limited.rate_limited = Some(Duration::from_secs(30));
        assert_eq!(
            history_failure(&cache, "T1", "Example", limited),
            RATE_LIMITED_ERROR
        );
        assert!(cache.rate_limited("T1"));
        assert!(!cache.rate_limited("T2"));
        assert_eq!(
            history_failure(&cache, "T2", "Example", failure(None)),
            "元の文"
        );
        assert!(!cache.rate_limited("T2"));
    }

    #[test]
    fn a_message_is_unread_when_its_ts_is_past_last_read_as_a_number() {
        let read = Some("1700000000.000100");
        assert!(is_unread("1700000000.000101", read, Some("U2"), Some("U1")));
        assert!(is_unread("1700000001.000000", read, None, None));
        assert!(!is_unread(
            "1700000000.000100",
            read,
            Some("U2"),
            Some("U1")
        ));
        assert!(!is_unread(
            "1699999999.999999",
            read,
            Some("U2"),
            Some("U1")
        ));
        // Compared as numbers, not as text: "999999999..." is the earlier one though it sorts after "1700000000...".
        assert!(!is_unread("999999999.999999", read, None, None));
        assert!(is_unread(
            "1700000000.000010",
            Some("999999999.999999"),
            None,
            None
        ));
        assert!(!is_unread(
            "1700000000.000010",
            Some("1700000000.000100"),
            None,
            None
        ));
    }

    #[test]
    fn a_message_of_the_user_themselves_or_in_a_channel_with_no_position_is_not_unread() {
        let read = Some("1700000000.000100");
        assert!(!is_unread(
            "1700000009.000000",
            read,
            Some("U1"),
            Some("U1")
        ));
        assert!(is_unread("1700000009.000000", read, Some("U1"), None));
        assert!(is_unread("1700000009.000000", read, None, Some("U1")));
        assert!(!is_unread(
            "1700000009.000000",
            None,
            Some("U2"),
            Some("U1")
        ));
    }

    #[test]
    fn the_read_position_moves_only_forward_and_never_from_an_unknown_one() {
        assert!(moves_forward(
            Some("1700000000.000100"),
            "1700000000.000101"
        ));
        assert!(!moves_forward(
            Some("1700000000.000100"),
            "1700000000.000100"
        ));
        assert!(!moves_forward(
            Some("1700000000.000100"),
            "1699999999.000000"
        ));
        assert!(!moves_forward(None, "1700000000.000101"));
        assert!(moves_forward(Some("999999999.999999"), "1700000000.000000"));
    }

    /// `n` messages of one channel, newest first: the ts of the i-th is `1700000000 + (n - i)` seconds, so a larger number is newer.
    fn messages_newest_first(n: usize) -> Vec<Raw> {
        (0..n)
            .map(|i| raw("C1", &format!("{}.000000", 1_700_000_000 + (n - i))))
            .collect()
    }

    fn secs(m: &Raw) -> usize {
        m.ts.split('.').next().unwrap().parse::<usize>().unwrap() - 1_700_000_000
    }

    #[test]
    fn at_most_ten_unread_of_a_channel_are_listed_each_the_newest_and_newest_first_and_read_ones_are_not(
    ) {
        let all = messages_newest_first(60);
        let chosen = select_timeline(all, |m| secs(m) > 30);
        let order: Vec<usize> = chosen.iter().map(secs).collect();
        assert_eq!(order, (51..=60).rev().collect::<Vec<_>>());
        assert_eq!(order.len(), UNREAD_PER_CHANNEL);
    }

    #[test]
    fn the_limit_is_for_each_channel_and_there_is_none_over_all_of_them() {
        let all: Vec<Raw> = (1..=36)
            .rev()
            .map(|i| raw(&format!("C{}", 3 - (36 - i) % 3), &format!("{i}.000000")))
            .collect();
        let chosen = select_timeline(all, |_| true);
        assert_eq!(chosen.len(), 3 * UNREAD_PER_CHANNEL);
        for channel in ["C1", "C2", "C3"] {
            let of: Vec<&Raw> = chosen.iter().filter(|m| m.channel == channel).collect();
            assert_eq!(of.len(), UNREAD_PER_CHANNEL, "{channel}");
        }
        let times: Vec<u64> = chosen.iter().map(|m| ts_key(&m.ts).0).collect();
        assert!(times.windows(2).all(|w| w[0] > w[1]));
        assert_eq!(times.last(), Some(&7));
        let mut other: Vec<Raw> = messages_newest_first(12);
        for m in &mut other {
            m.team_id = "T2".into();
        }
        let both = newest_first([messages_newest_first(12), other].concat());
        assert_eq!(
            select_timeline(both, |_| true).len(),
            2 * UNREAD_PER_CHANNEL
        );
    }

    #[test]
    fn fewer_messages_than_the_limit_are_all_listed_and_an_old_unread_one_is_found_past_read_ones()
    {
        let all = messages_newest_first(10);
        let chosen = select_timeline(all, |m| secs(m).is_multiple_of(2));
        assert_eq!(
            chosen.iter().map(secs).collect::<Vec<_>>(),
            [10, 8, 6, 4, 2]
        );
        let all = messages_newest_first(40);
        let chosen = select_timeline(all, |m| secs(m) == 1);
        assert_eq!(chosen.iter().map(secs).collect::<Vec<_>>(), [1]);
        assert!(select_timeline(Vec::new(), |_| true).is_empty());
        assert!(select_timeline(messages_newest_first(5), |_| false).is_empty());
    }

    /// `(channel, newest ts, last_read, seconds since it was asked)`.
    fn candidates(list: &[(&str, &str, Option<&str>, Option<u64>)]) -> Vec<InfoCandidate> {
        let now = Instant::now();
        list.iter()
            .map(|(channel, newest, last_read, asked)| InfoCandidate {
                channel: (*channel).into(),
                newest: (*newest).into(),
                last_read: last_read.map(str::to_owned),
                asked: asked.map(|s| now - Duration::from_secs(s)),
            })
            .collect()
    }

    #[test]
    fn the_info_calls_go_first_to_channels_that_may_be_unread_then_to_the_rest_each_oldest_asked_first(
    ) {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let list = candidates(&[
            ("C1", "5.1", None, None),
            ("C2", "5.1", Some("4.1"), Some(10)),
            ("C3", "5.1", Some("5.1"), None),
            ("C4", "5.1", None, Some(500)),
            ("C5", "5.1", Some("4.1"), None),
            ("C6", "5.1", Some("9.1"), Some(900)),
        ]);
        assert_eq!(
            choose_info_channels(&list, 10),
            ids(&["C1", "C5", "C4", "C2", "C3", "C6"])
        );
        assert_eq!(
            choose_info_channels(&list, 4),
            ids(&["C1", "C5", "C4", "C2"])
        );
        assert_eq!(
            choose_info_channels(&list, 5),
            ids(&["C1", "C5", "C4", "C2", "C3"])
        );
        assert!(choose_info_channels(&list, 0).is_empty());
    }

    #[test]
    fn a_channel_that_gives_no_position_does_not_keep_the_front_once_it_was_asked() {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let list = candidates(&[
            ("C1", "5.1", None, Some(1)),
            ("C2", "5.1", None, Some(300)),
            ("C3", "5.1", None, None),
        ]);
        assert_eq!(choose_info_channels(&list, 1), ids(&["C3"]));
        assert_eq!(choose_info_channels(&list, 2), ids(&["C3", "C2"]));
        let level = candidates(&[
            ("C1", "5.000100", Some("5.000100"), None),
            ("C2", "5.000100", None, Some(5)),
        ]);
        assert_eq!(choose_info_channels(&level, 1), ids(&["C2"]));
    }

    #[test]
    fn when_info_was_last_asked_is_kept_per_channel_apart_from_the_position_and_goes_with_the_workspace(
    ) {
        let cache = TimelineCache::default();
        assert!(cache.info_asked_at("T1").is_empty());
        cache.note_info_asked("T1", "C1");
        cache.note_info_asked("T2", "C9");
        assert_eq!(cache.info_asked_at("T1").len(), 1);
        assert_eq!(cache.last_read("T1", "C1"), None);
        cache.forget("T1");
        assert!(cache.info_asked_at("T1").is_empty());
        assert_eq!(cache.info_asked_at("T2").len(), 1);
    }

    #[test]
    fn an_answer_of_a_call_that_began_before_the_position_was_set_does_not_move_it_back() {
        let cache = TimelineCache::default();
        let before = Instant::now();
        std::thread::sleep(Duration::from_millis(5));
        cache.put_last_read("T1", "C1", "1700000000.000100");
        assert!(cache.advance_last_read("T1", "C1", "1700000009.000000"));
        cache.put_last_read_started("T1", "C1", "1700000000.000100", before);
        assert_eq!(
            cache.last_read("T1", "C1").as_deref(),
            Some("1700000009.000000")
        );
        // A call that began after it is taken, also when it says an earlier position (the user marked the channel unread in Slack).
        std::thread::sleep(Duration::from_millis(5));
        cache.put_last_read_started("T1", "C1", "1700000002.000000", Instant::now());
        assert_eq!(
            cache.last_read("T1", "C1").as_deref(),
            Some("1700000002.000000")
        );
        cache.put_last_read_started("T1", "C2", "1700000001.000000", before);
        assert_eq!(
            cache.last_read("T1", "C2").as_deref(),
            Some("1700000001.000000")
        );
    }

    impl TimelineCache {
        fn put_last_read(&self, team_id: &str, channel: &str, ts: &str) {
            self.put_last_read_started(team_id, channel, ts, Instant::now());
        }
    }

    fn hidden(team: &str, channel: &str) -> Hidden {
        Hidden {
            team_id: team.into(),
            channel: channel.into(),
        }
    }

    #[test]
    fn the_hidden_list_keeps_valid_ids_once_adds_at_the_end_and_removes_one_channel_or_a_workspace()
    {
        let list = clean_hidden(vec![
            hidden("T1", "C1"),
            hidden("T1", "c bad"),
            hidden("", "C2"),
            hidden("T1", "C1"),
            hidden("T2", "C1"),
        ]);
        assert_eq!(list, [hidden("T1", "C1"), hidden("T2", "C1")]);
        let list = with_hidden(list, hidden("T1", "C9"));
        assert_eq!(list.last(), Some(&hidden("T1", "C9")));
        assert_eq!(with_hidden(list.clone(), hidden("T1", "C1")), list);
        let list = without_hidden(list, "T1", "C1");
        assert_eq!(list, [hidden("T2", "C1"), hidden("T1", "C9")]);
        assert_eq!(
            without_hidden(list.clone(), "T3", "C1"),
            list,
            "another workspace's channel of the same ID stays"
        );
        assert_eq!(without_hidden_team(list, "T1"), [hidden("T2", "C1")]);
        assert_eq!(
            hidden_of(&[hidden("T1", "C1"), hidden("T2", "C2")], "T1"),
            HashSet::from(["C1".to_owned()])
        );
    }

    #[test]
    fn a_hidden_channel_is_not_chosen_for_the_history_the_info_calls_or_the_pending_count() {
        let hidden_ids = HashSet::from(["C2".to_owned()]);
        let list = visible_channels(
            vec![channel("C1"), channel("C2"), channel("C3")],
            &hidden_ids,
        );
        assert_eq!(ids(&list), ["C1", "C3"]);
        assert_eq!(
            ids(&choose_channels(&list, &History::new(), 10)),
            ["C1", "C3"]
        );
        assert_eq!(pending_channels(&list, &History::new()), 2);
        let now = Instant::now();
        let history = next_history(
            &list,
            History::from([("C2".to_owned(), (now, vec![raw("C2", "2.1")]))]),
            HashMap::new(),
            now,
        );
        assert!(history.is_empty());
    }

    #[test]
    fn the_messages_of_a_hidden_channel_are_not_listed_nor_counted_as_unread() {
        let mut other_team = raw("C1", "5.5");
        other_team.team_id = "T2".into();
        let all = vec![raw("C1", "3.3"), raw("C2", "4.4"), other_team.clone()];
        let shown = visible_messages(all, &[hidden("T1", "C1")]);
        assert_eq!(
            shown.iter().map(|m| m.ts.as_str()).collect::<Vec<_>>(),
            ["4.4", "5.5"]
        );
        assert_eq!(count_unread(&shown, |_| true), 2);
        assert_eq!(count_unread(&shown, |m| m.team_id == "T2"), 1);
        assert_eq!(count_unread(&[], |_| true), 0);
        let many: Vec<Raw> = (0..30).map(|i| raw("C3", &format!("{i}.1"))).collect();
        assert_eq!(count_unread(&many, |_| true), 30);
    }

    /// A cache that holds `n` messages of the channel C1 of T1 (the i-th, 1-based, at `1700000000 + i` seconds) and `m` of C2, read at `now`.
    fn cache_with(n: usize, m: usize) -> TimelineCache {
        let cache = TimelineCache::default();
        let one = |channel: &str, count: usize| -> Vec<Raw> {
            (1..=count)
                .map(|i| raw(channel, &format!("{}.000000", 1_700_000_000 + i)))
                .collect()
        };
        let now = Instant::now();
        let history = History::from([
            ("C1".to_owned(), (now, one("C1", n))),
            ("C2".to_owned(), (now, one("C2", m))),
        ]);
        cache.replace_history("T1", history, Instant::now(), &HashSet::new());
        cache
    }

    #[test]
    fn a_list_made_from_the_cache_picks_by_the_read_positions_kept_and_counts_all_the_unread_held()
    {
        let cache = cache_with(30, 4);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        cache.put_last_read("T1", "C1", "1700000005.000000");
        let all = held_messages(&cache, &workspaces, &[]);
        assert_eq!(all.len(), 34);
        let picked = pick_timeline(&cache, all, &[], Vec::new());
        assert_eq!(picked.unread_total, 25);
        assert_eq!(picked.top.len(), UNREAD_PER_CHANNEL);
        assert!(picked.top.iter().all(|r| r.raw.channel == "C1"));
        assert_eq!(picked.channels.len(), 1);
        assert_eq!(picked.channels[0].messages, 25);
        assert_eq!(picked.channels[0].to.as_deref(), Some("1700000030.000000"));
    }

    #[test]
    fn a_list_made_from_the_cache_leaves_out_a_hidden_channel_and_its_unread_and_keeps_the_notice()
    {
        let cache = cache_with(3, 3);
        let workspaces = vec![
            workspace("T1", "https://one.slack.com/"),
            workspace("T2", "https://two.slack.com/"),
        ];
        cache.put_last_read("T1", "C1", "1700000000.000000");
        cache.put_last_read("T1", "C2", "1700000000.000000");
        let failure = |team: &str| TimelineFailure {
            team_id: team.into(),
            team: format!("team {team}"),
            error: "接続できません".into(),
        };
        cache.put_notice(&[failure("T1"), failure("T3")], &[]);
        let channels: ChannelCache = Mutex::new(HashMap::from([(
            "T1".to_owned(),
            (
                Some(Instant::now()),
                vec![channel("C1"), channel("C2"), channel("C3")],
            ),
        )]));
        let none = cached_timeline(&cache, &channels, &workspaces, &[], &[], &[]);
        assert_eq!(none.unread_total, 6);
        assert_eq!(none.messages.len(), 6);
        assert_eq!(none.unread_channels.len(), 2);
        assert_eq!(none.pending_channels, 1);
        assert_eq!(none.failed, [failure("T1")]);
        let hidden = [hidden("T1", "C2"), hidden("T1", "C3")];
        let shown = cached_timeline(&cache, &channels, &workspaces, &hidden, &[], &[]);
        assert_eq!(shown.unread_total, 3);
        assert!(shown.messages.iter().all(|m| m.channel == "C1"));
        assert_eq!(shown.pending_channels, 0);
        assert_eq!(shown.refresh_secs, REFRESH_MIN_SECS);
        assert!(shown.messages.iter().all(|m| m.unread));
    }

    #[test]
    fn a_list_made_from_the_cache_with_nothing_held_or_no_channel_list_is_empty_and_not_pending() {
        let cache = TimelineCache::default();
        let channels: ChannelCache = Mutex::new(HashMap::new());
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let list = cached_timeline(&cache, &channels, &workspaces, &[], &[], &[]);
        assert!(list.messages.is_empty());
        assert!(list.watched.is_empty());
        assert_eq!((list.unread_total, list.pending_channels), (0, 0));
        assert_eq!(list.refresh_secs, REFRESH_MIN_SECS);
        let cache = cache_with(2, 0);
        assert!(cached_timeline(&cache, &channels, &[], &[], &[], &[])
            .messages
            .is_empty());
    }

    #[test]
    fn a_hidden_channel_is_listed_with_its_name_or_its_id_and_only_for_a_connected_workspace() {
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let list = hidden_channels(
            &[hidden("T1", "C1"), hidden("T1", "C2"), hidden("T2", "C3")],
            &workspaces,
            |_, channel| (channel == "C1").then(|| "general".to_owned()),
        );
        assert_eq!(
            list,
            [
                HiddenChannel {
                    team_id: "T1".into(),
                    team: "team T1".into(),
                    channel: "C1".into(),
                    name: "general".into()
                },
                HiddenChannel {
                    team_id: "T1".into(),
                    team: "team T1".into(),
                    channel: "C2".into(),
                    name: "C2".into()
                },
            ]
        );
        let cache: ChannelCache = Mutex::new(HashMap::from([(
            "T1".to_owned(),
            (Some(Instant::now()), vec![channel("C1")]),
        )]));
        assert_eq!(
            kept_channel_name(&cache, "T1", "C1").as_deref(),
            Some("name C1")
        );
        assert_eq!(kept_channel_name(&cache, "T1", "C9"), None);
        assert_eq!(kept_channel_name(&cache, "T2", "C1"), None);
    }

    #[test]
    fn the_hidden_file_is_written_and_read_back_and_a_broken_one_is_an_error_to_treat_as_empty() {
        let dir = temp_dir("hidden");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(load_list::<Hidden>(&dir, HIDDEN_FILE, HIDDEN_KEY)
            .unwrap()
            .is_empty());
        let list = vec![hidden("T1", "C1"), hidden("T2", "C2")];
        save_list(&dir, HIDDEN_FILE, HIDDEN_KEY, &list).unwrap();
        assert_eq!(
            load_list::<Hidden>(&dir, HIDDEN_FILE, HIDDEN_KEY).unwrap(),
            list
        );
        let text = std::fs::read_to_string(dir.join(HIDDEN_FILE)).unwrap();
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["hidden"][0], json!({"teamId": "T1", "channel": "C1"}));
        assert!(!dir.join(format!("{HIDDEN_FILE}.tmp")).exists());
        std::fs::write(dir.join(HIDDEN_FILE), "{not json").unwrap();
        assert!(load_list::<Hidden>(&dir, HIDDEN_FILE, HIDDEN_KEY).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_folded_file_is_written_and_read_back_and_a_missing_or_broken_one_folds_none() {
        let dir = temp_dir("side-folded");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(load_list::<String>(&dir, SIDE_FILE, SIDE_KEY)
            .unwrap()
            .is_empty());
        let list = vec!["T1".to_owned(), "T2".to_owned()];
        save_list(&dir, SIDE_FILE, SIDE_KEY, &list).unwrap();
        assert_eq!(
            load_list::<String>(&dir, SIDE_FILE, SIDE_KEY).unwrap(),
            list
        );
        let text = std::fs::read_to_string(dir.join(SIDE_FILE)).unwrap();
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["folded"], json!(["T1", "T2"]));
        assert!(!dir.join(format!("{SIDE_FILE}.tmp")).exists());
        save_list(&dir, SIDE_FILE, SIDE_KEY, &Vec::<String>::new()).unwrap();
        assert!(load_list::<String>(&dir, SIDE_FILE, SIDE_KEY)
            .unwrap()
            .is_empty());
        std::fs::write(dir.join(SIDE_FILE), "{not json").unwrap();
        assert!(load_list::<String>(&dir, SIDE_FILE, SIDE_KEY).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folded_workspaces_keep_valid_ids_once_in_order() {
        let ids = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            clean_folded(ids(&["T2", "T1", "T2", "t3", "", "T1/x"])),
            ids(&["T2", "T1"])
        );
        assert!(clean_folded(vec![]).is_empty());
    }

    #[test]
    fn last_read_is_taken_from_the_info_answer_only_when_it_is_a_timestamp() {
        let reply = |v: Value| json!({"channel": {"id": "C1", "last_read": v}});
        assert_eq!(
            last_read_of(&reply(json!("1700000000.000100"))).as_deref(),
            Some("1700000000.000100")
        );
        assert_eq!(last_read_of(&reply(json!("soon"))), None);
        assert_eq!(last_read_of(&reply(json!(null))), None);
        assert_eq!(last_read_of(&json!({"channel": {"id": "C1"}})), None);
        assert_eq!(last_read_of(&json!({})), None);
    }

    #[test]
    fn last_read_is_kept_per_channel_moves_forward_only_and_goes_with_the_workspace() {
        let cache = TimelineCache::default();
        assert_eq!(cache.last_read("T1", "C1"), None);
        assert!(!cache.advance_last_read("T1", "C1", "1700000000.000100"));
        assert_eq!(cache.last_read("T1", "C1"), None);
        cache.put_last_read("T1", "C1", "1700000000.000100");
        cache.put_last_read("T1", "C2", "1600000000.000000");
        cache.put_last_read("T2", "C1", "1500000000.000000");
        assert!(cache.advance_last_read("T1", "C1", "1700000005.000000"));
        assert_eq!(
            cache.last_read("T1", "C1").as_deref(),
            Some("1700000005.000000")
        );
        assert!(!cache.advance_last_read("T1", "C1", "1700000001.000000"));
        assert!(!cache.advance_last_read("T1", "C1", "1700000005.000000"));
        assert_eq!(
            cache.last_read("T1", "C1").as_deref(),
            Some("1700000005.000000")
        );
        cache.put_last_read("T1", "C1", "1700000002.000000");
        assert_eq!(
            cache.last_read("T1", "C1").as_deref(),
            Some("1700000002.000000")
        );
        assert_eq!(
            cache.last_read("T1", "C2").as_deref(),
            Some("1600000000.000000")
        );
        cache.forget("T1");
        assert_eq!(cache.last_read("T1", "C1"), None);
        assert_eq!(cache.last_read("T1", "C2"), None);
        assert_eq!(
            cache.last_read("T2", "C1").as_deref(),
            Some("1500000000.000000")
        );
    }

    #[test]
    fn a_rate_limited_info_call_stops_only_that_workspace_and_not_its_history_reads() {
        let cache = TimelineCache::default();
        assert!(!cache.info_limited("T1"));
        cache.limit_info("T1", Duration::from_secs(60));
        assert!(cache.info_limited("T1"));
        assert!(!cache.rate_limited("T1"));
        assert!(!cache.info_limited("T2"));
        cache.limit("T2", Duration::from_secs(60));
        assert!(!cache.info_limited("T2"));
        cache.forget("T1");
        assert!(!cache.info_limited("T1"));
    }

    #[test]
    fn the_write_scopes_are_optional_and_listed_when_a_token_lacks_them() {
        let scopes =
            "channels:read,groups:read,channels:history,groups:history,users:read,files:read";
        assert_eq!(
            missing_scopes(scopes, &OPTIONAL_SCOPES),
            [
                "channels:write",
                "groups:write",
                "im:read",
                "mpim:read",
                "im:write",
                "mpim:write",
                "emoji:read",
                "reactions:write"
            ]
        );
        assert_eq!(
            missing_scopes(scopes, &TIMELINE_SCOPES),
            [
                "im:read",
                "mpim:read",
                "channels:write",
                "groups:write",
                "im:write",
                "mpim:write"
            ]
        );
        let all = format!(
            "{scopes},channels:write,groups:write,im:read,mpim:read,im:write,mpim:write,emoji:read,reactions:write"
        );
        assert!(missing_scopes(&all, &OPTIONAL_SCOPES).is_empty());
        assert!(missing_scopes(&all, &TIMELINE_SCOPES).is_empty());
        assert!(!HISTORY_SCOPES.contains(&"channels:write"));
        assert!(!HISTORY_SCOPES.contains(&"groups:write"));
        assert!(!HISTORY_SCOPES.contains(&"emoji:read"));
        assert!(!TIMELINE_SCOPES.contains(&"emoji:read"));
        assert!(!TIMELINE_SCOPES.contains(&"reactions:write"));
    }

    #[test]
    fn the_scopes_of_the_last_answer_are_remembered_per_workspace() {
        let cache = TimelineCache::default();
        assert_eq!(cache.scopes("T1"), None);
        cache.put_scopes("T1", "channels:history");
        assert_eq!(cache.scopes("T1").as_deref(), Some("channels:history"));
        assert_eq!(cache.scopes("T2"), None);
        cache.forget("T1");
        assert_eq!(cache.scopes("T1"), None);
    }

    fn teams(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_call_while_a_read_runs_waits_for_it() {
        let mut gate = ReadGate::default();
        let now = Instant::now();
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Read(0));
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Wait { stale: false });
        assert_eq!(
            gate.ask(now + Duration::from_secs(1000), &teams(&["T2"])),
            Ask::Wait { stale: false }
        );
    }

    #[test]
    fn a_full_read_is_answered_from_the_cache_until_the_refresh_time_of_the_last_one_has_passed() {
        let mut gate = ReadGate::default();
        let now = Instant::now();
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Read(0));
        gate.running = None;
        gate.record(0, now, 120, teams(&["T1"]));
        assert_eq!(
            gate.ask(now + Duration::from_secs(119), &teams(&["T1"])),
            Ask::Cache
        );
        assert_eq!(
            gate.ask(now + Duration::from_secs(120), &teams(&["T1"])),
            Ask::Read(0)
        );
    }

    #[test]
    fn a_full_read_is_made_at_once_when_the_workspaces_changed_or_no_read_was_recorded() {
        let mut gate = ReadGate::default();
        let now = Instant::now();
        gate.record(0, now, 120, teams(&["T1"]));
        assert_eq!(gate.ask(now, &teams(&["T1", "T2"])), Ask::Read(0));
        gate.running = None;
        let mut failed = ReadGate::default();
        assert_eq!(failed.ask(now, &teams(&["T1"])), Ask::Read(0));
        failed.running = None;
        assert_eq!(failed.ask(now, &teams(&["T1"])), Ask::Read(0));
    }

    #[test]
    fn a_call_after_an_invalidation_reads_whatever_the_time_window() {
        let mut gate = ReadGate::default();
        let now = Instant::now();
        gate.record(0, now, 300, teams(&["T1"]));
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Cache);
        gate.invalidate();
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Read(1));
    }

    #[test]
    fn a_read_that_began_before_an_invalidation_records_nothing_and_is_not_the_answer() {
        let mut gate = ReadGate::default();
        let now = Instant::now();
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Read(0));
        gate.invalidate();
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Wait { stale: true });
        gate.running = None;
        gate.record(0, now, 120, teams(&["T1"]));
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Read(1));
        gate.record(1, now, 120, teams(&["T1"]));
        gate.running = None;
        assert_eq!(gate.ask(now, &teams(&["T1"])), Ask::Cache);
    }

    #[test]
    fn a_held_read_lets_the_next_one_start_when_it_ends() {
        let reads = Reads::default();
        let t = teams(&["T1"]);
        let first = reads.gate.lock().unwrap().ask(Instant::now(), &t);
        assert_eq!(first, Ask::Read(0));
        drop(ReadHeld {
            reads: &reads,
            epoch: 0,
        });
        assert_eq!(
            reads.gate.lock().unwrap().ask(Instant::now(), &t),
            Ask::Read(0)
        );
    }

    async fn pending_for(task: &tokio::task::JoinHandle<bool>) {
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!task.is_finished(), "the call did not wait");
    }

    #[tokio::test]
    async fn a_call_during_a_read_is_answered_from_the_cache_after_the_read_ended() {
        let reads = Arc::new(Reads::default());
        let t = teams(&["T1"]);
        let Entry::Read(held) = reads.enter(&t).await else {
            panic!("the first call must read");
        };
        let waiter = {
            let (reads, t) = (Arc::clone(&reads), t.clone());
            tokio::spawn(async move { matches!(reads.enter(&t).await, Entry::Answer) })
        };
        pending_for(&waiter).await;
        held.record(Instant::now(), 120, t.clone());
        drop(held);
        assert!(waiter.await.unwrap());
    }

    #[tokio::test]
    async fn a_call_after_an_invalidation_waits_for_the_old_read_and_then_reads_itself() {
        let reads = Arc::new(Reads::default());
        let t = teams(&["T1"]);
        let Entry::Read(old) = reads.enter(&t).await else {
            panic!("the first call must read");
        };
        reads.invalidate();
        let waiter = {
            let (reads, t) = (Arc::clone(&reads), t.clone());
            tokio::spawn(async move { matches!(reads.enter(&t).await, Entry::Read(_)) })
        };
        pending_for(&waiter).await;
        old.record(Instant::now(), 120, t.clone());
        drop(old);
        assert!(waiter.await.unwrap());
        assert_eq!(reads.gate.lock().unwrap().done, None);
    }

    #[test]
    fn the_list_is_read_every_minute_while_channels_are_unread_or_more_than_one_read_covers() {
        assert_eq!(refresh_secs(0, 0, 0), 120);
        assert_eq!(refresh_secs(0, HISTORY_BUDGET, 0), 120);
        assert_eq!(refresh_secs(0, HISTORY_BUDGET + 1, 0), 60);
        assert_eq!(refresh_secs(1, 3, 0), 60);
    }

    #[test]
    fn the_wait_is_five_minutes_only_when_every_workspace_is_live_and_nothing_is_left_to_read() {
        assert_eq!(live_refresh_secs(REFRESH_MIN_SECS, true), 300);
        assert_eq!(live_refresh_secs(REFRESH_MIN_SECS, false), 120);
        assert_eq!(live_refresh_secs(REFRESH_BUSY_SECS, true), 60);
        assert_eq!(live_refresh_secs(REFRESH_BUSY_SECS, false), 60);
    }

    #[test]
    fn the_list_is_read_every_minute_while_a_watched_thread_is_not_checked_yet_and_as_usual_after()
    {
        let w = watched("T1", "C1", "10.000001", "10.000001");
        let entry = thread_entry(raw("C1", "10.000001"), &[], None);
        let gone = WatchEntry {
            checked: Instant::now(),
            read: Some(WatchRead::Unreadable),
        };
        let rows = |entry: Option<&WatchEntry>| vec![watch_row(&w, entry, "g", &[], |_| false)];
        let unchecked = |rows: &[WatchRow]| unchecked_watch_rows(rows);
        assert_eq!(unchecked(&rows(None)), 1);
        assert_eq!(
            refresh_secs(0, 0, unchecked(&rows(None))),
            REFRESH_BUSY_SECS
        );
        assert_eq!(unchecked(&rows(Some(&entry))), 0);
        assert_eq!(unchecked(&rows(Some(&gone))), 0);
        assert_eq!(refresh_secs(0, 0, 0), REFRESH_MIN_SECS);
    }

    #[test]
    fn an_icon_comes_only_from_slacks_image_hosts_or_gravatar_over_https() {
        for ok in [
            "https://avatars.slack-edge.com/2024/a_72.jpg",
            "https://slack-edge.com/a.png",
            "https://secure.gravatar.com/avatar/x.jpg?s=72",
        ] {
            assert_eq!(icon_url(Some(ok)).as_deref(), Some(ok), "{ok}");
        }
        for bad in [
            "http://avatars.slack-edge.com/a.jpg",
            "https://evil.example/a.jpg",
            "https://slack-edge.com.evil.example/a.jpg",
            "https://notslack-edge.com/a.jpg",
            "https://gravatar.com/avatar/x",
            "https://www.gravatar.com/avatar/x",
            "https://avatars.slack-edge.com@evil.example/a.jpg",
            "data:image/png;base64,AAAA",
            "not a url",
        ] {
            assert_eq!(icon_url(Some(bad)), None, "{bad}");
        }
        assert_eq!(icon_url(None), None);
        let user = user_of(&json!({"user": {"name": "a", "profile": {"image_72": "https://evil.example/a.jpg", "image_48": "https://secure.gravatar.com/a.jpg"}}})).unwrap();
        assert_eq!(
            user.icon_url.as_deref(),
            Some("https://secure.gravatar.com/a.jpg")
        );
        let bot = bot_of(&json!({"bot_profile": {"name": "b", "icons": {"image_48": "https://evil.example/b.png"}}})).unwrap();
        assert_eq!((bot.name.as_str(), bot.icon_url), ("b", None));
    }

    #[test]
    fn a_labeled_link_keeps_its_address_beside_the_label_unless_they_are_the_same() {
        let nobody = |_: &str| None;
        assert_eq!(
            token_text("https://a.example/x|docs", &nobody),
            "docs (https://a.example/x)"
        );
        assert_eq!(
            token_text("https://a.example/x?a=1&amp;b=2|docs", &nobody),
            "docs (https://a.example/x?a=1&b=2)"
        );
        assert_eq!(
            token_text("https://a.example/x|https://a.example/x", &nobody),
            "https://a.example/x"
        );
        assert_eq!(
            token_text("https://a.example/x", &nobody),
            "https://a.example/x"
        );
        assert_eq!(token_text("mailto:a@example.com|mail", &nobody), "mail");
    }

    #[test]
    fn the_names_slack_users_type_most_become_emoji() {
        for (name, emoji) in [
            ("+1", "👍"),
            ("-1", "👎"),
            ("thumbsup", "👍"),
            ("tada", "🎉"),
            ("white_check_mark", "✅"),
            ("eyes", "👀"),
            ("pray", "🙏"),
            ("bow", "🙇"),
            ("sob", "😭"),
            ("joy", "😂"),
            ("warning", "⚠️"),
            ("rocket", "🚀"),
            ("fire", "🔥"),
            ("memo", "📝"),
        ] {
            assert_eq!(emojify(&format!(":{name}:")), emoji, "{name}");
        }
    }

    #[test]
    fn the_standard_names_of_slack_that_the_crate_lacks_come_from_the_table() {
        for (name, emoji) in [
            ("thinking_face", "🤔"),
            ("hugging_face", "🤗"),
            ("face_with_rolling_eyes", "🙄"),
            ("robot_face", "🤖"),
            ("man-bowing", "🙇‍♂️"),
            ("woman-bowing", "🙇‍♀️"),
            ("man-shrugging", "🤷‍♂️"),
            ("woman-shrugging", "🤷‍♀️"),
            ("man-gesturing-ok", "🙆‍♂️"),
            ("flag-jp", "🇯🇵"),
        ] {
            // The crate does not know them, so only the table can answer.
            assert!(emojis::get_by_shortcode(name).is_none(), "{name}");
            assert_eq!(emojify(&format!(":{name}:")), emoji, "{name}");
        }
        assert_eq!(emojify(":man-bowing::skin-tone-3:"), "🙇🏼‍♂️");
        assert_eq!(emojify(":woman-shrugging::skin-tone-6:"), "🤷🏿‍♀️");
        assert_eq!(emojify(":flag-jp::skin-tone-3:"), "🇯🇵");
        assert_eq!(emojify(":my-team-logo:"), ":my-team-logo:");
    }

    #[test]
    fn the_table_holds_only_sorted_names_the_crate_lacks() {
        assert!(slack_emoji::EMOJI.windows(2).all(|w| w[0].0 < w[1].0));
        for (name, emoji) in slack_emoji::EMOJI {
            assert!(emojis::get_by_shortcode(name).is_none(), "{name}");
            assert!(!emoji.is_empty(), "{name}");
        }
        assert_eq!(slack_emoji::get("thinking_face"), Some("🤔"));
        assert_eq!(slack_emoji::get("tada"), None);
        assert_eq!(slack_emoji::get(""), None);
    }

    #[test]
    fn an_unknown_code_stays_as_it_is() {
        assert_eq!(emojify(":partyparrot:"), ":partyparrot:");
        assert_eq!(emojify("a :custom_one: b :tada:"), "a :custom_one: b 🎉");
        assert_eq!(emojify(":unknown:tada:"), ":unknown:tada:");
    }

    #[test]
    fn a_skin_tone_follows_the_emoji_or_is_dropped_when_it_cannot_apply() {
        assert_eq!(emojify(":+1::skin-tone-2:"), "👍🏻");
        assert_eq!(emojify(":wave::skin-tone-4:"), "👋🏽");
        assert_eq!(emojify(":+1::skin-tone-6:"), "👍🏿");
        assert_eq!(emojify(":tada::skin-tone-3:"), "🎉");
        assert_eq!(emojify(":nope::skin-tone-3:"), ":nope::skin-tone-3:");
        assert_eq!(emojify(":+1::skin-tone-7:"), "👍:skin-tone-7:");
    }

    #[test]
    fn a_link_and_code_are_not_converted() {
        let text = |t: &str| plain_text(t, &|_| None);
        assert_eq!(
            text("see https://a.example/:tada:/x :tada:"),
            "see https://a.example/:tada:/x 🎉"
        );
        assert_eq!(text("`:tada:` :tada:"), "`:tada:` 🎉");
        assert_eq!(text("```\n:tada:\n``` :tada:"), "```\n:tada:\n``` 🎉");
        assert_eq!(text("`:tada:"), "`🎉");
        assert_eq!(text("```:tada:"), "```🎉");
        assert_eq!(
            text(":tada:https://a.example/:tada:"),
            "🎉https://a.example/:tada:"
        );
    }

    #[test]
    fn a_code_that_holds_a_token_is_still_a_code() {
        let nobody = |_: &str| None;
        assert_eq!(
            plain_text("```\n<https://a.example>\n:tada:\n```", &nobody),
            "```\nhttps://a.example\n:tada:\n```"
        );
        assert_eq!(
            plain_text("`<@U1>` :tada: `x` &lt;:tada:&gt;", &nobody),
            "`@不明` 🎉 `x` <🎉>"
        );
        assert_eq!(plain_text("`&lt;:tada:&gt;`", &nobody), "`<:tada:>`");
    }

    #[test]
    fn an_inline_code_closes_on_its_own_line_only() {
        let text = |t: &str| plain_text(t, &|_| None);
        assert_eq!(text("a`b\n:tada:\nc`d"), "a`b\n🎉\nc`d");
        assert_eq!(text("a`b :tada: c`d :tada:"), "a`b :tada: c`d 🎉");
    }

    #[test]
    fn a_time_is_not_converted_and_codes_may_run_together_or_be_left_open() {
        assert_eq!(emojify("10:30:45"), "10:30:45");
        assert_eq!(emojify("at 10:30 and 12:00:00"), "at 10:30 and 12:00:00");
        assert_eq!(emojify(":tada::tada::fire:"), "🎉🎉🔥");
        assert_eq!(emojify(":tada"), ":tada");
        assert_eq!(emojify("tada:"), "tada:");
        assert_eq!(emojify("::"), "::");
        assert_eq!(emojify(": :"), ": :");
        assert_eq!(emojify("日本語:tada:です"), "日本語🎉です");
        assert_eq!(emojify("00:ab:cd:ef"), "00:ab:cd:ef");
        assert_eq!(emojify("host:id:123"), "host:id:123");
        assert_eq!(emojify("ok:tada: 1:fire:"), "ok:tada: 1:fire:");
        assert_eq!(emojify(""), "");
    }

    #[test]
    fn a_thread_message_keeps_its_text_and_reads_the_same_text_for_its_styles() {
        let name_of = |id: &str| (id == "U1").then(|| "Alice".to_owned());
        let message = |extra: Value| {
            let mut m = json!({"ts": "1.0", "text": "*hi* <@U1> a_b_c"});
            m.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            thread_message(
                &m,
                None,
                &name_of,
                None,
                &EmojiList::new(),
                None,
                &|_, _| String::new(),
                false,
            )
        };
        let read = message(json!({}));
        assert_eq!(read.text, "*hi* @Alice a_b_c");
        assert_eq!(read.rich.len(), 1);
        let slack_mrkdwn::RichBlock::Paragraph { spans } = &read.rich[0] else {
            panic!("a paragraph")
        };
        assert_eq!(spans.len(), 2);
        assert!(spans[0].bold && spans[0].text == "hi");
        assert_eq!(spans[1].text, " @Alice a_b_c");
        let off = message(json!({"mrkdwn": false}));
        let slack_mrkdwn::RichBlock::Paragraph { spans } = &off.rich[0] else {
            panic!("a paragraph")
        };
        assert_eq!(spans.len(), 1);
        assert!(!spans[0].bold);
        assert_eq!(spans[0].text, "*hi* @Alice a_b_c");
        let url = "https://one.slack.com/archives/C1/p123";
        let shared = message(json!({
            "text": format!("see <{url}>"),
            "attachments": [{"is_msg_unfurl": true, "from_url": url, "original_url": url, "text": "inner"}],
        }));
        assert!(shared.text.starts_with(&format!("see {url}")));
        let slack_mrkdwn::RichBlock::Paragraph { spans } = &shared.rich[0] else {
            panic!("a paragraph")
        };
        assert_eq!(spans.len(), 2);
        assert_eq!(spans[1].text, "メッセージ");
        assert_eq!(spans[1].link.as_deref(), Some(url));
        let unshared = message(json!({"text": format!("see <{url}>")}));
        let slack_mrkdwn::RichBlock::Paragraph { spans } = &unshared.rich[0] else {
            panic!("a paragraph")
        };
        assert_eq!(spans.len(), 1);
        assert_eq!(spans[0].text, format!("see {url}"));
        // `thread_slim` keeps the flag, or the message above would always be read.
        assert_eq!(thread_slim(&json!({"mrkdwn": false}))["mrkdwn"], false);
    }

    #[test]
    fn plain_text_converts_text_and_leaves_the_inside_of_a_token() {
        let nobody = |_: &str| None;
        assert_eq!(
            plain_text(
                "&lt;:tada:&gt; <https://a.example/:tada:|:tada:> <@U1|:fire:> :fire:",
                &nobody
            ),
            "<🎉> :tada: (https://a.example/:tada:) @:fire: 🔥"
        );
    }

    #[test]
    fn a_user_group_mention_draws_its_handle_or_unknown() {
        let groups = |id: &str| (id == "S1").then(|| "design".to_owned());
        assert_eq!(token_text("!subteam^S1", &groups), "@design");
        assert_eq!(token_text("!subteam^S2", &groups), "@不明");
        assert_eq!(token_text("!subteam^S1|@old-name", &groups), "@old-name");
        assert_eq!(
            plain_text("hi <!subteam^S1> and <!subteam^S2> and <@S1>", &groups),
            "hi @design and @不明 and @design"
        );
        assert_eq!(plain_text("<!subteam^S1>", &|_| None), "@不明");
    }

    #[test]
    fn the_handles_are_read_from_a_usergroups_list_reply() {
        let reply = json!({"ok": true, "usergroups": [
            {"id": "S1", "handle": " design ", "name": "Design Team"},
            {"id": "S2", "handle": "  "},
            {"id": "S3"},
            {"id": "s4", "handle": "lower"},
            {"handle": "no-id"}
        ]});
        assert_eq!(
            groups_of(&reply),
            HashMap::from([("S1".to_owned(), "design".to_owned())])
        );
        assert!(groups_of(&json!({"ok": true})).is_empty());
    }

    #[test]
    fn a_mention_is_named_by_the_user_first_and_then_by_the_group() {
        let cache = TimelineCache::default();
        assert_eq!(cache.name_of("T1", "S1"), None);
        cache.put_groups("T1", Some(HashMap::from([("S1".into(), "design".into())])));
        cache.put_user(
            "T1",
            "U1",
            Some(SlackUser {
                name: "Alice".into(),
                icon_url: None,
            }),
        );
        assert_eq!(cache.name_of("T1", "S1").as_deref(), Some("design"));
        assert_eq!(cache.name_of("T1", "U1").as_deref(), Some("Alice"));
        assert_eq!(cache.name_of("T2", "S1"), None);
        cache.put_groups("T1", None);
        assert_eq!(cache.name_of("T1", "S1"), None);
        cache.put_groups("T1", Some(HashMap::from([("S1".into(), "design".into())])));
        cache.forget("T1");
        assert_eq!(cache.name_of("T1", "S1"), None);
    }

    #[test]
    fn the_groups_are_asked_again_after_the_user_ttl_and_a_failure_sooner() {
        let cache = TimelineCache::default();
        assert!(cache.needs_groups("T1"));
        cache.put_groups("T1", Some(HashMap::new()));
        assert!(!cache.needs_groups("T1"));
        cache.put_groups("T1", None);
        assert!(!cache.needs_groups("T1"));
        assert!(user_fresh(USER_MISS_TTL - Duration::from_secs(1), false));
        assert!(!user_fresh(USER_MISS_TTL, false));
        assert!(user_fresh(USER_MISS_TTL, true));
    }

    #[test]
    fn a_token_without_usergroups_read_is_known_from_its_scopes() {
        assert!(lacks_usergroups_read(Some("channels:read,users:read")));
        assert!(lacks_usergroups_read(Some("")));
        assert!(!lacks_usergroups_read(Some("users:read, usergroups:read")));
        assert!(!lacks_usergroups_read(None));
    }

    fn serve_reply(body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (url, handle)
    }

    fn ask_groups(url: &str, cache: &Arc<TimelineCache>) {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(lookup_groups(
                url,
                &reqwest::Client::new(),
                cache,
                vec![("T1".to_owned(), "xoxp-token".to_owned())],
            ));
    }

    #[test]
    fn the_groups_a_workspace_lists_name_its_mentions() {
        let (url, server) = serve_reply(
            r#"{"ok":true,"usergroups":[{"id":"S1","handle":"design","name":"Design Team"}]}"#,
        );
        let cache = Arc::new(TimelineCache::default());
        ask_groups(&url, &cache);
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /usergroups.list "), "{request}");
        assert!(request.contains("include_disabled=true"), "{request}");
        assert!(!cache.needs_groups("T1"));
        let name_of = |id: &str| cache.name_of("T1", id);
        assert_eq!(
            plain_text("<!subteam^S1> <!subteam^S9>", &name_of),
            "@design @不明"
        );
    }

    #[test]
    fn a_token_without_usergroups_read_leaves_the_mention_unknown_and_is_not_asked_again() {
        let (url, server) = serve_reply(
            r#"{"ok":false,"error":"missing_scope","needed":"usergroups:read","provided":"users:read"}"#,
        );
        let cache = Arc::new(TimelineCache::default());
        ask_groups(&url, &cache);
        server.join().unwrap();
        assert_eq!(
            plain_text("<!subteam^S1>", &|id| cache.name_of("T1", id)),
            "@不明"
        );
        assert!(!cache.needs_groups("T1"));
        // A token whose scopes are known to lack it is not asked at all: nothing listens at this address.
        let cache = Arc::new(TimelineCache::default());
        cache.put_scopes("T1", "channels:read,users:read");
        ask_groups("http://127.0.0.1:1", &cache);
        assert!(cache.needs_groups("T1"));
    }

    #[test]
    fn the_users_to_ask_about_are_chosen_after_the_cached_ones_are_left_out() {
        let cache = TimelineCache::default();
        let users: Vec<String> = (0..USER_LOOKUPS + 5).map(|i| format!("U{i}")).collect();
        for user in &users[..USER_LOOKUPS] {
            cache.put_user(
                "T1",
                user,
                Some(SlackUser {
                    name: "n".into(),
                    icon_url: None,
                }),
            );
        }
        let asked = needing_lookup(users.iter(), |u| cache.needs_lookup("T1", u), USER_LOOKUPS);
        assert_eq!(asked, users[USER_LOOKUPS..].iter().collect::<Vec<_>>());
        assert_eq!(needing_lookup(0..10, |_| true, 3), [0, 1, 2]);
    }

    #[test]
    fn a_token_lacks_users_read_only_when_its_scopes_are_known() {
        assert!(lacks_users_read(Some("channels:read,chat:write")));
        assert!(lacks_users_read(Some("")));
        assert!(!lacks_users_read(Some("channels:read, users:read")));
        assert!(!lacks_users_read(None));
    }

    #[test]
    fn the_own_user_of_a_workspace_is_remembered_until_it_is_forgotten() {
        let cache = TimelineCache::default();
        assert_eq!(cache.own_user("T1"), None);
        cache.put_own_user("T1", "U1");
        assert_eq!(cache.own_user("T1").as_deref(), Some("U1"));
        assert_eq!(cache.own_user("T2"), None);
        cache.forget("T1");
        assert_eq!(cache.own_user("T1"), None);
    }

    fn watched(team: &str, channel: &str, ts: &str, seen: &str) -> Watched {
        Watched {
            team_id: team.into(),
            channel: channel.into(),
            ts: ts.into(),
            seen_ts: seen.into(),
        }
    }

    fn key(team: &str, channel: &str, ts: &str) -> WatchKey {
        (team.into(), channel.into(), ts.into())
    }

    #[test]
    fn the_watched_list_keeps_valid_threads_once_and_repairs_a_bad_seen_ts() {
        let list = clean_watched(vec![
            watched("T1", "C1", "10.1", "12.1"),
            watched("T1", "C1", "10.1", "99.9"),
            watched("T1", "c1", "11.1", "11.1"),
            watched("T1", "C1", "bad", "11.1"),
            watched("bad id", "C1", "11.1", "11.1"),
            watched("T1", "C2", "13.1", "nope"),
        ]);
        assert_eq!(
            list,
            [
                watched("T1", "C1", "10.1", "12.1"),
                watched("T1", "C2", "13.1", "13.1")
            ]
        );
    }

    #[test]
    fn a_thread_is_watched_once_let_go_with_its_seen_ts_and_goes_with_its_workspace() {
        let one = watched("T1", "C1", "10.1", "12.1");
        let list = with_watched(Vec::new(), one.clone());
        let list = with_watched(list, watched("T1", "C1", "10.1", "20.1"));
        let list = with_watched(list, watched("T2", "C1", "10.1", "10.1"));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0], one);
        let (rest, taken) = take_watched(list.clone(), &key("T1", "C1", "10.1"));
        assert_eq!(taken.as_deref(), Some("12.1"));
        assert_eq!(rest, [watched("T2", "C1", "10.1", "10.1")]);
        let (same, none) = take_watched(list.clone(), &key("T1", "C1", "11.1"));
        assert_eq!((same.len(), none), (2, None));
        assert_eq!(
            without_watched_team(list, "T1"),
            [watched("T2", "C1", "10.1", "10.1")]
        );
    }

    #[test]
    fn the_seen_ts_of_a_thread_only_moves_forward() {
        let list = vec![watched("T1", "C1", "10.1", "12.000002")];
        let k = key("T1", "C1", "10.1");
        let (list, moved) = with_seen(list, &k, "12.000010");
        assert!(moved);
        assert_eq!(list[0].seen_ts, "12.000010");
        // As numbers, not text: 9 is before 12.
        let (list, moved) = with_seen(list, &k, "9.000001");
        assert!(!moved);
        let (list, moved) = with_seen(list, &k, "12.000010");
        assert!(!moved);
        assert_eq!(list[0].seen_ts, "12.000010");
        let (_, moved) = with_seen(list, &key("T1", "C2", "10.1"), "99.1");
        assert!(!moved);
    }

    #[test]
    fn the_messages_of_a_watched_thread_are_left_out_of_the_unread_list() {
        let mut reply = raw("C1", "12.1");
        reply.thread_ts = Some("10.1".into());
        let mut other_team = raw("C1", "10.1");
        other_team.team_id = "T2".into();
        let all = vec![
            reply,
            raw("C1", "10.1"),
            raw("C1", "11.1"),
            raw("C2", "10.1"),
            other_team,
        ];
        let kept = without_watched_threads(all, &[watched("T1", "C1", "10.1", "10.1")]);
        let ts: Vec<_> = kept
            .iter()
            .map(|m| (m.team_id.as_str(), m.channel.as_str(), m.ts.as_str()))
            .collect();
        assert_eq!(
            ts,
            [
                ("T1", "C1", "11.1"),
                ("T1", "C2", "10.1"),
                ("T2", "C1", "10.1")
            ]
        );
    }

    #[test]
    fn a_read_checks_at_most_the_budget_of_threads_the_never_checked_first_then_the_oldest() {
        let now = Instant::now();
        let ago = |s: u64| now.checked_sub(Duration::from_secs(s));
        let candidates = vec![
            (key("T1", "C1", "1.1"), ago(10)),
            (key("T1", "C1", "2.1"), None),
            (key("T1", "C1", "3.1"), ago(300)),
            (key("T1", "C1", "4.1"), None),
            (key("T1", "C1", "5.1"), ago(60)),
        ];
        let chosen = choose_watch_checks(&candidates, 4);
        let ts: Vec<_> = chosen.iter().map(|k| k.2.as_str()).collect();
        assert_eq!(ts, ["2.1", "4.1", "3.1", "5.1"]);
        assert!(choose_watch_checks(&candidates, 0).is_empty());
        assert_eq!(choose_watch_checks(&candidates, WATCH_BUDGET).len(), 5);
        let many: Vec<_> = (0..50)
            .map(|i| (key("T1", "C1", &format!("{i}.1")), None))
            .collect();
        assert_eq!(choose_watch_checks(&many, WATCH_BUDGET).len(), 20);
    }

    #[test]
    fn only_the_errors_that_mean_the_thread_is_gone_make_it_unreadable() {
        for code in [
            "thread_not_found",
            "channel_not_found",
            "not_in_channel",
            "message_not_found",
        ] {
            assert!(unreadable_code(code), "{code}");
        }
        for code in [
            "ratelimited",
            "missing_scope",
            "internal_error",
            "invalid_auth",
        ] {
            assert!(!unreadable_code(code), "{code}");
        }
    }

    fn replies_answer() -> Value {
        json!({"ok": true, "messages": [
            {"type": "message", "user": "U1", "text": "start", "ts": "10.000001", "thread_ts": "10.000001", "reply_count": 3, "latest_reply": "15.000001"},
            {"type": "message", "user": "U2", "text": "a", "ts": "12.000001", "thread_ts": "10.000001"},
            {"type": "message", "user": "UME", "text": "mine", "ts": "13.000001", "thread_ts": "10.000001"},
            {"type": "message", "user": "U2", "text": "b", "ts": "15.000001", "thread_ts": "10.000001"},
        ]})
    }

    #[test]
    fn a_check_finds_the_parent_the_replies_of_others_and_the_newest_reply() {
        let read = watch_read_of(
            &replies_answer(),
            "T1",
            &channel("C1"),
            "10.000001",
            Some("UME"),
        );
        let WatchRead::Thread {
            parent,
            replies,
            latest_reply,
            truncated,
        } = read
        else {
            panic!("unreadable");
        };
        assert_eq!((parent.text.as_str(), parent.reply_count), ("start", 3));
        assert_eq!(parent.thread_ts, None);
        assert_eq!(parent.channel_name, "name C1");
        assert_eq!(replies, ["12.000001", "15.000001"]);
        assert_eq!(latest_reply.as_deref(), Some("15.000001"));
        assert!(!truncated);
        let WatchRead::Thread { replies, .. } =
            watch_read_of(&replies_answer(), "T1", &channel("C1"), "10.000001", None)
        else {
            panic!("unreadable");
        };
        assert_eq!(replies.len(), 3);
    }

    #[test]
    fn a_check_takes_the_newest_reply_from_the_parents_field_past_the_first_page_else_from_the_replies(
    ) {
        let mut answer = replies_answer();
        answer["messages"][0]["latest_reply"] = json!("99.000001");
        let WatchRead::Thread { latest_reply, .. } =
            watch_read_of(&answer, "T1", &channel("C1"), "10.000001", None)
        else {
            panic!("unreadable");
        };
        assert_eq!(latest_reply.as_deref(), Some("99.000001"));
        answer["messages"][0]
            .as_object_mut()
            .unwrap()
            .remove("latest_reply");
        answer["messages"][3]["ts"] = json!("11.000001");
        let WatchRead::Thread { latest_reply, .. } =
            watch_read_of(&answer, "T1", &channel("C1"), "10.000001", Some("UME"))
        else {
            panic!("unreadable");
        };
        assert_eq!(latest_reply.as_deref(), Some("13.000001"));
        let alone = json!({"messages": [{"type": "message", "user": "U1", "text": "x", "ts": "10.000001"}]});
        let WatchRead::Thread {
            replies,
            latest_reply,
            ..
        } = watch_read_of(&alone, "T1", &channel("C1"), "10.000001", None)
        else {
            panic!("unreadable");
        };
        assert_eq!((replies.len(), latest_reply), (0, None));
    }

    #[test]
    fn a_check_without_the_threads_own_message_is_unreadable() {
        let answer = json!({"messages": [{"type": "message", "text": "x", "ts": "12.000001"}]});
        assert_eq!(
            watch_read_of(&answer, "T1", &channel("C1"), "10.000001", None),
            WatchRead::Unreadable
        );
        assert_eq!(
            watch_read_of(&json!({}), "T1", &channel("C1"), "10.000001", None),
            WatchRead::Unreadable
        );
    }

    #[test]
    fn the_replies_after_the_seen_one_are_new_compared_as_numbers() {
        let replies: Vec<String> = ["9.000001", "12.000001", "15.000001"]
            .map(String::from)
            .into();
        assert_eq!(new_replies(&replies, "10.000001"), 2);
        assert_eq!(new_replies(&replies, "15.000001"), 0);
        assert_eq!(new_replies(&replies, "8.000001"), 3);
        assert_eq!(new_replies(&[], "10.000001"), 0);
    }

    fn thread_entry(parent: Raw, replies: &[&str], latest: Option<&str>) -> WatchEntry {
        WatchEntry {
            checked: Instant::now(),
            read: Some(WatchRead::Thread {
                parent: Box::new(parent),
                replies: replies.iter().map(|r| (*r).to_owned()).collect(),
                latest_reply: latest.map(str::to_owned),
                truncated: false,
            }),
        }
    }

    #[test]
    fn a_watched_row_shows_the_thread_with_its_new_replies_and_unread_state() {
        let w = watched("T1", "C1", "10.000001", "12.000001");
        let mut parent = raw("C1", "10.000001");
        parent.reply_count = 3;
        let entry = thread_entry(parent, &["12.000001", "15.000001"], Some("15.000001"));
        let row = watch_row(&w, Some(&entry), "general", &[], |m| m.ts == "10.000001");
        assert_eq!(row.raw.channel_name, "general");
        assert!(row.unread);
        assert_eq!(
            row.mark,
            WatchMark {
                new_replies: 1,
                uncounted: false,
                status: WatchStatus::Ok,
                unread_to: Some("10.000001".into())
            }
        );
        assert_eq!(row.activity, ts_key("15.000001"));
        let row = watch_row(&w, Some(&entry), "general", &[], |_| false);
        assert!(!row.unread);
    }

    #[test]
    fn a_watched_row_for_a_thread_not_read_or_not_readable_has_no_message_and_stays() {
        let w = watched("T1", "C1", "10.000001", "10.000001");
        let pending = watch_row(&w, None, "general", &[], |_| true);
        assert_eq!(pending.mark.status, WatchStatus::Pending);
        assert_eq!(pending.raw.ts, "10.000001");
        assert!(pending.raw.text.is_empty());
        let failed = WatchEntry {
            checked: Instant::now(),
            read: None,
        };
        assert_eq!(
            watch_row(&w, Some(&failed), "general", &[], |_| true)
                .mark
                .status,
            WatchStatus::Pending
        );
        let gone = WatchEntry {
            checked: Instant::now(),
            read: Some(WatchRead::Unreadable),
        };
        let row = watch_row(&w, Some(&gone), "general", &[], |_| true);
        assert_eq!(
            row.mark,
            WatchMark {
                new_replies: 0,
                uncounted: false,
                status: WatchStatus::Unreadable,
                unread_to: None
            }
        );
        assert!(!row.unread);
    }

    #[test]
    fn the_watch_section_lists_the_newest_activity_first_and_only_for_connected_workspaces() {
        let cache = TimelineCache::default();
        let channels: ChannelCache = Mutex::new(HashMap::from([(
            "T1".to_owned(),
            (Some(Instant::now()), vec![channel("C1")]),
        )]));
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        cache.record_watch(
            key("T1", "C1", "10.000001"),
            Some(WatchRead::Thread {
                parent: Box::new(raw("C1", "10.000001")),
                replies: vec![],
                latest_reply: None,
                truncated: false,
            }),
        );
        cache.record_watch(
            key("T1", "C1", "11.000001"),
            Some(WatchRead::Thread {
                parent: Box::new(raw("C1", "11.000001")),
                replies: vec!["30.000001".into()],
                latest_reply: Some("30.000001".into()),
                truncated: false,
            }),
        );
        let list = [
            watched("T1", "C1", "10.000001", "10.000001"),
            watched("T1", "C1", "11.000001", "11.000001"),
            watched("T1", "C1", "12.000001", "12.000001"),
            watched("T2", "C1", "13.000001", "13.000001"),
        ];
        let rows = watch_rows(&cache, &channels, &workspaces, &list, &[]);
        let order: Vec<_> = rows.iter().map(|r| r.raw.ts.as_str()).collect();
        assert_eq!(order, ["11.000001", "12.000001", "10.000001"]);
        assert_eq!(rows[0].mark.new_replies, 1);
        assert_eq!(rows[0].raw.channel_name, "name C1");
        let messages = watched_messages(&cache, &workspaces, &rows);
        assert_eq!(messages.len(), 3);
        assert!(messages
            .iter()
            .all(|m| m.watch.is_some() && m.thread_ts.is_none()));
        assert_eq!(
            messages[1].watch.as_ref().unwrap().status,
            WatchStatus::Pending
        );
    }

    #[test]
    fn a_failed_check_keeps_what_the_last_good_one_found_and_a_thread_let_go_is_forgotten() {
        let cache = TimelineCache::default();
        let k = key("T1", "C1", "10.000001");
        assert_eq!(cache.watch_checked(std::slice::from_ref(&k)), [None]);
        let read = WatchRead::Thread {
            parent: Box::new(raw("C1", "10.000001")),
            replies: vec![],
            latest_reply: None,
            truncated: false,
        };
        cache.record_watch(k.clone(), Some(read.clone()));
        cache.record_watch(k.clone(), None);
        assert_eq!(cache.watch_entry(&k).unwrap().read, Some(read));
        assert!(cache.watch_checked(std::slice::from_ref(&k))[0].is_some());
        cache.record_watch(k.clone(), Some(WatchRead::Unreadable));
        assert_eq!(
            cache.watch_entry(&k).unwrap().read,
            Some(WatchRead::Unreadable)
        );
        cache.prune_watch(&[key("T1", "C1", "11.000001")]);
        assert_eq!(cache.watch_entry(&k), None);
        cache.record_watch(k.clone(), None);
        cache.forget("T1");
        assert_eq!(cache.watch_entry(&k), None);
    }

    #[test]
    fn replies_checks_stop_per_workspace_until_the_wait_has_passed() {
        let cache = TimelineCache::default();
        assert!(!cache.replies_limited("T1"));
        cache.limit_replies("T1", Duration::from_secs(60));
        assert!(cache.replies_limited("T1"));
        assert!(!cache.replies_limited("T2"));
        assert!(!cache.rate_limited("T1"));
        assert!(!cache.info_limited("T1"));
        cache.forget("T1");
        assert!(!cache.replies_limited("T1"));
    }

    #[test]
    fn the_channels_with_something_unread_have_their_count_their_newest_unread_one_and_their_threads(
    ) {
        let mut other = raw("C1", "30.1");
        other.team_id = "T2".into();
        let all = vec![
            raw("C1", "20.1"),
            raw("C2", "19.1"),
            raw("C1", "18.1"),
            raw("C3", "17.1"),
            raw("C2", "16.1"),
            other,
        ];
        let unread = |m: &Raw| m.team_id == "T2" || m.ts == "18.1" || m.channel == "C2";
        let channel = |team: &str, id: &str, messages: u32, to: Option<&str>| UnreadChannel {
            team_id: team.to_owned(),
            channel: id.to_owned(),
            messages,
            to: to.map(str::to_owned),
            threads: Vec::new(),
        };
        assert_eq!(
            unread_channels(&all, &[], &[], unread),
            [
                channel("T1", "C2", 2, Some("19.1")),
                channel("T1", "C1", 1, Some("18.1")),
                channel("T2", "C1", 1, Some("30.1")),
            ]
        );
        let several = vec![raw("C1", "9.1"), raw("C1", "10.1"), raw("C1", "8.1")];
        assert_eq!(
            unread_channels(&several, &[], &[], |_| true),
            [channel("T1", "C1", 3, Some("10.1"))]
        );
        let list = [watched("T1", "C1", "10.1", "10.1")];
        assert_eq!(
            unread_channels(&several, &list, &[], |_| true),
            [channel("T1", "C1", 2, Some("10.1"))]
        );
        assert!(unread_channels(&all, &[], &[], |_| false).is_empty());
        assert!(unread_channels(&[], &[], &[], |_| true).is_empty());
    }

    #[test]
    fn a_channel_with_only_unread_replies_is_there_with_its_threads() {
        let cache = threads_with(vec![
            unread_read("T1", "C1", "10.000001", &["20.000001", "21.000001"]),
            unread_read("T1", "C2", "11.000001", &["22.000001"]),
        ]);
        let channels = channels_of_t1(&["C1", "C2"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let threads = unread_threads(&cache, &channels, &workspaces, &[], &[], &[]);
        let found = unread_channels(&[raw("C2", "40.000001")], &[], &threads, |_| true);
        let c2 = &found[0];
        assert_eq!((c2.channel.as_str(), c2.messages), ("C2", 1));
        assert_eq!(c2.threads.len(), 1);
        assert_eq!(c2.threads[0].ts, "11.000001");
        assert_eq!(c2.threads[0].latest_ts, "22.000001");
        let c1 = &found[1];
        assert_eq!(
            (c1.channel.as_str(), c1.messages, c1.to.clone()),
            ("C1", 0, None)
        );
        assert_eq!(c1.threads[0].latest_ts, "21.000001");
    }

    #[test]
    fn the_unread_list_leaves_out_watched_threads_but_the_badge_still_counts_them() {
        let cache = cache_with(4, 0);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        cache.put_last_read("T1", "C1", "1700000000.000000");
        let all = held_messages(&cache, &workspaces, &[]);
        let ts = all[1].ts.clone();
        let list = [watched("T1", "C1", &ts, &ts)];
        let picked = pick_timeline(&cache, all, &list, Vec::new());
        assert_eq!(picked.unread_total, 4);
        assert_eq!(picked.top.len(), 3);
        assert!(picked.top.iter().all(|r| r.raw.ts != ts));
        assert_eq!(picked.channels.len(), 1);
        assert_eq!(picked.channels[0].messages, 3);
        assert_eq!(picked.channels[0].to.as_deref(), Some("1700000004.000000"));
    }

    #[test]
    fn a_list_made_from_the_cache_has_the_watch_section_and_marks_a_workspace_that_cannot_write_as_nothing_to_do(
    ) {
        let cache = cache_with(3, 0);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        cache.put_last_read("T1", "C1", "1700000000.000000");
        let channels: ChannelCache = Mutex::new(HashMap::new());
        let ts = "1700000002.000000";
        let list = [watched("T1", "C1", ts, ts)];
        let out = cached_timeline(&cache, &channels, &workspaces, &[], &list, &[]);
        assert_eq!(out.messages.len(), 2);
        assert_eq!(out.watched.len(), 1);
        assert_eq!(out.watched[0].ts, ts);
        assert_eq!(
            out.watched[0].watch.as_ref().unwrap().status,
            WatchStatus::Pending
        );
        assert_eq!(out.unread_channels.len(), 1);
        assert_eq!(out.unread_total, 3);
        let out = cached_timeline(
            &cache,
            &channels,
            &workspaces,
            &[hidden("T1", "C1")],
            &list,
            &[],
        );
        assert!(out.messages.is_empty());
        assert_eq!(out.watched.len(), 1);
    }

    fn long_thread_entry(truncated: bool, latest: &str) -> WatchEntry {
        let mut entry = thread_entry(raw("C1", "10.000001"), &["12.000001"], Some(latest));
        if let Some(WatchRead::Thread { truncated: t, .. }) = &mut entry.read {
            *t = truncated;
        }
        entry
    }

    #[test]
    fn a_check_says_the_thread_goes_on_past_the_first_page() {
        let mut answer = replies_answer();
        answer["has_more"] = json!(true);
        let WatchRead::Thread { truncated, .. } =
            watch_read_of(&answer, "T1", &channel("C1"), "10.000001", None)
        else {
            panic!("unreadable");
        };
        assert!(truncated);
        let mut answer = replies_answer();
        answer["response_metadata"] = json!({"next_cursor": "abc"});
        let WatchRead::Thread { truncated, .. } =
            watch_read_of(&answer, "T1", &channel("C1"), "10.000001", None)
        else {
            panic!("unreadable");
        };
        assert!(truncated);
    }

    #[test]
    fn new_replies_that_cannot_be_counted_are_marked_when_the_thread_is_longer_than_the_page_and_its_newest_reply_is_after_the_seen_one(
    ) {
        let w = watched("T1", "C1", "10.000001", "11.000001");
        let row = watch_row(
            &w,
            Some(&long_thread_entry(true, "50.000001")),
            "g",
            &[],
            |_| false,
        );
        assert_eq!((row.mark.new_replies, row.mark.uncounted), (0, true));
        let seen = watched("T1", "C1", "10.000001", "50.000001");
        let row = watch_row(
            &seen,
            Some(&long_thread_entry(true, "50.000001")),
            "g",
            &[],
            |_| false,
        );
        assert_eq!((row.mark.new_replies, row.mark.uncounted), (0, false));
        let row = watch_row(
            &w,
            Some(&long_thread_entry(false, "50.000001")),
            "g",
            &[],
            |_| false,
        );
        assert_eq!((row.mark.new_replies, row.mark.uncounted), (1, false));
    }

    #[test]
    fn opening_a_watched_row_reads_up_to_the_newest_unread_message_the_cache_holds_of_the_thread() {
        let w = watched("T1", "C1", "10.000001", "10.000001");
        let mut broadcast = raw("C1", "14.000001");
        broadcast.thread_ts = Some("10.000001".into());
        let mut other_thread = raw("C1", "20.000001");
        other_thread.thread_ts = Some("11.000001".into());
        let held = vec![
            other_thread,
            broadcast,
            raw("C1", "12.000001"),
            raw("C2", "30.000001"),
        ];
        let parent = raw("C1", "10.000001");
        assert_eq!(
            thread_unread_to(&w, Some(&parent), &held, |_| true).as_deref(),
            Some("14.000001")
        );
        assert_eq!(
            thread_unread_to(&w, Some(&parent), &held, |m| m.ts == "10.000001").as_deref(),
            Some("10.000001")
        );
        assert_eq!(thread_unread_to(&w, Some(&parent), &held, |_| false), None);
        assert_eq!(thread_unread_to(&w, None, &[], |_| true), None);
        let entry = thread_entry(parent, &[], None);
        let row = watch_row(&w, Some(&entry), "g", &held, |m| m.ts == "14.000001");
        assert!(!row.unread);
        assert_eq!(row.mark.unread_to.as_deref(), Some("14.000001"));
        let gone = WatchEntry {
            checked: Instant::now(),
            read: Some(WatchRead::Unreadable),
        };
        assert_eq!(
            watch_row(&w, Some(&gone), "g", &held, |_| true)
                .mark
                .unread_to,
            None
        );
    }

    #[test]
    fn a_thread_is_seen_up_to_the_later_of_the_last_check_and_what_the_detail_read() {
        assert_eq!(
            seen_target(Some("12.000001"), Some("9.000001")).as_deref(),
            Some("12.000001")
        );
        assert_eq!(
            seen_target(Some("9.000001"), Some("12.000001")).as_deref(),
            Some("12.000001")
        );
        assert_eq!(
            seen_target(None, Some("12.000001")).as_deref(),
            Some("12.000001")
        );
        assert_eq!(
            seen_target(Some("12.000001"), None).as_deref(),
            Some("12.000001")
        );
        assert_eq!(seen_target(None, None), None);
        let list = vec![watched("T1", "C1", "10.000001", "20.000001")];
        let (_, moved) = with_seen(list, &key("T1", "C1", "10.000001"), "12.000001");
        assert!(!moved);
    }

    fn thread_page(head: Value, replies: Value) -> Value {
        let mut messages = vec![head];
        messages.extend(replies.as_array().unwrap().iter().cloned());
        json!({"messages": messages})
    }

    fn head(extra: Value) -> Value {
        let mut m = json!({"type": "message", "ts": "10.000001", "thread_ts": "10.000001", "text": "parent", "user": "U9", "reply_count": 3});
        for (k, v) in extra.as_object().unwrap() {
            m[k] = v.clone();
        }
        m
    }

    fn reply(ts: &str, user: &str) -> Value {
        json!({"type": "message", "ts": ts, "thread_ts": "10.000001", "text": format!("reply {ts}"), "user": user})
    }

    fn read_of(page: &Value) -> ThreadRead {
        thread_read_of(page, "T1", &channel("C1"), "10.000001", "UME").unwrap()
    }

    fn subscribed(last_read: &str) -> Value {
        head(json!({"subscribed": true, "last_read": last_read, "latest_reply": "14.000001"}))
    }

    fn entry_of(read: ThreadRead) -> ThreadEntry {
        ThreadEntry {
            checked: Instant::now(),
            reply_count: Some(read.parent.reply_count),
            read: Some(read),
        }
    }

    fn unread_read(team: &str, channel_id: &str, ts: &str, replies: &[&str]) -> ThreadRead {
        let mut parent = raw(channel_id, ts);
        parent.team_id = team.into();
        parent.reply_count = u32::try_from(replies.len()).unwrap();
        ThreadRead {
            parent,
            last_read: Some("1.000001".into()),
            unread_ts: replies.iter().map(|t| (*t).to_owned()).collect(),
            replies: replies.iter().map(|t| raw(channel_id, t)).collect(),
            latest_reply: replies.last().map(|t| (*t).to_owned()),
            truncated: false,
        }
    }

    #[test]
    fn a_check_finds_the_replies_after_slacks_position_that_are_not_the_users_own() {
        let page = thread_page(
            subscribed("11.000001"),
            json!([
                reply("11.000001", "U1"),
                reply("12.000001", "UME"),
                reply("13.000001", "U2"),
                reply("14.000001", "U3"),
            ]),
        );
        let read = read_of(&page);
        assert_eq!(read.parent.ts, "10.000001");
        assert_eq!(read.last_read.as_deref(), Some("11.000001"));
        assert_eq!(read.unread_ts, ["13.000001", "14.000001"]);
        let kept: Vec<_> = read.replies.iter().map(|m| m.ts.as_str()).collect();
        assert_eq!(kept, ["13.000001", "14.000001"]);
        assert_eq!(read.latest_reply.as_deref(), Some("14.000001"));
        assert!(!read.truncated);
    }

    #[test]
    fn a_thread_is_read_as_having_no_unread_reply_unless_slack_says_subscribed_with_a_valid_position(
    ) {
        let replies = json!([reply("13.000001", "U2")]);
        for parent in [
            // Nothing documented at all, as `conversations.history` gives.
            head(json!({})),
            head(json!({"subscribed": false, "last_read": "11.000001"})),
            head(json!({"subscribed": true})),
            head(json!({"subscribed": true, "last_read": "nope"})),
            head(json!({"last_read": "11.000001"})),
        ] {
            let read = read_of(&thread_page(parent, replies.clone()));
            assert_eq!(read.last_read, None);
            assert!(read.unread_ts.is_empty());
            assert!(read.replies.is_empty());
            assert_eq!(thread_unread(&read, None), None);
        }
    }

    #[test]
    fn a_check_of_a_thread_without_its_own_message_finds_nothing() {
        let page = json!({"messages": [reply("13.000001", "U2")]});
        assert_eq!(
            thread_read_of(&page, "T1", &channel("C1"), "10.000001", "UME"),
            None
        );
    }

    #[test]
    fn a_reply_also_sent_to_the_channel_is_the_channels_message_and_a_join_is_no_reply() {
        let mut broadcast = reply("13.000001", "U2");
        broadcast["subtype"] = json!("thread_broadcast");
        let mut joined = reply("14.000001", "U2");
        joined["subtype"] = json!("channel_join");
        let read = read_of(&thread_page(
            subscribed("11.000001"),
            json!([broadcast, joined, reply("15.000001", "U3")]),
        ));
        assert_eq!(read.unread_ts, ["15.000001"]);
    }

    #[test]
    fn a_post_with_only_blocks_or_attachments_is_listed_and_one_with_nothing_is_not() {
        let base =
            json!({"type": "message", "subtype": "bot_message", "ts": "1.000001", "text": ""});
        assert!(!is_listed(&base));
        let mut blocks = base.clone();
        blocks["blocks"] = json!([{"type": "section"}]);
        assert!(is_listed(&blocks));
        let mut attachments = base.clone();
        attachments["attachments"] = json!([{"title": "a"}]);
        assert!(is_listed(&attachments));
        let mut empty = base;
        empty["blocks"] = json!([]);
        empty["attachments"] = json!([]);
        assert!(!is_listed(&empty));
    }

    #[test]
    fn only_the_newest_replies_are_kept_to_draw_and_all_of_them_counted() {
        let many: Vec<Value> = (0..30)
            .map(|i| reply(&format!("{}.000001", 20 + i), "U2"))
            .collect();
        let read = read_of(&thread_page(subscribed("11.000001"), json!(many)));
        assert_eq!(read.unread_ts.len(), 30);
        assert_eq!(read.replies.len(), UNREPLIED_MAX);
        assert_eq!(read.replies[0].ts, "30.000001");
        assert_eq!(read.replies[UNREPLIED_MAX - 1].ts, "49.000001");
        let found = thread_unread(&read, None).unwrap();
        assert_eq!(found.count, 30);
        assert_eq!(found.replies.len(), UNREPLIED_MAX);
        assert_eq!(found.newest, "49.000001");
    }

    #[test]
    fn the_position_is_the_later_of_slacks_and_the_local_one_compared_as_numbers() {
        let read = read_of(&thread_page(
            subscribed("9.000001"),
            json!([reply("9.500000", "U1"), reply("10.000002", "U2")]),
        ));
        assert_eq!(thread_unread(&read, None).unwrap().count, 2);
        // "9.9" is later than "10.000002" only as text.
        let seen = thread_unread(&read, Some("9.900000")).unwrap();
        assert_eq!(seen.count, 1);
        assert_eq!(seen.replies.len(), 1);
        assert_eq!(seen.replies[0].ts, "10.000002");
        assert_eq!(thread_unread(&read, Some("10.000002")), None);
        let read = read_of(&thread_page(
            subscribed("10.000001"),
            json!([reply("9.500000", "U1"), reply("10.000002", "U2")]),
        ));
        assert_eq!(thread_unread(&read, Some("9.000001")).unwrap().count, 1);
    }

    #[test]
    fn a_thread_longer_than_the_page_has_replies_that_cannot_be_counted_while_its_newest_is_after_the_position(
    ) {
        let mut page = thread_page(subscribed("11.000001"), json!([reply("12.000001", "U2")]));
        page["has_more"] = json!(true);
        let read = read_of(&page);
        assert!(read.truncated);
        let found = thread_unread(&read, None).unwrap();
        assert!(found.uncounted);
        assert_eq!(found.count, 0);
        assert_eq!(found.share(), 1);
        assert_eq!(found.newest, "14.000001");
        assert_eq!(found.replies.len(), 1);
        assert_eq!(thread_unread(&read, Some("14.000001")), None);
    }

    #[test]
    fn the_unread_replies_of_a_row_carry_the_share_of_the_badge() {
        let cache = TimelineCache::default();
        let counted = read_of(&thread_page(
            subscribed("9.000001"),
            json!([reply("10.000002", "U1"), reply("11.000002", "U2")]),
        ));
        let counted = thread_unread(&counted, None).unwrap();
        assert_eq!(unread_replies_of(&cache, &counted, None).share, 2);
        let mut page = thread_page(subscribed("11.000001"), json!([reply("12.000001", "U2")]));
        page["has_more"] = json!(true);
        let uncounted = thread_unread(&read_of(&page), None).unwrap();
        assert_eq!(unread_replies_of(&cache, &uncounted, None).share, 1);
    }

    fn candidate(
        ts: &str,
        count: u32,
        last: Option<u32>,
        checked: Option<Instant>,
        unread: bool,
    ) -> ThreadCandidate {
        ThreadCandidate {
            key: key("T1", "C1", ts),
            reply_count: count,
            last_count: last,
            checked,
            has_unread: unread,
        }
    }

    #[test]
    fn the_checks_go_to_the_threads_never_checked_then_the_changed_then_the_unread_then_the_rest() {
        // `early` is two hours before `now`: a thread with nothing new is checked again only after `THREAD_RECHECK`.
        let early = Instant::now();
        let now = early + Duration::from_secs(7200);
        let list = [
            candidate("1.1", 1, Some(1), Some(early), false),
            candidate("2.1", 1, Some(1), Some(now), true),
            candidate("3.1", 1, Some(1), Some(early), true),
            candidate("4.1", 2, Some(1), Some(now), false),
            candidate("5.1", 2, None, Some(early), false),
            candidate("6.1", 1, None, None, false),
            candidate("7.1", 1, Some(1), Some(now), false),
            candidate("8.1", 1, None, None, false),
        ];
        let order = |budget| -> Vec<String> {
            choose_thread_checks(&list, budget, now)
                .into_iter()
                .map(|(k, _)| k.2)
                .collect()
        };
        assert_eq!(order(20), ["6.1", "8.1", "5.1", "4.1", "3.1", "2.1", "1.1"]);
        assert_eq!(order(3), ["6.1", "8.1", "5.1"]);
        assert!(order(0).is_empty());
        assert_eq!(choose_thread_checks(&list[3..4], 1, now)[0].1, 2);
    }

    #[test]
    fn a_thread_with_nothing_new_is_checked_again_only_after_the_recheck_time() {
        let checked = Instant::now();
        let list = [candidate("1.1", 1, Some(1), Some(checked), false)];
        let at = |after: Duration| choose_thread_checks(&list, 20, checked + after).len();
        assert_eq!(at(THREAD_RECHECK - Duration::from_secs(1)), 0);
        assert_eq!(at(THREAD_RECHECK), 1);
        let busy = [
            candidate("2.1", 2, Some(1), Some(checked), false),
            candidate("3.1", 1, Some(1), Some(checked), true),
        ];
        assert_eq!(choose_thread_checks(&busy, 20, checked).len(), 2);
    }

    fn channels_of_t1(ids: &[&str]) -> ChannelCache {
        Mutex::new(HashMap::from([(
            "T1".to_owned(),
            (
                Some(Instant::now()),
                ids.iter().map(|c| channel(c)).collect(),
            ),
        )]))
    }

    fn threads_with(entries: Vec<ThreadRead>) -> TimelineCache {
        let cache = TimelineCache::default();
        for read in entries {
            let k = (
                read.parent.team_id.clone(),
                read.parent.channel.clone(),
                read.parent.ts.clone(),
            );
            cache.threads.lock().unwrap().insert(k, entry_of(read));
        }
        cache
    }

    #[test]
    fn the_threads_with_unread_replies_leave_out_watched_hidden_gone_and_seen_ones() {
        let cache = threads_with(vec![
            unread_read("T1", "C1", "10.000001", &["20.000001"]),
            unread_read("T1", "C2", "11.000001", &["21.000001"]),
            unread_read("T1", "C3", "12.000001", &["22.000001"]),
            unread_read("T1", "C4", "13.000001", &["23.000001"]),
            unread_read("T1", "C5", "14.000001", &["24.000001"]),
            unread_read("T2", "C1", "15.000001", &["25.000001"]),
        ]);
        let channels = channels_of_t1(&["C1", "C2", "C3", "C5"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let found = unread_threads(
            &cache,
            &channels,
            &workspaces,
            &[hidden("T1", "C3")],
            &[watched("T1", "C2", "11.000001", "11.000001")],
            &[watched("T1", "C5", "14.000001", "24.000001")],
        );
        let keys: Vec<_> = found.iter().map(|t| t.key.1.as_str()).collect();
        assert_eq!(keys, ["C1"]);
        assert_eq!(found[0].unread.newest, "20.000001");
    }

    #[test]
    fn a_row_is_sorted_by_the_newest_of_its_own_unread_message_and_its_unread_replies() {
        let cache = threads_with(vec![
            unread_read("T1", "C1", "10.000001", &["40.000001"]),
            unread_read("T1", "C2", "5.000001", &["25.000001"]),
        ]);
        let channels = channels_of_t1(&["C1", "C2", "C3"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let threads = unread_threads(&cache, &channels, &workspaces, &[], &[], &[]);
        let mut parent = raw("C1", "10.000001");
        parent.reply_count = 9;
        let all = newest_first(vec![parent, raw("C3", "30.000001"), raw("C3", "20.000001")]);
        cache.put_last_read("T1", "C1", "9.000001");
        cache.put_last_read("T1", "C2", "9.000001");
        cache.put_last_read("T1", "C3", "9.000001");
        let picked = pick_timeline(&cache, all, &[], threads);
        let order: Vec<_> = picked
            .top
            .iter()
            .map(|r| (r.raw.channel.as_str(), r.raw.ts.as_str(), r.unread))
            .collect();
        assert_eq!(
            order,
            [
                ("C1", "10.000001", true),
                ("C3", "30.000001", true),
                ("C2", "5.000001", false),
                ("C3", "20.000001", true),
            ]
        );
        assert_eq!(picked.top[0].raw.reply_count, 9);
        assert_eq!(picked.top[2].raw.reply_count, 1);
        assert_eq!(picked.unread_total, 3 + 2);
        let threads_of = |channel: &str| {
            picked
                .channels
                .iter()
                .find(|c| c.channel == channel)
                .map_or(0, |c| c.threads.len())
        };
        assert_eq!(
            (threads_of("C1"), threads_of("C2"), threads_of("C3")),
            (1, 1, 0)
        );
    }

    #[test]
    fn the_unread_section_lists_ten_rows_at_most_for_each_channel_with_the_threads_in_it() {
        let cache = threads_with(vec![unread_read("T1", "C1", "1.000001", &["99.000001"])]);
        let channels = channels_of_t1(&["C1", "C2"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let threads = unread_threads(&cache, &channels, &workspaces, &[], &[], &[]);
        cache.put_last_read("T1", "C2", "1.000000");
        let all = newest_first(
            (0..25)
                .map(|i| raw("C2", &format!("{}.000001", 10 + i)))
                .collect(),
        );
        let picked = pick_timeline(&cache, all, &[], threads);
        assert_eq!(picked.top.len(), 1 + UNREAD_PER_CHANNEL);
        assert_eq!(picked.top[0].raw.channel, "C1");
        assert_eq!(picked.top[1].raw.ts, "34.000001");
        assert_eq!(picked.top[10].raw.ts, "25.000001");
        assert_eq!(picked.unread_total, 26);
    }

    #[test]
    fn an_uncounted_thread_counts_one_on_the_badge() {
        let mut read = unread_read("T1", "C1", "10.000001", &["20.000001"]);
        read.truncated = true;
        read.latest_reply = Some("90.000001".into());
        let cache = threads_with(vec![read]);
        let channels = channels_of_t1(&["C1"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let threads = unread_threads(&cache, &channels, &workspaces, &[], &[], &[]);
        let picked = pick_timeline(&cache, Vec::new(), &[], threads);
        assert_eq!(picked.unread_total, 1);
    }

    #[test]
    fn a_list_made_from_the_cache_has_the_unread_replies_and_a_watched_row_has_none() {
        let mut read = unread_read("T1", "C1", "10.000001", &["20.000001", "21.000001"]);
        read.replies[0].user = Some("U2".into());
        read.replies[0].source = Arc::new(json!({"text": "*bold* <@U3>", "user": "U2"}));
        let cache = threads_with(vec![
            read,
            unread_read("T1", "C1", "11.000001", &["22.000001"]),
        ]);
        cache.put_user(
            "T1",
            "U2",
            Some(SlackUser {
                name: "Bob".into(),
                icon_url: None,
            }),
        );
        cache.put_user(
            "T1",
            "U3",
            Some(SlackUser {
                name: "Carol".into(),
                icon_url: None,
            }),
        );
        let channels = channels_of_t1(&["C1"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let list = [watched("T1", "C1", "11.000001", "11.000001")];
        let out = cached_timeline(&cache, &channels, &workspaces, &[], &list, &[]);
        assert_eq!(out.messages.len(), 1);
        let replies = out.messages[0].unread_replies.as_ref().unwrap();
        assert_eq!((replies.count, replies.uncounted), (2, false));
        assert_eq!(replies.latest_ts, "21.000001");
        assert_eq!(replies.replies.len(), 2);
        assert_eq!(replies.replies[0].name, "Bob");
        assert_eq!(replies.replies[0].ts, "20.000001");
        let spans = serde_json::to_value(&replies.replies[0].rich).unwrap();
        assert_eq!(spans[0]["spans"][0]["text"], "bold");
        assert_eq!(spans[0]["spans"][0]["bold"], true);
        assert_eq!(spans[0]["spans"][1]["text"], " ");
        assert_eq!(spans[0]["spans"][2]["text"], "@Carol");
        assert_eq!(
            spans[0]["spans"][2]["link"],
            "https://one.slack.com/team/U3"
        );
        assert_eq!(out.unread_channels[0].threads.len(), 1);
        assert_eq!(out.unread_total, 2);
        assert!(out.watched.iter().all(|m| m.unread_replies.is_none()));
        let seen = [watched("T1", "C1", "10.000001", "21.000001")];
        let out = cached_timeline(&cache, &channels, &workspaces, &[], &list, &seen);
        assert!(out.messages.is_empty());
        assert_eq!(out.unread_total, 0);
        assert!(out.unread_channels.is_empty());
        let out = cached_timeline(
            &cache,
            &channels,
            &workspaces,
            &[hidden("T1", "C1")],
            &[],
            &[],
        );
        assert!(out.messages.is_empty());
        assert_eq!(out.unread_total, 0);
    }

    #[test]
    fn the_candidates_are_the_held_parents_and_the_threads_with_unread_replies_never_a_watched_one()
    {
        let cache = threads_with(vec![
            unread_read("T1", "C1", "5.000001", &["25.000001"]),
            unread_read("T1", "C1", "6.000001", &[]),
        ]);
        let channels = channels_of_t1(&["C1"]);
        let workspaces = vec![workspace("T1", "https://one.slack.com/")];
        let threads = unread_threads(&cache, &channels, &workspaces, &[], &[], &[]);
        let mut parent = raw("C1", "10.000001");
        parent.reply_count = 2;
        let mut watched_parent = raw("C1", "11.000001");
        watched_parent.reply_count = 1;
        let mut broadcast = raw("C1", "12.000001");
        broadcast.thread_ts = Some("10.000001".into());
        broadcast.reply_count = 1;
        let lonely = raw("C1", "13.000001");
        let held = [parent, watched_parent, broadcast, lonely];
        let list = [watched("T1", "C1", "11.000001", "11.000001")];
        let found = thread_candidates(&cache, &held, &threads, &list);
        let keys: Vec<_> = found
            .iter()
            .map(|c| {
                (
                    c.key.2.as_str(),
                    c.reply_count,
                    c.checked.is_some(),
                    c.has_unread,
                )
            })
            .collect();
        assert_eq!(
            keys,
            [("10.000001", 2, false, false), ("5.000001", 1, true, true)]
        );
        assert_eq!(never_checked_threads(&found), 1);
        cache.prune_threads(&found.iter().map(|c| c.key.clone()).collect::<Vec<_>>());
        assert!(cache.thread_entry(&key("T1", "C1", "6.000001")).is_none());
        assert!(cache.thread_entry(&key("T1", "C1", "5.000001")).is_some());
    }

    #[test]
    fn a_failed_check_keeps_what_was_found_and_an_unreadable_thread_drops_it() {
        let cache = TimelineCache::default();
        let k = key("T1", "C1", "10.000001");
        cache.record_thread_failure(k.clone());
        let entry = cache.thread_entry(&k).unwrap();
        assert_eq!((entry.reply_count, entry.read.is_none()), (None, true));
        let read = unread_read("T1", "C1", "10.000001", &["20.000001"]);
        cache.record_thread(k.clone(), 1, Some(read.clone()));
        cache.record_thread_failure(k.clone());
        let entry = cache.thread_entry(&k).unwrap();
        assert_eq!(entry.reply_count, Some(1));
        assert_eq!(entry.read.as_ref(), Some(&read));
        cache.record_thread(k.clone(), 1, None);
        assert!(cache.thread_entry(&k).unwrap().read.is_none());
        cache.forget("T1");
        assert!(cache.thread_entry(&k).is_none());
    }

    #[test]
    fn the_seen_position_moves_forward_only_adds_a_new_thread_and_keeps_the_newest_500() {
        let k = key("T1", "C1", "10.000001");
        let (list, moved) = with_thread_seen(Vec::new(), &[(k.clone(), "12.000001".to_owned())]);
        assert!(moved);
        assert_eq!(list, [watched("T1", "C1", "10.000001", "12.000001")]);
        let (list, moved) = with_thread_seen(list, &[(k.clone(), "9.900000".to_owned())]);
        assert!(!moved);
        assert_eq!(list[0].seen_ts, "12.000001");
        let (list, moved) = with_thread_seen(list, &[(k.clone(), "12.000001".to_owned())]);
        assert!(!moved);
        let (list, moved) = with_thread_seen(list, &[(k, "100.000001".to_owned())]);
        assert!(moved);
        assert_eq!(list[0].seen_ts, "100.000001");
        let many: Vec<Watched> = (0..THREAD_SEEN_MAX)
            .map(|i| {
                watched(
                    "T1",
                    "C1",
                    &format!("{i}.000001"),
                    &format!("{}.000001", 1000 + i),
                )
            })
            .collect();
        let (list, moved) = with_thread_seen(
            many,
            &[(key("T1", "C2", "1.000001"), "5000.000001".to_owned())],
        );
        assert!(moved);
        assert_eq!(list.len(), THREAD_SEEN_MAX);
        assert_eq!(list[0].seen_ts, "5000.000001");
        assert!(!list.iter().any(|s| s.seen_ts == "1000.000001"));
        assert!(list.iter().any(|s| s.seen_ts == "1001.000001"));
    }

    #[test]
    fn the_seen_file_keeps_valid_entries_once_and_counts_the_others_as_not_there() {
        let dir = temp_dir("thread-seen");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(THREAD_SEEN_FILE),
            r#"{"seen":[
                {"teamId":"T1","channel":"C1","ts":"10.1","seenTs":"12.1"},
                {"teamId":"T1","channel":"C1","ts":"10.1","seenTs":"99.9"},
                {"teamId":"T1","channel":"c1","ts":"11.1","seenTs":"11.1"},
                {"teamId":"T1","channel":"C1","ts":"bad","seenTs":"11.1"},
                {"teamId":"bad id","channel":"C1","ts":"11.1","seenTs":"11.1"},
                {"teamId":"T1","channel":"C2","ts":"13.1","seenTs":"nope"}
            ]}"#,
        )
        .unwrap();
        let list = clean_seen(load_list(&dir, THREAD_SEEN_FILE, THREAD_SEEN_KEY).unwrap());
        assert_eq!(list, [watched("T1", "C1", "10.1", "12.1")]);
        let moves = vec![
            (key("T1", "C1", "10.1"), "20.1".to_owned()),
            (key("T2", "C1", "10.1"), "20.1".to_owned()),
        ];
        std::fs::write(dir.join(WORKSPACES_FILE), r#"{"workspaces":[]}"#).unwrap();
        save_list(
            &dir,
            WORKSPACES_FILE,
            WORKSPACES_KEY,
            &[workspace("T1", "https://one.slack.com/")],
        )
        .unwrap();
        assert!(save_seen_moves(&dir, moves.clone()).unwrap());
        assert!(!save_seen_moves(&dir, moves).unwrap());
        let saved: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(THREAD_SEEN_FILE)).unwrap())
                .unwrap();
        assert_eq!(
            saved["seen"],
            json!([{"teamId": "T1", "channel": "C1", "ts": "10.1", "seenTs": "20.1"}])
        );
        std::fs::write(dir.join(THREAD_SEEN_FILE), "{not json").unwrap();
        assert!(save_seen_moves(&dir, vec![(key("T1", "C1", "10.1"), "30.1".to_owned())]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn broadcast_reply(extra: Value) -> Value {
        let mut m = json!({"type": "message", "subtype": "thread_broadcast", "ts": "13.000001", "thread_ts": "9.000001", "user": "U1", "text": "done"});
        for (k, v) in extra.as_object().unwrap() {
            m[k] = v.clone();
        }
        m
    }

    fn parent_of(m: &Value, page: &[Value]) -> Option<Option<String>> {
        broadcast_of(m, page).map(|b| b.parent_text)
    }

    #[test]
    fn a_broadcast_reply_takes_its_parents_text_from_its_root() {
        let m =
            broadcast_reply(json!({"root": {"ts": "9.000001", "text": "<!here> release *now*"}}));
        let page = [
            m.clone(),
            json!({"type": "message", "ts": "9.000001", "text": "from the page"}),
        ];
        assert_eq!(
            parent_of(&m, &page),
            Some(Some("<!here> release *now*".to_owned()))
        );
    }

    #[test]
    fn a_broadcast_reply_without_a_root_takes_its_parents_text_from_the_page() {
        let m = broadcast_reply(json!({}));
        let page = [
            m.clone(),
            json!({"type": "message", "ts": "10.000001", "text": "other"}),
            json!({"type": "message", "ts": "9.000001", "text": "from the page"}),
        ];
        assert_eq!(parent_of(&m, &page), Some(Some("from the page".to_owned())));
        let blank = broadcast_reply(json!({"root": {"ts": "9.000001", "text": "  "}}));
        assert_eq!(
            parent_of(&blank, &page),
            Some(Some("from the page".to_owned()))
        );
    }

    #[test]
    fn a_broadcast_reply_with_no_parent_text_anywhere_is_still_a_broadcast() {
        let m = broadcast_reply(json!({}));
        assert_eq!(parent_of(&m, std::slice::from_ref(&m)), Some(None));
        let blank_parent = [
            m.clone(),
            json!({"type": "message", "ts": "9.000001", "text": " ", "files": [{"id": "F1"}]}),
        ];
        assert_eq!(parent_of(&m, &blank_parent), Some(None));
    }

    #[test]
    fn the_people_who_replied_are_the_first_five_valid_ids_once_each() {
        let ids = |v: Value| reply_users_of(&json!({ "reply_users": v }));
        assert_eq!(ids(json!(["U1", "U2"])), ["U1", "U2"]);
        assert_eq!(
            ids(json!([
                "U1", "U1", "bad id", 7, "U2", "U3", "U4", "U5", "U6", "U7"
            ])),
            ["U1", "U2", "U3", "U4", "U5"]
        );
        assert_eq!(ids(json!([])), Vec::<String>::new());
        // `conversations.history` may leave the field out, or give something else.
        assert!(reply_users_of(&json!({"ts": "1.1"})).is_empty());
        assert!(ids(json!("U1")).is_empty());
    }

    #[test]
    fn a_thread_parent_keeps_who_replied_and_its_newest_reply() {
        let channel = channel("C1");
        let parent = json!({
            "ts": "10.000001", "thread_ts": "10.000001", "user": "U1", "text": "p",
            "reply_count": 2, "reply_users": ["U2", "U3"], "latest_reply": "15.000001",
        });
        let raw = raw_from("T1", &channel, &parent).unwrap();
        assert_eq!(raw.reply_users, ["U2", "U3"]);
        assert_eq!(raw.latest_reply.as_deref(), Some("15.000001"));
        let plain = json!({"ts": "10.000001", "user": "U1", "text": "p", "reply_count": 2, "latest_reply": "soon"});
        let raw = raw_from("T1", &channel, &plain).unwrap();
        assert!(raw.reply_users.is_empty());
        assert_eq!(raw.latest_reply, None);
    }

    #[test]
    fn a_row_names_the_repliers_the_cache_knows_and_leaves_the_others_out() {
        let cache = TimelineCache::default();
        let named = |name: &str, icon: Option<&str>| SlackUser {
            name: name.into(),
            icon_url: icon.map(str::to_owned),
        };
        cache.put_user(
            "T1",
            "U2",
            Some(named("Bob", Some("https://avatars.slack-edge.com/b.png"))),
        );
        cache.put_user("T1", "U3", None);
        cache.put_user("T1", "U4", Some(named("Cy", None)));
        let mut parent = raw("C1", "10.000001");
        parent.reply_count = 3;
        parent.reply_users = vec!["U2".into(), "U3".into(), "U4".into(), "U5".into()];
        parent.latest_reply = Some("15.000001".into());
        let row = message_of(
            &cache,
            &[workspace("T1", "https://x.slack.com/")],
            &parent,
            true,
        )
        .unwrap();
        assert_eq!(
            row.repliers,
            [
                Replier {
                    name: "Bob".into(),
                    icon_url: Some("https://avatars.slack-edge.com/b.png".into())
                },
                Replier {
                    name: "Cy".into(),
                    icon_url: None
                },
            ]
        );
        assert_eq!(row.latest_reply.as_deref(), Some("15.000001"));
        let alone = message_of(
            &cache,
            &[workspace("T1", "https://x.slack.com/")],
            &raw("C1", "11.000001"),
            true,
        )
        .unwrap();
        assert!(alone.repliers.is_empty() && alone.latest_reply.is_none());
    }

    #[test]
    fn only_a_thread_broadcast_with_another_thread_is_a_broadcast() {
        let plain =
            json!({"type": "message", "ts": "13.000001", "thread_ts": "9.000001", "text": "x"});
        assert_eq!(broadcast_of(&plain, std::slice::from_ref(&plain)), None);
        let own = broadcast_reply(json!({"thread_ts": "13.000001"}));
        assert_eq!(broadcast_of(&own, &[]), None);
        let none = broadcast_reply(json!({"thread_ts": null}));
        assert_eq!(broadcast_of(&none, &[]), None);
        let bad = broadcast_reply(json!({"thread_ts": "x"}));
        assert_eq!(broadcast_of(&bad, &[]), None);
    }

    #[test]
    fn a_history_row_carries_the_parent_of_a_broadcast_and_a_list_row_carries_none() {
        let m = broadcast_reply(json!({}));
        let parent = json!({"type": "message", "ts": "9.000001", "user": "U2", "text": "start"});
        let reply = json!({"ok": true, "messages": [m.clone(), parent]});
        let rows = history_rows(&reply, "T1", &channel("C1"));
        assert_eq!(rows[0].broadcast, None);
        assert_eq!(
            rows[1].broadcast,
            Some(Broadcast {
                parent_text: Some("start".to_owned())
            })
        );
        assert_eq!(raw_of("T1", &channel("C1"), &m).unwrap().broadcast, None);
    }

    #[test]
    fn a_broadcast_row_draws_the_start_of_its_parent_as_one_line_of_plain_text() {
        let w = workspace("T1", "https://one.slack.com/");
        let name_of = |id: &str| (id == "U7").then(|| "Grace".to_owned());
        let row_of = |b: Option<Broadcast>| {
            let mut raw = raw_from("T1", &channel("C1"), &broadcast_reply(json!({}))).unwrap();
            raw.broadcast = b;
            timeline_message(&raw, &w, None, &name_of, false).thread_reply
        };
        let parent = |text: &str| {
            Some(Broadcast {
                parent_text: Some(text.to_owned()),
            })
        };
        assert_eq!(
            row_of(parent("<@U7> &lt;go&gt; :tada:\n\n  ship it")),
            Some(ThreadReply {
                parent: Some("@Grace <go> 🎉 ship it".to_owned())
            })
        );
        assert_eq!(
            row_of(Some(Broadcast { parent_text: None })),
            Some(ThreadReply { parent: None })
        );
        assert_eq!(row_of(parent("<>")), Some(ThreadReply { parent: None }));
        assert_eq!(row_of(None), None);
    }

    #[test]
    fn a_row_of_the_list_draws_what_the_thread_draws_with_its_styles_blocks_and_attachments() {
        let m = json!({
            "type": "message", "ts": "10.000001", "text": "*Success!* fallback", "username": "ci",
            "blocks": [
                {"type": "section", "text": {"type": "mrkdwn", "text": "*Success!*"}, "fields": [{"type": "mrkdwn", "text": "*Project:* <@U7>"}, {"type": "mrkdwn", "text": "*Job:* deploy"}]},
                {"type": "actions", "elements": [{"type": "button", "text": {"type": "plain_text", "text": "View Job"}, "url": "https://example.com/job"}]},
            ],
            "attachments": [{"color": "good", "text": "done", "footer": "<@U8>"}],
        });
        let raw = raw_from("T1", &channel("C1"), &m).unwrap();
        let name_of = |id: &str| (id == "U7").then(|| "Grace".to_owned());
        let w = workspace("T1", "https://one.slack.com/");
        let row = timeline_message(&raw, &w, None, &name_of, true);
        let thread = thread_message(
            &raw.source,
            None,
            &name_of,
            Some("https://one.slack.com/"),
            &EmojiList::new(),
            None,
            &|_, _| String::new(),
            false,
        );
        assert_eq!(row.blocks, thread.blocks);
        assert!(!row.blocks.is_empty());
        assert_eq!(row.attachments, thread.attachments);
        assert_eq!(row.attachments.len(), 1);
        assert!(!row.show_text);
        assert_eq!(row.rich, thread.rich);
        assert_eq!(row.text, "*Success!* fallback");
        assert_eq!(row.unread_replies, None);
        let mut people = people_of(&raw);
        people.sort();
        assert_eq!(people, ["U7", "U8"]);
    }

    #[test]
    fn a_message_with_a_part_that_works_only_in_slack_links_to_itself_there() {
        let w = workspace("T1", "https://one.slack.com/");
        let link = |ts: &str, parent: Option<&str>| permalink(&w.url, "C1", ts, parent);
        let m = |ts: &str, parent: Option<&str>, button: bool| {
            let element = if button {
                json!({"type": "button", "text": {"type": "plain_text", "text": "Resolve"}})
            } else {
                json!({"type": "button", "text": {"type": "plain_text", "text": "Open"}, "url": "https://a.example/o"})
            };
            let mut m = json!({"type": "message", "ts": ts, "text": "t", "username": "bot", "blocks": [{"type": "actions", "elements": [element]}]});
            if let Some(parent) = parent {
                m["thread_ts"] = json!(parent);
            }
            m
        };
        for (ts, parent) in [("10.000001", None), ("11.000001", Some("10.000001"))] {
            let raw = raw_from("T1", &channel("C1"), &m(ts, parent, true)).unwrap();
            let expected = Some(link(ts, parent));
            assert_eq!(
                timeline_message(&raw, &w, None, &|_| None, false).slack_link,
                expected
            );
            assert_eq!(
                timeline_reply(&raw, None, &|_| None, Some("https://one.slack.com/")).slack_link,
                expected
            );
            let thread = |m: &Value| {
                thread_message(
                    m,
                    None,
                    &|_| None,
                    None,
                    &EmojiList::new(),
                    None,
                    &|ts, parent| link(ts, parent),
                    false,
                )
            };
            assert_eq!(thread(&m(ts, parent, true)).slack_link, expected);
            assert_eq!(thread(&m(ts, parent, false)).slack_link, None);
        }
        let own = m("10.000001", Some("10.000001"), true);
        let thread = thread_message(
            &own,
            None,
            &|_| None,
            None,
            &EmojiList::new(),
            None,
            &|ts, parent| link(ts, parent),
            false,
        );
        assert_eq!(thread.slack_link, Some(link("10.000001", None)));
        let raw = raw_from("T1", &channel("C1"), &m("10.000001", None, false)).unwrap();
        assert_eq!(
            timeline_message(&raw, &w, None, &|_| None, false).slack_link,
            None
        );
    }

    #[test]
    fn a_mention_of_a_user_is_a_link_only_in_a_workspace_of_slack() {
        use crate::slack_mrkdwn::RichBlock;
        let m = json!({"type": "message", "ts": "10.000001", "user": "U1", "text": "hi <@U2>"});
        let raw = raw_from("T1", &channel("C1"), &m).unwrap();
        let links = |rich: &Rich| -> Vec<Option<String>> {
            let RichBlock::Paragraph { spans } = &rich[0] else {
                panic!("a paragraph")
            };
            spans.iter().map(|s| s.link.clone()).collect()
        };
        let profile = Some("https://one.slack.com/team/U2".to_owned());
        let w = workspace("T1", "https://one.slack.com/");
        let row = timeline_message(&raw, &w, None, &|_| None, false);
        assert_eq!(links(&row.rich), [None, profile.clone()]);
        assert_eq!(row.text, "hi @不明");
        let reply = timeline_reply(&raw, None, &|_| None, row.workspace_url.as_deref());
        assert_eq!(links(&reply.rich), [None, profile.clone()]);
        let thread = thread_message(
            &m,
            None,
            &|_| None,
            workspace_base(&w.url).as_deref(),
            &EmojiList::new(),
            None,
            &|_, _| String::new(),
            false,
        );
        assert_eq!(links(&thread.rich), [None, profile]);
        assert_eq!(thread.text, "hi @不明");
        for url in [
            "https://evil.example/",
            "http://one.slack.com/",
            "https://slack.com/",
            "https://one.slack.com.evil.example/",
            "https://one.slack.com:8443/",
            "https://user@one.slack.com/",
            "",
        ] {
            assert_eq!(workspace_base(url), None, "{url}");
            let row = timeline_message(&raw, &workspace("T1", url), None, &|_| None, false);
            assert_eq!(links(&row.rich), [None], "{url}");
        }
        assert_eq!(
            workspace_base("https://one.slack.com/x?y").as_deref(),
            Some("https://one.slack.com/")
        );
    }

    #[test]
    fn a_persons_post_in_a_row_keeps_its_text_read_for_styles_and_a_row_of_a_message_not_read_draws_nothing(
    ) {
        let m = json!({
            "type": "message", "ts": "10.000001", "user": "U1", "text": "*bold* <@U2> `code`",
            "blocks": [{"type": "rich_text", "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "ignored"}]}]}],
        });
        let raw = raw_from("T1", &channel("C1"), &m).unwrap();
        let w = workspace("T1", "https://one.slack.com/");
        let row = timeline_message(&raw, &w, None, &|_| None, false);
        assert!(row.blocks.is_empty());
        assert!(row.show_text);
        assert!(
            matches!(&row.rich[0], crate::slack_mrkdwn::RichBlock::Paragraph { spans } if spans[0].bold && spans[0].text == "bold")
        );
        let mut people = people_of(&raw);
        people.sort();
        assert_eq!(people, ["U1", "U2"]);
        assert!(Arc::ptr_eq(&raw.clone().source, &raw.source));
        let w2 = watched("T1", "C1", "10.000001", "10.000001");
        let placeholder = watch_row(&w2, None, "g", &[], |_| false).raw;
        let row = timeline_message(&placeholder, &w, None, &|_| None, false);
        assert!(row.blocks.is_empty() && row.attachments.is_empty() && row.rich.is_empty());
    }

    #[test]
    fn a_channels_history_is_oldest_first_with_only_the_listed_messages_once_each() {
        let post =
            |ts: &str, text: &str| json!({"type": "message", "ts": ts, "user": "U1", "text": text});
        let mut joined = post("12.000001", "joined");
        joined["subtype"] = json!("channel_join");
        let mut broadcast = post("13.000001", "also in the channel");
        broadcast["subtype"] = json!("thread_broadcast");
        broadcast["thread_ts"] = json!("9.000001");
        let reply = json!({"ok": true, "messages": [
            broadcast,
            post("11.000001", "b"),
            joined,
            post("11.000001", "b"),
            post("9.000001", "a"),
            post("10.000001", "   "),
        ]});
        let rows = history_rows(&reply, "T1", &channel("C1"));
        let seen: Vec<(&str, &str)> = rows
            .iter()
            .map(|r| (r.ts.as_str(), r.text.as_str()))
            .collect();
        assert_eq!(
            seen,
            [
                ("9.000001", "a"),
                ("11.000001", "b"),
                ("13.000001", "also in the channel")
            ]
        );
        assert_eq!(rows[2].thread_ts.as_deref(), Some("9.000001"));
        assert_eq!(rows[0].channel_name, "name C1");
        assert!(history_rows(&json!({"ok": true}), "T1", &channel("C1")).is_empty());
    }

    #[test]
    fn reactions_are_read_as_emoji_and_count_in_slacks_order() {
        let reaction = |emoji: &str, count: u32, name: &str, mine: bool| Reaction {
            emoji: emoji.to_owned(),
            count,
            name: name.to_owned(),
            image: None,
            mine,
        };
        let m = json!({"type": "message", "ts": "1.000001", "reactions": [
            {"name": "tada", "count": 3, "users": ["U1", "U2", "U3"]},
            {"name": "+1::skin-tone-2", "count": 1, "users": ["U1"]},
            {"name": "partyparrot", "count": 12, "users": ["U1"]},
        ]});
        let want = [
            reaction("🎉", 3, "tada", false),
            reaction("👍🏻", 1, "+1::skin-tone-2", false),
            reaction(":partyparrot:", 12, "partyparrot", false),
        ];
        assert_eq!(reactions_of(&m, &EmojiList::new(), None), want);
        let slim = thread_slim(&m);
        assert_eq!(reactions_of(&slim, &EmojiList::new(), None), want);
    }

    #[test]
    fn a_reaction_is_mine_when_the_own_user_is_among_the_people_who_gave_it() {
        let m = json!({"reactions": [
            {"name": "tada", "count": 3, "users": ["U1", "U2", "U3"]},
            {"name": "eyes", "count": 1, "users": ["U1"]},
            {"name": "fire", "count": 2},
            {"name": "bow", "count": 1, "users": "U2"},
            {"name": "joy", "count": 1, "users": [2, null]},
        ]});
        let mine = |m: &Value, own: Option<&str>| -> Vec<bool> {
            reactions_of(m, &EmojiList::new(), own)
                .iter()
                .map(|r| r.mine)
                .collect()
        };
        assert_eq!(mine(&m, Some("U2")), [true, false, false, false, false]);
        assert_eq!(mine(&m, Some("U1")), [true, true, false, false, false]);
        assert_eq!(mine(&m, Some("U9")), [false; 5]);
        assert_eq!(mine(&m, None), [false; 5]);
        let slim = thread_slim(&m);
        assert_eq!(mine(&slim, Some("U2")), mine(&m, Some("U2")));
        assert_eq!(slim["reactions"][0]["users"], json!(["U1", "U2", "U3"]));
        let json =
            serde_json::to_value(&reactions_of(&m, &EmojiList::new(), Some("U2"))[0]).unwrap();
        assert_eq!(json["mine"], true);
        assert!(json.get("users").is_none());
    }

    #[test]
    fn a_message_without_usable_reactions_has_none() {
        let none = EmojiList::new();
        assert!(reactions_of(&json!({"ts": "1.000001"}), &none, None).is_empty());
        assert!(reactions_of(&json!({"reactions": "tada"}), &none, None).is_empty());
        assert!(reactions_of(&json!({"reactions": []}), &none, None).is_empty());
        assert!(thread_slim(&json!({"ts": "1.000001"}))["reactions"].is_null());
        let m = json!({"reactions": [
            {"name": "", "count": 2},
            {"count": 2},
            {"name": "tada"},
            {"name": "fire", "count": 0},
            {"name": "fire", "count": -1},
            {"name": "eyes", "count": 2},
        ]});
        assert_eq!(
            reactions_of(&m, &none, None),
            [Reaction {
                emoji: "👀".to_owned(),
                count: 2,
                name: "eyes".to_owned(),
                image: None,
                mine: false,
            }]
        );
    }

    fn custom(entries: &[(&str, &str)]) -> EmojiList {
        entries
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect()
    }

    #[test]
    fn the_standard_emoji_have_slack_names_once_each_and_no_skin_tone_variant() {
        let list = standard_emoji();
        let emoji = |name: &str| {
            list.iter()
                .find(|e| e.name == name)
                .map(|e| e.emoji.as_str())
        };
        assert_eq!(emoji("tada"), Some("🎉"));
        assert_eq!(emoji("+1"), Some("👍"));
        assert_eq!(emoji("thinking_face"), Some("🤔"));
        assert_eq!(emoji("thinking"), None);
        for (name, e) in slack_emoji::EMOJI {
            assert!(
                list.iter().any(|l| emoji_key(&l.emoji) == emoji_key(e)),
                "{name}"
            );
        }
        assert!(!list.iter().any(|e| e.emoji == "👍🏽" || e.emoji == "👍🏻"));
        assert!(list.iter().all(|e| valid_reaction_name(&e.name)));
        let names: HashSet<_> = list.iter().map(|e| e.name.as_str()).collect();
        let keys: HashSet<_> = list.iter().map(|e| emoji_key(&e.emoji)).collect();
        assert_eq!(names.len(), list.len());
        assert_eq!(keys.len(), list.len());
        assert!(list.len() > 1500);
        let at = |name: &str| list.iter().position(|e| e.name == name).unwrap();
        assert!(at("grinning") < at("tada"));
        assert!(at("tada") < at("flag-jp"));
    }

    #[test]
    fn the_catalog_lists_custom_emoji_by_name_with_their_images_and_no_alias() {
        let list = custom(&[
            ("zebra", "https://emoji.slack-edge.com/T1/zebra/a.png"),
            ("partyparrot", PARROT),
            ("parrot", "alias:partyparrot"),
            ("ok", "alias:white_check_mark"),
            ("other", "https://example.com/other.png"),
            ("Upper", "https://emoji.slack-edge.com/T1/upper/a.png"),
            ("ステキ", "https://emoji.slack-edge.com/T1/sutekina/a.png"),
        ]);
        let catalog = emoji_catalog(&list);
        let got: Vec<(&str, &str)> = catalog
            .custom
            .iter()
            .map(|c| (c.name.as_str(), c.image.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("partyparrot", PARROT),
                ("zebra", "https://emoji.slack-edge.com/T1/zebra/a.png"),
                ("ステキ", "https://emoji.slack-edge.com/T1/sutekina/a.png"),
            ]
        );
        assert_eq!(catalog.standard, standard_emoji());
    }

    #[test]
    fn a_custom_emoji_takes_over_the_standard_name_it_shares() {
        let list = custom(&[("tada", PARROT)]);
        let catalog = emoji_catalog(&list);
        assert_eq!(catalog.custom.len(), 1);
        assert!(!catalog.standard.iter().any(|e| e.name == "tada"));
        assert_eq!(catalog.standard.len() + 1, standard_emoji().len());
        let none = emoji_catalog(&EmojiList::new());
        assert!(none.custom.is_empty());
        assert!(none.standard.iter().any(|e| e.name == "tada"));
    }

    const PARROT: &str = "https://emoji.slack-edge.com/T1/partyparrot/abc.gif";

    #[test]
    fn a_custom_emoji_is_its_image_and_an_alias_is_followed() {
        let list = custom(&[
            ("partyparrot", PARROT),
            ("parrot", "alias:partyparrot"),
            ("parrot2", "alias:parrot"),
            ("ok", "alias:white_check_mark"),
            ("ok2", "alias:ok"),
            ("gone", "alias:no_such_emoji_anywhere"),
            ("spaced", "alias: partyparrot"),
        ]);
        let image = Some(EmojiLook::Image(PARROT.to_owned()));
        assert_eq!(resolve_emoji(&list, "partyparrot"), image);
        assert_eq!(resolve_emoji(&list, "parrot"), image);
        assert_eq!(resolve_emoji(&list, "parrot2"), image);
        assert_eq!(resolve_emoji(&list, "spaced"), image);
        let check = Some(EmojiLook::Standard("✅".to_owned()));
        assert_eq!(resolve_emoji(&list, "ok"), check);
        assert_eq!(resolve_emoji(&list, "ok2"), check);
        assert_eq!(resolve_emoji(&list, "tada"), None);
        assert_eq!(resolve_emoji(&list, "unknown"), None);
        assert_eq!(resolve_emoji(&list, "gone"), None);
    }

    #[test]
    fn an_alias_chain_has_a_limit_and_a_loop_ends() {
        let mut entries = vec![("a0".to_owned(), PARROT.to_owned())];
        for i in 1..=EMOJI_ALIAS_HOPS + 1 {
            entries.push((format!("a{i}"), format!("alias:a{}", i - 1)));
        }
        let list: EmojiList = entries.into_iter().collect();
        let image = Some(EmojiLook::Image(PARROT.to_owned()));
        assert_eq!(resolve_emoji(&list, &format!("a{EMOJI_ALIAS_HOPS}")), image);
        assert_eq!(
            resolve_emoji(&list, &format!("a{}", EMOJI_ALIAS_HOPS + 1)),
            None
        );
        let looped = custom(&[("a", "alias:b"), ("b", "alias:a"), ("me", "alias:me")]);
        assert_eq!(resolve_emoji(&looped, "a"), None);
        assert_eq!(resolve_emoji(&looped, "me"), None);
    }

    #[test]
    fn only_an_https_address_of_an_allowed_host_is_an_image() {
        let list = custom(&[
            ("plain", "http://emoji.slack-edge.com/T1/plain/a.png"),
            ("other", "https://example.com/other.png"),
            ("lookalike", "https://slack-edge.com.example.com/x.png"),
            ("data", "data:image/png;base64,AAAA"),
            ("text", "not a url"),
            ("alias_to_other", "alias:other"),
            ("ok", "https://emoji.slack-edge.com/T1/ok/a.png"),
        ]);
        for name in [
            "plain",
            "other",
            "lookalike",
            "data",
            "text",
            "alias_to_other",
        ] {
            assert_eq!(resolve_emoji(&list, name), None, "{name}");
        }
        assert_eq!(
            resolve_emoji(&list, "ok"),
            Some(EmojiLook::Image(
                "https://emoji.slack-edge.com/T1/ok/a.png".to_owned()
            ))
        );
    }

    #[test]
    fn a_reaction_of_a_custom_emoji_carries_its_name_and_image() {
        let list = custom(&[
            ("partyparrot", PARROT),
            ("parrot", "alias:partyparrot"),
            ("ok", "alias:white_check_mark"),
            ("bad", "http://emoji.slack-edge.com/T1/bad/a.png"),
            ("tada", PARROT),
        ]);
        let m = json!({"reactions": [
            {"name": "partyparrot", "count": 12},
            {"name": "parrot", "count": 2},
            {"name": "ok", "count": 1},
            {"name": "bad", "count": 1},
            {"name": "plain_custom_not_listed", "count": 4},
            {"name": "+1::skin-tone-2", "count": 1},
            {"name": "tada", "count": 3},
        ]});
        let got: Vec<_> = reactions_of(&m, &list, None)
            .into_iter()
            .map(|r| (r.name, r.emoji, r.image, r.count))
            .collect();
        let parrot = Some(PARROT.to_owned());
        let row = |name: &str, emoji: &str, image: Option<String>, count: u32| {
            (name.to_owned(), emoji.to_owned(), image, count)
        };
        assert_eq!(
            got,
            [
                row("partyparrot", ":partyparrot:", parrot.clone(), 12),
                row("parrot", ":parrot:", parrot.clone(), 2),
                row("ok", "✅", None, 1),
                row("bad", ":bad:", None, 1),
                row(
                    "plain_custom_not_listed",
                    ":plain_custom_not_listed:",
                    None,
                    4
                ),
                row("+1::skin-tone-2", "👍🏻", None, 1),
                row("tada", ":tada:", parrot, 3),
            ]
        );
    }

    #[test]
    fn only_a_history_row_and_a_thread_message_carry_the_reactions() {
        let m = json!({
            "type": "message", "ts": "10.000001", "user": "U1", "text": "hi <@U7>",
            "reactions": [
                {"name": "tada", "count": 2, "users": ["U1", "U2"]},
                {"name": "partyparrot", "count": 1, "users": ["U1"]},
            ],
        });
        let raw = raw_from("T1", &channel("C1"), &m).unwrap();
        assert!(raw.source["reactions"][0].get("users").is_none());
        let history =
            history_rows(&json!({"messages": [m.clone()]}), "T1", &channel("C1")).remove(0);
        let name_of = |_: &str| None;
        let w = workspace("T1", "https://one.slack.com/");
        let cache = TimelineCache::default();
        cache.put_emoji("T1", Some(custom(&[("partyparrot", PARROT)])));
        cache.put_own_user("T1", "U2");
        let want = [
            Reaction {
                emoji: "🎉".to_owned(),
                count: 2,
                name: "tada".to_owned(),
                image: None,
                mine: true,
            },
            Reaction {
                emoji: ":partyparrot:".to_owned(),
                count: 1,
                name: "partyparrot".to_owned(),
                image: Some(PARROT.to_owned()),
                mine: false,
            },
        ];
        let row = timeline_message(&raw, &w, None, &name_of, false);
        assert!(row.reactions.is_empty());
        let rows = history_messages(&cache, &[w], &[history]);
        assert_eq!(rows.len(), 1);
        let thread = thread_message(
            &thread_slim(&m),
            None,
            &name_of,
            Some("https://one.slack.com/"),
            &cache.custom_emoji("T1"),
            cache.own_user("T1").as_deref(),
            &|_, _| String::new(),
            false,
        );
        assert_eq!(rows[0].reactions, want);
        assert_eq!(rows[0].reactions, thread.reactions);
        assert!(cache.custom_emoji("T2").is_empty());
    }

    #[test]
    fn the_custom_emoji_are_read_from_an_emoji_list_reply() {
        let reply = json!({"ok": true, "emoji": {
            "partyparrot": PARROT,
            "parrot": "alias:partyparrot",
            "number": 1,
            "nothing": null,
        }});
        assert_eq!(
            emoji_of(&reply),
            custom(&[("partyparrot", PARROT), ("parrot", "alias:partyparrot")])
        );
        assert!(emoji_of(&json!({"ok": true})).is_empty());
        assert!(emoji_of(&json!({"ok": true, "emoji": ["a"]})).is_empty());
    }

    #[test]
    fn the_emoji_are_asked_again_after_the_user_ttl_and_forgotten_with_the_workspace() {
        let cache = TimelineCache::default();
        assert!(cache.needs_emoji("T1"));
        assert!(cache.custom_emoji("T1").is_empty());
        cache.put_emoji("T1", Some(custom(&[("partyparrot", PARROT)])));
        assert!(!cache.needs_emoji("T1"));
        assert_eq!(cache.custom_emoji("T1").len(), 1);
        cache.put_emoji("T1", None);
        assert!(!cache.needs_emoji("T1"));
        assert!(cache.custom_emoji("T1").is_empty());
        cache.put_emoji("T1", Some(custom(&[("partyparrot", PARROT)])));
        cache.forget("T1");
        assert!(cache.needs_emoji("T1"));
        assert!(cache.custom_emoji("T1").is_empty());
    }

    #[test]
    fn two_calls_for_one_workspace_send_one_emoji_list_request() {
        let (url, server) = serve_reply(
            r#"{"ok":true,"emoji":{"partyparrot":"https://emoji.slack-edge.com/T1/partyparrot/abc.gif"}}"#,
        );
        let cache = Arc::new(TimelineCache::default());
        let http = reqwest::Client::new();
        let ask = || {
            lookup_emoji(
                &url,
                &http,
                &cache,
                vec![("T1".to_owned(), "xoxp-token".to_owned())],
            )
        };
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async { tokio::join!(ask(), ask()) });
        // The server answers one connection only: a second request would have been refused and would have replaced the list with a miss.
        server.join().unwrap();
        assert_eq!(cache.custom_emoji("T1").len(), 1);
        assert!(Arc::ptr_eq(
            &cache.emoji_gate("T1"),
            &cache.emoji_gate("T1")
        ));
        assert!(!Arc::ptr_eq(
            &cache.emoji_gate("T1"),
            &cache.emoji_gate("T2")
        ));
        cache.forget("T1");
        assert!(!cache.emoji_gates.lock().unwrap().contains_key("T1"));
    }

    #[test]
    fn a_token_without_emoji_read_is_known_from_its_scopes() {
        assert!(lacks_emoji_read(Some("channels:read,users:read")));
        assert!(lacks_emoji_read(Some("")));
        assert!(!lacks_emoji_read(Some("users:read, emoji:read")));
        assert!(!lacks_emoji_read(None));
    }

    fn ask_emoji(url: &str, cache: &Arc<TimelineCache>) {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(lookup_emoji(
                url,
                &reqwest::Client::new(),
                cache,
                vec![("T1".to_owned(), "xoxp-token".to_owned())],
            ));
    }

    #[test]
    fn the_emoji_a_workspace_lists_are_kept_and_not_asked_again_while_fresh() {
        let (url, server) = serve_reply(
            r#"{"ok":true,"emoji":{"partyparrot":"https://emoji.slack-edge.com/T1/partyparrot/abc.gif","parrot":"alias:partyparrot"}}"#,
        );
        let cache = Arc::new(TimelineCache::default());
        ask_emoji(&url, &cache);
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /emoji.list "), "{request}");
        assert!(!cache.needs_emoji("T1"));
        assert_eq!(
            resolve_emoji(&cache.custom_emoji("T1"), "parrot"),
            Some(EmojiLook::Image(PARROT.to_owned()))
        );
        // A fresh answer is not asked for again: nothing listens at this address.
        ask_emoji("http://127.0.0.1:1", &cache);
        assert_eq!(cache.custom_emoji("T1").len(), 2);
    }

    #[test]
    fn a_token_without_emoji_read_leaves_the_names_as_they_are_and_is_not_asked_again() {
        let (url, server) = serve_reply(
            r#"{"ok":false,"error":"missing_scope","needed":"emoji:read","provided":"users:read"}"#,
        );
        let cache = Arc::new(TimelineCache::default());
        ask_emoji(&url, &cache);
        server.join().unwrap();
        assert!(cache.custom_emoji("T1").is_empty());
        assert!(!cache.needs_emoji("T1"));
        // A token whose scopes are known to lack it is not asked at all: nothing listens at this address.
        let cache = Arc::new(TimelineCache::default());
        cache.put_scopes("T1", "channels:read,users:read");
        ask_emoji("http://127.0.0.1:1", &cache);
        assert!(cache.needs_emoji("T1"));
    }

    #[test]
    fn a_reaction_name_is_a_slack_emoji_name_with_an_optional_skin_tone() {
        for name in [
            "tada",
            "+1",
            "-1",
            "+1::skin-tone-2",
            "wave::skin-tone-6",
            "t-rex",
            "flag-jp",
            "partyparrot_2",
            "woman's_hat",
            "ステキ",
            "ありがとう_ございます",
            "感謝",
        ] {
            assert!(valid_reaction_name(name), "{name}");
        }
        assert!(valid_reaction_name(&"a".repeat(REACTION_NAME_MAX)));
        assert!(valid_reaction_name(&format!(
            "{}::skin-tone-3",
            "あ".repeat(REACTION_NAME_MAX)
        )));
        for name in [
            "",
            " ",
            "tada ",
            "ta da",
            ":tada:",
            ":tada",
            "tada:",
            "ta:da",
            "::skin-tone-2",
            "tada::",
            "tada::skin-tone-1",
            "tada::skin-tone-7",
            "tada::skin-tone-2::skin-tone-3",
            "tada::skin-tone-",
            "tada::other",
            "Tada",
            "TADA",
            "ta/da",
            "ta.da",
            "ta\nda",
            "ta\u{200b}da",
            "ta\u{202e}da",
            "ta\u{0}da",
            "😀",
            "ta,da",
            "ta<da>",
        ] {
            assert!(!valid_reaction_name(name), "{name:?}");
        }
        assert!(!valid_reaction_name(&"a".repeat(REACTION_NAME_MAX + 1)));
        assert!(!valid_reaction_name(&"あ".repeat(REACTION_NAME_MAX + 1)));
    }

    #[test]
    fn a_reaction_target_must_have_the_form_of_a_workspace_a_conversation_a_message_and_a_name() {
        assert!(valid_reaction_target("T1", "C1", "1.000001", "tada"));
        assert!(valid_reaction_target(
            "T1",
            "D0123",
            "1761785520.123456",
            "+1::skin-tone-2"
        ));
        assert!(valid_reaction_target("T1", "G0123", "1.000001", "ステキ"));
        for (team, channel, ts, name) in [
            ("", "C1", "1.000001", "tada"),
            ("t1", "C1", "1.000001", "tada"),
            ("T1", "", "1.000001", "tada"),
            ("T1", "c1", "1.000001", "tada"),
            ("T1", "C1/x", "1.000001", "tada"),
            ("T1", "C1", "", "tada"),
            ("T1", "C1", "1000001", "tada"),
            ("T1", "C1", "1.0000a1", "tada"),
            ("T1", "C1", "1.000001", ""),
            ("T1", "C1", "1.000001", ":tada:"),
        ] {
            assert!(
                !valid_reaction_target(team, channel, ts, name),
                "{team} {channel} {ts} {name}"
            );
        }
    }

    #[test]
    fn a_failed_reaction_is_worded_in_japanese() {
        let coded = |code: &str, needed: &str| {
            let mut e = failure(Some(code));
            e.needed = needed.to_owned();
            react_error(e)
        };
        assert_eq!(
            coded("missing_scope", ""),
            "Slack アプリに reactions:write のスコープがありません。追加して、トークンを貼り直してください"
        );
        assert_eq!(
            coded("missing_scope", "reactions:write"),
            coded("missing_scope", "")
        );
        for code in [
            "too_many_reactions",
            "too_many_emoji",
            "invalid_name",
            "message_not_found",
            "thread_locked",
            "is_archived",
            "not_reactable",
        ] {
            let message = coded(code, "");
            assert!(!message.is_empty() && message != "元の文", "{code}");
            assert!(!message.contains(code), "{code}");
        }
        assert_eq!(coded("channel_not_found", ""), "元の文");
        assert_eq!(react_error(failure(None)), "元の文");
    }

    fn serve_reply_full(body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = stream.read(&mut buf).unwrap();
                request.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&request).into_owned();
                if let Some((head, rest)) = text.split_once("\r\n\r\n") {
                    let length = head
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if rest.len() >= length {
                        break;
                    }
                }
                assert!(n > 0, "the request ended early");
            }
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&request).into_owned()
        });
        (url, handle)
    }

    fn react_against(body: &'static str, add: bool) -> (Result<bool, SlackError>, String) {
        let (url, server) = serve_reply_full(body);
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(react_at(
                &url,
                &reqwest::Client::new(),
                "xoxp-token",
                "C1",
                "1761785520.123456",
                "+1::skin-tone-2",
                add,
            ));
        (result, server.join().unwrap())
    }

    fn changed(result: Result<bool, SlackError>) -> bool {
        result.unwrap_or_else(|e| panic!("{}", e.message))
    }

    #[test]
    fn a_reaction_is_added_and_taken_off_with_the_channel_the_message_and_the_name() {
        for (add, method) in [(true, "reactions.add"), (false, "reactions.remove")] {
            let (result, request) = react_against(r#"{"ok":true}"#, add);
            assert!(changed(result), "{method}");
            assert!(
                request.starts_with(&format!("POST /{method} ")),
                "{request}"
            );
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains("authorization: bearer xoxp-token"),
                "{request}"
            );
            let (_, body) = request.split_once("\r\n\r\n").unwrap();
            let body: Value = serde_json::from_str(body).unwrap();
            assert_eq!(
                body,
                json!({"channel": "C1", "timestamp": "1761785520.123456", "name": "+1::skin-tone-2"})
            );
        }
    }

    #[test]
    fn a_reaction_that_is_in_the_asked_state_already_is_no_failure() {
        let (result, _) = react_against(r#"{"ok":false,"error":"already_reacted"}"#, true);
        assert!(!changed(result));
        let (result, _) = react_against(r#"{"ok":false,"error":"no_reaction"}"#, false);
        assert!(!changed(result));
        let (result, _) = react_against(r#"{"ok":false,"error":"already_reacted"}"#, false);
        assert_eq!(result.unwrap_err().code.as_deref(), Some("already_reacted"));
        let (result, _) = react_against(r#"{"ok":false,"error":"no_reaction"}"#, true);
        assert_eq!(result.unwrap_err().code.as_deref(), Some("no_reaction"));
    }

    #[test]
    fn a_reaction_a_token_may_not_write_fails_with_the_scope_to_add() {
        let (result, _) = react_against(
            r#"{"ok":false,"error":"missing_scope","needed":"reactions:write","provided":"users:read"}"#,
            true,
        );
        let message = react_error(result.unwrap_err());
        assert!(message.contains("reactions:write"), "{message}");
        assert!(message.contains("スコープ"), "{message}");
        let (result, _) = react_against(r#"{"ok":false,"error":"too_many_reactions"}"#, true);
        assert_eq!(
            react_error(result.unwrap_err()),
            "このメッセージにはこれ以上リアクションを付けられません"
        );
    }

    #[test]
    fn the_mentions_in_the_start_of_a_broadcasts_parent_are_looked_up() {
        let m = broadcast_reply(
            json!({"text": "ok <@U1>", "root": {"ts": "9.000001", "text": "<@U7> go <@U8|x>"}}),
        );
        let reply = json!({"ok": true, "messages": [m]});
        let rows = history_rows(&reply, "T1", &channel("C1"));
        assert_eq!(people_of(&rows[0]), ["U1", "U1", "U7", "U8"]);
        let plain = raw_from(
            "T1",
            &channel("C1"),
            &json!({"ts": "1.000001", "user": "U2", "text": "x <@U3>"}),
        )
        .unwrap();
        assert_eq!(people_of(&plain), ["U2", "U3"]);
    }

    #[test]
    fn dm_types_follow_remembered_scopes() {
        assert_eq!(dm_types_for_scopes(None), Some("im,mpim"));
        assert_eq!(
            dm_types_for_scopes(Some("channels:read,im:read,mpim:read")),
            Some("im,mpim")
        );
        assert_eq!(
            dm_types_for_scopes(Some("channels:read,im:read")),
            Some("im")
        );
        assert_eq!(
            dm_types_for_scopes(Some("channels:read,mpim:read")),
            Some("mpim")
        );
        assert_eq!(dm_types_for_scopes(Some("channels:read,groups:read")), None);
    }

    #[test]
    fn dms_are_parsed_filtered_by_open_or_unread_and_listed_in_side_channels() {
        let page = json!({
            "ok": true,
            "channels": [
                {"id": "D1", "is_im": true, "user": "U2", "is_open": true},
                {"id": "D2", "is_im": true, "user": "U3", "is_open": false},
                {"id": "D3", "is_im": true, "user": "U4", "is_open": false},
                {
                    "id": "G10",
                    "is_mpim": true,
                    "name": "mpdm-alice--bob--1",
                    "purpose": {"value": "Group messaging with: @alice @bob"},
                    "is_open": true
                },
                {"id": "C1", "name": "general"}
            ]
        });
        let parsed = dms_of(&page);
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[0].kind, Some(ConversationKind::Im));
        assert_eq!(parsed[0].dm_user.as_deref(), Some("U2"));
        assert_eq!(parsed[3].kind, Some(ConversationKind::Mpim));
        assert_eq!(parsed[3].name, "alice、bob");

        let unread_ids = HashSet::from(["D3".to_owned()]);
        let kept = filter_dms(parsed, &unread_ids);
        assert_eq!(ids(&kept), ["D1", "D3", "G10"]);

        let side = side_channels(
            &kept,
            &HashSet::new(),
            &HashMap::from([("D3".to_owned(), 2)]),
        );
        let d3 = side.iter().find(|c| c.id == "D3").unwrap();
        assert_eq!(d3.kind, Some(ConversationKind::Im));
        assert_eq!(d3.unread, 2);
    }

    #[test]
    fn workspace_users_leave_out_bots_and_deleted_and_mark_self() {
        let reply = json!({
            "ok": true,
            "members": [
                {"id": "U1", "name": "me", "profile": {"display_name": "田中 太郎", "image_72": "https://a.slack-edge.com/me.png"}},
                {"id": "U2", "name": "sato", "profile": {"real_name": "佐藤 花子", "image_48": "https://secure.gravatar.com/s.png"}},
                {"id": "U3", "name": "bot", "is_bot": true, "profile": {"real_name": "Bot"}},
                {"id": "U4", "name": "gone", "deleted": true, "profile": {"real_name": "Gone"}},
                {"id": "USLACKBOT", "name": "slackbot", "profile": {"real_name": "Slackbot"}}
            ]
        });
        let users = workspace_users_of(&reply, Some("U1"));
        assert_eq!(users.len(), 2);
        assert!(users[0].self_user);
        assert_eq!(users[0].name, "田中 太郎");
        assert!(!users[1].self_user);
        assert_eq!(users[1].name, "佐藤 花子");
    }

    #[test]
    fn valid_dm_users_deduplicates_and_enforces_bounds() {
        assert_eq!(
            valid_dm_users(&["U1".into(), "U2".into(), "U1".into()]).unwrap(),
            ["U1", "U2"]
        );
        assert!(valid_dm_users(&[]).is_err());
        assert!(valid_dm_users(&["bad-id".into()]).is_err());
        let nine: Vec<String> = (1..=9).map(|n| format!("U{n}")).collect();
        assert!(valid_dm_users(&nine).is_err());
    }
}
