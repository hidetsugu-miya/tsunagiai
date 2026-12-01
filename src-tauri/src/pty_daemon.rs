//! Local PTY daemon (`tsunagiai-mcp --pty-daemon`, #1784 / #1783 Part 1).
//!
//! Keeps pseudo-terminals for plugin (A-51) and skill (A-32) development panes alive across
//! restarts of the main つなぎAI app. Clients connect over a Unix domain socket
//! (`pty-daemon.sock` in the app config directory, mode 0600) using a JSON-line protocol
//! (`list`, `start`, `attach`, `detach`, `input`, `resize`, `close`).

use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc as std_mpsc, Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    sync::Notify,
    time::timeout,
};

/// The socket file name inside the app config directory.
pub const SOCKET_FILE: &str = "pty-daemon.sock";
/// Protocol version returned by the daemon so callers can detect mismatches.
pub const PROTOCOL_VERSION: u32 = 1;
/// Default idle timeout before the daemon exits after all PTYs end and no clients remain.
pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// Maximum Unix domain socket path length (`sockaddr_un` holds 104 bytes on macOS with NUL).
#[cfg(unix)]
const MAX_SOCKET_PATH: usize = 100;
/// Maximum bytes kept in each session's scrollback ring buffer (512 KiB).
const SCROLLBACK_LIMIT: usize = 512 * 1024;
/// Maximum bytes accepted for a single incoming JSON request line.
#[cfg(unix)]
const MAX_REQUEST_LINE: usize = 1024 * 1024;
/// Maximum characters allowed in one `input` call (matches `claude_code.rs`).
const INPUT_LIMIT: usize = 100_000;
/// Maximum terminal dimension on either axis (matches `claude_code.rs`).
const SIZE_LIMIT: u16 = 1000;
/// Maximum length of a session id (matches `claude_code.rs`).
const ID_LIMIT: usize = 200;
/// Grace period between SIGTERM and SIGKILL when stopping a process group.
const GRACE: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(25);
const READ_BUFFER: usize = 16 * 1024;
/// How long to wait for the initial request line on a newly accepted connection.
#[cfg(unix)]
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// How long an unattached session's final snapshot and exit status are kept for a late `attach`.
#[cfg(unix)]
const ENDED_RETENTION: Duration = Duration::from_secs(5);

/// Returns `<config_dir>/pty-daemon.sock`.
pub fn socket_path(config_dir: &Path) -> PathBuf {
    config_dir.join(SOCKET_FILE)
}

/// CLI arguments parsed from `tsunagiai-mcp --pty-daemon [--socket <path>]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonArgs {
    pub socket: Option<PathBuf>,
}

/// Parses `--pty-daemon [--socket <path>]` when `--pty-daemon` is the first CLI argument.
pub fn mode_of(args: impl IntoIterator<Item = String>) -> Result<Option<DaemonArgs>, String> {
    let mut iter = args.into_iter();
    let Some(first) = iter.next() else {
        return Ok(None);
    };
    if first != "--pty-daemon" {
        return Ok(None);
    }
    let mut socket = None;
    while let Some(arg) = iter.next() {
        if arg == "--socket" {
            let value = iter
                .next()
                .ok_or_else(|| "--socket にはパスを指定してください".to_owned())?;
            if value.is_empty() {
                return Err("--socket のパスが空です".to_owned());
            }
            socket = Some(PathBuf::from(value));
        } else {
            return Err(format!("--pty-daemon の不明な引数です: {arg}"));
        }
    }
    Ok(Some(DaemonArgs { socket }))
}

/// Metadata of a running PTY session returned by `list`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct SessionInfo {
    pub id: String,
    pub agent: String,
    pub launch: u64,
    pub started_at: u64,
}

fn default_true() -> bool {
    true
}

/// A JSON-line request sent by a client to the PTY daemon.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    List,
    Start {
        id: String,
        agent: String,
        program: String,
        #[serde(default)]
        args: Vec<String>,
        cwd: String,
        #[serde(default)]
        env: Vec<(String, String)>,
        #[serde(default)]
        remove_env: Vec<String>,
        #[serde(default = "default_true")]
        remove_orca_env: bool,
        rows: u16,
        cols: u16,
    },
    Attach {
        id: String,
        #[serde(default)]
        launch: Option<u64>,
    },
    Detach {
        id: String,
    },
    Input {
        id: String,
        text: String,
    },
    Resize {
        id: String,
        rows: u16,
        cols: u16,
    },
    Close {
        id: String,
        #[serde(default)]
        launch: Option<u64>,
    },
}

/// A JSON-line response sent by the PTY daemon.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sessions: Option<Vec<SessionInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<String>,
}

impl Response {
    fn ok() -> Self {
        Self {
            ok: true,
            version: Some(PROTOCOL_VERSION),
            error: None,
            sessions: None,
            launch: None,
            agent: None,
            started_at: None,
            snapshot: None,
        }
    }

    fn err(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            version: Some(PROTOCOL_VERSION),
            error: Some(message.into()),
            sessions: None,
            launch: None,
            agent: None,
            started_at: None,
            snapshot: None,
        }
    }

    fn list(sessions: Vec<SessionInfo>) -> Self {
        Self {
            sessions: Some(sessions),
            ..Self::ok()
        }
    }

    fn started(launch: u64, started_at: u64) -> Self {
        Self {
            launch: Some(launch),
            started_at: Some(started_at),
            ..Self::ok()
        }
    }

    fn attached(launch: u64, agent: String, started_at: u64, snapshot: String) -> Self {
        Self {
            launch: Some(launch),
            agent: Some(agent),
            started_at: Some(started_at),
            snapshot: Some(snapshot),
            ..Self::ok()
        }
    }
}

/// A streaming event pushed over an attached socket after the initial `Response`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum StreamEvent {
    Output { data: String },
    Ended { clean: bool, message: String },
}

// ---- scrollback ring buffer ----

/// Bounded UTF-8 scrollback buffer. When capacity is exceeded, chunks are dropped from the front
/// in O(chunk length) while preserving valid UTF-8 character boundaries.
struct Scrollback {
    chunks: VecDeque<String>,
    total_bytes: usize,
    limit: usize,
}

impl Scrollback {
    fn new(limit: usize) -> Self {
        Self {
            chunks: VecDeque::new(),
            total_bytes: 0,
            limit,
        }
    }

    fn push(&mut self, data: &str) {
        if self.limit == 0 || data.is_empty() {
            return;
        }
        if data.len() >= self.limit {
            let start = ceil_char_boundary(data, data.len() - self.limit);
            self.chunks.clear();
            let tail = &data[start..];
            if tail.is_empty() {
                self.total_bytes = 0;
            } else {
                self.total_bytes = tail.len();
                self.chunks.push_back(tail.to_owned());
            }
            return;
        }
        self.total_bytes += data.len();
        self.chunks.push_back(data.to_owned());
        while self.total_bytes > self.limit {
            let excess = self.total_bytes - self.limit;
            let Some(front) = self.chunks.front_mut() else {
                self.total_bytes = 0;
                break;
            };
            if front.len() <= excess {
                self.total_bytes -= front.len();
                self.chunks.pop_front();
            } else {
                let cut = ceil_char_boundary(front, excess);
                if cut >= front.len() {
                    self.total_bytes -= front.len();
                    self.chunks.pop_front();
                } else {
                    front.drain(..cut);
                    self.total_bytes -= cut;
                    break;
                }
            }
        }
    }

    fn snapshot(&self) -> String {
        let mut out = String::with_capacity(self.total_bytes);
        for chunk in &self.chunks {
            out.push_str(chunk);
        }
        out
    }

    #[cfg(unix)]
    fn take_all(&mut self) -> Option<String> {
        if self.chunks.is_empty() {
            return None;
        }
        let out = self.snapshot();
        self.chunks.clear();
        self.total_bytes = 0;
        Some(out)
    }
}

/// Smallest index `>= index` that is a UTF-8 character boundary in `s`.
fn ceil_char_boundary(s: &str, index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    let mut i = index;
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

// ---- validation & PTY helpers ----

fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.chars().count() > ID_LIMIT || id.chars().any(char::is_control) {
        return Err("セッション ID が正しくありません".to_owned());
    }
    Ok(())
}

fn check_input(text: &str) -> Result<(), String> {
    if text.chars().count() > INPUT_LIMIT {
        return Err("一度に送れる文字数を超えています".to_owned());
    }
    Ok(())
}

fn check_size(rows: u16, cols: u16) -> Result<(), String> {
    let range = 1..=SIZE_LIMIT;
    if range.contains(&rows) && range.contains(&cols) {
        return Ok(());
    }
    Err("ターミナルの大きさが正しくありません".to_owned())
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

/// Decodes valid UTF-8 from `pending + bytes`, leaving an incomplete trailing sequence in
/// `pending` for the next read and replacing invalid bytes with U+FFFD (same as `claude_code.rs`).
fn take_text(pending: &mut Vec<u8>, bytes: &[u8]) -> String {
    pending.extend_from_slice(bytes);
    let mut text = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(all) => {
                text.push_str(all);
                pending.clear();
                return text;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&pending[..valid]));
                match e.error_len() {
                    Some(bad) => {
                        text.push('\u{FFFD}');
                        pending.drain(..valid + bad);
                    }
                    None => {
                        pending.drain(..valid);
                        return text;
                    }
                }
            }
        }
    }
}

fn agent_label(agent: &str) -> &str {
    match agent {
        "claude" => "Claude Code",
        "agy" => "Antigravity",
        other => other,
    }
}

fn ended_event(status: std::io::Result<portable_pty::ExitStatus>, agent: &str) -> StreamEvent {
    let clean = matches!(&status, Ok(status) if status.success());
    let name = agent_label(agent);
    let message = match status {
        Ok(status) if status.success() => format!("{name} が終わりました"),
        Ok(status) => match status.signal() {
            Some(signal) => format!("{name} が終わりました（{signal}）"),
            None => format!("{name} が終わりました（終了コード {}）", status.exit_code()),
        },
        Err(e) => format!("{name} の終わり方を読めません: {e}"),
    };
    StreamEvent::Ended { clean, message }
}

fn is_orca_env(name: &str) -> bool {
    name.starts_with("ORCA_") || name.starts_with("CLAUDE_CODE_MESSAGING_")
}

fn strip_orca_env(command: &mut CommandBuilder) {
    let names: Vec<String> = command
        .iter_full_env_as_str()
        .map(|(name, _)| name)
        .filter(|name| is_orca_env(name))
        .map(str::to_owned)
        .collect();
    for name in names {
        command.env_remove(name);
    }
}

#[cfg(unix)]
fn signal_group(pgid: i32, signal: i32) {
    // SAFETY: `kill` with a negative pid only sends a signal to a process group.
    unsafe {
        libc::kill(-pgid, signal);
    }
}

#[cfg(not(unix))]
fn signal_group(_pgid: i32, _signal: i32) {}

#[cfg(unix)]
const TERM: i32 = libc::SIGTERM;
#[cfg(unix)]
const KILL: i32 = libc::SIGKILL;
#[cfg(not(unix))]
const TERM: i32 = 15;
#[cfg(not(unix))]
const KILL: i32 = 9;

fn stop_group(pgid: i32, ended: &AtomicBool, grace: Duration) {
    if pgid <= 0 {
        return;
    }
    signal_group(pgid, TERM);
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline && !ended.load(Ordering::SeqCst) {
        std::thread::sleep(POLL);
    }
    signal_group(pgid, KILL);
}

fn stop_later(pgid: i32, ended: Arc<AtomicBool>) {
    std::thread::spawn(move || stop_group(pgid, &ended, GRACE));
}

// ---- daemon process spawning ----

/// Spawns `mcp_bin --pty-daemon --socket <config_dir/pty-daemon.sock>` in a detached Unix session
/// (`setsid`), with stdin/stdout/stderr redirected to `/dev/null`.
#[cfg(unix)]
pub fn spawn_daemon(mcp_bin: &Path, config_dir: &Path) -> Result<std::process::Child, String> {
    use std::os::unix::process::CommandExt;
    let sock = socket_path(config_dir);
    if sock.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(format!("ソケットの場所が長すぎます（{}）", sock.display()));
    }
    let mut command = std::process::Command::new(mcp_bin);
    command
        .arg("--pty-daemon")
        .arg("--socket")
        .arg(&sock)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // SAFETY: `setsid` is async-signal-safe and nothing else runs between fork and exec.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    command
        .spawn()
        .map_err(|e| format!("PTY デーモンを起動できません: {e}"))
}

#[cfg(not(unix))]
pub fn spawn_daemon(_mcp_bin: &Path, _config_dir: &Path) -> Result<std::process::Child, String> {
    Err("この OS では PTY デーモンを使えません".to_owned())
}

// ---- session management (unix) ----

#[cfg(unix)]
struct SubscriberQueue {
    pending: Scrollback,
    ended: Option<StreamEvent>,
    closed: bool,
}

#[cfg(unix)]
struct Subscriber {
    id: u64,
    queue: Arc<Mutex<SubscriberQueue>>,
    notify: Arc<Notify>,
}

#[cfg(unix)]
fn close_subscriber(sub: Subscriber) {
    let mut q = sub.queue.lock().unwrap_or_else(|e| e.into_inner());
    q.closed = true;
    drop(q);
    sub.notify.notify_one();
}

#[cfg(unix)]
struct OutputState {
    scrollback: Scrollback,
    subscriber: Option<Subscriber>,
    ended: Option<StreamEvent>,
}

#[cfg(unix)]
struct Session {
    id: String,
    agent: String,
    launch: u64,
    started_at: u64,
    master: Mutex<Box<dyn MasterPty + Send>>,
    input: std_mpsc::Sender<String>,
    pgid: i32,
    ended: Arc<AtomicBool>,
    output: Arc<Mutex<OutputState>>,
}

#[cfg(unix)]
struct FinishedSession {
    agent: String,
    launch: u64,
    started_at: u64,
    snapshot: String,
    ended: StreamEvent,
    finished_at: Instant,
}

#[cfg(unix)]
struct SessionStore {
    running: HashMap<String, Arc<Session>>,
    finished: HashMap<String, FinishedSession>,
}

#[cfg(unix)]
impl SessionStore {
    fn purge_expired(&mut self) {
        self.finished
            .retain(|_, f| f.finished_at.elapsed() <= ENDED_RETENTION);
    }
}

#[cfg(unix)]
enum AttachResult {
    Live {
        session: Arc<Session>,
        attach_id: u64,
        response: Response,
        queue: Arc<Mutex<SubscriberQueue>>,
        notify: Arc<Notify>,
    },
    AlreadyEnded {
        response: Response,
        ended: StreamEvent,
    },
}

#[cfg(unix)]
struct StartParams {
    id: String,
    agent: String,
    program: String,
    args: Vec<String>,
    cwd: String,
    env: Vec<(String, String)>,
    remove_env: Vec<String>,
    remove_orca_env: bool,
    rows: u16,
    cols: u16,
}

#[cfg(unix)]
struct DaemonState {
    sessions: Mutex<SessionStore>,
    next_launch: AtomicU64,
    next_attach: AtomicU64,
    active_clients: AtomicUsize,
    idle_notify: Notify,
}

#[cfg(unix)]
impl DaemonState {
    fn new() -> Self {
        Self {
            sessions: Mutex::new(SessionStore {
                running: HashMap::new(),
                finished: HashMap::new(),
            }),
            next_launch: AtomicU64::new(0),
            next_attach: AtomicU64::new(0),
            active_clients: AtomicUsize::new(0),
            idle_notify: Notify::new(),
        }
    }

    fn lock_sessions(&self) -> std::sync::MutexGuard<'_, SessionStore> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn is_idle(&self) -> bool {
        self.active_clients.load(Ordering::SeqCst) == 0 && self.lock_sessions().running.is_empty()
    }

    fn list(&self) -> Vec<SessionInfo> {
        let mut items: Vec<SessionInfo> = self
            .lock_sessions()
            .running
            .values()
            .map(|s| SessionInfo {
                id: s.id.clone(),
                agent: s.agent.clone(),
                launch: s.launch,
                started_at: s.started_at,
            })
            .collect();
        items.sort_by_key(|s| s.launch);
        items
    }

    fn start(self: &Arc<Self>, params: StartParams) -> Result<(u64, u64), String> {
        check_id(&params.id)?;
        check_size(params.rows, params.cols)?;
        if params.program.is_empty() {
            return Err("起動するコマンドが空です".to_owned());
        }
        if params.cwd.is_empty() {
            return Err("作業フォルダが空です".to_owned());
        }

        let size = PtySize {
            rows: params.rows,
            cols: params.cols,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|e| format!("疑似端末を開けません: {e}"))?;

        let mut command = CommandBuilder::new(&params.program);
        command.args(&params.args);
        command.cwd(&params.cwd);
        if params.remove_orca_env {
            strip_orca_env(&mut command);
        }
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        for name in &params.remove_env {
            command.env_remove(name);
        }
        for (name, value) in &params.env {
            command.env(name, value);
        }

        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("{} を起動できません: {e}", agent_label(&params.agent)))?;
        drop(pair.slave);

        let pgid = child
            .process_id()
            .and_then(|pid| i32::try_from(pid).ok())
            .unwrap_or(0);
        let ended = Arc::new(AtomicBool::new(false));
        let opened = pair
            .master
            .try_clone_reader()
            .and_then(|reader| pair.master.take_writer().map(|writer| (reader, writer)));
        let (reader, mut writer) = match opened {
            Ok(opened) => opened,
            Err(e) => {
                stop_later(pgid, ended);
                return Err(format!("疑似端末を読めません: {e}"));
            }
        };

        let (input_tx, input_rx) = std_mpsc::channel::<String>();
        std::thread::spawn(move || {
            for text in input_rx {
                if writer
                    .write_all(text.as_bytes())
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });

        let launch = self.next_launch.fetch_add(1, Ordering::SeqCst) + 1;
        let started_at = now_millis();
        let output = Arc::new(Mutex::new(OutputState {
            scrollback: Scrollback::new(SCROLLBACK_LIMIT),
            subscriber: None,
            ended: None,
        }));
        let session = Arc::new(Session {
            id: params.id.clone(),
            agent: params.agent.clone(),
            launch,
            started_at,
            master: Mutex::new(pair.master),
            input: input_tx,
            pgid,
            ended: ended.clone(),
            output: output.clone(),
        });

        let old = {
            let mut store = self.lock_sessions();
            store.purge_expired();
            store.finished.remove(&params.id);
            store.running.insert(params.id.clone(), session)
        };
        if let Some(old) = old {
            stop_later(old.pgid, old.ended.clone());
        }
        self.idle_notify.notify_one();

        let state = Arc::clone(self);
        let id = params.id;
        let agent = params.agent;
        std::thread::spawn(move || {
            run_reader(reader, child, &state, &id, launch, &agent, &ended, &output);
        });

        Ok((launch, started_at))
    }

    fn attach(&self, id: &str, expected_launch: Option<u64>) -> Result<AttachResult, String> {
        check_id(id)?;
        let session = {
            let mut store = self.lock_sessions();
            store.purge_expired();
            if let Some(session) = store.running.get(id) {
                if expected_launch.is_some_and(|l| session.launch != l) {
                    return Err("セッションが見つかりません".to_owned());
                }
                Arc::clone(session)
            } else if let Some(finished) = store.finished.get(id) {
                if expected_launch.is_some_and(|l| finished.launch != l) {
                    return Err("セッションが見つかりません".to_owned());
                }
                let finished = store.finished.remove(id).unwrap();
                let resp = Response::attached(
                    finished.launch,
                    finished.agent,
                    finished.started_at,
                    finished.snapshot,
                );
                return Ok(AttachResult::AlreadyEnded {
                    response: resp,
                    ended: finished.ended,
                });
            } else {
                return Err("セッションが見つかりません".to_owned());
            }
        };
        let attach_id = self.next_attach.fetch_add(1, Ordering::SeqCst) + 1;
        let queue = Arc::new(Mutex::new(SubscriberQueue {
            pending: Scrollback::new(SCROLLBACK_LIMIT),
            ended: None,
            closed: false,
        }));
        let notify = Arc::new(Notify::new());
        let (snapshot, already_ended, old_sub) = {
            let mut out = session.output.lock().unwrap_or_else(|e| e.into_inner());
            let snap = out.scrollback.snapshot();
            if let Some(ended) = out.ended.clone() {
                (snap, Some(ended), None)
            } else {
                let old = out.subscriber.replace(Subscriber {
                    id: attach_id,
                    queue: Arc::clone(&queue),
                    notify: Arc::clone(&notify),
                });
                (snap, None, old)
            }
        };
        if let Some(old) = old_sub {
            close_subscriber(old);
        }
        let resp = Response::attached(
            session.launch,
            session.agent.clone(),
            session.started_at,
            snapshot,
        );
        if let Some(ended) = already_ended {
            let mut store = self.lock_sessions();
            if store
                .finished
                .get(id)
                .is_some_and(|f| f.launch == session.launch)
            {
                store.finished.remove(id);
            }
            return Ok(AttachResult::AlreadyEnded {
                response: resp,
                ended,
            });
        }
        Ok(AttachResult::Live {
            session,
            attach_id,
            response: resp,
            queue,
            notify,
        })
    }

    fn detach(&self, id: &str) -> Result<(), String> {
        check_id(id)?;
        let session = self.lock_sessions().running.get(id).cloned();
        if let Some(session) = session {
            let old = {
                let mut out = session.output.lock().unwrap_or_else(|e| e.into_inner());
                out.subscriber.take()
            };
            if let Some(old) = old {
                close_subscriber(old);
            }
        }
        Ok(())
    }

    fn input(&self, id: &str, text: String) -> Result<(), String> {
        check_id(id)?;
        check_input(&text)?;
        let session = self.lock_sessions().running.get(id).cloned();
        let Some(session) = session else {
            return Err("セッションが見つかりません".to_owned());
        };
        session
            .input
            .send(text)
            .map_err(|_| "セッションはすでに終了しています".to_owned())
    }

    fn resize(&self, id: &str, rows: u16, cols: u16) -> Result<(), String> {
        check_id(id)?;
        check_size(rows, cols)?;
        let session = self.lock_sessions().running.get(id).cloned();
        let Some(session) = session else {
            return Err("セッションが見つかりません".to_owned());
        };
        let master = session.master.lock().unwrap_or_else(|e| e.into_inner());
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("疑似端末の大きさを変えられません: {e}"))
    }

    fn close(&self, id: &str, launch: Option<u64>) -> Result<(), String> {
        check_id(id)?;
        let removed = {
            let mut store = self.lock_sessions();
            if store
                .finished
                .get(id)
                .is_some_and(|f| launch.is_none_or(|l| f.launch == l))
            {
                store.finished.remove(id);
            }
            let matches = store
                .running
                .get(id)
                .is_some_and(|s| launch.is_none_or(|l| s.launch == l));
            if matches {
                store.running.remove(id)
            } else {
                None
            }
        };
        if let Some(session) = removed {
            stop_later(session.pgid, session.ended.clone());
            self.idle_notify.notify_one();
        }
        Ok(())
    }

    fn finish(
        &self,
        id: &str,
        launch: u64,
        snapshot: String,
        ended: StreamEvent,
        had_subscriber: bool,
    ) {
        let mut store = self.lock_sessions();
        store.purge_expired();
        if store.running.get(id).is_some_and(|s| s.launch == launch) {
            if let Some(session) = store.running.remove(id) {
                if !had_subscriber {
                    store.finished.insert(
                        id.to_owned(),
                        FinishedSession {
                            agent: session.agent.clone(),
                            launch: session.launch,
                            started_at: session.started_at,
                            snapshot,
                            ended,
                            finished_at: Instant::now(),
                        },
                    );
                }
            }
        }
        drop(store);
        self.idle_notify.notify_one();
    }
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn run_reader(
    mut reader: Box<dyn Read + Send>,
    mut child: Box<dyn portable_pty::Child + Send + Sync>,
    state: &DaemonState,
    id: &str,
    launch: u64,
    agent: &str,
    ended: &AtomicBool,
    output: &Mutex<OutputState>,
) {
    let mut buffer = vec![0u8; READ_BUFFER];
    let mut pending = Vec::new();
    loop {
        match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let data = take_text(&mut pending, &buffer[..n]);
                if !data.is_empty() {
                    push_output(output, data);
                }
            }
        }
    }
    if !pending.is_empty() {
        let data = String::from_utf8_lossy(&pending).into_owned();
        push_output(output, data);
    }
    let status = child.wait();
    ended.store(true, Ordering::SeqCst);
    let end_event = ended_event(status, agent);
    let (snapshot, had_subscriber) = {
        let mut out = output.lock().unwrap_or_else(|e| e.into_inner());
        out.ended = Some(end_event.clone());
        if let Some(sub) = out.subscriber.take() {
            let mut q = sub.queue.lock().unwrap_or_else(|e| e.into_inner());
            q.ended = Some(end_event.clone());
            drop(q);
            sub.notify.notify_one();
            (String::new(), true)
        } else {
            (out.scrollback.snapshot(), false)
        }
    };
    state.finish(id, launch, snapshot, end_event, had_subscriber);
}

#[cfg(unix)]
fn push_output(output: &Mutex<OutputState>, data: String) {
    let mut out = output.lock().unwrap_or_else(|e| e.into_inner());
    out.scrollback.push(&data);
    let mut drop_sub = false;
    if let Some(sub) = &out.subscriber {
        let mut q = sub.queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.closed {
            drop_sub = true;
        } else {
            q.pending.push(&data);
            drop(q);
            sub.notify.notify_one();
        }
    }
    if drop_sub {
        out.subscriber = None;
    }
}

// ---- Unix socket server ----

/// Binds the Unix domain socket at `path` (mode 0600).
/// Refuses paths over 100 bytes, refuses to replace a live daemon's socket, and refuses to overwrite non-socket files or symlinks.
#[cfg(unix)]
pub fn bind(path: &Path) -> Result<UnixListener, String> {
    use std::{
        fs,
        os::unix::{
            fs::{FileTypeExt, PermissionsExt},
            net::UnixStream as StdUnixStream,
        },
    };
    if path.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(format!("ソケットの場所が長すぎます（{}）", path.display()));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("{} を作れません: {e}", parent.display()))?;
    }
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_socket() => {
            if StdUnixStream::connect(path).is_ok() {
                return Err(format!(
                    "すでに別の PTY デーモンが動いています（{}）",
                    path.display()
                ));
            }
            fs::remove_file(path)
                .map_err(|e| format!("古いソケット {} を消せません: {e}", path.display()))?;
        }
        Ok(_) => {
            return Err(format!(
                "{} にソケット以外のファイルがあります",
                path.display()
            ));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{} を調べられません: {e}", path.display())),
    }
    let listener = UnixListener::bind(path)
        .map_err(|e| format!("ソケット {} を開けません: {e}", path.display()))?;
    if let Err(e) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
        let _ = fs::remove_file(path);
        return Err(format!("ソケットの権限を決められません: {e}"));
    }
    Ok(listener)
}

#[cfg(unix)]
fn socket_identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_socket() {
        Some((meta.dev(), meta.ino()))
    } else {
        None
    }
}

#[cfg(unix)]
fn remove_socket_if_owned(path: &Path, expected: Option<(u64, u64)>) {
    if let Some(expected) = expected {
        if socket_identity(path) == Some(expected) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(unix)]
fn is_same_uid(stream: &UnixStream) -> bool {
    let Ok(cred) = stream.peer_cred() else {
        return false;
    };
    // SAFETY: `geteuid` has no preconditions and always succeeds.
    let my_uid = unsafe { libc::geteuid() };
    cred.uid() == my_uid
}

#[cfg(unix)]
struct ClientGuard {
    state: Arc<DaemonState>,
}

#[cfg(unix)]
impl Drop for ClientGuard {
    fn drop(&mut self) {
        self.state.active_clients.fetch_sub(1, Ordering::SeqCst);
        self.state.idle_notify.notify_one();
    }
}

#[cfg(unix)]
async fn read_line_opt<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    limit: usize,
) -> Result<Option<Vec<u8>>, String> {
    let mut line = Vec::new();
    let mut limited = reader.take(limit as u64 + 1);
    let n = limited
        .read_until(b'\n', &mut line)
        .await
        .map_err(|e| format!("読めませんでした: {e}"))?;
    if n == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
    }
    if line.len() > limit {
        return Err("文が大きすぎます".to_owned());
    }
    Ok(Some(line))
}

#[cfg(unix)]
async fn write_json_line<W: AsyncWriteExt + Unpin>(
    writer: &mut W,
    value: &impl Serialize,
) -> Result<(), String> {
    let mut line = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    line.push(b'\n');
    writer
        .write_all(&line)
        .await
        .map_err(|e| format!("書き込めませんでした: {e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("書き込めませんでした: {e}"))
}

#[cfg(unix)]
async fn serve_client(stream: UnixStream, state: Arc<DaemonState>, _guard: ClientGuard) {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);
    let line = match timeout(
        REQUEST_TIMEOUT,
        read_line_opt(&mut reader, MAX_REQUEST_LINE),
    )
    .await
    {
        Err(_) => {
            let _ = write_json_line(
                &mut write_half,
                &Response::err("要求が時間内に届きませんでした"),
            )
            .await;
            return;
        }
        Ok(Err(e)) => {
            let _ = write_json_line(&mut write_half, &Response::err(e)).await;
            return;
        }
        Ok(Ok(None)) => return,
        Ok(Ok(Some(line))) => line,
    };

    let request = match serde_json::from_slice::<Request>(&line) {
        Ok(req) => req,
        Err(_) => {
            let _ =
                write_json_line(&mut write_half, &Response::err("要求を読めませんでした")).await;
            return;
        }
    };

    match request {
        Request::List => {
            let _ = write_json_line(&mut write_half, &Response::list(state.list())).await;
        }
        Request::Start {
            id,
            agent,
            program,
            args,
            cwd,
            env,
            remove_env,
            remove_orca_env,
            rows,
            cols,
        } => {
            let params = StartParams {
                id,
                agent,
                program,
                args,
                cwd,
                env,
                remove_env,
                remove_orca_env,
                rows,
                cols,
            };
            let state_bg = Arc::clone(&state);
            let res = tokio::task::spawn_blocking(move || state_bg.start(params))
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r);
            let resp = match res {
                Ok((launch, started_at)) => Response::started(launch, started_at),
                Err(e) => Response::err(e),
            };
            let _ = write_json_line(&mut write_half, &resp).await;
        }
        Request::Attach { id, launch } => match state.attach(&id, launch) {
            Err(e) => {
                let _ = write_json_line(&mut write_half, &Response::err(e)).await;
            }
            Ok(AttachResult::AlreadyEnded { response, ended }) => {
                if write_json_line(&mut write_half, &response).await.is_ok() {
                    let _ = write_json_line(&mut write_half, &ended).await;
                }
            }
            Ok(AttachResult::Live {
                session,
                attach_id,
                response: initial,
                queue,
                notify,
            }) => {
                if write_json_line(&mut write_half, &initial).await.is_err() {
                    clear_subscriber(&session, attach_id);
                    return;
                }
                loop {
                    tokio::select! {
                        event = next_subscriber_event(&queue, &notify) => {
                            match event {
                                Some(ev) => {
                                    let is_ended = matches!(ev, StreamEvent::Ended { .. });
                                    if write_json_line(&mut write_half, &ev).await.is_err() || is_ended {
                                        break;
                                    }
                                }
                                None => break,
                            }
                        }
                        client_msg = read_line_opt(&mut reader, MAX_REQUEST_LINE) => {
                            match client_msg {
                                Ok(Some(bytes)) => {
                                    if matches!(serde_json::from_slice::<Request>(&bytes), Ok(Request::Detach { .. })) {
                                        let _ = write_json_line(&mut write_half, &Response::ok()).await;
                                        break;
                                    }
                                }
                                Ok(None) | Err(_) => break,
                            }
                        }
                    }
                }
                {
                    let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
                    q.closed = true;
                }
                clear_subscriber(&session, attach_id);
            }
        },
        Request::Detach { id } => {
            let resp = match state.detach(&id) {
                Ok(()) => Response::ok(),
                Err(e) => Response::err(e),
            };
            let _ = write_json_line(&mut write_half, &resp).await;
        }
        Request::Input { id, text } => {
            let resp = match state.input(&id, text) {
                Ok(()) => Response::ok(),
                Err(e) => Response::err(e),
            };
            let _ = write_json_line(&mut write_half, &resp).await;
        }
        Request::Resize { id, rows, cols } => {
            let resp = match state.resize(&id, rows, cols) {
                Ok(()) => Response::ok(),
                Err(e) => Response::err(e),
            };
            let _ = write_json_line(&mut write_half, &resp).await;
        }
        Request::Close { id, launch } => {
            let resp = match state.close(&id, launch) {
                Ok(()) => Response::ok(),
                Err(e) => Response::err(e),
            };
            let _ = write_json_line(&mut write_half, &resp).await;
        }
    }
    let _ = write_half.shutdown().await;
}

#[cfg(unix)]
async fn next_subscriber_event(
    queue: &Mutex<SubscriberQueue>,
    notify: &Notify,
) -> Option<StreamEvent> {
    loop {
        let notified = notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        {
            let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(data) = q.pending.take_all() {
                return Some(StreamEvent::Output { data });
            }
            if let Some(ended) = q.ended.take() {
                return Some(ended);
            }
            if q.closed {
                return None;
            }
        }
        notified.await;
    }
}

#[cfg(unix)]
fn clear_subscriber(session: &Session, attach_id: u64) {
    let old = {
        let mut out = session.output.lock().unwrap_or_else(|e| e.into_inner());
        if out.subscriber.as_ref().is_some_and(|s| s.id == attach_id) {
            out.subscriber.take()
        } else {
            None
        }
    };
    if let Some(sub) = old {
        close_subscriber(sub);
    }
}

/// Runs the accept loop on an already bound `UnixListener` until the daemon becomes idle for
/// `idle_timeout`, then removes `socket_path` if it still points to the same `(dev, ino)` socket.
#[cfg(unix)]
pub async fn serve_listener(listener: UnixListener, socket_path: PathBuf, idle_timeout: Duration) {
    let owned_socket = socket_identity(&socket_path);
    let state = Arc::new(DaemonState::new());
    loop {
        if state.is_idle() {
            let sleep = tokio::time::sleep(idle_timeout);
            tokio::pin!(sleep);
            tokio::select! {
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _)) => {
                            if !is_same_uid(&stream) {
                                continue;
                            }
                            state.active_clients.fetch_add(1, Ordering::SeqCst);
                            let guard = ClientGuard { state: Arc::clone(&state) };
                            tokio::spawn(serve_client(stream, Arc::clone(&state), guard));
                        }
                        Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                    }
                }
                _ = &mut sleep => {
                    if state.is_idle() {
                        break;
                    }
                }
                _ = state.idle_notify.notified() => {}
            }
        } else {
            tokio::select! {
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _)) => {
                            if !is_same_uid(&stream) {
                                continue;
                            }
                            state.active_clients.fetch_add(1, Ordering::SeqCst);
                            let guard = ClientGuard { state: Arc::clone(&state) };
                            tokio::spawn(serve_client(stream, Arc::clone(&state), guard));
                        }
                        Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                    }
                }
                _ = state.idle_notify.notified() => {}
            }
        }
    }
    drop(listener);
    remove_socket_if_owned(&socket_path, owned_socket);
}

/// Binds `socket_path` and serves requests until idle for `idle_timeout`.
#[cfg(unix)]
pub async fn serve(socket_path: &Path, idle_timeout: Duration) -> Result<(), String> {
    let listener = bind(socket_path)?;
    serve_listener(listener, socket_path.to_path_buf(), idle_timeout).await;
    Ok(())
}

#[cfg(not(unix))]
pub async fn serve(_socket_path: &Path, _idle_timeout: Duration) -> Result<(), String> {
    Err("この OS では PTY デーモンを使えません".to_owned())
}

/// CLI entrypoint for `tsunagiai-mcp --pty-daemon`. Returns the process exit code.
pub fn run_cli(args: DaemonArgs) -> i32 {
    let path = match args.socket {
        Some(path) => path,
        None => match crate::identity::config_dir() {
            Ok(dir) => socket_path(&dir),
            Err(e) => {
                eprintln!("{e}");
                return 1;
            }
        },
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("{e}");
            return 1;
        }
    };
    match runtime.block_on(serve(&path, DEFAULT_IDLE_TIMEOUT)) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_of_parses_pty_daemon_and_optional_socket() {
        let args = |list: &[&str]| list.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(mode_of(args(&[])), Ok(None));
        assert_eq!(mode_of(args(&["--calendar"])), Ok(None));
        assert_eq!(mode_of(args(&["--other", "--pty-daemon"])), Ok(None));
        assert_eq!(
            mode_of(args(&["--pty-daemon"])),
            Ok(Some(DaemonArgs { socket: None }))
        );
        assert_eq!(
            mode_of(args(&["--pty-daemon", "--socket", "/tmp/p.sock"])),
            Ok(Some(DaemonArgs {
                socket: Some(PathBuf::from("/tmp/p.sock"))
            }))
        );
        assert!(mode_of(args(&["--pty-daemon", "--socket"])).is_err());
        assert!(mode_of(args(&["--pty-daemon", "--socket", ""])).is_err());
        assert!(mode_of(args(&["--pty-daemon", "--unknown"])).is_err());
    }

    #[test]
    fn scrollback_keeps_utf8_boundaries_when_truncating() {
        let mut sb = Scrollback::new(7);
        // Each Japanese char is 3 bytes: "あいう" = 9 bytes -> keep last 6 bytes ("いう").
        sb.push("あいう");
        assert_eq!(sb.snapshot(), "いう");
        // Appending "え" (3 bytes) makes 9 bytes -> keep "うえ".
        sb.push("え");
        assert_eq!(sb.snapshot(), "うえ");
        // Appending ASCII "1" makes 7 bytes -> fits exactly.
        sb.push("1");
        assert_eq!(sb.snapshot(), "うえ1");
        // Single push larger than limit keeps valid trailing UTF-8.
        sb.push("かきくけこ");
        assert_eq!(sb.snapshot(), "けこ");
    }

    #[test]
    fn take_text_holds_split_utf8_and_replaces_invalid_bytes() {
        let mut pending = Vec::new();
        let bytes = "あ".as_bytes();
        assert_eq!(take_text(&mut pending, &bytes[..2]), "");
        assert_eq!(take_text(&mut pending, &bytes[2..]), "あ");
        assert_eq!(take_text(&mut pending, &[0xff, b'x']), "\u{FFFD}x");
    }

    #[test]
    fn validation_rejects_bad_ids_inputs_and_sizes() {
        assert!(check_id("plugin:demo/1").is_ok());
        assert!(check_id("").is_err());
        assert!(check_id("bad\nid").is_err());
        assert!(check_id(&"a".repeat(ID_LIMIT + 1)).is_err());

        assert!(check_input("hello").is_ok());
        assert!(check_input(&"x".repeat(INPUT_LIMIT)).is_ok());
        assert!(check_input(&"x".repeat(INPUT_LIMIT + 1)).is_err());

        assert!(check_size(24, 80).is_ok());
        assert!(check_size(0, 80).is_err());
        assert!(check_size(24, 0).is_err());
        assert!(check_size(1001, 80).is_err());
    }

    #[cfg(unix)]
    mod unix_tests {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        fn short_dir(name: &str) -> PathBuf {
            let base = std::env::temp_dir();
            let base = if base.as_os_str().len() > 50 {
                PathBuf::from("/tmp")
            } else {
                base
            };
            let dir = base.join(format!("pd-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        async fn send_request(path: &Path, req: &Request) -> Response {
            let stream = UnixStream::connect(path).await.unwrap();
            let (read_half, mut write_half) = stream.into_split();
            write_json_line(&mut write_half, req).await.unwrap();
            let mut reader = BufReader::new(read_half);
            let line = read_line_opt(&mut reader, 4 * 1024 * 1024)
                .await
                .unwrap()
                .expect("expected response line");
            serde_json::from_slice(&line).unwrap()
        }

        async fn open_attach(
            path: &Path,
            id: &str,
            launch: Option<u64>,
        ) -> (
            Response,
            BufReader<tokio::net::unix::OwnedReadHalf>,
            tokio::net::unix::OwnedWriteHalf,
        ) {
            let stream = UnixStream::connect(path).await.unwrap();
            let (read_half, mut write_half) = stream.into_split();
            write_json_line(
                &mut write_half,
                &Request::Attach {
                    id: id.to_owned(),
                    launch,
                },
            )
            .await
            .unwrap();
            let mut reader = BufReader::new(read_half);
            let line = read_line_opt(&mut reader, 4 * 1024 * 1024)
                .await
                .unwrap()
                .expect("expected attach response");
            let resp: Response = serde_json::from_slice(&line).unwrap();
            (resp, reader, write_half)
        }

        async fn next_event(
            reader: &mut BufReader<tokio::net::unix::OwnedReadHalf>,
        ) -> Option<StreamEvent> {
            let line = timeout(
                Duration::from_secs(5),
                read_line_opt(reader, 4 * 1024 * 1024),
            )
            .await
            .expect("timed out waiting for stream event")
            .unwrap()?;
            Some(serde_json::from_slice(&line).unwrap())
        }

        fn start_sh(id: &str, script: &str) -> Request {
            Request::Start {
                id: id.to_owned(),
                agent: "claude".to_owned(),
                program: "/bin/sh".to_owned(),
                args: vec!["-c".to_owned(), script.to_owned()],
                cwd: "/tmp".to_owned(),
                env: vec![],
                remove_env: vec![],
                remove_orca_env: true,
                rows: 24,
                cols: 80,
            }
        }

        #[tokio::test]
        async fn socket_permissions_stale_replacement_non_socket_protection_and_path_limit() {
            // 0o600 permissions
            let dir = short_dir("perm");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);

            // Live listener socket is refused (never unlinked while active)
            let err = bind(&path).unwrap_err();
            assert!(err.contains("別の PTY デーモン"), "unexpected err: {err}");

            // Stale socket is replaced
            drop(listener);
            assert!(path.exists());
            // Wait briefly in case a parallel test forked before exec closed the inherited fd.
            let deadline = Instant::now() + Duration::from_millis(500);
            while std::os::unix::net::UnixStream::connect(&path).is_ok()
                && Instant::now() < deadline
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let _listener2 = bind(&path).unwrap();

            // Regular file is refused and preserved
            let dir_file = short_dir("file");
            let file_path = socket_path(&dir_file);
            std::fs::write(&file_path, "keep").unwrap();
            assert!(bind(&file_path).unwrap_err().contains("ソケット以外"));
            assert_eq!(std::fs::read_to_string(&file_path).unwrap(), "keep");

            // Symlink is refused and preserved
            let dir_link = short_dir("link");
            let link_path = socket_path(&dir_link);
            std::os::unix::fs::symlink("/tmp/nonexistent-target", &link_path).unwrap();
            assert!(bind(&link_path).unwrap_err().contains("ソケット以外"));
            assert!(std::fs::symlink_metadata(&link_path)
                .unwrap()
                .file_type()
                .is_symlink());

            // Path longer than 100 bytes is refused
            let long_dir = short_dir("long").join("a".repeat(100));
            assert!(bind(&socket_path(&long_dir))
                .unwrap_err()
                .contains("長すぎ"));
            assert!(!long_dir.exists());
        }

        #[tokio::test]
        async fn start_list_detach_reattach_restores_scrollback_and_streams_live() {
            let dir = short_dir("reattach");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_secs(10),
            ));

            // Start a shell that prints a banner, waits for a line, prints it, then exits.
            let started = send_request(
                &path,
                &start_sh(
                    "plugin:demo/1",
                    "printf 'BEFORE_DETACH\\n'; read line; printf 'AFTER:%s\\n' \"$line\"",
                ),
            )
            .await;
            assert!(started.ok, "{started:?}");
            assert_eq!(started.version, Some(PROTOCOL_VERSION));
            let launch = started.launch.unwrap();
            assert!(started.started_at.unwrap() > 0);

            // list returns the running session with version
            let listed = send_request(&path, &Request::List).await;
            assert!(listed.ok);
            assert_eq!(listed.version, Some(PROTOCOL_VERSION));
            let sessions = listed.sessions.unwrap();
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0].id, "plugin:demo/1");
            assert_eq!(sessions[0].agent, "claude");
            assert_eq!(sessions[0].launch, launch);

            // Attach and wait for BEFORE_DETACH, then drop the connection (detach)
            let (resp1, mut reader1, write1) =
                open_attach(&path, "plugin:demo/1", Some(launch)).await;
            assert!(resp1.ok);
            let mut seen = resp1.snapshot.unwrap_or_default();
            while !seen.contains("BEFORE_DETACH") {
                match next_event(&mut reader1).await {
                    Some(StreamEvent::Output { data }) => seen.push_str(&data),
                    other => panic!("unexpected event before detach: {other:?}"),
                }
            }
            drop(reader1);
            drop(write1);

            // Session must still be running after client disconnect
            tokio::time::sleep(Duration::from_millis(50)).await;
            let listed2 = send_request(&path, &Request::List).await;
            assert_eq!(listed2.sessions.unwrap().len(), 1);

            // Re-attach: snapshot must contain BEFORE_DETACH, then send input and see live output + ended
            let (resp2, mut reader2, _write2) =
                open_attach(&path, "plugin:demo/1", Some(launch)).await;
            assert!(resp2.ok);
            assert!(
                resp2
                    .snapshot
                    .as_deref()
                    .unwrap_or("")
                    .contains("BEFORE_DETACH"),
                "snapshot was: {:?}",
                resp2.snapshot
            );

            let input_resp = send_request(
                &path,
                &Request::Input {
                    id: "plugin:demo/1".to_owned(),
                    text: "HELLO\n".to_owned(),
                },
            )
            .await;
            assert!(input_resp.ok, "{input_resp:?}");

            let mut live = String::new();
            let mut clean_end = None;
            while let Some(ev) = next_event(&mut reader2).await {
                match ev {
                    StreamEvent::Output { data } => live.push_str(&data),
                    StreamEvent::Ended { clean, .. } => {
                        clean_end = Some(clean);
                        break;
                    }
                }
            }
            assert!(live.contains("AFTER:HELLO"), "live output was: {live:?}");
            assert_eq!(clean_end, Some(true));

            server.abort();
        }

        #[tokio::test]
        async fn new_attach_replaces_old_attach() {
            let dir = short_dir("replace");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_secs(10),
            ));

            let started = send_request(&path, &start_sh("skill:demo/1", "sleep 30")).await;
            assert!(started.ok);

            let (resp1, mut reader1, _write1) = open_attach(&path, "skill:demo/1", None).await;
            assert!(resp1.ok);

            // Second attach replaces the first
            let (resp2, _reader2, _write2) = open_attach(&path, "skill:demo/1", None).await;
            assert!(resp2.ok);

            // First attach stream must end (EOF) promptly
            let ended_old = next_event(&mut reader1).await;
            assert_eq!(ended_old, None);

            // Clean up
            let closed = send_request(
                &path,
                &Request::Close {
                    id: "skill:demo/1".to_owned(),
                    launch: None,
                },
            )
            .await;
            assert!(closed.ok);
            server.abort();
        }

        #[tokio::test]
        async fn input_resize_and_close_work() {
            let dir = short_dir("ops");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_secs(10),
            ));

            let started = send_request(&path, &start_sh("plugin:ops/1", "sleep 30")).await;
            assert!(started.ok);
            let launch = started.launch.unwrap();

            let resized = send_request(
                &path,
                &Request::Resize {
                    id: "plugin:ops/1".to_owned(),
                    rows: 40,
                    cols: 120,
                },
            )
            .await;
            assert!(resized.ok, "{resized:?}");

            // Mismatched launch on close leaves the session running
            let wrong_close = send_request(
                &path,
                &Request::Close {
                    id: "plugin:ops/1".to_owned(),
                    launch: Some(launch + 99),
                },
            )
            .await;
            assert!(wrong_close.ok);
            assert_eq!(
                send_request(&path, &Request::List)
                    .await
                    .sessions
                    .unwrap()
                    .len(),
                1
            );

            // Matching launch closes and removes the session
            let closed = send_request(
                &path,
                &Request::Close {
                    id: "plugin:ops/1".to_owned(),
                    launch: Some(launch),
                },
            )
            .await;
            assert!(closed.ok);
            assert!(send_request(&path, &Request::List)
                .await
                .sessions
                .unwrap()
                .is_empty());

            server.abort();
        }

        #[tokio::test]
        async fn idle_shutdown_exits_and_removes_socket_after_all_ptys_end() {
            let dir = short_dir("idle");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_millis(150),
            ));

            // Start a short-lived PTY that exits quickly
            let started = send_request(&path, &start_sh("plugin:idle/1", "printf 'hi'")).await;
            assert!(started.ok);

            // Wait for the server task to finish via idle shutdown
            timeout(Duration::from_secs(3), server)
                .await
                .expect("daemon did not shut down while idle")
                .unwrap();

            assert!(
                !path.exists(),
                "socket file should be removed on idle shutdown"
            );
        }

        #[tokio::test]
        async fn burst_output_does_not_disconnect_subscriber() {
            let dir = short_dir("burst");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_secs(10),
            ));

            // Wait for input before emitting a burst of 1500 lines so the subscriber is attached first.
            let started = send_request(
                &path,
                &start_sh(
                    "plugin:burst/1",
                    "read go; i=0; while [ $i -lt 1500 ]; do printf 'LINE-%04d\\n' $i; i=$((i+1)); done; printf 'BURST_DONE\\n'",
                ),
            )
            .await;
            assert!(started.ok, "{started:?}");
            let launch = started.launch.unwrap();

            let (resp, mut reader, _write) =
                open_attach(&path, "plugin:burst/1", Some(launch)).await;
            assert!(resp.ok);

            let sent = send_request(
                &path,
                &Request::Input {
                    id: "plugin:burst/1".to_owned(),
                    text: "go\n".to_owned(),
                },
            )
            .await;
            assert!(sent.ok);

            let mut received = resp.snapshot.unwrap_or_default();
            let mut clean_end = None;
            while let Some(ev) = next_event(&mut reader).await {
                match ev {
                    StreamEvent::Output { data } => received.push_str(&data),
                    StreamEvent::Ended { clean, .. } => {
                        clean_end = Some(clean);
                        break;
                    }
                }
            }
            assert!(
                received.contains("BURST_DONE"),
                "expected BURST_DONE in output tail"
            );
            assert_eq!(clean_end, Some(true));
            server.abort();
        }

        #[tokio::test]
        async fn attach_after_immediate_exit_still_delivers_snapshot_and_ended() {
            let dir = short_dir("fast-exit");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_secs(10),
            ));

            let started = send_request(
                &path,
                &start_sh("plugin:fast/1", "printf 'boom\\n'; exit 1"),
            )
            .await;
            assert!(started.ok, "{started:?}");
            let launch = started.launch.unwrap();

            // Wait until the process exits and disappears from `list`.
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                let listed = send_request(&path, &Request::List).await;
                if listed.sessions.unwrap_or_default().is_empty() {
                    break;
                }
                assert!(Instant::now() < deadline, "session did not exit in time");
                tokio::time::sleep(Duration::from_millis(25)).await;
            }

            // Late attach still receives the output snapshot and Ended { clean: false }.
            let (resp, mut reader, _write) =
                open_attach(&path, "plugin:fast/1", Some(launch)).await;
            assert!(resp.ok, "{resp:?}");
            assert!(
                resp.snapshot.as_deref().unwrap_or("").contains("boom"),
                "snapshot was: {:?}",
                resp.snapshot
            );
            let ev = next_event(&mut reader).await;
            assert!(
                matches!(ev, Some(StreamEvent::Ended { clean: false, .. })),
                "expected Ended(clean=false), got {ev:?}"
            );

            // Second attach after consumption returns not found.
            let (resp2, _, _) = open_attach(&path, "plugin:fast/1", Some(launch)).await;
            assert!(!resp2.ok);
            server.abort();
        }

        #[tokio::test]
        async fn idle_shutdown_does_not_remove_replaced_socket() {
            let dir = short_dir("devino");
            let path = socket_path(&dir);
            let listener = bind(&path).unwrap();
            let server = tokio::spawn(serve_listener(
                listener,
                path.clone(),
                Duration::from_millis(150),
            ));

            // Ensure `serve_listener` has started and recorded the original socket's (dev, ino).
            assert!(send_request(&path, &Request::List).await.ok);

            // Replace the socket file on disk with a different socket (different inode).
            let backup = dir.join("old.sock");
            std::fs::rename(&path, &backup).unwrap();
            let _replacement = UnixListener::bind(&path).unwrap();

            timeout(Duration::from_secs(3), server)
                .await
                .expect("daemon did not shut down while idle")
                .unwrap();

            assert!(
                path.exists(),
                "replacement socket with different inode must not be deleted"
            );
        }
    }
}
