use chrono::DateTime;
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use std::collections::HashMap;
use std::path::Path;

use crate::claude_log::classify_url_kind;
use crate::mask::{clip_text, extract_urls, mask_secrets, sanitize_url};
use crate::model::{
    ParsedSessionMeta, ParsedTokenDelta, SessionEvent, SessionEventKind, SessionLink,
    SessionLinkOrigin,
};
use crate::{PROMPT_MAX_CHARS, SUMMARY_MAX_CHARS};

#[derive(Debug, Clone, Default)]
pub struct AgySummaryRow {
    pub title: String,
    pub cwd: String,
    pub parent_id: Option<String>,
}

/// Read metadata for Antigravity conversations from `conversation_summaries.db` (read-only).
pub fn read_summaries_db(db_path: &Path) -> HashMap<String, AgySummaryRow> {
    let mut map = HashMap::new();
    let Ok(conn) = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return map;
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT conversation_id, title, workspace_uris, parent_conversation_id FROM conversation_summaries",
    ) else {
        return map;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let title: String = row.get(1).unwrap_or_default();
        let uris: String = row.get(2).unwrap_or_default();
        let parent: String = row.get(3).unwrap_or_default();
        Ok((id, title, uris, parent))
    }) else {
        return map;
    };
    for row in rows.flatten() {
        let (id, title, uris, parent) = row;
        let cwd = first_workspace_path(&uris).unwrap_or_default();
        let parent_id = if parent.trim().is_empty() {
            None
        } else {
            Some(parent)
        };
        map.insert(
            id,
            AgySummaryRow {
                title: clip_text(&mask_secrets(&title), 120),
                cwd,
                parent_id,
            },
        );
    }
    map
}

fn first_workspace_path(uris_json: &str) -> Option<String> {
    let parsed: Vec<String> = serde_json::from_str(uris_json).ok()?;
    let first = parsed.into_iter().next()?;
    if let Some(stripped) = first.strip_prefix("file://") {
        Some(stripped.to_string())
    } else {
        Some(first)
    }
}

#[derive(Default)]
pub struct AgyParseState {
    pub tokens: Vec<ParsedTokenDelta>,
    pub meta: ParsedSessionMeta,
    pub events: Vec<SessionEvent>,
    pub links: Vec<SessionLink>,
}

#[derive(Deserialize)]
struct RawAgyLine {
    step_index: Option<i64>,
    #[serde(rename = "type")]
    kind: Option<String>,
    created_at: Option<String>,
    content: Option<String>,
    input_tokens: Option<u64>,
    cache_read_tokens: Option<u64>,
    output_tokens: Option<u64>,
    tool_calls: Option<Vec<RawAgyToolCall>>,
    truncated_fields: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct RawAgyToolCall {
    name: Option<String>,
    args: Option<HashMap<String, serde_json::Value>>,
}

fn parse_ts_ms(ts: Option<&str>) -> i64 {
    ts.and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

fn arg_str(args: Option<&HashMap<String, serde_json::Value>>, key: &str) -> Option<String> {
    let val = args?.get(key)?;
    match val {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
                serde_json::from_str::<String>(trimmed)
                    .ok()
                    .or_else(|| Some(trimmed[1..trimmed.len() - 1].to_string()))
            } else {
                Some(trimmed.to_string())
            }
        }
        other => Some(other.to_string()),
    }
}

fn push_link(links: &mut Vec<SessionLink>, url: String, origin: SessionLinkOrigin) {
    if links.iter().any(|l| l.url == url && l.origin == origin) {
        return;
    }
    let kind = classify_url_kind(&url);
    links.push(SessionLink {
        title: url.clone(),
        url,
        kind,
        origin,
        failed: false,
    });
}

/// Parse one JSONL line from an Antigravity `transcript.jsonl`.
pub fn parse_line(line: &str, byte_offset: u64, state: &mut AgyParseState) {
    let Ok(raw) = serde_json::from_str::<RawAgyLine>(line) else {
        return;
    };
    let ts = parse_ts_ms(raw.created_at.as_deref());
    if ts > 0 {
        state.meta.started_at = Some(state.meta.started_at.map_or(ts, |p| p.min(ts)));
        state.meta.ended_at = Some(state.meta.ended_at.map_or(ts, |p| p.max(ts)));
    }
    if let Some(tf) = raw.truncated_fields.as_ref() {
        if !tf.is_empty() {
            state.meta.truncated = true;
        }
    }
    let base_seq = (byte_offset as i64).saturating_mul(100);
    let kind = raw.kind.as_deref().unwrap_or("");

    match kind {
        "USER_INPUT" => {
            if let Some(txt) = raw.content {
                let masked = mask_secrets(&txt);
                let clipped = clip_text(&masked, PROMPT_MAX_CHARS);
                if !clipped.is_empty() {
                    if state.meta.fallback_title.is_none() {
                        state.meta.fallback_title = Some(clip_text(&clipped, 80));
                    }
                    for u in extract_urls(&txt) {
                        push_link(&mut state.links, u, SessionLinkOrigin::Mentioned);
                    }
                    state.events.push(SessionEvent {
                        seq: base_seq,
                        ts,
                        kind: SessionEventKind::Prompt,
                        name: "prompt".to_string(),
                        dur_ms: None,
                        status: "ok".to_string(),
                        summary: clipped,
                    });
                }
            }
        }
        "PLANNER_RESPONSE" => {
            let tok_in = raw.input_tokens.unwrap_or(0);
            let tok_out = raw.output_tokens.unwrap_or(0);
            let tok_cache = raw.cache_read_tokens.unwrap_or(0);
            if tok_in > 0 || tok_out > 0 || tok_cache > 0 {
                let mid = format!("agy-step-{}", raw.step_index.unwrap_or(byte_offset as i64));
                state.tokens.push(ParsedTokenDelta {
                    message_id: mid,
                    tok_in,
                    tok_out,
                    tok_cache_read: tok_cache,
                    tok_cache_write: 0,
                });
            }
            if let Some(calls) = raw.tool_calls {
                for (idx, tc) in calls.into_iter().enumerate() {
                    let name = tc.name.unwrap_or_default();
                    let args = tc.args.as_ref();
                    let seq = base_seq + idx as i64;
                    let (ev_kind, summary) = match name.as_str() {
                        "read_file" => {
                            let p = arg_str(args, "Path").unwrap_or_else(|| name.clone());
                            (
                                SessionEventKind::FileRead,
                                clip_text(&mask_secrets(&p), SUMMARY_MAX_CHARS),
                            )
                        }
                        "edit_file" | "write_file" => {
                            let p = arg_str(args, "Path").unwrap_or_else(|| name.clone());
                            (
                                SessionEventKind::FileEdit,
                                clip_text(&mask_secrets(&p), SUMMARY_MAX_CHARS),
                            )
                        }
                        "run_command" => {
                            let cmd = arg_str(args, "CommandLine").unwrap_or_default();
                            for u in extract_urls(&cmd) {
                                push_link(&mut state.links, u, SessionLinkOrigin::Referenced);
                            }
                            (
                                SessionEventKind::Command,
                                clip_text(&mask_secrets(&cmd), SUMMARY_MAX_CHARS),
                            )
                        }
                        "invoke_subagent" => {
                            let role = arg_str(args, "Role")
                                .or_else(|| arg_str(args, "TypeName"))
                                .unwrap_or_else(|| "subagent".to_string());
                            (
                                SessionEventKind::Subagent,
                                clip_text(&mask_secrets(&role), SUMMARY_MAX_CHARS),
                            )
                        }
                        "search_web" => {
                            let q = arg_str(args, "query").unwrap_or_else(|| name.clone());
                            if let Some(u) = sanitize_url(&q) {
                                push_link(&mut state.links, u, SessionLinkOrigin::Referenced);
                            }
                            (
                                SessionEventKind::External,
                                clip_text(&mask_secrets(&q), SUMMARY_MAX_CHARS),
                            )
                        }
                        _ => {
                            let info = arg_str(args, "ToolName")
                                .or_else(|| arg_str(args, "Action"))
                                .unwrap_or_else(|| name.clone());
                            (
                                SessionEventKind::Tool,
                                clip_text(&mask_secrets(&info), SUMMARY_MAX_CHARS),
                            )
                        }
                    };
                    state.events.push(SessionEvent {
                        seq,
                        ts,
                        kind: ev_kind,
                        name: clip_text(&name, 64),
                        dur_ms: None,
                        status: "ok".to_string(),
                        summary,
                    });
                }
            }
        }
        "GENERIC" => {
            if let Some(content) = raw.content {
                // Parse optional Created At / Completed At header to estimate active_ms.
                let mut created_ms: Option<i64> = None;
                let mut completed_ms: Option<i64> = None;
                for l in content.lines().take(3) {
                    if let Some(v) = l.strip_prefix("Created At:") {
                        created_ms = DateTime::parse_from_rfc3339(v.trim())
                            .ok()
                            .map(|d| d.timestamp_millis());
                    } else if let Some(v) = l.strip_prefix("Completed At:") {
                        completed_ms = DateTime::parse_from_rfc3339(v.trim())
                            .ok()
                            .map(|d| d.timestamp_millis());
                    }
                }
                if let (Some(c), Some(d)) = (created_ms, completed_ms) {
                    if d > c {
                        state.meta.active_ms_delta =
                            state.meta.active_ms_delta.saturating_add((d - c) as u64);
                    }
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_planner_response_and_truncation() {
        let mut st = AgyParseState::default();
        let l1 = r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-09T07:00:00Z","content":"check https://github.com/example-org/repo/pull/7"}"#;
        let l2 = r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-09T07:00:02Z","input_tokens":500,"cache_read_tokens":2000,"output_tokens":150,"tool_calls":[{"name":"read_file","args":{"Path":"\"/tmp/a.rs\""}}]}"#;
        let l3 = r#"{"step_index":2,"type":"GENERIC","created_at":"2026-12-09T07:00:03Z","content":"Created At: 2026-12-09T16:00:02+09:00\nCompleted At: 2026-12-09T16:00:04+09:00\nok","truncated_fields":["content"]}"#;
        parse_line(l1, 0, &mut st);
        parse_line(l2, 100, &mut st);
        parse_line(l3, 200, &mut st);
        assert!(st.meta.truncated);
        assert_eq!(st.meta.active_ms_delta, 2000);
        assert_eq!(st.tokens.len(), 1);
        assert_eq!(st.tokens[0].tok_out, 150);
        assert_eq!(st.events.len(), 2);
        assert_eq!(st.events[1].kind, SessionEventKind::FileRead);
        assert_eq!(st.links.len(), 1);
    }
}
