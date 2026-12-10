//! A-31: the app serves the files of a worktree to the default browser from an HTTP server of its own (`orca_file_open_in_browser`).
//! The server listens on `127.0.0.1` alone, and an address holds a random token of the worktree, held in memory only, so a page of another site that guesses the port still cannot name a file.
//! A `Host` other than `127.0.0.1:{port}` is refused (a name that was rebound to this address), and so is a path with a part starting with `.` (`.git/config`, `.env`): the script of an opened page could fetch them otherwise.
//! The bytes of a file, a path and a token are in no log line and no file of the app.

use std::{
    collections::{HashMap, HashSet},
    future::Future,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock, PoisonError,
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use crate::{
    formation_server::PushRequest,
    orca_attach::Rpc,
    orca_files::{cached_host_of, check_relative, fetch_into, host_of, stat_size, Sink, NOT_FOUND},
    orca_link::Connection,
    screen_bridge::Fields,
};

const LOOPBACK: &str = "127.0.0.1";
const MAX_HEAD: usize = 8 * 1024;
const HEAD_TIMEOUT: Duration = Duration::from_secs(10);
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);
const TOKEN_BYTES: usize = 16;
const COMMON_HEADERS: &str = "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n";
const NOT_HTML: &str = "HTML のファイルだけをブラウザで開けます";
const HIDDEN_PART: &str = "名前が . で始まるフォルダーやファイルは開けません";
const WORKTREES: &str = ".claude/worktrees/";
const NOT_OPENED: &str = "ブラウザで開けません";
const MAX_REMOTE_HTML: usize = 16;
const MAX_DOCUMENTS: usize = 16;
const NOT_HTML_DOCUMENT: &str = "HTML のファイルだけをウィンドウで開けます";
const TOO_MANY_DOCUMENTS: &str = "開いているページが多すぎます。閉じてからもう一度試してください";
const NOT_DOCUMENT_PLACE: &str = "つなぎAIが置いたファイルではありません";
const REPLY_PATH: &str = "reply";
/// The body of a reply that a page posts, as the page sends it: one JSON object with one text.
const MAX_REPLY_BODY: usize = 32 * 1024;
/// The owner reads the whole text in the dialog before it is sent, so the text is held to what a dialog shows.
const MAX_REPLY_TEXT: usize = 3000;
const REPLY_NO_TERMINAL: &str = "返信先のターミナルが紐づいていません";
const REPLY_BUSY: &str = "送信確認中です";
const REPLY_WINDOW_GONE: &str = "ウィンドウが閉じられたため送りませんでした";
const REPLY_CANCELLED: &str = "キャンセルしました";
const REMOTE_HTML_TIMEOUT: Duration = Duration::from_secs(30);

/// `host` is `None` when the request has none, or more than one: two `Host` headers name no one host.
#[derive(Debug, PartialEq)]
struct Request {
    method: String,
    target: String,
    host: Option<String>,
}

fn parse_request(head: &str) -> Option<Request> {
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, target, version) = (first.next()?, first.next()?, first.next()?);
    if first.next().is_some()
        || method.is_empty()
        || target.is_empty()
        || !version.starts_with("HTTP/1.")
    {
        return None;
    }
    let mut hosts = Vec::new();
    for line in lines {
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("host") {
            hosts.push(value.trim());
        }
    }
    let host = match hosts[..] {
        [host] => Some(host.to_owned()),
        _ => None,
    };
    Some(Request {
        method: method.to_owned(),
        target: target.to_owned(),
        host,
    })
}

/// A page that reached the port through a name of its own (DNS rebinding) sends that name.
fn host_matches(host: Option<&str>, port: u16) -> bool {
    host == Some(format!("{LOOPBACK}:{port}").as_str())
}

fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        if byte == b'%' {
            let high = char::from(rest.next()?).to_digit(16)?;
            let low = char::from(rest.next()?).to_digit(16)?;
            bytes.push(u8::try_from(high * 16 + low).ok()?);
        } else {
            bytes.push(byte);
        }
    }
    String::from_utf8(bytes).ok()
}

fn percent_encode(relative: &str) -> String {
    let mut encoded = String::with_capacity(relative.len());
    for byte in relative.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// A page's script could fetch the settings and the secrets that a worktree keeps under such names. A path that starts with `.claude/worktrees/{name}/` is a worktree of the same repository, so those two parts and the name are left out of the look, and the rest of the path is looked at as before; a `{name}` that starts with `.` is not left out.
fn has_hidden_part(relative: &str) -> bool {
    let inside = relative
        .strip_prefix(WORKTREES)
        .and_then(|rest| rest.split_once('/'))
        .filter(|(name, _)| !name.is_empty() && !name.starts_with('.'))
        .map_or(relative, |(_, rest)| rest);
    inside.split('/').any(|part| part.starts_with('.'))
}

/// The path has its percent escapes taken out before the checks of A-18 (`check_relative`) and `has_hidden_part`, so an escaped `..`, `/` or leading `.` is seen as what it is.
fn split_target(target: &str) -> Option<(&str, String)> {
    let path = target.split(['?', '#']).next()?;
    let (token, relative) = path.strip_prefix('/')?.split_once('/')?;
    let relative = percent_decode(relative)?;
    check_relative(&relative, false).ok()?;
    if has_hidden_part(&relative) {
        return None;
    }
    Some((token, relative))
}

fn content_type(relative: &str) -> &'static str {
    let name = relative.rsplit('/').next().unwrap_or(relative);
    let extension = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() => extension.to_ascii_lowercase(),
        _ => String::new(),
    };
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "pdf" => "application/pdf",
        "wasm" => "application/wasm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

#[derive(Debug, PartialEq)]
pub struct Wanted {
    pub environment: Option<String>,
    pub path: String,
    pub relative: String,
    pub head_only: bool,
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Worktree(Wanted),
    RemoteHtml {
        bytes: Arc<Vec<u8>>,
        head_only: bool,
    },
    Document {
        path: PathBuf,
        head_only: bool,
    },
    /// `POST /{token}/reply` of a page that a window of the app shows (A-62, #2458).
    Reply {
        token: String,
    },
}

/// A `Host` that is not this server's is refused before anything else is looked at.
fn decide(
    request: &Request,
    port: u16,
    tokens: &Tokens,
    remote: &RemoteHtmlStore,
    documents: &DocumentStore,
) -> Result<Decision, u16> {
    if !host_matches(request.host.as_deref(), port) {
        return Err(403);
    }
    if request.method == "POST" {
        let (token, relative) = split_target(&request.target).ok_or(404_u16)?;
        if relative != REPLY_PATH {
            return Err(405);
        }
        return documents
            .binding(token)
            .map(|_| Decision::Reply {
                token: token.to_owned(),
            })
            .ok_or(404);
    }
    let head_only = match request.method.as_str() {
        "GET" => false,
        "HEAD" => true,
        _ => return Err(405),
    };
    let (token, relative) = split_target(&request.target).ok_or(404_u16)?;
    if let Some((environment, path)) = tokens.worktree_of(token) {
        return Ok(Decision::Worktree(Wanted {
            environment,
            path,
            relative,
            head_only,
        }));
    }
    if let Some(bytes) = remote.get(token, &relative) {
        return Ok(Decision::RemoteHtml { bytes, head_only });
    }
    if let Some(path) = documents.get(token, &relative) {
        return Ok(Decision::Document { path, head_only });
    }
    Err(404)
}

fn refusal(status: u16) -> String {
    let (reason, allow) = match status {
        400 => ("Bad Request", ""),
        403 => ("Forbidden", ""),
        405 => ("Method Not Allowed", "Allow: GET, HEAD\r\n"),
        413 => ("Payload Too Large", ""),
        415 => ("Unsupported Media Type", ""),
        502 => ("Bad Gateway", ""),
        _ => ("Not Found", ""),
    };
    let status = if reason == "Not Found" { 404 } else { status };
    format!("HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\n{allow}{COMMON_HEADERS}\r\n")
}

fn file_headers(content_type: &str, total: u64) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {total}\r\n{COMMON_HEADERS}\r\n"
    )
}

/// A HEAD on a host that lacks `files.stat` is read for its size, and the read stops after the headers.
struct Answer<'a, S> {
    stream: &'a mut S,
    content_type: &'static str,
    head_only: bool,
    started: bool,
}

impl<S: AsyncWrite + Unpin> Sink for Answer<'_, S> {
    async fn put(&mut self, bytes: Vec<u8>, total: u64) -> Result<(), String> {
        // What the browser was told is not said here: the caller answers by `started` alone.
        let closed = |_| String::new();
        if !self.started {
            let headers = file_headers(self.content_type, total);
            self.stream
                .write_all(headers.as_bytes())
                .await
                .map_err(closed)?;
            self.started = true;
        }
        if self.head_only {
            // The size is known and the headers are out: nothing more is read.
            return Err(String::new());
        }
        self.stream.write_all(&bytes).await.map_err(closed)
    }
}

/// A read that fails after the headers went out ends the connection short of the length it promised.
async fn respond<S: AsyncWrite + Unpin>(
    rpc: &mut impl Rpc,
    path: &str,
    relative: &str,
    head_only: bool,
    stream: &mut S,
) -> Result<(), u16> {
    let content_type = content_type(relative);
    let size = if head_only {
        stat_size(rpc, path, relative).await
    } else {
        Ok(None)
    };
    let read = match size {
        Ok(Some(total)) => {
            let headers = file_headers(content_type, total);
            let _ = stream.write_all(headers.as_bytes()).await;
            return Ok(());
        }
        Ok(None) => {
            let mut answer = Answer {
                stream,
                content_type,
                head_only,
                started: false,
            };
            let read = fetch_into(rpc, path, relative, &mut answer).await;
            if answer.started {
                return Ok(());
            }
            read.map(|_| ())
        }
        Err(reason) => Err(reason),
    };
    let status = if read.is_err_and(|reason| reason == NOT_FOUND) {
        404
    } else {
        502
    };
    let _ = stream.write_all(refusal(status).as_bytes()).await;
    Err(status)
}

/// A file that is not there (404) says nothing of the worktree, so a page that asks for many such files keeps the confirmation; a failed read (502) may mean the worktree is gone, so the next request asks the target's list again.
fn drops_confirmation(sent: Result<(), u16>) -> bool {
    sent == Err(502)
}

#[derive(Default)]
struct Tokens {
    by_worktree: HashMap<(Option<String>, String), String>,
    by_token: HashMap<String, (Option<String>, String)>,
}

impl Tokens {
    fn token_for(&mut self, environment: Option<&str>, path: &str, fresh: String) -> String {
        let worktree = (environment.map(str::to_owned), path.to_owned());
        if let Some(token) = self.by_worktree.get(&worktree) {
            return token.clone();
        }
        self.by_token.insert(fresh.clone(), worktree.clone());
        self.by_worktree.insert(worktree, fresh.clone());
        fresh
    }

    fn worktree_of(&self, token: &str) -> Option<(Option<String>, String)> {
        self.by_token.get(token).cloned()
    }
}

fn new_token() -> Result<String, String> {
    let mut random = [0_u8; TOKEN_BYTES];
    getrandom::fill(&mut random).map_err(|_| "乱数を作れません".to_owned())?;
    Ok(random.iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Clone, Debug, PartialEq)]
struct RemoteHtmlEntry {
    filename: String,
    bytes: Arc<Vec<u8>>,
}

#[derive(Default)]
struct RemoteHtmlStore(Vec<(String, RemoteHtmlEntry)>);

impl RemoteHtmlStore {
    fn put(&mut self, token: String, filename: String, bytes: Vec<u8>) {
        self.0.retain(|(held, _)| *held != token);
        self.0.insert(
            0,
            (
                token,
                RemoteHtmlEntry {
                    filename,
                    bytes: Arc::new(bytes),
                },
            ),
        );
        self.0.truncate(MAX_REMOTE_HTML);
    }

    fn get(&self, token: &str, relative: &str) -> Option<Arc<Vec<u8>>> {
        self.0
            .iter()
            .find(|(held, entry)| held == token && entry.filename == relative)
            .map(|(_, entry)| Arc::clone(&entry.bytes))
    }
}

/// Who a page that the app opened in a window of its own answers to: the terminal of the AI that asked for it (`ORCA_TERMINAL_HANDLE`, none when the AI has no terminal of Orca) and the place that terminal is in (`None` is this Mac, else the saved environment). They are the app's own record of the request, never a value the page gives.
#[derive(Clone, Debug, PartialEq)]
pub struct DocumentBinding {
    pub terminal: Option<String>,
    pub environment: Option<String>,
}

struct Document {
    filename: String,
    path: PathBuf,
    binding: DocumentBinding,
    /// The window the page is shown in, once it is made.
    label: Option<String>,
    /// A reply of the page is waiting for the owner's answer.
    replying: bool,
}

enum ReplyStart {
    Gone,
    Busy,
    Started(DocumentBinding, Option<String>),
}

/// The pages of Documents that a window shows, each under its own token, held in memory only: a token goes when its window closes, and all of them go when the app ends.
#[derive(Default)]
struct DocumentStore(HashMap<String, Document>);

impl DocumentStore {
    fn put(
        &mut self,
        token: String,
        path: PathBuf,
        binding: DocumentBinding,
    ) -> Result<(), String> {
        if self.0.len() >= MAX_DOCUMENTS {
            return Err(TOO_MANY_DOCUMENTS.to_owned());
        }
        let filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(NOT_DOCUMENT_PLACE)?
            .to_owned();
        self.0.insert(
            token,
            Document {
                filename,
                path,
                binding,
                label: None,
                replying: false,
            },
        );
        Ok(())
    }

    /// One reply at a time for a page: the owner is asked about each, and a page that posts again meanwhile is told so.
    fn begin_reply(&mut self, token: &str) -> ReplyStart {
        match self.0.get_mut(token) {
            None => ReplyStart::Gone,
            Some(doc) if doc.replying => ReplyStart::Busy,
            Some(doc) => {
                doc.replying = true;
                ReplyStart::Started(doc.binding.clone(), doc.label.clone())
            }
        }
    }

    fn end_reply(&mut self, token: &str) {
        if let Some(doc) = self.0.get_mut(token) {
            doc.replying = false;
        }
    }

    /// The file is read from the disk at each request, so a file placed again is what a reload shows.
    fn get(&self, token: &str, relative: &str) -> Option<PathBuf> {
        self.0
            .get(token)
            .filter(|doc| doc.filename == relative)
            .map(|doc| doc.path.clone())
    }

    fn token_of(&self, path: &Path) -> Option<String> {
        self.0
            .iter()
            .find(|(_, doc)| doc.path == path)
            .map(|(token, _)| token.clone())
    }

    fn binding(&self, token: &str) -> Option<DocumentBinding> {
        self.0.get(token).map(|doc| doc.binding.clone())
    }

    fn forget(&mut self, token: &str) -> bool {
        self.0.remove(token).is_some()
    }
}

fn remote_html_filename(path: &str) -> String {
    let candidate = std::path::Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("page.html");
    if check_html(candidate).is_ok() {
        candidate.to_owned()
    } else {
        "page.html".to_owned()
    }
}

struct Preview {
    address: SocketAddr,
    tokens: Mutex<Tokens>,
    remote_html: Mutex<RemoteHtmlStore>,
    documents: Mutex<DocumentStore>,
}

impl Preview {
    fn port(&self) -> u16 {
        self.address.port()
    }

    fn tokens(&self) -> std::sync::MutexGuard<'_, Tokens> {
        self.tokens.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn remote_html(&self) -> std::sync::MutexGuard<'_, RemoteHtmlStore> {
        self.remote_html
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn documents(&self) -> std::sync::MutexGuard<'_, DocumentStore> {
        self.documents
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The address of the page of Documents at `path`, under a token that is new for it.
    fn register_document(
        &self,
        path: &Path,
        binding: DocumentBinding,
    ) -> Result<(String, String), String> {
        let token = new_token()?;
        let filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or(NOT_DOCUMENT_PLACE)?;
        let url = self.url(&token, filename);
        self.documents()
            .put(token.clone(), path.to_owned(), binding)?;
        Ok((token, url))
    }

    fn register_remote_html(&self, path: &str, bytes: Vec<u8>) -> Result<String, String> {
        let token = new_token()?;
        let filename = remote_html_filename(path);
        self.remote_html()
            .put(token.clone(), filename.clone(), bytes);
        Ok(self.url(&token, &filename))
    }

    fn url(&self, token: &str, relative: &str) -> String {
        format!(
            "http://{LOOPBACK}:{}/{token}/{}",
            self.port(),
            percent_encode(relative)
        )
    }
}

/// The Orca a file is read from, so that the server is the same code for a unit test and for the real connection.
trait Orca: Send + Sync + 'static {
    fn send(&self, wanted: Wanted, stream: &mut TcpStream) -> impl Future<Output = ()> + Send;
    /// Asks the owner about the reply of a page and pastes it into the terminal (A-62, #2458). `Ok` only when it was pasted.
    fn reply(
        &self,
        token: &str,
        binding: DocumentBinding,
        label: Option<String>,
        text: String,
    ) -> impl Future<Output = Result<(), String>> + Send;
    /// Closes the window of a page whose reply was pasted.
    fn close_window(&self, label: &str);
}

/// The real Orca: the worktree is confirmed as a read of A-18 confirms it (the target's list, believed for a while; an SSH host and a worktree that left the list are refused), then the file is read over a connection of its own.
struct Live;

impl Orca for Live {
    async fn reply(
        &self,
        token: &str,
        binding: DocumentBinding,
        label: Option<String>,
        text: String,
    ) -> Result<(), String> {
        let app = REPLY_APP.get().ok_or("つなぎAIの画面を取り出せません")?;
        let terminal = binding.terminal.as_deref().ok_or(REPLY_NO_TERMINAL)?;
        // The text is looked at before the owner is asked, so a reply that cannot be pasted shows no dialog.
        paste_of_reply(&text)?;
        let window = label.and_then(|label| app.get_webview_window(&label));
        if !confirm_reply(app, window.as_ref(), &binding, terminal, &text).await? {
            return Err(REPLY_CANCELLED.to_owned());
        }
        // The window may have been closed while the dialog was up: the page that asked is gone, so nothing is sent.
        if document_binding(token).is_none() {
            return Err(REPLY_WINDOW_GONE.to_owned());
        }
        paste_reply(app, binding.environment.as_deref(), terminal, &text).await
    }

    fn close_window(&self, label: &str) {
        if let Some(window) = REPLY_APP
            .get()
            .and_then(|app| app.get_webview_window(label))
        {
            let _ = window.close();
        }
    }

    async fn send(&self, wanted: Wanted, stream: &mut TcpStream) {
        let environment = wanted.environment.as_deref();
        if cached_host_of(&wanted.path, environment).await.is_err() {
            let _ = stream.write_all(refusal(404).as_bytes()).await;
            return;
        }
        let sent = match Connection::open(wanted.environment.clone()).await {
            Ok(mut connection) => {
                respond(
                    &mut connection,
                    &wanted.path,
                    &wanted.relative,
                    wanted.head_only,
                    stream,
                )
                .await
            }
            Err(_) => {
                let _ = stream.write_all(refusal(502).as_bytes()).await;
                Err(502)
            }
        };
        if drops_confirmation(sent) {
            crate::orca::forget_worktree_host(&wanted.path, environment);
        }
    }
}

/// The head, and the bytes of the body that came with it.
async fn read_head(stream: &mut TcpStream) -> Option<(String, Vec<u8>)> {
    let mut head = Vec::new();
    let mut buffer = [0_u8; 1024];
    loop {
        let read = stream.read(&mut buffer).await.ok()?;
        if read == 0 {
            return None;
        }
        head.extend_from_slice(&buffer[..read]);
        let end = head.windows(4).position(|w| w == b"\r\n\r\n");
        if end.unwrap_or(head.len()) > MAX_HEAD {
            return None;
        }
        if let Some(end) = end {
            let rest = head.split_off(end + 4);
            head.truncate(end);
            return Some((String::from_utf8(head).ok()?, rest));
        }
    }
}

async fn connection(mut stream: TcpStream, preview: Arc<Preview>, orca: Arc<impl Orca>) {
    let read = tokio::time::timeout(HEAD_TIMEOUT, read_head(&mut stream))
        .await
        .ok()
        .flatten();
    let (head, body_start) = read.unzip();
    let request = head.as_deref().and_then(parse_request);
    let decided = match &request {
        Some(request) => decide(
            request,
            preview.port(),
            &preview.tokens(),
            &preview.remote_html(),
            &preview.documents(),
        ),
        None => Err(400),
    };
    match decided {
        Ok(Decision::Worktree(wanted)) => orca.send(wanted, &mut stream).await,
        Ok(Decision::RemoteHtml { bytes, head_only }) => {
            let headers = file_headers("text/html; charset=utf-8", bytes.len() as u64);
            let _ = stream.write_all(headers.as_bytes()).await;
            if !head_only {
                let _ = stream.write_all(&bytes).await;
            }
        }
        Ok(Decision::Document { path, head_only }) => {
            send_document(&mut stream, path, head_only).await;
        }
        Ok(Decision::Reply { token }) => {
            let head = head.as_deref().unwrap_or_default();
            let body_start = body_start.unwrap_or_default();
            answer_reply(&mut stream, &preview, &*orca, &token, head, body_start).await;
        }
        Err(status) => {
            let _ = stream.write_all(refusal(status).as_bytes()).await;
        }
    }
    let _ = stream.shutdown().await;
}

/// The value of a header that the request has once; two of the same name are as good as none.
fn single_header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    let mut found = head
        .split("\r\n")
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .filter(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.trim());
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

/// One JSON object with the one key `text` that holds a string: serde would read a list into a struct too, so the shape is looked at by hand.
fn text_of_reply_body(body: &[u8]) -> Option<String> {
    let serde_json::Value::Object(mut object) = serde_json::from_slice(body).ok()? else {
        return None;
    };
    match (object.len(), object.remove("text")) {
        (1, Some(serde_json::Value::String(text))) => Some(text),
        _ => None,
    }
}

fn json_answer(result: &Result<(), String>) -> String {
    let body = match result {
        Ok(()) => serde_json::json!({"ok": true}),
        Err(error) => serde_json::json!({"ok": false, "error": error}),
    }
    .to_string();
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n{COMMON_HEADERS}\r\n{body}",
        body.len()
    )
}

/// What a page posts is checked before anything of the app is asked, and only the page of the window can post: the request must come from the origin of this server (a page of another origin would need a preflight, which is never answered) with a JSON body of one text.
async fn read_reply_text(
    stream: &mut TcpStream,
    port: u16,
    head: &str,
    mut body: Vec<u8>,
) -> Result<String, u16> {
    if let Some(origin) = single_header(head, "origin") {
        if origin != format!("http://{LOOPBACK}:{port}") {
            return Err(403);
        }
    }
    let json = single_header(head, "content-type")
        .and_then(|kind| kind.split(';').next())
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"));
    if !json {
        return Err(415);
    }
    if single_header(head, "transfer-encoding").is_some() {
        return Err(400);
    }
    let length: usize = single_header(head, "content-length")
        .and_then(|n| n.parse().ok())
        .ok_or(400_u16)?;
    if length > MAX_REPLY_BODY {
        return Err(413);
    }
    let mut buffer = [0_u8; 4096];
    let reading = async {
        while body.len() < length {
            match stream.read(&mut buffer).await {
                Ok(0) | Err(_) => return false,
                Ok(read) => body.extend_from_slice(&buffer[..read]),
            }
        }
        true
    };
    if !tokio::time::timeout(HEAD_TIMEOUT, reading)
        .await
        .unwrap_or(false)
    {
        return Err(400);
    }
    body.truncate(length);
    text_of_reply_body(&body).ok_or(400)
}

/// `POST /{token}/reply` (A-62, #2458): the app, not the page, asks the owner, and the reply goes only to the terminal that the token is tied to. The answer is the JSON `{"ok":true}` or `{"ok":false,"error":…}`; after an `ok` the token is forgotten and the window is closed.
async fn answer_reply(
    stream: &mut TcpStream,
    preview: &Preview,
    orca: &impl Orca,
    token: &str,
    head: &str,
    body_start: Vec<u8>,
) {
    let text = match read_reply_text(stream, preview.port(), head, body_start).await {
        Ok(text) => text,
        Err(status) => {
            let _ = stream.write_all(refusal(status).as_bytes()).await;
            return;
        }
    };
    let started = preview.documents().begin_reply(token);
    let (binding, label) = match started {
        ReplyStart::Gone => {
            let _ = stream.write_all(refusal(404).as_bytes()).await;
            return;
        }
        ReplyStart::Busy => {
            let _ = stream
                .write_all(json_answer(&Err(REPLY_BUSY.to_owned())).as_bytes())
                .await;
            return;
        }
        ReplyStart::Started(binding, label) => (binding, label),
    };
    let result = if binding.terminal.is_none() {
        Err(REPLY_NO_TERMINAL.to_owned())
    } else if text.chars().count() > MAX_REPLY_TEXT {
        Err(format!("返信が長すぎます（{MAX_REPLY_TEXT} 文字までです）"))
    } else {
        orca.reply(token, binding, label.clone(), text).await
    };
    preview.documents().end_reply(token);
    let _ = stream.write_all(json_answer(&result).as_bytes()).await;
    if result.is_ok() {
        preview.documents().forget(token);
        if let Some(label) = label {
            orca.close_window(&label);
        }
    }
}

fn read_document(path: &Path) -> std::io::Result<Vec<u8>> {
    if !std::fs::metadata(path)?.is_file() {
        return Err(std::io::ErrorKind::NotFound.into());
    }
    std::fs::read(path)
}

/// The page is read whole from the disk: it is the owner's own file under Documents, and Orca is not asked.
async fn send_document(stream: &mut TcpStream, path: PathBuf, head_only: bool) {
    let kind = content_type(path.file_name().and_then(|n| n.to_str()).unwrap_or(""));
    let read = tokio::task::spawn_blocking(move || read_document(&path)).await;
    let Ok(Ok(bytes)) = read else {
        let _ = stream.write_all(refusal(404).as_bytes()).await;
        return;
    };
    let _ = stream
        .write_all(file_headers(kind, bytes.len() as u64).as_bytes())
        .await;
    if !head_only {
        let _ = stream.write_all(&bytes).await;
    }
}

async fn serve(listener: TcpListener, preview: Arc<Preview>, orca: Arc<impl Orca>) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                tokio::spawn(connection(stream, Arc::clone(&preview), Arc::clone(&orca)));
            }
            Err(_) => tokio::time::sleep(ACCEPT_PAUSE).await,
        }
    }
}

async fn start(orca: impl Orca) -> Result<Arc<Preview>, String> {
    let failed = |_| "プレビューのサーバーを始められません".to_owned();
    let listener = TcpListener::bind((LOOPBACK, 0)).await.map_err(failed)?;
    let address = listener.local_addr().map_err(failed)?;
    let preview = Arc::new(Preview {
        address,
        tokens: Mutex::default(),
        remote_html: Mutex::default(),
        documents: Mutex::default(),
    });
    tokio::spawn(serve(listener, Arc::clone(&preview), Arc::new(orca)));
    Ok(preview)
}

static SERVER: tokio::sync::OnceCell<Arc<Preview>> = tokio::sync::OnceCell::const_new();

async fn server() -> Result<Arc<Preview>, String> {
    SERVER.get_or_try_init(|| start(Live)).await.map(Arc::clone)
}

/// The navigation check of the window lets the frame of the preview load from this port alone.
pub fn running_port() -> Option<u16> {
    SERVER.get().map(|preview| preview.port())
}

/// The navigation check of the window allows an address of the server only under such a token.
pub fn is_issued_token(token: &str) -> bool {
    SERVER.get().is_some_and(|preview| {
        preview.tokens().worktree_of(token).is_some() || preview.documents().0.contains_key(token)
    })
}

/// Who the page under `token` answers to, for the reply that the page gives (A-62, #2458); none for a token that is gone with its window.
pub fn document_binding(token: &str) -> Option<DocumentBinding> {
    SERVER.get()?.documents().binding(token)
}

/// For a file that is to be opened in a window: an HTML file, which the server serves as a page.
pub fn check_document_name(name: &str) -> Result<(), String> {
    check_html(name).map_err(|e| {
        if e == NOT_HTML {
            NOT_HTML_DOCUMENT.to_owned()
        } else {
            e
        }
    })
}

/// The server has no handle of the app; the first page that opens a window gives it, for the dialog, the paste and the close of a reply.
static REPLY_APP: OnceLock<AppHandle> = OnceLock::new();

static DOCUMENT_WINDOWS: AtomicU64 = AtomicU64::new(0);

fn documents_root() -> Result<PathBuf, String> {
    Ok(dirs::document_dir()
        .ok_or("この Mac の書類フォルダの場所が分かりません")?
        .join("tsunagiai"))
}

/// Shows the page of `path` in a window of the app of its own, in front, and ties the AI that asked for it to the page (A-62). The page is served by the server of A-31 under a token that only the window's address holds; the window may load that place alone (`navigation_of`, `is_issued_token`), and the token is gone when the window closes. The same file asked for again reloads its window and takes the new terminal. The address holds the token, so it is not logged or put in an error.
pub async fn open_document(
    app: &AppHandle,
    path: PathBuf,
    binding: DocumentBinding,
) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(NOT_DOCUMENT_PLACE)?;
    check_document_name(name)?;
    if !path.starts_with(documents_root()?) {
        return Err(NOT_DOCUMENT_PLACE.to_owned());
    }
    let preview = server().await?;
    let _ = REPLY_APP.set(app.clone());
    let title = name.to_owned();
    let shown = {
        let mut documents = preview.documents();
        documents.token_of(&path).and_then(|token| {
            let doc = documents.0.get_mut(&token)?;
            let window = doc
                .label
                .as_deref()
                .and_then(|label| app.get_webview_window(label))?;
            doc.binding = binding.clone();
            Some(window)
        })
    };
    if let Some(window) = shown {
        let _ = window.eval("window.location.reload()");
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    // A record whose window is gone is dropped, and the page gets a token of its own.
    let stale = preview.documents().token_of(&path);
    if let Some(stale) = stale {
        preview.documents().forget(&stale);
    }
    let (token, url) = preview.register_document(&path, binding)?;
    let made = (|| {
        let url = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
        let label = format!(
            "document-{}",
            DOCUMENT_WINDOWS.fetch_add(1, Ordering::Relaxed)
        );
        let builder =
            tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::External(url))
                .title(&title)
                .inner_size(1100.0, 840.0)
                .min_inner_size(360.0, 240.0);
        // The E2E build shows no window (`e2e.md`).
        #[cfg(feature = "e2e")]
        let builder = builder.visible(false);
        let window = builder.build().map_err(|e| e.to_string())?;
        Ok::<_, String>((label, window))
    })();
    let (label, window) = match made {
        Ok(made) => made,
        Err(_) => {
            preview.documents().forget(&token);
            return Err("ウィンドウを開けませんでした".to_owned());
        }
    };
    if let Some(doc) = preview.documents().0.get_mut(&token) {
        doc.label = Some(label);
    }
    let closed = token.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(preview) = SERVER.get() {
                preview.documents().forget(&closed);
            }
        }
    });
    let _ = window.set_focus();
    Ok(())
}

/// A part starting with `.` is refused here too, because the server would answer it 404 (`HIDDEN_PART`); `has_hidden_part` leaves out a worktree under `.claude/worktrees/`.
fn check_html(relative: &str) -> Result<(), String> {
    check_relative(relative, false)?;
    let name = relative.rsplit('/').next().unwrap_or(relative);
    let name = name.to_ascii_lowercase();
    if !(name.ends_with(".html") || name.ends_with(".htm")) {
        Err(NOT_HTML.into())
    } else if has_hidden_part(relative) {
        Err(HIDDEN_PART.into())
    } else {
        Ok(())
    }
}

/// The address of the HTML file `relative` of the worktree at `path`: the worktree is checked against the target's list read just now (an SSH host is refused), and the server is started when it does not run yet. The address holds the token, so it is not logged or put in an error.
async fn preview_url(
    path: &str,
    relative: &str,
    environment: Option<&str>,
) -> Result<String, String> {
    check_html(relative)?;
    host_of(path, environment).await?;
    let preview = server().await?;
    let token = preview.tokens().token_for(environment, path, new_token()?);
    Ok(preview.url(&token, relative))
}

/// The address holds the token, so it is handed to the system and not returned, logged or put in an error (a failed open is 「ブラウザで開けません」).
#[tauri::command]
pub async fn orca_file_open_in_browser(
    app: AppHandle,
    path: String,
    relative: String,
    environment: Option<String>,
) -> Result<(), String> {
    let url = preview_url(&path, &relative, environment.as_deref()).await?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| NOT_OPENED.to_owned())
}

/// Opens an HTML file outside any worktree in the default browser (A-31, #1795).
/// Validates `path` first. If it exists on this Mac as a regular HTML file (also after symlink resolution), opens it locally via `open`;
/// otherwise, for a saved environment, fetches it over `tsunagiai-mcp --serve` (`html.read`), registers the single HTML file in the local A-31 HTTP server under a fresh random token, and opens that URL in the browser.
#[tauri::command]
pub async fn orca_remote_html_open(
    app: AppHandle,
    path: String,
    environment: Option<String>,
) -> Result<(), String> {
    crate::formation_server::check_html_path(&path)?;
    let local_path = path.clone();
    let local_real = crate::orca::blocking(move || crate::orca::html_file(&local_path)).await?;
    if let Some(real) = local_real {
        return crate::orca::blocking(move || crate::orca::open_local_html(&real)).await?;
    }
    let Some(env) = environment else {
        return Err(NOT_FOUND.to_owned());
    };
    let config = crate::auth::config_dir(&app)?;
    let bytes = tokio::time::timeout(REMOTE_HTML_TIMEOUT, async {
        let mut client =
            crate::formation_remote::connect_pinned_within(&config, &env, REMOTE_HTML_TIMEOUT)
                .await?;
        client.html_read(&path).await
    })
    .await
    .unwrap_or_else(|_| Err("時間内に答えがありません".to_owned()))?;
    let preview = server().await?;
    let url = preview.register_remote_html(&path, bytes)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| NOT_OPENED.to_owned())
}

/// The address goes to the page of the app for that frame alone, and is not logged or put in an error (A-31).
#[tauri::command]
pub async fn orca_file_preview_url(
    path: String,
    relative: String,
    environment: Option<String>,
) -> Result<String, String> {
    preview_url(&path, &relative, environment.as_deref()).await
}

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to open the preview of an HTML file in a project's tab (#984), and the target of the screen bridge that does the same for the app of the PC the tool runs on. The tab is opened by the screen that takes them (#985).
pub const OPEN_METHOD: &str = "preview.open";
pub const OPEN_TARGET: &str = "preview-open";
const NOT_HTML_PREVIEW: &str = "HTML のファイルだけをプレビューで開けます";
const NOT_WORKTREE: &str = "worktree のパスは、制御文字のない / から始まる絶対パスにしてください";
const BAD_TERMINAL: &str = "呼出元ターミナルのハンドルが正しくありません";

pub fn check_terminal(terminal: &str) -> Result<(), String> {
    if !terminal.starts_with("term_") || terminal.len() <= "term_".len() {
        return Err(BAD_TERMINAL.to_owned());
    }
    crate::formation::check_orca_id(terminal).map_err(|_| BAD_TERMINAL.to_owned())
}

/// What a request to open a preview names: the worktree, the file in it, and optionally the calling terminal handle (`ORCA_TERMINAL_HANDLE`). The environment is not in it: the app knows it from the connection a push came through (a saved environment), and a request of this PC's own is this machine's.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct OpenParams {
    pub path: String,
    pub relative: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
}

/// The checks of the tool before anything is sent: the worktree is an absolute path with no control character (the app checks it against the list of the target, as for A-31), and the file is the one A-31 opens (`check_html`: inside the worktree, `.html` or `.htm`, no part that starts with `.` but for a worktree under `.claude/worktrees/`) that the editor shows as a preview (A-42), which is a `.html` name alone.
fn check_open(path: &str, relative: &str) -> Result<(), String> {
    if !path.starts_with('/')
        || path.len() > crate::orca_files::MAX_PATH
        || path.chars().any(char::is_control)
    {
        return Err(NOT_WORKTREE.into());
    }
    check_html(relative)
        .and_then(|()| {
            if relative.to_ascii_lowercase().ends_with(".html") {
                Ok(())
            } else {
                Err(NOT_HTML.into())
            }
        })
        .map_err(|e| {
            if e == NOT_HTML {
                NOT_HTML_PREVIEW.into()
            } else {
                e
            }
        })
}

pub fn open_push(
    path: &str,
    relative: &str,
    terminal: Option<&str>,
) -> Result<PushRequest, String> {
    check_open(path, relative)?;
    let terminal = match terminal.filter(|v| !v.is_empty()) {
        Some(t) => {
            check_terminal(t)?;
            Some(t.to_owned())
        }
        None => None,
    };
    Ok(PushRequest {
        method: OPEN_METHOD.into(),
        params: serde_json::to_value(OpenParams {
            path: path.into(),
            relative: relative.into(),
            terminal,
        })
        .map_err(|e| e.to_string())?,
    })
}

pub fn open_fields(path: &str, relative: &str, terminal: Option<&str>) -> Result<Fields, String> {
    check_open(path, relative)?;
    let mut fields = Fields::from([
        ("path".to_owned(), path.to_owned()),
        ("relative".to_owned(), relative.to_owned()),
    ]);
    if let Some(t) = terminal.filter(|v| !v.is_empty()) {
        check_terminal(t)?;
        fields.insert("terminal".to_owned(), t.to_owned());
    }
    Ok(fields)
}

/// The field that carries the environment to the screen that takes the request. Only the app puts it there (a push's connection tells the environment); a client of the screen bridge may not write it, so that a request of this PC's own is this machine's.
pub const OPEN_ENVIRONMENT: &str = "environment";
const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";

/// The reason quotes nothing of the request: what the PC sent is data (#985).
pub fn open_fields_of_push(
    request: &PushRequest,
    environment: &str,
) -> Option<Result<Fields, String>> {
    if request.method != OPEN_METHOD {
        return None;
    }
    Some(
        serde_json::from_value::<OpenParams>(request.params.clone())
            .map_err(|_| UNREADABLE_REQUEST.to_owned())
            .and_then(|p| open_fields(&p.path, &p.relative, p.terminal.as_deref()))
            .map(|mut fields| {
                fields.insert(OPEN_ENVIRONMENT.to_owned(), environment.to_owned());
                fields
            }),
    )
}

/// The request comes from outside the app (a Claude Code, through the push of a PC or the screen bridge), so its checks are made again; no server is started and no address made.
#[tauri::command]
pub async fn orca_preview_check(
    path: String,
    relative: String,
    environment: Option<String>,
) -> Result<(), String> {
    check_open(&path, &relative)?;
    host_of(&path, environment.as_deref()).await.map(|_| ())
}

const ENTER: &str = "\r";
const ENTER_PAUSE: Duration = Duration::from_millis(250);
const PASTE_START: &str = "\x1b[200~";
const PASTE_END: &str = "\x1b[201~";

/// Strips control characters (including ESC paste-end sequences and C1 controls) while normalizing line endings to `\n` and tabs to spaces.
fn clean_reply(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter_map(|c| match c {
            '\n' => Some('\n'),
            '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

pub fn paste_of_reply(text: &str) -> Result<String, String> {
    let cleaned = clean_reply(text);
    if cleaned.trim().is_empty() {
        return Err("返信が空です".to_owned());
    }
    let paste = format!("{PASTE_START}{cleaned}{PASTE_END}");
    if paste.chars().count() > crate::orca::TEXT_LIMIT {
        return Err(format!(
            "返信が長すぎます（印を入れて {} 文字までです）",
            crate::orca::TEXT_LIMIT
        ));
    }
    Ok(paste)
}

fn sending_replies() -> &'static Mutex<HashSet<(String, String)>> {
    static SENDING: OnceLock<Mutex<HashSet<(String, String)>>> = OnceLock::new();
    SENDING.get_or_init(Default::default)
}

struct ReplyGuard {
    key: (String, String),
}

impl ReplyGuard {
    fn acquire(environment: &str, terminal: &str) -> Result<Self, String> {
        let key = (environment.to_owned(), terminal.to_owned());
        let mut set = sending_replies()
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if !set.insert(key.clone()) {
            return Err("この端末への返信を送信中です".to_owned());
        }
        Ok(Self { key })
    }
}

impl Drop for ReplyGuard {
    fn drop(&mut self) {
        sending_replies()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.key);
    }
}

async fn deliver_preview_reply(
    environment: Option<&str>,
    terminal: &str,
    text: &str,
    check_pin: impl FnOnce(&str) -> Result<(), String>,
    is_terminal_listed: impl AsyncFnOnce(&str, &str) -> Result<bool, String>,
    send: impl AsyncFnOnce(&str, &str, String) -> Result<(), String>,
) -> Result<(), String> {
    check_terminal(terminal)?;
    let env_name = environment
        .filter(|e| !e.is_empty())
        .unwrap_or(crate::formation::LOCAL);
    if env_name.starts_with("ssh:") {
        return Err("SSH ホストの端末には返信できません".to_owned());
    }
    if env_name != crate::formation::LOCAL {
        check_pin(env_name)?;
    }
    let paste = paste_of_reply(text)?;
    let _guard = ReplyGuard::acquire(env_name, terminal)?;
    if !is_terminal_listed(env_name, terminal).await? {
        return Err("呼び出し元の端末が Orca の一覧に見つかりません".to_owned());
    }
    send(env_name, terminal, paste).await
}

#[tauri::command]
pub async fn orca_preview_reply(
    app: AppHandle,
    environment: Option<String>,
    terminal: String,
    text: String,
) -> Result<(), String> {
    paste_reply(&app, environment.as_deref(), &terminal, &text).await
}

/// The paste of a reply into the terminal, for the preview tab (A-45) and for a page of a window of its own (A-62).
async fn paste_reply(
    app: &AppHandle,
    environment: Option<&str>,
    terminal: &str,
    text: &str,
) -> Result<(), String> {
    let config = crate::auth::config_dir(app)?;
    deliver_preview_reply(
        environment,
        terminal,
        text,
        |env_name| {
            let pins = crate::formation_remote::pins(&config)?;
            if pins.contains_key(env_name) {
                Ok(())
            } else {
                Err("保存した環境の鍵がまだ確認されていません".to_owned())
            }
        },
        async |env_name, handle| {
            let env_opt = (env_name != crate::formation::LOCAL).then_some(env_name.to_owned());
            let h = handle.to_owned();
            crate::orca::blocking(move || crate::orca::terminal_listed(&h, env_opt.as_deref()))
                .await
        },
        async |env_name, handle, paste| {
            crate::orca::type_in_steps(env_name, handle, &[paste, ENTER.to_owned()], ENTER_PAUSE)
                .await
        },
    )
    .await
}

/// The owner is asked by the app, in a native dialog over the page's window: the page has no way to answer for them, and the dialog shows the destination and the whole text, which is what A-45's dialog on the main window shows too.
async fn confirm_reply(
    app: &AppHandle,
    window: Option<&tauri::WebviewWindow>,
    binding: &DocumentBinding,
    terminal: &str,
    text: &str,
) -> Result<bool, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let place = binding
        .environment
        .as_deref()
        .map_or_else(String::new, |environment| format!("{environment} / "));
    let message = format!("送信先: {place}{terminal}\n\n{}", clean_reply(text));
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let builder = app
        .dialog()
        .message(message)
        .title("ターミナルに返信を送りますか？")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "送る".to_owned(),
            "キャンセル".to_owned(),
        ));
    let builder = match window {
        Some(window) => builder.parent(window),
        None => builder,
    };
    builder.show(move |ok| {
        let _ = sender.send(ok);
    });
    receiver
        .await
        .map_err(|_| "確認のダイアログを出せません".to_owned())
}

/// Both are fixed words of ours, never what a file or a request held.
pub fn open_failed(pushed: &str, local: &str) -> String {
    format!(
        "プレビューを開けませんでした。保存した環境の PC のサーバー: {pushed}。この PC のつなぎAI: {local}"
    )
}

#[cfg(test)]
mod tests {
    use std::net::{Ipv4Addr, SocketAddr};

    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::{json, Value};

    use super::*;
    use crate::orca_link::CallError;

    fn request(method: &str, target: &str, host: Option<&str>) -> Request {
        Request {
            method: method.into(),
            target: target.into(),
            host: host.map(str::to_owned),
        }
    }

    fn tokens() -> Tokens {
        let mut tokens = Tokens::default();
        tokens.token_for(None, "/w/app", "tok".into());
        tokens
    }

    #[test]
    fn a_request_is_its_first_line_and_its_host() {
        assert_eq!(
            parse_request("GET /tok/a.html HTTP/1.1\r\nUser-Agent: x\r\nhOsT:  127.0.0.1:80 "),
            Some(request("GET", "/tok/a.html", Some("127.0.0.1:80")))
        );
        assert_eq!(
            parse_request("HEAD / HTTP/1.0"),
            Some(request("HEAD", "/", None))
        );
        assert_eq!(
            parse_request("GET / HTTP/1.1\r\nHost: a\r\nHost: b"),
            Some(request("GET", "/", None))
        );
        for bad in [
            "",
            "GET",
            "GET /",
            "GET / HTTP/2",
            "GET  / HTTP/1.1",
            "GET / HTTP/1.1 x",
            "GET / FTP/1.1",
            " / HTTP/1.1",
            "GET / HTTP/1.1\r\nno colon",
        ] {
            assert_eq!(parse_request(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn only_this_servers_address_is_its_host() {
        assert!(host_matches(Some("127.0.0.1:4100"), 4100));
        for bad in [
            None,
            Some("127.0.0.1"),
            Some("127.0.0.1:4101"),
            Some("localhost:4100"),
            Some("evil.example:4100"),
            Some("127.0.0.1:4100.evil.example"),
            Some(""),
        ] {
            assert!(!host_matches(bad, 4100), "{bad:?}");
        }
    }

    #[test]
    fn percent_escapes_are_taken_out_and_put_in() {
        assert_eq!(
            percent_decode("a%20b/%E3%81%82.html").unwrap(),
            "a b/あ.html"
        );
        assert_eq!(percent_decode("plain").unwrap(), "plain");
        assert_eq!(percent_decode("%2e%2E").unwrap(), "..");
        for bad in ["%", "%2", "%zz", "a%2", "%FF", "%E3%81"] {
            assert_eq!(percent_decode(bad), None, "{bad:?}");
        }
        assert_eq!(percent_encode("a b/あ.html"), "a%20b/%E3%81%82.html");
        assert_eq!(percent_encode("A-z_0.9~/x"), "A-z_0.9~/x");
        assert_eq!(percent_encode("a?b#c%d"), "a%3Fb%23c%25d");
        let odd = "docs/50% off & more?.html";
        assert_eq!(percent_decode(&percent_encode(odd)).unwrap(), odd);
    }

    #[test]
    fn a_target_is_a_token_and_a_path_inside_the_worktree() {
        assert_eq!(
            split_target("/tok/docs/a%20b.html?x=1#top"),
            Some(("tok", "docs/a b.html".to_owned()))
        );
        for bad in [
            "",
            "/",
            "/tok",
            "/tok/",
            "tok/a.html",
            "/tok/../a.html",
            "/tok/%2e%2e/a.html",
            "/tok/a/./b.html",
            "/tok/a//b.html",
            "/tok/%2Fetc/passwd",
            "/tok/a%00.html",
            "/tok/a%0A.html",
            "/tok/docs/",
            "/tok/%zz.html",
            "http://127.0.0.1/tok/a.html",
        ] {
            assert_eq!(split_target(bad), None, "{bad:?}");
        }
        for hidden in [
            "/tok/.env",
            "/tok/.git/config",
            "/tok/.npmrc",
            "/tok/a/.b/c",
            "/tok/docs/.a.html",
            "/tok/%2Egit/config",
            "/tok/a/%2eb/c.html",
            "/tok/.claude/rules/a.html",
            "/tok/.claude/worktrees/x/.env",
            "/tok/.claude/worktrees/x/.git/config",
            "/tok/.claude/worktrees/.x/a.html",
            "/tok/.claude/worktrees/x/.claude/worktrees/y/.env",
            "/tok/.claude/worktrees/x",
            "/tok/.claude/worktrees/x/%2Eenv",
        ] {
            assert_eq!(split_target(hidden), None, "{hidden:?}");
        }
        assert_eq!(
            split_target("/tok/a.b/c.d.html"),
            Some(("tok", "a.b/c.d.html".to_owned()))
        );
        assert_eq!(
            split_target("/tok/.claude/worktrees/x/tmp/a%20b.html"),
            Some(("tok", ".claude/worktrees/x/tmp/a b.html".to_owned()))
        );
        assert_eq!(
            split_target("/tok/.claude/worktrees/feat-a.b/a.css"),
            Some(("tok", ".claude/worktrees/feat-a.b/a.css".to_owned()))
        );
    }

    #[test]
    fn the_content_type_is_the_extensions() {
        for (name, kind) in [
            ("a.html", "text/html; charset=utf-8"),
            ("docs/A.HTM", "text/html; charset=utf-8"),
            ("a.css", "text/css; charset=utf-8"),
            ("a.js", "text/javascript; charset=utf-8"),
            ("a.mjs", "text/javascript; charset=utf-8"),
            ("a.json", "application/json"),
            ("a.js.map", "application/json"),
            ("a.svg", "image/svg+xml"),
            ("a.PNG", "image/png"),
            ("a.jpg", "image/jpeg"),
            ("a.jpeg", "image/jpeg"),
            ("a.gif", "image/gif"),
            ("a.webp", "image/webp"),
            ("a.avif", "image/avif"),
            ("a.ico", "image/x-icon"),
            ("a.txt", "text/plain; charset=utf-8"),
            ("a.md", "text/plain; charset=utf-8"),
            ("a.xml", "application/xml"),
            ("a.pdf", "application/pdf"),
            ("a.wasm", "application/wasm"),
            ("a.woff", "font/woff"),
            ("a.woff2", "font/woff2"),
            ("a.ttf", "font/ttf"),
            ("a.otf", "font/otf"),
            ("a.mp4", "video/mp4"),
            ("a.webm", "video/webm"),
            ("a.mp3", "audio/mpeg"),
            ("a.wav", "audio/wav"),
            ("a.bin", "application/octet-stream"),
            ("Makefile", "application/octet-stream"),
            ("a.html/readme", "application/octet-stream"),
            (".html", "application/octet-stream"),
        ] {
            assert_eq!(content_type(name), kind, "{name}");
        }
    }

    #[test]
    fn a_request_is_decided_by_host_then_method_then_token_and_path() {
        let tokens = tokens();
        let remote = RemoteHtmlStore::default();
        let host = Some("127.0.0.1:4100");
        assert_eq!(
            decide(
                &request("GET", "/tok/a.html", host),
                4100,
                &tokens,
                &remote,
                &DocumentStore::default()
            ),
            Ok(Decision::Worktree(Wanted {
                environment: None,
                path: "/w/app".into(),
                relative: "a.html".into(),
                head_only: false,
            }))
        );
        assert!(matches!(
            decide(
                &request("HEAD", "/tok/img/a.png", host),
                4100,
                &tokens,
                &remote,
                &DocumentStore::default()
            ),
            Ok(Decision::Worktree(Wanted {
                head_only: true,
                ..
            }))
        ));
        // The host is looked at first, so a stranger learns nothing of a token or a method.
        assert_eq!(
            decide(
                &request("POST", "/no/a.html", Some("evil:4100")),
                4100,
                &tokens,
                &remote,
                &DocumentStore::default()
            ),
            Err(403)
        );
        assert_eq!(
            decide(
                &request("GET", "/tok/a.html", None),
                4100,
                &tokens,
                &remote,
                &DocumentStore::default()
            ),
            Err(403)
        );
        for method in ["POST", "PUT", "DELETE", "OPTIONS", "get"] {
            assert_eq!(
                decide(
                    &request(method, "/tok/a.html", host),
                    4100,
                    &tokens,
                    &remote,
                    &DocumentStore::default()
                ),
                Err(405),
                "{method}"
            );
        }
        for target in [
            "/other/a.html",
            "/tok/../a.html",
            "/tok/",
            "/",
            "/tok/.env",
            "/tok/.git/config",
        ] {
            assert_eq!(
                decide(
                    &request("GET", target, host),
                    4100,
                    &tokens,
                    &remote,
                    &DocumentStore::default()
                ),
                Err(404),
                "{target}"
            );
        }
    }

    #[test]
    fn a_worktree_keeps_its_token_and_each_has_its_own() {
        let mut tokens = Tokens::default();
        assert_eq!(tokens.token_for(None, "/w/a", "one".into()), "one");
        assert_eq!(tokens.token_for(None, "/w/a", "two".into()), "one");
        assert_eq!(
            tokens.token_for(Some("srv"), "/w/a", "three".into()),
            "three"
        );
        assert_eq!(tokens.token_for(None, "/w/b", "four".into()), "four");
        assert_eq!(tokens.worktree_of("one"), Some((None, "/w/a".into())));
        assert_eq!(
            tokens.worktree_of("three"),
            Some((Some("srv".into()), "/w/a".into()))
        );
        assert_eq!(tokens.worktree_of("two"), None);
        assert_eq!(tokens.worktree_of(""), None);
    }

    #[test]
    fn a_new_token_is_random_hex() {
        let (a, b) = (new_token().unwrap(), new_token().unwrap());
        assert_eq!(a.len(), TOKEN_BYTES * 2);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn only_an_html_file_inside_the_worktree_is_opened() {
        for good in [
            "a.html",
            "docs/Report.HTML",
            "a b/あ.Html",
            "a.b/c.d.html",
            "a.htm",
            "docs/Report.HTM",
            "a b/あ.Htm",
            ".claude/worktrees/issue/tmp/diff-numbers-mock.html",
            ".claude/worktrees/x/a.HTM",
        ] {
            assert_eq!(check_html(good), Ok(()), "{good}");
        }
        for bad in [
            "a.html.txt",
            "a.htm.txt",
            "a.htmx",
            "html",
            "htm",
            "a.md",
            "docs/a.html/x.js",
            "docs/a.htm/x.js",
        ] {
            assert_eq!(check_html(bad), Err(NOT_HTML.into()), "{bad}");
        }
        for bad in [".claude/rules/a.md", ".claude/worktrees/x/tmp/a.md"] {
            assert_eq!(check_html(bad), Err(NOT_HTML.into()), "{bad}");
        }
        for hidden in [
            ".html",
            ".htm",
            ".a.htm",
            ".a.html",
            ".git/a.html",
            "a/.b/c.htm",
            ".claude/a.html",
            ".claude/rules/a.html",
            ".claude/worktrees/a.html",
            ".claude/worktrees/x/.env.html",
            ".claude/worktrees/x/.claude/a.html",
            ".claude/worktrees/.x/a.html",
        ] {
            assert_eq!(check_html(hidden), Err(HIDDEN_PART.into()), "{hidden}");
        }
        assert!(has_hidden_part(".claude/worktrees/x/.env"));
        assert!(!has_hidden_part(".claude/worktrees/x/tmp/a.html"));
        assert!(has_hidden_part("a/.claude/worktrees/x/a.html"));
        for bad in [
            "",
            "../a.html",
            "/a.html",
            "a//b.html",
            "a/./b.html",
            ".claude/worktrees//a.html",
            ".claude/worktrees/../a.html",
        ] {
            assert!(
                check_html(bad).is_err_and(|e| e != NOT_HTML && e != HIDDEN_PART),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_request_to_open_a_preview_holds_the_worktree_and_the_file_and_optional_terminal() {
        let wanted = json!({"path": "/w/app", "relative": "docs/a.html"});
        let push = open_push("/w/app", "docs/a.html", None).unwrap();
        assert_eq!(push.method, "preview.open");
        assert_eq!(push.params, wanted);
        assert_eq!(
            serde_json::from_value::<OpenParams>(push.params).unwrap(),
            OpenParams {
                path: "/w/app".into(),
                relative: "docs/a.html".into(),
                terminal: None,
            }
        );
        assert_eq!(
            open_fields("/w/app", "docs/a.html", None).unwrap(),
            std::collections::BTreeMap::from([
                ("path".to_owned(), "/w/app".to_owned()),
                ("relative".to_owned(), "docs/a.html".to_owned())
            ])
        );
        let push_t = open_push("/w/app", "docs/a.html", Some("term_abc")).unwrap();
        assert_eq!(
            push_t.params,
            json!({"path": "/w/app", "relative": "docs/a.html", "terminal": "term_abc"})
        );
        assert_eq!(
            open_fields("/w/app", "docs/a.html", Some("term_abc")).unwrap(),
            std::collections::BTreeMap::from([
                ("path".to_owned(), "/w/app".to_owned()),
                ("relative".to_owned(), "docs/a.html".to_owned()),
                ("terminal".to_owned(), "term_abc".to_owned()),
            ])
        );
        for bad in ["term_", "other_1", "term_a b", "term_a\nb", "term_../x"] {
            assert_eq!(
                open_push("/w/app", "docs/a.html", Some(bad)).unwrap_err(),
                BAD_TERMINAL,
                "{bad:?}"
            );
            assert_eq!(
                open_fields("/w/app", "docs/a.html", Some(bad)).unwrap_err(),
                BAD_TERMINAL,
                "{bad:?}"
            );
        }
        assert_eq!(OPEN_TARGET, "preview-open");
    }

    #[test]
    fn a_request_to_open_a_preview_is_checked_as_a_file_is_opened_in_the_browser() {
        let good = "/Users/a/ws/app";
        for relative in [
            "a.html",
            "docs/Report.HTML",
            "a b/あ.Html",
            ".claude/worktrees/x/tmp/a.html",
        ] {
            assert!(open_push(good, relative, None).is_ok(), "{relative}");
            assert!(open_fields(good, relative, None).is_ok(), "{relative}");
        }
        for relative in [
            ".a.html",
            ".git/a.html",
            "a/.b/c.html",
            ".claude/rules/a.html",
            ".claude/worktrees/x/.env.html",
        ] {
            assert_eq!(
                open_push(good, relative, None).unwrap_err(),
                HIDDEN_PART,
                "{relative}"
            );
            assert_eq!(
                open_fields(good, relative, None).unwrap_err(),
                HIDDEN_PART,
                "{relative}"
            );
        }
        for relative in ["a.htm", "a.md"] {
            assert_eq!(
                open_push(good, relative, None).unwrap_err(),
                NOT_HTML_PREVIEW,
                "{relative}"
            );
            assert_eq!(
                open_fields(good, relative, None).unwrap_err(),
                NOT_HTML_PREVIEW,
                "{relative}"
            );
        }
        for relative in ["", "../a.html", "/a.html", "a//b.html", "a/./b.html"] {
            assert!(
                open_push(good, relative, None).is_err_and(|e| e != NOT_HTML_PREVIEW),
                "{relative:?}"
            );
        }
        for path in ["", "w/app", "relative", "/w/a\nb", "/w/a\0b"] {
            assert_eq!(
                open_push(path, "a.html", None).unwrap_err(),
                NOT_WORKTREE,
                "{path:?}"
            );
            assert_eq!(
                open_fields(path, "a.html", None).unwrap_err(),
                NOT_WORKTREE,
                "{path:?}"
            );
        }
        let long = format!("/{}", "a".repeat(crate::orca_files::MAX_PATH - 1));
        assert!(open_push(&long, "a.html", None).is_ok());
        assert_eq!(
            open_push(&format!("{long}a"), "a.html", None).unwrap_err(),
            NOT_WORKTREE
        );
    }

    #[test]
    fn paste_of_reply_strips_control_chars_and_enforces_non_empty_and_limit() {
        assert_eq!(paste_of_reply("  \n\t ").unwrap_err(), "返信が空です");
        let pasted = paste_of_reply("line1\r\n\t\x1b[201~line2\x00").unwrap();
        assert_eq!(
            pasted,
            format!("{PASTE_START}line1\n [201~line2{PASTE_END}")
        );
        let max_body =
            crate::orca::TEXT_LIMIT - PASTE_START.chars().count() - PASTE_END.chars().count();
        assert!(paste_of_reply(&"a".repeat(max_body)).is_ok());
        assert!(paste_of_reply(&"a".repeat(max_body + 1)).is_err());
    }

    #[tokio::test]
    async fn deliver_preview_reply_checks_terminal_ssh_pin_listing_and_sends_paste() {
        let err = deliver_preview_reply(
            None,
            "bad",
            "ok",
            |_| Ok(()),
            async |_, _| Ok(true),
            async |_, _, _| Ok(()),
        )
        .await
        .unwrap_err();
        assert_eq!(err, BAD_TERMINAL);

        let err = deliver_preview_reply(
            Some("ssh:host"),
            "term_1",
            "ok",
            |_| Ok(()),
            async |_, _| Ok(true),
            async |_, _, _| Ok(()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("SSH"), "{err}");

        let err = deliver_preview_reply(
            Some("Studio"),
            "term_1",
            "ok",
            |_| Err("未ピン".into()),
            async |_, _| Ok(true),
            async |_, _, _| Ok(()),
        )
        .await
        .unwrap_err();
        assert_eq!(err, "未ピン");

        let err = deliver_preview_reply(
            None,
            "term_1",
            "ok",
            |_| Ok(()),
            async |_, _| Ok(false),
            async |_, _, _| Ok(()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("見つかりません"), "{err}");

        let sent = Arc::new(Mutex::new(None));
        let sent_ref = sent.clone();
        deliver_preview_reply(
            Some("Studio"),
            "term_ok",
            "hello",
            |_| Ok(()),
            async |_, _| Ok(true),
            async move |env, handle, paste| {
                *sent_ref.lock().unwrap() = Some((env.to_owned(), handle.to_owned(), paste));
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(
            *sent.lock().unwrap(),
            Some((
                "Studio".to_owned(),
                "term_ok".to_owned(),
                format!("{PASTE_START}hello{PASTE_END}")
            ))
        );

        let _guard = ReplyGuard::acquire("local", "term_busy").unwrap();
        assert!(ReplyGuard::acquire("local", "term_busy").is_err());
        drop(_guard);
        assert!(ReplyGuard::acquire("local", "term_busy").is_ok());
    }

    #[test]
    fn a_failed_open_says_what_each_way_answered() {
        let text = open_failed("サーバーが動いていません", "つなぎAIが動いていません");
        assert!(text.contains("サーバーが動いていません"), "{text}");
        assert!(text.contains("つなぎAIが動いていません"), "{text}");
        assert!(text.contains("プレビューを開けませんでした"), "{text}");
    }

    #[test]
    fn the_address_holds_the_port_the_token_and_the_escaped_path() {
        let preview = Preview {
            address: SocketAddr::from((Ipv4Addr::LOCALHOST, 4100)),
            tokens: Mutex::default(),
            remote_html: Mutex::default(),
            documents: Mutex::default(),
        };
        assert_eq!(
            preview.url("tok", "docs/a b.html"),
            "http://127.0.0.1:4100/tok/docs/a%20b.html"
        );
    }

    #[test]
    fn a_refusal_has_the_common_headers_and_no_body() {
        for (status, line) in [
            (400, "HTTP/1.1 400 Bad Request\r\n"),
            (403, "HTTP/1.1 403 Forbidden\r\n"),
            (404, "HTTP/1.1 404 Not Found\r\n"),
            (405, "HTTP/1.1 405 Method Not Allowed\r\n"),
            (502, "HTTP/1.1 502 Bad Gateway\r\n"),
            (500, "HTTP/1.1 404 Not Found\r\n"),
        ] {
            let text = refusal(status);
            assert!(text.starts_with(line), "{text}");
            assert!(text.contains("Content-Length: 0\r\n"));
            assert!(text.contains(COMMON_HEADERS));
            assert!(text.ends_with("\r\n\r\n"));
            assert_eq!(text.contains("Allow: GET, HEAD\r\n"), status == 405);
        }
    }

    struct Fake {
        files: HashMap<&'static str, Vec<u8>>,
        fail_on_chunk: Option<usize>,
        has_stat: bool,
        has_chunks: bool,
        chunks: usize,
        calls: Arc<Mutex<Vec<(String, Value)>>>,
    }

    impl Rpc for Fake {
        async fn call(&mut self, method: &str, params: Value) -> Result<Value, CallError> {
            self.calls
                .lock()
                .unwrap()
                .push((method.to_owned(), params.clone()));
            let failed = |shown: &str, detail: &str| CallError {
                shown: shown.into(),
                detail: detail.into(),
            };
            let name = params["relativePath"].as_str().unwrap_or_default();
            let Some(file) = self.files.get(name) else {
                return Err(failed("Orca がエラーを返しました", "ENOENT: no such file"));
            };
            match method {
                "files.stat" if !self.has_stat => Err(failed(
                    "Orca がエラーを返しました（method_not_found）",
                    "Unknown method: files.stat",
                )),
                "files.stat" => Ok(json!({"size": file.len()})),
                "files.readChunk" if !self.has_chunks => Err(failed(
                    "Orca がエラーを返しました（method_not_found）",
                    "Unknown method: files.readChunk",
                )),
                "files.readChunk" => {
                    self.chunks += 1;
                    if self.fail_on_chunk == Some(self.chunks - 1) {
                        return Err(failed("Orca に接続できません", ""));
                    }
                    let offset = usize::try_from(params["offset"].as_u64().unwrap()).unwrap();
                    let length = usize::try_from(params["length"].as_u64().unwrap()).unwrap();
                    let end = (offset + length).min(file.len());
                    let bytes = &file[offset.min(file.len())..end];
                    Ok(json!({
                        "contentBase64": STANDARD.encode(bytes),
                        "bytesRead": bytes.len(),
                        "eof": end >= file.len(),
                    }))
                }
                "files.readPreview" => Ok(json!({
                    "content": String::from_utf8(file.clone()).unwrap(),
                    "isBinary": false,
                })),
                _ => Err(failed("no answer", "")),
            }
        }
    }

    type Worktree = (Option<String>, String);

    #[derive(Default)]
    struct FakeOrca {
        files: HashMap<&'static str, Vec<u8>>,
        fail_on_chunk: Option<usize>,
        no_stat: bool,
        no_chunks: bool,
        calls: Arc<Mutex<Vec<(String, Value)>>>,
        asked: Arc<Mutex<Vec<Worktree>>>,
        replies: Arc<Mutex<Vec<AskedReply>>>,
        closed: Arc<Mutex<Vec<String>>>,
        reply_error: Option<String>,
        /// A reply waits here, as it waits for the owner's answer.
        gate: Option<Arc<tokio::sync::Notify>>,
    }

    type AskedReply = (String, DocumentBinding, Option<String>, String);

    impl FakeOrca {
        fn rpc(&self) -> Fake {
            Fake {
                files: self.files.clone(),
                fail_on_chunk: self.fail_on_chunk,
                has_stat: !self.no_stat,
                has_chunks: !self.no_chunks,
                chunks: 0,
                calls: Arc::clone(&self.calls),
            }
        }
    }

    impl Orca for FakeOrca {
        async fn reply(
            &self,
            token: &str,
            binding: DocumentBinding,
            label: Option<String>,
            text: String,
        ) -> Result<(), String> {
            self.replies
                .lock()
                .unwrap()
                .push((token.to_owned(), binding, label, text));
            if let Some(gate) = &self.gate {
                gate.notified().await;
            }
            self.reply_error.clone().map_or(Ok(()), Err)
        }

        fn close_window(&self, label: &str) {
            self.closed.lock().unwrap().push(label.to_owned());
        }

        async fn send(&self, wanted: Wanted, stream: &mut TcpStream) {
            self.asked
                .lock()
                .unwrap()
                .push((wanted.environment.clone(), wanted.path.clone()));
            let mut rpc = self.rpc();
            let _ = respond(
                &mut rpc,
                &wanted.path,
                &wanted.relative,
                wanted.head_only,
                stream,
            )
            .await;
        }
    }

    const PAGE: &[u8] = b"<!doctype html><title>a</title>";

    fn orca() -> FakeOrca {
        FakeOrca {
            files: HashMap::from([
                ("index.html", PAGE.to_vec()),
                ("img/a b.png", vec![0x89, b'P', b'N', b'G', 0, 255]),
                ("empty.css", Vec::new()),
            ]),
            ..FakeOrca::default()
        }
    }

    async fn serving(orca: FakeOrca) -> Arc<Preview> {
        let preview = start(orca).await.unwrap();
        preview.tokens().token_for(None, "/w/app", "tok".into());
        preview
    }

    async fn exchange(preview: &Preview, request: &str) -> (String, String, Vec<u8>) {
        let mut stream = TcpStream::connect(preview.address).await.unwrap();
        let request = request.replace("{port}", &preview.port().to_string());
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        let _ = stream.read_to_end(&mut answer).await;
        let end = answer
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("an answer with headers");
        let head = String::from_utf8(answer[..end].to_vec()).unwrap();
        let (status, headers) = head.split_once("\r\n").unwrap();
        (
            status.to_owned(),
            format!("{headers}\r\n"),
            answer[end + 4..].to_vec(),
        )
    }

    fn get(target: &str) -> String {
        format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n")
    }

    #[tokio::test]
    async fn a_file_of_the_worktree_is_served_with_its_headers() {
        let orca = orca();
        let (calls, asked) = (Arc::clone(&orca.calls), Arc::clone(&orca.asked));
        let preview = serving(orca).await;
        let (status, headers, body) = exchange(&preview, &get("/tok/index.html")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert_eq!(body, PAGE);
        assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(headers.contains(&format!("Content-Length: {}\r\n", PAGE.len())));
        assert!(headers.contains("Cache-Control: no-store\r\n"));
        assert!(headers.contains("X-Content-Type-Options: nosniff\r\n"));
        assert!(headers.contains("Referrer-Policy: no-referrer\r\n"));
        assert!(headers.contains("Connection: close\r\n"));
        assert_eq!(*asked.lock().unwrap(), [(None, "/w/app".to_owned())]);
        let calls = calls.lock().unwrap();
        let methods: Vec<&str> = calls.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(methods, ["files.stat", "files.readChunk"]);
        assert!(calls
            .iter()
            .all(|(_, p)| p["worktree"] == "path:/w/app" && p["relativePath"] == "index.html"));
    }

    #[tokio::test]
    async fn a_file_beside_the_page_is_served_by_its_escaped_path() {
        let preview = serving(orca()).await;
        let (status, headers, body) = exchange(&preview, &get("/tok/img/a%20b.png?v=1")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert_eq!(body, [0x89, b'P', b'N', b'G', 0, 255]);
        assert!(headers.contains("Content-Type: image/png\r\n"));
        let (status, headers, body) = exchange(&preview, &get("/tok/empty.css")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains("Content-Length: 0\r\n"));
        assert!(body.is_empty());
    }

    #[tokio::test]
    async fn a_head_gets_the_headers_and_no_body() {
        let orca = orca();
        let calls = Arc::clone(&orca.calls);
        let preview = serving(orca).await;
        let request = "HEAD /tok/index.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n";
        let (status, headers, body) = exchange(&preview, request).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", PAGE.len())));
        assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(body.is_empty());
        let calls = calls.lock().unwrap();
        let methods: Vec<&str> = calls.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(methods, ["files.stat"]);
    }

    #[tokio::test]
    async fn a_head_on_an_orca_without_stat_reads_the_file_for_its_size() {
        let orca = FakeOrca {
            no_stat: true,
            ..orca()
        };
        let calls = Arc::clone(&orca.calls);
        let preview = serving(orca).await;
        let request = "HEAD /tok/index.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n";
        let (status, headers, body) = exchange(&preview, request).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", PAGE.len())));
        assert!(body.is_empty());
        let calls = calls.lock().unwrap();
        let methods: Vec<&str> = calls.iter().map(|(m, _)| m.as_str()).collect();
        assert_eq!(methods, ["files.stat", "files.stat", "files.readPreview"]);
    }

    #[tokio::test]
    async fn a_head_for_a_file_that_is_not_there_is_not_found() {
        let preview = serving(orca()).await;
        let request = "HEAD /tok/gone.html HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n";
        let (status, _, body) = exchange(&preview, request).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert!(body.is_empty());
    }

    #[tokio::test]
    async fn the_worktree_stays_confirmed_after_a_file_that_is_not_there() {
        let plain = orca();
        for head_only in [false, true] {
            let mut out = Vec::new();
            let sent = respond(&mut plain.rpc(), "/w/app", "gone.html", head_only, &mut out).await;
            assert_eq!(sent, Err(404));
            assert!(!drops_confirmation(sent));
            assert!(out.starts_with(b"HTTP/1.1 404 Not Found\r\n"));
        }
        let failing = FakeOrca {
            fail_on_chunk: Some(0),
            ..plain
        };
        let mut out = Vec::new();
        let sent = respond(&mut failing.rpc(), "/w/app", "index.html", false, &mut out).await;
        assert_eq!(sent, Err(502));
        assert!(drops_confirmation(sent));
        let mut out = Vec::new();
        let sent = respond(&mut orca().rpc(), "/w/app", "index.html", false, &mut out).await;
        assert_eq!(sent, Ok(()));
        assert!(!drops_confirmation(sent));
    }

    #[tokio::test]
    async fn a_path_with_a_hidden_part_is_not_found_and_orca_is_not_asked() {
        let mut orca = orca();
        orca.files.insert(".env", b"SECRET=1".to_vec());
        orca.files.insert(".git/config", b"[core]".to_vec());
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        for target in [
            "/tok/.env",
            "/tok/%2Eenv",
            "/tok/.git/config",
            "/tok/img/.a.png",
        ] {
            let (status, _, body) = exchange(&preview, &get(target)).await;
            assert_eq!(status, "HTTP/1.1 404 Not Found", "{target}");
            assert!(body.is_empty());
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_wrong_token_is_not_found_and_orca_is_not_asked() {
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        for target in ["/nope/index.html", "/index.html", "/tok", "/"] {
            let (status, headers, body) = exchange(&preview, &get(target)).await;
            assert_eq!(status, "HTTP/1.1 404 Not Found", "{target}");
            assert!(headers.contains(COMMON_HEADERS));
            assert!(body.is_empty());
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_path_out_of_the_worktree_is_not_found_and_orca_is_not_asked() {
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        for target in [
            "/tok/../index.html",
            "/tok/%2e%2e/index.html",
            "/tok/%2E%2E%2Fetc/passwd",
            "/tok/%2Fetc/passwd",
            "/tok/img/",
            "/tok/",
            "/tok/a%00.html",
        ] {
            let (status, _, body) = exchange(&preview, &get(target)).await;
            assert_eq!(status, "HTTP/1.1 404 Not Found", "{target}");
            assert!(body.is_empty());
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_method_other_than_get_and_head_is_refused() {
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        for method in ["POST", "PUT", "DELETE", "OPTIONS"] {
            let request =
                format!("{method} /tok/index.html HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n");
            let (status, headers, body) = exchange(&preview, &request).await;
            assert_eq!(status, "HTTP/1.1 405 Method Not Allowed", "{method}");
            assert!(headers.contains("Allow: GET, HEAD\r\n"));
            assert!(body.is_empty());
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_host_that_is_not_the_servers_address_is_refused() {
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        for host in [
            "Host: localhost:{port}\r\n",
            "Host: evil.example\r\n",
            "Host: 127.0.0.1\r\n",
            "Host: 127.0.0.1:{port}\r\nHost: 127.0.0.1:{port}\r\n",
            "",
        ] {
            let request = format!("GET /tok/index.html HTTP/1.1\r\n{host}\r\n");
            let (status, _, body) = exchange(&preview, &request).await;
            assert_eq!(status, "HTTP/1.1 403 Forbidden", "{host:?}");
            assert!(body.is_empty());
        }
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn what_is_no_request_is_refused() {
        let preview = serving(orca()).await;
        let (status, _, _) = exchange(&preview, "hello\r\n\r\n").await;
        assert_eq!(status, "HTTP/1.1 400 Bad Request");
        let long = format!(
            "GET /tok/index.html HTTP/1.1\r\nX: {}\r\n\r\n",
            "a".repeat(MAX_HEAD)
        );
        let (status, _, _) = exchange(&preview, &long).await;
        assert_eq!(status, "HTTP/1.1 400 Bad Request");
    }

    #[tokio::test]
    async fn a_file_that_is_not_there_is_not_found() {
        let preview = serving(orca()).await;
        let (status, headers, body) = exchange(&preview, &get("/tok/gone.html")).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert!(headers.contains(COMMON_HEADERS));
        assert!(body.is_empty());
    }

    #[tokio::test]
    async fn a_read_that_fails_before_the_first_byte_is_a_bad_gateway() {
        let preview = serving(FakeOrca {
            fail_on_chunk: Some(0),
            ..orca()
        })
        .await;
        let (status, _, body) = exchange(&preview, &get("/tok/index.html")).await;
        assert_eq!(status, "HTTP/1.1 502 Bad Gateway");
        assert!(body.is_empty());
    }

    #[tokio::test]
    async fn a_read_that_fails_midway_ends_short_of_the_length() {
        let large = vec![b'x'; 400 * 1024];
        let mut orca = orca();
        orca.files.insert("large.js", large.clone());
        orca.fail_on_chunk = Some(1);
        let preview = serving(orca).await;
        let (status, headers, body) = exchange(&preview, &get("/tok/large.js")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", large.len())));
        assert!(body.len() < large.len());
        assert_eq!(body, large[..body.len()]);
    }

    #[tokio::test]
    async fn a_file_of_several_chunks_is_served_whole() {
        let large: Vec<u8> = (0..900 * 1024).map(|n| (n % 251) as u8).collect();
        let mut orca = orca();
        orca.files.insert("large.js", large.clone());
        let preview = serving(orca).await;
        let (status, headers, body) = exchange(&preview, &get("/tok/large.js")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", large.len())));
        assert_eq!(body, large);
    }

    #[tokio::test]
    async fn an_orca_without_chunks_is_read_by_the_preview() {
        let preview = serving(FakeOrca {
            no_chunks: true,
            ..orca()
        })
        .await;
        let (status, headers, body) = exchange(&preview, &get("/tok/index.html")).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", PAGE.len())));
        assert_eq!(body, PAGE);
    }

    #[tokio::test]
    async fn the_server_listens_on_this_machine_alone() {
        let preview = serving(orca()).await;
        assert_eq!(preview.address.ip(), Ipv4Addr::LOCALHOST);
        assert_ne!(preview.port(), 0);
    }

    #[test]
    fn remote_html_filename_sanitizes_hidden_or_invalid_names() {
        assert_eq!(
            remote_html_filename("/Users/me/Desktop/report.html"),
            "report.html"
        );
        assert_eq!(remote_html_filename("/tmp/PAGE.HTM"), "PAGE.HTM");
        assert_eq!(remote_html_filename("/tmp/a b.html"), "a b.html");
        assert_eq!(remote_html_filename("/tmp/.hidden.html"), "page.html");
        assert_eq!(remote_html_filename("/tmp/not_html.txt"), "page.html");
    }

    #[test]
    fn remote_html_store_evicts_oldest_and_matches_exact_filename() {
        let mut store = RemoteHtmlStore::default();
        for i in 0..=MAX_REMOTE_HTML {
            store.put(format!("t{i}"), format!("p{i}.html"), vec![i as u8]);
        }
        assert_eq!(store.get("t0", "p0.html"), None);
        assert_eq!(
            store.get(
                &format!("t{MAX_REMOTE_HTML}"),
                &format!("p{MAX_REMOTE_HTML}.html")
            ),
            Some(Arc::new(vec![MAX_REMOTE_HTML as u8]))
        );
        assert_eq!(
            store.get(&format!("t{MAX_REMOTE_HTML}"), "other.html"),
            None
        );
    }

    #[tokio::test]
    async fn a_remote_html_entry_is_served_only_at_its_token_and_filename() {
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        let body_bytes = b"<!doctype html><h1>remote outside</h1>".to_vec();
        let url = preview
            .register_remote_html("/Users/me/Desktop/my report.html", body_bytes.clone())
            .unwrap();
        let target = url
            .strip_prefix(&format!("http://127.0.0.1:{}", preview.port()))
            .unwrap();
        assert!(target.ends_with("/my%20report.html"), "{target}");

        let (status, headers, body) = exchange(&preview, &get(target)).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert_eq!(body, body_bytes);
        assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(headers.contains(&format!("Content-Length: {}\r\n", body_bytes.len())));
        assert!(headers.contains(COMMON_HEADERS));

        let head_req = format!("HEAD {target} HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n");
        let (status, headers, body) = exchange(&preview, &head_req).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains(&format!("Content-Length: {}\r\n", body_bytes.len())));
        assert!(body.is_empty());

        let token = target.strip_prefix('/').unwrap().split('/').next().unwrap();
        let (status, _, body) = exchange(&preview, &get(&format!("/{token}/other.html"))).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert!(body.is_empty());

        let bad_host = format!("GET {target} HTTP/1.1\r\nHost: evil.example:{{port}}\r\n\r\n");
        let (status, _, _) = exchange(&preview, &bad_host).await;
        assert_eq!(status, "HTTP/1.1 403 Forbidden");

        let bad_method = format!("POST {target} HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n");
        let (status, _, _) = exchange(&preview, &bad_method).await;
        assert_eq!(status, "HTTP/1.1 405 Method Not Allowed");

        assert!(asked.lock().unwrap().is_empty());
    }

    fn bound(terminal: Option<&str>, environment: Option<&str>) -> DocumentBinding {
        DocumentBinding {
            terminal: terminal.map(str::to_owned),
            environment: environment.map(str::to_owned),
        }
    }

    #[test]
    fn a_document_token_keeps_the_terminal_and_the_place_it_was_opened_for_until_it_is_forgotten() {
        let mut store = DocumentStore::default();
        let path = PathBuf::from("/Users/a/Documents/tsunagiai/skill/ABC-1/a.html");
        store
            .put(
                "tok".into(),
                path.clone(),
                bound(Some("term_1"), Some("pc-1")),
            )
            .unwrap();
        store
            .put("other".into(), "/d/b.html".into(), bound(None, None))
            .unwrap();
        assert_eq!(
            store.binding("tok"),
            Some(bound(Some("term_1"), Some("pc-1")))
        );
        assert_eq!(store.binding("other"), Some(bound(None, None)));
        assert_eq!(store.binding("nope"), None);
        assert_eq!(store.get("tok", "a.html"), Some(path.clone()));
        assert_eq!(store.get("tok", "b.html"), None);
        assert_eq!(store.token_of(&path), Some("tok".into()));

        // What the closing of the window does.
        assert!(store.forget("tok"));
        assert_eq!(store.binding("tok"), None);
        assert_eq!(store.get("tok", "a.html"), None);
        assert_eq!(store.token_of(&path), None);
        assert!(!store.forget("tok"));
        assert_eq!(store.binding("other"), Some(bound(None, None)));
    }

    #[test]
    fn no_more_than_the_limit_of_pages_are_open_at_once() {
        let mut store = DocumentStore::default();
        for n in 0..MAX_DOCUMENTS {
            store
                .put(
                    format!("t{n}"),
                    format!("/d/{n}.html").into(),
                    bound(None, None),
                )
                .unwrap();
        }
        assert_eq!(
            store.put("more".into(), "/d/more.html".into(), bound(None, None)),
            Err(TOO_MANY_DOCUMENTS.to_owned())
        );
        assert!(store.forget("t0"));
        assert!(store
            .put("more".into(), "/d/more.html".into(), bound(None, None))
            .is_ok());
    }

    #[test]
    fn only_an_html_file_is_opened_in_a_window() {
        assert!(check_document_name("report.html").is_ok());
        assert!(
            check_document_name("REPORT.HTM").is_ok() || check_document_name("REPORT.HTML").is_ok()
        );
        for bad in ["a.md", "a.txt", "a", ".hidden.html", ""] {
            assert!(check_document_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_document_is_decided_only_at_its_token_and_its_file_name() {
        let mut documents = DocumentStore::default();
        documents
            .put("doc".into(), "/d/a.html".into(), bound(None, None))
            .unwrap();
        let (tokens, remote) = (Tokens::default(), RemoteHtmlStore::default());
        let ask = |target: &str, method: &str| {
            decide(
                &request(method, target, Some("127.0.0.1:4100")),
                4100,
                &tokens,
                &remote,
                &documents,
            )
        };
        assert_eq!(
            ask("/doc/a.html", "GET"),
            Ok(Decision::Document {
                path: "/d/a.html".into(),
                head_only: false
            })
        );
        assert_eq!(
            ask("/doc/a.html", "HEAD"),
            Ok(Decision::Document {
                path: "/d/a.html".into(),
                head_only: true
            })
        );
        assert_eq!(ask("/doc/b.html", "GET"), Err(404));
        assert_eq!(ask("/other/a.html", "GET"), Err(404));
    }

    #[tokio::test]
    async fn a_page_of_documents_is_read_from_the_disk_at_its_token_and_is_gone_when_forgotten() {
        let dir = std::env::temp_dir().join(format!("tsunagiai-doc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("my report.html");
        std::fs::write(&file, b"<h1>one</h1>").unwrap();
        let orca = orca();
        let asked = Arc::clone(&orca.asked);
        let preview = serving(orca).await;
        let (token, url) = preview
            .register_document(&file, bound(Some("term_1"), None))
            .unwrap();
        let target = url
            .strip_prefix(&format!("http://127.0.0.1:{}", preview.port()))
            .unwrap()
            .to_owned();
        assert_eq!(target, format!("/{token}/my%20report.html"));

        let (status, headers, body) = exchange(&preview, &get(&target)).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert_eq!(body, b"<h1>one</h1>");
        assert!(headers.contains("Content-Type: text/html; charset=utf-8\r\n"));
        assert!(headers.contains(COMMON_HEADERS));

        // A page placed again is what the next load shows.
        std::fs::write(&file, b"<h1>two</h1>").unwrap();
        let (_, _, body) = exchange(&preview, &get(&target)).await;
        assert_eq!(body, b"<h1>two</h1>");

        let head_req = format!("HEAD {target} HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n\r\n");
        let (status, headers, body) = exchange(&preview, &head_req).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains("Content-Length: 12\r\n"));
        assert!(body.is_empty());

        assert!(preview.documents().forget(&token));
        let (status, _, _) = exchange(&preview, &get(&target)).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert_eq!(preview.documents().binding(&token), None);

        // The file gone while the window is open is a plain 404.
        let (token, url) = preview.register_document(&file, bound(None, None)).unwrap();
        std::fs::remove_file(&file).unwrap();
        let target = url
            .strip_prefix(&format!("http://127.0.0.1:{}", preview.port()))
            .unwrap();
        let (status, _, _) = exchange(&preview, &get(target)).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert!(preview.documents().forget(&token));
        assert!(asked.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn post(token: &str, body: &str, headers: &str) -> String {
        format!(
            "POST /{token}/reply HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    const JSON_FROM_PAGE: &str =
        "Origin: http://127.0.0.1:{port}\r\nContent-Type: application/json\r\n";

    /// A page of a window: its token, bound to a terminal, and the window it is shown in.
    fn page(preview: &Preview, terminal: Option<&str>) -> String {
        let (token, _) = preview
            .register_document(Path::new("/d/page.html"), bound(terminal, Some("pc-1")))
            .unwrap();
        preview.documents().0.get_mut(&token).unwrap().label = Some("document-9".into());
        token
    }

    #[test]
    fn a_post_is_decided_only_for_the_reply_of_a_token_that_is_held() {
        let mut documents = DocumentStore::default();
        documents
            .put(
                "doc".into(),
                "/d/a.html".into(),
                bound(Some("term_1"), None),
            )
            .unwrap();
        let (tokens, remote) = (Tokens::default(), RemoteHtmlStore::default());
        let ask = |target: &str| {
            decide(
                &request("POST", target, Some("127.0.0.1:4100")),
                4100,
                &tokens,
                &remote,
                &documents,
            )
        };
        assert_eq!(
            ask("/doc/reply"),
            Ok(Decision::Reply {
                token: "doc".into()
            })
        );
        assert_eq!(ask("/gone/reply"), Err(404));
        assert_eq!(ask("/doc/a.html"), Err(405));
        assert_eq!(ask("/doc/other"), Err(405));
    }

    #[tokio::test]
    async fn a_reply_of_a_page_is_pasted_by_the_app_and_then_its_window_is_closed_and_its_token_forgotten(
    ) {
        let orca = orca();
        let (replies, closed) = (Arc::clone(&orca.replies), Arc::clone(&orca.closed));
        let preview = serving(orca).await;
        let token = page(&preview, Some("term_1"));
        let body = r#"{"text":"A を選びます\n理由: 速い"}"#;
        let (status, headers, answer) =
            exchange(&preview, &post(&token, body, JSON_FROM_PAGE)).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        assert!(headers.contains("Content-Type: application/json; charset=utf-8\r\n"));
        assert_eq!(answer, br#"{"ok":true}"#);
        assert_eq!(
            *replies.lock().unwrap(),
            [(
                token.clone(),
                bound(Some("term_1"), Some("pc-1")),
                Some("document-9".to_owned()),
                "A を選びます\n理由: 速い".to_owned()
            )]
        );
        assert_eq!(*closed.lock().unwrap(), ["document-9"]);
        assert_eq!(preview.documents().binding(&token), None);
        let (status, _, _) = exchange(&preview, &post(&token, body, JSON_FROM_PAGE)).await;
        assert_eq!(status, "HTTP/1.1 404 Not Found");
        assert_eq!(replies.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_reply_that_cannot_be_pasted_is_told_to_the_page_and_the_window_and_token_stay() {
        let orca = FakeOrca {
            reply_error: Some("キャンセルしました".into()),
            ..orca()
        };
        let closed = Arc::clone(&orca.closed);
        let preview = serving(orca).await;
        let token = page(&preview, Some("term_1"));
        let (status, _, answer) =
            exchange(&preview, &post(&token, r#"{"text":"A"}"#, JSON_FROM_PAGE)).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        let answer: Value = serde_json::from_slice(&answer).unwrap();
        assert_eq!(
            answer,
            serde_json::json!({"ok": false, "error": "キャンセルしました"})
        );
        assert!(closed.lock().unwrap().is_empty());
        assert!(preview.documents().binding(&token).is_some());
        // Not left waiting for an owner who has answered.
        let (_, _, again) =
            exchange(&preview, &post(&token, r#"{"text":"B"}"#, JSON_FROM_PAGE)).await;
        assert_ne!(
            serde_json::from_slice::<Value>(&again).unwrap()["error"],
            REPLY_BUSY
        );
    }

    #[tokio::test]
    async fn a_token_that_is_not_held_a_body_that_is_too_big_or_not_one_text_and_a_stranger_are_refused_and_nothing_is_asked(
    ) {
        let orca = orca();
        let replies = Arc::clone(&orca.replies);
        let preview = serving(orca).await;
        let token = page(&preview, Some("term_1"));
        let refused = |what: &str, request: String, expect: &'static str| {
            let preview = &preview;
            let what = what.to_owned();
            async move {
                let (status, _, _) = exchange(preview, &request).await;
                assert_eq!(status, expect, "{what}");
            }
        };
        refused(
            "no such token",
            post("nope", r#"{"text":"A"}"#, JSON_FROM_PAGE),
            "HTTP/1.1 404 Not Found",
        )
        .await;
        let big = format!(r#"{{"text":"{}"}}"#, "a".repeat(MAX_REPLY_BODY));
        refused(
            "too big",
            post(&token, &big, JSON_FROM_PAGE),
            "HTTP/1.1 413 Payload Too Large",
        )
        .await;
        refused(
            "a number",
            post(&token, r#"{"text":1}"#, JSON_FROM_PAGE),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "a list",
            post(&token, r#"["A"]"#, JSON_FROM_PAGE),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "no text",
            post(&token, "{}", JSON_FROM_PAGE),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "an extra key",
            post(&token, r#"{"text":"A","keepOpen":true}"#, JSON_FROM_PAGE),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "not json",
            post(&token, "text=A", JSON_FROM_PAGE),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "a form",
            post(
                &token,
                r#"{"text":"A"}"#,
                "Origin: http://127.0.0.1:{port}\r\nContent-Type: text/plain\r\n",
            ),
            "HTTP/1.1 415 Unsupported Media Type",
        )
        .await;
        refused(
            "no type",
            post(
                &token,
                r#"{"text":"A"}"#,
                "Origin: http://127.0.0.1:{port}\r\n",
            ),
            "HTTP/1.1 415 Unsupported Media Type",
        )
        .await;
        refused(
            "another origin",
            post(
                &token,
                r#"{"text":"A"}"#,
                "Origin: https://evil.example\r\nContent-Type: application/json\r\n",
            ),
            "HTTP/1.1 403 Forbidden",
        )
        .await;
        refused(
            "no length",
            format!(
                "POST /{token}/reply HTTP/1.1\r\nHost: 127.0.0.1:{{port}}\r\n{JSON_FROM_PAGE}\r\n"
            ),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "chunked",
            post(
                &token,
                r#"{"text":"A"}"#,
                &format!("{JSON_FROM_PAGE}Transfer-Encoding: chunked\r\n"),
            ),
            "HTTP/1.1 400 Bad Request",
        )
        .await;
        refused(
            "another host",
            format!("POST /{token}/reply HTTP/1.1\r\nHost: evil.example\r\n{JSON_FROM_PAGE}Content-Length: 0\r\n\r\n"),
            "HTTP/1.1 403 Forbidden",
        )
        .await;
        assert!(replies.lock().unwrap().is_empty());
        assert!(preview.documents().binding(&token).is_some());
    }

    #[tokio::test]
    async fn a_text_that_is_too_long_and_a_page_with_no_terminal_get_a_reason_and_nothing_is_asked()
    {
        let orca = orca();
        let replies = Arc::clone(&orca.replies);
        let preview = serving(orca).await;
        let token = page(&preview, Some("term_1"));
        let long = format!(r#"{{"text":"{}"}}"#, "あ".repeat(MAX_REPLY_TEXT + 1));
        let (status, _, answer) = exchange(&preview, &post(&token, &long, JSON_FROM_PAGE)).await;
        assert_eq!(status, "HTTP/1.1 200 OK");
        let answer: Value = serde_json::from_slice(&answer).unwrap();
        assert_eq!(answer["ok"], false);
        assert!(answer["error"].as_str().unwrap().contains("長すぎます"));

        let loose = page(&preview, None);
        let (_, _, answer) =
            exchange(&preview, &post(&loose, r#"{"text":"A"}"#, JSON_FROM_PAGE)).await;
        let answer: Value = serde_json::from_slice(&answer).unwrap();
        assert_eq!(answer["error"], REPLY_NO_TERMINAL);
        assert!(replies.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_second_reply_while_the_owner_is_still_asked_is_told_to_wait() {
        let gate = Arc::new(tokio::sync::Notify::new());
        let orca = FakeOrca {
            gate: Some(Arc::clone(&gate)),
            ..orca()
        };
        let replies = Arc::clone(&orca.replies);
        let preview = serving(orca).await;
        let token = page(&preview, Some("term_1"));
        let first = {
            let (preview, token) = (Arc::clone(&preview), token.clone());
            tokio::spawn(async move {
                exchange(&preview, &post(&token, r#"{"text":"A"}"#, JSON_FROM_PAGE)).await
            })
        };
        while replies.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let (_, _, second) =
            exchange(&preview, &post(&token, r#"{"text":"B"}"#, JSON_FROM_PAGE)).await;
        let second: Value = serde_json::from_slice(&second).unwrap();
        assert_eq!(second["error"], REPLY_BUSY);
        gate.notify_one();
        let (_, _, first) = first.await.unwrap();
        assert_eq!(first, br#"{"ok":true}"#);
        assert_eq!(replies.lock().unwrap().len(), 1);
    }
}
