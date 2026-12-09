use chrono::Utc;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;

use tsunagiai_sessions::ingest::{self, SourceRoots, CHUNK_BYTE_BUDGET, CHUNK_TIME_BUDGET_MS};
use tsunagiai_sessions::live;
use tsunagiai_sessions::model::{SessionAgent, SessionDetail, SessionItem, SessionLiveBinding};
use tsunagiai_sessions::store::{ListFilter, SessionStore};

const DB_FILE: &str = "sessions.db";
const LOCAL_MACHINE_ID: &str = "local";
const SYNC_INTERVAL: Duration = Duration::from_secs(60);
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FILES_PER_ROUND: usize = 60;

static WRITE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn write_lock() -> &'static Mutex<()> {
    WRITE_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn db_path(config: &Path) -> PathBuf {
    config.join(DB_FILE)
}

/// Start the background auto-save synchronization worker (local + pinned remote environments).
pub fn start_sync_worker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(config) = crate::auth::config_dir(&app) else {
            return;
        };
        let mut last_prune_day: i64 = 0;
        let mut tick = tokio::time::interval(SYNC_INTERVAL);
        loop {
            tick.tick().await;
            let cfg_local = config.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = sync_local_once(&cfg_local);
            })
            .await;

            let _ = sync_remotes_once(&config).await;

            let today = Utc::now().timestamp() / 86_400;
            if today > last_prune_day {
                last_prune_day = today;
                let cfg_prune = config.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let _guard = write_lock().lock().unwrap();
                    if let Ok(mut store) = SessionStore::open_write(&db_path(&cfg_prune)) {
                        let _ = store.prune_expired(Utc::now().timestamp_millis());
                    }
                })
                .await;
            }
        }
    });
}

/// Synchronize local Claude Code + Antigravity logs and live bindings into `sessions.db`.
pub fn sync_local_once(config: &Path) -> Result<usize, String> {
    let _guard = write_lock().lock().unwrap();
    let mut store = SessionStore::open_write(&db_path(config))?;
    let local_name = crate::machine_stats::local_machine_name();
    let now = Utc::now().timestamp_millis();
    store.upsert_machine(LOCAL_MACHINE_ID, &local_name, None, now)?;

    // 1. Live bindings
    let bindings = live::discover_live_bindings(None);
    store.upsert_live_bindings(LOCAL_MACHINE_ID, &bindings)?;

    // 2. Incremental file ingest (newest first, bounded per round so startup stays responsive)
    let roots = SourceRoots::discover_default();
    let manifest = ingest::scan_manifest(&roots);
    let mut updated = 0usize;

    for (entry, path) in manifest {
        if updated >= MAX_FILES_PER_ROUND {
            break;
        }
        if store.is_deleted(LOCAL_MACHINE_ID, &entry.source_id)? {
            continue;
        }
        let cursor = store.get_cursor(LOCAL_MACHINE_ID, &entry.source_id)?;
        if let Some(c) = &cursor {
            if c.size == entry.size
                && c.mtime_ms == entry.mtime_ms
                && c.offset >= entry.size
                && c.parser_version == tsunagiai_sessions::PARSER_VERSION
            {
                continue;
            }
        }
        let mut offset = cursor.as_ref().map_or(0, |c| c.offset);
        let mut reset = false;
        if let Some(c) = &cursor {
            if let Ok(head) = ingest::compute_head_hash(&path) {
                if SessionStore::should_reset(c, entry.size, &head) {
                    offset = 0;
                    reset = true;
                }
            }
        }
        let Ok(chunk) = ingest::read_file_chunk(
            &roots,
            &entry,
            &path,
            offset,
            CHUNK_BYTE_BUDGET,
            Duration::from_millis(CHUNK_TIME_BUDGET_MS),
        ) else {
            continue;
        };
        if store
            .apply_chunk(LOCAL_MACHINE_ID, None, &chunk, reset)
            .is_ok()
        {
            updated += 1;
        }
    }

    Ok(updated)
}

async fn sync_remotes_once(config: &Path) -> Result<(), String> {
    let cfg = config.to_path_buf();
    let (envs, inputs) = tokio::task::spawn_blocking(move || {
        let pins = crate::formation_remote::pins(&cfg).unwrap_or_default();
        let envs: Vec<(String, crate::formation_remote::Pin)> = pins.into_iter().collect();
        let inputs =
            crate::formation_remote::ConnectInputs::read(envs.iter().map(|(e, _)| e.as_str()));
        (envs, inputs)
    })
    .await
    .map_err(|e| e.to_string())?;

    for (env, pin) in envs {
        let Ok(mut client) = crate::formation_remote::connect_with_inputs_within(
            &inputs,
            &pin,
            &env,
            REMOTE_CONNECT_TIMEOUT,
        )
        .await
        else {
            continue;
        };

        let machine_id = format!("env:{env}");
        let live_bindings = client.sessions_live().await.unwrap_or_default();

        // Read last_synced_at to filter manifest incrementally, then paginate until next_after is None.
        let cfg_since = config.to_path_buf();
        let m_id_since = machine_id.clone();
        let since_mtime_ms: Option<i64> = tokio::task::spawn_blocking(move || {
            let path = db_path(&cfg_since);
            if !path.is_file() {
                return None;
            }
            SessionStore::open_read(&path)
                .ok()
                .and_then(|s| s.machine_last_synced_at(&m_id_since).ok().flatten())
                .map(|t| t.saturating_sub(300_000))
        })
        .await
        .unwrap_or(None);

        let mut all_entries = Vec::new();
        let mut cursor_after: Option<String> = None;
        for _ in 0..50 {
            let Ok(page) = client
                .sessions_manifest(since_mtime_ms, cursor_after.as_deref(), 200)
                .await
            else {
                break;
            };
            all_entries.extend(page.entries);
            match page.next_after {
                Some(next) => cursor_after = Some(next),
                None => break,
            }
        }
        all_entries.sort_by_key(|a| std::cmp::Reverse(a.mtime_ms));

        let cfg_clone = config.to_path_buf();
        let m_id = machine_id.clone();
        let env_name = env.clone();
        let to_read: Vec<(String, u64, bool)> = tokio::task::spawn_blocking(move || {
            let _guard = write_lock().lock().unwrap();
            let Ok(mut store) = SessionStore::open_write(&db_path(&cfg_clone)) else {
                return Vec::new();
            };
            let now = Utc::now().timestamp_millis();
            let _ = store.upsert_machine(&m_id, &env_name, Some(&env_name), now);
            let _ = store.upsert_live_bindings(&m_id, &live_bindings);

            let mut list = Vec::new();
            for entry in all_entries {
                if list.len() >= 20 {
                    break;
                }
                if store.is_deleted(&m_id, &entry.source_id).unwrap_or(false) {
                    continue;
                }
                let cursor = store.get_cursor(&m_id, &entry.source_id).ok().flatten();
                if let Some(c) = &cursor {
                    if c.size == entry.size
                        && c.mtime_ms == entry.mtime_ms
                        && c.offset >= entry.size
                        && c.parser_version == tsunagiai_sessions::PARSER_VERSION
                    {
                        continue;
                    }
                }
                let offset = cursor.as_ref().map_or(0, |c| c.offset);
                let reset = cursor.as_ref().is_some_and(|c| {
                    entry.size < c.offset || c.parser_version != tsunagiai_sessions::PARSER_VERSION
                });
                list.push((entry.source_id, if reset { 0 } else { offset }, reset));
            }
            list
        })
        .await
        .unwrap_or_default();

        for (source_id, offset, reset) in to_read {
            let Ok(chunk) = client.sessions_read(&source_id, offset).await else {
                continue;
            };
            let cfg_w = config.to_path_buf();
            let m_id = machine_id.clone();
            let env_name = env.clone();
            let _ = tokio::task::spawn_blocking(move || {
                let _guard = write_lock().lock().unwrap();
                if let Ok(mut store) = SessionStore::open_write(&db_path(&cfg_w)) {
                    let _ = store.apply_chunk(&m_id, Some(&env_name), &chunk, reset);
                }
            })
            .await;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn session_list(
    app: AppHandle,
    query: Option<String>,
    agent: Option<SessionAgent>,
    pinned_only: Option<bool>,
    environment: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SessionItem>, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let path = db_path(&config);
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let store = SessionStore::open_read(&path)?;
        store.list_sessions(&ListFilter {
            query,
            agent,
            pinned_only: pinned_only.unwrap_or(false),
            environment,
            limit: limit.unwrap_or(100),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_detail(
    app: AppHandle,
    session_id: String,
) -> Result<Option<SessionDetail>, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let path = db_path(&config);
        if !path.is_file() {
            return Ok(None);
        }
        let store = SessionStore::open_read(&path)?;
        store.get_detail(&session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_pin(app: AppHandle, session_id: String, pinned: bool) -> Result<bool, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let _guard = write_lock().lock().unwrap();
        let store = SessionStore::open_write(&db_path(&config))?;
        store.set_pinned(&session_id, pinned)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_delete(app: AppHandle, session_id: String) -> Result<bool, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let _guard = write_lock().lock().unwrap();
        let mut store = SessionStore::open_write(&db_path(&config))?;
        store.delete_session(&session_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_live_bindings(app: AppHandle) -> Result<Vec<SessionLiveBinding>, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let mut bindings = live::discover_live_bindings(None);
        for b in &mut bindings {
            b.session_id = Some(SessionStore::session_id_of(
                LOCAL_MACHINE_ID,
                b.agent,
                &b.native_id,
            ));
        }
        let _guard = write_lock().lock().unwrap();
        if let Ok(mut store) = SessionStore::open_write(&db_path(&config)) {
            let _ = store.upsert_live_bindings(LOCAL_MACHINE_ID, &bindings);
            // Include fresh remote bindings seen within the last 2 minutes.
            let cutoff = Utc::now().timestamp_millis() - 120_000;
            if let Ok(recent) = store.list_recent_live_bindings(cutoff) {
                for rb in recent {
                    if rb.environment.is_some() {
                        bindings.push(rb);
                    }
                }
            }
        }
        Ok(bindings)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_sync_now(app: AppHandle) -> Result<(), String> {
    let config = crate::auth::config_dir(&app)?;
    let cfg = config.clone();
    tokio::task::spawn_blocking(move || sync_local_once(&cfg))
        .await
        .map_err(|e| e.to_string())??;
    let _ = sync_remotes_once(&config).await;
    Ok(())
}
