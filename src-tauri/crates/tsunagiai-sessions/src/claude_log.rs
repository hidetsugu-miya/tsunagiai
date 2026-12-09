use chrono::DateTime;
use serde::Deserialize;
use std::collections::HashMap;

use crate::mask::{clip_text, extract_urls, mask_secrets, sanitize_url};
use crate::model::{
    ParsedSessionMeta, ParsedTokenDelta, SessionEvent, SessionEventKind, SessionLink,
    SessionLinkKind, SessionLinkOrigin,
};
use crate::{PROMPT_MAX_CHARS, SUMMARY_MAX_CHARS};

#[derive(Default)]
pub struct ClaudeParseState {
    pub seen_message_ids: HashMap<String, ParsedTokenDelta>,
    pub meta: ParsedSessionMeta,
    pub events: Vec<SessionEvent>,
    pub links: Vec<SessionLink>,
}

#[derive(Deserialize)]
struct RawLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    subtype: Option<String>,
    timestamp: Option<String>,
    cwd: Option<String>,
    #[serde(rename = "gitBranch")]
    git_branch: Option<String>,
    #[serde(rename = "customTitle")]
    custom_title: Option<String>,
    title: Option<String>,
    #[serde(rename = "durationMs")]
    duration_ms: Option<u64>,
    #[serde(rename = "prUrl")]
    pr_url: Option<String>,
    #[serde(rename = "prRepository")]
    pr_repository: Option<String>,
    #[serde(rename = "prNumber")]
    pr_number: Option<u64>,
    message: Option<RawMessage>,
    attachment: Option<RawAttachment>,
    #[serde(rename = "permissionDecision")]
    permission_decision: Option<RawPermissionDecision>,
}

#[derive(Deserialize)]
struct RawMessage {
    id: Option<String>,
    content: Option<RawContent>,
    usage: Option<RawUsage>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawContent {
    Text(String),
    Blocks(Vec<RawBlock>),
}

#[derive(Deserialize)]
struct RawBlock {
    #[serde(rename = "type")]
    kind: Option<String>,
    text: Option<String>,
    name: Option<String>,
    input: Option<RawToolInput>,
    is_error: Option<bool>,
    content: Option<RawToolResultContent>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RawToolResultContent {
    Text(String),
    Blocks(Vec<RawTextOnly>),
}

#[derive(Deserialize)]
struct RawTextOnly {
    text: Option<String>,
}

#[derive(Deserialize)]
struct RawToolInput {
    command: Option<String>,
    file_path: Option<String>,
    path: Option<String>,
    url: Option<String>,
    query: Option<String>,
    description: Option<String>,
    subagent_type: Option<String>,
}

#[derive(Deserialize)]
struct RawUsage {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct RawAttachment {
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(rename = "durationMs")]
    duration_ms: Option<u64>,
    #[serde(rename = "toolName")]
    tool_name: Option<String>,
    command: Option<String>,
}

#[derive(Deserialize)]
struct RawPermissionDecision {
    decision: Option<String>,
    source: Option<String>,
    #[serde(rename = "toolName")]
    tool_name: Option<String>,
    #[serde(rename = "reasonCode")]
    reason_code: Option<String>,
}

fn parse_ts_ms(ts: Option<&str>) -> i64 {
    ts.and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

pub fn classify_url_kind(url: &str) -> SessionLinkKind {
    if url.contains("github.com/") && url.contains("/pull/") {
        SessionLinkKind::Pr
    } else {
        SessionLinkKind::Other
    }
}

fn push_link(
    links: &mut Vec<SessionLink>,
    url: String,
    title: String,
    kind: SessionLinkKind,
    origin: SessionLinkOrigin,
    failed: bool,
) {
    if let Some(existing) = links
        .iter_mut()
        .find(|l| l.url == url && l.origin == origin)
    {
        if kind == SessionLinkKind::Pr {
            existing.kind = SessionLinkKind::Pr;
        }
        if failed {
            existing.failed = true;
        }
        if existing.title == existing.url && !title.is_empty() {
            existing.title = title;
        }
        return;
    }
    links.push(SessionLink {
        url,
        title,
        kind,
        origin,
        failed,
    });
}

/// Parse a single JSONL line from a Claude Code session log.
/// `byte_offset` is used as a deterministic sequence base so re-ingests are idempotent.
pub fn parse_line(line: &str, byte_offset: u64, state: &mut ClaudeParseState) {
    let Ok(raw) = serde_json::from_str::<RawLine>(line) else {
        return;
    };
    let ts = parse_ts_ms(raw.timestamp.as_deref());
    if ts > 0 {
        state.meta.started_at = Some(state.meta.started_at.map_or(ts, |prev| prev.min(ts)));
        state.meta.ended_at = Some(state.meta.ended_at.map_or(ts, |prev| prev.max(ts)));
    }
    if state.meta.cwd.is_none() {
        if let Some(cwd) = raw.cwd.filter(|s| !s.is_empty()) {
            state.meta.cwd = Some(cwd);
        }
    }
    if state.meta.branch.is_none() {
        if let Some(br) = raw.git_branch.filter(|s| !s.is_empty()) {
            state.meta.branch = Some(br);
        }
    }

    let base_seq = (byte_offset as i64).saturating_mul(100);
    let kind = raw.kind.as_deref().unwrap_or("");

    match kind {
        "custom-title" | "ai-title" => {
            if let Some(t) = raw
                .custom_title
                .or(raw.title)
                .filter(|s| !s.trim().is_empty())
            {
                state.meta.explicit_title = Some(clip_text(&mask_secrets(&t), 120));
            }
        }
        "pr-link" => {
            if let Some(raw_url) = raw.pr_url.as_deref().and_then(sanitize_url) {
                let title = match (raw.pr_repository.as_deref(), raw.pr_number) {
                    (Some(repo), Some(num)) => format!("{repo} #{num}"),
                    _ => raw_url.clone(),
                };
                push_link(
                    &mut state.links,
                    raw_url,
                    title,
                    SessionLinkKind::Pr,
                    SessionLinkOrigin::Mentioned,
                    false,
                );
            }
        }
        "system" => {
            if raw.subtype.as_deref() == Some("turn_duration") {
                if let Some(ms) = raw.duration_ms {
                    state.meta.active_ms_delta = state.meta.active_ms_delta.saturating_add(ms);
                }
            }
        }
        "attachment" => {
            if let Some(att) = raw.attachment {
                if att.kind.as_deref() == Some("hook_blocking_error") {
                    let target = att
                        .tool_name
                        .or(att.command)
                        .unwrap_or_else(|| "hook".to_string());
                    let masked = mask_secrets(&target);
                    state.events.push(SessionEvent {
                        seq: base_seq,
                        ts,
                        kind: SessionEventKind::Reject,
                        name: clip_text(&masked, 64),
                        dur_ms: att.duration_ms,
                        status: "hook_reject".to_string(),
                        summary: clip_text(&masked, SUMMARY_MAX_CHARS),
                    });
                }
            }
        }
        "permissionDecision" => {
            if let Some(pd) = raw.permission_decision {
                if pd.decision.as_deref() == Some("reject") {
                    let status = if pd.source.as_deref() == Some("hook") {
                        "hook_reject"
                    } else {
                        "user_reject"
                    };
                    let target = pd
                        .tool_name
                        .or(pd.reason_code)
                        .unwrap_or_else(|| "tool".to_string());
                    let masked = mask_secrets(&target);
                    state.events.push(SessionEvent {
                        seq: base_seq,
                        ts,
                        kind: SessionEventKind::Reject,
                        name: clip_text(&masked, 64),
                        dur_ms: None,
                        status: status.to_string(),
                        summary: clip_text(&masked, SUMMARY_MAX_CHARS),
                    });
                }
            }
        }
        "user" => {
            if let Some(msg) = raw.message {
                if let Some(content) = msg.content {
                    match content {
                        RawContent::Text(txt) => {
                            let masked = mask_secrets(&txt);
                            let clipped = clip_text(&masked, PROMPT_MAX_CHARS);
                            if !clipped.is_empty() {
                                if state.meta.fallback_title.is_none() {
                                    state.meta.fallback_title = Some(clip_text(&clipped, 80));
                                }
                                for u in extract_urls(&txt) {
                                    let lkind = classify_url_kind(&u);
                                    push_link(
                                        &mut state.links,
                                        u.clone(),
                                        u,
                                        lkind,
                                        SessionLinkOrigin::Mentioned,
                                        false,
                                    );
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
                        RawContent::Blocks(blocks) => {
                            for (idx, b) in blocks.into_iter().enumerate() {
                                let seq = base_seq + idx as i64;
                                match b.kind.as_deref() {
                                    Some("text") => {
                                        if let Some(txt) = b.text {
                                            let masked = mask_secrets(&txt);
                                            let clipped = clip_text(&masked, PROMPT_MAX_CHARS);
                                            if !clipped.is_empty() {
                                                if state.meta.fallback_title.is_none() {
                                                    state.meta.fallback_title =
                                                        Some(clip_text(&clipped, 80));
                                                }
                                                for u in extract_urls(&txt) {
                                                    let lkind = classify_url_kind(&u);
                                                    push_link(
                                                        &mut state.links,
                                                        u.clone(),
                                                        u,
                                                        lkind,
                                                        SessionLinkOrigin::Mentioned,
                                                        false,
                                                    );
                                                }
                                                state.events.push(SessionEvent {
                                                    seq,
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
                                    Some("tool_result") if b.is_error == Some(true) => {
                                        // Never store raw tool_result body; only inspect short prefix to classify reject/error.
                                        let preview = match b.content {
                                            Some(RawToolResultContent::Text(s)) => s,
                                            Some(RawToolResultContent::Blocks(v)) => v
                                                .into_iter()
                                                .filter_map(|x| x.text)
                                                .next()
                                                .unwrap_or_default(),
                                            None => String::new(),
                                        };
                                        let lower = preview.to_ascii_lowercase();
                                        if lower.contains("hook") && lower.contains("block") {
                                            state.events.push(SessionEvent {
                                                seq,
                                                ts,
                                                kind: SessionEventKind::Reject,
                                                name: "hook".to_string(),
                                                dur_ms: None,
                                                status: "hook_reject".to_string(),
                                                summary: "フックがブロック".to_string(),
                                            });
                                        } else if lower.contains("rejected")
                                            || lower.contains("denied")
                                            || lower.contains("user doesn't want to proceed")
                                        {
                                            state.events.push(SessionEvent {
                                                seq,
                                                ts,
                                                kind: SessionEventKind::Reject,
                                                name: "permission".to_string(),
                                                dur_ms: None,
                                                status: "user_reject".to_string(),
                                                summary: "ユーザーが拒否".to_string(),
                                            });
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
            }
        }
        "assistant" => {
            if let Some(msg) = raw.message {
                if let (Some(mid), Some(usage)) = (msg.id.filter(|s| !s.is_empty()), msg.usage) {
                    let entry = state
                        .seen_message_ids
                        .entry(mid.clone())
                        .or_insert_with(|| ParsedTokenDelta {
                            message_id: mid,
                            ..Default::default()
                        });
                    entry.tok_in = entry.tok_in.max(usage.input_tokens.unwrap_or(0));
                    entry.tok_out = entry.tok_out.max(usage.output_tokens.unwrap_or(0));
                    entry.tok_cache_read = entry
                        .tok_cache_read
                        .max(usage.cache_read_input_tokens.unwrap_or(0));
                    entry.tok_cache_write = entry
                        .tok_cache_write
                        .max(usage.cache_creation_input_tokens.unwrap_or(0));
                }
                if let Some(RawContent::Blocks(blocks)) = msg.content {
                    for (idx, b) in blocks.into_iter().enumerate() {
                        let seq = base_seq + idx as i64;
                        match b.kind.as_deref() {
                            Some("text") => {
                                if let Some(txt) = b.text {
                                    for u in extract_urls(&txt) {
                                        let lkind = classify_url_kind(&u);
                                        push_link(
                                            &mut state.links,
                                            u.clone(),
                                            u,
                                            lkind,
                                            SessionLinkOrigin::Mentioned,
                                            false,
                                        );
                                    }
                                }
                            }
                            Some("tool_use") => {
                                let name = b.name.unwrap_or_default();
                                // Drop noisy empty polling tools.
                                if name == "Poll" {
                                    continue;
                                }
                                let inp = b.input;
                                let (ev_kind, summary) = match name.as_str() {
                                    "Read" | "Glob" | "Grep" => {
                                        let p = inp
                                            .as_ref()
                                            .and_then(|i| {
                                                i.file_path.as_deref().or(i.path.as_deref())
                                            })
                                            .unwrap_or(&name);
                                        (
                                            SessionEventKind::FileRead,
                                            clip_text(&mask_secrets(p), SUMMARY_MAX_CHARS),
                                        )
                                    }
                                    "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
                                        let p = inp
                                            .as_ref()
                                            .and_then(|i| {
                                                i.file_path.as_deref().or(i.path.as_deref())
                                            })
                                            .unwrap_or(&name);
                                        (
                                            SessionEventKind::FileEdit,
                                            clip_text(&mask_secrets(p), SUMMARY_MAX_CHARS),
                                        )
                                    }
                                    "Bash" => {
                                        let cmd = inp
                                            .as_ref()
                                            .and_then(|i| i.command.as_deref())
                                            .unwrap_or("");
                                        for u in extract_urls(cmd) {
                                            let lkind = classify_url_kind(&u);
                                            push_link(
                                                &mut state.links,
                                                u.clone(),
                                                u,
                                                lkind,
                                                SessionLinkOrigin::Referenced,
                                                false,
                                            );
                                        }
                                        (
                                            SessionEventKind::Command,
                                            clip_text(&mask_secrets(cmd), SUMMARY_MAX_CHARS),
                                        )
                                    }
                                    "Agent" | "Task" => {
                                        let desc = inp
                                            .as_ref()
                                            .and_then(|i| {
                                                i.description
                                                    .as_deref()
                                                    .or(i.subagent_type.as_deref())
                                            })
                                            .unwrap_or("subagent");
                                        (
                                            SessionEventKind::Subagent,
                                            clip_text(&mask_secrets(desc), SUMMARY_MAX_CHARS),
                                        )
                                    }
                                    "WebFetch" | "WebSearch" => {
                                        if let Some(raw_u) = inp
                                            .as_ref()
                                            .and_then(|i| i.url.as_deref())
                                            .and_then(sanitize_url)
                                        {
                                            let lkind = classify_url_kind(&raw_u);
                                            push_link(
                                                &mut state.links,
                                                raw_u.clone(),
                                                raw_u.clone(),
                                                lkind,
                                                SessionLinkOrigin::Referenced,
                                                false,
                                            );
                                            (
                                                SessionEventKind::External,
                                                clip_text(&raw_u, SUMMARY_MAX_CHARS),
                                            )
                                        } else {
                                            let q = inp
                                                .as_ref()
                                                .and_then(|i| i.query.as_deref())
                                                .unwrap_or(&name);
                                            (
                                                SessionEventKind::External,
                                                clip_text(&mask_secrets(q), SUMMARY_MAX_CHARS),
                                            )
                                        }
                                    }
                                    _ => {
                                        let desc = inp
                                            .as_ref()
                                            .and_then(|i| {
                                                i.description
                                                    .as_deref()
                                                    .or(i.file_path.as_deref())
                                                    .or(i.path.as_deref())
                                            })
                                            .unwrap_or(&name);
                                        (
                                            SessionEventKind::Tool,
                                            clip_text(&mask_secrets(desc), SUMMARY_MAX_CHARS),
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
                            _ => {}
                        }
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
    fn deduplicates_tokens_by_message_id_and_skips_poll() {
        let mut st = ClaudeParseState::default();
        let l1 = r#"{"type":"assistant","timestamp":"2026-12-09T07:00:00Z","message":{"id":"msg_1","usage":{"input_tokens":10,"output_tokens":50,"cache_read_input_tokens":100},"content":[{"type":"tool_use","name":"Poll","input":{}}]}}"#;
        let l2 = r#"{"type":"assistant","timestamp":"2026-12-09T07:00:01Z","message":{"id":"msg_1","usage":{"input_tokens":10,"output_tokens":120,"cache_read_input_tokens":100},"content":[{"type":"tool_use","name":"Bash","input":{"command":"git status"}}]}}"#;
        parse_line(l1, 0, &mut st);
        parse_line(l2, 200, &mut st);
        assert_eq!(st.seen_message_ids.len(), 1);
        assert_eq!(st.seen_message_ids["msg_1"].tok_out, 120);
        assert_eq!(st.events.len(), 1);
        assert_eq!(st.events[0].kind, SessionEventKind::Command);
    }

    #[test]
    fn parses_pr_link_turn_duration_and_hook_reject() {
        let mut st = ClaudeParseState::default();
        let pr = r#"{"type":"pr-link","timestamp":"2026-12-09T07:01:00Z","prUrl":"https://github.com/example-org/example-app/pull/42","prRepository":"example-org/example-app","prNumber":42}"#;
        let dur = r#"{"type":"system","subtype":"turn_duration","durationMs":3500}"#;
        let rej = r#"{"type":"attachment","timestamp":"2026-12-09T07:01:05Z","attachment":{"type":"hook_blocking_error","toolName":"Bash","durationMs":39}}"#;
        parse_line(pr, 0, &mut st);
        parse_line(dur, 100, &mut st);
        parse_line(rej, 200, &mut st);
        assert_eq!(st.links.len(), 1);
        assert_eq!(st.links[0].kind, SessionLinkKind::Pr);
        assert_eq!(st.links[0].title, "example-org/example-app #42");
        assert_eq!(st.meta.active_ms_delta, 3500);
        assert_eq!(st.events.len(), 1);
        assert_eq!(st.events[0].kind, SessionEventKind::Reject);
        assert_eq!(st.events[0].status, "hook_reject");
    }
}
