//! A-66, A-28: the lines that the features of the Orca bots write to the app's log, as `bot:{op}` (`chat` for the Home Chat, `mcp` for `bot_send` and `bot_read`).
//! A line names the bot by the first 8 characters of its id (the whole id is a UUID, which the log would mask) and the place (`local` or the environment's name), and never holds what a chat says: no message, no answer to a question and no chosen value.

use std::path::{Path, PathBuf};

use crate::{
    app_log::{self, LogLevel},
    orca_link::{log_text, reason_of, LinkError},
};

const SHORT_ID: usize = 8;
const LOCAL: &str = "local";

pub fn short_id(id: &str) -> String {
    id.chars().take(SHORT_ID).collect()
}

pub fn place(environment: Option<&str>) -> &str {
    environment.unwrap_or(LOCAL)
}

/// `what` says what happened, with no chat text in it; `reason` follows after a colon when there is one.
pub fn line(what: &str, bot: &str, environment: Option<&str>, reason: Option<&str>) -> String {
    let head = format!("{what} bot={} place={}", short_id(bot), place(environment));
    match reason.map(str::trim) {
        Some(reason) if !reason.is_empty() => format!("{head}: {reason}"),
        _ => head,
    }
}

/// A failed write is ignored: the log never changes what the owner's operation does.
pub fn write(config: &Path, level: LogLevel, op: &str, text: &str) {
    let _ = app_log::write(config, level, &format!("bot:{op}"), text);
}

/// What failed, as the screen is told and as the log keeps it. Orca's own message is only in `log`.
#[derive(Debug, Clone, PartialEq)]
pub struct Fault {
    pub shown: String,
    pub log: String,
}

impl Fault {
    /// `method` is the call of Orca that failed.
    pub fn call(method: &str, error: LinkError) -> Self {
        let log = format!("{method}: {}", log_text(&error));
        Self {
            shown: reason_of(error),
            log,
        }
    }
}

impl From<String> for Fault {
    fn from(shown: String) -> Self {
        Self {
            log: shown.clone(),
            shown,
        }
    }
}

/// The bot a line is about. `config` is none when the app's config folder is not known, and nothing is written then.
#[derive(Debug, Clone)]
pub struct Subject {
    config: Option<PathBuf>,
    bot: String,
    environment: Option<String>,
}

impl Subject {
    pub fn new(config: Option<PathBuf>, bot: &str, environment: Option<&str>) -> Self {
        Self {
            config,
            bot: bot.to_owned(),
            environment: environment.map(str::to_owned),
        }
    }

    pub fn of_app(app: &tauri::AppHandle, bot: &str, environment: Option<&str>) -> Self {
        Self::new(crate::auth::config_dir(app).ok(), bot, environment)
    }

    fn put(&self, level: LogLevel, op: &str, what: &str, reason: Option<&str>) {
        if let Some(config) = &self.config {
            let text = line(what, &self.bot, self.environment.as_deref(), reason);
            write(config, level, op, &text);
        }
    }

    pub fn info(&self, op: &str, what: &str) {
        self.put(LogLevel::Info, op, what, None);
    }

    pub fn warn(&self, op: &str, what: &str, reason: &str) {
        self.put(LogLevel::Warn, op, what, Some(reason));
    }

    pub fn error(&self, op: &str, what: &str, reason: &str) {
        self.put(LogLevel::Error, op, what, Some(reason));
    }

    /// Logs the failure and gives back what the screen is told.
    pub fn failed(&self, op: &str, what: &str, fault: Fault) -> String {
        self.error(op, what, &fault.log);
        fault.shown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bot_is_named_by_the_first_eight_characters_of_its_id() {
        assert_eq!(short_id("0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa"), "0f3a9c1e");
        assert_eq!(short_id("b1"), "b1");
        assert_eq!(short_id("あいうえおかきくけこ"), "あいうえおかきく");
    }

    #[test]
    fn this_mac_is_local_and_a_saved_environment_is_its_name() {
        assert_eq!(place(None), "local");
        assert_eq!(place(Some("pc-a")), "pc-a");
    }

    #[test]
    fn a_line_names_what_happened_the_short_id_and_the_place() {
        assert_eq!(
            line(
                "chat opened",
                "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa",
                None,
                None
            ),
            "chat opened bot=0f3a9c1e place=local"
        );
        assert_eq!(
            line("send failed", "b1", Some("pc-a"), Some("runtime_error: x")),
            "send failed bot=b1 place=pc-a: runtime_error: x"
        );
    }

    #[test]
    fn a_blank_reason_leaves_the_colon_out() {
        assert_eq!(
            line("send failed", "b1", None, Some("  ")),
            "send failed bot=b1 place=local"
        );
    }

    #[test]
    fn a_bot_is_never_named_by_its_whole_id_which_the_log_would_mask() {
        let id = "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa";
        let text = line("chat opened", id, None, None);
        assert!(!text.contains(id));
        assert_eq!(app_log::clean_text(&text, 500), text);
    }

    #[test]
    fn a_refusal_keeps_orcas_message_for_the_log_and_shows_only_its_code() {
        let error = crate::orca_link::result_of(&serde_json::json!({"ok": false, "error": {
            "code": "runtime_error", "message": "structured_agent_session_unsupported"}}))
        .unwrap_err();
        let fault = Fault::call("agentSession.hold", error);
        assert_eq!(fault.shown, "Orca がエラーを返しました（runtime_error）");
        assert_eq!(
            fault.log,
            "agentSession.hold: Orca がエラーを返しました（runtime_error）: structured_agent_session_unsupported"
        );
    }

    #[test]
    fn a_failure_of_the_app_itself_is_told_and_logged_in_the_same_words() {
        let fault = Fault::from("この会話は開いていません".to_owned());
        assert_eq!(
            (fault.shown.as_str(), fault.log.as_str()),
            ("この会話は開いていません", "この会話は開いていません")
        );
    }

    #[test]
    fn a_subject_without_a_config_folder_writes_nothing_and_still_gives_the_shown_text() {
        let subject = Subject::new(None, "b1", None);
        subject.info("chat", "opened");
        let shown = subject.failed("chat", "send failed", Fault::from("x".to_owned()));
        assert_eq!(shown, "x");
    }

    #[test]
    fn a_subject_writes_its_lines_to_the_log_of_the_op() {
        let config = std::env::temp_dir().join(format!("tsunagiai-botlog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&config);
        let subject = Subject::new(
            Some(config.clone()),
            "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa",
            Some("pc-a"),
        );
        subject.info("chat", "chat opened");
        subject.error("mcp", "bot_send failed", "x");
        let mut lines: Vec<_> = app_log::read(&config)
            .unwrap()
            .into_iter()
            .map(|e| (e.level, e.source, e.message))
            .collect();
        lines.sort_by(|a, b| a.1.cmp(&b.1));
        assert_eq!(
            lines,
            vec![
                (
                    LogLevel::Info,
                    "bot:chat".to_owned(),
                    "chat opened bot=0f3a9c1e place=pc-a".to_owned()
                ),
                (
                    LogLevel::Error,
                    "bot:mcp".to_owned(),
                    "bot_send failed bot=0f3a9c1e place=pc-a: x".to_owned()
                ),
            ]
        );
        let _ = std::fs::remove_dir_all(&config);
    }
}
