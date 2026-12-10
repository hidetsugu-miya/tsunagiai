//! Recently and frequently opened projects of the Orca development screen (A-57, #2211), kept in `orca-project-recent.json`.

use std::{
    path::Path,
    sync::{Mutex, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::{accounts::write_atomic, auth::config_dir, orca_selection::OrcaProjectRef};

const FILE: &str = "orca-project-recent.json";
const NAME_LIMIT: usize = 256;
const ENTRY_LIMIT: usize = 64;
const HALF_LIFE_MS: f64 = 14.0 * 24.0 * 60.0 * 60.0 * 1000.0;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentEntry {
    environment: Option<String>,
    project_key: String,
    count: u64,
    last_used_at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RecentFile {
    #[serde(default)]
    entries: Vec<RecentEntry>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(u128::from(u64::MAX)) as u64)
}

fn check_name(what: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty()
        || value.chars().count() > NAME_LIMIT
        || value.chars().any(char::is_control)
    {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

fn check_project(environment: &Option<String>, project_key: &str) -> Result<(), String> {
    if let Some(env) = environment {
        check_name("接続先", env)?;
    }
    check_name("プロジェクト", project_key)
}

fn score(entry: &RecentEntry, now: u64) -> f64 {
    let age = now.saturating_sub(entry.last_used_at) as f64;
    (entry.count as f64) / (1.0 + age / HALF_LIFE_MS)
}

fn sort_entries(entries: &mut [RecentEntry], now: u64) {
    entries.sort_by(|a, b| {
        score(b, now)
            .total_cmp(&score(a, now))
            .then_with(|| b.last_used_at.cmp(&a.last_used_at))
            .then_with(|| b.count.cmp(&a.count))
            .then_with(|| a.project_key.cmp(&b.project_key))
            .then_with(|| a.environment.cmp(&b.environment))
    });
}

fn parse(text: &str) -> Vec<RecentEntry> {
    let Ok(file) = serde_json::from_str::<RecentFile>(text) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in file.entries {
        if entry.count == 0 || check_project(&entry.environment, &entry.project_key).is_err() {
            continue;
        }
        if !out.iter().any(|e: &RecentEntry| {
            e.environment == entry.environment && e.project_key == entry.project_key
        }) {
            out.push(entry);
        }
    }
    out
}

fn load_entries(dir: &Path) -> Vec<RecentEntry> {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .map_or_else(Vec::new, |text| parse(&text))
}

fn to_refs(mut entries: Vec<RecentEntry>, now: u64) -> Vec<OrcaProjectRef> {
    sort_entries(&mut entries, now);
    entries
        .into_iter()
        .map(|e| OrcaProjectRef {
            environment: e.environment,
            project_key: e.project_key,
            worktree: None,
        })
        .collect()
}

fn load_at(dir: &Path, now: u64) -> Vec<OrcaProjectRef> {
    to_refs(load_entries(dir), now)
}

static WRITING: Mutex<()> = Mutex::new(());

fn record_at(
    dir: &Path,
    environment: Option<String>,
    project_key: String,
    now: u64,
) -> Result<Vec<OrcaProjectRef>, String> {
    check_project(&environment, &project_key)?;
    let _one_at_a_time = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut entries = load_entries(dir);
    if let Some(existing) = entries
        .iter_mut()
        .find(|e| e.environment == environment && e.project_key == project_key)
    {
        existing.count = existing.count.saturating_add(1);
        existing.last_used_at = existing.last_used_at.max(now);
    } else {
        entries.push(RecentEntry {
            environment,
            project_key,
            count: 1,
            last_used_at: now,
        });
    }
    sort_entries(&mut entries, now);
    entries.truncate(ENTRY_LIMIT);
    let text = serde_json::to_string_pretty(&RecentFile {
        entries: entries.clone(),
    })
    .map_err(|e| e.to_string())?;
    write_atomic(dir, FILE, &text)?;
    Ok(entries
        .into_iter()
        .map(|e| OrcaProjectRef {
            environment: e.environment,
            project_key: e.project_key,
            worktree: None,
        })
        .collect())
}

#[tauri::command]
pub async fn orca_project_recent_get(app: AppHandle) -> Result<Vec<OrcaProjectRef>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || load_at(&dir, now_ms()))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn orca_project_recent_record(
    app: AppHandle,
    environment: Option<String>,
    project_key: String,
) -> Result<Vec<OrcaProjectRef>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || record_at(&dir, environment, project_key, now_ms()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY_MS: u64 = 24 * 60 * 60 * 1000;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-orca-project-recent-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ref_of(env: Option<&str>, key: &str) -> OrcaProjectRef {
        OrcaProjectRef {
            environment: env.map(str::to_owned),
            project_key: key.to_owned(),
            worktree: None,
        }
    }

    #[test]
    fn missing_and_broken_files_read_as_empty() {
        let dir = temp_dir("missing-broken");
        assert!(load_at(&dir, 1_000).is_empty());
        std::fs::write(dir.join(FILE), "{broken").unwrap();
        assert!(load_at(&dir, 1_000).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ranks_by_frequency_and_recency_and_distinguishes_environments() {
        let dir = temp_dir("rank");
        let base = 100 * DAY_MS;
        // `old` was used 3 times 60 days ago (decays below recent uses).
        for i in 0..3 {
            record_at(&dir, None, "old".into(), base - 60 * DAY_MS + i).unwrap();
        }
        // `alpha` used twice today; `beta` used once today; `alpha` on Studio used once today.
        record_at(&dir, None, "beta".into(), base - 10).unwrap();
        record_at(&dir, None, "alpha".into(), base - 5).unwrap();
        record_at(&dir, None, "alpha".into(), base).unwrap();
        let refs = record_at(&dir, Some("Studio".into()), "alpha".into(), base + 1).unwrap();
        assert_eq!(
            refs,
            vec![
                ref_of(None, "alpha"),
                ref_of(Some("Studio"), "alpha"),
                ref_of(None, "beta"),
                ref_of(None, "old"),
            ]
        );
        assert_eq!(load_at(&dir, base + 1), refs);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_invalid_names_and_caps_at_entry_limit() {
        let dir = temp_dir("invalid-cap");
        assert!(record_at(&dir, None, "   ".into(), 100).is_err());
        assert!(record_at(&dir, Some("\n".into()), "a".into(), 100).is_err());
        assert!(!dir.join(FILE).exists());

        for i in 0..(ENTRY_LIMIT + 5) {
            record_at(&dir, None, format!("p{i:02}"), 1_000 + i as u64).unwrap();
        }
        let refs = load_at(&dir, 2_000);
        assert_eq!(refs.len(), ENTRY_LIMIT);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
