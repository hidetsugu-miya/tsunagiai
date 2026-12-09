use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub enum SessionAgent {
    Claude,
    Antigravity,
}

impl SessionAgent {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Antigravity => "antigravity",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(Self::Claude),
            "antigravity" => Some(Self::Antigravity),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub enum SessionEventKind {
    Prompt,
    FileRead,
    FileEdit,
    Command,
    Subagent,
    Tool,
    External,
    Reject,
}

impl SessionEventKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prompt => "prompt",
            Self::FileRead => "file_read",
            Self::FileEdit => "file_edit",
            Self::Command => "command",
            Self::Subagent => "subagent",
            Self::Tool => "tool",
            Self::External => "external",
            Self::Reject => "reject",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "prompt" => Self::Prompt,
            "file_read" => Self::FileRead,
            "file_edit" => Self::FileEdit,
            "command" => Self::Command,
            "subagent" => Self::Subagent,
            "tool" => Self::Tool,
            "external" => Self::External,
            "reject" => Self::Reject,
            _ => Self::Tool,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub enum SessionLinkKind {
    Pr,
    Other,
}

impl SessionLinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pr => "pr",
            Self::Other => "other",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "pr" => Self::Pr,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub enum SessionLinkOrigin {
    Mentioned,
    Referenced,
}

impl SessionLinkOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mentioned => "mentioned",
            Self::Referenced => "referenced",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "referenced" => Self::Referenced,
            _ => Self::Mentioned,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionItem {
    pub id: String,
    pub machine: String,
    pub environment: Option<String>,
    pub agent: SessionAgent,
    pub native_id: String,
    pub profile: Option<String>,
    pub cwd: String,
    pub branch: Option<String>,
    pub title: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: i64,
    #[cfg_attr(test, ts(type = "number"))]
    pub ended_at: i64,
    pub pinned: bool,
    pub truncated: bool,
    pub n_prompt: u32,
    pub n_read: u32,
    pub n_edit: u32,
    pub n_cmd: u32,
    pub n_cmd_fail: u32,
    pub n_external: u32,
    pub n_hook_reject: u32,
    pub n_user_reject: u32,
    pub n_links: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub tok_in: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub tok_out: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub tok_cache_read: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub tok_cache_write: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub sub_tok_total: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub active_ms: u64,
    pub terminal: Option<String>,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub last_synced_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionEvent {
    #[cfg_attr(test, ts(type = "number"))]
    pub seq: i64,
    #[cfg_attr(test, ts(type = "number"))]
    pub ts: i64,
    pub kind: SessionEventKind,
    pub name: String,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub dur_ms: Option<u64>,
    pub status: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionLink {
    pub url: String,
    pub title: String,
    pub kind: SessionLinkKind,
    pub origin: SessionLinkOrigin,
    pub failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionFileStat {
    pub path: String,
    pub reads: u32,
    pub edits: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionCmdStat {
    pub command: String,
    pub runs: u32,
    pub failures: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionDenialStat {
    pub target: String,
    pub reason: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionDomainStat {
    pub domain: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionDetail {
    pub session: SessionItem,
    pub files: Vec<SessionFileStat>,
    pub commands: Vec<SessionCmdStat>,
    pub domains: Vec<SessionDomainStat>,
    pub denials: Vec<SessionDenialStat>,
    pub timeline: Vec<SessionEvent>,
    pub links: Vec<SessionLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct SessionLiveBinding {
    pub environment: Option<String>,
    pub terminal: String,
    pub pane_key: Option<String>,
    pub agent: SessionAgent,
    pub native_id: String,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestEntry {
    pub source_id: String,
    pub agent: SessionAgent,
    pub native_id: String,
    pub parent_native_id: Option<String>,
    pub profile: Option<String>,
    pub size: u64,
    pub mtime_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestPage {
    pub entries: Vec<ManifestEntry>,
    pub next_after: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTokenDelta {
    pub message_id: String,
    pub tok_in: u64,
    pub tok_out: u64,
    pub tok_cache_read: u64,
    pub tok_cache_write: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSessionMeta {
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub explicit_title: Option<String>,
    pub fallback_title: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub active_ms_delta: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestChunk {
    pub source_id: String,
    pub agent: SessionAgent,
    pub native_id: String,
    pub parent_native_id: Option<String>,
    pub profile: Option<String>,
    pub meta: ParsedSessionMeta,
    pub events: Vec<SessionEvent>,
    pub links: Vec<SessionLink>,
    pub tokens: Vec<ParsedTokenDelta>,
    pub next_offset: u64,
    pub size: u64,
    pub mtime_ms: i64,
    pub eof: bool,
    pub head_hash: String,
    pub parser_version: u32,
    pub skipped_oversize_lines: u32,
}
