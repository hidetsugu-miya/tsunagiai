use std::{fmt, time::Duration};

#[derive(Debug)]
pub struct ApiError {
    pub status: Option<u16>,
    pub rate_limited: bool,
    pub message: String,
}

impl ApiError {
    /// A failure Todoist (or another API) answered with `status`.
    pub fn with_status(status: u16, message: String) -> Self {
        Self {
            status: Some(status),
            rate_limited: false,
            message,
        }
    }

    /// A failure after which `SyncState` leaves the account alone for a while, as after a rate limit (an iCloud server that cannot be reached, M-13).
    pub fn throttled(message: String) -> Self {
        Self {
            status: None,
            rate_limited: true,
            message,
        }
    }
}

impl From<String> for ApiError {
    fn from(message: String) -> Self {
        Self {
            status: None,
            rate_limited: false,
            message,
        }
    }
}

impl From<&str> for ApiError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl From<ApiError> for String {
    fn from(e: ApiError) -> Self {
        e.message
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

/// Logs a failed command on stderr and returns the message for the UI. Tokens and mail bodies never reach it.
pub fn log_failure(command: &str, account: &str, e: impl Into<ApiError>) -> String {
    let e = e.into();
    let status = e.status.map_or("-".to_owned(), |s| s.to_string());
    eprintln!(
        "tsunagiai: {command} account={account} status={status} error={}",
        e.message
    );
    e.message
}

/// How often an interactive command sends a rate-limited request again.
pub const MAX_RETRIES: usize = 2;
/// Upper bound of one wait, in step with the client's own 30 s timeout.
pub const MAX_RETRY_WAIT: Duration = Duration::from_secs(30);

/// Wait before retry number `attempt` (from 0): the server's `Retry-After`, else 1 s, then 2 s.
pub fn retry_wait(attempt: usize, retry_after: Option<Duration>) -> Duration {
    retry_after
        .unwrap_or(Duration::from_secs(1 << attempt))
        .min(MAX_RETRY_WAIT)
}

// shortcut: only the delta-seconds form; the HTTP-date form falls back to the fixed waits.
pub fn parse_retry_after(value: &str) -> Option<Duration> {
    value.trim().parse().ok().map(Duration::from_secs)
}
