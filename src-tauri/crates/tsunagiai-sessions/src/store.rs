use chrono::Utc;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;
use url::Url;

use crate::model::{
    IngestChunk, SessionAgent, SessionCmdStat, SessionDenialStat, SessionDetail, SessionDomainStat,
    SessionEvent, SessionEventKind, SessionFileStat, SessionItem, SessionLink, SessionLinkKind,
    SessionLinkOrigin, SessionLiveBinding,
};
use crate::{PARSER_VERSION, RETENTION_DAYS};

const SCHEMA_VERSION: &str = "1";

#[derive(Debug, Clone)]
pub struct SourceCursor {
    pub size: u64,
    pub mtime_ms: i64,
    pub offset: u64,
    pub head_hash: String,
    pub parser_version: u32,
}

#[derive(Debug, Clone, Default)]
pub struct ListFilter {
    pub query: Option<String>,
    pub agent: Option<SessionAgent>,
    pub pinned_only: bool,
    pub environment: Option<String>,
    pub limit: usize,
}

pub struct SessionStore {
    conn: Connection,
}

impl SessionStore {
    pub fn open_write(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            if !path.exists() {
                let _ = std::fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .mode(0o600)
                    .open(path);
            }
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "busy_timeout", 5000)
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "auto_vacuum", "INCREMENTAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;

        let store = Self { conn };
        store.init_schema()?;
        Ok(store)
    }

    pub fn open_read(path: &Path) -> Result<Self, String> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| e.to_string())?;
        let _ = conn.pragma_update(None, "busy_timeout", 3000);
        Ok(Self { conn })
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS machines (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    environment TEXT,
                    last_synced_at INTEGER
                );
                CREATE TABLE IF NOT EXISTS sources (
                    machine TEXT NOT NULL,
                    source_id TEXT NOT NULL,
                    agent TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    mtime_ms INTEGER NOT NULL,
                    offset INTEGER NOT NULL,
                    head_hash TEXT NOT NULL,
                    parser_version INTEGER NOT NULL,
                    session_id TEXT NOT NULL,
                    PRIMARY KEY(machine, source_id)
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    machine TEXT NOT NULL,
                    environment TEXT,
                    agent TEXT NOT NULL,
                    native_id TEXT NOT NULL,
                    parent_id TEXT,
                    profile TEXT,
                    cwd TEXT NOT NULL DEFAULT '',
                    branch TEXT,
                    title TEXT NOT NULL DEFAULT '',
                    started_at INTEGER NOT NULL DEFAULT 0,
                    ended_at INTEGER NOT NULL DEFAULT 0,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    truncated INTEGER NOT NULL DEFAULT 0,
                    n_prompt INTEGER NOT NULL DEFAULT 0,
                    n_read INTEGER NOT NULL DEFAULT 0,
                    n_edit INTEGER NOT NULL DEFAULT 0,
                    n_cmd INTEGER NOT NULL DEFAULT 0,
                    n_cmd_fail INTEGER NOT NULL DEFAULT 0,
                    n_external INTEGER NOT NULL DEFAULT 0,
                    n_hook_reject INTEGER NOT NULL DEFAULT 0,
                    n_user_reject INTEGER NOT NULL DEFAULT 0,
                    n_links INTEGER NOT NULL DEFAULT 0,
                    tok_in INTEGER NOT NULL DEFAULT 0,
                    tok_out INTEGER NOT NULL DEFAULT 0,
                    tok_cache_read INTEGER NOT NULL DEFAULT 0,
                    tok_cache_write INTEGER NOT NULL DEFAULT 0,
                    active_ms INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(machine, agent, native_id)
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions(ended_at DESC);
                CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_id);
                CREATE TABLE IF NOT EXISTS token_messages (
                    session_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    tok_in INTEGER NOT NULL,
                    tok_out INTEGER NOT NULL,
                    tok_cache_read INTEGER NOT NULL,
                    tok_cache_write INTEGER NOT NULL,
                    PRIMARY KEY(session_id, message_id)
                ) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS events (
                    session_id TEXT NOT NULL,
                    seq INTEGER NOT NULL,
                    ts INTEGER NOT NULL,
                    kind TEXT NOT NULL,
                    name TEXT NOT NULL,
                    dur_ms INTEGER,
                    status TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    PRIMARY KEY(session_id, seq)
                ) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS links (
                    session_id TEXT NOT NULL,
                    url TEXT NOT NULL,
                    title TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    origin TEXT NOT NULL,
                    failed INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(session_id, url, origin)
                ) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS bindings (
                    machine TEXT NOT NULL,
                    terminal TEXT NOT NULL,
                    pane_key TEXT,
                    agent TEXT NOT NULL,
                    native_id TEXT NOT NULL,
                    first_seen INTEGER NOT NULL,
                    last_seen INTEGER NOT NULL,
                    PRIMARY KEY(machine, terminal, agent, native_id)
                );
                CREATE TABLE IF NOT EXISTS deleted_sources (
                    machine TEXT NOT NULL,
                    source_id TEXT NOT NULL,
                    deleted_at INTEGER NOT NULL,
                    PRIMARY KEY(machine, source_id)
                ) WITHOUT ROWID;
                ",
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?1)",
                [SCHEMA_VERSION],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_machine(
        &self,
        machine_id: &str,
        name: &str,
        environment: Option<&str>,
        last_synced_at: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO machines(id, name, environment, last_synced_at) VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name, environment=excluded.environment, last_synced_at=excluded.last_synced_at",
                params![machine_id, name, environment, last_synced_at],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_deleted(&self, machine: &str, source_id: &str) -> Result<bool, String> {
        let hit: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM deleted_sources WHERE machine=?1 AND source_id=?2",
                params![machine, source_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(hit.is_some())
    }

    pub fn machine_last_synced_at(&self, machine: &str) -> Result<Option<i64>, String> {
        self.conn
            .query_row(
                "SELECT last_synced_at FROM machines WHERE id=?1",
                [machine],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
            .map(|o| o.flatten())
    }

    pub fn list_recent_live_bindings(
        &self,
        cutoff_ms: i64,
    ) -> Result<Vec<SessionLiveBinding>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT b.machine, m.environment, b.terminal, b.pane_key, b.agent, b.native_id
                 FROM bindings b
                 LEFT JOIN machines m ON m.id = b.machine
                 WHERE b.last_seen >= ?1
                 ORDER BY b.last_seen DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([cutoff_ms], |r| {
                let machine: String = r.get(0)?;
                let environment: Option<String> = r.get(1)?;
                let terminal: String = r.get(2)?;
                let pane_key: Option<String> = r.get(3)?;
                let agent_s: String = r.get(4)?;
                let native_id: String = r.get(5)?;
                let agent = SessionAgent::parse(&agent_s).unwrap_or(SessionAgent::Claude);
                Ok(SessionLiveBinding {
                    environment,
                    terminal,
                    pane_key,
                    agent,
                    session_id: Some(Self::session_id_of(&machine, agent, &native_id)),
                    native_id,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn get_cursor(
        &self,
        machine: &str,
        source_id: &str,
    ) -> Result<Option<SourceCursor>, String> {
        self.conn
            .query_row(
                "SELECT size, mtime_ms, offset, head_hash, parser_version FROM sources WHERE machine=?1 AND source_id=?2",
                params![machine, source_id],
                |row| {
                    Ok(SourceCursor {
                        size: row.get::<_, i64>(0)? as u64,
                        mtime_ms: row.get(1)?,
                        offset: row.get::<_, i64>(2)? as u64,
                        head_hash: row.get(3)?,
                        parser_version: row.get::<_, i64>(4)? as u32,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn session_id_of(machine: &str, agent: SessionAgent, native_id: &str) -> String {
        format!("{}:{}:{}", machine, agent.as_str(), native_id)
    }

    /// Apply one parsed `IngestChunk` atomically inside a single transaction.
    /// If `reset` is true (e.g. file truncated or head_hash/parser_version changed),
    /// existing events/links/tokens for this session are cleared first.
    pub fn apply_chunk(
        &mut self,
        machine: &str,
        environment: Option<&str>,
        chunk: &IngestChunk,
        reset: bool,
    ) -> Result<(), String> {
        let session_id = Self::session_id_of(machine, chunk.agent, &chunk.native_id);
        let parent_id = chunk
            .parent_native_id
            .as_deref()
            .map(|p| Self::session_id_of(machine, chunk.agent, p));

        let tx = self.conn.transaction().map_err(|e| e.to_string())?;

        let initial_title = chunk
            .meta
            .explicit_title
            .as_deref()
            .or(chunk.meta.fallback_title.as_deref())
            .unwrap_or("");
        let explicit_title = chunk.meta.explicit_title.as_deref().unwrap_or("");
        let fallback_title = chunk.meta.fallback_title.as_deref().unwrap_or("");

        tx.execute(
            "INSERT INTO sessions(id, machine, environment, agent, native_id, parent_id, profile, cwd, branch, title, started_at, ended_at, truncated, active_ms)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(id) DO UPDATE SET
               parent_id = COALESCE(excluded.parent_id, sessions.parent_id),
               profile = COALESCE(excluded.profile, sessions.profile),
               cwd = CASE WHEN excluded.cwd != '' THEN excluded.cwd ELSE sessions.cwd END,
               branch = COALESCE(excluded.branch, sessions.branch),
               title = CASE
                 WHEN ?16 != '' THEN ?16
                 WHEN sessions.title = '' AND ?17 != '' THEN ?17
                 ELSE sessions.title END,
               started_at = CASE
                 WHEN sessions.started_at = 0 THEN excluded.started_at
                 WHEN excluded.started_at > 0 AND excluded.started_at < sessions.started_at THEN excluded.started_at
                 ELSE sessions.started_at END,
               ended_at = MAX(sessions.ended_at, excluded.ended_at),
               truncated = MAX(sessions.truncated, excluded.truncated),
               active_ms = CASE WHEN ?15 THEN excluded.active_ms ELSE sessions.active_ms + excluded.active_ms END",
            params![
                session_id,
                machine,
                environment,
                chunk.agent.as_str(),
                chunk.native_id,
                parent_id,
                chunk.profile,
                chunk.meta.cwd.as_deref().unwrap_or(""),
                chunk.meta.branch.as_deref(),
                initial_title,
                chunk.meta.started_at.unwrap_or(0),
                chunk.meta.ended_at.unwrap_or(chunk.mtime_ms),
                i64::from(chunk.meta.truncated),
                chunk.meta.active_ms_delta as i64,
                i64::from(reset),
                explicit_title,
                fallback_title,
            ],
        )
        .map_err(|e| e.to_string())?;

        if reset {
            tx.execute("DELETE FROM events WHERE session_id=?1", [&session_id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM links WHERE session_id=?1", [&session_id])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM token_messages WHERE session_id=?1",
                [&session_id],
            )
            .map_err(|e| e.to_string())?;
        }

        {
            let mut stmt = tx
                .prepare(
                    "INSERT OR REPLACE INTO events(session_id, seq, ts, kind, name, dur_ms, status, summary)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )
                .map_err(|e| e.to_string())?;
            for ev in &chunk.events {
                stmt.execute(params![
                    session_id,
                    ev.seq,
                    ev.ts,
                    ev.kind.as_str(),
                    ev.name,
                    ev.dur_ms.map(|d| d as i64),
                    ev.status,
                    ev.summary,
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO links(session_id, url, title, kind, origin, failed)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(session_id, url, origin) DO UPDATE SET
                       kind = CASE WHEN excluded.kind = 'pr' THEN 'pr' ELSE links.kind END,
                       title = CASE WHEN links.title = links.url AND excluded.title != '' THEN excluded.title ELSE links.title END,
                       failed = MAX(links.failed, excluded.failed)",
                )
                .map_err(|e| e.to_string())?;
            for lk in &chunk.links {
                stmt.execute(params![
                    session_id,
                    lk.url,
                    lk.title,
                    lk.kind.as_str(),
                    lk.origin.as_str(),
                    i64::from(lk.failed),
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO token_messages(session_id, message_id, tok_in, tok_out, tok_cache_read, tok_cache_write)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(session_id, message_id) DO UPDATE SET
                       tok_in = MAX(token_messages.tok_in, excluded.tok_in),
                       tok_out = MAX(token_messages.tok_out, excluded.tok_out),
                       tok_cache_read = MAX(token_messages.tok_cache_read, excluded.tok_cache_read),
                       tok_cache_write = MAX(token_messages.tok_cache_write, excluded.tok_cache_write)",
                )
                .map_err(|e| e.to_string())?;
            for td in &chunk.tokens {
                stmt.execute(params![
                    session_id,
                    td.message_id,
                    td.tok_in as i64,
                    td.tok_out as i64,
                    td.tok_cache_read as i64,
                    td.tok_cache_write as i64,
                ])
                .map_err(|e| e.to_string())?;
            }
        }

        // Recompute cached counts & deduplicated token totals atomically.
        tx.execute(
            "UPDATE sessions SET
               n_prompt = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='prompt'),
               n_read = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='file_read'),
               n_edit = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='file_edit'),
               n_cmd = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='command'),
               n_cmd_fail = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='command' AND status!='ok'),
               n_external = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='external'),
               n_hook_reject = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='reject' AND status='hook_reject'),
               n_user_reject = (SELECT COUNT(*) FROM events WHERE session_id=?1 AND kind='reject' AND status!='hook_reject'),
               n_links = (SELECT COUNT(*) FROM links WHERE session_id=?1),
               tok_in = COALESCE((SELECT SUM(tok_in) FROM token_messages WHERE session_id=?1), 0),
               tok_out = COALESCE((SELECT SUM(tok_out) FROM token_messages WHERE session_id=?1), 0),
               tok_cache_read = COALESCE((SELECT SUM(tok_cache_read) FROM token_messages WHERE session_id=?1), 0),
               tok_cache_write = COALESCE((SELECT SUM(tok_cache_write) FROM token_messages WHERE session_id=?1), 0)
             WHERE id=?1",
            [&session_id],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT OR REPLACE INTO sources(machine, source_id, agent, size, mtime_ms, offset, head_hash, parser_version, session_id)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                machine,
                chunk.source_id,
                chunk.agent.as_str(),
                chunk.size as i64,
                chunk.mtime_ms,
                chunk.next_offset as i64,
                chunk.head_hash,
                chunk.parser_version as i64,
                session_id,
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.commit().map_err(|e| e.to_string())
    }

    pub fn upsert_live_bindings(
        &mut self,
        machine: &str,
        bindings: &[SessionLiveBinding],
    ) -> Result<(), String> {
        let now = Utc::now().timestamp_millis();
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO bindings(machine, terminal, pane_key, agent, native_id, first_seen, last_seen)
                     VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?6)
                     ON CONFLICT(machine, terminal, agent, native_id) DO UPDATE SET
                       pane_key = COALESCE(excluded.pane_key, bindings.pane_key),
                       last_seen = excluded.last_seen",
                )
                .map_err(|e| e.to_string())?;
            for b in bindings {
                stmt.execute(params![
                    machine,
                    b.terminal,
                    b.pane_key,
                    b.agent.as_str(),
                    b.native_id,
                    now,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn set_pinned(&self, session_id: &str, pinned: bool) -> Result<bool, String> {
        let n = self
            .conn
            .execute(
                "UPDATE sessions SET pinned=?1 WHERE id=?2",
                params![i64::from(pinned), session_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// Delete one session (including its subagents, events, links, and token rows).
    pub fn delete_session(&mut self, session_id: &str) -> Result<bool, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let mut ids = vec![session_id.to_string()];
        {
            let mut stmt = tx
                .prepare("SELECT id FROM sessions WHERE parent_id=?1")
                .map_err(|e| e.to_string())?;
            let children: Vec<String> = stmt
                .query_map([session_id], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            ids.extend(children);
        }
        let now = Utc::now().timestamp_millis();
        let mut deleted = 0usize;
        for id in &ids {
            tx.execute(
                "INSERT OR REPLACE INTO deleted_sources(machine, source_id, deleted_at)
                 SELECT machine, source_id, ?2 FROM sources WHERE session_id=?1",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM events WHERE session_id=?1", [id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM links WHERE session_id=?1", [id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM token_messages WHERE session_id=?1", [id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM sources WHERE session_id=?1", [id])
                .map_err(|e| e.to_string())?;
            deleted += tx
                .execute("DELETE FROM sessions WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(deleted > 0)
    }

    /// Prune events and links of unpinned sessions older than `RETENTION_DAYS`.
    /// Aggregate rows in `sessions` and pinned sessions are kept.
    pub fn prune_expired(&mut self, now_ms: i64) -> Result<usize, String> {
        let cutoff = now_ms - RETENTION_DAYS * 86_400 * 1000;
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let pruned_ev = tx
            .execute(
                "DELETE FROM events WHERE session_id IN (SELECT id FROM sessions WHERE pinned=0 AND ended_at > 0 AND ended_at < ?1)",
                [cutoff],
            )
            .map_err(|e| e.to_string())?;
        let _ = tx
            .execute(
                "DELETE FROM links WHERE session_id IN (SELECT id FROM sessions WHERE pinned=0 AND ended_at > 0 AND ended_at < ?1)",
                [cutoff],
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        let _ = self.conn.execute_batch("PRAGMA incremental_vacuum(200);");
        Ok(pruned_ev)
    }

    pub fn list_sessions(&self, filter: &ListFilter) -> Result<Vec<SessionItem>, String> {
        let limit = if filter.limit == 0 {
            100
        } else {
            filter.limit.min(500)
        };
        let mut sql = String::from(
            "SELECT s.id, s.machine, s.environment, s.agent, s.native_id, s.profile, s.cwd, s.branch, s.title,
                    s.started_at, s.ended_at, s.pinned, s.truncated,
                    s.n_prompt, s.n_read, s.n_edit, s.n_cmd, s.n_cmd_fail, s.n_external,
                    s.n_hook_reject, s.n_user_reject, s.n_links,
                    s.tok_in, s.tok_out, s.tok_cache_read, s.tok_cache_write, s.active_ms,
                    COALESCE((SELECT SUM(c.tok_in + c.tok_out + c.tok_cache_read + c.tok_cache_write) FROM sessions c WHERE c.parent_id = s.id), 0) AS sub_tok,
                    (SELECT b.terminal FROM bindings b WHERE b.machine = s.machine AND b.agent = s.agent AND b.native_id = s.native_id ORDER BY b.last_seen DESC LIMIT 1) AS terminal,
                    (SELECT m.last_synced_at FROM machines m WHERE m.id = s.machine) AS last_synced_at
             FROM sessions s
             WHERE s.parent_id IS NULL",
        );
        let mut bind_vals: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(agent) = filter.agent {
            sql.push_str(" AND s.agent = ?");
            bind_vals.push(rusqlite::types::Value::Text(agent.as_str().to_string()));
        }
        if filter.pinned_only {
            sql.push_str(" AND s.pinned = 1");
        }
        if let Some(env) = &filter.environment {
            sql.push_str(" AND s.environment = ?");
            bind_vals.push(rusqlite::types::Value::Text(env.clone()));
        }
        if let Some(q) = filter
            .query
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pat = format!("%{q}%");
            sql.push_str(
                " AND (s.title LIKE ? OR s.cwd LIKE ? OR EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND e.summary LIKE ?))",
            );
            bind_vals.push(rusqlite::types::Value::Text(pat.clone()));
            bind_vals.push(rusqlite::types::Value::Text(pat.clone()));
            bind_vals.push(rusqlite::types::Value::Text(pat));
        }
        sql.push_str(" ORDER BY s.pinned DESC, s.ended_at DESC LIMIT ?");
        bind_vals.push(rusqlite::types::Value::Integer(limit as i64));

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bind_vals), map_session_row)
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn get_detail(&self, session_id: &str) -> Result<Option<SessionDetail>, String> {
        let session = self
            .conn
            .query_row(
                "SELECT s.id, s.machine, s.environment, s.agent, s.native_id, s.profile, s.cwd, s.branch, s.title,
                        s.started_at, s.ended_at, s.pinned, s.truncated,
                        s.n_prompt, s.n_read, s.n_edit, s.n_cmd, s.n_cmd_fail, s.n_external,
                        s.n_hook_reject, s.n_user_reject, s.n_links,
                        s.tok_in, s.tok_out, s.tok_cache_read, s.tok_cache_write, s.active_ms,
                        COALESCE((SELECT SUM(c.tok_in + c.tok_out + c.tok_cache_read + c.tok_cache_write) FROM sessions c WHERE c.parent_id = s.id), 0) AS sub_tok,
                        (SELECT b.terminal FROM bindings b WHERE b.machine = s.machine AND b.agent = s.agent AND b.native_id = s.native_id ORDER BY b.last_seen DESC LIMIT 1) AS terminal,
                        (SELECT m.last_synced_at FROM machines m WHERE m.id = s.machine) AS last_synced_at
                 FROM sessions s WHERE s.id = ?1",
                [session_id],
                map_session_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(session) = session else {
            return Ok(None);
        };

        let mut ev_stmt = self
            .conn
            .prepare(
                "SELECT seq, ts, kind, name, dur_ms, status, summary
                 FROM events WHERE session_id=?1 ORDER BY seq ASC LIMIT 2000",
            )
            .map_err(|e| e.to_string())?;
        let timeline: Vec<SessionEvent> = ev_stmt
            .query_map([session_id], |r| {
                Ok(SessionEvent {
                    seq: r.get(0)?,
                    ts: r.get(1)?,
                    kind: SessionEventKind::parse(&r.get::<_, String>(2)?),
                    name: r.get(3)?,
                    dur_ms: r.get::<_, Option<i64>>(4)?.map(|v| v.max(0) as u64),
                    status: r.get(5)?,
                    summary: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        let mut lk_stmt = self
            .conn
            .prepare(
                "SELECT url, title, kind, origin, failed FROM links WHERE session_id=?1 ORDER BY kind ASC, url ASC",
            )
            .map_err(|e| e.to_string())?;
        let links: Vec<SessionLink> = lk_stmt
            .query_map([session_id], |r| {
                Ok(SessionLink {
                    url: r.get(0)?,
                    title: r.get(1)?,
                    kind: SessionLinkKind::parse(&r.get::<_, String>(2)?),
                    origin: SessionLinkOrigin::parse(&r.get::<_, String>(3)?),
                    failed: r.get::<_, i64>(4)? != 0,
                })
            })
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();

        let (files, commands, domains, denials) = summarize_events(&timeline, &links);

        Ok(Some(SessionDetail {
            session,
            files,
            commands,
            domains,
            denials,
            timeline,
            links,
        }))
    }

    pub fn should_reset(cursor: &SourceCursor, chunk_size: u64, head_hash: &str) -> bool {
        chunk_size < cursor.offset
            || cursor.head_hash != head_hash
            || cursor.parser_version != PARSER_VERSION
    }
}

fn map_session_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SessionItem> {
    let agent_s: String = r.get(3)?;
    Ok(SessionItem {
        id: r.get(0)?,
        machine: r.get(1)?,
        environment: r.get(2)?,
        agent: SessionAgent::parse(&agent_s).unwrap_or(SessionAgent::Claude),
        native_id: r.get(4)?,
        profile: r.get(5)?,
        cwd: r.get(6)?,
        branch: r.get(7)?,
        title: r.get(8)?,
        started_at: r.get(9)?,
        ended_at: r.get(10)?,
        pinned: r.get::<_, i64>(11)? != 0,
        truncated: r.get::<_, i64>(12)? != 0,
        n_prompt: r.get::<_, i64>(13)?.max(0) as u32,
        n_read: r.get::<_, i64>(14)?.max(0) as u32,
        n_edit: r.get::<_, i64>(15)?.max(0) as u32,
        n_cmd: r.get::<_, i64>(16)?.max(0) as u32,
        n_cmd_fail: r.get::<_, i64>(17)?.max(0) as u32,
        n_external: r.get::<_, i64>(18)?.max(0) as u32,
        n_hook_reject: r.get::<_, i64>(19)?.max(0) as u32,
        n_user_reject: r.get::<_, i64>(20)?.max(0) as u32,
        n_links: r.get::<_, i64>(21)?.max(0) as u32,
        tok_in: r.get::<_, i64>(22)?.max(0) as u64,
        tok_out: r.get::<_, i64>(23)?.max(0) as u64,
        tok_cache_read: r.get::<_, i64>(24)?.max(0) as u64,
        tok_cache_write: r.get::<_, i64>(25)?.max(0) as u64,
        active_ms: r.get::<_, i64>(26)?.max(0) as u64,
        sub_tok_total: r.get::<_, i64>(27)?.max(0) as u64,
        terminal: r.get(28)?,
        last_synced_at: r.get(29)?,
    })
}

fn first_cmd_word(summary: &str) -> String {
    let mut parts = summary.split_whitespace();
    let Some(first) = parts.next() else {
        return summary.to_string();
    };
    if matches!(first, "git" | "gh" | "cargo" | "npm" | "npx" | "docker") {
        if let Some(sub) = parts.next() {
            if !sub.starts_with('-') {
                return format!("{first} {sub}");
            }
        }
    }
    first.to_string()
}

fn summarize_events(
    events: &[SessionEvent],
    links: &[SessionLink],
) -> (
    Vec<SessionFileStat>,
    Vec<SessionCmdStat>,
    Vec<SessionDomainStat>,
    Vec<SessionDenialStat>,
) {
    let mut files_map: HashMap<String, (u32, u32)> = HashMap::new();
    let mut cmds_map: HashMap<String, (u32, u32)> = HashMap::new();
    let mut denials_map: HashMap<(String, String), u32> = HashMap::new();
    let mut domains_map: HashMap<String, u32> = HashMap::new();

    for ev in events {
        match ev.kind {
            SessionEventKind::FileRead => {
                files_map.entry(ev.summary.clone()).or_default().0 += 1;
            }
            SessionEventKind::FileEdit => {
                files_map.entry(ev.summary.clone()).or_default().1 += 1;
            }
            SessionEventKind::Command => {
                let key = first_cmd_word(&ev.summary);
                let e = cmds_map.entry(key).or_default();
                e.0 += 1;
                if ev.status != "ok" {
                    e.1 += 1;
                }
            }
            SessionEventKind::Reject => {
                let reason = if ev.status == "hook_reject" {
                    "フックがブロック".to_string()
                } else {
                    "あなたが拒否".to_string()
                };
                *denials_map.entry((ev.summary.clone(), reason)).or_default() += 1;
            }
            _ => {}
        }
    }
    for lk in links {
        if let Ok(u) = Url::parse(&lk.url) {
            if let Some(host) = u.host_str() {
                *domains_map.entry(host.to_string()).or_default() += 1;
            }
        }
    }

    let mut files: Vec<SessionFileStat> = files_map
        .into_iter()
        .map(|(path, (reads, edits))| SessionFileStat { path, reads, edits })
        .collect();
    files.sort_by(|a, b| {
        (b.edits + b.reads)
            .cmp(&(a.edits + a.reads))
            .then_with(|| a.path.cmp(&b.path))
    });

    let mut commands: Vec<SessionCmdStat> = cmds_map
        .into_iter()
        .map(|(command, (runs, failures))| SessionCmdStat {
            command,
            runs,
            failures,
        })
        .collect();
    commands.sort_by(|a, b| b.runs.cmp(&a.runs).then_with(|| a.command.cmp(&b.command)));

    let mut domains: Vec<SessionDomainStat> = domains_map
        .into_iter()
        .map(|(domain, count)| SessionDomainStat { domain, count })
        .collect();
    domains.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.domain.cmp(&b.domain)));

    let mut denials: Vec<SessionDenialStat> = denials_map
        .into_iter()
        .map(|((target, reason), count)| SessionDenialStat {
            target,
            reason,
            count,
        })
        .collect();
    denials.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.target.cmp(&b.target)));

    (files, commands, domains, denials)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ParsedSessionMeta, ParsedTokenDelta};

    #[test]
    fn stores_dedup_tokens_pins_prunes_and_deletes() {
        let db_path = std::env::temp_dir().join(format!(
            "tsunagiai-sessions-store-{}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&db_path);
        let mut store = SessionStore::open_write(&db_path).unwrap();

        let chunk = IngestChunk {
            source_id: "claude:default:proj:s1".to_string(),
            agent: SessionAgent::Claude,
            native_id: "s1".to_string(),
            parent_native_id: None,
            profile: None,
            meta: ParsedSessionMeta {
                cwd: Some("/tmp/example".to_string()),
                branch: Some("main".to_string()),
                explicit_title: Some("テストセッション".to_string()),
                fallback_title: None,
                started_at: Some(1_000),
                ended_at: Some(2_000),
                active_ms_delta: 500,
                truncated: false,
            },
            events: vec![SessionEvent {
                seq: 10,
                ts: 1_500,
                kind: SessionEventKind::Command,
                name: "Bash".to_string(),
                dur_ms: Some(200),
                status: "ok".to_string(),
                summary: "git status".to_string(),
            }],
            links: vec![SessionLink {
                url: "https://github.com/example-org/example/pull/1".to_string(),
                title: "example-org/example #1".to_string(),
                kind: SessionLinkKind::Pr,
                origin: SessionLinkOrigin::Mentioned,
                failed: false,
            }],
            tokens: vec![ParsedTokenDelta {
                message_id: "m1".to_string(),
                tok_in: 100,
                tok_out: 50,
                tok_cache_read: 0,
                tok_cache_write: 0,
            }],
            next_offset: 100,
            size: 100,
            mtime_ms: 2_000,
            eof: true,
            head_hash: "abc".to_string(),
            parser_version: PARSER_VERSION,
            skipped_oversize_lines: 0,
        };
        store.apply_chunk("local", None, &chunk, false).unwrap();
        // Applying the same message_id again must not double-count tokens.
        store.apply_chunk("local", None, &chunk, false).unwrap();

        let items = store.list_sessions(&ListFilter::default()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].tok_in, 100);
        assert_eq!(items[0].tok_out, 50);
        assert_eq!(items[0].n_cmd, 1);
        assert_eq!(items[0].n_links, 1);

        let sid = items[0].id.clone();
        assert!(store.set_pinned(&sid, true).unwrap());
        // Pinned session survives retention prune.
        store
            .prune_expired(2_000 + (RETENTION_DAYS + 10) * 86_400 * 1000)
            .unwrap();
        let detail = store.get_detail(&sid).unwrap().unwrap();
        assert_eq!(detail.timeline.len(), 1);
        assert_eq!(detail.commands[0].command, "git status");

        // Unpin then prune clears events/links while keeping session row.
        assert!(store.set_pinned(&sid, false).unwrap());
        store
            .prune_expired(2_000 + (RETENTION_DAYS + 10) * 86_400 * 1000)
            .unwrap();
        let detail2 = store.get_detail(&sid).unwrap().unwrap();
        assert!(detail2.timeline.is_empty());

        assert!(store.delete_session(&sid).unwrap());
        assert!(store
            .list_sessions(&ListFilter::default())
            .unwrap()
            .is_empty());
        let _ = std::fs::remove_file(&db_path);
    }
}
