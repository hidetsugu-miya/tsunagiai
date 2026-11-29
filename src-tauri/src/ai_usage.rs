//! A-48 (#1652, #1655): reads Claude Code and Antigravity weekly usage from
//! `~/.local/share/tsunagiai/ai-usage.json` and manages the macOS `launchd` agent
//! (`jp.mysis.tsunagiai.ai-usage`) that refreshes it every 30 minutes (`StartInterval = 1800`)
//! only while the `claude` or `agy` CLI process is running.
//! The app itself never executes `claude -p /usage` or `agy -p /usage`; it only reads the JSON
//! file and manages the user's LaunchAgent plist and collection script.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

/// Relative path components of the data directory under `$HOME`.
const DATA_FOLDERS: [&str; 3] = [".local", "share", "tsunagiai"];
const USAGE_FILE: &str = "ai-usage.json";
#[cfg(any(target_os = "macos", test))]
const SCRIPT_FILE: &str = "fetch-ai-usage.sh";
#[cfg(any(target_os = "macos", test))]
const LAUNCHD_LABEL: &str = "jp.mysis.tsunagiai.ai-usage";
#[cfg(any(target_os = "macos", test))]
const PLIST_FILE: &str = "jp.mysis.tsunagiai.ai-usage.plist";
#[cfg(any(target_os = "macos", test))]
const START_INTERVAL_SECS: u32 = 1800;

/// Weekly usage of one AI provider read from `~/.local/share/tsunagiai/ai-usage.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AiUsageEntry {
    pub used_percent: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub resets_at: i64,
}

/// Snapshot of AI weekly usage read from `~/.local/share/tsunagiai/ai-usage.json`.
/// Missing or corrupt files return `AiUsage { updated_at: 0, claude: None, antigravity: None }`.
/// An expired entry (`resets_at <= now`) is returned as `None`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    #[cfg_attr(test, ts(type = "number"))]
    pub updated_at: i64,
    pub claude: Option<AiUsageEntry>,
    pub antigravity: Option<AiUsageEntry>,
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
fn script_path_in(home: &Path) -> PathBuf {
    data_dir_in(home).join(SCRIPT_FILE)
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
    Some(AiUsageEntry {
        used_percent,
        resets_at,
    })
}

fn parse_ai_usage(text: &str, now_secs: i64) -> AiUsage {
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(text) else {
        return AiUsage::default();
    };
    let updated_at = map.get("updatedAt").and_then(Value::as_i64).unwrap_or(0);
    let claude = map
        .get("claude")
        .and_then(|v| parse_usage_entry(v, now_secs));
    let antigravity = map
        .get("antigravity")
        .and_then(|v| parse_usage_entry(v, now_secs));
    AiUsage {
        updated_at,
        claude,
        antigravity,
    }
}

fn read_ai_usage_in(home: &Path, now_secs: i64) -> AiUsage {
    let Ok(text) = std::fs::read_to_string(usage_path_in(home)) else {
        return AiUsage::default();
    };
    parse_ai_usage(&text, now_secs)
}

#[cfg(any(target_os = "macos", test))]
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
fn render_plist(script_path: &Path) -> Result<String, String> {
    let script = script_path
        .to_str()
        .ok_or_else(|| "スクリプトのパスが UTF-8 ではありません".to_owned())?;
    let escaped = xml_escape(script);
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>{escaped}</string>
  </array>
  <key>StartInterval</key>
  <integer>{START_INTERVAL_SECS}</integer>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
    ))
}

#[cfg(any(target_os = "macos", test))]
fn fetch_script_content() -> &'static str {
    r#"#!/bin/sh
set -eu
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
TARGET="$HOME/.local/share/tsunagiai/ai-usage.json"

if pgrep -x claude >/dev/null 2>&1; then
  out="$(claude -p "/usage" --output-format json --no-session-persistence 2>/dev/null || true)"
  if [ -n "$out" ]; then
    printf '%s' "$out" | python3 -c '
import datetime, json, os, re, sys, time
try:
    from zoneinfo import ZoneInfo
except Exception:
    ZoneInfo = None

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}

def to_24h(hour, ampm):
    if ampm is None:
        return hour
    ap = ampm.lower()
    if ap == "am":
        return 0 if hour == 12 else hour
    return 12 if hour == 12 else hour + 12

def parse_reset(reset_str):
    tz = datetime.datetime.now().astimezone().tzinfo
    tz_m = re.search(r"\(([^()]+)\)\s*$", reset_str)
    if tz_m:
        tz_name = tz_m.group(1).strip()
        reset_str = reset_str[:tz_m.start()].strip()
        if ZoneInfo is not None:
            try:
                tz = ZoneInfo(tz_name)
            except Exception:
                pass
    s = re.sub(r"\s+at\s+", " ", reset_str, flags=re.IGNORECASE)
    s = s.replace(",", " ")
    s = re.sub(r"\s+", " ", s).strip()
    now_tz = datetime.datetime.now(tz)

    m = re.match(
        r"^([A-Za-z]+)\s+(\d{1,2})(?:\s+(\d{4}))?(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$",
        s,
        re.IGNORECASE,
    )
    if m:
        month = MONTHS.get(m.group(1)[:3].lower())
        if month is None:
            return None
        day = int(m.group(2))
        year = int(m.group(3)) if m.group(3) else None
        hour = to_24h(int(m.group(4)), m.group(6)) if m.group(4) else 0
        minute = int(m.group(5)) if m.group(5) else 0
        if year is not None:
            dt = datetime.datetime(year, month, day, hour, minute, tzinfo=tz)
        else:
            y = now_tz.year
            try:
                dt = datetime.datetime(y, month, day, hour, minute, tzinfo=tz)
            except ValueError:
                dt = datetime.datetime(y + 1, month, day, hour, minute, tzinfo=tz)
            if dt < now_tz - datetime.timedelta(days=30):
                dt = datetime.datetime(dt.year + 1, month, day, hour, minute, tzinfo=tz)
            elif dt > now_tz + datetime.timedelta(days=300):
                dt = datetime.datetime(dt.year - 1, month, day, hour, minute, tzinfo=tz)
        return int(dt.timestamp())

    m_time = re.match(r"^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$", s, re.IGNORECASE)
    if m_time:
        hour = to_24h(int(m_time.group(1)), m_time.group(3))
        minute = int(m_time.group(2)) if m_time.group(2) else 0
        dt = now_tz.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if dt <= now_tz:
            dt = dt + datetime.timedelta(days=1)
        return int(dt.timestamp())

    return None

raw = sys.stdin.read()
try:
    payload = json.loads(raw)
except Exception:
    sys.exit(0)
if not isinstance(payload, dict):
    sys.exit(0)
text = payload.get("result")
if not isinstance(text, str):
    sys.exit(0)
text = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", text)

m = re.search(
    r"Current week \(all models\)[^\n]*?(\d+(?:\.\d+)?)%\s*used[^\n]*?resets\s+([^\n]+)",
    text,
    re.IGNORECASE,
)
if not m:
    idx = text.lower().find("current week (all models)")
    if idx < 0:
        sys.exit(0)
    snippet = text[idx:idx + 300]
    m = re.search(
        r"(\d+(?:\.\d+)?)%\s*used.*?resets\s+([^\n]+)",
        snippet,
        re.DOTALL | re.IGNORECASE,
    )
if not m:
    sys.exit(0)

used_percent = int(round(float(m.group(1))))
reset_part = m.group(2).split("·")[0].strip()
resets_at = parse_reset(reset_part)
if resets_at is None:
    sys.exit(0)

target = sys.argv[1]
data = {}
if os.path.isfile(target):
    try:
        with open(target, "r", encoding="utf-8") as f:
            loaded = json.load(f)
        if isinstance(loaded, dict):
            data = loaded
    except Exception:
        data = {}

data["updatedAt"] = int(time.time())
data["claude"] = {"usedPercent": used_percent, "resetsAt": resets_at}

parent = os.path.dirname(target)
os.makedirs(parent, exist_ok=True)
tmp = f"{target}.tmp.{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f)
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp, target)
' "$TARGET" || true
  fi
fi

if pgrep -x agy >/dev/null 2>&1; then
  out="$(agy -p "/usage" --output-format json 2>/dev/null || true)"
  if [ -n "$out" ]; then
    printf '%s' "$out" | python3 -c '
import datetime, json, math, os, re, sys, time

def parse_iso(reset_str):
    s = reset_str.strip()
    if not s:
        return None
    if s.endswith(("Z", "z")):
        s = s[:-1] + "+00:00"
    m_frac = re.search(r"\.(\d+)", s)
    if m_frac:
        frac = m_frac.group(1)[:6].ljust(6, "0")
        s = s[:m_frac.start()] + "." + frac + s[m_frac.end():]
    try:
        dt = datetime.datetime.fromisoformat(s)
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return int(dt.timestamp())

raw = sys.stdin.read()
try:
    payload = json.loads(raw)
except Exception:
    sys.exit(0)
if not isinstance(payload, dict):
    sys.exit(0)
cmd = payload.get("command")
if not isinstance(cmd, dict):
    sys.exit(0)
cmd_data = cmd.get("data")
if not isinstance(cmd_data, dict):
    sys.exit(0)
groups = cmd_data.get("groups")
if not isinstance(groups, list):
    sys.exit(0)

weekly = None
for g in groups:
    if isinstance(g, dict) and g.get("id") == "gemini-weekly":
        weekly = g
        break
if weekly is None:
    sys.exit(0)

rem = weekly.get("remaining_fraction")
if not isinstance(rem, (int, float)) or isinstance(rem, bool) or not math.isfinite(rem):
    sys.exit(0)
if rem < 0.0 or rem > 1.0:
    sys.exit(0)

reset_time = weekly.get("reset_time")
if not isinstance(reset_time, str):
    sys.exit(0)
resets_at = parse_iso(reset_time)
if resets_at is None:
    sys.exit(0)

used_percent = max(0, min(100, int(round((1.0 - float(rem)) * 100.0))))

target = sys.argv[1]
data = {}
if os.path.isfile(target):
    try:
        with open(target, "r", encoding="utf-8") as f:
            loaded = json.load(f)
        if isinstance(loaded, dict):
            data = loaded
    except Exception:
        data = {}

data["updatedAt"] = int(time.time())
data["antigravity"] = {"usedPercent": used_percent, "resetsAt": resets_at}

parent = os.path.dirname(target)
os.makedirs(parent, exist_ok=True)
tmp = f"{target}.tmp.{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f)
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp, target)
' "$TARGET" || true
  fi
fi
"#
}

#[cfg(any(target_os = "macos", test))]
fn launchd_status_in(home: &Path) -> bool {
    plist_path_in(home).is_file()
}

/// Updates `fetch-ai-usage.sh` when the LaunchAgent plist is installed and the on-disk script
/// differs from the bundled version (or is missing). Returns `Ok(true)` when updated,
/// `Ok(false)` when no write was needed.
#[cfg(any(all(target_os = "macos", not(feature = "e2e")), test))]
fn sync_fetch_script_in(home: &Path) -> Result<bool, String> {
    if !plist_path_in(home).is_file() {
        return Ok(false);
    }
    let expected = fetch_script_content();
    let script_path = script_path_in(home);
    if matches!(std::fs::read_to_string(&script_path), Ok(ref current) if current == expected) {
        return Ok(false);
    }
    write_atomic_file(&data_dir_in(home), SCRIPT_FILE, expected, Some(0o700))?;
    Ok(true)
}

/// A-48 (#1655): on macOS, updates an outdated `~/.local/share/tsunagiai/fetch-ai-usage.sh`
/// at app startup when the LaunchAgent plist is already installed.
#[cfg(all(target_os = "macos", not(feature = "e2e")))]
pub(crate) fn sync_fetch_script_if_installed() {
    let result = home_dir().and_then(|home| sync_fetch_script_in(&home).map(|_| ()));
    if let Err(e) = result {
        crate::gmail::log_failure("ai_usage_script_sync", "-", e);
    }
}

#[cfg(any(target_os = "macos", test))]
fn remove_if_exists(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{} を削除できません: {e}", path.display())),
    }
}

#[cfg(target_os = "macos")]
fn launchctl_bootout(uid: u32) {
    let target = format!("gui/{uid}/{LAUNCHD_LABEL}");
    let _ = std::process::Command::new("/bin/launchctl")
        .args(["bootout", &target])
        .output();
}

#[cfg(target_os = "macos")]
fn launchctl_bootstrap(uid: u32, plist_path: &Path) -> Result<(), String> {
    let domain = format!("gui/{uid}");
    let output = std::process::Command::new("/bin/launchctl")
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

/// A-48 (#1652, #1655): reads Claude Code and Antigravity weekly usage from
/// `~/.local/share/tsunagiai/ai-usage.json`.
#[tauri::command]
pub fn ai_usage() -> Result<AiUsage, String> {
    let home = home_dir()?;
    Ok(read_ai_usage_in(&home, chrono::Utc::now().timestamp()))
}

/// A-48 (#1652): returns whether the macOS `launchd` agent for AI usage collection is installed.
#[tauri::command]
pub fn ai_usage_launchd_status() -> Result<bool, String> {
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

/// A-48 (#1652): installs or removes the macOS `launchd` agent and its collection script.
#[tauri::command]
pub fn ai_usage_launchd_set(enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let home = home_dir()?;
        let uid = unsafe { libc::geteuid() };
        if enabled {
            let data_dir = data_dir_in(&home);
            let agents_dir = launch_agents_dir_in(&home);
            let script_path = script_path_in(&home);
            let plist_path = plist_path_in(&home);
            let plist = render_plist(&script_path)?;
            write_atomic_file(&data_dir, SCRIPT_FILE, fetch_script_content(), Some(0o700))?;
            write_atomic_file(&agents_dir, PLIST_FILE, &plist, None)?;
            launchctl_bootout(uid);
            launchctl_bootstrap(uid, &plist_path)?;
            Ok(true)
        } else {
            launchctl_bootout(uid);
            remove_if_exists(&plist_path_in(&home))?;
            remove_if_exists(&script_path_in(&home))?;
            Ok(false)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
        Err("定期取得の設定は macOS のみ対応しています".to_owned())
    }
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
            script_path_in(abs),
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
            "claude": {"usedPercent": 20, "resetsAt": 1796349600},
            "antigravity": {"usedPercent": 45, "resetsAt": 1796349600},
            "other": {"usedPercent": 99, "resetsAt": 1796349600}
        }"#;
        let got = parse_ai_usage(json, 1_795_933_100);
        assert_eq!(
            got,
            AiUsage {
                updated_at: 1_795_933_000,
                claude: Some(AiUsageEntry {
                    used_percent: 20,
                    resets_at: 1_796_349_600,
                }),
                antigravity: Some(AiUsageEntry {
                    used_percent: 45,
                    resets_at: 1_796_349_600,
                }),
            }
        );
    }

    #[test]
    fn expired_usage_entries_become_none() {
        let json = r#"{
            "updatedAt": 1795933000,
            "claude": {"usedPercent": 80, "resetsAt": 1796349600},
            "antigravity": {"usedPercent": 35, "resetsAt": 1796349700}
        }"#;
        // Exact boundary for claude (resetsAt == now) expires claude, keeps antigravity.
        assert_eq!(
            parse_ai_usage(json, 1_796_349_600),
            AiUsage {
                updated_at: 1_795_933_000,
                claude: None,
                antigravity: Some(AiUsageEntry {
                    used_percent: 35,
                    resets_at: 1_796_349_700,
                }),
            }
        );
        // Exact boundary for antigravity (resetsAt == now) expires both.
        assert_eq!(
            parse_ai_usage(json, 1_796_349_700),
            AiUsage {
                updated_at: 1_795_933_000,
                claude: None,
                antigravity: None,
            }
        );
        // Past reset expires both.
        assert_eq!(
            parse_ai_usage(json, 1_796_349_701),
            AiUsage {
                updated_at: 1_795_933_000,
                claude: None,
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
            r#"{"updatedAt": 1795933000, "claude": {"usedPercent": -5, "resetsAt": 1796349600}, "antigravity": {"usedPercent": "bad", "resetsAt": 1796349600}}"#,
        )
        .unwrap();
        assert_eq!(
            read_ai_usage_in(&home, 1_795_933_100),
            AiUsage {
                updated_at: 1_795_933_000,
                claude: None,
                antigravity: None,
            }
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn renders_plist_with_label_interval_and_escaped_path() {
        let script = Path::new("/Users/a&b<c>/Library/fetch-ai-usage.sh");
        let xml = render_plist(script).unwrap();
        assert!(xml.contains("<key>Label</key>"));
        assert!(xml.contains("<string>jp.mysis.tsunagiai.ai-usage</string>"));
        assert!(xml.contains("<string>/bin/sh</string>"));
        assert!(xml.contains("<string>/Users/a&amp;b&lt;c&gt;/Library/fetch-ai-usage.sh</string>"));
        assert!(xml.contains("<key>StartInterval</key>"));
        assert!(xml.contains("<integer>1800</integer>"));
        assert!(xml.contains("<key>RunAtLoad</key>"));
    }

    #[test]
    fn launchd_status_and_file_lifecycle() {
        let home = temp_home("status");
        assert!(!launchd_status_in(&home));

        let data_dir = data_dir_in(&home);
        let agents_dir = launch_agents_dir_in(&home);
        let script_path = script_path_in(&home);
        let plist_path = plist_path_in(&home);

        write_atomic_file(&data_dir, SCRIPT_FILE, fetch_script_content(), Some(0o700)).unwrap();
        let plist = render_plist(&script_path).unwrap();
        write_atomic_file(&agents_dir, PLIST_FILE, &plist, None).unwrap();

        assert!(launchd_status_in(&home));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&script_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700);
        }

        remove_if_exists(&plist_path).unwrap();
        remove_if_exists(&script_path).unwrap();
        // Removing again ignores NotFound.
        remove_if_exists(&plist_path).unwrap();
        assert!(!launchd_status_in(&home));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn sync_fetch_script_updates_only_when_installed_and_outdated() {
        let home = temp_home("sync-script");
        let data_dir = data_dir_in(&home);
        let agents_dir = launch_agents_dir_in(&home);
        let script_path = script_path_in(&home);

        // 1. Without plist, does nothing and does not create the script.
        assert!(!sync_fetch_script_in(&home).unwrap());
        assert!(!script_path.exists());

        // 2. With plist and missing script, creates the latest script with mode 0o700.
        let plist = render_plist(&script_path).unwrap();
        write_atomic_file(&agents_dir, PLIST_FILE, &plist, None).unwrap();
        assert!(sync_fetch_script_in(&home).unwrap());
        assert_eq!(
            std::fs::read_to_string(&script_path).unwrap(),
            fetch_script_content()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&script_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700);
        }

        // 3. With plist and outdated script, updates to the latest script with mode 0o700.
        write_atomic_file(&data_dir, SCRIPT_FILE, "#!/bin/sh\necho old\n", Some(0o644)).unwrap();
        assert!(sync_fetch_script_in(&home).unwrap());
        assert_eq!(
            std::fs::read_to_string(&script_path).unwrap(),
            fetch_script_content()
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&script_path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700);
        }

        // 4. With plist and up-to-date script, does not rewrite the file.
        #[cfg(unix)]
        let ino_before = {
            use std::os::unix::fs::MetadataExt;
            std::fs::metadata(&script_path).unwrap().ino()
        };
        assert!(!sync_fetch_script_in(&home).unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            assert_eq!(std::fs::metadata(&script_path).unwrap().ino(), ino_before);
        }

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn fetch_script_contains_required_guards() {
        let script = fetch_script_content();
        assert!(script
            .contains(r#"export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH""#));
        assert!(script.contains("pgrep -x claude >/dev/null 2>&1"));
        assert!(
            script.contains(r#"claude -p "/usage" --output-format json --no-session-persistence"#)
        );
        assert!(script.contains("pgrep -x agy >/dev/null 2>&1"));
        assert!(script.contains(r#"agy -p "/usage" --output-format json"#));
    }

    #[cfg(unix)]
    #[test]
    fn fetch_script_parses_claude_and_antigravity_and_preserves_other_keys() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;

        if Command::new("python3").arg("--version").output().is_err() {
            return;
        }

        let home = temp_home("script-run");
        let bin_dir = home.join(".local/bin");
        let data_dir = data_dir_in(&home);
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        // Pre-populate another provider key to verify it is preserved.
        std::fs::write(
            usage_path_in(&home),
            r#"{"updatedAt": 100, "antigravity": {"usedPercent": 42, "resetsAt": 1999999999}}"#,
        )
        .unwrap();

        let write_exe = |name: &str, body: &str| {
            let p = bin_dir.join(name);
            std::fs::write(&p, body).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o700)).unwrap();
        };

        let script_path = script_path_in(&home);
        write_atomic_file(&data_dir, SCRIPT_FILE, fetch_script_content(), Some(0o700)).unwrap();

        // 1. When neither claude nor agy is running, existing file is untouched.
        write_exe("pgrep", "#!/bin/sh\nexit 1\n");
        write_exe("claude", "#!/bin/sh\nexit 1\n");
        write_exe("agy", "#!/bin/sh\nexit 1\n");

        let status = Command::new("/bin/sh")
            .arg(&script_path)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success());
        let raw_before = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        assert!(!raw_before.contains("claude"));

        // 2. When only claude is running, claude is updated and antigravity is preserved.
        write_exe("pgrep", "#!/bin/sh\n[ \"$2\" = \"claude\" ]\n");
        write_exe(
            "claude",
            "#!/bin/sh\nprintf '%s' '{\"result\":\"Current session: 5% used · resets 3pm (Asia/Tokyo)\\nCurrent week (all models): 20% used · resets Dec 4, 2026, 11am (Asia/Tokyo)\"}'\n",
        );

        let status = Command::new("/bin/sh")
            .arg(&script_path)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success());

        let raw_after_claude = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        let v: Value = serde_json::from_str(&raw_after_claude).unwrap();
        assert_eq!(v["antigravity"]["usedPercent"], 42);
        assert_eq!(v["claude"]["usedPercent"], 20);
        // 2026-12-04 11:00:00 +09:00 == 2026-12-04 02:00:00 UTC == 1796349600
        assert_eq!(v["claude"]["resetsAt"], 1_796_349_600);
        assert!(v["updatedAt"].as_i64().unwrap_or(0) > 100);

        // 3. When only agy is running, antigravity is updated and claude is preserved.
        write_exe("pgrep", "#!/bin/sh\n[ \"$2\" = \"agy\" ]\n");
        write_exe(
            "agy",
            r#"#!/bin/sh
printf '%s' '{"num_turns":0,"command":{"data":{"groups":[{"id":"gemini-daily","remaining_fraction":0.9,"reset_time":"2026-12-01T00:00:00Z"},{"id":"gemini-weekly","remaining_fraction":0.35,"reset_time":"2026-12-05T03:30:00Z"}]}}}'
"#,
        );

        let status = Command::new("/bin/sh")
            .arg(&script_path)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success());

        let raw_after_agy = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        let v: Value = serde_json::from_str(&raw_after_agy).unwrap();
        assert_eq!(v["claude"]["usedPercent"], 20);
        assert_eq!(v["claude"]["resetsAt"], 1_796_349_600);
        assert_eq!(v["antigravity"]["usedPercent"], 65);
        // 2026-12-05 03:30:00 UTC == 1796441400
        assert_eq!(v["antigravity"]["resetsAt"], 1_796_441_400);

        // 4. Out-of-range remaining_fraction from agy does not overwrite existing entries.
        write_exe(
            "agy",
            r#"#!/bin/sh
printf '%s' '{"command":{"data":{"groups":[{"id":"gemini-weekly","remaining_fraction":1.5,"reset_time":"2026-12-06T00:00:00Z"}]}}}'
"#,
        );

        let status = Command::new("/bin/sh")
            .arg(&script_path)
            .env("HOME", &home)
            .status()
            .unwrap();
        assert!(status.success());

        let raw_after_invalid = std::fs::read_to_string(usage_path_in(&home)).unwrap();
        let v: Value = serde_json::from_str(&raw_after_invalid).unwrap();
        assert_eq!(v["claude"]["usedPercent"], 20);
        assert_eq!(v["antigravity"]["usedPercent"], 65);
        assert_eq!(v["antigravity"]["resetsAt"], 1_796_441_400);

        let _ = std::fs::remove_dir_all(&home);
    }
}
