pub mod sentry;
pub mod slack;
mod slack_blocks;
mod slack_emoji;
mod slack_markdown;
mod slack_mrkdwn;

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");
