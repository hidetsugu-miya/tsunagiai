use serde::Deserialize;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use crate::model::{SessionAgent, SessionLiveBinding};

#[derive(Deserialize)]
struct ClaudeSessionPidFile {
    pid: u32,
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "procStart")]
    proc_start: Option<String>,
}

/// Discover deterministic live bindings between Orca terminal handles and native
/// Claude Code / Antigravity sessions on this machine.
/// Failures or internal format changes safely degrade to an empty list (unlinked).
pub fn discover_live_bindings(environment: Option<&str>) -> Vec<SessionLiveBinding> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = environment;
        Vec::new()
    }
    #[cfg(target_os = "macos")]
    {
        discover_macos(environment)
    }
}

#[cfg(target_os = "macos")]
fn discover_macos(environment: Option<&str>) -> Vec<SessionLiveBinding> {
    let mut bindings = Vec::new();
    let env_map = read_ps_orca_envs();
    if env_map.is_empty() {
        return bindings;
    }

    // 1. Claude Code: {CLAUDE_CONFIG_DIR}/sessions/{pid}.json + ORCA_TERMINAL_HANDLE
    for dir in claude_session_dirs() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&p) else {
                continue;
            };
            let Ok(rec) = serde_json::from_str::<ClaudeSessionPidFile>(&text) else {
                continue;
            };
            if rec.session_id.is_empty() {
                continue;
            }
            if let Some(info) = env_map.get(&rec.pid) {
                // Guard against PID reuse when procStart is present.
                if !proc_start_matches(rec.proc_start.as_deref(), info.lstart.as_deref()) {
                    continue;
                }
                bindings.push(SessionLiveBinding {
                    environment: environment.map(str::to_string),
                    terminal: info.terminal.clone(),
                    pane_key: info.pane_key.clone(),
                    agent: SessionAgent::Claude,
                    native_id: rec.session_id,
                    session_id: None,
                });
            }
        }
    }

    // 2. Antigravity: agy process with ORCA_TERMINAL_HANDLE + lsof conversations/{id}.db
    for (pid, info) in &env_map {
        if !info.is_agy {
            continue;
        }
        if let Some(conv_id) = agy_open_conversation_id(*pid) {
            bindings.push(SessionLiveBinding {
                environment: environment.map(str::to_string),
                terminal: info.terminal.clone(),
                pane_key: info.pane_key.clone(),
                agent: SessionAgent::Antigravity,
                native_id: conv_id,
                session_id: None,
            });
        }
    }

    bindings
}

#[cfg(target_os = "macos")]
struct ProcOrcaInfo {
    terminal: String,
    pane_key: Option<String>,
    is_agy: bool,
    lstart: Option<String>,
}

#[cfg(target_os = "macos")]
fn claude_session_dirs() -> Vec<PathBuf> {
    let mut dirs_out = Vec::new();
    let Some(home) = dirs::home_dir() else {
        return dirs_out;
    };
    let def = home.join(".claude").join("sessions");
    if def.is_dir() {
        dirs_out.push(def);
    }
    let profs = home.join(".config").join("claude").join("profiles");
    if let Ok(rd) = fs::read_dir(&profs) {
        for e in rd.flatten() {
            let s = e.path().join("sessions");
            if s.is_dir() {
                dirs_out.push(s);
            }
        }
    }
    dirs_out
}

#[cfg(target_os = "macos")]
fn read_ps_orca_envs() -> HashMap<u32, ProcOrcaInfo> {
    let mut map = HashMap::new();
    let Ok(out) = Command::new("/bin/ps")
        .args(["eww", "-ax", "-o", "pid=,comm=,args="])
        .output()
    else {
        return map;
    };
    if !out.status.success() {
        return map;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut pids = Vec::new();
    for line in text.lines() {
        if !line.contains("ORCA_TERMINAL_HANDLE=") {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(pid_str) = parts.next() else {
            continue;
        };
        let Ok(pid) = pid_str.parse::<u32>() else {
            continue;
        };
        let comm = parts.next().unwrap_or("");
        let is_agy = comm.ends_with("agy") || line.contains("/agy ");
        let Some(terminal) = extract_env_value(line, "ORCA_TERMINAL_HANDLE=") else {
            continue;
        };
        let pane_key = extract_env_value(line, "ORCA_PANE_KEY=");
        pids.push(pid);
        map.insert(
            pid,
            ProcOrcaInfo {
                terminal,
                pane_key,
                is_agy,
                lstart: None,
            },
        );
    }

    // Fetch lstart for matched PIDs to verify procStart against PID reuse.
    if !pids.is_empty() {
        let pid_arg = pids
            .iter()
            .map(|p| p.to_string())
            .collect::<Vec<_>>()
            .join(",");
        if let Ok(out) = Command::new("/bin/ps")
            .env("TZ", "UTC")
            .env("LC_ALL", "C")
            .args(["-p", &pid_arg, "-o", "pid=,lstart="])
            .output()
        {
            if out.status.success() {
                let ltext = String::from_utf8_lossy(&out.stdout);
                for line in ltext.lines() {
                    let trimmed = line.trim();
                    if let Some((p_str, rest)) = trimmed.split_once(char::is_whitespace) {
                        if let Ok(pid) = p_str.parse::<u32>() {
                            if let Some(info) = map.get_mut(&pid) {
                                info.lstart = Some(rest.trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    map
}

#[cfg(target_os = "macos")]
fn extract_env_value(line: &str, key_eq: &str) -> Option<String> {
    let idx = line.find(key_eq)?;
    let rest = &line[idx + key_eq.len()..];
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let val = rest[..end].trim();
    if val.is_empty() {
        None
    } else {
        Some(val.to_string())
    }
}

#[cfg(target_os = "macos")]
fn agy_open_conversation_id(pid: u32) -> Option<String> {
    let out = Command::new("/usr/sbin/lsof")
        .args(["-Fn", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let Some(path) = line.strip_prefix('n') else {
            continue;
        };
        if let Some(idx) = path.find("/conversations/") {
            let rest = &path[idx + "/conversations/".len()..];
            if let Some(id) = rest.strip_suffix(".db") {
                if !id.is_empty() && !id.contains('/') {
                    return Some(id.to_string());
                }
            }
        }
    }
    None
}

/// Compare Claude's `procStart` (formatted in UTC by Claude Code) against
/// `ps -o lstart=` (run with `TZ=UTC`), normalizing consecutive spaces.
fn proc_start_matches(expected: Option<&str>, actual: Option<&str>) -> bool {
    let (Some(exp), Some(act)) = (expected, actual) else {
        return true;
    };
    let mut e = exp.split_whitespace();
    let mut a = act.split_whitespace();
    loop {
        match (e.next(), a.next()) {
            (Some(x), Some(y)) if x == y => continue,
            (None, None) => return true,
            _ => return false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::proc_start_matches;

    #[test]
    fn proc_start_matches_normalizes_whitespace() {
        assert!(proc_start_matches(
            Some("Wed Dec  9 21:10:15 2026"),
            Some("Wed Dec 9 21:10:15 2026")
        ));
        assert!(proc_start_matches(None, Some("Wed Dec  9 21:10:15 2026")));
        assert!(proc_start_matches(Some("Wed Dec  9 21:10:15 2026"), None));
        assert!(!proc_start_matches(
            Some("Wed Dec  9 21:10:15 2026"),
            Some("Thu Dec 10 06:10:15 2026")
        ));
    }
}
