//! What goes in is only what the caller says happened, in a few words: never a token, a mail, a message, what a terminal printed or what was typed (A-28).
//! The module helps that and does not promise it: the text is cut to `MESSAGE_MAX` characters, a line break becomes a space, and a word that has the shape of a token, or is long enough to be one, is masked (`redact`).

use std::{
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
#[cfg(test)]
use ts_rs::TS;

use crate::{accounts::write_atomic, auth::config_dir};

const FILE: &str = "app-log.jsonl";
const MESSAGE_MAX: usize = 500;
const SOURCE_MAX: usize = 64;
const MAX_BYTES: usize = 1024 * 1024;
const MAX_AGE_DAYS: i64 = 30;
const PRUNE_EVERY: Duration = Duration::from_secs(60 * 60);
const MASK: &str = "***";
/// A write appends, and a compaction replaces the file: two at once would meet.
static WRITING: Mutex<()> = Mutex::new(());
static LAST_PRUNE: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Error,
    Warn,
    Info,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct LogEntry {
    /// UTC, RFC 3339 with milliseconds (`2026-11-14T03:04:05.678Z`), so the lines sort by time as text.
    pub time: String,
    pub level: LogLevel,
    pub source: String,
    pub message: String,
}

const SECRET_PREFIXES: [&str; 13] = [
    "xoxb-",
    "xoxp-",
    "xoxa-",
    "xoxc-",
    "xoxd-",
    "xoxe-",
    "xapp-",
    "ya29.",
    // A Google refresh token.
    "1//",
    "sk-ant-",
    "ghp_",
    "github_pat_",
    "AIza",
];
/// A Todoist token is 40 hexadecimal digits, and a base64url one is longer. Without a digit a run is a word of text, as a long name is.
const LONG_RUN: usize = 32;
const SECRET_NAMES: [&str; 7] = [
    "token",
    "secret",
    "password",
    "passwd",
    "api_key",
    "apikey",
    "authorization",
];

/// Under `MAX_BYTES`, so that the next write does not compact it again.
const COMPACT_TO: usize = MAX_BYTES / 10 * 9;

fn is_hidden(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// The secrets are masked before the cut, so one cut in half is not left unrecognised.
pub fn clean_text(text: &str, max: usize) -> String {
    let spaced: String = text
        .chars()
        .map(|c| if is_hidden(c) { ' ' } else { c })
        .collect();
    let text = redact(&spaced);
    if text.chars().count() <= max {
        return text;
    }
    match max {
        0 => String::new(),
        _ => text.chars().take(max - 1).chain(['…']).collect(),
    }
}

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "._~+/=-".contains(c)
}

fn mask_prefixes(word: &str) -> String {
    let mut out = word.to_owned();
    for prefix in SECRET_PREFIXES {
        let mut from = 0;
        while let Some(i) = out[from..].find(prefix) {
            let start = from + i;
            let body = start + prefix.len();
            let run = out[body..]
                .find(|c: char| !is_token_char(c))
                .unwrap_or(out.len() - body);
            if run == 0 {
                from = body;
                continue;
            }
            out.replace_range(start..body + run, MASK);
            from = start + MASK.len();
        }
    }
    out
}

fn flush_run(out: &mut String, run: &mut String) {
    if run.len() >= LONG_RUN && run.bytes().any(|b| b.is_ascii_digit()) {
        out.push_str(MASK);
    } else {
        out.push_str(run);
    }
    run.clear();
}

/// A `.`, `/` or `:` ends a run, so a path or an address is not one.
fn mask_long_runs(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    let mut run = String::new();
    for c in word.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            run.push(c);
        } else {
            flush_run(&mut out, &mut run);
            out.push(c);
        }
    }
    flush_run(&mut out, &mut run);
    out
}

/// `name`, `name=`, `"name":` and `name:` count; `name` alone does not.
fn secret_value(word: &str) -> Option<(usize, &'static str)> {
    let lower = word.to_ascii_lowercase();
    let mut best: Option<(usize, &'static str)> = None;
    for name in SECRET_NAMES {
        let mut from = 0;
        while let Some(i) = lower[from..].find(name) {
            let mut end = from + i + name.len();
            from = end;
            if lower[end..].starts_with(['"', '\'']) {
                end += 1;
            }
            if lower[end..].starts_with(['=', ':']) && best.is_none_or(|(at, _)| end + 1 < at) {
                best = Some((end + 1, name));
            }
        }
    }
    best
}

/// A net for what slips through, not a promise: callers do not pass secrets (`write`).
fn redact(text: &str) -> String {
    let mut pending = 0;
    let mut out: Vec<String> = Vec::new();
    for word in text.split_whitespace() {
        if pending > 0 {
            pending -= 1;
            out.push(MASK.to_owned());
            continue;
        }
        let mut word = word.to_owned();
        if let Some((start, name)) = secret_value(&word) {
            if word[start..].trim_start_matches(['"', '\'']).is_empty() {
                // `Authorization: Bearer abc`: the scheme and the token are both secret.
                pending = if name == "authorization" { 2 } else { 1 };
            } else {
                word.truncate(start);
                word.push_str(MASK);
            }
        } else if word
            .trim_matches(|c: char| !c.is_ascii_alphanumeric())
            .eq_ignore_ascii_case("bearer")
        {
            pending = 1;
        }
        out.push(mask_long_runs(&mask_prefixes(&word)));
    }
    out.join(" ")
}

pub fn make_entry(
    now: DateTime<Utc>,
    level: LogLevel,
    source: &str,
    message: &str,
) -> Result<LogEntry, String> {
    let message = clean_text(message, MESSAGE_MAX);
    if message.is_empty() {
        return Err("ログに残す内容がありません".to_owned());
    }
    let source = clean_text(source, SOURCE_MAX);
    Ok(LogEntry {
        time: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        level,
        source: if source.is_empty() {
            "-".to_owned()
        } else {
            source
        },
        message,
    })
}

fn render_line(entry: &LogEntry) -> String {
    let mut line = serde_json::to_string(entry).unwrap_or_default();
    line.push('\n');
    line
}

fn parse_lines(text: &str) -> Vec<LogEntry> {
    text.lines()
        .filter_map(|line| serde_json::from_str::<LogEntry>(line).ok())
        .filter(|e| DateTime::parse_from_rfc3339(&e.time).is_ok())
        .collect()
}

fn compact(entries: Vec<LogEntry>, now: DateTime<Utc>, max_bytes: usize) -> Vec<LogEntry> {
    let oldest = now - chrono::Duration::days(MAX_AGE_DAYS);
    let mut kept: Vec<LogEntry> = entries
        .into_iter()
        .filter(|e| DateTime::parse_from_rfc3339(&e.time).is_ok_and(|t| t >= oldest))
        .collect();
    let mut bytes = 0usize;
    let mut fit = 0;
    for e in kept.iter().rev() {
        bytes = bytes.saturating_add(render_line(e).len());
        if bytes > max_bytes {
            break;
        }
        fit += 1;
    }
    kept.drain(..kept.len() - fit);
    kept
}

fn visible(text: &str, now: DateTime<Utc>) -> Vec<LogEntry> {
    let mut entries = compact(parse_lines(text), now, MAX_BYTES);
    entries.reverse();
    entries
}

fn prune_due(since_last: Option<Duration>) -> bool {
    since_last.is_none_or(|d| d >= PRUNE_EVERY)
}

fn log_path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// The caller must not pass a secret (a token, a key, a password, the text of a mail or a message): that is the contract.
/// The masking of the text (`redact`) is a net for what slips through and does not keep the contract for the caller.
pub fn write(dir: &Path, level: LogLevel, source: &str, message: &str) -> Result<(), String> {
    write_at(dir, Utc::now(), level, source, message)
}

fn write_at(
    dir: &Path,
    now: DateTime<Utc>,
    level: LogLevel,
    source: &str,
    message: &str,
) -> Result<(), String> {
    let line = render_line(&make_entry(now, level, source, message)?);
    let path = log_path(dir);
    let failed = |e: std::io::Error| format!("{} に書けません: {e}", path.display());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::create_dir_all(dir).map_err(failed)?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(failed)?;
    file.write_all(line.as_bytes()).map_err(failed)?;
    let size = file.metadata().map_err(failed)?.len();
    let mut last = LAST_PRUNE.lock().unwrap_or_else(|e| e.into_inner());
    if size > MAX_BYTES as u64 || prune_due(last.map(|at| at.elapsed())) {
        *last = Some(Instant::now());
        let text = String::from_utf8_lossy(&std::fs::read(&path).map_err(failed)?).into_owned();
        let kept: String = compact(parse_lines(&text), now, COMPACT_TO)
            .iter()
            .map(render_line)
            .collect();
        if kept != text {
            write_atomic(dir, FILE, &kept)?;
        }
    }
    Ok(())
}

pub fn read(dir: &Path) -> Result<Vec<LogEntry>, String> {
    read_at(dir, Utc::now())
}

const LIMIT_DEFAULT: usize = 50;
const LIMIT_MAX: usize = 200;

/// What a reader asks of the log: the same three values for `tsunagiai-mcp` and for the push of a saved environment's PC.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct LogQuery {
    /// A prefix of the place (`source`), 1 to 64 characters.
    pub source: Option<String>,
    /// The lightest weight to show: `error` the errors only, `warn` the warnings and the errors, `info` all.
    pub level: Option<LogLevel>,
    /// How many of the newest lines, 1 to 200. Left out: 50.
    pub limit: Option<usize>,
}

impl LogQuery {
    /// The values as a caller outside Rust gives them: a text for the weight, and a number that may be negative, which is out of range as 0 is.
    pub fn from_values(
        source: Option<String>,
        level: Option<&str>,
        limit: Option<i64>,
    ) -> Result<Self, String> {
        let level = level
            .map(|level| match level {
                "error" => Ok(LogLevel::Error),
                "warn" => Ok(LogLevel::Warn),
                "info" => Ok(LogLevel::Info),
                _ => Err("level は error、warn、info のどれかにしてください".to_owned()),
            })
            .transpose()?;
        let query = Self {
            source,
            level,
            limit: limit.map(|n| usize::try_from(n).unwrap_or(0)),
        };
        query.check()?;
        Ok(query)
    }

    /// Answers the number of lines to keep.
    pub fn check(&self) -> Result<usize, String> {
        if let Some(source) = &self.source {
            let length = source.chars().count();
            if length == 0 || length > SOURCE_MAX || source.chars().any(char::is_control) {
                return Err(format!(
                    "source は制御文字を含まない 1 文字以上 {SOURCE_MAX} 文字以下にしてください"
                ));
            }
        }
        match self.limit {
            None => Ok(LIMIT_DEFAULT),
            Some(n) if (1..=LIMIT_MAX).contains(&n) => Ok(n),
            Some(_) => Err(format!("limit は 1 以上 {LIMIT_MAX} 以下にしてください")),
        }
    }
}

/// `entries` are the newest first, as `read` answers them, and so are the lines kept.
pub fn select(entries: Vec<LogEntry>, query: &LogQuery) -> Result<Vec<LogEntry>, String> {
    let limit = query.check()?;
    let weight = |level: LogLevel| match level {
        LogLevel::Error => 0,
        LogLevel::Warn => 1,
        LogLevel::Info => 2,
    };
    Ok(entries
        .into_iter()
        .filter(|e| query.level.is_none_or(|l| weight(e.level) <= weight(l)))
        .filter(|e| {
            query
                .source
                .as_deref()
                .is_none_or(|prefix| e.source.starts_with(prefix))
        })
        .take(limit)
        .collect())
}

/// The query is checked before the file is read.
pub fn read_selected(dir: &Path, query: &LogQuery) -> Result<Vec<LogEntry>, String> {
    query.check()?;
    select(read(dir)?, query)
}

fn read_at(dir: &Path, now: DateTime<Utc>) -> Result<Vec<LogEntry>, String> {
    let path = log_path(dir);
    match std::fs::read(&path) {
        Ok(bytes) => Ok(visible(&String::from_utf8_lossy(&bytes), now)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("{} を読めません: {e}", path.display())),
    }
}

#[tauri::command]
pub async fn log_write(
    app: AppHandle,
    level: LogLevel,
    source: String,
    message: String,
) -> Result<(), String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || write(&dir, level, &source, &message))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn log_read(app: AppHandle) -> Result<Vec<LogEntry>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || read(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// The page gives no path: Rust knows it.
#[tauri::command]
pub async fn log_open_folder(app: AppHandle) -> Result<(), String> {
    let dir = config_dir(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("{} を開けません: {e}", dir.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn at(day: u32, hour: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 11, day, hour, 0, 0).unwrap()
    }

    fn entry(now: DateTime<Utc>, message: &str) -> LogEntry {
        make_entry(now, LogLevel::Info, "test", message).unwrap()
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-app-log-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn lines(specs: &[(LogLevel, &str)]) -> Vec<LogEntry> {
        specs
            .iter()
            .enumerate()
            .map(|(i, (level, source))| LogEntry {
                time: format!("2026-11-01T00:00:{i:02}.000Z"),
                level: *level,
                source: (*source).to_owned(),
                message: format!("m{i}"),
            })
            .collect()
    }

    fn messages(entries: &[LogEntry]) -> Vec<&str> {
        entries.iter().map(|e| e.message.as_str()).collect()
    }

    fn mixed() -> Vec<LogEntry> {
        lines(&[
            (LogLevel::Info, "orca:tab"),
            (LogLevel::Warn, "orca:files"),
            (LogLevel::Error, "inbox:load"),
            (LogLevel::Error, "orca"),
            (LogLevel::Info, "slack"),
        ])
    }

    #[test]
    fn a_query_with_nothing_keeps_the_newest_fifty_in_the_order_given() {
        let many: Vec<LogEntry> = (0..60)
            .map(|i| LogEntry {
                time: "2026-11-01T00:00:00.000Z".to_owned(),
                level: LogLevel::Info,
                source: "s".to_owned(),
                message: format!("m{i}"),
            })
            .collect();
        let kept = select(many, &LogQuery::default()).unwrap();
        assert_eq!(kept.len(), 50);
        assert_eq!(kept[0].message, "m0");
        assert_eq!(kept[49].message, "m49");
    }

    #[test]
    fn the_source_is_matched_from_its_start() {
        let query = LogQuery {
            source: Some("orca".to_owned()),
            ..LogQuery::default()
        };
        assert_eq!(
            messages(&select(mixed(), &query).unwrap()),
            ["m0", "m1", "m3"]
        );
        let query = LogQuery {
            source: Some("files".to_owned()),
            ..LogQuery::default()
        };
        assert!(select(mixed(), &query).unwrap().is_empty());
    }

    #[test]
    fn the_level_error_keeps_errors_warn_keeps_warnings_and_errors_and_info_keeps_all() {
        let keep = |level| {
            let query = LogQuery {
                level: Some(level),
                ..LogQuery::default()
            };
            select(mixed(), &query)
                .unwrap()
                .iter()
                .map(|e| e.message.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(keep(LogLevel::Error), ["m2", "m3"]);
        assert_eq!(keep(LogLevel::Warn), ["m1", "m2", "m3"]);
        assert_eq!(keep(LogLevel::Info).len(), 5);
    }

    #[test]
    fn the_limit_counts_the_lines_that_passed_the_other_filters() {
        let query = LogQuery {
            source: Some("orca".to_owned()),
            limit: Some(2),
            ..LogQuery::default()
        };
        assert_eq!(messages(&select(mixed(), &query).unwrap()), ["m0", "m1"]);
    }

    #[test]
    fn a_value_out_of_range_is_refused_in_japanese() {
        for query in [
            LogQuery {
                source: Some(String::new()),
                ..LogQuery::default()
            },
            LogQuery {
                source: Some("a".repeat(65)),
                ..LogQuery::default()
            },
            LogQuery {
                source: Some("a\nb".to_owned()),
                ..LogQuery::default()
            },
            LogQuery {
                limit: Some(0),
                ..LogQuery::default()
            },
            LogQuery {
                limit: Some(201),
                ..LogQuery::default()
            },
        ] {
            let error = select(mixed(), &query).unwrap_err();
            assert!(error.contains("にしてください"), "{error}");
        }
        let edge = LogQuery {
            source: Some("あ".repeat(64)),
            limit: Some(200),
            ..LogQuery::default()
        };
        assert!(select(mixed(), &edge).is_ok());
    }

    #[test]
    fn values_from_outside_are_checked_and_a_negative_limit_is_out_of_range() {
        let query = LogQuery::from_values(Some("orca".into()), Some("warn"), Some(3)).unwrap();
        assert_eq!(query.level, Some(LogLevel::Warn));
        assert_eq!(query.limit, Some(3));
        for (level, limit) in [
            (Some("fatal"), None),
            (Some("ERROR"), None),
            (None, Some(-1)),
        ] {
            let error = LogQuery::from_values(None, level, limit).unwrap_err();
            assert!(error.contains("にしてください"), "{error}");
        }
    }

    #[test]
    fn a_query_from_json_refuses_a_key_it_does_not_know() {
        let ok: LogQuery = serde_json::from_str(r#"{"source":"orca","level":"warn"}"#).unwrap();
        assert_eq!(ok.level, Some(LogLevel::Warn));
        assert!(serde_json::from_str::<LogQuery>(r#"{"offset":1}"#).is_err());
    }

    #[test]
    fn a_selected_read_answers_the_newest_first_from_a_temporary_folder() {
        let dir = temp_dir("selected");
        write(&dir, LogLevel::Info, "orca:tab", "first").unwrap();
        write(&dir, LogLevel::Error, "orca:files", "second").unwrap();
        write(&dir, LogLevel::Error, "slack", "third").unwrap();
        let query = LogQuery {
            source: Some("orca".to_owned()),
            level: Some(LogLevel::Error),
            ..LogQuery::default()
        };
        let kept = read_selected(&dir, &query).unwrap();
        assert_eq!(messages(&kept), ["second"]);
        let all = read_selected(&dir, &LogQuery::default()).unwrap();
        assert_eq!(messages(&all), ["third", "second", "first"]);
        let bad = LogQuery {
            limit: Some(0),
            ..LogQuery::default()
        };
        assert!(read_selected(&dir, &bad).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_is_one_line_of_single_spaces() {
        assert_eq!(clean_text("  a\r\nb\t\tc\u{0}d  ", 100), "a b c d");
    }

    #[test]
    fn text_is_cut_by_characters_with_a_mark() {
        assert_eq!(clean_text("あいうえお", 5), "あいうえお");
        assert_eq!(clean_text("あいうえおか", 5), "あいうえ…");
        assert_eq!(clean_text("あいうえおか", 0), "");
    }

    #[test]
    fn text_is_cut_after_the_secret_is_masked() {
        // A secret cut in half would not be recognised, so the mask goes first.
        let text = format!("{} xoxb-1234-abcd", "a".repeat(5));
        assert_eq!(clean_text(&text, 100), "aaaaa ***");
        assert_eq!(clean_text(&text, 8), "aaaaa *…");
    }

    #[test]
    fn tokens_of_known_services_are_masked() {
        for secret in [
            "xoxb-123-456-abc",
            "xapp-1-A0B-123-def",
            "ya29.a0AfB_byC-D",
            "1//0gAbC-d_eF",
            "sk-ant-api03-AbC_d",
            "ghp_abcDEF123",
            "AIzaSyA-bcd_123",
        ] {
            assert_eq!(
                redact(&format!("failed with {secret} today")),
                "failed with *** today"
            );
        }
    }

    #[test]
    fn a_long_run_of_token_characters_with_a_digit_is_masked() {
        let hex = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(
            redact(&format!("todoist {hex} failed")),
            "todoist *** failed"
        );
        let base64url = "Ab-_Cd0123456789EfGhIjKlMnOpQrStUvWxYz012";
        assert_eq!(redact(base64url), "***");
        assert_eq!(redact(&format!("({hex})")), "(***)");
        assert_eq!(redact(&format!("t={hex}&x=1")), "t=***&x=1");
        assert_eq!(redact(&"a1".repeat(16)), "***");
        assert_eq!(
            redact(&format!("{}1", "a".repeat(30))),
            format!("{}1", "a".repeat(30))
        );
    }

    #[test]
    fn a_long_word_without_a_digit_and_a_path_or_an_address_stay() {
        let long = "a-very-long-kebab-case-name-with-no-number";
        assert_eq!(redact(long), long);
        let camel = "ThisIsALongIdentifierWithoutAnyNumber";
        assert_eq!(redact(camel), camel);
        let path = "/Users/a/Library/Application/Support/tsunagiai/notion-accounts-0001.json";
        assert_eq!(redact(path), path);
        let url = "https://mcp.notion.com/some/path/with/segments/v1/and-more";
        assert_eq!(redact(url), url);
    }

    #[test]
    fn a_secret_in_the_middle_of_a_word_is_masked_up_to_its_end() {
        assert_eq!(redact("(xoxb-1-2-abc)"), "(***)");
        assert_eq!(
            redact("url=https://x.test/?t=xoxb-1-2"),
            "url=https://x.test/?t=***"
        );
    }

    #[test]
    fn the_value_of_a_secret_name_is_masked() {
        assert_eq!(
            redact("access_token=abc123 refresh failed"),
            "access_token=*** refresh failed"
        );
        assert_eq!(redact("client_secret:abc"), "client_secret:***");
        assert_eq!(redact("PASSWORD=hunter2"), "PASSWORD=***");
        assert_eq!(
            redact(r#"{"access_token":"abc","expires_in":3600}"#),
            r#"{"access_token":***"#
        );
    }

    #[test]
    fn the_word_after_a_secret_name_is_masked_when_the_value_is_apart() {
        assert_eq!(redact("token: abc123 expired"), "token: *** expired");
        assert_eq!(redact("api_key= abc123"), "api_key= ***");
    }

    #[test]
    fn an_authorization_header_is_masked_with_its_scheme() {
        assert_eq!(
            redact("Authorization: Bearer abc.def end"),
            "Authorization: *** *** end"
        );
        assert_eq!(redact("sent Bearer abc.def end"), "sent Bearer *** end");
    }

    #[test]
    fn words_that_only_mention_a_secret_stay() {
        let text = "token refresh failed for a@example.com (401)";
        assert_eq!(redact(text), text);
        let ja = "トークンを更新できません";
        assert_eq!(redact(ja), ja);
    }

    #[test]
    fn an_entry_has_the_time_the_weight_and_cleaned_text() {
        let e = make_entry(
            at(14, 3) + chrono::Duration::milliseconds(678),
            LogLevel::Warn,
            "  gmail\n archive ",
            "failed\nwith token=abc",
        )
        .unwrap();
        assert_eq!(e.time, "2026-11-14T03:00:00.678Z");
        assert_eq!(e.level, LogLevel::Warn);
        assert_eq!(e.source, "gmail archive");
        assert_eq!(e.message, "failed with token=***");
    }

    #[test]
    fn an_entry_without_text_is_refused_and_a_blank_place_is_a_dash() {
        assert!(make_entry(at(14, 3), LogLevel::Info, "a", " \n ").is_err());
        assert_eq!(
            make_entry(at(14, 3), LogLevel::Info, " ", "x")
                .unwrap()
                .source,
            "-"
        );
    }

    #[test]
    fn the_place_and_the_text_are_cut() {
        let e = make_entry(
            at(14, 3),
            LogLevel::Error,
            &"s".repeat(SOURCE_MAX + 10),
            &"m".repeat(MESSAGE_MAX + 10),
        )
        .unwrap();
        assert_eq!(e.source.chars().count(), SOURCE_MAX);
        assert_eq!(e.message.chars().count(), MESSAGE_MAX);
    }

    #[test]
    fn a_line_is_json_with_one_break_and_reads_back() {
        let e = entry(at(14, 3), "say \"hi\" \\ あ");
        let line = render_line(&e);
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);
        assert!(line.contains(r#""level":"info""#));
        assert_eq!(parse_lines(&line), vec![e]);
    }

    #[test]
    fn bad_lines_are_left_out_of_a_read() {
        let good = entry(at(14, 3), "ok");
        let text = format!(
            "not json\n{}\n{}{}\n\n{}",
            r#"{"time":"yesterday","level":"info","source":"a","message":"b"}"#,
            render_line(&good),
            r#"{"time":"2026-11-14T03:00:00.000Z","level":"loud","source":"a","message":"b"}"#,
            // The last line has no break (a write cut short).
            render_line(&good).trim_end()
        );
        assert_eq!(parse_lines(&text), vec![good.clone(), good]);
    }

    #[test]
    fn old_lines_are_dropped_and_the_edge_stays() {
        let now = at(14, 0);
        let old = entry(
            now - chrono::Duration::days(MAX_AGE_DAYS) - chrono::Duration::seconds(1),
            "old",
        );
        let edge = entry(now - chrono::Duration::days(MAX_AGE_DAYS), "edge");
        let new = entry(now, "new");
        assert_eq!(
            compact(vec![old, edge.clone(), new.clone()], now, usize::MAX),
            vec![edge, new]
        );
    }

    #[test]
    fn the_newest_lines_that_fit_stay() {
        let now = at(14, 0);
        let lines: Vec<LogEntry> = (0..5).map(|i| entry(now, &format!("line {i}"))).collect();
        let one = render_line(&lines[0]).len();
        let kept = compact(lines.clone(), now, one * 3 + one / 2);
        assert_eq!(kept, lines[2..].to_vec());
        assert!(compact(lines.clone(), now, one - 1).is_empty());
        assert_eq!(compact(lines.clone(), now, one * 5), lines);
    }

    #[test]
    fn a_read_gives_the_newest_first_without_the_old() {
        let now = at(14, 0);
        let text = [
            entry(now - chrono::Duration::days(40), "old"),
            entry(at(10, 0), "a"),
            entry(at(12, 0), "b"),
        ]
        .iter()
        .map(render_line)
        .collect::<String>();
        let messages: Vec<String> = visible(&text, now).into_iter().map(|e| e.message).collect();
        assert_eq!(messages, ["b", "a"]);
    }

    #[test]
    fn writes_are_read_back_newest_first() {
        let dir = temp_dir("roundtrip");
        write_at(&dir, at(14, 1), LogLevel::Info, "a", "first").unwrap();
        write_at(&dir, at(14, 2), LogLevel::Error, "b", "second token=abc").unwrap();
        let entries = read_at(&dir, at(14, 3)).unwrap();
        let shown: Vec<(&str, &str)> = entries
            .iter()
            .map(|e| (e.source.as_str(), e.message.as_str()))
            .collect();
        assert_eq!(shown, [("b", "second token=***"), ("a", "first")]);
        assert_eq!(entries[0].level, LogLevel::Error);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_file_is_read_for_old_lines_on_the_first_write_and_then_every_hour() {
        assert!(prune_due(None));
        assert!(!prune_due(Some(PRUNE_EVERY - Duration::from_secs(1))));
        assert!(prune_due(Some(PRUNE_EVERY)));
    }

    #[test]
    fn a_missing_file_is_an_empty_log() {
        let dir = temp_dir("missing");
        assert!(read_at(&dir, at(14, 3)).unwrap().is_empty());
    }

    #[test]
    fn a_refused_entry_writes_nothing() {
        let dir = temp_dir("refused");
        assert!(write_at(&dir, at(14, 1), LogLevel::Info, "a", " ").is_err());
        assert!(!log_path(&dir).exists());
    }

    #[test]
    fn the_file_is_cut_when_it_passes_the_cap() {
        let dir = temp_dir("cap");
        let now = at(14, 1);
        let line = render_line(&entry(now, &"x".repeat(MESSAGE_MAX))).len();
        let count = MAX_BYTES / line + 20;
        for i in 0..count {
            let text = format!("{i:0>4} {}", "x".repeat(MESSAGE_MAX - 5));
            write_at(&dir, now, LogLevel::Info, "t", &text).unwrap();
        }
        let size = std::fs::metadata(log_path(&dir)).unwrap().len() as usize;
        assert!(size <= MAX_BYTES, "{size}");
        let entries = read_at(&dir, now).unwrap();
        assert!(entries.len() < count);
        assert!(entries[0]
            .message
            .starts_with(&format!("{:0>4}", count - 1)));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
