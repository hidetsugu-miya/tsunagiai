pub mod agy_log;
pub mod claude_log;
pub mod ingest;
pub mod live;
pub mod mask;
pub mod model;
pub mod store;

pub const PARSER_VERSION: u32 = 1;
pub const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;
pub const SUMMARY_MAX_CHARS: usize = 200;
pub const PROMPT_MAX_CHARS: usize = 1000;
pub const RETENTION_DAYS: i64 = 90;

#[cfg(test)]
pub(crate) const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");
