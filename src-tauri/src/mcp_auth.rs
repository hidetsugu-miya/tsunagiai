//! A-54: Browser OAuth authentication for Claude Code MCP servers via `tsunagiai-mcp`.
//!
//! Never accepts an arbitrary URL from a caller. Instead, `tsunagiai-mcp` itself spawns
//! `claude [--plugin-dir ~/.local/share/tsunagiai/plugins] mcp login --no-browser <server>`
//! inside a pseudo-terminal, extracts and validates the `https://` authorization URL whose
//! `redirect_uri` points to `http://localhost:<port>/...` or `http://127.0.0.1:<port>/...`,
//! and asks the app to open it in the default browser:
//! - On this Mac (local): `screen-bridge.sock` (`Request::OpenAuthUrl`) opens the browser;
//!   the redirect hits `claude`'s own loopback listener directly.
//! - On a saved environment (remote PC): `push.sock` (`mcp.auth_browser`) asks the Mac app to
//!   bind `localhost:<port>` temporarily, open the browser, capture the redirect URL and return
//!   it in the push response; the remote `tsunagiai-mcp` writes that URL back to the PTY prompt.

use std::{
    io::{Read, Write},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::Url;

use crate::{
    claude_code,
    formation_server::{self, PushRequest},
    plugins,
    screen_bridge::{self, Request as ScreenRequest},
};

/// Push method sent from a saved environment's `tsunagiai-mcp` to the Mac app.
pub const PUSH_METHOD: &str = "mcp.auth_browser";

/// Maximum wait for the owner to complete browser OAuth authorization.
pub const AUTH_TIMEOUT: Duration = Duration::from_secs(300);

/// Maximum wait for `claude mcp login --no-browser` to emit the authorization URL.
const URL_WAIT_TIMEOUT: Duration = Duration::from_secs(30);

/// Maximum wait for `claude mcp login` to exchange the token and exit after the redirect URL is written.
const FINISH_WAIT_TIMEOUT: Duration = Duration::from_secs(30);

/// Maximum wait for reading HTTP request headers on the temporary callback listener.
const CALLBACK_READ_TIMEOUT: Duration = Duration::from_secs(5);

const MAX_SERVER_NAME: usize = 128;
const MAX_URL_LEN: usize = 4096;
const MAX_PTY_OUTPUT: usize = 64 * 1024;
const MAX_ERROR_OUTPUT_CHARS: usize = 400;
const MAX_HTTP_HEADERS_BYTES: u64 = 16 * 1024;
const MAX_HTTP_HEADER_LINES: usize = 64;

const CALLBACK_OK_HTML: &str = "<!doctype html><html lang=\"ja\"><head><meta charset=\"utf-8\"><title>つなぎAI</title></head><body style=\"font-family:-apple-system,sans-serif;padding:32px;text-align:center\"><h2>認証情報を受け取りました</h2><p>このタブを閉じて、つなぎAIへ戻ってください。</p></body></html>";

/// A validated OAuth authorization URL emitted by `claude mcp login --no-browser`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidatedAuthUrl {
    pub url: String,
    pub callback_host: String,
    pub callback_port: u16,
    pub callback_path: String,
    pub expected_state: Option<String>,
}

/// Checks an MCP server name passed to `mcp_auth`: non-empty, no leading `-`, no control characters, at most 128 characters.
pub fn validate_server_name(server: &str) -> Result<&str, String> {
    let trimmed = server.trim();
    if trimmed.is_empty() {
        return Err("MCP サーバー名を指定してください".to_owned());
    }
    if trimmed != server {
        return Err("MCP サーバー名の前後に空白は入れられません".to_owned());
    }
    if server.starts_with('-') {
        return Err("MCP サーバー名は - で始められません".to_owned());
    }
    if server.chars().any(char::is_control) {
        return Err("MCP サーバー名に制御文字は使えません".to_owned());
    }
    if server.chars().count() > MAX_SERVER_NAME {
        return Err(format!("MCP サーバー名は {MAX_SERVER_NAME} 文字までです"));
    }
    Ok(server)
}

/// Validates an OAuth authorization URL: `https://` only, no userinfo, and a single `redirect_uri`
/// pointing to `http://localhost:<port>/<path>` or `http://127.0.0.1:<port>/<path>` with port >= 1024.
pub fn validate_auth_url(raw: &str) -> Result<ValidatedAuthUrl, String> {
    if raw.is_empty() || raw.len() > MAX_URL_LEN || raw.chars().any(char::is_control) {
        return Err("認可 URL の形式が正しくありません".to_owned());
    }
    let parsed = Url::parse(raw).map_err(|_| "認可 URL を解釈できません".to_owned())?;
    if parsed.scheme() != "https" {
        return Err("認可 URL は https のみ開けます".to_owned());
    }
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("認可 URL のホスト情報が正しくありません".to_owned());
    }

    let mut redirect_uris = parsed
        .query_pairs()
        .filter(|(k, _)| k == "redirect_uri")
        .map(|(_, v)| v.into_owned());
    let Some(redirect_raw) = redirect_uris.next() else {
        return Err("認可 URL に redirect_uri がありません".to_owned());
    };
    if redirect_uris.next().is_some() {
        return Err("認可 URL に redirect_uri が複数あります".to_owned());
    }

    let mut states = parsed
        .query_pairs()
        .filter(|(k, _)| k == "state")
        .map(|(_, v)| v.into_owned());
    let expected_state = states.next();
    if states.next().is_some() {
        return Err("認可 URL に state が複数あります".to_owned());
    }

    let redirect =
        Url::parse(&redirect_raw).map_err(|_| "redirect_uri を解釈できません".to_owned())?;
    if redirect.scheme() != "http" {
        return Err("redirect_uri は http のローカルコールバックのみ許可されます".to_owned());
    }
    if !redirect.username().is_empty() || redirect.password().is_some() {
        return Err("redirect_uri に認証情報は含められません".to_owned());
    }
    let callback_host = match redirect.host_str() {
        Some("localhost") => "localhost".to_owned(),
        Some("127.0.0.1") => "127.0.0.1".to_owned(),
        _ => {
            return Err("redirect_uri は localhost または 127.0.0.1 のみ許可されます".to_owned());
        }
    };
    let Some(callback_port) = redirect.port().filter(|&p| p >= 1024) else {
        return Err("redirect_uri のポート番号が不正です".to_owned());
    };
    let callback_path = redirect.path().to_owned();
    if !callback_path.starts_with('/') {
        return Err("redirect_uri のパスが不正です".to_owned());
    }

    Ok(ValidatedAuthUrl {
        url: parsed.as_str().to_owned(),
        callback_host,
        callback_port,
        callback_path,
        expected_state,
    })
}

/// Strips ANSI CSI / OSC escape sequences from PTY output.
pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            Some('[') => {
                chars.next();
                for ch in chars.by_ref() {
                    if ('@'..='~').contains(&ch) {
                        break;
                    }
                }
            }
            Some(']') => {
                chars.next();
                while let Some(ch) = chars.next() {
                    if ch == '\x07' {
                        break;
                    }
                    if ch == '\x1b' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out
}

/// Extracts the first valid OAuth authorization URL from PTY output.
/// When `include_trailing` is `false` (streaming while the process is still running), only lines
/// terminated by `\n` or `\r` are inspected so a URL split across PTY read boundaries is never
/// extracted prematurely.
pub fn extract_auth_url(output: &str, include_trailing: bool) -> Option<ValidatedAuthUrl> {
    let scope = if include_trailing {
        output
    } else {
        let last_break = output.rfind(['\n', '\r'])?;
        &output[..=last_break]
    };
    let clean = strip_ansi(scope);
    for token in clean.split_whitespace() {
        let candidate = token.trim_matches(|c| matches!(c, '"' | '\'' | '<' | '>' | '(' | ')'));
        if candidate.starts_with("https://") && candidate.contains("redirect_uri=") {
            if let Ok(validated) = validate_auth_url(candidate) {
                return Some(validated);
            }
        }
    }
    None
}

/// Builds the arguments for `claude`: includes `--plugin-dir <dir>` when the plugins folder exists.
pub fn claude_login_args(plugins_dir: Option<&Path>, server: &str) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(dir) = plugins_dir {
        args.push("--plugin-dir".to_owned());
        args.push(dir.to_string_lossy().into_owned());
    }
    args.push("mcp".to_owned());
    args.push("login".to_owned());
    args.push("--no-browser".to_owned());
    args.push(server.to_owned());
    args
}

/// Builds the push request sent by a remote PC's `tsunagiai-mcp` to the Mac app.
pub fn auth_push(url: &str) -> Result<PushRequest, String> {
    let validated = validate_auth_url(url)?;
    Ok(PushRequest {
        method: PUSH_METHOD.to_owned(),
        params: serde_json::json!({ "url": validated.url }),
    })
}

/// Parses and re-validates an incoming `mcp.auth_browser` push on the Mac app.
/// Returns `None` for any other push method.
pub fn parse_auth_push(request: &PushRequest) -> Option<Result<ValidatedAuthUrl, String>> {
    if request.method != PUSH_METHOD {
        return None;
    }
    let Some(url) = request.params.get("url").and_then(Value::as_str) else {
        return Some(Err("認可 URL が含まれていません".to_owned()));
    };
    Some(validate_auth_url(url))
}

/// Validates a callback URL returned from the Mac app against the expected loopback host, port,
/// path, and (when present in the authorization URL) OAuth `state`.
pub fn validate_callback_url(raw: &str, expected: &ValidatedAuthUrl) -> Result<String, String> {
    if raw.is_empty() || raw.len() > MAX_URL_LEN || raw.chars().any(char::is_control) {
        return Err("コールバック URL の形式が正しくありません".to_owned());
    }
    let parsed = Url::parse(raw).map_err(|_| "コールバック URL を解釈できません".to_owned())?;
    if parsed.scheme() != "http" {
        return Err("コールバック URL のスキームが不正です".to_owned());
    }
    if parsed.host_str() != Some(expected.callback_host.as_str())
        || parsed.port() != Some(expected.callback_port)
        || parsed.path() != expected.callback_path
    {
        return Err("コールバック URL が認可リクエストと一致しません".to_owned());
    }
    let has_param = parsed
        .query_pairs()
        .any(|(k, _)| k == "code" || k == "error");
    if !has_param {
        return Err("コールバック URL に認可結果が含まれていません".to_owned());
    }
    if let Some(expected_state) = &expected.expected_state {
        let mut states = parsed
            .query_pairs()
            .filter(|(k, _)| k == "state")
            .map(|(_, v)| v.into_owned());
        let actual_state = states.next();
        if actual_state.as_deref() != Some(expected_state.as_str()) || states.next().is_some() {
            return Err("コールバック URL の state が一致しません".to_owned());
        }
    }
    Ok(raw.to_owned())
}

/// Extracts and validates the `callbackUrl` field from a push response.
pub fn parse_callback_result(
    value: Option<Value>,
    expected: &ValidatedAuthUrl,
) -> Result<String, String> {
    let raw = value
        .as_ref()
        .and_then(|v| v.get("callbackUrl"))
        .and_then(Value::as_str)
        .ok_or_else(|| "つなぎAIからコールバック URL が返りませんでした".to_owned())?;
    validate_callback_url(raw, expected)
}

/// Checks that the HTTP `Host` header matches the expected loopback host and port (DNS rebinding guard).
pub fn is_allowed_callback_host(host_header: &str, expected: &ValidatedAuthUrl) -> bool {
    let host = host_header.trim();
    let port = expected.callback_port;
    let ipv4 = format!("127.0.0.1:{port}");
    if expected.callback_host == "127.0.0.1" {
        return host == ipv4;
    }
    let localhost = format!("localhost:{port}");
    let ipv6 = format!("[::1]:{port}");
    host.eq_ignore_ascii_case(&localhost) || host == ipv4 || host == ipv6
}

/// Parses an HTTP request line (`GET /callback?code=... HTTP/1.1`) into the full callback URL.
/// Returns `None` for unrelated paths (e.g. `/favicon.ico`) or non-GET requests.
pub fn parse_callback_request(request_line: &str, expected: &ValidatedAuthUrl) -> Option<String> {
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    let version = parts.next()?;
    if method != "GET" || !version.starts_with("HTTP/") || !target.starts_with('/') {
        return None;
    }
    let full = format!(
        "http://{}:{}{}",
        expected.callback_host, expected.callback_port, target
    );
    validate_callback_url(&full, expected).ok()
}

/// Temporary loopback listener bound on the Mac app while waiting for the browser's OAuth redirect.
pub struct CallbackListener {
    v4: TcpListener,
    v6: Option<TcpListener>,
}

impl CallbackListener {
    /// Binds `127.0.0.1:<port>` (required) and `[::1]:<port>` (best-effort, for browsers resolving
    /// `localhost` to IPv6).
    pub async fn bind(port: u16) -> Result<Self, String> {
        let v4_addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let v4 = TcpListener::bind(v4_addr).await.map_err(|e| {
            format!("コールバック待受ポート 127.0.0.1:{port} を開けません（他のプロセスが使用中の可能性があります）: {e}")
        })?;
        let v6_addr = SocketAddr::from((Ipv6Addr::LOCALHOST, port));
        let v6 = TcpListener::bind(v6_addr).await.ok();
        Ok(Self { v4, v6 })
    }

    async fn accept_one(&self) -> Result<TcpStream, String> {
        match &self.v6 {
            Some(v6) => tokio::select! {
                res = self.v4.accept() => res.map(|(s, _)| s).map_err(|e| e.to_string()),
                res = v6.accept() => res.map(|(s, _)| s).map_err(|e| e.to_string()),
            },
            None => self
                .v4
                .accept()
                .await
                .map(|(s, _)| s)
                .map_err(|e| e.to_string()),
        }
    }

    /// Waits up to `limit` for a matching OAuth callback request, responds with a short completion page,
    /// and returns the full callback URL.
    pub async fn wait(
        self,
        expected: &ValidatedAuthUrl,
        limit: Duration,
    ) -> Result<String, String> {
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            let Some(remaining) = deadline.checked_duration_since(tokio::time::Instant::now())
            else {
                return Err("ブラウザでの認証が時間内に完了しませんでした".to_owned());
            };
            let stream = match timeout(remaining, self.accept_one()).await {
                Ok(Ok(stream)) => stream,
                Ok(Err(e)) => return Err(format!("コールバック待受でエラーが起きました: {e}")),
                Err(_) => return Err("ブラウザでの認証が時間内に完了しませんでした".to_owned()),
            };
            if let Some(url) = handle_callback_connection(stream, expected).await {
                return Ok(url);
            }
        }
    }
}

async fn handle_callback_connection(
    mut stream: TcpStream,
    expected: &ValidatedAuthUrl,
) -> Option<String> {
    let read_headers = async {
        let mut reader = BufReader::new((&mut stream).take(MAX_HTTP_HEADERS_BYTES));
        let mut request_line = String::new();
        if reader.read_line(&mut request_line).await.ok()? == 0 {
            return None;
        }
        let mut host_value: Option<String> = None;
        let mut host_count = 0usize;
        for _ in 0..MAX_HTTP_HEADER_LINES {
            let mut header = String::new();
            let n = reader.read_line(&mut header).await.ok()?;
            if n == 0 || header == "\r\n" || header == "\n" {
                break;
            }
            if let Some((name, value)) = header.split_once(':') {
                if name.trim().eq_ignore_ascii_case("host") {
                    host_count += 1;
                    host_value = Some(value.trim().to_owned());
                }
            }
        }
        Some((request_line, host_value, host_count))
    };

    let Ok(Some((request_line, host_value, host_count))) =
        timeout(CALLBACK_READ_TIMEOUT, read_headers).await
    else {
        return None;
    };

    let host_ok = host_count == 1
        && host_value
            .as_deref()
            .is_some_and(|h| is_allowed_callback_host(h, expected));
    if !host_ok {
        let _ = stream
            .write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await;
        let _ = stream.shutdown().await;
        return None;
    }

    if let Some(url) = parse_callback_request(&request_line, expected) {
        let body = CALLBACK_OK_HTML.as_bytes();
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.write_all(body).await;
        let _ = stream.shutdown().await;
        return Some(url);
    }
    let _ = stream
        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        .await;
    let _ = stream.shutdown().await;
    None
}

/// Redacts query strings from `http://` and `https://` URLs so OAuth codes, states or tokens
/// echoed in PTY output never leak into error messages.
fn redact_url_queries(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest
        .find("http://")
        .into_iter()
        .chain(rest.find("https://"))
        .min()
    {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let token_end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')'))
            .unwrap_or(after.len());
        let token = &after[..token_end];
        if let Some(q) = token.find('?') {
            out.push_str(&token[..q]);
            out.push_str("?<redacted>");
        } else {
            out.push_str(token);
        }
        rest = &after[token_end..];
    }
    out.push_str(rest);
    out
}

fn format_pty_error(output: &str, fallback: &str) -> String {
    let clean = redact_url_queries(&strip_ansi(output));
    let collapsed: Vec<&str> = clean
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if collapsed.is_empty() {
        return fallback.to_owned();
    }
    let joined = collapsed.join(" / ");
    let truncated: String = joined.chars().take(MAX_ERROR_OUTPUT_CHARS).collect();
    format!("{fallback}: {truncated}")
}

struct LoginSession {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    writer: Box<dyn Write + Send>,
    rx: mpsc::Receiver<Vec<u8>>,
    output: String,
    finished: Arc<AtomicBool>,
}

impl LoginSession {
    fn spawn(server: &str) -> Result<Self, String> {
        let claude = claude_code::claude_path()?;
        let plugins_dir = plugins::plugins_dir().ok().filter(|d| d.is_dir());
        let args = claude_login_args(plugins_dir.as_deref(), server);

        let pty = native_pty_system();
        let pair = pty
            .openpty(PtySize {
                rows: 24,
                cols: 2048,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("疑似端末を開けません: {e}"))?;

        let mut cmd = CommandBuilder::new(&claude);
        for arg in &args {
            cmd.arg(arg);
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("claude mcp login を起動できません: {e}"))?;
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("疑似端末の出力を読めません: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("疑似端末へ書き込めません: {e}"))?;

        let (tx, rx) = mpsc::channel();
        let finished = Arc::new(AtomicBool::new(false));
        let finished_flag = Arc::clone(&finished);
        std::thread::spawn(move || {
            let _master = pair.master;
            let mut buf = [0u8; 4096];
            let mut sent = 0usize;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if sent < MAX_PTY_OUTPUT {
                            let take = n.min(MAX_PTY_OUTPUT - sent);
                            sent += take;
                            if tx.send(buf[..take].to_vec()).is_err() {
                                break;
                            }
                        }
                    }
                }
            }
            finished_flag.store(true, Ordering::Release);
        });

        Ok(Self {
            child,
            writer,
            rx,
            output: String::new(),
            finished,
        })
    }

    fn append_chunk(&mut self, chunk: &[u8]) {
        if self.output.len() >= MAX_PTY_OUTPUT {
            return;
        }
        let text = String::from_utf8_lossy(chunk);
        let remaining = MAX_PTY_OUTPUT - self.output.len();
        if text.len() <= remaining {
            self.output.push_str(&text);
        } else {
            let mut end = remaining;
            while end > 0 && !text.is_char_boundary(end) {
                end -= 1;
            }
            self.output.push_str(&text[..end]);
        }
    }

    fn wait_for_auth_url(&mut self, limit: Duration) -> Result<ValidatedAuthUrl, String> {
        let deadline = Instant::now() + limit;
        loop {
            if let Ok(Some(status)) = self.child.try_wait() {
                while let Ok(chunk) = self.rx.recv_timeout(Duration::from_millis(50)) {
                    self.append_chunk(&chunk);
                }
                if let Some(url) = extract_auth_url(&self.output, true) {
                    return Ok(url);
                }
                if status.success() {
                    return Err(format_pty_error(
                        &self.output,
                        "認可 URL を取得する前にプロセスが終了しました",
                    ));
                }
                return Err(format_pty_error(
                    &self.output,
                    "MCP 認証を開始できませんでした",
                ));
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err(format_pty_error(
                    &self.output,
                    "認可 URL の取得が時間切れになりました",
                ));
            };
            match self
                .rx
                .recv_timeout(remaining.min(Duration::from_millis(200)))
            {
                Ok(chunk) => {
                    self.append_chunk(&chunk);
                    if let Some(url) = extract_auth_url(&self.output, false) {
                        return Ok(url);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if let Some(url) = extract_auth_url(&self.output, true) {
                        return Ok(url);
                    }
                    return Err(format_pty_error(
                        &self.output,
                        "認可 URL を取得できませんでした",
                    ));
                }
            }
        }
    }

    fn write_callback_url(&mut self, callback_url: &str) -> Result<(), String> {
        self.writer
            .write_all(callback_url.as_bytes())
            .and_then(|()| self.writer.write_all(b"\r\n"))
            .and_then(|()| self.writer.flush())
            .map_err(|e| format!("コールバック URL を渡せませんでした: {e}"))
    }

    fn wait_for_exit(&mut self, limit: Duration) -> Result<(), String> {
        let deadline = Instant::now() + limit;
        loop {
            while let Ok(chunk) = self.rx.try_recv() {
                self.append_chunk(&chunk);
            }
            if let Ok(Some(status)) = self.child.try_wait() {
                while let Ok(chunk) = self.rx.recv_timeout(Duration::from_millis(50)) {
                    self.append_chunk(&chunk);
                }
                if status.success() {
                    return Ok(());
                }
                return Err(format_pty_error(&self.output, "MCP 認証に失敗しました"));
            }
            let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                return Err("MCP 認証が時間内に完了しませんでした".to_owned());
            };
            match self
                .rx
                .recv_timeout(remaining.min(Duration::from_millis(200)))
            {
                Ok(chunk) => self.append_chunk(&chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if self.finished.load(Ordering::Acquire) {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                }
            }
        }
    }
}

impl Drop for LoginSession {
    fn drop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// Runs MCP browser authentication on this Mac (local): opens the authorization URL via
/// `screen-bridge.sock` and waits for `claude mcp login` to receive the loopback callback and exit.
pub async fn run_local(dir: &Path, server: &str) -> Result<String, String> {
    let server = validate_server_name(server)?.to_owned();
    let (mut session, validated) = tokio::task::spawn_blocking({
        let server = server.clone();
        move || {
            let mut session = LoginSession::spawn(&server)?;
            let validated = session.wait_for_auth_url(URL_WAIT_TIMEOUT)?;
            Ok::<_, String>((session, validated))
        }
    })
    .await
    .map_err(|e| format!("認証処理が中断されました: {e}"))??;

    screen_bridge::request_app(
        dir,
        &ScreenRequest::OpenAuthUrl {
            url: validated.url.clone(),
        },
    )
    .await?;

    tokio::task::spawn_blocking(move || session.wait_for_exit(AUTH_TIMEOUT))
        .await
        .map_err(|e| format!("認証処理が中断されました: {e}"))??;

    Ok(format!("{server} の認証が完了しました"))
}

/// Runs MCP browser authentication on a saved environment (remote PC): pushes the authorization URL
/// to the Mac app via `push.sock`, receives the callback URL from the Mac app's temporary listener,
/// writes it back into the PTY prompt and waits for `claude mcp login` to complete.
/// Never falls back to a local socket.
pub async fn run_remote(dir: &Path, server: &str) -> Result<String, String> {
    let server = validate_server_name(server)?.to_owned();
    let (mut session, validated) = tokio::task::spawn_blocking({
        let server = server.clone();
        move || {
            let mut session = LoginSession::spawn(&server)?;
            let validated = session.wait_for_auth_url(URL_WAIT_TIMEOUT)?;
            Ok::<_, String>((session, validated))
        }
    })
    .await
    .map_err(|e| format!("認証処理が中断されました: {e}"))??;

    let push = auth_push(&validated.url)?;
    let answer = formation_server::push_to_daemon_result(dir, &push)
        .await
        .map_err(|e| format!("つなぎAIにブラウザ認証を頼めませんでした: {e}"))?;
    let callback_url = parse_callback_result(answer, &validated)?;

    tokio::task::spawn_blocking(move || {
        session.write_callback_url(&callback_url)?;
        session.wait_for_exit(FINISH_WAIT_TIMEOUT)
    })
    .await
    .map_err(|e| format!("認証処理が中断されました: {e}"))??;

    Ok(format!("{server} の認証が完了しました"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const SAMPLE_URL: &str = "https://example.com/oauth/mcp?response_type=code&client_id=abc&redirect_uri=http%3A%2F%2Flocalhost%3A59138%2Fcallback&state=xyz";

    #[test]
    fn validate_server_name_accepts_normal_and_spaced_names() {
        assert_eq!(
            validate_server_name("plugin:acme:figma").unwrap(),
            "plugin:acme:figma"
        );
        assert_eq!(validate_server_name("atlassian").unwrap(), "atlassian");
        assert_eq!(
            validate_server_name("claude.ai Slack").unwrap(),
            "claude.ai Slack"
        );
    }

    #[test]
    fn validate_server_name_rejects_invalid_inputs() {
        assert!(validate_server_name("").is_err());
        assert!(validate_server_name("   ").is_err());
        assert!(validate_server_name(" atlassian").is_err());
        assert!(validate_server_name("-flag").is_err());
        assert!(validate_server_name("--no-browser").is_err());
        assert!(validate_server_name("a\nb").is_err());
        assert!(validate_server_name(&"a".repeat(MAX_SERVER_NAME + 1)).is_err());
    }

    #[test]
    fn validate_auth_url_accepts_valid_https_with_loopback_redirect() {
        let v = validate_auth_url(SAMPLE_URL).unwrap();
        assert_eq!(v.url, SAMPLE_URL);
        assert_eq!(v.callback_host, "localhost");
        assert_eq!(v.callback_port, 59138);
        assert_eq!(v.callback_path, "/callback");
        assert_eq!(v.expected_state.as_deref(), Some("xyz"));

        let ipv4 =
            "https://auth.example.com/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A8080%2Fcb";
        let v2 = validate_auth_url(ipv4).unwrap();
        assert_eq!(v2.callback_host, "127.0.0.1");
        assert_eq!(v2.callback_port, 8080);
        assert_eq!(v2.callback_path, "/cb");
        assert_eq!(v2.expected_state, None);
    }

    #[test]
    fn validate_auth_url_rejects_unsafe_urls() {
        assert!(validate_auth_url(
            "http://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcb"
        )
        .is_err());
        assert!(validate_auth_url("file:///etc/passwd").is_err());
        assert!(validate_auth_url(
            "https://user@example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcb"
        )
        .is_err());
        assert!(validate_auth_url("https://example.com/oauth?client_id=abc").is_err());
        assert!(validate_auth_url("https://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcb&redirect_uri=http%3A%2F%2Flocalhost%3A8081%2Fcb").is_err());
        assert!(validate_auth_url("https://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcb&state=a&state=b").is_err());
        assert!(validate_auth_url(
            "https://example.com/oauth?redirect_uri=https%3A%2F%2Fevil.example%2Fcb"
        )
        .is_err());
        assert!(validate_auth_url(
            "https://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A80%2Fcb"
        )
        .is_err());
        assert!(validate_auth_url(&format!("{SAMPLE_URL}\n")).is_err());
    }

    #[test]
    fn extract_auth_url_waits_for_line_break_while_streaming() {
        // Split right after redirect_uri before `&state=xyz` arrives: must not extract prematurely.
        let partial = "Visit this URL to authorize:\r\n  https://example.com/oauth/mcp?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A59138%2Fcallback";
        assert!(extract_auth_url(partial, false).is_none());

        // Once terminated by newline, extraction succeeds with the complete URL including state.
        let complete = format!(
            "\x1b[1mStarting authentication…\x1b[0m\r\nVisit this URL to authorize:\r\n  \x1b[4m{SAMPLE_URL}\x1b[0m\r\n"
        );
        let found = extract_auth_url(&complete, false).unwrap();
        assert_eq!(found.url, SAMPLE_URL);
        assert_eq!(found.callback_port, 59138);
        assert_eq!(found.expected_state.as_deref(), Some("xyz"));

        // After EOF (`include_trailing = true`), an unterminated trailing line is also accepted.
        assert!(extract_auth_url(partial, true).is_some());
    }

    #[test]
    fn parse_callback_request_checks_path_and_state() {
        let expected = validate_auth_url(SAMPLE_URL).unwrap();
        assert_eq!(
            parse_callback_request(
                "GET /callback?code=abc123&state=xyz HTTP/1.1\r\n",
                &expected
            ),
            Some("http://localhost:59138/callback?code=abc123&state=xyz".to_owned())
        );
        assert_eq!(
            parse_callback_request(
                "GET /callback?error=access_denied&state=xyz HTTP/1.1\r\n",
                &expected
            ),
            Some("http://localhost:59138/callback?error=access_denied&state=xyz".to_owned())
        );
        // Mismatched or missing state must be rejected.
        assert_eq!(
            parse_callback_request(
                "GET /callback?code=abc123&state=wrong HTTP/1.1\r\n",
                &expected
            ),
            None
        );
        assert_eq!(
            parse_callback_request("GET /callback?error=access_denied HTTP/1.1\r\n", &expected),
            None
        );
        assert_eq!(
            parse_callback_request("GET /favicon.ico HTTP/1.1\r\n", &expected),
            None
        );
        assert_eq!(
            parse_callback_request("GET /callback HTTP/1.1\r\n", &expected),
            None
        );
        assert_eq!(
            parse_callback_request("POST /callback?code=abc&state=xyz HTTP/1.1\r\n", &expected),
            None
        );
    }

    #[test]
    fn format_pty_error_redacts_oauth_query_parameters() {
        let output = "Or paste the redirect URL here: http://localhost:59138/callback?code=secret_code_123&state=xyz\r\nError: token exchange failed\r\n";
        let msg = format_pty_error(output, "MCP 認証に失敗しました");
        assert!(!msg.contains("secret_code_123"), "{msg}");
        assert!(
            msg.contains("http://localhost:59138/callback?<redacted>"),
            "{msg}"
        );
        assert!(msg.contains("token exchange failed"), "{msg}");
    }

    #[test]
    fn auth_push_and_parse_round_trip() {
        let push = auth_push(SAMPLE_URL).unwrap();
        assert_eq!(push.method, PUSH_METHOD);
        let parsed = parse_auth_push(&push).unwrap().unwrap();
        assert_eq!(parsed.url, SAMPLE_URL);

        let other = PushRequest {
            method: "preview.open".to_owned(),
            params: Value::Null,
        };
        assert!(parse_auth_push(&other).is_none());
    }

    #[test]
    fn claude_login_args_includes_plugin_dir_when_present() {
        let with_dir = claude_login_args(Some(Path::new("/tmp/plugins")), "plugin:acme:figma");
        assert_eq!(
            with_dir,
            vec![
                "--plugin-dir",
                "/tmp/plugins",
                "mcp",
                "login",
                "--no-browser",
                "plugin:acme:figma"
            ]
        );
        let without_dir = claude_login_args(None, "atlassian");
        assert_eq!(
            without_dir,
            vec!["mcp", "login", "--no-browser", "atlassian"]
        );
    }

    #[tokio::test]
    async fn callback_listener_checks_host_and_state_and_captures_redirect() {
        // Bind port 0 and read the port back from the held v4 listener, so no probe port is released
        // and rebound (another test or process could take it in between).
        let listener = CallbackListener::bind(0).await.unwrap();
        let port = listener.v4.local_addr().unwrap().port();
        let expected = ValidatedAuthUrl {
            url: format!(
                "https://example.com/oauth?redirect_uri=http%3A%2F%2Flocalhost%3A{port}%2Fcallback&state=s1"
            ),
            callback_host: "localhost".to_owned(),
            callback_port: port,
            callback_path: "/callback".to_owned(),
            expected_state: Some("s1".to_owned()),
        };
        let expected_for_task = expected.clone();
        let waiter = tokio::spawn(async move {
            listener
                .wait(&expected_for_task, Duration::from_secs(5))
                .await
        });

        // 1. Rebound Host header -> 400 Bad Request, keeps waiting.
        let mut s0 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s0.write_all(
            format!(
                "GET /callback?code=evil&state=s1 HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
        let mut resp0 = String::new();
        s0.read_to_string(&mut resp0).await.unwrap();
        assert!(resp0.starts_with("HTTP/1.1 400"));

        // 2. /favicon.ico -> 404 Not Found, keeps waiting.
        let mut s1 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s1.write_all(
            format!("GET /favicon.ico HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
        let mut resp1 = String::new();
        s1.read_to_string(&mut resp1).await.unwrap();
        assert!(resp1.starts_with("HTTP/1.1 404"));

        // 3. Mismatched state -> 404 Not Found, keeps waiting.
        let mut s2 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s2.write_all(
            format!(
                "GET /callback?code=bad&state=wrong HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
        let mut resp2 = String::new();
        s2.read_to_string(&mut resp2).await.unwrap();
        assert!(resp2.starts_with("HTTP/1.1 404"));

        // 4. Valid Host + state -> 200 OK and returns full URL.
        let mut s3 = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s3.write_all(
            format!("GET /callback?code=ok99&state=s1 HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
        let mut resp3 = String::new();
        s3.read_to_string(&mut resp3).await.unwrap();
        assert!(resp3.starts_with("HTTP/1.1 200 OK"));

        let captured = waiter.await.unwrap().unwrap();
        assert_eq!(
            captured,
            format!("http://localhost:{port}/callback?code=ok99&state=s1")
        );
    }
}
