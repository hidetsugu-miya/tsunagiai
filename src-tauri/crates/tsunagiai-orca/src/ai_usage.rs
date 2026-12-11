//! The app itself never executes `claude -p /usage` or `agy -p /usage`; it only reads the JSON file and manages the user's LaunchAgent plist.
//! The agent runs `tsunagiai-mcp --fetch-ai-usage` every 3 minutes (`StartInterval = 180`), and the fetch queries `claude` every time and `agy` only while its process is running.
//! Claude Code usage is read once for each account (#1761): the folders whose `.claude.json` holds the same `oauthAccount.accountUuid` are tried in discovery order (`~/.claude` first, then profiles; `CLAUDE_CONFIG_DIR` is set for a profile and removed for `~/.claude`) until one `claude -p /usage` run returns usage (#2371).

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Instant;

use crate::formation_remote::{connect_with_inputs_within, ConnectInputs};
use chrono::{
    DateTime, Datelike, Duration, FixedOffset, Local, NaiveDate, NaiveDateTime, NaiveTime,
    TimeZone, Timelike, Utc,
};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

const REMOTE_READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const REMOTE_WRITE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
const CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const CLI_STDOUT_LIMIT: usize = 1024 * 1024;
const CLI_OUTPUT_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

pub const FETCH_ARG: &str = "--fetch-ai-usage";

const DATA_FOLDERS: [&str; 3] = [".local", "share", "tsunagiai"];
const USAGE_FILE: &str = "ai-usage.json";
const SETTINGS_FILE: &str = "ai-usage-settings.json";
#[cfg(any(target_os = "macos", test))]
const LEGACY_SCRIPT_FILE: &str = "fetch-ai-usage.sh";
#[cfg(any(target_os = "macos", test))]
const MCP_BINARY: &str = "tsunagiai-mcp";
#[cfg(any(target_os = "macos", test))]
const LAUNCHD_LABEL: &str = "jp.mysis.tsunagiai.ai-usage";
#[cfg(any(target_os = "macos", test))]
const PLIST_FILE: &str = "jp.mysis.tsunagiai.ai-usage.plist";
pub const START_INTERVAL_SECS: u32 = 180;

pub const DEFAULT_DAILY_PERCENT: u32 = 10;
pub const DEFAULT_RESERVE_PERCENT: u32 = 16;
pub const DEFAULT_TODAY_LOW_PERCENT: u32 = 30;
pub const DEFAULT_RESERVE_OUT_PERCENT: u32 = 5;
pub const DEFAULT_HOT_PERCENT: u32 = 80;
pub const DEFAULT_SESSION_STEP_PERCENT: u32 = 10;

const MAX_ACCOUNT_KEY_CHARS: usize = 200;
const MAX_ACCOUNT_NAME_CHARS: usize = 100;

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn lock_settings() -> std::sync::MutexGuard<'static, ()> {
    SETTINGS_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AiUsageSettings {
    pub daily_percent: u32,
    pub reserve_percent: u32,
    pub today_low_percent: u32,
    pub reserve_out_percent: u32,
    pub hot_percent: u32,
    pub session_step_percent: u32,
    pub fetch_interval_secs: u32,
    #[serde(default)]
    pub account_names: BTreeMap<String, String>,
    #[serde(default)]
    pub account_order: Vec<String>,
}

impl Default for AiUsageSettings {
    fn default() -> Self {
        Self {
            daily_percent: DEFAULT_DAILY_PERCENT,
            reserve_percent: DEFAULT_RESERVE_PERCENT,
            today_low_percent: DEFAULT_TODAY_LOW_PERCENT,
            reserve_out_percent: DEFAULT_RESERVE_OUT_PERCENT,
            hot_percent: DEFAULT_HOT_PERCENT,
            session_step_percent: DEFAULT_SESSION_STEP_PERCENT,
            fetch_interval_secs: START_INTERVAL_SECS,
            account_names: BTreeMap::new(),
            account_order: Vec::new(),
        }
    }
}

fn is_valid_account_key(key: &str) -> bool {
    !key.is_empty()
        && key.chars().count() <= MAX_ACCOUNT_KEY_CHARS
        && !key.chars().any(char::is_control)
}

fn is_valid_account_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_ACCOUNT_NAME_CHARS
        && !name.chars().any(char::is_control)
}

pub fn is_valid_fetch_interval(secs: u32) -> bool {
    matches!(secs, 60 | 180 | 300 | 600)
}

pub fn validate_settings(s: &AiUsageSettings) -> Result<(), String> {
    if !(1..=16).contains(&s.daily_percent) {
        return Err("通常日の1日配分は 1〜16% の範囲で指定してください".to_owned());
    }
    if s.reserve_percent > 50 {
        return Err("予備枠は 0〜50% の範囲で指定してください".to_owned());
    }
    if s.daily_percent
        .saturating_mul(6)
        .saturating_add(s.reserve_percent)
        > 100
    {
        return Err("通常日×6 と予備枠の合計は 100% 以下にしてください".to_owned());
    }
    if !(5..=90).contains(&s.today_low_percent) {
        return Err("Today の残り少なめしきい値は 5〜90% の範囲で指定してください".to_owned());
    }
    if !(1..=30).contains(&s.reserve_out_percent) {
        return Err("Budget の残り危険しきい値は 1〜30% の範囲で指定してください".to_owned());
    }
    if !(50..=100).contains(&s.hot_percent) {
        return Err("Week / 5hour の警告しきい値は 50〜100% の範囲で指定してください".to_owned());
    }
    if !(5..=20).contains(&s.session_step_percent) {
        return Err("5hour ペース基準は 5〜20% の範囲で指定してください".to_owned());
    }
    if !is_valid_fetch_interval(s.fetch_interval_secs) {
        return Err("取得間隔は 1分・3分・5分・10分 のいずれかを選んでください".to_owned());
    }
    Ok(())
}

fn read_settings_unlocked(config: &Path) -> AiUsageSettings {
    let Ok(text) = std::fs::read_to_string(config.join(SETTINGS_FILE)) else {
        return AiUsageSettings::default();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&text) else {
        return AiUsageSettings::default();
    };
    let def = AiUsageSettings::default();
    let read_u32 = |key: &str| {
        map.get(key)
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
    };
    let mut daily_percent = read_u32("dailyPercent")
        .filter(|v| (1..=16).contains(v))
        .unwrap_or(def.daily_percent);
    let mut reserve_percent = read_u32("reservePercent")
        .filter(|v| *v <= 50)
        .unwrap_or(def.reserve_percent);
    if daily_percent
        .saturating_mul(6)
        .saturating_add(reserve_percent)
        > 100
    {
        daily_percent = def.daily_percent;
        reserve_percent = def.reserve_percent;
    }
    let today_low_percent = read_u32("todayLowPercent")
        .filter(|v| (5..=90).contains(v))
        .unwrap_or(def.today_low_percent);
    let reserve_out_percent = read_u32("reserveOutPercent")
        .filter(|v| (1..=30).contains(v))
        .unwrap_or(def.reserve_out_percent);
    let hot_percent = read_u32("hotPercent")
        .filter(|v| (50..=100).contains(v))
        .unwrap_or(def.hot_percent);
    let session_step_percent = read_u32("sessionStepPercent")
        .filter(|v| (5..=20).contains(v))
        .unwrap_or(def.session_step_percent);
    let fetch_interval_secs = read_u32("fetchIntervalSecs")
        .filter(|v| is_valid_fetch_interval(*v))
        .unwrap_or(def.fetch_interval_secs);
    let mut account_names = BTreeMap::new();
    if let Some(obj) = map.get("accountNames").and_then(Value::as_object) {
        for (k, v) in obj {
            let Some(raw) = v.as_str() else { continue };
            let trimmed = raw.trim();
            if is_valid_account_key(k) && is_valid_account_name(trimmed) {
                account_names.insert(k.clone(), trimmed.to_owned());
            }
        }
    }
    let mut account_order = Vec::new();
    let mut seen_order = std::collections::HashSet::new();
    if let Some(arr) = map.get("accountOrder").and_then(Value::as_array) {
        for v in arr {
            let Some(k) = v.as_str() else { continue };
            if is_valid_account_key(k) && seen_order.insert(k.to_owned()) {
                account_order.push(k.to_owned());
            }
        }
    }
    AiUsageSettings {
        daily_percent,
        reserve_percent,
        today_low_percent,
        reserve_out_percent,
        hot_percent,
        session_step_percent,
        fetch_interval_secs,
        account_names,
        account_order,
    }
}

fn write_settings_unlocked(config: &Path, settings: &AiUsageSettings) -> Result<(), String> {
    validate_settings(settings)?;
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("AI 使用量設定を JSON にできません: {e}"))?;
    write_atomic_file(config, SETTINGS_FILE, &text, None)
}

pub fn read_settings_in(config: &Path) -> AiUsageSettings {
    let _guard = lock_settings();
    read_settings_unlocked(config)
}

pub fn write_settings_in(config: &Path, settings: &AiUsageSettings) -> Result<(), String> {
    let _guard = lock_settings();
    write_settings_unlocked(config, settings)
}

pub fn save_settings_preserving_names_in(
    config: &Path,
    mut settings: AiUsageSettings,
) -> Result<(AiUsageSettings, bool), String> {
    validate_settings(&settings)?;
    let _guard = lock_settings();
    let prev = read_settings_unlocked(config);
    settings.account_names = prev.account_names;
    settings.account_order = prev.account_order;
    write_settings_unlocked(config, &settings)?;
    let interval_changed = prev.fetch_interval_secs != settings.fetch_interval_secs;
    Ok((settings, interval_changed))
}

pub fn set_account_name_in(
    config: &Path,
    key: &str,
    name: &str,
) -> Result<BTreeMap<String, String>, String> {
    if !is_valid_account_key(key) {
        return Err("アカウントキーが正しくありません".to_owned());
    }
    if name.chars().any(char::is_control) {
        return Err("アカウント名に制御文字は使えません".to_owned());
    }
    let trimmed = name.trim();
    if trimmed.chars().count() > MAX_ACCOUNT_NAME_CHARS {
        return Err(format!(
            "アカウント名は {MAX_ACCOUNT_NAME_CHARS} 文字以内で指定してください"
        ));
    }
    let _guard = lock_settings();
    let mut settings = read_settings_unlocked(config);
    if trimmed.is_empty() {
        settings.account_names.remove(key);
    } else {
        settings
            .account_names
            .insert(key.to_owned(), trimmed.to_owned());
    }
    write_settings_unlocked(config, &settings)?;
    Ok(settings.account_names)
}

pub fn set_account_order_in(config: &Path, order: Vec<String>) -> Result<Vec<String>, String> {
    let mut cleaned = Vec::with_capacity(order.len());
    let mut seen = std::collections::HashSet::with_capacity(order.len());
    for key in order {
        if !is_valid_account_key(&key) {
            return Err("アカウントキーが正しくありません".to_owned());
        }
        if seen.insert(key.clone()) {
            cleaned.push(key);
        }
    }
    let _guard = lock_settings();
    let mut settings = read_settings_unlocked(config);
    settings.account_order = cleaned;
    write_settings_unlocked(config, &settings)?;
    Ok(settings.account_order)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageEntry {
    pub used_percent: u32,
    pub resets_at: i64,
    /// Unix seconds at which a CLI really answered this value (#1877). A value that was not
    /// fetched, and one kept after a failed fetch, keep their earlier time; `0` when the file
    /// holds none (written by a `tsunagiai-mcp` of before #1877).
    #[serde(default)]
    pub updated_at: i64,
    /// Antigravity's 5-hour limit (`gemini-5h`, #2154). Only the `antigravity` entry carries it;
    /// Claude's own is `ClaudeAccountUsage::session`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct SessionUsage {
    pub used_percent: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable, type = "number | null"))]
    pub resets_at: Option<i64>,
}

/// `plan` is `planDisplayName`, or `Team` for an `organizationType` of `claude_team` without one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeAccountUsage {
    pub account_uuid: String,
    pub email: String,
    pub plan: Option<String>,
    pub profiles: Vec<String>,
    pub used_percent: u32,
    pub resets_at: i64,
    /// As `AiUsageEntry::updated_at`: when this account's usage was really fetched (#1877).
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexAccountUsage {
    pub account_id: String,
    pub email: String,
    #[serde(default)]
    pub plan_type: String,
    pub used_percent: u32,
    pub resets_at: i64,
    /// As `AiUsageEntry::updated_at`: when this account's usage was really fetched.
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<SessionUsage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    pub updated_at: i64,

    #[serde(default)]
    pub claude_accounts: Vec<ClaudeAccountUsage>,
    #[serde(default)]
    pub codex_accounts: Vec<CodexAccountUsage>,
    pub antigravity: Option<AiUsageEntry>,
}

/// `merge_ai_usage` takes these in; they are not sent to the screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineAiUsage {
    pub environment: Option<String>,
    pub name: String,
    pub usage: AiUsage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum TodayLevel {
    Intact,
    Cutting,
    Low,
    Out,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum ReserveLevel {
    Low,
    Out,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct DayBudget {
    pub today: u32,
    pub today_level: TodayLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub reserve: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub reserve_level: Option<ReserveLevel>,
}

/// One Claude account across the machines that hold it (A-48, #1762): the usage, address and plan
/// come from the machine whose value of the account was fetched last (`ClaudeAccountUsage::updated_at`;
/// on a tie the machine with the newer file `updated_at`, then the first one listed), `profiles`
/// are the profile names of all machines without repeats (sorted), and `machines` are the names of the
/// machines that hold the account, in the order they were merged (this Mac first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MergedClaudeAccount {
    pub account_uuid: String,
    pub email: String,
    pub plan: Option<String>,
    pub profiles: Vec<String>,
    pub used_percent: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub resets_at: i64,
    pub machines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub session: Option<SessionUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub day_budget: Option<DayBudget>,
}

/// One Codex account across the machines that hold it (A-48, #2649): merged by `accountId`
/// (falling back to lowercased `email`), taking the newest `(updated_at, file_updated_at)` value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MergedCodexAccount {
    pub account_id: String,
    pub email: String,
    #[serde(default)]
    pub plan_type: String,
    pub used_percent: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub resets_at: i64,
    pub machines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub session: Option<SessionUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub day_budget: Option<DayBudget>,
}

/// Antigravity usage across machines (A-48, #1762): the entry that was fetched last
/// (`AiUsageEntry::updated_at`; on a tie the machine with the newer file `updated_at`, then the first
/// one listed), whose 5-hour limit is taken with it (#2154), and the names of the machines that hold an entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MergedAntigravity {
    pub used_percent: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub resets_at: i64,
    pub machines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub session: Option<SessionUsage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub day_budget: Option<DayBudget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AiUsageAll {
    pub claude_accounts: Vec<MergedClaudeAccount>,
    #[serde(default)]
    pub codex_accounts: Vec<MergedCodexAccount>,
    pub antigravity: Option<MergedAntigravity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AiUsageLaunchdTarget {
    pub environment: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub error: Option<String>,
}

pub fn requested(args: impl IntoIterator<Item = String>) -> bool {
    args.into_iter().any(|arg| arg == FETCH_ARG)
}

fn home_dir() -> Result<PathBuf, String> {
    home_dir_from(std::env::var_os("HOME").as_deref().map(Path::new))
}

fn home_dir_from(home: Option<&Path>) -> Result<PathBuf, String> {
    let Some(home) = home.filter(|h| h.is_absolute()) else {
        return Err("環境変数 HOME がないので、AI 使用量のフォルダを決められません".to_owned());
    };
    Ok(home.to_path_buf())
}

fn data_dir_in(home: &Path) -> PathBuf {
    DATA_FOLDERS
        .iter()
        .fold(home.to_path_buf(), |dir, name| dir.join(name))
}

fn usage_path_in(home: &Path) -> PathBuf {
    data_dir_in(home).join(USAGE_FILE)
}

#[cfg(any(target_os = "macos", test))]
fn legacy_script_path_in(home: &Path) -> PathBuf {
    data_dir_in(home).join(LEGACY_SCRIPT_FILE)
}

#[cfg(any(target_os = "macos", test))]
fn launch_agents_dir_in(home: &Path) -> PathBuf {
    home.join("Library").join("LaunchAgents")
}

#[cfg(any(target_os = "macos", test))]
fn plist_path_in(home: &Path) -> PathBuf {
    launch_agents_dir_in(home).join(PLIST_FILE)
}

fn parse_usage_entry(value: &Value, now_secs: i64) -> Option<AiUsageEntry> {
    let obj = value.as_object()?;
    let used_percent = obj
        .get("usedPercent")?
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())?;
    let resets_at = obj.get("resetsAt")?.as_i64()?;
    if resets_at <= now_secs {
        return None;
    }
    // A missing, negative or non-integer time is "not known": `0`.
    let updated_at = obj
        .get("updatedAt")
        .and_then(Value::as_i64)
        .map_or(0, |t| t.max(0));
    Some(AiUsageEntry {
        used_percent,
        resets_at,
        updated_at,
        session: None,
    })
}

fn parse_session_usage(value: &Value, now_secs: i64) -> Option<SessionUsage> {
    let obj = value.as_object()?;
    let used_percent = obj
        .get("usedPercent")?
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())?;
    let resets_at = match obj.get("resetsAt") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let ts = v.as_i64()?;
            if ts <= now_secs {
                return None;
            }
            Some(ts)
        }
    };
    Some(SessionUsage {
        used_percent,
        resets_at,
    })
}

fn parse_claude_account(value: &Value, now_secs: i64) -> Option<ClaudeAccountUsage> {
    let entry = parse_usage_entry(value, now_secs)?;
    let obj = value.as_object()?;
    let account_uuid = obj.get("accountUuid")?.as_str().filter(|s| !s.is_empty())?;
    let email = obj.get("email")?.as_str()?;
    let plan = match obj.get("plan") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_str()?.to_owned()),
    };
    let profiles = obj
        .get("profiles")?
        .as_array()?
        .iter()
        .map(|p| p.as_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()?;
    let session = obj
        .get("session")
        .and_then(|v| parse_session_usage(v, now_secs));
    Some(ClaudeAccountUsage {
        account_uuid: account_uuid.to_owned(),
        email: email.to_owned(),
        plan,
        profiles,
        used_percent: entry.used_percent,
        resets_at: entry.resets_at,
        updated_at: entry.updated_at,
        session,
    })
}

fn parse_codex_account(value: &Value, now_secs: i64) -> Option<CodexAccountUsage> {
    let entry = parse_usage_entry(value, now_secs)?;
    let obj = value.as_object()?;
    let account_id = obj
        .get("accountId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let email = obj
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if account_id.is_empty() && email.is_empty() {
        return None;
    }
    let plan_type = obj
        .get("planType")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let session = obj
        .get("session")
        .and_then(|v| parse_session_usage(v, now_secs));
    Some(CodexAccountUsage {
        account_id,
        email,
        plan_type,
        used_percent: entry.used_percent,
        resets_at: entry.resets_at,
        updated_at: entry.updated_at,
        session,
    })
}

fn parse_ai_usage(text: &str, now_secs: i64) -> AiUsage {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) else {
        return AiUsage::default();
    };
    let updated_at = map.get("updatedAt").and_then(Value::as_i64).unwrap_or(0);
    let claude_accounts = map
        .get("claudeAccounts")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|v| parse_claude_account(v, now_secs))
                .collect()
        })
        .unwrap_or_default();
    let codex_accounts = map
        .get("codexAccounts")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|v| parse_codex_account(v, now_secs))
                .collect()
        })
        .unwrap_or_default();
    let antigravity = map.get("antigravity").and_then(|v| {
        let mut entry = parse_usage_entry(v, now_secs)?;
        entry.session = v
            .get("session")
            .and_then(|s| parse_session_usage(s, now_secs))
            .filter(|s| s.resets_at.is_some());
        Some(entry)
    });
    AiUsage {
        updated_at,
        claude_accounts,
        codex_accounts,
        antigravity,
    }
}

fn read_ai_usage_in(home: &Path, now_secs: i64) -> AiUsage {
    let Ok(text) = std::fs::read_to_string(usage_path_in(home)) else {
        return AiUsage::default();
    };
    parse_ai_usage(&text, now_secs)
}

fn write_atomic_file(dir: &Path, file: &str, text: &str, mode: Option<u32>) -> Result<(), String> {
    use std::io::Write;

    std::fs::create_dir_all(dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    let path = dir.join(file);
    let tmp = dir.join(format!("{file}.tmp.{}", std::process::id()));

    let write_res = (|| -> std::io::Result<()> {
        #[cfg(unix)]
        let mut f = {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create(true).truncate(true);
            if let Some(m) = mode {
                opts.mode(m);
            }
            let f = opts.open(&tmp)?;
            if let Some(m) = mode {
                f.set_permissions(std::fs::Permissions::from_mode(m))?;
            }
            f
        };
        #[cfg(not(unix))]
        let mut f = {
            let _ = mode;
            std::fs::File::create(&tmp)?
        };
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, &path)
    })();

    if let Err(e) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("{} を書けません: {e}", path.display()));
    }
    Ok(())
}

enum ResetTz {
    Local,
    Fixed(FixedOffset),
    Tzif(TzifTable),
}

struct TzifTable {
    transitions: Vec<(i64, i32)>,
    default_offset: i32,
}

impl TzifTable {
    fn offset_at_utc(&self, utc_secs: i64) -> i32 {
        let pos = self.transitions.partition_point(|&(t, _)| t <= utc_secs);
        if pos == 0 {
            self.default_offset
        } else {
            self.transitions[pos - 1].1
        }
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        let (version, v1_end, v1_table) = Self::parse_v1(bytes)?;
        if version >= b'2' {
            if let Some(v2_table) = Self::parse_v2(&bytes[v1_end..]) {
                return Some(v2_table);
            }
        }
        Some(v1_table)
    }

    fn read_header(bytes: &[u8]) -> Option<(u8, [usize; 6])> {
        if bytes.len() < 44 || &bytes[0..4] != b"TZif" {
            return None;
        }
        let version = bytes[4];
        let mut counts = [0usize; 6];
        for (i, slot) in counts.iter_mut().enumerate() {
            let start = 20 + i * 4;
            let val = u32::from_be_bytes(bytes[start..start + 4].try_into().ok()?);
            *slot = usize::try_from(val).ok()?;
        }
        Some((version, counts))
    }

    fn parse_v1(bytes: &[u8]) -> Option<(u8, usize, Self)> {
        let (version, [isutcnt, isstdcnt, leapcnt, timecnt, typecnt, charcnt]) =
            Self::read_header(bytes)?;
        if typecnt == 0 {
            return None;
        }
        let mut off = 44usize;
        let trans_bytes = timecnt.checked_mul(4)?;
        let type_bytes = typecnt.checked_mul(6)?;
        let leap_bytes = leapcnt.checked_mul(8)?;
        let total_end = off
            .checked_add(trans_bytes)?
            .checked_add(timecnt)?
            .checked_add(type_bytes)?
            .checked_add(charcnt)?
            .checked_add(leap_bytes)?
            .checked_add(isstdcnt)?
            .checked_add(isutcnt)?;
        if bytes.len() < total_end {
            return None;
        }

        let trans_slice = &bytes[off..off + trans_bytes];
        off += trans_bytes;
        let idx_slice = &bytes[off..off + timecnt];
        off += timecnt;
        let ttinfo_slice = &bytes[off..off + type_bytes];

        let mut offsets = Vec::with_capacity(typecnt);
        for chunk in ttinfo_slice.as_chunks::<6>().0 {
            offsets.push(i32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        let default_offset = offsets[0];
        let mut transitions = Vec::with_capacity(timecnt);
        for (i, &chunk) in trans_slice.as_chunks::<4>().0.iter().enumerate() {
            let t = i64::from(i32::from_be_bytes(chunk));
            let idx = usize::from(idx_slice[i]);
            let utoff = *offsets.get(idx)?;
            transitions.push((t, utoff));
        }

        Some((
            version,
            total_end,
            Self {
                transitions,
                default_offset,
            },
        ))
    }

    fn parse_v2(bytes: &[u8]) -> Option<Self> {
        let (_version, [_isutcnt, _isstdcnt, _leapcnt, timecnt, typecnt, _charcnt]) =
            Self::read_header(bytes)?;
        if typecnt == 0 {
            return None;
        }
        let mut off = 44usize;
        let trans_bytes = timecnt.checked_mul(8)?;
        let type_bytes = typecnt.checked_mul(6)?;
        let needed = off
            .checked_add(trans_bytes)?
            .checked_add(timecnt)?
            .checked_add(type_bytes)?;
        if bytes.len() < needed {
            return None;
        }

        let trans_slice = &bytes[off..off + trans_bytes];
        off += trans_bytes;
        let idx_slice = &bytes[off..off + timecnt];
        off += timecnt;
        let ttinfo_slice = &bytes[off..off + type_bytes];

        let mut offsets = Vec::with_capacity(typecnt);
        for chunk in ttinfo_slice.as_chunks::<6>().0 {
            offsets.push(i32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        let default_offset = offsets[0];
        let mut transitions = Vec::with_capacity(timecnt);
        for (i, &chunk) in trans_slice.as_chunks::<8>().0.iter().enumerate() {
            let t = i64::from_be_bytes(chunk);
            let idx = usize::from(idx_slice[i]);
            let utoff = *offsets.get(idx)?;
            transitions.push((t, utoff));
        }

        Some(Self {
            transitions,
            default_offset,
        })
    }
}

fn is_valid_tz_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+' | b'.'))
}

fn resolve_tz(name: &str) -> Option<ResetTz> {
    let trimmed = name.trim();
    if trimmed.eq_ignore_ascii_case("utc") || trimmed.eq_ignore_ascii_case("gmt") {
        return FixedOffset::east_opt(0).map(ResetTz::Fixed);
    }
    if !is_valid_tz_name(trimmed) {
        return None;
    }
    let path = Path::new("/usr/share/zoneinfo").join(trimmed);
    let bytes = std::fs::read(&path).ok()?;
    TzifTable::parse(&bytes).map(ResetTz::Tzif)
}

impl ResetTz {
    fn utc_to_naive(&self, utc: DateTime<Utc>) -> Option<NaiveDateTime> {
        match self {
            Self::Local => Some(utc.with_timezone(&Local).naive_local()),
            Self::Fixed(off) => Some(utc.with_timezone(off).naive_local()),
            Self::Tzif(table) => {
                let off = FixedOffset::east_opt(table.offset_at_utc(utc.timestamp()))?;
                Some(utc.with_timezone(&off).naive_local())
            }
        }
    }

    fn naive_to_timestamp(&self, naive: NaiveDateTime) -> Option<i64> {
        match self {
            Self::Local => {
                let dt = Local
                    .from_local_datetime(&naive)
                    .earliest()
                    .or_else(|| Local.from_local_datetime(&naive).latest())?;
                Some(dt.timestamp())
            }
            Self::Fixed(off) => Some(off.from_local_datetime(&naive).single()?.timestamp()),
            Self::Tzif(table) => {
                let approx = naive.and_utc().timestamp();
                let off1 = table.offset_at_utc(approx);
                let cand1 = approx - i64::from(off1);
                let off2 = table.offset_at_utc(cand1);
                Some(if off2 == off1 {
                    cand1
                } else {
                    approx - i64::from(off2)
                })
            }
        }
    }
}

fn strip_ansi(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            let mut j = i + 2;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b';') {
                j += 1;
            }
            if j < bytes.len() && bytes[j].is_ascii_alphabetic() {
                i = j + 1;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_owned())
}

fn month_number(word: &str) -> Option<u32> {
    if word.len() < 3 || !word.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    match word[..3].to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn to_24h(hour: u32, ampm: Option<&str>) -> Option<u32> {
    match ampm {
        None => (hour <= 23).then_some(hour),
        Some(ap) if ap.eq_ignore_ascii_case("am") => {
            if !(1..=12).contains(&hour) {
                return None;
            }
            Some(if hour == 12 { 0 } else { hour })
        }
        Some(ap) if ap.eq_ignore_ascii_case("pm") => {
            if !(1..=12).contains(&hour) {
                return None;
            }
            Some(if hour == 12 { 12 } else { hour + 12 })
        }
        Some(_) => None,
    }
}

/// Parses a time expression from 1 or 2 whitespace-separated tokens:
/// e.g. `["11am"]`, `["11:30pm"]`, `["11", "am"]`, `["11:30", "PM"]`, `["14:00"]`, `["3"]`.
fn parse_time_tokens(tokens: &[&str]) -> Option<(u32, u32)> {
    let (time_part, ampm) = match tokens {
        [single] => {
            let lower = single.to_ascii_lowercase();
            if let Some(prefix) = lower.strip_suffix("am") {
                (&single[..prefix.len()], Some("am"))
            } else if let Some(prefix) = lower.strip_suffix("pm") {
                (&single[..prefix.len()], Some("pm"))
            } else {
                (*single, None)
            }
        }
        [first, second]
            if second.eq_ignore_ascii_case("am") || second.eq_ignore_ascii_case("pm") =>
        {
            (*first, Some(*second))
        }
        _ => return None,
    };

    let (hour_str, min_str) = match time_part.split_once(':') {
        Some((h, m)) => {
            if m.len() != 2 || !m.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (h, Some(m))
        }
        None => (time_part, None),
    };
    if hour_str.is_empty() || hour_str.len() > 2 || !hour_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let raw_hour: u32 = hour_str.parse().ok()?;
    let hour = to_24h(raw_hour, ampm)?;
    let minute: u32 = match min_str {
        Some(m) => m.parse().ok()?,
        None => 0,
    };
    if minute >= 60 {
        return None;
    }
    Some((hour, minute))
}

fn split_trailing_tz(reset_str: &str) -> (&str, Option<&str>) {
    let trimmed = reset_str.trim_end();
    let Some(without_close) = trimmed.strip_suffix(')') else {
        return (reset_str, None);
    };
    let Some(open_idx) = without_close.rfind('(') else {
        return (reset_str, None);
    };
    let inner = &without_close[open_idx + 1..];
    if inner.is_empty() || inner.contains('(') || inner.contains(')') {
        return (reset_str, None);
    }
    (without_close[..open_idx].trim(), Some(inner.trim()))
}

fn parse_reset_str(reset_str: &str, now_utc: DateTime<Utc>) -> Option<i64> {
    let (body, tz_name) = split_trailing_tz(reset_str);
    let tz = tz_name.and_then(resolve_tz).unwrap_or(ResetTz::Local);

    let cleaned = body.replace(',', " ");
    let raw_tokens: Vec<&str> = cleaned.split_whitespace().collect();
    // Remove standalone "at" tokens (case-insensitive) when between other tokens, matching `\s+at\s+`.
    let mut tokens: Vec<&str> = Vec::with_capacity(raw_tokens.len());
    for (idx, &tok) in raw_tokens.iter().enumerate() {
        if idx > 0 && idx + 1 < raw_tokens.len() && tok.eq_ignore_ascii_case("at") {
            continue;
        }
        tokens.push(tok);
    }
    if tokens.is_empty() {
        return None;
    }

    let now_tz = tz.utc_to_naive(now_utc)?;

    if let Some(month) = month_number(tokens[0]) {
        if tokens.len() < 2 {
            return None;
        }
        let day_str = tokens[1];
        if day_str.is_empty() || day_str.len() > 2 || !day_str.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let day: u32 = day_str.parse().ok()?;
        let mut rest = &tokens[2..];

        let year: Option<i32> = if let Some(&first) = rest.first() {
            if first.len() == 4 && first.bytes().all(|b| b.is_ascii_digit()) {
                rest = &rest[1..];
                Some(first.parse().ok()?)
            } else {
                None
            }
        } else {
            None
        };

        let (hour, minute) = if rest.is_empty() {
            (0, 0)
        } else {
            parse_time_tokens(rest)?
        };
        let time = NaiveTime::from_hms_opt(hour, minute, 0)?;

        let naive = if let Some(y) = year {
            NaiveDate::from_ymd_opt(y, month, day)?.and_time(time)
        } else {
            let y = now_tz.year();
            let date = NaiveDate::from_ymd_opt(y, month, day)
                .or_else(|| NaiveDate::from_ymd_opt(y + 1, month, day))?;
            let dt = date.and_time(time);
            if dt < now_tz - Duration::days(30) {
                NaiveDate::from_ymd_opt(dt.year() + 1, month, day)?.and_time(time)
            } else if dt > now_tz + Duration::days(300) {
                NaiveDate::from_ymd_opt(dt.year() - 1, month, day)?.and_time(time)
            } else {
                dt
            }
        };
        return tz.naive_to_timestamp(naive);
    }

    // Pattern 2: Time only (today, or tomorrow if <= now)
    if let Some((hour, minute)) = parse_time_tokens(&tokens) {
        let time = NaiveTime::from_hms_opt(hour, minute, 0)?;
        let mut date = now_tz.date();
        let mut dt = date.and_time(time);
        if dt <= now_tz {
            date = date.succ_opt()?;
            dt = date.and_time(time);
        }
        return tz.naive_to_timestamp(dt);
    }

    None
}

/// Finds `(\d+(?:\.\d+)?)%\s*used` followed by `resets\s+([^\n]+)` in `text`.
/// When `single_line` is true, both must appear on the same line.
fn extract_percent_and_reset(text: &str, single_line: bool) -> Option<(u32, String)> {
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let lower_bytes = lower.as_bytes();

    let mut search_from = 0usize;
    while let Some(rel_pct) = lower[search_from..].find('%') {
        let pct_idx = search_from + rel_pct;
        search_from = pct_idx + 1;

        let mut num_start = pct_idx;
        let mut saw_dot = false;
        let mut saw_digit = false;
        while num_start > 0 {
            let b = bytes[num_start - 1];
            if b.is_ascii_digit() {
                saw_digit = true;
                num_start -= 1;
            } else if b == b'.' && !saw_dot && saw_digit {
                saw_dot = true;
                num_start -= 1;
            } else {
                break;
            }
        }
        if !saw_digit || bytes[num_start] == b'.' {
            continue;
        }
        let num_str = &text[num_start..pct_idx];
        let Ok(pct_val) = num_str.parse::<f64>() else {
            continue;
        };
        if !pct_val.is_finite() || pct_val < 0.0 {
            continue;
        }

        let mut after_pct = pct_idx + 1;
        while after_pct < lower_bytes.len() {
            let b = lower_bytes[after_pct];
            if b == b' ' || b == b'\t' || (!single_line && matches!(b, b'\r' | b'\n')) {
                after_pct += 1;
            } else {
                break;
            }
        }
        if !lower[after_pct..].starts_with("used") {
            continue;
        }
        let after_used = after_pct + 4;

        let rest_region = if single_line {
            let end = lower[after_used..]
                .find('\n')
                .map_or(text.len(), |n| after_used + n);
            &text[after_used..end]
        } else {
            &text[after_used..]
        };
        let rest_lower = rest_region.to_ascii_lowercase();
        let mut r_from = 0usize;
        while let Some(r_rel) = rest_lower[r_from..].find("resets") {
            let after_resets = r_from + r_rel + "resets".len();
            let rest_bytes = rest_region.as_bytes();
            let mut ws_end = after_resets;
            while ws_end < rest_bytes.len() && rest_bytes[ws_end].is_ascii_whitespace() {
                if single_line && rest_bytes[ws_end] == b'\n' {
                    break;
                }
                ws_end += 1;
            }
            if ws_end > after_resets {
                let line_end = rest_region[ws_end..]
                    .find('\n')
                    .map_or(rest_region.len(), |n| ws_end + n);
                let reset_raw = rest_region[ws_end..line_end].trim_end_matches('\r');
                if !reset_raw.is_empty() {
                    let used_percent = pct_val.round() as u32;
                    return Some((used_percent, reset_raw.to_owned()));
                }
            }
            r_from = after_resets;
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ClaudeParsedUsage {
    weekly: AiUsageEntry,
    session: Option<SessionUsage>,
}

fn extract_usage_section(
    clean: &str,
    lower: &str,
    needle: &str,
    stop_before: Option<&str>,
    now_utc: DateTime<Utc>,
) -> Option<(u32, i64)> {
    let idx = lower.find(needle)?;
    let end_limit = stop_before
        .and_then(|s| {
            lower[idx + needle.len()..]
                .find(s)
                .map(|rel| idx + needle.len() + rel)
        })
        .unwrap_or(clean.len());
    let region = &clean[idx..end_limit];

    let line_end = region.find('\n').unwrap_or(region.len());
    let found = extract_percent_and_reset(&region[..line_end], true).or_else(|| {
        let snippet: String = region.chars().take(300).collect();
        extract_percent_and_reset(&snippet, false)
    })?;

    let (used_percent, reset_raw) = found;
    let reset_part = reset_raw.split('·').next()?.trim();
    let resets_at = parse_reset_str(reset_part, now_utc)?;
    Some((used_percent, resets_at))
}

fn extract_percent_only(text: &str, single_line: bool) -> Option<u32> {
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let lower_bytes = lower.as_bytes();

    let mut search_from = 0usize;
    while let Some(rel_pct) = lower[search_from..].find('%') {
        let pct_idx = search_from + rel_pct;
        search_from = pct_idx + 1;

        let mut num_start = pct_idx;
        let mut saw_dot = false;
        let mut saw_digit = false;
        while num_start > 0 {
            let b = bytes[num_start - 1];
            if b.is_ascii_digit() {
                saw_digit = true;
                num_start -= 1;
            } else if b == b'.' && !saw_dot && saw_digit {
                saw_dot = true;
                num_start -= 1;
            } else {
                break;
            }
        }
        if !saw_digit || bytes[num_start] == b'.' {
            continue;
        }
        let Ok(pct_val) = text[num_start..pct_idx].parse::<f64>() else {
            continue;
        };
        if !pct_val.is_finite() || pct_val < 0.0 {
            continue;
        }

        let mut after_pct = pct_idx + 1;
        while after_pct < lower_bytes.len() {
            let b = lower_bytes[after_pct];
            if b == b' ' || b == b'\t' || (!single_line && matches!(b, b'\r' | b'\n')) {
                after_pct += 1;
            } else {
                break;
            }
        }
        if lower[after_pct..].starts_with("used") {
            return Some(pct_val.round() as u32);
        }
    }
    None
}

fn extract_session_section(
    clean: &str,
    lower: &str,
    now_utc: DateTime<Utc>,
) -> Option<SessionUsage> {
    let needle = "current session";
    let idx = lower.find(needle)?;
    let end_limit = lower[idx + needle.len()..]
        .find("current week")
        .map(|rel| idx + needle.len() + rel)
        .unwrap_or(clean.len());
    let region = &clean[idx..end_limit];
    let region_lower = &lower[idx..end_limit];

    if region_lower.contains("resets") {
        let (used_percent, resets_at) =
            extract_usage_section(clean, lower, needle, Some("current week"), now_utc)?;
        return Some(SessionUsage {
            used_percent,
            resets_at: Some(resets_at),
        });
    }

    // Claude CLI omits `· resets ...` when the 5-hour session is unused (`0% used`, #2371).
    let line_end = region.find('\n').unwrap_or(region.len());
    let used_percent = extract_percent_only(&region[..line_end], true).or_else(|| {
        let snippet: String = region.chars().take(300).collect();
        extract_percent_only(&snippet, false)
    })?;
    Some(SessionUsage {
        used_percent,
        resets_at: None,
    })
}

fn parse_claude_usage(raw_json: &str, now_utc: DateTime<Utc>) -> Option<ClaudeParsedUsage> {
    let payload: Value = serde_json::from_str(raw_json).ok()?;
    let text = payload.as_object()?.get("result")?.as_str()?;
    let clean = strip_ansi(text);
    let lower = clean.to_ascii_lowercase();

    let (used_percent, resets_at) = extract_usage_section(
        &clean,
        &lower,
        "current week (all models)",
        Some("current session"),
        now_utc,
    )?;
    let session = extract_session_section(&clean, &lower, now_utc);

    Some(ClaudeParsedUsage {
        weekly: AiUsageEntry {
            used_percent,
            resets_at,
            updated_at: now_utc.timestamp(),
            session: None,
        },
        session,
    })
}

fn parse_iso_timestamp(reset_str: &str) -> Option<i64> {
    let s = reset_str.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp());
    }
    // Fallback for naive ISO timestamps (treated as UTC, matching previous Python script).
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
    ] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(naive.and_utc().timestamp());
        }
    }
    None
}

/// `(used_percent, resets_at)` of one bucket of `agy -p /usage`: `remaining_fraction` must be a number in
/// 0..=1 and `reset_time` a time.
fn antigravity_bucket(bucket: &serde_json::Map<String, Value>) -> Option<(u32, i64)> {
    let rem = bucket.get("remaining_fraction")?.as_f64()?;
    if !rem.is_finite() || !(0.0..=1.0).contains(&rem) {
        return None;
    }
    let resets_at = parse_iso_timestamp(bucket.get("reset_time")?.as_str()?)?;
    let used_percent = ((1.0 - rem) * 100.0).round().clamp(0.0, 100.0) as u32;
    Some((used_percent, resets_at))
}

/// Reads `gemini-weekly` and, from the same group, `gemini-5h` (#2154). The `3p-*` buckets of
/// "Claude and GPT models" are not read: they have no reset time while unused. A `gemini-5h` that is
/// missing or invalid leaves `session` empty and keeps the weekly value.
fn parse_antigravity_usage(raw_json: &str, now_secs: i64) -> Option<AiUsageEntry> {
    let payload: Value = serde_json::from_str(raw_json).ok()?;
    let groups = payload
        .as_object()?
        .get("command")?
        .as_object()?
        .get("data")?
        .as_object()?
        .get("groups")?
        .as_array()?;

    let (weekly, five_hour) = groups.iter().find_map(|g| {
        let buckets = g.as_object()?.get("buckets")?.as_array()?;
        let by_id = |id: &str| {
            buckets.iter().find_map(|b| {
                let obj = b.as_object()?;
                (obj.get("id").and_then(Value::as_str) == Some(id)).then_some(obj)
            })
        };
        Some((by_id("gemini-weekly")?, by_id("gemini-5h")))
    })?;

    let (used_percent, resets_at) = antigravity_bucket(weekly)?;
    let session = five_hour
        .and_then(antigravity_bucket)
        .map(|(used_percent, resets_at)| SessionUsage {
            used_percent,
            resets_at: Some(resets_at),
        });
    Some(AiUsageEntry {
        used_percent,
        resets_at,
        updated_at: now_secs,
        session,
    })
}

const CLAUDE_PROFILES_FOLDERS: [&str; 3] = [".config", "claude", "profiles"];
const CLAUDE_STATE_FILE: &str = ".claude.json";

/// One Claude Code config folder: `~/.claude` (`profile: None`, whose state is `~/.claude.json`
/// and which runs with no `CLAUDE_CONFIG_DIR`) or the profile `~/.config/claude/profiles/{name}`
/// (whose state is `{folder}/.claude.json` and which runs with `CLAUDE_CONFIG_DIR={folder}`).
#[derive(Debug, Clone, PartialEq, Eq)]
struct ClaudeConfig {
    profile: Option<String>,
    config_dir: Option<PathBuf>,
    state_file: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ClaudeAccount {
    uuid: String,
    email: String,
    plan: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AccountQuery {
    account: ClaudeAccount,
    profiles: Vec<String>,
    config_dirs: Vec<Option<PathBuf>>,
}

pub fn claude_profiles_dir(home: &Path) -> PathBuf {
    CLAUDE_PROFILES_FOLDERS
        .iter()
        .fold(home.to_path_buf(), |dir, name| dir.join(name))
}

pub fn claude_profile_dirs_in(home: &Path) -> Vec<(String, PathBuf)> {
    let profiles_dir = claude_profiles_dir(home);
    let mut profiles: Vec<(String, PathBuf)> = std::fs::read_dir(&profiles_dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter_map(|entry| {
                    let name = entry.file_name().into_string().ok()?;
                    let path = entry.path();
                    (!name.starts_with('.') && path.is_dir()).then_some((name, path))
                })
                .collect()
        })
        .unwrap_or_default();
    profiles.sort();
    profiles
}

fn claude_configs_in(home: &Path) -> Vec<ClaudeConfig> {
    let mut configs = vec![ClaudeConfig {
        profile: None,
        config_dir: None,
        state_file: home.join(CLAUDE_STATE_FILE),
    }];
    configs.extend(
        claude_profile_dirs_in(home)
            .into_iter()
            .map(|(name, path)| ClaudeConfig {
                profile: Some(name),
                state_file: path.join(CLAUDE_STATE_FILE),
                config_dir: Some(path),
            }),
    );
    configs
}

fn plan_of(oauth: &serde_json::Map<String, Value>) -> Option<String> {
    if let Some(name) = oauth
        .get("planDisplayName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(name.to_owned());
    }
    (oauth.get("organizationType").and_then(Value::as_str) == Some("claude_team"))
        .then(|| "Team".to_owned())
}

fn parse_claude_account_state(text: &str) -> Option<ClaudeAccount> {
    let payload: Value = serde_json::from_str(text).ok()?;
    let oauth = payload.get("oauthAccount")?.as_object()?;
    let uuid = oauth
        .get("accountUuid")?
        .as_str()
        .filter(|s| !s.is_empty())?;
    let email = oauth
        .get("emailAddress")
        .and_then(Value::as_str)
        .unwrap_or_default();
    Some(ClaudeAccount {
        uuid: uuid.to_owned(),
        email: email.to_owned(),
        plan: plan_of(oauth),
    })
}

/// Config folders of an account are tried in discovery order (`~/.claude` first) until one returns usage (#2371).
fn group_by_account(found: Vec<(ClaudeConfig, ClaudeAccount)>) -> Vec<AccountQuery> {
    let mut queries: Vec<AccountQuery> = Vec::new();
    for (config, account) in found {
        let query = match queries.iter_mut().find(|q| q.account.uuid == account.uuid) {
            Some(query) => query,
            None => {
                queries.push(AccountQuery {
                    account,
                    profiles: Vec::new(),
                    config_dirs: Vec::new(),
                });
                queries.last_mut().expect("just pushed")
            }
        };
        if !query.config_dirs.contains(&config.config_dir) {
            query.config_dirs.push(config.config_dir);
        }
        if let Some(profile) = config.profile {
            query.profiles.push(profile);
        }
    }
    queries
}

fn account_queries_in(home: &Path) -> Vec<AccountQuery> {
    let found = claude_configs_in(home)
        .into_iter()
        .filter_map(|config| {
            let text = std::fs::read_to_string(&config.state_file).ok()?;
            let account = parse_claude_account_state(&text)?;
            Some((config, account))
        })
        .collect();
    group_by_account(found)
}

/// An account whose run failed keeps the usage the file held, with the time it was fetched; an account with neither is left out, and accounts no longer found in any config folder are dropped.
fn merge_claude_accounts(
    queries: &[AccountQuery],
    fetched: Vec<Option<ClaudeParsedUsage>>,
    previous: &[ClaudeAccountUsage],
) -> Vec<ClaudeAccountUsage> {
    queries
        .iter()
        .zip(fetched)
        .filter_map(|(query, parsed)| {
            let parsed = parsed.or_else(|| {
                previous
                    .iter()
                    .find(|p| p.account_uuid == query.account.uuid)
                    .map(|p| ClaudeParsedUsage {
                        weekly: AiUsageEntry {
                            used_percent: p.used_percent,
                            resets_at: p.resets_at,
                            updated_at: p.updated_at,
                            session: None,
                        },
                        session: p.session.clone(),
                    })
            })?;
            Some(ClaudeAccountUsage {
                account_uuid: query.account.uuid.clone(),
                email: query.account.email.clone(),
                plan: query.account.plan.clone(),
                profiles: query.profiles.clone(),
                used_percent: parsed.weekly.used_percent,
                resets_at: parsed.weekly.resets_at,
                updated_at: parsed.weekly.updated_at,
                session: parsed.session,
            })
        })
        .collect()
}

fn extended_path(home: &Path, existing: Option<&OsStr>) -> OsString {
    let mut dirs = vec![
        home.join(".local").join("bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    if let Some(current) = existing {
        dirs.extend(std::env::split_paths(current));
    }
    std::env::join_paths(dirs)
        .unwrap_or_else(|_| OsString::from("/opt/homebrew/bin:/usr/local/bin"))
}

fn process_running(name: &str, path_env: &OsStr) -> bool {
    Command::new("pgrep")
        .args(["-x", name])
        .env("PATH", path_env)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn run_cli_stdout_with(
    program: &str,
    args: &[&str],
    path_env: &OsStr,
    envs: &[(&str, Option<&OsStr>)],
    limit: usize,
    timeout: std::time::Duration,
) -> Option<String> {
    let mut command = Command::new(program);
    command.args(args).env("PATH", path_env);
    for (key, value) in envs {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let output = child.stdout.take()?;
    let (out_tx, out_rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut limited = output.take(limit as u64);
        let _ = limited.read_to_end(&mut kept);
        let _ = out_tx.send(kept);
        let _ = std::io::copy(&mut limited.into_inner(), &mut std::io::sink());
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let bytes = out_rx.recv_timeout(CLI_OUTPUT_WAIT).ok()?;
    let stdout = String::from_utf8_lossy(&bytes);
    let trimmed = stdout.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn run_cli_stdout(
    program: &str,
    args: &[&str],
    path_env: &OsStr,
    envs: &[(&str, Option<&OsStr>)],
) -> Option<String> {
    run_cli_stdout_with(program, args, path_env, envs, CLI_STDOUT_LIMIT, CLI_TIMEOUT)
}

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn codex_auth_path(home: &Path, codex_home: Option<&OsStr>) -> PathBuf {
    let dir = codex_home
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    dir.join("auth.json")
}

fn format_codex_plan_type(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "free" => "Free".to_owned(),
        "plus" => "Plus".to_owned(),
        "pro" => "Pro".to_owned(),
        "team" => "Team".to_owned(),
        "business" => "Business".to_owned(),
        "enterprise" => "Enterprise".to_owned(),
        "edu" => "Edu".to_owned(),
        _ => {
            let mut chars = trimmed.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CodexAccountMeta {
    account_id: Option<String>,
    email: String,
    plan_type: String,
}

fn parse_codex_account_read(result: &Value) -> Option<CodexAccountMeta> {
    let account = result.get("account")?.as_object()?;
    if account.get("type").and_then(Value::as_str) != Some("chatgpt") {
        return None;
    }
    let email = account
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let plan_type = account
        .get("planType")
        .and_then(Value::as_str)
        .map(format_codex_plan_type)
        .unwrap_or_default();
    let account_id = result
        .get("workspaceRouting")
        .and_then(Value::as_object)
        .and_then(|w| w.get("chatgptAccountId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    Some(CodexAccountMeta {
        account_id,
        email,
        plan_type,
    })
}

fn parse_codex_window(window: &Value, now_secs: i64) -> Option<(u32, i64)> {
    let obj = window.as_object()?;
    let pct = obj.get("usedPercent")?.as_f64()?;
    if !pct.is_finite() || pct < 0.0 {
        return None;
    }
    let resets_at = obj.get("resetsAt")?.as_i64()?;
    if resets_at <= now_secs {
        return None;
    }
    let used_percent = pct.round().clamp(0.0, 100.0) as u32;
    Some((used_percent, resets_at))
}

fn parse_codex_rate_limits(
    meta: &CodexAccountMeta,
    result: &Value,
    now_secs: i64,
) -> Option<CodexAccountUsage> {
    let rl = result.get("rateLimits")?.as_object()?;
    let (used_percent, resets_at) = parse_codex_window(rl.get("secondary")?, now_secs)?;
    let session = rl
        .get("primary")
        .and_then(|w| parse_codex_window(w, now_secs))
        .map(|(used_percent, resets_at)| SessionUsage {
            used_percent,
            resets_at: Some(resets_at),
        });
    let account_id = meta
        .account_id
        .clone()
        .or_else(|| {
            rl.get("accountId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| meta.email.to_ascii_lowercase());
    if account_id.is_empty() && meta.email.is_empty() {
        return None;
    }
    Some(CodexAccountUsage {
        account_id,
        email: meta.email.clone(),
        plan_type: meta.plan_type.clone(),
        used_percent,
        resets_at,
        updated_at: now_secs,
        session,
    })
}

fn read_rpc_response(
    rx: &mpsc::Receiver<String>,
    expected_id: u64,
    deadline: Instant,
) -> Option<Value> {
    loop {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        let line = rx.recv_timeout(remaining).ok()?;
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if val.get("id").and_then(Value::as_u64) != Some(expected_id) {
            continue;
        }
        if val.get("error").is_some_and(|e| !e.is_null()) {
            return None;
        }
        return val.get("result").cloned();
    }
}

fn fetch_codex_usage_with(
    path_env: &OsStr,
    codex_home: Option<&OsStr>,
    now_secs: i64,
    timeout: std::time::Duration,
) -> Option<CodexAccountUsage> {
    let mut command = Command::new("codex");
    command
        .args(["app-server", "--stdio"])
        .env("PATH", path_env);
    if let Some(dir) = codex_home.filter(|v| !v.is_empty()) {
        command.env("CODEX_HOME", dir);
    }
    let child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut guard = ChildGuard(child);
    let mut stdin = guard.0.stdin.take()?;
    let stdout = guard.0.stdout.take()?;

    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout.take(CLI_STDOUT_LIMIT as u64));
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok_and(|n| n > 0) {
            let trimmed = line.trim().to_owned();
            line.clear();
            if !trimmed.is_empty() && tx.send(trimmed).is_err() {
                break;
            }
        }
    });

    let deadline = Instant::now() + timeout;
    let send = |stdin: &mut std::process::ChildStdin, msg: &str| -> Option<()> {
        stdin.write_all(msg.as_bytes()).ok()?;
        stdin.write_all(b"\n").ok()?;
        stdin.flush().ok()
    };

    send(
        &mut stdin,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"tsunagiai","version":"0.0.0"}}}"#,
    )?;
    read_rpc_response(&rx, 1, deadline)?;

    send(&mut stdin, r#"{"jsonrpc":"2.0","method":"initialized"}"#)?;

    send(
        &mut stdin,
        r#"{"jsonrpc":"2.0","id":2,"method":"account/read","params":{"refreshToken":false}}"#,
    )?;
    let account_result = read_rpc_response(&rx, 2, deadline)?;
    let meta = parse_codex_account_read(&account_result)?;

    send(
        &mut stdin,
        r#"{"jsonrpc":"2.0","id":3,"method":"account/rateLimits/read","params":{}}"#,
    )?;
    let rate_limits_result = read_rpc_response(&rx, 3, deadline)?;
    drop(stdin);
    parse_codex_rate_limits(&meta, &rate_limits_result, now_secs)
}

fn merge_and_write_usage_in(
    home: &Path,
    now_secs: i64,
    claude_accounts: Option<Vec<ClaudeAccountUsage>>,
    codex_accounts: Option<Vec<CodexAccountUsage>>,
    antigravity: Option<AiUsageEntry>,
) -> Result<(), String> {
    if claude_accounts.is_none() && codex_accounts.is_none() && antigravity.is_none() {
        return Ok(());
    }
    let mut map = match std::fs::read_to_string(usage_path_in(home)) {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(m)) => m,
            _ => serde_json::Map::new(),
        },
        Err(_) => serde_json::Map::new(),
    };
    map.insert("updatedAt".to_owned(), Value::from(now_secs));
    if let Some(accounts) = claude_accounts {
        let val = serde_json::to_value(accounts)
            .map_err(|e| format!("Claude 使用量の JSON 化に失敗しました: {e}"))?;
        map.insert("claudeAccounts".to_owned(), val);
        // The single `claude` entry of before #1761 is replaced by the accounts.
        map.remove("claude");
    }
    if let Some(accounts) = codex_accounts {
        let val = serde_json::to_value(accounts)
            .map_err(|e| format!("Codex 使用量の JSON 化に失敗しました: {e}"))?;
        map.insert("codexAccounts".to_owned(), val);
    }
    if let Some(entry) = antigravity {
        let val = serde_json::to_value(entry)
            .map_err(|e| format!("Antigravity 使用量の JSON 化に失敗しました: {e}"))?;
        map.insert("antigravity".to_owned(), val);
    }
    let serialized = serde_json::to_string(&Value::Object(map))
        .map_err(|e| format!("AI 使用量の JSON 化に失敗しました: {e}"))?;
    write_atomic_file(&data_dir_in(home), USAGE_FILE, &serialized, Some(0o600))
}

fn run_fetch_with_codex_home(
    home: &Path,
    path_env: &OsStr,
    codex_home: Option<&OsStr>,
    now_utc: DateTime<Utc>,
) -> Result<(), String> {
    // Claude is queried at every run: `pgrep -x claude` sees only the CLI, so it skipped the runs while only Claude Desktop was in use and left a stale value (#2406).
    let queries = account_queries_in(home);
    let run_codex = codex_auth_path(home, codex_home).is_file();
    let run_agy = process_running("agy", path_env);
    let now_secs = now_utc.timestamp();
    let (fetched, codex, antigravity) = std::thread::scope(|s| {
        let claude_handles: Vec<_> = queries
            .iter()
            .map(|query| {
                s.spawn(move || {
                    query.config_dirs.iter().find_map(|dir| {
                        let config_dir = dir.as_deref().map(Path::as_os_str);
                        run_cli_stdout(
                            "claude",
                            &[
                                "-p",
                                "/usage",
                                "--output-format",
                                "json",
                                "--no-session-persistence",
                            ],
                            path_env,
                            &[("CLAUDE_CONFIG_DIR", config_dir)],
                        )
                        .and_then(|out| parse_claude_usage(&out, now_utc))
                    })
                })
            })
            .collect();
        let codex_handle = run_codex.then(|| {
            s.spawn(|| fetch_codex_usage_with(path_env, codex_home, now_secs, CLI_TIMEOUT))
        });
        let agy_handle = run_agy.then(|| {
            s.spawn(|| {
                run_cli_stdout(
                    "agy",
                    &["-p", "/usage", "--output-format", "json"],
                    path_env,
                    &[],
                )
                .and_then(|out| parse_antigravity_usage(&out, now_secs))
            })
        });
        let fetched: Vec<Option<ClaudeParsedUsage>> = claude_handles
            .into_iter()
            .map(|h| h.join().ok().flatten())
            .collect();
        let codex = codex_handle.and_then(|h| h.join().ok().flatten());
        let antigravity = agy_handle.and_then(|h| h.join().ok().flatten());
        (fetched, codex, antigravity)
    });

    // Nothing of Claude is written unless at least one account answered.
    let claude_accounts = fetched.iter().any(Option::is_some).then(|| {
        let previous = read_ai_usage_in(home, now_secs).claude_accounts;
        merge_claude_accounts(&queries, fetched, &previous)
    });
    let codex_accounts = codex.map(|account| vec![account]);
    merge_and_write_usage_in(home, now_secs, claude_accounts, codex_accounts, antigravity)
}

#[cfg(test)]
fn run_fetch_in(home: &Path, path_env: &OsStr, now_utc: DateTime<Utc>) -> Result<(), String> {
    run_fetch_with_codex_home(home, path_env, None, now_utc)
}

pub fn run_fetch() -> Result<(), String> {
    let home = home_dir()?;
    let path_env = extended_path(&home, std::env::var_os("PATH").as_deref());
    let codex_home = std::env::var_os("CODEX_HOME");
    run_fetch_with_codex_home(&home, &path_env, codex_home.as_deref(), Utc::now())
}

#[cfg(any(target_os = "macos", test))]
fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

#[cfg(any(target_os = "macos", test))]
fn resolve_mcp_program_path_from(
    current_exe: Option<&Path>,
    home: &Path,
) -> Result<PathBuf, String> {
    if let Some(exe) = current_exe {
        let sibling = exe.with_file_name(MCP_BINARY);
        if sibling.is_file() {
            return Ok(sibling);
        }
    }
    let fallback = home.join(".local").join("bin").join(MCP_BINARY);
    if fallback.is_file() {
        return Ok(fallback);
    }
    Err(format!(
        "{MCP_BINARY} が見つかりません（{}）。開発ビルドでは cargo build --bin {MCP_BINARY} で作ってください",
        fallback.display()
    ))
}

#[cfg(any(target_os = "macos", test))]
fn resolve_mcp_program_path(home: &Path) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().ok();
    resolve_mcp_program_path_from(exe.as_deref(), home)
}

#[cfg(any(target_os = "macos", test))]
fn render_plist_with_interval(program_path: &Path, interval_secs: u32) -> Result<String, String> {
    let program = program_path
        .to_str()
        .ok_or_else(|| "プログラムのパスが UTF-8 ではありません".to_owned())?;
    let escaped = xml_escape(program);
    let bundle_id = crate::identity::IDENTIFIER;
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCHD_LABEL}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>{bundle_id}</string>
  </array>
  <key>ProgramArguments</key>
  <array>
    <string>{escaped}</string>
    <string>{FETCH_ARG}</string>
  </array>
  <key>StartInterval</key>
  <integer>{interval_secs}</integer>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
    ))
}

#[cfg(test)]
fn render_plist(program_path: &Path) -> Result<String, String> {
    render_plist_with_interval(program_path, START_INTERVAL_SECS)
}

#[cfg(any(all(target_os = "macos", not(feature = "e2e")), test))]
fn extract_plist_interval(text: &str) -> Option<u32> {
    let (_, after_key) = text.split_once("<key>StartInterval</key>")?;
    let (_, after_open) = after_key.split_once("<integer>")?;
    let (num, _) = after_open.split_once("</integer>")?;
    let secs = num.trim().parse::<u32>().ok()?;
    is_valid_fetch_interval(secs).then_some(secs)
}

#[cfg(any(target_os = "macos", test))]
fn launchd_status_in(home: &Path) -> bool {
    plist_path_in(home).is_file()
}

#[cfg(any(target_os = "macos", test))]
fn remove_if_exists(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{} を削除できません: {e}", path.display())),
    }
}

/// Migrates a legacy `/bin/sh` + `fetch-ai-usage.sh` plist and follows a change of the app path; the legacy script is removed if present.
#[cfg(any(all(target_os = "macos", not(feature = "e2e")), test))]
fn sync_plist_in(
    home: &Path,
    program_path: &Path,
    reload: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<bool, String> {
    let plist_path = plist_path_in(home);
    if !plist_path.is_file() {
        return Ok(false);
    }
    let current = std::fs::read_to_string(&plist_path).ok();
    let interval_secs = current
        .as_deref()
        .and_then(extract_plist_interval)
        .unwrap_or(START_INTERVAL_SECS);
    let expected = render_plist_with_interval(program_path, interval_secs)?;
    if matches!(current.as_deref(), Some(cur) if cur == expected) {
        remove_if_exists(&legacy_script_path_in(home))?;
        return Ok(false);
    }
    write_atomic_file(&launch_agents_dir_in(home), PLIST_FILE, &expected, None)?;
    reload(&plist_path)?;
    remove_if_exists(&legacy_script_path_in(home))?;
    Ok(true)
}

#[cfg(all(target_os = "macos", not(feature = "e2e")))]
pub fn sync_fetch_script_if_installed() {
    let result = home_dir().and_then(|home| {
        if !plist_path_in(&home).is_file() {
            return Ok(());
        }
        let program_path = resolve_mcp_program_path(&home)?;
        let uid = unsafe { libc::geteuid() };
        sync_plist_in(&home, &program_path, |plist_path| {
            launchctl_bootout(uid);
            launchctl_bootstrap(uid, plist_path)
        })
        .map(|_| ())
    });
    if let Err(e) = result {
        crate::gmail::log_failure("ai_usage_script_sync", "-", e);
    }
}

#[cfg(target_os = "macos")]
fn launchctl_bootout(uid: u32) {
    let target = format!("gui/{uid}/{LAUNCHD_LABEL}");
    let _ = Command::new("/bin/launchctl")
        .args(["bootout", &target])
        .output();
}

#[cfg(target_os = "macos")]
fn launchctl_bootstrap(uid: u32, plist_path: &Path) -> Result<(), String> {
    let domain = format!("gui/{uid}");
    let output = Command::new("/bin/launchctl")
        .arg("bootstrap")
        .arg(&domain)
        .arg(plist_path)
        .output()
        .map_err(|e| format!("launchctl を実行できません: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let detail = if stderr.is_empty() {
            format!("終了コード {}", output.status)
        } else {
            stderr
        };
        return Err(format!("launchd の登録に失敗しました: {detail}"));
    }
    Ok(())
}

pub fn read_ai_usage() -> Result<AiUsage, String> {
    let home = home_dir()?;
    Ok(read_ai_usage_in(&home, Utc::now().timestamp()))
}

pub fn launchd_status() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let home = home_dir()?;
        Ok(launchd_status_in(&home))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(false)
    }
}

/// Writes the LaunchAgent plist of `program_path` and registers it through `register`. When
/// `register` fails the plist is taken away again, so that `launchd_status_in`, which only looks for
/// the file, does not report an agent that launchd never loaded. On success the legacy script goes.
#[cfg(any(target_os = "macos", test))]
fn install_plist_with_interval_in(
    home: &Path,
    program_path: &Path,
    interval_secs: u32,
    register: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let plist_path = plist_path_in(home);
    let plist = render_plist_with_interval(program_path, interval_secs)?;
    write_atomic_file(&launch_agents_dir_in(home), PLIST_FILE, &plist, None)?;
    if let Err(e) = register(&plist_path) {
        let _ = remove_if_exists(&plist_path);
        return Err(e);
    }
    remove_if_exists(&legacy_script_path_in(home))
}

#[cfg(test)]
fn install_plist_in(
    home: &Path,
    program_path: &Path,
    register: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    install_plist_with_interval_in(home, program_path, START_INTERVAL_SECS, register)
}

pub fn set_launchd_with_interval(enabled: bool, interval_secs: u32) -> Result<bool, String> {
    if !is_valid_fetch_interval(interval_secs) {
        return Err("取得間隔は 1分・3分・5分・10分 のいずれかを選んでください".to_owned());
    }
    #[cfg(target_os = "macos")]
    {
        let home = home_dir()?;
        let uid = unsafe { libc::geteuid() };
        if enabled {
            let program_path = resolve_mcp_program_path(&home)?;
            install_plist_with_interval_in(&home, &program_path, interval_secs, |plist_path| {
                launchctl_bootout(uid);
                launchctl_bootstrap(uid, plist_path)
            })?;
            Ok(true)
        } else {
            launchctl_bootout(uid);
            remove_if_exists(&plist_path_in(&home))?;
            remove_if_exists(&legacy_script_path_in(&home))?;
            Ok(false)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (enabled, interval_secs);
        Err("定期取得の設定は macOS のみ対応しています".to_owned())
    }
}

pub fn set_launchd(enabled: bool) -> Result<bool, String> {
    set_launchd_with_interval(enabled, START_INTERVAL_SECS)
}

fn pinned_environments_in(config: &Path) -> Vec<(String, crate::formation_remote::Pin)> {
    crate::formation_remote::pins(config)
        .map(|pins| pins.into_iter().collect())
        .unwrap_or_default()
}

/// The 7-day cycle is split into 8 local-calendar-day slots (slots 2..=7 get `daily_percent`
/// each; slots 1 and 8 share `100 - daily_percent * 6 - reserve_percent` proportionally to the
/// reset hour rounded up `0..=24`, and `reserve_percent` is the weekly reserve pool). Returns
/// `None` if `resets_at <= 0` or any timestamp / timezone offset is out of range.
pub fn day_budget_with_settings(
    used_percent: u32,
    resets_at: i64,
    now: i64,
    tz_offset_secs: i32,
    settings: &AiUsageSettings,
) -> Option<DayBudget> {
    if resets_at <= 0 {
        return None;
    }
    let offset = FixedOffset::east_opt(tz_offset_secs)?;
    let reset_local = DateTime::<Utc>::from_timestamp(resets_at, 0)?.with_timezone(&offset);
    let now_local = DateTime::<Utc>::from_timestamp(now, 0)?.with_timezone(&offset);

    let daily = settings.daily_percent;
    let reserve_pool = settings.reserve_percent;
    let edge_total = 100u32.saturating_sub(daily.saturating_mul(6).saturating_add(reserve_pool));
    let hours = (reset_local.hour()
        + u32::from(reset_local.minute() > 0 || reset_local.second() > 0))
    .min(24);
    let trailing = ((edge_total * hours + 12) / 24).min(edge_total);
    let leading = edge_total - trailing;

    let start_date = reset_local
        .date_naive()
        .checked_sub_signed(Duration::days(7))?;
    let slot = ((now_local.date_naive() - start_date).num_days() + 1).clamp(1, 8) as usize;

    let slots: [u32; 8] = [leading, daily, daily, daily, daily, daily, daily, trailing];
    let current_slot_alloc = slots[slot - 1];
    let cumulative: u32 = slots[..slot].iter().sum();

    let today = cumulative.saturating_sub(used_percent);
    let excess = i64::from(used_percent) - i64::from(cumulative);
    let reserve = (excess >= 1).then(|| {
        (i64::from(reserve_pool) - excess).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    });

    let today_level = if today == 0 {
        TodayLevel::Out
    } else if today >= current_slot_alloc {
        TodayLevel::Intact
    } else if u64::from(today) * 100
        < u64::from(current_slot_alloc) * u64::from(settings.today_low_percent)
    {
        TodayLevel::Low
    } else {
        TodayLevel::Cutting
    };

    let reserve_out = i32::try_from(settings.reserve_out_percent).unwrap_or(5);
    let reserve_level = reserve.map(|r| {
        if r >= reserve_out {
            ReserveLevel::Low
        } else {
            ReserveLevel::Out
        }
    });

    Some(DayBudget {
        today,
        today_level,
        reserve,
        reserve_level,
    })
}

pub fn day_budget(
    used_percent: u32,
    resets_at: i64,
    now: i64,
    tz_offset_secs: i32,
) -> Option<DayBudget> {
    day_budget_with_settings(
        used_percent,
        resets_at,
        now,
        tz_offset_secs,
        &AiUsageSettings::default(),
    )
}

fn attach_day_budgets(
    merged: &mut AiUsageAll,
    now: i64,
    tz_offset_secs: i32,
    settings: &AiUsageSettings,
) {
    for account in &mut merged.claude_accounts {
        account.day_budget = day_budget_with_settings(
            account.used_percent,
            account.resets_at,
            now,
            tz_offset_secs,
            settings,
        );
    }
    for account in &mut merged.codex_accounts {
        account.day_budget = day_budget_with_settings(
            account.used_percent,
            account.resets_at,
            now,
            tz_offset_secs,
            settings,
        );
    }
    if let Some(ag) = &mut merged.antigravity {
        ag.day_budget =
            day_budget_with_settings(ag.used_percent, ag.resets_at, now, tz_offset_secs, settings);
    }
}

fn codex_merge_key(account_id: &str, email: &str) -> String {
    if !account_id.is_empty() {
        account_id.to_owned()
    } else {
        email.to_ascii_lowercase()
    }
}

/// A-48 (#1762, #1877, #2649): merges the usage of the machines by `accountUuid` (Claude) and
/// `accountId` / lowercased `email` (Codex). An account is listed in the order it first appears
/// (this Mac first); a machine that gave nothing holds no account, so it adds none.
/// The value of an account (and Antigravity's) comes from the machine that fetched it last: the values are
/// compared by (the value's `updated_at`, the file's `updated_at`) in that order, and only a strictly
/// greater pair replaces the one held, so on a full tie the first machine listed stays. A value with no
/// time (`0`, from a file of before #1877) loses to any value with one, whatever the file's time is.
pub fn merge_ai_usage(machines: Vec<MachineAiUsage>) -> AiUsageAll {
    let mut accounts: Vec<MergedClaudeAccount> = Vec::new();
    // The (value's, file's) `updated_at` that the usage of each account (and of Antigravity) comes from.
    let mut account_stamps: Vec<(i64, i64)> = Vec::new();
    let mut codex_accounts: Vec<MergedCodexAccount> = Vec::new();
    let mut codex_stamps: Vec<(i64, i64)> = Vec::new();
    let mut antigravity: Option<((i64, i64), MergedAntigravity)> = None;
    for machine in &machines {
        let file_stamp = machine.usage.updated_at;
        for a in &machine.usage.claude_accounts {
            let stamp = (a.updated_at, file_stamp);
            let i = match accounts
                .iter()
                .position(|m| m.account_uuid == a.account_uuid)
            {
                Some(i) => i,
                None => {
                    accounts.push(MergedClaudeAccount {
                        account_uuid: a.account_uuid.clone(),
                        email: a.email.clone(),
                        plan: a.plan.clone(),
                        profiles: Vec::new(),
                        used_percent: a.used_percent,
                        resets_at: a.resets_at,
                        machines: Vec::new(),
                        session: a.session.clone(),
                        day_budget: None,
                    });
                    account_stamps.push(stamp);
                    accounts.len() - 1
                }
            };
            let merged = &mut accounts[i];
            if stamp > account_stamps[i] {
                merged.email = a.email.clone();
                merged.plan = a.plan.clone();
                merged.used_percent = a.used_percent;
                merged.resets_at = a.resets_at;
                merged.session = a.session.clone();
                account_stamps[i] = stamp;
            }
            for p in &a.profiles {
                if !merged.profiles.contains(p) {
                    merged.profiles.push(p.clone());
                }
            }
            if !merged.machines.contains(&machine.name) {
                merged.machines.push(machine.name.clone());
            }
        }
        for c in &machine.usage.codex_accounts {
            let stamp = (c.updated_at, file_stamp);
            let key = codex_merge_key(&c.account_id, &c.email);
            let i = match codex_accounts
                .iter()
                .position(|m| codex_merge_key(&m.account_id, &m.email) == key)
            {
                Some(i) => i,
                None => {
                    codex_accounts.push(MergedCodexAccount {
                        account_id: c.account_id.clone(),
                        email: c.email.clone(),
                        plan_type: c.plan_type.clone(),
                        used_percent: c.used_percent,
                        resets_at: c.resets_at,
                        machines: Vec::new(),
                        session: c.session.clone(),
                        day_budget: None,
                    });
                    codex_stamps.push(stamp);
                    codex_accounts.len() - 1
                }
            };
            let merged = &mut codex_accounts[i];
            if stamp > codex_stamps[i] {
                merged.account_id = c.account_id.clone();
                merged.email = c.email.clone();
                merged.plan_type = c.plan_type.clone();
                merged.used_percent = c.used_percent;
                merged.resets_at = c.resets_at;
                merged.session = c.session.clone();
                codex_stamps[i] = stamp;
            }
            if !merged.machines.contains(&machine.name) {
                merged.machines.push(machine.name.clone());
            }
        }
        if let Some(ag) = &machine.usage.antigravity {
            let stamp = (ag.updated_at, file_stamp);
            let merged = antigravity.get_or_insert_with(|| {
                (
                    stamp,
                    MergedAntigravity {
                        used_percent: ag.used_percent,
                        resets_at: ag.resets_at,
                        machines: Vec::new(),
                        session: ag.session.clone(),
                        day_budget: None,
                    },
                )
            });
            if stamp > merged.0 {
                merged.0 = stamp;
                merged.1.used_percent = ag.used_percent;
                merged.1.resets_at = ag.resets_at;
                merged.1.session = ag.session.clone();
            }
            if !merged.1.machines.contains(&machine.name) {
                merged.1.machines.push(machine.name.clone());
            }
        }
    }
    for account in &mut accounts {
        account.profiles.sort();
    }
    AiUsageAll {
        claude_accounts: accounts,
        codex_accounts,
        antigravity: antigravity.map(|(_, a)| a),
    }
}

/// Unreachable remote PCs return an empty `AiUsage::default()`, and the machines that could be read are still returned.
#[tauri::command]
pub async fn ai_usage_all(app: tauri::AppHandle) -> AiUsageAll {
    let config = crate::auth::config_dir(&app).ok();
    let (local_name, local_usage, envs, inputs, settings) =
        tokio::task::spawn_blocking(move || {
            let local_name = crate::machine_stats::local_machine_name();
            let local_usage = read_ai_usage().unwrap_or_default();
            let envs = config
                .as_deref()
                .map(pinned_environments_in)
                .unwrap_or_default();
            // The secret key and the addresses are read once here and shared by every environment.
            let inputs = ConnectInputs::read(envs.iter().map(|(env, _)| env.as_str()));
            let settings = config.as_deref().map(read_settings_in).unwrap_or_default();
            (local_name, local_usage, envs, inputs, settings)
        })
        .await
        .unwrap_or_else(|_| {
            (
                crate::machine_stats::local_machine_name(),
                AiUsage::default(),
                Vec::new(),
                ConnectInputs::unread(),
                AiUsageSettings::default(),
            )
        });
    let inputs = &inputs;
    let local = MachineAiUsage {
        environment: None,
        name: local_name,
        usage: local_usage,
    };

    let remotes = join_all(envs.into_iter().map(|(env, pin)| async move {
        let usage = tokio::time::timeout(REMOTE_READ_TIMEOUT, async {
            let mut client =
                connect_with_inputs_within(inputs, &pin, &env, REMOTE_READ_TIMEOUT).await?;
            client.ai_usage_read().await
        })
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
        MachineAiUsage {
            environment: Some(env.clone()),
            name: env,
            usage,
        }
    }))
    .await;

    let mut all = Vec::with_capacity(1 + remotes.len());
    all.push(local);
    all.extend(remotes);
    let mut merged = merge_ai_usage(all);
    let now = Local::now();
    attach_day_budgets(
        &mut merged,
        now.timestamp(),
        now.offset().local_minus_utc(),
        &settings,
    );
    merged
}

#[tauri::command]
pub async fn ai_usage_settings(app: tauri::AppHandle) -> AiUsageSettings {
    let Ok(config) = crate::auth::config_dir(&app) else {
        return AiUsageSettings::default();
    };
    tokio::task::spawn_blocking(move || read_settings_in(&config))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn ai_usage_settings_set(
    app: tauri::AppHandle,
    settings: AiUsageSettings,
) -> Result<AiUsageSettings, String> {
    validate_settings(&settings)?;
    let config = crate::auth::config_dir(&app)?;
    let config_for_write = config.clone();
    let (saved, interval_changed, envs, inputs) = tokio::task::spawn_blocking(move || {
        let (saved, changed) = save_settings_preserving_names_in(&config_for_write, settings)?;
        let envs = if changed {
            pinned_environments_in(&config_for_write)
        } else {
            Vec::new()
        };
        let inputs = if changed {
            ConnectInputs::read(envs.iter().map(|(env, _)| env.as_str()))
        } else {
            ConnectInputs::unread()
        };
        Ok::<_, String>((saved, changed, envs, inputs))
    })
    .await
    .map_err(|e| e.to_string())??;

    if interval_changed {
        let interval = saved.fetch_interval_secs;
        let local_update = tokio::task::spawn_blocking(move || {
            if matches!(launchd_status(), Ok(true)) {
                if let Err(e) = set_launchd_with_interval(true, interval) {
                    crate::gmail::log_failure("ai_usage_settings", "local", e);
                }
            }
        });
        let inputs_ref = &inputs;
        let remote_updates = join_all(envs.into_iter().map(|(env, pin)| async move {
            let res = tokio::time::timeout(REMOTE_WRITE_TIMEOUT, async {
                let mut client =
                    connect_with_inputs_within(inputs_ref, &pin, &env, REMOTE_WRITE_TIMEOUT)
                        .await?;
                if client.ai_usage_launchd_status().await? {
                    let _ = client.ai_usage_launchd_set(true, Some(interval)).await?;
                }
                Ok::<(), String>(())
            })
            .await;
            if let Err(e) = match res {
                Ok(inner) => inner,
                Err(_) => Err(format!(
                    "{} 秒以内に答えがありません",
                    REMOTE_WRITE_TIMEOUT.as_secs()
                )),
            } {
                crate::gmail::log_failure("ai_usage_settings", &env, e);
            }
        }));
        let _ = tokio::join!(local_update, remote_updates);
    }

    Ok(saved)
}

#[tauri::command]
pub async fn ai_usage_account_name_set(
    app: tauri::AppHandle,
    key: String,
    name: String,
) -> Result<BTreeMap<String, String>, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || set_account_name_in(&config, &key, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ai_usage_account_order_set(
    app: tauri::AppHandle,
    order: Vec<String>,
) -> Result<Vec<String>, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || set_account_order_in(&config, order))
        .await
        .map_err(|e| e.to_string())?
}

/// Unreachable remote PCs return `enabled: false` with `error: Some(...)`.
#[tauri::command]
pub async fn ai_usage_launchd_list(app: tauri::AppHandle) -> Vec<AiUsageLaunchdTarget> {
    let config = crate::auth::config_dir(&app).ok();
    let (local_name, local_status, envs, inputs) = tokio::task::spawn_blocking(move || {
        let local_name = crate::machine_stats::local_machine_name();
        let local_status = launchd_status();
        let envs = config
            .as_deref()
            .map(pinned_environments_in)
            .unwrap_or_default();
        let inputs = ConnectInputs::read(envs.iter().map(|(env, _)| env.as_str()));
        (local_name, local_status, envs, inputs)
    })
    .await
    .unwrap_or_else(|e| {
        (
            crate::machine_stats::local_machine_name(),
            Err(e.to_string()),
            Vec::new(),
            ConnectInputs::unread(),
        )
    });
    let inputs = &inputs;
    let local = match local_status {
        Ok(enabled) => AiUsageLaunchdTarget {
            environment: None,
            name: local_name,
            enabled,
            error: None,
        },
        Err(e) => AiUsageLaunchdTarget {
            environment: None,
            name: local_name,
            enabled: false,
            error: Some(e),
        },
    };

    let remotes = join_all(envs.into_iter().map(|(env, pin)| async move {
        let result = tokio::time::timeout(REMOTE_READ_TIMEOUT, async {
            let mut client =
                connect_with_inputs_within(inputs, &pin, &env, REMOTE_READ_TIMEOUT).await?;
            client.ai_usage_launchd_status().await
        })
        .await
        .unwrap_or_else(|_| {
            Err(format!(
                "{} 秒以内に答えがありません",
                REMOTE_READ_TIMEOUT.as_secs()
            ))
        });
        match result {
            Ok(enabled) => AiUsageLaunchdTarget {
                environment: Some(env.clone()),
                name: env,
                enabled,
                error: None,
            },
            Err(e) => AiUsageLaunchdTarget {
                environment: Some(env.clone()),
                name: env,
                enabled: false,
                error: Some(e),
            },
        }
    }))
    .await;

    let mut all = Vec::with_capacity(1 + remotes.len());
    all.push(local);
    all.extend(remotes);
    all
}

#[tauri::command]
pub async fn ai_usage_launchd_set(
    app: tauri::AppHandle,
    environment: Option<String>,
    enabled: bool,
) -> Result<bool, String> {
    let config = crate::auth::config_dir(&app)?;
    let interval = {
        let cfg = config.clone();
        tokio::task::spawn_blocking(move || read_settings_in(&cfg).fetch_interval_secs)
            .await
            .unwrap_or(START_INTERVAL_SECS)
    };
    let Some(env) = environment else {
        return tokio::task::spawn_blocking(move || set_launchd_with_interval(enabled, interval))
            .await
            .map_err(|e| e.to_string())?;
    };
    tokio::time::timeout(REMOTE_WRITE_TIMEOUT, async {
        let mut client =
            crate::formation_remote::connect_pinned_within(&config, &env, REMOTE_WRITE_TIMEOUT)
                .await?;
        client.ai_usage_launchd_set(enabled, Some(interval)).await
    })
    .await
    .unwrap_or_else(|_| {
        Err(format!(
            "{} 秒以内に答えがありません",
            REMOTE_WRITE_TIMEOUT.as_secs()
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-ai-usage-test-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn account(
        uuid: &str,
        email: &str,
        plan: Option<&str>,
        profiles: &[&str],
        used_percent: u32,
    ) -> ClaudeAccountUsage {
        ClaudeAccountUsage {
            account_uuid: uuid.to_owned(),
            email: email.to_owned(),
            plan: plan.map(str::to_owned),
            profiles: profiles.iter().map(|p| (*p).to_owned()).collect(),
            used_percent,
            resets_at: 1_796_349_600,
            updated_at: 0,
            session: None,
        }
    }

    fn state(uuid: &str, email: &str, extra: &str) -> String {
        format!(
            r#"{{"numStartups": 3, "oauthAccount": {{"accountUuid": "{uuid}", "emailAddress": "{email}"{extra}}}}}"#
        )
    }

    #[test]
    fn requested_detects_fetch_arg() {
        assert!(requested(["--fetch-ai-usage".to_owned()]));
        assert!(requested([
            "--other".to_owned(),
            "--fetch-ai-usage".to_owned()
        ]));
        assert!(!requested(Vec::<String>::new()));
        assert!(!requested(["--calendar".to_owned()]));
    }

    #[test]
    fn home_dir_requires_absolute_path() {
        assert!(home_dir_from(None).is_err());
        assert!(home_dir_from(Some(Path::new("relative/home"))).is_err());
        let abs = Path::new("/Users/example");
        assert_eq!(home_dir_from(Some(abs)).unwrap(), abs);
        assert_eq!(
            usage_path_in(abs),
            PathBuf::from("/Users/example/.local/share/tsunagiai/ai-usage.json")
        );
        assert_eq!(
            legacy_script_path_in(abs),
            PathBuf::from("/Users/example/.local/share/tsunagiai/fetch-ai-usage.sh")
        );
        assert_eq!(
            plist_path_in(abs),
            PathBuf::from("/Users/example/Library/LaunchAgents/jp.mysis.tsunagiai.ai-usage.plist")
        );
    }

    #[test]
    fn parses_valid_json_and_ignores_extra_keys() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claude": {"usedPercent": 70, "resetsAt": 1796349600},
            "claudeAccounts": [
                {"accountUuid": "a1", "email": "me@example.com", "plan": "Max", "profiles": ["studio", "private"], "usedPercent": 20, "resetsAt": 1796349600, "extra": 1},
                {"accountUuid": "b2", "email": "work@example.com", "plan": null, "profiles": [], "usedPercent": 5, "resetsAt": 1796349600},
                {"accountUuid": "", "email": "x@example.com", "profiles": [], "usedPercent": 5, "resetsAt": 1796349600},
                {"accountUuid": "c3", "email": "y@example.com", "profiles": [1], "usedPercent": 5, "resetsAt": 1796349600}
            ],
            "antigravity": {"usedPercent": 45, "resetsAt": 1796349600},
            "other": {"usedPercent": 99, "resetsAt": 1796349600}
        }"#;
        let got = parse_ai_usage(json, 1_795_933_100);
        assert_eq!(
            got,
            AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: vec![
                    account(
                        "a1",
                        "me@example.com",
                        Some("Max"),
                        &["studio", "private"],
                        20
                    ),
                    account("b2", "work@example.com", None, &[], 5),
                ],
                codex_accounts: Vec::new(),
                antigravity: Some(AiUsageEntry {
                    used_percent: 45,
                    resets_at: 1_796_349_600,
                    updated_at: 0,
                    session: None,
                }),
            }
        );
    }

    #[test]
    fn expired_usage_entries_become_none() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claudeAccounts": [{"accountUuid": "a1", "email": "me@example.com", "plan": "Max", "profiles": [], "usedPercent": 80, "resetsAt": 1796349600}],
            "antigravity": {"usedPercent": 35, "resetsAt": 1796349700}
        }"#;
        assert_eq!(
            parse_ai_usage(json, 1_796_349_600),
            AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: Vec::new(),
                codex_accounts: Vec::new(),
                antigravity: Some(AiUsageEntry {
                    used_percent: 35,
                    resets_at: 1_796_349_700,
                    updated_at: 0,
                    session: None,
                }),
            }
        );
        assert_eq!(
            parse_ai_usage(json, 1_796_349_700),
            AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: Vec::new(),
                codex_accounts: Vec::new(),
                antigravity: None,
            }
        );
        assert_eq!(
            parse_ai_usage(json, 1_796_349_701),
            AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: Vec::new(),
                codex_accounts: Vec::new(),
                antigravity: None,
            }
        );
    }

    #[test]
    fn missing_or_corrupt_json_returns_empty_usage() {
        let home = temp_home("missing-corrupt");
        assert_eq!(read_ai_usage_in(&home, 1_795_933_100), AiUsage::default());

        let data_dir = data_dir_in(&home);
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::write(usage_path_in(&home), "{broken json").unwrap();
        assert_eq!(read_ai_usage_in(&home, 1_795_933_100), AiUsage::default());

        std::fs::write(usage_path_in(&home), "[]").unwrap();
        assert_eq!(read_ai_usage_in(&home, 1_795_933_100), AiUsage::default());

        std::fs::write(
            usage_path_in(&home),
            r#"{"updatedAt": 1795933000, "claudeAccounts": [{"accountUuid": "a1", "email": "me@example.com", "profiles": [], "usedPercent": -5, "resetsAt": 1796349600}], "antigravity": {"usedPercent": "bad", "resetsAt": 1796349600}}"#,
        )
        .unwrap();
        assert_eq!(
            read_ai_usage_in(&home, 1_795_933_100),
            AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: Vec::new(),
                codex_accounts: Vec::new(),
                antigravity: None,
            }
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn renders_plist_with_bundle_id_direct_mcp_and_escaped_path() {
        let program = Path::new("/Applications/a&b<c>/Contents/MacOS/tsunagiai-mcp");
        let xml = render_plist(program).unwrap();
        assert!(xml.contains("<key>Label</key>"));
        assert!(xml.contains("<string>jp.mysis.tsunagiai.ai-usage</string>"));
        assert!(xml.contains("<key>AssociatedBundleIdentifiers</key>"));
        assert!(xml.contains("<string>jp.mysis.tsunagiai</string>"));
        assert!(!xml.contains("/bin/sh"));
        assert!(xml.contains(
            "<string>/Applications/a&amp;b&lt;c&gt;/Contents/MacOS/tsunagiai-mcp</string>"
        ));
        assert!(xml.contains("<string>--fetch-ai-usage</string>"));
        assert!(xml.contains("<key>StartInterval</key>"));
        assert!(xml.contains("<integer>180</integer>"));
        assert!(xml.contains("<key>RunAtLoad</key>"));
    }

    #[test]
    fn resolves_mcp_program_path_sibling_first_then_local_bin_fallback() {
        let home = temp_home("resolve-mcp");
        let exe_dir = home.join("app/Contents/MacOS");
        let local_bin = home.join(".local/bin");
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::create_dir_all(&local_bin).unwrap();

        let fake_exe = exe_dir.join("tsunagiai");
        let sibling_mcp = exe_dir.join("tsunagiai-mcp");
        let fallback_mcp = local_bin.join("tsunagiai-mcp");

        assert!(resolve_mcp_program_path_from(Some(&fake_exe), &home).is_err());

        std::fs::write(&fallback_mcp, "").unwrap();
        assert_eq!(
            resolve_mcp_program_path_from(Some(&fake_exe), &home).unwrap(),
            fallback_mcp
        );

        std::fs::write(&sibling_mcp, "").unwrap();
        assert_eq!(
            resolve_mcp_program_path_from(Some(&fake_exe), &home).unwrap(),
            sibling_mcp
        );

        assert_eq!(
            resolve_mcp_program_path_from(None, &home).unwrap(),
            fallback_mcp
        );

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn launchd_status_and_file_lifecycle() {
        let home = temp_home("status");
        assert!(!launchd_status_in(&home));

        let agents_dir = launch_agents_dir_in(&home);
        let plist_path = plist_path_in(&home);
        let program = Path::new("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp");
        let plist = render_plist(program).unwrap();
        write_atomic_file(&agents_dir, PLIST_FILE, &plist, None).unwrap();

        assert!(launchd_status_in(&home));

        remove_if_exists(&plist_path).unwrap();
        remove_if_exists(&plist_path).unwrap();
        assert!(!launchd_status_in(&home));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn install_plist_removes_the_plist_when_registering_fails() {
        let home = temp_home("install-plist");
        let data_dir = data_dir_in(&home);
        let plist_path = plist_path_in(&home);
        let legacy_script = legacy_script_path_in(&home);
        let program = Path::new("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp");
        write_atomic_file(&data_dir, LEGACY_SCRIPT_FILE, "#!/bin/sh\n", Some(0o700)).unwrap();

        let err = install_plist_in(&home, program, |p| {
            assert_eq!(p, plist_path);
            assert!(p.is_file());
            Err("launchd の登録に失敗しました: test".to_owned())
        })
        .unwrap_err();
        assert_eq!(err, "launchd の登録に失敗しました: test");
        assert!(!plist_path.exists());
        assert!(!launchd_status_in(&home));
        assert!(legacy_script.exists());

        install_plist_in(&home, program, |_| Ok(())).unwrap();
        assert_eq!(
            std::fs::read_to_string(&plist_path).unwrap(),
            render_plist(program).unwrap()
        );
        assert!(launchd_status_in(&home));
        assert!(!legacy_script.exists());

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn sync_plist_migrates_legacy_plist_reloads_and_cleans_legacy_script() {
        let home = temp_home("sync-plist");
        let data_dir = data_dir_in(&home);
        let agents_dir = launch_agents_dir_in(&home);
        let plist_path = plist_path_in(&home);
        let legacy_script = legacy_script_path_in(&home);
        let program = Path::new("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp");

        let mut reloads = 0;
        assert!(!sync_plist_in(&home, program, |_| {
            reloads += 1;
            Ok(())
        })
        .unwrap());
        assert_eq!(reloads, 0);
        assert!(!plist_path.exists());

        write_atomic_file(&data_dir, LEGACY_SCRIPT_FILE, "#!/bin/sh\n", Some(0o700)).unwrap();
        write_atomic_file(
            &agents_dir,
            PLIST_FILE,
            "<plist><dict><string>/bin/sh</string></dict></plist>",
            None,
        )
        .unwrap();
        assert!(sync_plist_in(&home, program, |p| {
            assert_eq!(p, plist_path);
            reloads += 1;
            Ok(())
        })
        .unwrap());
        assert_eq!(reloads, 1);
        assert_eq!(
            std::fs::read_to_string(&plist_path).unwrap(),
            render_plist(program).unwrap()
        );
        assert!(!legacy_script.exists());

        write_atomic_file(&data_dir, LEGACY_SCRIPT_FILE, "#!/bin/sh\n", Some(0o700)).unwrap();
        #[cfg(unix)]
        let ino_before = {
            use std::os::unix::fs::MetadataExt;
            std::fs::metadata(&plist_path).unwrap().ino()
        };
        assert!(!sync_plist_in(&home, program, |_| {
            reloads += 1;
            Ok(())
        })
        .unwrap());
        assert_eq!(reloads, 1);
        assert!(!legacy_script.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(std::fs::metadata(&plist_path).unwrap().ino(), ino_before);
        }

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn parses_claude_usage_with_ansi_timezones_and_rollover() {
        let now = DateTime::parse_from_rfc3339("2026-11-30T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let raw = r#"{"result":"\u001b[1mCurrent session\u001b[0m: 5% used · resets 3pm (Asia/Tokyo)\n\u001b[32mCurrent week (all models)\u001b[0m: 20% used · resets Dec 4, 2026, 11am (Asia/Tokyo)"}"#;
        let parsed = parse_claude_usage(raw, now).unwrap();
        assert_eq!(parsed.weekly.used_percent, 20);
        // 2026-12-04 11:00:00 +09:00 == 2026-12-04 02:00:00 UTC == 1796349600
        assert_eq!(parsed.weekly.resets_at, 1_796_349_600);
        assert_eq!(parsed.weekly.updated_at, now.timestamp());
        // 2026-11-30 15:00:00 +09:00 == 2026-11-30 06:00:00 UTC
        let expected_session_ts = DateTime::parse_from_rfc3339("2026-11-30T06:00:00Z")
            .unwrap()
            .timestamp();
        assert_eq!(
            parsed.session,
            Some(SessionUsage {
                used_percent: 5,
                resets_at: Some(expected_session_ts),
            })
        );

        let dec_now = DateTime::parse_from_rfc3339("2026-12-28T10:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let raw_rollover = r#"{"result":"Current week (all models)\n  47.6% used\n  resets Jan 3 at 2:30pm (UTC)"}"#;
        let parsed2 = parse_claude_usage(raw_rollover, dec_now).unwrap();
        assert_eq!(parsed2.weekly.used_percent, 48);
        // 2027-01-03 14:30:00 UTC
        let expected_ts = DateTime::parse_from_rfc3339("2027-01-03T14:30:00Z")
            .unwrap()
            .timestamp();
        assert_eq!(parsed2.weekly.resets_at, expected_ts);
        assert_eq!(parsed2.session, None);

        let raw_time_only =
            r#"{"result":"Current week (all models): 10% used · resets 9am (UTC)"}"#;
        let parsed3 = parse_claude_usage(raw_time_only, dec_now).unwrap();
        assert_eq!(parsed3.weekly.used_percent, 10);
        let expected_next_day = DateTime::parse_from_rfc3339("2026-12-29T09:00:00Z")
            .unwrap()
            .timestamp();
        assert_eq!(parsed3.weekly.resets_at, expected_next_day);
        assert_eq!(parsed3.session, None);

        let raw_session_date = r#"{"result":"Current session: 85% used · resets Dec 4 at 9:59am (Asia/Tokyo)\nCurrent week (all models): 20% used · resets Dec 4 at 10:59am (Asia/Tokyo)"}"#;
        let parsed4 = parse_claude_usage(raw_session_date, now).unwrap();
        assert_eq!(parsed4.weekly.used_percent, 20);
        // 2026-12-04 09:59:00 +09:00 == 2026-12-04 00:59:00 UTC
        let expected_session_date_ts = DateTime::parse_from_rfc3339("2026-12-04T00:59:00Z")
            .unwrap()
            .timestamp();
        assert_eq!(
            parsed4.session,
            Some(SessionUsage {
                used_percent: 85,
                resets_at: Some(expected_session_date_ts),
            })
        );

        let raw_session_without_reset = r#"{"result":"Current session: 0% used\nCurrent week (all models): 20% used · resets Dec 4, 2026, 11am (Asia/Tokyo)"}"#;
        let parsed5 = parse_claude_usage(raw_session_without_reset, now).unwrap();
        assert_eq!(parsed5.weekly.used_percent, 20);
        assert_eq!(
            parsed5.session,
            Some(SessionUsage {
                used_percent: 0,
                resets_at: None,
            })
        );

        let raw_bad_session = r#"{"result":"Current session: 5% used · resets not-a-date\nCurrent week (all models): 20% used · resets Dec 4, 2026, 11am (Asia/Tokyo)"}"#;
        let parsed6 = parse_claude_usage(raw_bad_session, now).unwrap();
        assert_eq!(parsed6.weekly.used_percent, 20);
        assert_eq!(parsed6.session, None);

        assert!(parse_claude_usage(r#"{"result":"Current session: 5% used"}"#, now).is_none());
        assert!(parse_claude_usage("{bad", now).is_none());
    }

    #[test]
    fn parses_antigravity_usage_and_rejects_invalid_values() {
        let valid = r#"{"num_turns":0,"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-daily","remaining_fraction":0.9,"reset_time":"2026-12-01T00:00:00Z"},{"id":"gemini-weekly","remaining_fraction":0.35,"reset_time":"2026-12-05T03:30:00Z"}]}]}}}"#;
        let entry = parse_antigravity_usage(valid, 1_795_933_000).unwrap();
        assert_eq!(entry.used_percent, 65);
        assert_eq!(entry.resets_at, 1_796_441_400);
        assert_eq!(entry.updated_at, 1_795_933_000);

        let naive_iso = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":0.0,"reset_time":"2026-12-05T03:30:00.123456"}]}]}}}"#;
        let entry_naive = parse_antigravity_usage(naive_iso, 1_795_933_000).unwrap();
        assert_eq!(entry_naive.used_percent, 100);
        assert_eq!(entry_naive.resets_at, 1_796_441_400);

        let out_of_range = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":1.5,"reset_time":"2026-12-06T00:00:00Z"}]}]}}}"#;
        assert!(parse_antigravity_usage(out_of_range, 1_795_933_000).is_none());

        let flat = r#"{"command":{"data":{"groups":[{"id":"gemini-weekly","remaining_fraction":0.35,"reset_time":"2026-12-05T03:30:00Z"}]}}}"#;
        assert!(parse_antigravity_usage(flat, 1_795_933_000).is_none());

        let negative = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":-0.1,"reset_time":"2026-12-06T00:00:00Z"}]}]}}}"#;
        assert!(parse_antigravity_usage(negative, 1_795_933_000).is_none());

        let bool_rem = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":true,"reset_time":"2026-12-06T00:00:00Z"}]}]}}}"#;
        assert!(parse_antigravity_usage(bool_rem, 1_795_933_000).is_none());
    }

    #[test]
    fn claude_configs_list_dot_claude_first_then_profiles_by_name() {
        let home = temp_home("claude-configs");
        assert_eq!(
            claude_configs_in(&home),
            vec![ClaudeConfig {
                profile: None,
                config_dir: None,
                state_file: home.join(".claude.json"),
            }]
        );

        let profiles = home.join(".config/claude/profiles");
        for name in ["studio", "private", ".hidden", "acme"] {
            std::fs::create_dir_all(profiles.join(name)).unwrap();
        }
        std::fs::write(profiles.join("not-a-folder"), "").unwrap();
        let got = claude_configs_in(&home);
        let names: Vec<Option<&str>> = got.iter().map(|c| c.profile.as_deref()).collect();
        assert_eq!(
            names,
            vec![None, Some("acme"), Some("private"), Some("studio")]
        );
        assert_eq!(got[2].config_dir, Some(profiles.join("private")));
        assert_eq!(got[2].state_file, profiles.join("private/.claude.json"));

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn plan_is_display_name_or_team_for_a_team_organization() {
        let plan = |extra: &str| {
            parse_claude_account_state(&state("a1", "me@example.com", extra))
                .unwrap()
                .plan
        };
        assert_eq!(
            plan(r#", "planDisplayName": "Max", "organizationType": "claude_max""#),
            Some("Max".to_owned())
        );
        assert_eq!(
            plan(r#", "planDisplayName": "Ultra", "organizationType": "claude_team""#),
            Some("Ultra".to_owned())
        );
        assert_eq!(
            plan(r#", "organizationType": "claude_team""#),
            Some("Team".to_owned())
        );
        assert_eq!(
            plan(r#", "planDisplayName": " ", "organizationType": "claude_team""#),
            Some("Team".to_owned())
        );
        assert_eq!(plan(r#", "organizationType": "claude_max""#), None);
        assert_eq!(plan(""), None);
    }

    #[test]
    fn claude_account_state_needs_an_oauth_account_uuid() {
        assert_eq!(
            parse_claude_account_state(&state("a1", "me@example.com", "")),
            Some(ClaudeAccount {
                uuid: "a1".to_owned(),
                email: "me@example.com".to_owned(),
                plan: None,
            })
        );
        assert_eq!(parse_claude_account_state(r#"{"numStartups": 3}"#), None);
        assert_eq!(
            parse_claude_account_state(r#"{"oauthAccount": null}"#),
            None
        );
        assert_eq!(
            parse_claude_account_state(r#"{"oauthAccount": {"emailAddress": "me@example.com"}}"#),
            None
        );
        assert_eq!(
            parse_claude_account_state(&state("", "me@example.com", "")),
            None
        );
        assert_eq!(parse_claude_account_state("{broken"), None);
    }

    #[test]
    fn accounts_are_grouped_by_uuid_with_their_profiles() {
        let config = |profile: Option<&str>| ClaudeConfig {
            profile: profile.map(str::to_owned),
            config_dir: profile.map(|p| PathBuf::from(format!("/p/{p}"))),
            state_file: PathBuf::from("/unused"),
        };
        let acct = |uuid: &str| ClaudeAccount {
            uuid: uuid.to_owned(),
            email: format!("{uuid}@example.com"),
            plan: None,
        };
        let got = group_by_account(vec![
            (config(None), acct("a1")),
            (config(Some("acme")), acct("b2")),
            (config(Some("private")), acct("a1")),
            (config(Some("studio")), acct("a1")),
        ]);
        assert_eq!(
            got,
            vec![
                AccountQuery {
                    account: acct("a1"),
                    profiles: vec!["private".to_owned(), "studio".to_owned()],
                    config_dirs: vec![
                        None,
                        Some(PathBuf::from("/p/private")),
                        Some(PathBuf::from("/p/studio")),
                    ],
                },
                AccountQuery {
                    account: acct("b2"),
                    profiles: vec!["acme".to_owned()],
                    config_dirs: vec![Some(PathBuf::from("/p/acme"))],
                },
            ]
        );

        let got = group_by_account(vec![
            (config(Some("private")), acct("a1")),
            (config(Some("studio")), acct("a1")),
        ]);
        assert_eq!(got.len(), 1);
        assert_eq!(
            got[0].config_dirs,
            vec![
                Some(PathBuf::from("/p/private")),
                Some(PathBuf::from("/p/studio")),
            ]
        );
        assert!(group_by_account(Vec::new()).is_empty());
    }

    #[test]
    fn account_queries_skip_folders_without_an_oauth_account() {
        let home = temp_home("account-queries");
        let profiles = home.join(".config/claude/profiles");
        for name in ["empty", "no-oauth", "private", "work"] {
            std::fs::create_dir_all(profiles.join(name)).unwrap();
        }
        std::fs::write(profiles.join("no-oauth/.claude.json"), "{}").unwrap();
        std::fs::write(
            profiles.join("private/.claude.json"),
            state("a1", "me@example.com", r#", "planDisplayName": "Max""#),
        )
        .unwrap();
        std::fs::write(
            profiles.join("work/.claude.json"),
            state(
                "b2",
                "work@example.com",
                r#", "organizationType": "claude_team""#,
            ),
        )
        .unwrap();
        std::fs::write(
            home.join(".claude.json"),
            state("a1", "me@example.com", r#", "planDisplayName": "Max""#),
        )
        .unwrap();

        let got = account_queries_in(&home);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].account.uuid, "a1");
        assert_eq!(got[0].profiles, vec!["private".to_owned()]);
        assert_eq!(
            got[0].config_dirs,
            vec![None, Some(profiles.join("private"))]
        );
        assert_eq!(got[1].account.uuid, "b2");
        assert_eq!(got[1].account.plan.as_deref(), Some("Team"));
        assert_eq!(got[1].profiles, vec!["work".to_owned()]);
        assert_eq!(got[1].config_dirs, vec![Some(profiles.join("work"))]);

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn merge_keeps_the_previous_usage_of_a_failed_account_and_drops_gone_ones() {
        let query = |uuid: &str, profiles: &[&str]| AccountQuery {
            account: ClaudeAccount {
                uuid: uuid.to_owned(),
                email: format!("{uuid}@example.com"),
                plan: Some("Max".to_owned()),
            },
            profiles: profiles.iter().map(|p| (*p).to_owned()).collect(),
            config_dirs: vec![None],
        };
        let queries = vec![
            query("a1", &["private"]),
            query("b2", &[]),
            query("c3", &[]),
        ];
        let mut kept = account("b2", "old@example.com", None, &["old"], 40);
        kept.updated_at = 1_795_000_000;
        let previous = vec![kept, account("gone", "gone@example.com", None, &[], 90)];
        let got = merge_claude_accounts(
            &queries,
            vec![
                Some(ClaudeParsedUsage {
                    weekly: AiUsageEntry {
                        used_percent: 12,
                        resets_at: 1_796_349_600,
                        updated_at: 1_795_933_000,
                        session: None,
                    },
                    session: None,
                }),
                None,
                None,
            ],
            &previous,
        );
        let mut fresh = account("a1", "a1@example.com", Some("Max"), &["private"], 12);
        fresh.updated_at = 1_795_933_000;
        let mut old = account("b2", "b2@example.com", Some("Max"), &[], 40);
        old.updated_at = 1_795_000_000;
        assert_eq!(got, vec![fresh, old]);
    }

    #[cfg(unix)]
    #[test]
    fn run_fetch_in_parses_claude_and_antigravity_and_preserves_other_keys() {
        use std::os::unix::fs::PermissionsExt;

        let home = temp_home("run-fetch");
        let bin_dir = home.join(".local/bin");
        let data_dir = data_dir_in(&home);
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        let now = DateTime::parse_from_rfc3339("2026-11-30T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let path_env = extended_path(&home, Some(OsStr::new("/usr/bin:/bin")));

        let profiles = home.join(".config/claude/profiles");
        for name in ["no-oauth", "private", "work"] {
            std::fs::create_dir_all(profiles.join(name)).unwrap();
        }
        std::fs::write(profiles.join("no-oauth/.claude.json"), "{}").unwrap();
        let max = r#", "planDisplayName": "Max""#;
        std::fs::write(
            home.join(".claude.json"),
            state("a1", "me@example.com", max),
        )
        .unwrap();
        std::fs::write(
            profiles.join("private/.claude.json"),
            state("a1", "me@example.com", max),
        )
        .unwrap();
        std::fs::write(
            profiles.join("work/.claude.json"),
            state(
                "b2",
                "work@example.com",
                r#", "organizationType": "claude_team""#,
            ),
        )
        .unwrap();

        std::fs::write(
            usage_path_in(&home),
            r#"{"updatedAt": 100, "antigravity": {"usedPercent": 42, "resetsAt": 1999999999}, "claude": {"usedPercent": 1, "resetsAt": 1999999999}, "custom": 1}"#,
        )
        .unwrap();

        let write_exe = |name: &str, body: &str| {
            let p = bin_dir.join(name);
            std::fs::write(&p, body).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        let calls = home.join("claude-calls.log");
        // The fake claude logs the CLAUDE_CONFIG_DIR it got ("unset" when none) and answers
        // 20% for ~/.claude and $work_percent% for the profile "work".
        let fake_claude = |work_percent: &str| {
            format!(
                "#!/bin/sh\necho \"${{CLAUDE_CONFIG_DIR-unset}}\" >> '{}'\ncase \"${{CLAUDE_CONFIG_DIR-unset}}\" in\n  unset) p=20 ;;\n  */work) p={work_percent} ;;\n  *) exit 1 ;;\nesac\n[ \"$p\" = fail ] && exit 1\nprintf '%s' \"{{\\\"result\\\":\\\"Current week (all models): $p% used · resets Dec 4, 2026, 11am (Asia/Tokyo)\\\"}}\"\n",
                calls.display()
            )
        };
        let read_calls = || -> Vec<String> {
            let text = std::fs::read_to_string(&calls).unwrap_or_default();
            let _ = std::fs::remove_file(&calls);
            let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
            lines.sort();
            lines
        };
        let read_json = || -> Value {
            serde_json::from_str(&std::fs::read_to_string(usage_path_in(&home)).unwrap()).unwrap()
        };

        // 1. With no claude or agy process running, each Claude account is still queried once:
        // ~/.claude with no CLAUDE_CONFIG_DIR (even when this process has one) and "work" with
        // its folder, while agy is left alone.
        write_exe("pgrep", "#!/bin/sh\nexit 1\n");
        write_exe("claude", &fake_claude("55"));
        write_exe("agy", "#!/bin/sh\nexit 1\n");

        run_fetch_in(&home, &path_env, now).unwrap();
        let mut expected_calls = vec![
            profiles.join("work").display().to_string(),
            "unset".to_owned(),
        ];
        expected_calls.sort();
        assert_eq!(read_calls(), expected_calls);
        let v = read_json();
        assert_eq!(v["antigravity"]["usedPercent"], 42);
        assert_eq!(v["custom"], 1);
        assert!(v.get("claude").is_none());
        assert_eq!(
            v["claudeAccounts"],
            serde_json::json!([
                {"accountUuid": "a1", "email": "me@example.com", "plan": "Max", "profiles": ["private"], "usedPercent": 20, "resetsAt": 1_796_349_600, "updatedAt": now.timestamp()},
                {"accountUuid": "b2", "email": "work@example.com", "plan": "Team", "profiles": ["work"], "usedPercent": 55, "resetsAt": 1_796_349_600, "updatedAt": now.timestamp()}
            ])
        );
        assert_eq!(v["updatedAt"], now.timestamp());
        let mode = std::fs::metadata(usage_path_in(&home))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);

        write_exe("claude", &fake_claude("fail"));
        let later = now + chrono::Duration::seconds(100);
        run_fetch_in(&home, &path_env, later).unwrap();
        assert_eq!(read_calls().len(), 2);
        let v = read_json();
        assert_eq!(v["claudeAccounts"][0]["usedPercent"], 20);
        assert_eq!(v["claudeAccounts"][0]["updatedAt"], later.timestamp());
        assert_eq!(v["claudeAccounts"][1]["accountUuid"], "b2");
        assert_eq!(v["claudeAccounts"][1]["usedPercent"], 55);
        assert_eq!(v["claudeAccounts"][1]["updatedAt"], now.timestamp());
        assert_eq!(v["updatedAt"], later.timestamp());

        write_exe("pgrep", "#!/bin/sh\n[ \"$2\" = \"agy\" ]\n");
        write_exe(
            "agy",
            r#"#!/bin/sh
printf '%s' '{"num_turns":0,"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-daily","remaining_fraction":0.9,"reset_time":"2026-12-01T00:00:00Z"},{"id":"gemini-weekly","remaining_fraction":0.35,"reset_time":"2026-12-05T03:30:00Z"}]}]}}}'
"#,
        );

        run_fetch_in(&home, &path_env, now).unwrap();
        assert_eq!(read_calls().len(), 2);
        let v = read_json();
        assert_eq!(v["claudeAccounts"][0]["usedPercent"], 20);
        assert_eq!(v["claudeAccounts"][1]["usedPercent"], 55);
        assert_eq!(v["claudeAccounts"][0]["updatedAt"], now.timestamp());
        assert_eq!(v["claudeAccounts"][1]["updatedAt"], now.timestamp());
        assert_eq!(v["antigravity"]["usedPercent"], 65);
        assert_eq!(v["antigravity"]["resetsAt"], 1_796_441_400);
        assert_eq!(v["antigravity"]["updatedAt"], now.timestamp());

        write_exe(
            "agy",
            r#"#!/bin/sh
printf '%s' '{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":1.5,"reset_time":"2026-12-06T00:00:00Z"}]}]}}}'
"#,
        );

        run_fetch_in(&home, &path_env, now).unwrap();
        let v = read_json();
        assert_eq!(v["claudeAccounts"][0]["usedPercent"], 20);
        assert_eq!(v["antigravity"]["usedPercent"], 65);
        assert_eq!(v["antigravity"]["resetsAt"], 1_796_441_400);
        assert_eq!(v["antigravity"]["updatedAt"], now.timestamp());

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn pinned_environments_in_returns_sorted_keys_and_empty_when_missing_or_corrupt() {
        let dir = temp_home("pinned-envs");
        assert!(pinned_environments_in(&dir).is_empty());

        let pin = |version: &str| crate::formation_remote::Pin {
            key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".to_owned(),
            version: version.to_owned(),
            mail: false,
        };
        crate::formation_remote::set_pin(&dir, "mac-studio", pin("0.90.0")).unwrap();
        crate::formation_remote::set_pin(&dir, "mac-mini", pin("0.90.0")).unwrap();
        let names: Vec<String> = pinned_environments_in(&dir)
            .into_iter()
            .map(|(env, _)| env)
            .collect();
        assert_eq!(names, vec!["mac-mini", "mac-studio"]);

        std::fs::write(dir.join("formation-remote.json"), "{corrupt").unwrap();
        assert!(pinned_environments_in(&dir).is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn run_cli_stdout_with_enforces_timeout_and_stdout_limit() {
        let path_env = OsStr::new("/usr/bin:/bin");
        let timed_out = run_cli_stdout_with(
            "/bin/sh",
            &["-c", "sleep 5"],
            path_env,
            &[],
            1024,
            std::time::Duration::from_millis(100),
        );
        assert_eq!(timed_out, None);

        let truncated = run_cli_stdout_with(
            "/bin/sh",
            &["-c", "printf 'abcdefghij'"],
            path_env,
            &[],
            4,
            std::time::Duration::from_secs(5),
        );
        assert_eq!(truncated.as_deref(), Some("abcd"));
    }

    fn machine(
        name: &str,
        updated_at: i64,
        accounts: Vec<ClaudeAccountUsage>,
        ag: Option<u32>,
    ) -> MachineAiUsage {
        MachineAiUsage {
            environment: Some(name.to_owned()),
            name: name.to_owned(),
            usage: AiUsage {
                updated_at,
                claude_accounts: accounts,
                codex_accounts: Vec::new(),
                antigravity: ag.map(|used_percent| AiUsageEntry {
                    used_percent,
                    resets_at: 1_796_349_600 + i64::from(used_percent),
                    updated_at: 0,
                    session: None,
                }),
            },
        }
    }

    #[test]
    fn merge_takes_the_newest_machines_usage_and_lists_every_pc_and_profile_once() {
        let mut stale = account("a1", "old@example.com", Some("Pro"), &["work", "side"], 10);
        stale.resets_at = 1_796_000_000;
        let fresh = account(
            "a1",
            "me@example.com",
            Some("Max"),
            &["side", "private"],
            40,
        );
        let merged = merge_ai_usage(vec![
            machine("my-mac", 100, vec![stale], None),
            machine("PC 1", 200, vec![fresh.clone()], None),
        ]);
        assert_eq!(
            merged.claude_accounts,
            vec![MergedClaudeAccount {
                account_uuid: "a1".to_owned(),
                email: "me@example.com".to_owned(),
                plan: Some("Max".to_owned()),
                profiles: vec!["private".to_owned(), "side".to_owned(), "work".to_owned()],
                used_percent: 40,
                resets_at: fresh.resets_at,
                machines: vec!["my-mac".to_owned(), "PC 1".to_owned()],
                session: None,
                day_budget: None,
            }]
        );
    }

    #[test]
    fn merge_keeps_the_first_machines_usage_on_a_tie_and_lists_accounts_by_first_appearance() {
        let merged = merge_ai_usage(vec![
            machine(
                "my-mac",
                100,
                vec![
                    account("a1", "me@example.com", None, &[], 10),
                    account("b2", "work@example.com", Some("Team"), &["biz"], 5),
                ],
                None,
            ),
            machine(
                "PC 1",
                100,
                vec![
                    account("c3", "c@example.com", None, &[], 7),
                    account("a1", "me@example.com", None, &[], 90),
                ],
                None,
            ),
        ]);
        let uuids: Vec<_> = merged
            .claude_accounts
            .iter()
            .map(|a| a.account_uuid.as_str())
            .collect();
        assert_eq!(uuids, ["a1", "b2", "c3"]);
        assert_eq!(merged.claude_accounts[0].used_percent, 10);
        assert_eq!(merged.claude_accounts[0].machines, ["my-mac", "PC 1"]);
        assert_eq!(merged.claude_accounts[1].machines, ["my-mac"]);
        assert_eq!(merged.claude_accounts[2].machines, ["PC 1"]);
    }

    #[test]
    fn merge_makes_antigravity_one_entry_from_the_newest_machine() {
        let merged = merge_ai_usage(vec![
            machine("my-mac", 300, vec![], Some(20)),
            machine("PC 1", 100, vec![], Some(80)),
            machine("PC 2", 200, vec![], None),
            machine("PC 3", 400, vec![], Some(55)),
        ]);
        assert_eq!(
            merged.antigravity,
            Some(MergedAntigravity {
                used_percent: 55,
                resets_at: 1_796_349_600 + 55,
                machines: vec!["my-mac".to_owned(), "PC 1".to_owned(), "PC 3".to_owned()],
                session: None,
                day_budget: None,
            })
        );
    }

    #[test]
    fn the_time_of_a_value_is_read_and_an_unreadable_one_is_zero() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claudeAccounts": [
                {"accountUuid": "a1", "email": "a@example.com", "profiles": [], "usedPercent": 1, "resetsAt": 1796349600, "updatedAt": 1795933500},
                {"accountUuid": "b2", "email": "b@example.com", "profiles": [], "usedPercent": 2, "resetsAt": 1796349600, "updatedAt": -5},
                {"accountUuid": "c3", "email": "c@example.com", "profiles": [], "usedPercent": 3, "resetsAt": 1796349600, "updatedAt": 1.5},
                {"accountUuid": "d4", "email": "d@example.com", "profiles": [], "usedPercent": 4, "resetsAt": 1796349600, "updatedAt": "1795933500"},
                {"accountUuid": "e5", "email": "e@example.com", "profiles": [], "usedPercent": 5, "resetsAt": 1796349600}
            ],
            "antigravity": {"usedPercent": 45, "resetsAt": 1796349600, "updatedAt": 18446744073709551615}
        }"#;
        let got = parse_ai_usage(json, 1_795_933_100);
        let times: Vec<i64> = got.claude_accounts.iter().map(|a| a.updated_at).collect();
        assert_eq!(times, [1_795_933_500, 0, 0, 0, 0]);
        assert_eq!(got.antigravity.unwrap().updated_at, 0);
        assert_eq!(got.updated_at, 1_795_933_000);
    }

    #[test]
    fn merge_takes_each_value_from_the_machine_that_fetched_it_last_whatever_its_file_time() {
        let mut mine = account("a1", "me@example.com", None, &[], 10);
        mine.updated_at = 100;
        let mut theirs = account("a1", "me@example.com", None, &[], 40);
        theirs.updated_at = 250;
        let mut a = machine("my-mac", 300, vec![mine], Some(20));
        a.usage.antigravity.as_mut().unwrap().updated_at = 100;
        let mut b = machine("PC 1", 200, vec![theirs], Some(80));
        b.usage.antigravity.as_mut().unwrap().updated_at = 250;
        let merged = merge_ai_usage(vec![a, b]);
        assert_eq!(merged.claude_accounts[0].used_percent, 40);
        assert_eq!(merged.claude_accounts[0].machines, ["my-mac", "PC 1"]);
        let ag = merged.antigravity.unwrap();
        assert_eq!(ag.used_percent, 80);
        assert_eq!(ag.machines, ["my-mac", "PC 1"]);
    }

    #[test]
    fn merge_lets_a_value_with_a_time_beat_one_without_and_decides_two_without_by_the_file() {
        let timed = |percent: u32, t: i64| {
            let mut a = account("a1", "me@example.com", None, &[], percent);
            a.updated_at = t;
            a
        };
        let pick = |machines: Vec<MachineAiUsage>| {
            merge_ai_usage(machines).claude_accounts[0].used_percent
        };
        assert_eq!(
            pick(vec![
                machine("my-mac", 500, vec![timed(10, 0)], None),
                machine("PC 1", 50, vec![timed(40, 100)], None),
            ]),
            40
        );
        assert_eq!(
            pick(vec![
                machine("my-mac", 50, vec![timed(10, 100)], None),
                machine("PC 1", 500, vec![timed(40, 0)], None),
            ]),
            10
        );
        assert_eq!(
            pick(vec![
                machine("my-mac", 100, vec![timed(10, 0)], None),
                machine("PC 1", 200, vec![timed(40, 0)], None),
            ]),
            40
        );
        assert_eq!(
            pick(vec![
                machine("my-mac", 300, vec![timed(10, 0)], None),
                machine("PC 1", 200, vec![timed(40, 0)], None),
            ]),
            10
        );
        assert_eq!(
            pick(vec![
                machine("my-mac", 100, vec![timed(10, 70)], None),
                machine("PC 1", 200, vec![timed(40, 70)], None),
            ]),
            40
        );
        assert_eq!(
            pick(vec![
                machine("my-mac", 100, vec![timed(10, 70)], None),
                machine("PC 1", 100, vec![timed(40, 70)], None),
            ]),
            10
        );

        let ag = |file: i64, t: i64, percent: u32| {
            let mut m = machine("m", file, vec![], Some(percent));
            m.usage.antigravity.as_mut().unwrap().updated_at = t;
            m
        };
        let ag_pick = |machines: Vec<MachineAiUsage>| {
            merge_ai_usage(machines).antigravity.unwrap().used_percent
        };
        assert_eq!(ag_pick(vec![ag(500, 0, 10), ag(50, 100, 40)]), 40);
        assert_eq!(ag_pick(vec![ag(100, 0, 10), ag(200, 0, 40)]), 40);
        assert_eq!(ag_pick(vec![ag(300, 0, 10), ag(200, 0, 40)]), 10);
        assert_eq!(ag_pick(vec![ag(100, 70, 10), ag(100, 70, 40)]), 10);
    }

    // #1877: this Mac refetched only Claude (no `agy` runs here), so its file is newer, but its
    // Antigravity value is the older one. The pass through the file and `merge_ai_usage` must still
    // answer the value that was fetched last.
    #[test]
    fn a_machine_that_refetched_only_claude_does_not_beat_the_antigravity_of_another() {
        let here = temp_home("stale-ag-here");
        let there = temp_home("stale-ag-there");
        let resets = 1_796_700_000;
        let claude = |t: i64, percent: u32| {
            let mut a = account("a1", "me@example.com", Some("Max"), &[], percent);
            a.resets_at = resets;
            a.updated_at = t;
            vec![a]
        };
        let ag = |t: i64, percent: u32| AiUsageEntry {
            used_percent: percent,
            resets_at: resets,
            updated_at: t,
            session: None,
        };
        merge_and_write_usage_in(
            &there,
            1_796_299_953,
            Some(claude(1_796_299_953, 30)),
            None,
            Some(ag(1_796_299_953, 46)),
        )
        .unwrap();
        merge_and_write_usage_in(
            &here,
            1_796_290_000,
            Some(claude(1_796_290_000, 20)),
            None,
            Some(ag(1_796_290_000, 29)),
        )
        .unwrap();
        merge_and_write_usage_in(
            &here,
            1_796_300_954,
            Some(claude(1_796_300_954, 25)),
            None,
            None,
        )
        .unwrap();

        let now = 1_796_301_000;
        let local = read_ai_usage_in(&here, now);
        let remote = read_ai_usage_in(&there, now);
        assert_eq!(local.updated_at, 1_796_300_954);
        assert_eq!(
            local.antigravity.as_ref().unwrap().updated_at,
            1_796_290_000
        );
        let merged = merge_ai_usage(vec![
            MachineAiUsage {
                environment: None,
                name: "my-mac".to_owned(),
                usage: local,
            },
            MachineAiUsage {
                environment: Some("PC 1".to_owned()),
                name: "PC 1".to_owned(),
                usage: remote,
            },
        ]);
        let merged_ag = merged.antigravity.unwrap();
        assert_eq!(merged_ag.used_percent, 46);
        assert_eq!(merged_ag.machines, ["my-mac", "PC 1"]);
        assert_eq!(merged.claude_accounts[0].used_percent, 25);

        let _ = std::fs::remove_dir_all(&here);
        let _ = std::fs::remove_dir_all(&there);
    }

    // #1877: the same for a Claude account whose run failed while another account's run made the file new.
    #[test]
    fn a_claude_account_kept_after_a_failed_run_does_not_beat_a_fresh_value_of_another_machine() {
        let query = |uuid: &str| AccountQuery {
            account: ClaudeAccount {
                uuid: uuid.to_owned(),
                email: format!("{uuid}@example.com"),
                plan: None,
            },
            profiles: Vec::new(),
            config_dirs: vec![None],
        };
        let entry = |percent: u32, t: i64| ClaudeParsedUsage {
            weekly: AiUsageEntry {
                used_percent: percent,
                resets_at: 1_796_700_000,
                updated_at: t,
                session: None,
            },
            session: None,
        };
        let here = temp_home("stale-claude-here");
        let mut first = merge_claude_accounts(
            &[query("a1"), query("b2")],
            vec![
                Some(entry(29, 1_796_290_000)),
                Some(entry(5, 1_796_290_000)),
            ],
            &[],
        );
        assert_eq!(first[0].updated_at, 1_796_290_000);
        merge_and_write_usage_in(
            &here,
            1_796_290_000,
            Some(std::mem::take(&mut first)),
            None,
            None,
        )
        .unwrap();
        let previous = read_ai_usage_in(&here, 1_796_300_000).claude_accounts;
        let second = merge_claude_accounts(
            &[query("a1"), query("b2")],
            vec![None, Some(entry(6, 1_796_300_954))],
            &previous,
        );
        merge_and_write_usage_in(&here, 1_796_300_954, Some(second), None, None).unwrap();
        let local = read_ai_usage_in(&here, 1_796_301_000);
        assert_eq!(local.updated_at, 1_796_300_954);

        let mut theirs = account("a1", "a1@example.com", None, &[], 46);
        theirs.resets_at = 1_796_700_000;
        theirs.updated_at = 1_796_299_953;
        let merged = merge_ai_usage(vec![
            MachineAiUsage {
                environment: None,
                name: "my-mac".to_owned(),
                usage: local,
            },
            machine("PC 1", 1_796_299_953, vec![theirs], None),
        ]);
        let by_uuid = |u: &str| {
            merged
                .claude_accounts
                .iter()
                .find(|a| a.account_uuid == u)
                .unwrap()
        };
        assert_eq!(by_uuid("a1").used_percent, 46);
        assert_eq!(by_uuid("b2").used_percent, 6);
        let _ = std::fs::remove_dir_all(&here);
    }

    #[test]
    fn merge_adds_nothing_for_a_machine_that_gave_nothing() {
        let merged = merge_ai_usage(vec![
            machine(
                "my-mac",
                100,
                vec![account("a1", "me@example.com", Some("Max"), &["work"], 12)],
                None,
            ),
            MachineAiUsage {
                environment: Some("PC 1".to_owned()),
                name: "PC 1".to_owned(),
                usage: AiUsage::default(),
            },
        ]);
        assert_eq!(merged.claude_accounts.len(), 1);
        assert_eq!(merged.claude_accounts[0].machines, ["my-mac"]);
        assert_eq!(merged.antigravity, None);
        let empty = merge_ai_usage(vec![]);
        assert!(empty.claude_accounts.is_empty());
        assert_eq!(empty.antigravity, None);
    }

    #[test]
    fn ai_usage_all_serializes_in_camel_case() {
        let merged = merge_ai_usage(vec![machine(
            "my-mac",
            100,
            vec![account("a1", "me@example.com", Some("Max"), &["work"], 12)],
            Some(30),
        )]);
        let v = serde_json::to_value(&merged).unwrap();
        assert!(v.get("machines").is_none());
        assert_eq!(v["claudeAccounts"][0]["accountUuid"], "a1");
        assert_eq!(v["claudeAccounts"][0]["usedPercent"], 12);
        assert_eq!(v["claudeAccounts"][0]["machines"][0], "my-mac");
        assert_eq!(v["antigravity"]["usedPercent"], 30);
        assert_eq!(v["antigravity"]["machines"][0], "my-mac");
    }

    #[test]
    fn machine_ai_usage_and_launchd_target_serialize_in_camel_case() {
        let usage = MachineAiUsage {
            environment: Some("mac-studio".to_owned()),
            name: "mac-studio".to_owned(),
            usage: AiUsage {
                updated_at: 1_795_933_000,
                claude_accounts: vec![account("a1", "me@example.com", Some("Max"), &["work"], 25)],
                codex_accounts: Vec::new(),
                antigravity: None,
            },
        };
        let v = serde_json::to_value(&usage).unwrap();
        assert_eq!(v["environment"], "mac-studio");
        assert_eq!(v["name"], "mac-studio");
        assert_eq!(v["usage"]["updatedAt"], 1_795_933_000);
        assert_eq!(v["usage"]["claudeAccounts"][0]["usedPercent"], 25);
        assert_eq!(v["usage"]["claudeAccounts"][0]["accountUuid"], "a1");
        assert_eq!(v["usage"]["claudeAccounts"][0]["profiles"][0], "work");
        assert_eq!(v["usage"]["antigravity"], Value::Null);

        let target = AiUsageLaunchdTarget {
            environment: None,
            name: "my-mac".to_owned(),
            enabled: true,
            error: None,
        };
        let tv = serde_json::to_value(&target).unwrap();
        assert_eq!(tv["environment"], Value::Null);
        assert_eq!(tv["name"], "my-mac");
        assert_eq!(tv["enabled"], true);
        assert_eq!(tv["error"], Value::Null);
    }

    #[test]
    fn session_usage_parses_drops_expired_or_invalid_and_keeps_account() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claudeAccounts": [
                {
                    "accountUuid": "a1", "email": "valid@example.com", "plan": "Max", "profiles": ["work"],
                    "usedPercent": 20, "resetsAt": 1796349600,
                    "session": {"usedPercent": 85, "resetsAt": 1795940000}
                },
                {
                    "accountUuid": "b2", "email": "expired@example.com", "profiles": [],
                    "usedPercent": 30, "resetsAt": 1796349600,
                    "session": {"usedPercent": 50, "resetsAt": 1795933100}
                },
                {
                    "accountUuid": "c3", "email": "bad@example.com", "profiles": [],
                    "usedPercent": 40, "resetsAt": 1796349600,
                    "session": {"usedPercent": "bad", "resetsAt": 1795940000}
                },
                {
                    "accountUuid": "d4", "email": "legacy@example.com", "profiles": [],
                    "usedPercent": 50, "resetsAt": 1796349600
                }
            ]
        }"#;
        let got = parse_ai_usage(json, 1_795_933_100);
        assert_eq!(got.claude_accounts.len(), 4);
        assert_eq!(
            got.claude_accounts[0].session,
            Some(SessionUsage {
                used_percent: 85,
                resets_at: Some(1_795_940_000),
            })
        );
        assert_eq!(got.claude_accounts[1].used_percent, 30);
        assert_eq!(got.claude_accounts[1].session, None);
        assert_eq!(got.claude_accounts[2].used_percent, 40);
        assert_eq!(got.claude_accounts[2].session, None);
        assert_eq!(got.claude_accounts[3].used_percent, 50);
        assert_eq!(got.claude_accounts[3].session, None);
    }

    #[test]
    fn merge_uses_session_from_latest_snapshot_machine() {
        let mut older = account("a1", "me@example.com", Some("Max"), &["work"], 10);
        older.updated_at = 100;
        older.session = Some(SessionUsage {
            used_percent: 30,
            resets_at: Some(1_796_000_000),
        });

        let mut newer = account("a1", "me@example.com", Some("Max"), &["work"], 25);
        newer.updated_at = 200;
        newer.session = Some(SessionUsage {
            used_percent: 85,
            resets_at: Some(1_796_010_000),
        });

        let merged = merge_ai_usage(vec![
            machine("my-mac", 300, vec![older.clone()], None),
            machine("PC 1", 200, vec![newer], None),
        ]);
        assert_eq!(
            merged.claude_accounts[0].session,
            Some(SessionUsage {
                used_percent: 85,
                resets_at: Some(1_796_010_000),
            })
        );

        let mut newer_no_session = account("a1", "me@example.com", Some("Max"), &["work"], 35);
        newer_no_session.updated_at = 300;
        let merged_none = merge_ai_usage(vec![
            machine("my-mac", 300, vec![older], None),
            machine("PC 1", 300, vec![newer_no_session], None),
        ]);
        assert_eq!(merged_none.claude_accounts[0].session, None);

        let v_some = serde_json::to_value(&merged.claude_accounts[0]).unwrap();
        assert_eq!(v_some["session"]["usedPercent"], 85);
        assert_eq!(v_some["session"]["resetsAt"], 1_796_010_000);
        let v_none = serde_json::to_value(&merged_none.claude_accounts[0]).unwrap();
        assert!(v_none.get("session").is_none());
    }

    fn local_ts(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32, offset_secs: i32) -> i64 {
        let offset = FixedOffset::east_opt(offset_secs).unwrap();
        offset
            .with_ymd_and_hms(y, m, d, h, min, s)
            .single()
            .unwrap()
            .timestamp()
    }

    #[test]
    fn day_budget_slots_one_through_eight_and_clamping() {
        const JST: i32 = 9 * 3600;
        // Resets 2026-12-11 11:00:00 JST -> trailing = 11, leading = 13.
        // Slots: [13, 10, 10, 10, 10, 10, 10, 11], cumulative: [13, 23, 33, 43, 53, 63, 73, 84].
        let resets_at = local_ts(2026, 12, 11, 11, 0, 0, JST);
        let expected_cumulative = [
            (3, 13),  // 8 days before reset -> clamped to slot 1
            (4, 13),  // slot 1 (7 days before reset)
            (5, 23),  // slot 2
            (6, 33),  // slot 3
            (7, 43),  // slot 4
            (8, 53),  // slot 5
            (9, 63),  // slot 6
            (10, 73), // slot 7
            (11, 84), // slot 8 (reset day)
            (12, 84), // day after reset -> clamped to slot 8
        ];
        for (day, expected) in expected_cumulative {
            let now = local_ts(2026, 12, day, 12, 0, 0, JST);
            let b = day_budget(0, resets_at, now, JST).unwrap();
            assert_eq!(b.today, expected, "day 12/{day:02}");
            assert_eq!(b.today_level, TodayLevel::Intact, "day 12/{day:02}");
            assert_eq!(b.reserve, None);
            assert_eq!(b.reserve_level, None);
        }
    }

    #[test]
    fn day_budget_reset_hour_ceiling_and_zero_slot_edges() {
        const JST: i32 = 9 * 3600;
        let slot1_now = local_ts(2026, 12, 4, 15, 0, 0, JST);
        let slot8_now = local_ts(2026, 12, 11, 9, 0, 0, JST);

        // 11:00:00 -> trailing 11, leading 13
        let r_exact = local_ts(2026, 12, 11, 11, 0, 0, JST);
        assert_eq!(day_budget(0, r_exact, slot1_now, JST).unwrap().today, 13);

        // 11:00:01 -> trailing 12, leading 12
        let r_plus_sec = local_ts(2026, 12, 11, 11, 0, 1, JST);
        assert_eq!(day_budget(0, r_plus_sec, slot1_now, JST).unwrap().today, 12);

        // 11:01:00 -> trailing 12, leading 12
        let r_plus_min = local_ts(2026, 12, 11, 11, 1, 0, JST);
        assert_eq!(day_budget(0, r_plus_min, slot1_now, JST).unwrap().today, 12);

        // 00:00:00 -> trailing 0, leading 24
        let r_midnight = local_ts(2026, 12, 11, 0, 0, 0, JST);
        assert_eq!(day_budget(0, r_midnight, slot1_now, JST).unwrap().today, 24);
        // Slot 8 has allocation 0: with carryover (today > 0) -> Intact, with today == 0 -> Out.
        let b_carry = day_budget(80, r_midnight, slot8_now, JST).unwrap();
        assert_eq!(b_carry.today, 4);
        assert_eq!(b_carry.today_level, TodayLevel::Intact);
        let b_zero = day_budget(84, r_midnight, slot8_now, JST).unwrap();
        assert_eq!(b_zero.today, 0);
        assert_eq!(b_zero.today_level, TodayLevel::Out);

        // 23:00:00 -> trailing 23, leading 1
        let r_2300 = local_ts(2026, 12, 11, 23, 0, 0, JST);
        assert_eq!(day_budget(0, r_2300, slot1_now, JST).unwrap().today, 1);

        // 23:01:00 -> trailing 24, leading 0 (slot 1 alloc is 0 -> today == 0 is Out)
        let r_2301 = local_ts(2026, 12, 11, 23, 1, 0, JST);
        let b_lead_zero = day_budget(0, r_2301, slot1_now, JST).unwrap();
        assert_eq!(b_lead_zero.today, 0);
        assert_eq!(b_lead_zero.today_level, TodayLevel::Out);
        assert_eq!(b_lead_zero.reserve, None);
    }

    #[test]
    fn day_budget_today_level_thresholds() {
        const JST: i32 = 9 * 3600;
        // Resets 2026-12-11 11:00 JST -> slot 1 = 13, slot 2 = 10 (cumulative = 23).
        let resets_at = local_ts(2026, 12, 11, 11, 0, 0, JST);
        let slot2_now = local_ts(2026, 12, 5, 12, 0, 0, JST);
        let cases = [
            (8, 15, TodayLevel::Intact),  // carryover > 10
            (13, 10, TodayLevel::Intact), // exact full slot (10)
            (14, 9, TodayLevel::Cutting), // started cutting
            (20, 3, TodayLevel::Cutting), // exact 30% of 10 (3 >= 3.0)
            (21, 2, TodayLevel::Low),     // < 30% of 10
            (22, 1, TodayLevel::Low),     // > 0 and < 30%
            (23, 0, TodayLevel::Out),     // 0 remaining
        ];
        for (used, expected_today, expected_level) in cases {
            let b = day_budget(used, resets_at, slot2_now, JST).unwrap();
            assert_eq!(b.today, expected_today, "used={used}");
            assert_eq!(b.today_level, expected_level, "used={used}");
            assert_eq!(b.reserve, None, "used={used}");
        }

        // Non-10 slot allocation: slot 8 = 11 (30% = 3.3 -> 3 is Low, 4 is Cutting).
        let slot8_now = local_ts(2026, 12, 11, 9, 0, 0, JST);
        assert_eq!(
            day_budget(80, resets_at, slot8_now, JST)
                .unwrap()
                .today_level,
            TodayLevel::Cutting
        );
        assert_eq!(
            day_budget(81, resets_at, slot8_now, JST)
                .unwrap()
                .today_level,
            TodayLevel::Low
        );
    }

    #[test]
    fn day_budget_reserve_boundaries_and_negative() {
        const JST: i32 = 9 * 3600;
        // Resets 2026-12-09 16:59 JST -> trailing = 17, leading = 7; slot 2 cumulative = 17.
        let resets_at = local_ts(2026, 12, 9, 16, 59, 0, JST);
        let slot2_now = local_ts(2026, 12, 3, 12, 0, 0, JST);

        // Excess = 0 -> reserve not shown.
        let b_exact = day_budget(17, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_exact.today, 0);
        assert_eq!(b_exact.today_level, TodayLevel::Out);
        assert_eq!(b_exact.reserve, None);
        assert_eq!(b_exact.reserve_level, None);

        // Excess = 1 -> reserve 15 (Low).
        let b_one = day_budget(18, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_one.reserve, Some(15));
        assert_eq!(b_one.reserve_level, Some(ReserveLevel::Low));

        // Excess = 7 -> reserve 9 (Low), matching #1930 example.
        let b_mid = day_budget(24, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_mid.reserve, Some(9));
        assert_eq!(b_mid.reserve_level, Some(ReserveLevel::Low));

        // Reserve = 5 (boundary) -> Low; reserve = 4 -> Out.
        let b_five = day_budget(28, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_five.reserve, Some(5));
        assert_eq!(b_five.reserve_level, Some(ReserveLevel::Low));
        let b_four = day_budget(29, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_four.reserve, Some(4));
        assert_eq!(b_four.reserve_level, Some(ReserveLevel::Out));

        // Reserve = 0 -> Out; negative reserve -> kept negative and Out.
        let b_zero = day_budget(33, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_zero.reserve, Some(0));
        assert_eq!(b_zero.reserve_level, Some(ReserveLevel::Out));
        let b_neg = day_budget(37, resets_at, slot2_now, JST).unwrap();
        assert_eq!(b_neg.reserve, Some(-4));
        assert_eq!(b_neg.reserve_level, Some(ReserveLevel::Out));
    }

    #[test]
    fn day_budget_respects_timezone_offset() {
        // 2026-12-10 18:00:00 UTC:
        // - In UTC (+0): 12/10 18:00 -> trailing 18, leading 6, reset date 12/10, start 12/03.
        // - In JST (+9): 12/11 03:00 -> trailing 3, leading 21, reset date 12/11, start 12/04.
        // - In EST (-5): 12/10 13:00 -> trailing 13, leading 11, reset date 12/10, start 12/03.
        let resets_at = local_ts(2026, 12, 10, 18, 0, 0, 0);
        // 2026-12-03 20:00:00 UTC:
        // - In UTC (+0): 12/03 -> slot 1 -> cumulative = 6.
        // - In JST (+9): 12/04 -> slot 1 -> cumulative = 21.
        // - In EST (-5): 12/03 -> slot 1 -> cumulative = 11.
        let now = local_ts(2026, 12, 3, 20, 0, 0, 0);

        assert_eq!(day_budget(0, resets_at, now, 0).unwrap().today, 6);
        assert_eq!(day_budget(0, resets_at, now, 9 * 3600).unwrap().today, 21);
        assert_eq!(day_budget(0, resets_at, now, -5 * 3600).unwrap().today, 11);
    }

    #[test]
    fn day_budget_returns_none_for_missing_or_invalid_inputs() {
        let valid_now = local_ts(2026, 12, 4, 12, 0, 0, 0);
        let valid_reset = local_ts(2026, 12, 11, 11, 0, 0, 0);
        assert_eq!(day_budget(10, 0, valid_now, 0), None);
        assert_eq!(day_budget(10, -100, valid_now, 0), None);
        assert_eq!(day_budget(10, i64::MAX, valid_now, 0), None);
        assert_eq!(day_budget(10, valid_reset, i64::MAX, 0), None);
        assert_eq!(day_budget(10, valid_reset, valid_now, 86_400), None);
        assert_eq!(day_budget(10, valid_reset, valid_now, -86_400), None);
    }

    #[test]
    fn attach_day_budgets_and_serialization() {
        const JST: i32 = 9 * 3600;
        let resets_at = local_ts(2026, 12, 9, 16, 59, 0, JST);
        let now = local_ts(2026, 12, 3, 12, 0, 0, JST);

        let mut a1 = account("a1", "work@example.com", Some("Max"), &["work"], 24);
        a1.resets_at = resets_at;
        let mut a2 = account("a2", "main@example.com", Some("Pro"), &[], 1);
        a2.resets_at = local_ts(2026, 12, 10, 10, 59, 0, JST);

        let mut merged = merge_ai_usage(vec![machine("my-mac", 100, vec![a1, a2], None)]);
        // Before attach_day_budgets, day_budget is None and omitted from JSON.
        assert!(serde_json::to_value(&merged.claude_accounts[0])
            .unwrap()
            .get("dayBudget")
            .is_none());

        attach_day_budgets(&mut merged, now, JST, &AiUsageSettings::default());

        let v0 = serde_json::to_value(&merged.claude_accounts[0]).unwrap();
        assert_eq!(v0["dayBudget"]["today"], 0);
        assert_eq!(v0["dayBudget"]["todayLevel"], "out");
        assert_eq!(v0["dayBudget"]["reserve"], 9);
        assert_eq!(v0["dayBudget"]["reserveLevel"], "low");

        let v1 = serde_json::to_value(&merged.claude_accounts[1]).unwrap();
        assert_eq!(v1["dayBudget"]["today"], 12);
        assert_eq!(v1["dayBudget"]["todayLevel"], "cutting");
        assert!(v1["dayBudget"].get("reserve").is_none());
        assert!(v1["dayBudget"].get("reserveLevel").is_none());
    }

    // The real output of `agy -p /usage` (2026-12-06): the 5-hour limit sits in the group of the weekly one,
    // and the `3p-*` buckets of another group have no reset time while unused.
    const AGY_SAMPLE: &str = r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.2446,"reset_time":"2026-12-08T07:43:23Z"},{"id":"gemini-5h","window":"5h","remaining_fraction":1,"reset_time":"2026-12-06T02:39:50Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},{"id":"3p-5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}"#;

    #[test]
    fn parses_the_antigravity_five_hour_limit_of_the_weekly_group() {
        let entry = parse_antigravity_usage(AGY_SAMPLE, 1_796_518_800).unwrap();
        assert_eq!(entry.used_percent, 76);
        assert_eq!(entry.resets_at, 1_796_715_803);
        assert_eq!(
            entry.session,
            Some(SessionUsage {
                used_percent: 0,
                resets_at: Some(1_796_524_790),
            })
        );
    }

    #[test]
    fn a_missing_or_invalid_antigravity_five_hour_limit_keeps_the_weekly_value() {
        let weekly = r#"{"id":"gemini-weekly","remaining_fraction":0.5,"reset_time":"2026-12-08T07:43:23Z"}"#;
        let with = |rest: &str| {
            format!(
                r#"{{"command":{{"data":{{"groups":[{{"name":"Gemini Models","buckets":[{weekly}{rest}]}}]}}}}}}"#
            )
        };
        let cases = [
            with(""),
            with(r#",{"id":"gemini-5h","remaining_fraction":1.5,"reset_time":"2026-12-06T02:39:50Z"}"#),
            with(r#",{"id":"gemini-5h","remaining_fraction":-0.1,"reset_time":"2026-12-06T02:39:50Z"}"#),
            with(r#",{"id":"gemini-5h","remaining_fraction":"0.5","reset_time":"2026-12-06T02:39:50Z"}"#),
            with(r#",{"id":"gemini-5h","remaining_fraction":0.5,"reset_time":"soon"}"#),
            with(r#",{"id":"gemini-5h","remaining_fraction":0.5}"#),
            // Only the `3p-5h` bucket of another group is there: it is not read.
            r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":0.5,"reset_time":"2026-12-08T07:43:23Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","remaining_fraction":0.5,"reset_time":"2026-12-06T02:39:50Z"}]}]}}}"#.to_owned(),
            // A `gemini-5h` in a group that holds no weekly bucket is not the weekly group's.
            r#"{"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","remaining_fraction":0.5,"reset_time":"2026-12-08T07:43:23Z"}]},{"name":"Other","buckets":[{"id":"gemini-5h","remaining_fraction":0.5,"reset_time":"2026-12-06T02:39:50Z"}]}]}}}"#.to_owned(),
        ];
        for raw in cases {
            let entry = parse_antigravity_usage(&raw, 1_796_518_800).expect(&raw);
            assert_eq!(entry.used_percent, 50, "{raw}");
            assert_eq!(entry.session, None, "{raw}");
        }
    }

    #[test]
    fn the_antigravity_five_hour_limit_is_written_read_and_dropped_when_it_ends() {
        let home = temp_home("agy-session");
        let entry = parse_antigravity_usage(AGY_SAMPLE, 1_796_518_800).unwrap();
        merge_and_write_usage_in(&home, 1_796_518_800, None, None, Some(entry.clone())).unwrap();
        let text = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["antigravity"]["session"]["usedPercent"], 0);
        assert_eq!(v["antigravity"]["session"]["resetsAt"], 1_796_524_790);

        assert_eq!(
            read_ai_usage_in(&home, 1_796_524_789).antigravity,
            Some(entry.clone())
        );
        // The 5-hour limit has ended, and the weekly one has not.
        let after = read_ai_usage_in(&home, 1_796_524_790).antigravity.unwrap();
        assert_eq!(after.session, None);
        assert_eq!(after.used_percent, 76);
        assert_eq!(after.resets_at, 1_796_715_803);

        // A fetch without a 5-hour limit does not keep the old one.
        let mut without = entry;
        without.session = None;
        merge_and_write_usage_in(&home, 1_796_519_000, None, None, Some(without)).unwrap();
        let text = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert!(v["antigravity"].get("session").is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn an_invalid_antigravity_session_in_the_file_is_dropped_and_the_weekly_value_is_kept() {
        for session in [
            r#""session": {"usedPercent": "bad", "resetsAt": 1796349700}"#,
            r#""session": {"usedPercent": 10}"#,
            r#""session": "x""#,
        ] {
            let json = format!(
                r#"{{"updatedAt": 1795933000, "antigravity": {{"usedPercent": 35, "resetsAt": 1796349600, {session}}}}}"#
            );
            let got = parse_ai_usage(&json, 1_795_933_100).antigravity.unwrap();
            assert_eq!(got.used_percent, 35, "{session}");
            assert_eq!(got.session, None, "{session}");
        }
    }

    #[test]
    fn merge_takes_the_antigravity_session_of_the_machine_whose_value_is_newest() {
        let session = |used_percent, resets_at| {
            Some(SessionUsage {
                used_percent,
                resets_at: Some(resets_at),
            })
        };
        let mut old = machine("my-mac", 300, vec![], Some(20));
        old.usage.antigravity.as_mut().unwrap().updated_at = 100;
        old.usage.antigravity.as_mut().unwrap().session = session(10, 1_796_000_000);
        let mut new = machine("PC 1", 200, vec![], Some(55));
        new.usage.antigravity.as_mut().unwrap().updated_at = 250;
        new.usage.antigravity.as_mut().unwrap().session = session(70, 1_796_100_000);
        let merged = merge_ai_usage(vec![old.clone(), new.clone()]);
        let ag = merged.antigravity.unwrap();
        assert_eq!(ag.used_percent, 55);
        assert_eq!(ag.session, session(70, 1_796_100_000));

        // The newest value has no 5-hour limit: the older machine's is not mixed in.
        new.usage.antigravity.as_mut().unwrap().session = None;
        let merged = merge_ai_usage(vec![old, new]);
        let ag = merged.antigravity.unwrap();
        assert_eq!(ag.used_percent, 55);
        assert_eq!(ag.session, None);
    }

    #[test]
    fn attach_day_budgets_gives_antigravity_the_budget_of_a_claude_account() {
        const JST: i32 = 9 * 3600;
        let now = local_ts(2026, 12, 3, 12, 0, 0, JST);
        let mut a1 = account("a1", "work@example.com", Some("Max"), &[], 24);
        a1.resets_at = local_ts(2026, 12, 9, 16, 59, 0, JST);
        let mut m = machine("my-mac", 100, vec![a1], Some(24));
        m.usage.antigravity.as_mut().unwrap().resets_at = local_ts(2026, 12, 9, 16, 59, 0, JST);
        m.usage.antigravity.as_mut().unwrap().session = Some(SessionUsage {
            used_percent: 3,
            resets_at: Some(now + 3600),
        });
        let mut merged = merge_ai_usage(vec![m]);
        let before = serde_json::to_value(merged.antigravity.as_ref().unwrap()).unwrap();
        assert!(before.get("dayBudget").is_none());
        assert_eq!(before["session"]["usedPercent"], 3);

        attach_day_budgets(&mut merged, now, JST, &AiUsageSettings::default());

        let v = serde_json::to_value(merged.antigravity.as_ref().unwrap()).unwrap();
        assert_eq!(v["dayBudget"]["today"], 0);
        assert_eq!(v["dayBudget"]["todayLevel"], "out");
        assert_eq!(v["dayBudget"]["reserve"], 9);
        assert_eq!(v["dayBudget"]["reserveLevel"], "low");
        assert_eq!(
            merged.antigravity.unwrap().day_budget,
            merged.claude_accounts[0].day_budget
        );
    }

    #[test]
    fn claude_session_without_resets_at_is_preserved_across_write_and_read() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claudeAccounts": [
                {
                    "accountUuid": "a1", "email": "zero@example.com", "profiles": [],
                    "usedPercent": 20, "resetsAt": 1796349600,
                    "session": {"usedPercent": 0}
                },
                {
                    "accountUuid": "a2", "email": "null-reset@example.com", "profiles": [],
                    "usedPercent": 25, "resetsAt": 1796349600,
                    "session": {"usedPercent": 0, "resetsAt": null}
                },
                {
                    "accountUuid": "a3", "email": "bad-reset@example.com", "profiles": [],
                    "usedPercent": 30, "resetsAt": 1796349600,
                    "session": {"usedPercent": 0, "resetsAt": "soon"}
                }
            ]
        }"#;
        let got = parse_ai_usage(json, 1_795_933_100);
        assert_eq!(
            got.claude_accounts[0].session,
            Some(SessionUsage {
                used_percent: 0,
                resets_at: None,
            })
        );
        assert_eq!(
            got.claude_accounts[1].session,
            Some(SessionUsage {
                used_percent: 0,
                resets_at: None,
            })
        );
        assert_eq!(got.claude_accounts[2].session, None);

        let serialized = serde_json::to_value(&got.claude_accounts[0]).unwrap();
        assert_eq!(serialized["session"]["usedPercent"], 0);
        assert!(serialized["session"].get("resetsAt").is_none());
    }

    #[test]
    fn run_fetch_in_falls_back_to_next_config_dir_when_first_returns_no_usage() {
        use std::os::unix::fs::PermissionsExt;

        let home = temp_home("run-fetch-fallback");
        let bin_dir = home.join(".local/bin");
        let profiles = home.join(".config/claude/profiles");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(profiles.join("team")).unwrap();

        let acct_json = state(
            "a1",
            "team@example.com",
            r#", "organizationType": "claude_team""#,
        );
        std::fs::write(home.join(".claude.json"), &acct_json).unwrap();
        std::fs::write(profiles.join("team/.claude.json"), &acct_json).unwrap();

        let write_exe = |name: &str, body: &str| {
            let p = bin_dir.join(name);
            std::fs::write(&p, body).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        let calls = home.join("claude-calls.log");
        write_exe("pgrep", "#!/bin/sh\nexit 1\n");
        write_exe(
            "claude",
            &format!(
                "#!/bin/sh\necho \"${{CLAUDE_CONFIG_DIR-unset}}\" >> '{}'\ncase \"${{CLAUDE_CONFIG_DIR-unset}}\" in\n  unset) printf '%s' '{{\"result\":\"Estimated cost: $0.0000\"}}' ;;\n  */team) printf '%s' '{{\"result\":\"Current session: 26% used · resets 3:20am (UTC)\\nCurrent week (all models): 17% used · resets Dec 4, 2026, 11am (Asia/Tokyo)\"}}' ;;\n  *) exit 1 ;;\nesac\n",
                calls.display()
            ),
        );

        let now = DateTime::parse_from_rfc3339("2026-11-30T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let path_env = extended_path(&home, Some(OsStr::new("/usr/bin:/bin")));
        run_fetch_in(&home, &path_env, now).unwrap();

        let logged: Vec<String> = std::fs::read_to_string(&calls)
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
        assert_eq!(
            logged,
            vec![
                "unset".to_owned(),
                profiles.join("team").display().to_string(),
            ]
        );
        let read = read_ai_usage_in(&home, now.timestamp());
        assert_eq!(read.claude_accounts.len(), 1);
        assert_eq!(read.claude_accounts[0].used_percent, 17);
        assert_eq!(
            read.claude_accounts[0].session,
            Some(SessionUsage {
                used_percent: 26,
                resets_at: Some(
                    DateTime::parse_from_rfc3339("2026-11-30T03:20:00Z")
                        .unwrap()
                        .timestamp()
                ),
            })
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn settings_default_validate_roundtrip_and_fallback() {
        let dir = temp_home("ai-usage-settings");
        assert_eq!(read_settings_in(&dir), AiUsageSettings::default());

        let custom = AiUsageSettings {
            daily_percent: 12,
            reserve_percent: 20,
            today_low_percent: 25,
            reserve_out_percent: 8,
            hot_percent: 75,
            session_step_percent: 15,
            fetch_interval_secs: 300,
            account_names: BTreeMap::new(),
            account_order: Vec::new(),
        };
        write_settings_in(&dir, &custom).unwrap();
        assert_eq!(read_settings_in(&dir), custom);

        // Rejects invalid bounds and sum > 100
        let mut bad = custom.clone();
        bad.daily_percent = 15;
        bad.reserve_percent = 15; // 15*6 + 15 = 105 > 100
        assert!(write_settings_in(&dir, &bad).is_err());

        bad = custom.clone();
        bad.fetch_interval_secs = 120;
        assert!(write_settings_in(&dir, &bad).is_err());

        bad = custom.clone();
        bad.hot_percent = 40;
        assert!(write_settings_in(&dir, &bad).is_err());

        // Partial/corrupt JSON falls back field by field
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"dailyPercent": 11, "reservePercent": 999, "fetchIntervalSecs": 60}"#,
        )
        .unwrap();
        let read = read_settings_in(&dir);
        assert_eq!(read.daily_percent, 11);
        assert_eq!(read.reserve_percent, DEFAULT_RESERVE_PERCENT);
        assert_eq!(read.fetch_interval_secs, 60);
        assert_eq!(read.hot_percent, DEFAULT_HOT_PERCENT);

        // Sum > 100 on disk resets daily+reserve pair
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"dailyPercent": 16, "reservePercent": 20}"#,
        )
        .unwrap();
        let read2 = read_settings_in(&dir);
        assert_eq!(read2.daily_percent, DEFAULT_DAILY_PERCENT);
        assert_eq!(read2.reserve_percent, DEFAULT_RESERVE_PERCENT);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn account_names_crud_validation_preservation_and_compat() {
        let dir = temp_home("ai-usage-account-names");

        // Backward compatibility: existing JSON without accountNames reads empty map.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"dailyPercent": 11, "reservePercent": 16, "fetchIntervalSecs": 180}"#,
        )
        .unwrap();
        let initial = read_settings_in(&dir);
        assert_eq!(initial.daily_percent, 11);
        assert!(initial.account_names.is_empty());

        // Set and trim names across Claude, Codex, Antigravity.
        let names = set_account_name_in(&dir, "claude:u1", "  会社アカウント  ").unwrap();
        assert_eq!(
            names.get("claude:u1").map(String::as_str),
            Some("会社アカウント")
        );
        let names = set_account_name_in(&dir, "codex:c1", "個人 Codex").unwrap();
        assert_eq!(names.len(), 2);
        let names = set_account_name_in(&dir, "antigravity", "AGY 仕事用").unwrap();
        assert_eq!(names.len(), 3);
        assert_eq!(read_settings_in(&dir).account_names, names);

        // Saving other settings preserves account_names on disk and in returned value.
        let (saved, changed) = save_settings_preserving_names_in(
            &dir,
            AiUsageSettings {
                hot_percent: 70,
                ..AiUsageSettings::default()
            },
        )
        .unwrap();
        assert!(!changed);
        assert_eq!(saved.hot_percent, 70);
        assert_eq!(saved.account_names, names);
        assert_eq!(read_settings_in(&dir).account_names, names);

        // Blank or whitespace-only name removes the entry.
        let after_remove = set_account_name_in(&dir, "claude:u1", "   ").unwrap();
        assert!(!after_remove.contains_key("claude:u1"));
        assert_eq!(after_remove.len(), 2);

        // Validation: empty key, control chars, over-length key/name are rejected.
        assert!(set_account_name_in(&dir, "", "ok").is_err());
        assert!(set_account_name_in(&dir, "claude:\n1", "ok").is_err());
        assert!(set_account_name_in(&dir, &"k".repeat(201), "ok").is_err());
        assert!(set_account_name_in(&dir, "claude:u1", "bad\nname").is_err());
        assert!(set_account_name_in(&dir, "claude:u1", "bad\tname").is_err());
        assert!(set_account_name_in(&dir, "claude:u1", &"あ".repeat(101)).is_err());
        // Exactly 100 chars (multibyte) and 200-char key are accepted.
        let ok100 = "あ".repeat(100);
        let ok200 = "k".repeat(200);
        let after_max = set_account_name_in(&dir, &ok200, &ok100).unwrap();
        assert_eq!(after_max.get(&ok200), Some(&ok100));

        // Corrupt / out-of-range entries in accountNames on disk are silently ignored.
        let over_name = "x".repeat(101);
        let over_key = "k".repeat(201);
        std::fs::write(
            dir.join(SETTINGS_FILE),
            serde_json::json!({
                "accountNames": {
                    "": "empty-key",
                    "claude:empty": "   ",
                    "claude:ctrl": "a\nb",
                    "bad\tkey": "ctrl-key",
                    "claude:long": over_name,
                    over_key: "long-key",
                    "claude:num": 123,
                    "claude:ok": "  有効  "
                }
            })
            .to_string(),
        )
        .unwrap();
        let cleaned = read_settings_in(&dir);
        assert_eq!(
            cleaned.account_names,
            BTreeMap::from([("claude:ok".to_owned(), "有効".to_owned())])
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn account_order_crud_validation_preservation_and_compat() {
        let dir = temp_home("ai-usage-account-order");

        // Backward compatibility: existing JSON without accountOrder reads empty vec.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{"dailyPercent": 11, "reservePercent": 16, "fetchIntervalSecs": 180}"#,
        )
        .unwrap();
        let initial = read_settings_in(&dir);
        assert_eq!(initial.daily_percent, 11);
        assert!(initial.account_order.is_empty());

        // Set order deduplicating first-wins, preserving existing account_names.
        set_account_name_in(&dir, "claude:u1", "会社 Claude").unwrap();
        let saved_order = set_account_order_in(
            &dir,
            vec![
                "antigravity".to_owned(),
                "codex:c1".to_owned(),
                "claude:u1".to_owned(),
                "codex:c1".to_owned(),
            ],
        )
        .unwrap();
        assert_eq!(saved_order, vec!["antigravity", "codex:c1", "claude:u1"]);
        let read_back = read_settings_in(&dir);
        assert_eq!(read_back.account_order, saved_order);
        assert_eq!(
            read_back.account_names.get("claude:u1").map(String::as_str),
            Some("会社 Claude")
        );

        // Saving other settings preserves account_order on disk and in returned value.
        let (saved_settings, changed) = save_settings_preserving_names_in(
            &dir,
            AiUsageSettings {
                hot_percent: 75,
                ..AiUsageSettings::default()
            },
        )
        .unwrap();
        assert!(!changed);
        assert_eq!(saved_settings.account_order, saved_order);
        assert_eq!(read_settings_in(&dir).account_order, saved_order);

        // Renaming an account preserves account_order.
        set_account_name_in(&dir, "codex:c1", "個人 Codex").unwrap();
        assert_eq!(read_settings_in(&dir).account_order, saved_order);

        // Validation: empty key, control chars, and > 200 chars are rejected.
        assert!(set_account_order_in(&dir, vec!["".to_owned()]).is_err());
        assert!(set_account_order_in(&dir, vec!["claude:\n1".to_owned()]).is_err());
        assert!(set_account_order_in(&dir, vec!["k".repeat(201)]).is_err());
        assert_eq!(read_settings_in(&dir).account_order, saved_order);

        // Corrupt / duplicate / out-of-range entries on disk are ignored (first-wins).
        let over_key = "k".repeat(201);
        std::fs::write(
            dir.join(SETTINGS_FILE),
            serde_json::json!({
                "accountOrder": [
                    "",
                    "bad\tkey",
                    over_key,
                    123,
                    "codex:c1",
                    "antigravity",
                    "codex:c1"
                ]
            })
            .to_string(),
        )
        .unwrap();
        let cleaned = read_settings_in(&dir);
        assert_eq!(cleaned.account_order, vec!["codex:c1", "antigravity"]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn day_budget_uses_custom_settings_and_plist_preserves_interval() {
        let resets_at = DateTime::parse_from_rfc3339("2026-12-10T12:00:00+09:00")
            .unwrap()
            .timestamp();
        // Slot 3 (2 days after start_date = 2026-12-03 -> 2026-12-05)
        let now = DateTime::parse_from_rfc3339("2026-12-05T10:00:00+09:00")
            .unwrap()
            .timestamp();
        let settings = AiUsageSettings {
            daily_percent: 12,
            reserve_percent: 10, // edge_total = 18, at 12:00 -> leading=9, trailing=9
            today_low_percent: 50,
            reserve_out_percent: 6,
            hot_percent: 80,
            session_step_percent: 10,
            fetch_interval_secs: 300,
            account_names: BTreeMap::new(),
            account_order: Vec::new(),
        };
        // cumulative for slot 3 = 9 + 12 + 12 = 33
        let b = day_budget_with_settings(28, resets_at, now, 9 * 3600, &settings).unwrap();
        assert_eq!(b.today, 5); // 5/12 < 50% -> Low
        assert_eq!(b.today_level, TodayLevel::Low);
        assert_eq!(b.reserve, None);

        // Excess into reserve: used = 38 -> excess = 5, reserve = 10 - 5 = 5 (< 6 -> Out)
        let b2 = day_budget_with_settings(38, resets_at, now, 9 * 3600, &settings).unwrap();
        assert_eq!(b2.today, 0);
        assert_eq!(b2.reserve, Some(5));
        assert_eq!(b2.reserve_level, Some(ReserveLevel::Out));

        // sync_plist_in preserves a valid custom StartInterval
        let home = temp_home("plist-preserve-interval");
        let prog = home.join("tsunagiai-mcp");
        let custom_plist = render_plist_with_interval(&prog, 600).unwrap();
        write_atomic_file(
            &launch_agents_dir_in(&home),
            PLIST_FILE,
            &custom_plist,
            None,
        )
        .unwrap();
        let mut reloaded = false;
        let changed = sync_plist_in(&home, &prog, |_| {
            reloaded = true;
            Ok(())
        })
        .unwrap();
        assert!(!changed);
        assert!(!reloaded);
        assert_eq!(
            extract_plist_interval(&std::fs::read_to_string(plist_path_in(&home)).unwrap()),
            Some(600)
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_plan_type_formats_known_and_custom_labels() {
        assert_eq!(format_codex_plan_type("plus"), "Plus");
        assert_eq!(format_codex_plan_type("PRO"), "Pro");
        assert_eq!(format_codex_plan_type("team"), "Team");
        assert_eq!(format_codex_plan_type("  enterprise "), "Enterprise");
        assert_eq!(format_codex_plan_type("custom"), "Custom");
        assert_eq!(format_codex_plan_type(""), "");
        assert_eq!(format_codex_plan_type("   "), "");
    }

    #[test]
    fn codex_account_read_accepts_chatgpt_only_and_skips_others() {
        let chatgpt: Value = serde_json::from_str(
            r#"{
                "account": {"type": "chatgpt", "email": "dev@example.com", "planType": "plus"},
                "workspaceRouting": {"chatgptAccountId": "acct-ws-1"}
            }"#,
        )
        .unwrap();
        assert_eq!(
            parse_codex_account_read(&chatgpt),
            Some(CodexAccountMeta {
                account_id: Some("acct-ws-1".to_owned()),
                email: "dev@example.com".to_owned(),
                plan_type: "Plus".to_owned(),
            })
        );

        let api_key: Value =
            serde_json::from_str(r#"{"account": {"type": "apiKey", "email": "dev@example.com"}}"#)
                .unwrap();
        assert_eq!(parse_codex_account_read(&api_key), None);

        let logged_out: Value = serde_json::from_str(r#"{"account": null}"#).unwrap();
        assert_eq!(parse_codex_account_read(&logged_out), None);
    }

    #[test]
    fn codex_rate_limits_parses_windows_fallbacks_and_excludes_expired() {
        let now = 1_796_000_000;
        let meta = CodexAccountMeta {
            account_id: Some("acct-ws".to_owned()),
            email: "User@Example.com".to_owned(),
            plan_type: "Pro".to_owned(),
        };
        let ok: Value = serde_json::from_str(
            r#"{
                "rateLimits": {
                    "accountId": "acct-rl",
                    "primary": {"usedPercent": 22.6, "resetsAt": 1796010000},
                    "secondary": {"usedPercent": 45.2, "resetsAt": 1796500000}
                }
            }"#,
        )
        .unwrap();
        assert_eq!(
            parse_codex_rate_limits(&meta, &ok, now),
            Some(CodexAccountUsage {
                account_id: "acct-ws".to_owned(),
                email: "User@Example.com".to_owned(),
                plan_type: "Pro".to_owned(),
                used_percent: 45,
                resets_at: 1_796_500_000,
                updated_at: now,
                session: Some(SessionUsage {
                    used_percent: 23,
                    resets_at: Some(1_796_010_000),
                }),
            })
        );

        // Fallback to rateLimits.accountId when workspaceRouting has none.
        let meta_no_ws = CodexAccountMeta {
            account_id: None,
            email: "User@Example.com".to_owned(),
            plan_type: String::new(),
        };
        let got_rl = parse_codex_rate_limits(&meta_no_ws, &ok, now).unwrap();
        assert_eq!(got_rl.account_id, "acct-rl");

        // Fallback to lowercased email when both accountId sources are missing, and expired primary is dropped.
        let no_id_expired_primary: Value = serde_json::from_str(
            r#"{
                "rateLimits": {
                    "primary": {"usedPercent": 15, "resetsAt": 1796000000},
                    "secondary": {"usedPercent": 10, "resetsAt": 1796500000}
                }
            }"#,
        )
        .unwrap();
        let got_email = parse_codex_rate_limits(&meta_no_ws, &no_id_expired_primary, now).unwrap();
        assert_eq!(got_email.account_id, "user@example.com");
        assert_eq!(got_email.session, None);

        // Expired secondary excludes the whole entry.
        let expired_secondary: Value = serde_json::from_str(
            r#"{
                "rateLimits": {
                    "primary": {"usedPercent": 15, "resetsAt": 1796010000},
                    "secondary": {"usedPercent": 10, "resetsAt": 1796000000}
                }
            }"#,
        )
        .unwrap();
        assert_eq!(
            parse_codex_rate_limits(&meta, &expired_secondary, now),
            None
        );
    }

    #[test]
    fn codex_merge_and_day_budget_and_backward_compat() {
        // Existing JSON without codexAccounts deserializes with empty codex_accounts.
        let legacy: AiUsage = serde_json::from_str(
            r#"{"updatedAt": 100, "claudeAccounts": [], "antigravity": null}"#,
        )
        .unwrap();
        assert!(legacy.codex_accounts.is_empty());

        let legacy_all: AiUsageAll =
            serde_json::from_str(r#"{"claudeAccounts": [], "antigravity": null}"#).unwrap();
        assert!(legacy_all.codex_accounts.is_empty());

        let resets = DateTime::parse_from_rfc3339("2026-12-10T12:00:00+09:00")
            .unwrap()
            .timestamp();
        let now = DateTime::parse_from_rfc3339("2026-12-05T10:00:00+09:00")
            .unwrap()
            .timestamp();
        let c_local = CodexAccountUsage {
            account_id: "acct-1".to_owned(),
            email: "codex@example.com".to_owned(),
            plan_type: "Plus".to_owned(),
            used_percent: 20,
            resets_at: resets,
            updated_at: 100,
            session: Some(SessionUsage {
                used_percent: 10,
                resets_at: Some(now + 3600),
            }),
        };
        let c_remote = CodexAccountUsage {
            account_id: "acct-1".to_owned(),
            email: "codex@example.com".to_owned(),
            plan_type: "Pro".to_owned(),
            used_percent: 35,
            resets_at: resets,
            updated_at: 200,
            session: Some(SessionUsage {
                used_percent: 40,
                resets_at: Some(now + 7200),
            }),
        };
        let c_email_only_1 = CodexAccountUsage {
            account_id: String::new(),
            email: "Team@Example.com".to_owned(),
            plan_type: "Team".to_owned(),
            used_percent: 50,
            resets_at: resets,
            updated_at: 150,
            session: None,
        };
        let c_email_only_2 = CodexAccountUsage {
            account_id: String::new(),
            email: "team@example.com".to_owned(),
            plan_type: "Team".to_owned(),
            used_percent: 40,
            resets_at: resets,
            updated_at: 120,
            session: None,
        };
        let mut merged = merge_ai_usage(vec![
            MachineAiUsage {
                environment: None,
                name: "my-mac".to_owned(),
                usage: AiUsage {
                    updated_at: 300,
                    claude_accounts: Vec::new(),
                    codex_accounts: vec![c_local, c_email_only_1],
                    antigravity: None,
                },
            },
            MachineAiUsage {
                environment: Some("PC 1".to_owned()),
                name: "PC 1".to_owned(),
                usage: AiUsage {
                    updated_at: 250,
                    claude_accounts: Vec::new(),
                    codex_accounts: vec![c_remote, c_email_only_2],
                    antigravity: None,
                },
            },
        ]);
        assert_eq!(merged.codex_accounts.len(), 2);
        assert_eq!(merged.codex_accounts[0].account_id, "acct-1");
        assert_eq!(merged.codex_accounts[0].plan_type, "Pro");
        assert_eq!(merged.codex_accounts[0].used_percent, 35);
        assert_eq!(merged.codex_accounts[0].machines, ["my-mac", "PC 1"]);
        assert_eq!(merged.codex_accounts[1].email, "Team@Example.com");
        assert_eq!(merged.codex_accounts[1].used_percent, 50);
        assert_eq!(merged.codex_accounts[1].machines, ["my-mac", "PC 1"]);

        attach_day_budgets(&mut merged, now, 9 * 3600, &AiUsageSettings::default());
        assert!(merged.codex_accounts[0].day_budget.is_some());
        assert!(merged.codex_accounts[1].day_budget.is_some());
    }

    #[cfg(unix)]
    #[test]
    fn codex_rpc_fetch_handles_success_apikey_skip_and_keeps_previous_on_failure() {
        use std::os::unix::fs::PermissionsExt;

        let home = temp_home("codex-rpc");
        let bin_dir = home.join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let marker = home.join("rate-limits-called");
        let codex_bin = bin_dir.join("codex");
        let script = format!(
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"id":1'*)
      echo '{{"jsonrpc":"2.0","method":"server/ready"}}'
      echo '{{"jsonrpc":"2.0","id":1,"result":{{"serverInfo":{{"name":"codex"}}}}}}'
      ;;
    *'"id":2'*)
      if [ -f "{mode_api}" ]; then
        echo '{{"jsonrpc":"2.0","id":2,"result":{{"account":{{"type":"apiKey"}}}}}}'
      elif [ -f "{mode_fail}" ]; then
        exit 1
      else
        echo '{{"jsonrpc":"2.0","id":2,"result":{{"account":{{"type":"chatgpt","email":"codex@example.com","planType":"plus"}},"workspaceRouting":{{"chatgptAccountId":"acct-123"}}}}}}'
      fi
      ;;
    *'"id":3'*)
      touch "{marker}"
      echo '{{"jsonrpc":"2.0","id":3,"result":{{"rateLimits":{{"primary":{{"usedPercent":18,"resetsAt":1796010000}},"secondary":{{"usedPercent":42,"resetsAt":1796500000}}}}}}}}'
      ;;
  esac
done
"#,
            mode_api = home.join("mode-api").display(),
            mode_fail = home.join("mode-fail").display(),
            marker = marker.display(),
        );
        std::fs::write(&codex_bin, script).unwrap();
        std::fs::set_permissions(&codex_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let now = DateTime::from_timestamp(1_796_000_000, 0).unwrap();
        let path_env = OsString::from(format!("{}:/usr/bin:/bin", bin_dir.display()));

        // Without auth.json, codex is not invoked at all.
        run_fetch_with_codex_home(&home, &path_env, None, now).unwrap();
        assert!(!usage_path_in(&home).exists());
        assert!(!marker.exists());

        // With CODEX_HOME/auth.json and apiKey account, account/rateLimits/read is NOT called.
        let custom_codex = home.join("custom-codex");
        std::fs::create_dir_all(&custom_codex).unwrap();
        std::fs::write(custom_codex.join("auth.json"), "{}").unwrap();
        std::fs::write(home.join("mode-api"), "").unwrap();
        run_fetch_with_codex_home(&home, &path_env, Some(custom_codex.as_os_str()), now).unwrap();
        assert!(!marker.exists());
        assert!(!usage_path_in(&home).exists());
        std::fs::remove_file(home.join("mode-api")).unwrap();

        // With ChatGPT account, fetches and writes codexAccounts.
        run_fetch_with_codex_home(&home, &path_env, Some(custom_codex.as_os_str()), now).unwrap();
        assert!(marker.exists());
        let read = read_ai_usage_in(&home, now.timestamp());
        assert_eq!(read.codex_accounts.len(), 1);
        assert_eq!(read.codex_accounts[0].account_id, "acct-123");
        assert_eq!(read.codex_accounts[0].email, "codex@example.com");
        assert_eq!(read.codex_accounts[0].plan_type, "Plus");
        assert_eq!(read.codex_accounts[0].used_percent, 42);
        assert_eq!(
            read.codex_accounts[0].session,
            Some(SessionUsage {
                used_percent: 18,
                resets_at: Some(1_796_010_000),
            })
        );

        // On subsequent failure, previous codexAccounts are preserved.
        std::fs::write(home.join("mode-fail"), "").unwrap();
        run_fetch_with_codex_home(&home, &path_env, Some(custom_codex.as_os_str()), now).unwrap();
        let preserved = read_ai_usage_in(&home, now.timestamp());
        assert_eq!(preserved.codex_accounts, read.codex_accounts);

        let _ = std::fs::remove_dir_all(&home);
    }
}
