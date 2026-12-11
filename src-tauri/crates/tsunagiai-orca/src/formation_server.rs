//! Orca's `files.*` do not reach the config folder, so the records are served here instead (A-33, #890).
//!
//! - The frame: XSalsa20-Poly1305 under a key for each direction, with a nonce that is the direction and a counter, so that a replayed, reordered or reused frame does not open.
//! - The handshake: each side sends an ephemeral public key, and the keys are derived from the DH of the ephemeral keys and the DH of the two pinned (static) keys together with the transcript, so that one who does not know its static key cannot derive them.
//! - The pushes (#983): `subscribe` turns the connection into one that the daemon pushes requests through, so the PC can ask something of the app without a port on the app's PC.
//!
//! A key is in no error text and no `Debug` output (the types that hold one derive none).
//! The files are in `remote/` of the config folder: `server.key` (secret, 0600), `client.pub` (the app's key, pinned by `--client-key`), `version` (written by whoever puts the program there; `0.0.0` when missing) and `push.sock` (for this user only).

use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    net::IpAddr,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use crypto_secretbox::{
    aead::{generic_array::GenericArray, AeadInPlace, KeyInit},
    Key, Nonce, XSalsa20Poly1305,
};
use futures_util::{SinkExt, StreamExt};
use hkdf::Hkdf;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot, Notify, Semaphore},
    task::JoinSet,
    time::{timeout, Instant},
};
use tokio_tungstenite::{
    accept_async_with_config, client_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    WebSocketStream,
};
use tsunagiai_todoist::todo_push;
use x25519_dalek::{x25519, X25519_BASEPOINT_BYTES};

pub const PORT: u16 = 47823;
const PROTOCOL: &str = "tsunagiai-formation/v1";
const HANDSHAKE_VERSION: u8 = 1;
pub use tsunagiai_core::push::{PushRequest, MAX_PAYLOAD, MAX_RESULT};
const TAG_LENGTH: usize = 16;
const MAX_FRAME: usize = MAX_PAYLOAD + TAG_LENGTH;
pub const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);
const IDLE_LIMIT: Duration = Duration::from_secs(60);
const CALL_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_CONNECTIONS: usize = 16;
/// Sent on a connection of pushes that has nothing to push, so that the app hears a connection that was cut without a close.
#[cfg(not(test))]
const HEARTBEAT: Duration = Duration::from_secs(20);
#[cfg(test)]
const HEARTBEAT: Duration = Duration::from_millis(100);
/// Three heartbeats of silence.
const PUSH_SILENCE: Duration = Duration::from_secs(60);
#[cfg(not(test))]
const PUSH_ACK_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(test)]
const PUSH_ACK_TIMEOUT: Duration = Duration::from_millis(300);
const PUSH_WAIT: Duration = Duration::from_secs(15);
/// The longest run of the app (`database::query::RUN_LIMIT`: the script of a connection that is not open, 120 seconds, its login, 15, the connection of the query, 15, and the statement, 35) fits, with room to spare (D-11, #1730).
const DB_QUERY_ACK: Duration = Duration::from_secs(190);
#[cfg(not(test))]
const DB_QUERY_ACK_TIMEOUT: Duration = DB_QUERY_ACK;
#[cfg(test)]
const DB_QUERY_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const DB_QUERY_WAIT: Duration = Duration::from_secs(195);
/// Covers `mcp_auth::AUTH_TIMEOUT` (300 seconds) with room to spare so the app's own timeout message arrives first (A-54).
const MCP_AUTH_ACK: Duration = Duration::from_secs(310);
#[cfg(not(test))]
const MCP_AUTH_ACK_TIMEOUT: Duration = MCP_AUTH_ACK;
#[cfg(test)]
const MCP_AUTH_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const MCP_AUTH_WAIT: Duration = Duration::from_secs(315);
/// The lists of Orca of the environment (`orca::READ_TIMEOUT`, twice at most), the creation of the worktree of a `branch` or a folder and the launch (`orca::WRITE_TIMEOUT` each) fit, with room to spare. It serves the pushes of the talk, the state and the folders too (`teammate::TALK_PUSH_METHODS`, A-59, #1940, #2051).
const TEAMMATE_ACK: Duration = Duration::from_secs(210);
#[cfg(not(test))]
const TEAMMATE_ACK_TIMEOUT: Duration = TEAMMATE_ACK;
#[cfg(test)]
const TEAMMATE_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const TEAMMATE_WAIT: Duration = Duration::from_secs(215);
/// The check of the environment and the two runs of the CLI of `orca::close` (`orca::READ_TIMEOUT` each) fit, with room to spare (A-59, #1996).
const TEAMMATE_STOP_ACK: Duration = Duration::from_secs(50);
#[cfg(not(test))]
const TEAMMATE_STOP_ACK_TIMEOUT: Duration = TEAMMATE_STOP_ACK;
#[cfg(test)]
const TEAMMATE_STOP_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const TEAMMATE_STOP_WAIT: Duration = Duration::from_secs(55);
/// The app begins no list or launch after `teammate::GROUP_BUDGET`, and the last one takes the check of the environment, the list and the launch (A-59, #1941).
const GROUP_START_ACK: Duration = crate::teammate::GROUP_TIMEOUT;
#[cfg(not(test))]
const GROUP_START_ACK_TIMEOUT: Duration = GROUP_START_ACK;
#[cfg(test)]
const GROUP_START_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const GROUP_START_WAIT: Duration = Duration::from_secs(335);
/// The app reads Gmail with up to `MAX_RETRIES` retries on a rate limit, each waiting at most 30 seconds (`Retry-After`), so the three requests and the two waits fit, with room to spare (M-16, #2107).
const MAIL_ACK: Duration = Duration::from_secs(75);
#[cfg(not(test))]
const MAIL_ACK_TIMEOUT: Duration = MAIL_ACK;
#[cfg(test)]
const MAIL_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const MAIL_WAIT: Duration = Duration::from_secs(80);
/// A read of both providers is two requests of up to 30 seconds each (`REQUEST_TIMEOUT` of `tsunagiai-todoist`), and an add that names a project is a read and a write of one provider, so 60 seconds at most fit, with room to spare (T-1, #2436).
const TODO_ACK: Duration = Duration::from_secs(75);
#[cfg(not(test))]
const TODO_ACK_TIMEOUT: Duration = TODO_ACK;
#[cfg(test)]
const TODO_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const TODO_WAIT: Duration = Duration::from_secs(80);
/// The app's own limit for one file (`document_place::TIMEOUT`) fits, with room to spare (A-62).
const PLACE_ACK: Duration = Duration::from_secs(130);
#[cfg(not(test))]
const PLACE_ACK_TIMEOUT: Duration = PLACE_ACK;
#[cfg(test)]
const PLACE_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const PLACE_WAIT: Duration = Duration::from_secs(135);
/// The app connects to the PC's Orca (handshake 10s) and makes two requests (`bots.create` and `bots.avatar.upload`, 15s each = 40s worst case, A-64).
const BOT_CREATE_ACK: Duration = Duration::from_secs(45);
#[cfg(not(test))]
const BOT_CREATE_ACK_TIMEOUT: Duration = BOT_CREATE_ACK;
#[cfg(test)]
const BOT_CREATE_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const BOT_CREATE_WAIT: Duration = Duration::from_secs(50);
/// The app connects to the PC's Orca (handshake 10s) and, for a send, makes three requests (`bots.chat.open`, the read of the fence and `agentSession.send`, 15s each: 55s worst case, A-66, #2635).
const BOT_CHAT_ACK: Duration = Duration::from_secs(60);
#[cfg(not(test))]
const BOT_CHAT_ACK_TIMEOUT: Duration = BOT_CHAT_ACK;
#[cfg(test)]
const BOT_CHAT_ACK_TIMEOUT: Duration = Duration::from_secs(2);
const BOT_CHAT_WAIT: Duration = Duration::from_secs(65);
const PUSH_QUEUE: usize = 8;
/// A long push (`project_group.start`, up to 300 seconds) must not hold the ones behind it, so the daemon sends the next before the app has answered; the number kept in flight is bounded so a PC cannot start an unbounded number of jobs in the app (#1957).
const PUSH_IN_FLIGHT: usize = 4;

pub const HTML_LIMIT: usize = 10 * 1024 * 1024;
/// The same limit as the file of an image that the editor reads (`formation_image::FILE_LIMIT`), and `formation_image::prepare` makes it smaller on the app's side (#2414).
pub const IMAGE_LIMIT: usize = crate::formation_image::FILE_LIMIT as usize;
/// One reply carries it as base64 in a frame of 1 MiB.
const HTML_CHUNK: usize = 512 * 1024;
const UNKNOWN_METHOD: &str = "その要求はありません";
const UPDATE_MCP_FOR_READ: &str = "接続先の tsunagiai-mcp がこの機能に対応していません。接続先 PC の tsunagiai-mcp を更新してください";
const ORCA_ACCOUNT_LIST_TIMEOUT: Duration = Duration::from_secs(20);
const ORCA_ACCOUNT_SELECT_TIMEOUT: Duration = Duration::from_secs(95);
const NOT_CONNECTED: &str = "アプリがつながっていません";

const REMOTE_DIR: &str = "remote";
const SERVER_KEY_FILE: &str = "server.key";
const SERVER_PUB_FILE: &str = "server.pub";
const CLIENT_PUB_FILE: &str = "client.pub";
const VERSION_FILE: &str = "version";
const PID_FILE: &str = "pid";
const PUSH_SOCKET_FILE: &str = "push.sock";
const DEFAULT_VERSION: &str = "0.0.0";

/// The app reads it from the screen of a terminal, so it stays short.
const READY_PREFIX: &str = "TSUNAGIAI-SERVE ";
const ERROR_PREFIX: &str = "TSUNAGIAI-SERVE-ERROR ";
pub const STOPPED_LINE: &str = "TSUNAGIAI-SERVE-STOPPED";

fn equal(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len() && left.iter().zip(right).fold(0, |d, (l, r)| d | (l ^ r)) == 0
}

/// `None` for anything but canonical padded base64, so one value has one spelling.
pub fn canonical_32(value: &str) -> Option<[u8; 32]> {
    let bytes = STANDARD.decode(value).ok()?;
    if STANDARD.encode(&bytes) != value {
        return None;
    }
    bytes.try_into().ok()
}

pub fn random_32() -> Result<[u8; 32], String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "乱数を作れません".to_owned())?;
    Ok(bytes)
}

pub fn public_of(secret: &[u8; 32]) -> [u8; 32] {
    x25519(*secret, X25519_BASEPOINT_BYTES)
}

#[derive(Clone, Copy)]
enum Role {
    Client,
    Server,
}

pub struct Channel {
    send_key: [u8; 32],
    receive_key: [u8; 32],
    send_direction: u8,
    receive_direction: u8,
    sent: u64,
    received: u64,
}

fn nonce_of(direction: u8, counter: u64) -> [u8; 24] {
    let mut nonce = [0u8; 24];
    nonce[0] = direction;
    nonce[16..].copy_from_slice(&counter.to_be_bytes());
    nonce
}

impl Channel {
    pub fn seal(&mut self, payload: &[u8]) -> Result<Vec<u8>, String> {
        if payload.len() > MAX_PAYLOAD {
            return Err("送る内容が大きすぎます".to_owned());
        }
        let next = self
            .sent
            .checked_add(1)
            .ok_or("この接続で送れる数を超えました")?;
        let nonce = nonce_of(self.send_direction, self.sent);
        let mut body = payload.to_vec();
        let tag = XSalsa20Poly1305::new(Key::from_slice(&self.send_key))
            .encrypt_in_place_detached(Nonce::from_slice(&nonce), b"", &mut body)
            .map_err(|_| "封をできません".to_owned())?;
        self.sent = next;
        Ok([tag.as_slice(), &body].concat())
    }

    /// A frame that does not open leaves the counter where it was.
    pub fn open(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        if frame.len() < TAG_LENGTH || frame.len() > MAX_FRAME {
            return None;
        }
        let next = self.received.checked_add(1)?;
        let nonce = nonce_of(self.receive_direction, self.received);
        let (tag, body) = frame.split_at(TAG_LENGTH);
        let mut plaintext = body.to_vec();
        XSalsa20Poly1305::new(Key::from_slice(&self.receive_key))
            .decrypt_in_place_detached(
                Nonce::from_slice(&nonce),
                b"",
                &mut plaintext,
                GenericArray::from_slice(tag),
            )
            .ok()?;
        self.received = next;
        Some(plaintext)
    }
}

fn field(name: &str, value: &[u8]) -> Vec<u8> {
    let length = |bytes: &[u8]| u32::try_from(bytes.len()).unwrap_or(u32::MAX).to_be_bytes();
    [
        &length(name.as_bytes())[..],
        name.as_bytes(),
        &length(value),
        value,
    ]
    .concat()
}

fn derive(
    role: Role,
    ephemeral_secret: &[u8; 32],
    static_secret: &[u8; 32],
    peer_ephemeral: &[u8; 32],
    peer_static: &[u8; 32],
) -> Result<Channel, String> {
    const REFUSED: &str = "鍵を導けません";
    let own_ephemeral = public_of(ephemeral_secret);
    let own_static = public_of(static_secret);
    let (client_ephemeral, server_ephemeral, client_static, server_static) = match role {
        Role::Client => (own_ephemeral, *peer_ephemeral, own_static, *peer_static),
        Role::Server => (*peer_ephemeral, own_ephemeral, *peer_static, own_static),
    };
    let ephemeral_shared = x25519(*ephemeral_secret, *peer_ephemeral);
    let static_shared = x25519(*static_secret, *peer_static);
    // A low-order public key gives an all-zero secret, which anyone can compute.
    if equal(&ephemeral_shared, &[0u8; 32]) || equal(&static_shared, &[0u8; 32]) {
        return Err(REFUSED.to_owned());
    }
    let transcript = [
        field("protocol", PROTOCOL.as_bytes()),
        field("version", &[HANDSHAKE_VERSION]),
        field("client-ephemeral", &client_ephemeral),
        field("server-ephemeral", &server_ephemeral),
        field("client-static", &client_static),
        field("server-static", &server_static),
    ]
    .concat();
    let salt = Sha256::digest(format!("{PROTOCOL}/salt").as_bytes());
    let info = [
        format!("{PROTOCOL}/keys\0").as_bytes(),
        &Sha256::digest(&transcript),
    ]
    .concat();
    let mut secret = [0u8; 64];
    secret[..32].copy_from_slice(&ephemeral_shared);
    secret[32..].copy_from_slice(&static_shared);
    let mut expanded = [0u8; 64];
    Hkdf::<Sha256>::new(Some(&salt), &secret)
        .expand(&info, &mut expanded)
        .map_err(|_| REFUSED.to_owned())?;
    let client_to_server: [u8; 32] = expanded[..32].try_into().unwrap();
    let server_to_client: [u8; 32] = expanded[32..].try_into().unwrap();
    let (send_key, receive_key, send_direction, receive_direction) = match role {
        Role::Client => (client_to_server, server_to_client, 0, 1),
        Role::Server => (server_to_client, client_to_server, 1, 0),
    };
    Ok(Channel {
        send_key,
        receive_key,
        send_direction,
        receive_direction,
        sent: 0,
        received: 0,
    })
}

fn handshake_message(ephemeral_public: &[u8; 32]) -> Vec<u8> {
    [&[HANDSHAKE_VERSION][..], ephemeral_public].concat()
}

fn ephemeral_of(message: &[u8]) -> Result<[u8; 32], String> {
    const REFUSED: &str = "接続の始まりが想定外です";
    match message.split_first() {
        Some((&HANDSHAKE_VERSION, key)) => key.try_into().map_err(|_| REFUSED.to_owned()),
        _ => Err(REFUSED.to_owned()),
    }
}

pub struct ClientHandshake {
    ephemeral_secret: [u8; 32],
    static_secret: [u8; 32],
    server_public: [u8; 32],
}

impl ClientHandshake {
    pub fn new(static_secret: [u8; 32], server_public: [u8; 32]) -> Result<Self, String> {
        Ok(Self::with_ephemeral(
            random_32()?,
            static_secret,
            server_public,
        ))
    }

    fn with_ephemeral(
        ephemeral_secret: [u8; 32],
        static_secret: [u8; 32],
        server_public: [u8; 32],
    ) -> Self {
        Self {
            ephemeral_secret,
            static_secret,
            server_public,
        }
    }

    pub fn hello(&self) -> Vec<u8> {
        handshake_message(&public_of(&self.ephemeral_secret))
    }

    pub fn accept_ready(&self, ready: &[u8]) -> Result<Channel, String> {
        derive(
            Role::Client,
            &self.ephemeral_secret,
            &self.static_secret,
            &ephemeral_of(ready)?,
            &self.server_public,
        )
    }
}

/// `client_public` is the key the app pinned: one who does not hold its secret derives other keys, and its first frame does not open.
fn accept_hello(
    static_secret: &[u8; 32],
    client_public: &[u8; 32],
    hello: &[u8],
) -> Result<(Vec<u8>, Channel), String> {
    let ephemeral_secret = random_32()?;
    answer_hello(&ephemeral_secret, static_secret, client_public, hello)
}

fn answer_hello(
    ephemeral_secret: &[u8; 32],
    static_secret: &[u8; 32],
    client_public: &[u8; 32],
    hello: &[u8],
) -> Result<(Vec<u8>, Channel), String> {
    let channel = derive(
        Role::Server,
        ephemeral_secret,
        static_secret,
        &ephemeral_of(hello)?,
        client_public,
    )?;
    Ok((handshake_message(&public_of(ephemeral_secret)), channel))
}

#[derive(Deserialize)]
struct Request {
    method: String,
    #[serde(default)]
    params: Value,
}

const SERVED_MAX: usize = 4;

/// What `html.read` and `image.read` take: the file is read in chunks from `offset` (A-31, #1795, #2414).
#[derive(Deserialize)]
struct ReadParams {
    path: String,
    #[serde(default)]
    offset: usize,
}

/// A regular file of one kind (HTML, or an image), also after symlink resolution.
#[derive(Clone, Copy)]
struct Kind {
    named_so: fn(&Path) -> bool,
    only: &'static str,
    limit: usize,
    too_large: fn() -> String,
}

const HTML: Kind = Kind {
    named_so: crate::orca::has_html_name,
    only: "HTML のファイルだけを読めます",
    limit: HTML_LIMIT,
    too_large: html_too_large,
};

const IMAGE: Kind = Kind {
    named_so: crate::orca::has_image_name,
    only: "画像のファイルだけを読めます",
    limit: IMAGE_LIMIT,
    too_large: image_too_large,
};

/// The bytes a file served in chunks was read as, so that the next chunk is cut from the same bytes.
struct HeldFiles {
    files: Vec<(String, Arc<Vec<u8>>)>,
    max: usize,
}

impl HeldFiles {
    fn get(&self, path: &str) -> Option<Arc<Vec<u8>>> {
        self.files
            .iter()
            .find(|(held, _)| held == path)
            .map(|(_, bytes)| bytes.clone())
    }

    fn put(&mut self, path: String, bytes: Arc<Vec<u8>>) {
        self.files.retain(|(held, _)| *held != path);
        self.files.insert(0, (path, bytes));
        self.files.truncate(self.max);
    }
}

static SERVED_HTML: Mutex<HeldFiles> = Mutex::new(HeldFiles {
    files: Vec::new(),
    max: SERVED_MAX,
});
/// An image is up to 64 MiB, so fewer are held than pages.
static SERVED_IMAGE: Mutex<HeldFiles> = Mutex::new(HeldFiles {
    files: Vec::new(),
    max: 2,
});

fn html_too_large() -> String {
    format!(
        "HTML ファイルが大きすぎます（{} MiB までです）",
        HTML_LIMIT / (1024 * 1024)
    )
}

fn image_too_large() -> String {
    format!(
        "画像が大きすぎます（{} MiB までです）",
        IMAGE_LIMIT / (1024 * 1024)
    )
}

fn check_path(path: &str, kind: Kind) -> Result<(), String> {
    if path.len() > crate::orca_files::MAX_PATH
        || path.chars().any(char::is_control)
        || path.contains('\u{FFFD}')
    {
        return Err("ファイルの場所が正しくありません".to_owned());
    }
    let below_root = path
        .strip_prefix('/')
        .ok_or_else(|| "ファイルの場所が正しくありません".to_owned())?;
    crate::orca_files::check_relative(below_root, false)?;
    if !(kind.named_so)(Path::new(path)) {
        return Err(kind.only.to_owned());
    }
    Ok(())
}

pub fn check_html_path(path: &str) -> Result<(), String> {
    check_path(path, HTML)
}

pub fn check_image_path(path: &str) -> Result<(), String> {
    check_path(path, IMAGE)
}

/// Never logs the path or body.
fn read_file(path: &str, kind: Kind) -> Result<Vec<u8>, String> {
    use std::io::Read;
    check_path(path, kind)?;
    let real = std::fs::canonicalize(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "ファイルが見つかりません".to_owned()
        } else {
            "ファイルを読めません".to_owned()
        }
    })?;
    if !(kind.named_so)(&real) {
        return Err(kind.only.to_owned());
    }
    let file = std::fs::File::open(&real).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "ファイルが見つかりません".to_owned()
        } else {
            "ファイルを読めません".to_owned()
        }
    })?;
    let meta = file
        .metadata()
        .map_err(|_| "ファイルを読めません".to_owned())?;
    if !meta.is_file() {
        return Err(kind.only.to_owned());
    }
    if meta.len() > kind.limit as u64 {
        return Err((kind.too_large)());
    }
    let mut bytes = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0));
    file.take(kind.limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "ファイルを読めません".to_owned())?;
    if bytes.len() > kind.limit {
        return Err((kind.too_large)());
    }
    Ok(bytes)
}

fn served(
    params: &ReadParams,
    kind: Kind,
    held: &Mutex<HeldFiles>,
) -> Result<Arc<Vec<u8>>, String> {
    check_path(&params.path, kind)?;
    if params.offset > 0 {
        if let Some(bytes) = held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&params.path)
        {
            return Ok(bytes);
        }
    }
    let bytes = Arc::new(read_file(&params.path, kind)?);
    held.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .put(params.path.clone(), bytes.clone());
    Ok(bytes)
}

/// One chunk of the served file, as the answer of `html.read` and `image.read`.
fn read_reply(request: Value, kind: Kind, held: &Mutex<HeldFiles>) -> Reply {
    let Ok(params) = serde_json::from_value::<ReadParams>(request) else {
        return Reply::error("引数が正しくありません");
    };
    match served(&params, kind, held) {
        Ok(bytes) => {
            let start = params.offset.min(bytes.len());
            let end = start.saturating_add(HTML_CHUNK).min(bytes.len());
            Reply::ok(json!({
                "total": bytes.len(),
                "data": STANDARD.encode(&bytes[start..end]),
            }))
        }
        Err(e) => Reply::error(&e),
    }
}

fn map_read_error(error: String) -> String {
    if error == UNKNOWN_METHOD {
        UPDATE_MCP_FOR_READ.to_owned()
    } else {
        error
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiUsageLaunchdSetParams {
    enabled: bool,
    #[serde(default)]
    interval_secs: Option<u32>,
}

/// `orca_account.select` (A-63): the id is checked against a fresh list on this PC, and `system` is the sign-in of Claude itself.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrcaAccountSelectParams {
    account: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionsManifestParams {
    #[serde(default)]
    since_mtime_ms: Option<i64>,
    #[serde(default)]
    after: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionsReadParams {
    source_id: String,
    #[serde(default)]
    offset: Option<u64>,
}

struct Reply {
    body: Value,
    stop: bool,
    subscribe: bool,
}

impl Reply {
    fn ok(result: Value) -> Self {
        Self {
            body: json!({"ok": true, "result": result}),
            stop: false,
            subscribe: false,
        }
    }

    fn error(message: &str) -> Self {
        Self {
            body: json!({"ok": false, "error": message}),
            stop: false,
            subscribe: false,
        }
    }
}

fn orca_account_reply(answer: Result<crate::orca_account::OrcaAccounts, String>) -> Reply {
    match answer.map(|accounts| serde_json::to_value(&accounts)) {
        Ok(Ok(val)) => Reply::ok(val),
        Ok(Err(e)) => Reply::error(&e.to_string()),
        Err(e) => Reply::error(&e),
    }
}

fn dispatch(version: &str, request: &[u8]) -> Reply {
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return Reply::error("要求の形式が正しくありません");
    };
    let bad_params = || Reply::error("引数が正しくありません");
    match request.method.as_str() {
        "version" => Reply::ok(json!({"version": version})),
        "html.read" => read_reply(request.params, HTML, &SERVED_HTML),
        "image.read" => read_reply(request.params, IMAGE, &SERVED_IMAGE),
        "ai_usage.read" => match crate::ai_usage::read_ai_usage() {
            Ok(usage) => match serde_json::to_value(&usage) {
                Ok(val) => Reply::ok(val),
                Err(e) => Reply::error(&e.to_string()),
            },
            Err(e) => Reply::error(&e),
        },
        "ai_usage.launchd_status" => match crate::ai_usage::launchd_status() {
            Ok(enabled) => Reply::ok(json!({"enabled": enabled})),
            Err(e) => Reply::error(&e),
        },
        "ai_usage.launchd_set" => {
            let Ok(params) = serde_json::from_value::<AiUsageLaunchdSetParams>(request.params)
            else {
                return bad_params();
            };
            let interval = params
                .interval_secs
                .unwrap_or(crate::ai_usage::START_INTERVAL_SECS);
            if !crate::ai_usage::is_valid_fetch_interval(interval) {
                return bad_params();
            }
            match crate::ai_usage::set_launchd_with_interval(params.enabled, interval) {
                Ok(enabled) => Reply::ok(json!({"enabled": enabled})),
                Err(e) => Reply::error(&e),
            }
        }
        "orca_account.list" => orca_account_reply(crate::orca_account::list_here()),
        "orca_account.select" => {
            let Ok(params) = serde_json::from_value::<OrcaAccountSelectParams>(request.params)
            else {
                return bad_params();
            };
            if let Err(e) = crate::orca_account::check_account(&params.account) {
                return Reply::error(&e);
            }
            orca_account_reply(crate::orca_account::select_here(&params.account))
        }
        "sessions.manifest" => {
            let params = if request.params.is_null() {
                SessionsManifestParams {
                    since_mtime_ms: None,
                    after: None,
                    limit: None,
                }
            } else {
                let Ok(p) = serde_json::from_value::<SessionsManifestParams>(request.params) else {
                    return bad_params();
                };
                p
            };
            let roots = tsunagiai_sessions::ingest::SourceRoots::discover_default();
            let page = tsunagiai_sessions::ingest::manifest_page(
                &roots,
                params.since_mtime_ms,
                params.after.as_deref(),
                params.limit.unwrap_or(200),
            );
            match serde_json::to_value(&page) {
                Ok(val) => Reply::ok(val),
                Err(e) => Reply::error(&e.to_string()),
            }
        }
        "sessions.read" => {
            let Ok(params) = serde_json::from_value::<SessionsReadParams>(request.params) else {
                return bad_params();
            };
            let roots = tsunagiai_sessions::ingest::SourceRoots::discover_default();
            match tsunagiai_sessions::ingest::read_from(
                &roots,
                &params.source_id,
                params.offset.unwrap_or(0),
                tsunagiai_sessions::ingest::CHUNK_BYTE_BUDGET,
                Duration::from_millis(tsunagiai_sessions::ingest::CHUNK_TIME_BUDGET_MS),
            ) {
                Ok(chunk) => match serde_json::to_value(&chunk) {
                    Ok(val) => Reply::ok(val),
                    Err(e) => Reply::error(&e.to_string()),
                },
                Err(e) => Reply::error(&e),
            }
        }
        "sessions.live" => {
            let bindings = tsunagiai_sessions::live::discover_live_bindings(None);
            match serde_json::to_value(&bindings) {
                Ok(val) => Reply::ok(val),
                Err(e) => Reply::error(&e.to_string()),
            }
        }
        "subscribe" => Reply {
            subscribe: true,
            ..Reply::ok(json!({"subscribed": true}))
        },
        "stop" => Reply {
            stop: true,
            ..Reply::ok(json!({"stopping": true}))
        },
        _ => Reply::error(UNKNOWN_METHOD),
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PushWaits {
    ack: Duration,
    whole: Duration,
}

/// The daemon reads the method for this and nothing else of the request.
fn waits(request: &PushRequest) -> PushWaits {
    if request.method == crate::database::query::QUERY_METHOD {
        PushWaits {
            ack: DB_QUERY_ACK_TIMEOUT,
            whole: DB_QUERY_WAIT,
        }
    } else if request.method == crate::mcp_auth::PUSH_METHOD {
        PushWaits {
            ack: MCP_AUTH_ACK_TIMEOUT,
            whole: MCP_AUTH_WAIT,
        }
    } else if request.method == crate::teammate::PUSH_METHOD
        || crate::teammate::TALK_PUSH_METHODS.contains(&request.method.as_str())
    {
        PushWaits {
            ack: TEAMMATE_ACK_TIMEOUT,
            whole: TEAMMATE_WAIT,
        }
    } else if request.method == crate::teammate::STOP_PUSH_METHOD {
        PushWaits {
            ack: TEAMMATE_STOP_ACK_TIMEOUT,
            whole: TEAMMATE_STOP_WAIT,
        }
    } else if request.method == crate::teammate::GROUP_PUSH_METHOD {
        PushWaits {
            ack: GROUP_START_ACK_TIMEOUT,
            whole: GROUP_START_WAIT,
        }
    } else if request.method == crate::document_place::PUSH_METHOD {
        PushWaits {
            ack: PLACE_ACK_TIMEOUT,
            whole: PLACE_WAIT,
        }
    } else if request.method == crate::orca_bots::PUSH_METHOD {
        PushWaits {
            ack: BOT_CREATE_ACK_TIMEOUT,
            whole: BOT_CREATE_WAIT,
        }
    } else if crate::orca_bot_chat::by_id::PUSH_METHODS.contains(&request.method.as_str()) {
        PushWaits {
            ack: BOT_CHAT_ACK_TIMEOUT,
            whole: BOT_CHAT_WAIT,
        }
    } else if request.method == crate::mail_push::INBOX_METHOD
        || request.method == crate::mail_push::THREAD_METHOD
    {
        PushWaits {
            ack: MAIL_ACK_TIMEOUT,
            whole: MAIL_WAIT,
        }
    } else if [
        todo_push::PROJECTS_METHOD,
        todo_push::TASKS_METHOD,
        todo_push::ADD_TASK_METHOD,
    ]
    .contains(&request.method.as_str())
    {
        PushWaits {
            ack: TODO_ACK_TIMEOUT,
            whole: TODO_WAIT,
        }
    } else {
        PushWaits {
            ack: PUSH_ACK_TIMEOUT,
            whole: PUSH_WAIT,
        }
    }
}

struct Delivery {
    request: PushRequest,
    done: oneshot::Sender<Result<Option<Value>, String>>,
}

/// The newest `subscribe` replaces the connection before it, which is closed.
#[derive(Default)]
pub struct Hub {
    app: Mutex<Option<mpsc::Sender<Delivery>>>,
}

impl Hub {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn attach(&self) -> mpsc::Receiver<Delivery> {
        let (sender, receiver) = mpsc::channel(PUSH_QUEUE);
        *self.app.lock().unwrap_or_else(PoisonError::into_inner) = Some(sender);
        receiver
    }

    pub async fn push(&self, request: PushRequest) -> Result<Option<Value>, String> {
        let sender = self
            .app
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .ok_or(NOT_CONNECTED)?;
        let (done, answer) = oneshot::channel();
        timeout(waits(&request).whole, async {
            sender
                .send(Delivery { request, done })
                .await
                .map_err(|_| NOT_CONNECTED.to_owned())?;
            answer
                .await
                .map_err(|_| "アプリに届きませんでした".to_owned())?
        })
        .await
        .unwrap_or_else(|_| Err("時間内にアプリが受け取りませんでした".to_owned()))
    }
}

/// Sends one push under its `id`, which the app's answer carries back. An error is a connection that failed (it ends).
async fn send_push<S>(
    socket: &mut WebSocketStream<S>,
    channel: &mut Channel,
    id: u64,
    request: &PushRequest,
) -> Result<(), String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let frame = channel.seal(
        &serde_json::to_vec(&json!({"push": request, "id": id})).map_err(|e| e.to_string())?,
    )?;
    socket
        .send(Message::Binary(frame.into()))
        .await
        .map_err(|_| BROKEN_PUSH.to_owned())
}

/// A push the app has not answered yet. The answer carries the `id` of its push; an answer with none (an app of before #1957, which answers one by one in order) is the oldest one's.
type PushAnswer = Result<Option<Value>, String>;

struct Waiting {
    done: oneshot::Sender<PushAnswer>,
    ack_by: Instant,
}

const BROKEN_PUSH: &str = "アプリとの接続が切れました";
const NO_ANSWER: &str = "アプリが時間内に答えませんでした";

/// The connection ends, and every push still waiting fails with the reason.
fn end_pushes(waiting: BTreeMap<u64, Waiting>, reason: &str) -> Option<()> {
    for waited in waiting.into_values() {
        let _ = waited.done.send(Err(reason.to_owned()));
    }
    None
}

async fn push_loop<S>(
    socket: &mut WebSocketStream<S>,
    channel: &mut Channel,
    mut deliveries: mpsc::Receiver<Delivery>,
) -> Option<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut beat = tokio::time::interval(HEARTBEAT);
    beat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    beat.tick().await;
    let mut waiting: BTreeMap<u64, Waiting> = BTreeMap::new();
    // The pushes that failed for want of an answer. The app may still be running them and may answer them late, so each keeps its place in flight until it does (#2146).
    let mut expired: BTreeSet<u64> = BTreeSet::new();
    let mut last_id = 0u64;
    loop {
        let ack_by = waiting.values().map(|waited| waited.ack_by).min();
        tokio::select! {
            delivery = deliveries.recv(), if waiting.len() + expired.len() < PUSH_IN_FLIGHT => {
                let delivery = delivery?;
                // The one who pushed gave up while this waited its turn (`Hub::push` ran out of time and failed): the app is not asked, or the request it was told had failed would be done later.
                if delivery.done.is_closed() {
                    continue;
                }
                last_id += 1;
                if let Err(error) = send_push(socket, channel, last_id, &delivery.request).await {
                    let _ = delivery.done.send(Err(error));
                    return end_pushes(waiting, BROKEN_PUSH);
                }
                waiting.insert(last_id, Waiting {
                    done: delivery.done,
                    ack_by: Instant::now() + waits(&delivery.request).ack,
                });
            }
            frame = next_binary(socket) => {
                let answer = frame
                    .and_then(|frame| channel.open(&frame))
                    .and_then(|plain| serde_json::from_slice::<Value>(&plain).ok());
                let Some(answer) = answer else {
                    return end_pushes(waiting, BROKEN_PUSH);
                };
                let id = answer["id"].as_u64().or_else(|| waiting.keys().chain(expired.iter()).min().copied());
                if id.is_some_and(|id| expired.remove(&id)) {
                    continue;
                }
                let (Some(waited), Some(ack)) = (id.and_then(|id| waiting.remove(&id)), answer["ack"].as_bool()) else {
                    return end_pushes(waiting, BROKEN_PUSH);
                };
                let _ = waited.done.send(if ack {
                    Ok(answer.get("result").filter(|v| !v.is_null()).cloned())
                } else {
                    Err(answer["error"].as_str().unwrap_or("アプリが断りました").to_owned())
                });
            }
            _ = async {
                match ack_by {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending().await,
                }
            } => {
                // Only the pushes whose time ran out fail: a long one (`project_group.start`) still inside its own time goes on waiting. The connection is cut when nothing is left waiting, or when the app has not answered too many (it may be gone, and a cut is how the app finds out and connects again).
                let now = Instant::now();
                let overdue: Vec<u64> = waiting
                    .iter()
                    .filter(|(_, waited)| waited.ack_by <= now)
                    .map(|(id, _)| *id)
                    .collect();
                for id in overdue {
                    if let Some(waited) = waiting.remove(&id) {
                        let _ = waited.done.send(Err(NO_ANSWER.to_owned()));
                        expired.insert(id);
                    }
                }
                if waiting.is_empty() || expired.len() >= PUSH_IN_FLIGHT {
                    return end_pushes(waiting, BROKEN_PUSH);
                }
            }
            _ = beat.tick() => {
                let frame = channel.seal(&serde_json::to_vec(&json!({"heartbeat": true})).ok()?).ok()?;
                socket.send(Message::Binary(frame.into())).await.ok()?;
            }
        }
    }
}

/// In `remote/`, a folder for this user only.
pub fn push_socket(config: &Path) -> PathBuf {
    remote_dir(config).join(PUSH_SOCKET_FILE)
}

/// A tool that must act on the owner's Mac (such as `mcp_auth`) pushes to the app on such a PC and never falls back to writing locally.
pub fn is_remote_pc(config: &Path) -> bool {
    push_socket(config).exists() || remote_dir(config).join(CLIENT_PUB_FILE).exists()
}

/// One request from a `tsunagiai-mcp` of this PC: the whole of it is one `PushRequest` in JSON, and the daemon answers `{"ok": true}` (with the app's `"result"` when the handler gave one) or `{"ok": false, "error": …}` and closes.
#[cfg(unix)]
async fn local_handle(mut stream: tokio::net::UnixStream, hub: &Hub) -> Option<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut text = Vec::new();
    timeout(
        HANDSHAKE_DEADLINE,
        (&mut stream)
            .take(MAX_PAYLOAD as u64 + 1)
            .read_to_end(&mut text),
    )
    .await
    .ok()?
    .ok()?;
    let pushed = if text.len() > MAX_PAYLOAD {
        Err("送る内容が大きすぎます".to_owned())
    } else {
        match serde_json::from_slice::<PushRequest>(&text) {
            Ok(request) => hub.push(request).await,
            Err(_) => Err("要求の形式が正しくありません".to_owned()),
        }
    };
    let reply = match pushed {
        Ok(None) => json!({"ok": true}),
        Ok(Some(result)) => json!({"ok": true, "result": result}),
        Err(error) => json!({"ok": false, "error": error}),
    };
    stream
        .write_all(&serde_json::to_vec(&reply).ok()?)
        .await
        .ok()?;
    stream.shutdown().await.ok()
}

/// A file left by a daemon that is gone is replaced; the socket is for this user only.
#[cfg(unix)]
fn serve_local(socket: &Path, hub: Arc<Hub>) -> Result<tokio::task::JoinHandle<()>, String> {
    use std::os::unix::fs::PermissionsExt;
    let failed = |e: std::io::Error| format!("{} を作れません: {e}", socket.display());
    let _ = std::fs::remove_file(socket);
    let listener = tokio::net::UnixListener::bind(socket).map_err(failed)?;
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o600)).map_err(failed)?;
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    Ok(tokio::spawn(async move {
        let mut tasks = JoinSet::new();
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            let Ok(slot) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let hub = hub.clone();
            tasks.spawn(async move {
                local_handle(stream, &hub).await;
                drop(slot);
            });
            while tasks.try_join_next().is_some() {}
        }
    }))
}

#[cfg(not(unix))]
fn serve_local(_: &Path, _: Arc<Hub>) -> Result<tokio::task::JoinHandle<()>, String> {
    Err("unix のみ対応しています".to_owned())
}

#[cfg(unix)]
pub async fn push_to_daemon_result(
    config: &Path,
    request: &PushRequest,
) -> Result<Option<Value>, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let send = serde_json::to_vec(request).map_err(|e| e.to_string())?;
    timeout(waits(request).whole + HANDSHAKE_DEADLINE, async {
        let mut stream = tokio::net::UnixStream::connect(push_socket(config))
            .await
            .map_err(|_| "サーバーが動いていません".to_owned())?;
        stream.write_all(&send).await.map_err(|e| e.to_string())?;
        stream.shutdown().await.map_err(|e| e.to_string())?;
        let mut text = Vec::new();
        (&mut stream)
            .take(MAX_PAYLOAD as u64)
            .read_to_end(&mut text)
            .await
            .map_err(|e| e.to_string())?;
        let reply: Value = serde_json::from_slice(&text)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())?;
        if reply["ok"] == true {
            Ok(reply.get("result").filter(|v| !v.is_null()).cloned())
        } else {
            Err(reply["error"]
                .as_str()
                .unwrap_or("サーバーが断りました")
                .to_owned())
        }
    })
    .await
    .unwrap_or_else(|_| Err("時間内に答えませんでした".to_owned()))
}

#[cfg(not(unix))]
pub async fn push_to_daemon_result(_: &Path, _: &PushRequest) -> Result<Option<Value>, String> {
    Err("unix のみ対応しています".to_owned())
}

pub struct Setup {
    pub secret: [u8; 32],
    pub client_public: [u8; 32],
    pub version: String,
}

fn socket_config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME))
}

async fn next_binary<S>(socket: &mut WebSocketStream<S>) -> Option<Vec<u8>>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        match socket.next().await? {
            Ok(Message::Binary(bytes)) => return Some(bytes.to_vec()),
            Ok(Message::Ping(_) | Message::Pong(_)) => {}
            _ => return None,
        }
    }
}

fn sealed_reply(channel: &mut Channel, body: &Value) -> Option<Vec<u8>> {
    let bytes = serde_json::to_vec(body).ok()?;
    if bytes.len() > MAX_PAYLOAD {
        let error = Reply::error("答えが大きすぎます").body;
        return channel.seal(&serde_json::to_vec(&error).ok()?).ok();
    }
    channel.seal(&bytes).ok()
}

/// Anything that is not right (a frame that does not open included) ends it with no answer.
async fn handle<S>(stream: S, setup: &Setup, hub: &Hub, stop: &Notify) -> Option<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    // From the accept to the first sealed frame, one limit for the whole: a client that is slow in each step is cut at `HANDSHAKE_DEADLINE`, not at three times that.
    let begun = Instant::now();
    let mut socket = timeout(
        HANDSHAKE_DEADLINE,
        accept_async_with_config(stream, Some(socket_config())),
    )
    .await
    .ok()?
    .ok()?;
    let hello = timeout(
        HANDSHAKE_DEADLINE.saturating_sub(begun.elapsed()),
        next_binary(&mut socket),
    )
    .await
    .ok()??;
    let (ready, mut channel) = accept_hello(&setup.secret, &setup.client_public, &hello).ok()?;
    socket.send(Message::Binary(ready.into())).await.ok()?;
    let mut limit = HANDSHAKE_DEADLINE.saturating_sub(begun.elapsed());
    loop {
        let frame = timeout(limit, next_binary(&mut socket)).await.ok()??;
        limit = IDLE_LIMIT;
        let request = channel.open(&frame)?;
        // `page.read` runs `orca` and `git`, so a request is served on a thread that may block.
        let version = setup.version.clone();
        let reply = tokio::task::spawn_blocking(move || dispatch(&version, &request))
            .await
            .ok()?;
        // The connection is the one of the pushes from before the reply, so a push right after it is not lost.
        let deliveries = reply.subscribe.then(|| hub.attach());
        let sealed = sealed_reply(&mut channel, &reply.body)?;
        socket.send(Message::Binary(sealed.into())).await.ok()?;
        if let Some(deliveries) = deliveries {
            return push_loop(&mut socket, &mut channel, deliveries).await;
        }
        if reply.stop {
            stop.notify_one();
            return Some(());
        }
    }
}

#[cfg(test)]
pub async fn serve(listener: TcpListener, setup: Setup) {
    serve_with(listener, setup, Hub::new()).await;
}

/// The connections end when this does.
pub async fn serve_with(listener: TcpListener, setup: Setup, hub: Arc<Hub>) {
    let setup = Arc::new(setup);
    let stop = Arc::new(Notify::new());
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            () = stop.notified() => return,
            _ = connections.join_next(), if !connections.is_empty() => {}
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                let Ok(slot) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                let (setup, hub, stop) = (setup.clone(), hub.clone(), stop.clone());
                connections.spawn(async move {
                    handle(stream, &setup, &hub, &stop).await;
                    drop(slot);
                });
            }
        }
    }
}

pub struct Client {
    socket: WebSocketStream<TcpStream>,
    channel: Channel,
}

impl Client {
    /// Connects to `host:port` and does the handshake. The server is not known to hold the pinned key until a call is answered: with another key, the answer does not open.
    #[cfg(test)]
    pub async fn connect(
        host: &str,
        port: u16,
        client_secret: [u8; 32],
        server_public: [u8; 32],
    ) -> Result<Self, String> {
        Self::connect_within(host, port, client_secret, server_public, HANDSHAKE_DEADLINE).await
    }

    /// For a caller that has less time than `HANDSHAKE_DEADLINE`.
    pub async fn connect_within(
        host: &str,
        port: u16,
        client_secret: [u8; 32],
        server_public: [u8; 32],
        deadline: Duration,
    ) -> Result<Self, String> {
        let handshake = ClientHandshake::new(client_secret, server_public)?;
        timeout(deadline, async {
            let stream = TcpStream::connect((host, port))
                .await
                .map_err(|e| format!("{host}:{port} につなげません: {e}"))?;
            let url = if host.contains(':') {
                format!("ws://[{host}]:{port}/")
            } else {
                format!("ws://{host}:{port}/")
            };
            let (mut socket, _) = client_async_with_config(url, stream, Some(socket_config()))
                .await
                .map_err(|e| format!("{host}:{port} と WebSocket を始められません: {e}"))?;
            socket
                .send(Message::Binary(handshake.hello().into()))
                .await
                .map_err(|e| e.to_string())?;
            let ready = next_binary(&mut socket)
                .await
                .ok_or("サーバーが応答しませんでした")?;
            let channel = handshake.accept_ready(&ready)?;
            Ok(Self { socket, channel })
        })
        .await
        .unwrap_or_else(|_| Err("時間内に接続できませんでした".to_owned()))
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.call_within(method, params, CALL_TIMEOUT).await
    }

    async fn call_within(
        &mut self,
        method: &str,
        params: Value,
        limit: Duration,
    ) -> Result<Value, String> {
        let request = serde_json::to_vec(&json!({"method": method, "params": params}))
            .map_err(|e| e.to_string())?;
        let sealed = self.channel.seal(&request)?;
        timeout(limit, async {
            self.socket
                .send(Message::Binary(sealed.into()))
                .await
                .map_err(|e| e.to_string())?;
            let frame = next_binary(&mut self.socket)
                .await
                .ok_or("サーバーが応答しませんでした")?;
            let plain = self
                .channel
                .open(&frame)
                .ok_or("サーバーの答えを開けませんでした")?;
            let reply: Value = serde_json::from_slice(&plain)
                .map_err(|_| "サーバーの答えの形式が正しくありません")?;
            if reply["ok"] == true {
                Ok(reply["result"].clone())
            } else {
                Err(reply["error"]
                    .as_str()
                    .unwrap_or("サーバーが断りました")
                    .to_owned())
            }
        })
        .await
        .unwrap_or_else(|_| Err("時間内に答えませんでした".to_owned()))
    }

    pub async fn version(&mut self) -> Result<String, String> {
        let result = self.call("version", Value::Null).await?;
        result["version"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// When the remote `tsunagiai-mcp` does not support `html.read` yet, it returns a Japanese error prompting an update (A-31, #1795).
    pub async fn html_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        check_html_path(path)?;
        self.read_chunks("html.read", path, HTML).await
    }

    /// The same for `image.read`, which the app puts through `formation_image::prepare` (A-8, #2414).
    pub async fn image_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        check_image_path(path)?;
        self.read_chunks("image.read", path, IMAGE).await
    }

    async fn read_chunks(
        &mut self,
        method: &str,
        path: &str,
        kind: Kind,
    ) -> Result<Vec<u8>, String> {
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        let mut bytes: Vec<u8> = Vec::new();
        let mut first_total: Option<u64> = None;
        loop {
            let result = self
                .call(method, json!({"path": path, "offset": bytes.len()}))
                .await
                .map_err(map_read_error)?;
            let total = result["total"].as_u64().ok_or_else(bad)?;
            if total > kind.limit as u64 {
                return Err(bad());
            }
            if *first_total.get_or_insert(total) != total {
                return Err("ファイルが読んでいる間に差し替わりました".to_owned());
            }
            let part = STANDARD
                .decode(result["data"].as_str().ok_or_else(bad)?)
                .map_err(|_| bad())?;
            bytes.extend_from_slice(&part);
            if bytes.len() as u64 > total {
                return Err(bad());
            }
            if bytes.len() as u64 == total {
                return Ok(bytes);
            }
            if part.is_empty() {
                return Err(bad());
            }
        }
    }

    pub async fn ai_usage_read(&mut self) -> Result<crate::ai_usage::AiUsage, String> {
        let result = self.call("ai_usage.read", Value::Null).await?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    pub async fn ai_usage_launchd_status(&mut self) -> Result<bool, String> {
        let result = self.call("ai_usage.launchd_status", Value::Null).await?;
        result["enabled"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    pub async fn ai_usage_launchd_set(
        &mut self,
        enabled: bool,
        interval_secs: Option<u32>,
    ) -> Result<bool, String> {
        let params = match interval_secs {
            Some(secs) => json!({"enabled": enabled, "intervalSecs": secs}),
            None => json!({"enabled": enabled}),
        };
        let result = self.call("ai_usage.launchd_set", params).await?;
        result["enabled"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The Claude accounts of this PC's Orca (A-63): only the id and the address of each row.
    pub async fn orca_account_list(&mut self) -> Result<crate::orca_account::OrcaAccounts, String> {
        // The daemon runs `orca account list` for up to 15 seconds.
        let result = self
            .call_within("orca_account.list", Value::Null, ORCA_ACCOUNT_LIST_TIMEOUT)
            .await
            .map_err(map_read_error)?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// `account` is an id from a fresh list, or `system`; the daemon refuses any other and answers the list read again.
    pub async fn orca_account_select(
        &mut self,
        account: &str,
    ) -> Result<crate::orca_account::OrcaAccounts, String> {
        // The daemon reads the list, runs `orca account select` (up to 60 seconds) and reads the list again.
        let result = self
            .call_within(
                "orca_account.select",
                json!({"account": account}),
                ORCA_ACCOUNT_SELECT_TIMEOUT,
            )
            .await
            .map_err(map_read_error)?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    pub async fn sessions_manifest(
        &mut self,
        since_mtime_ms: Option<i64>,
        after: Option<&str>,
        limit: usize,
    ) -> Result<tsunagiai_sessions::model::ManifestPage, String> {
        let params = json!({
            "sinceMtimeMs": since_mtime_ms,
            "after": after,
            "limit": limit,
        });
        let result = self.call("sessions.manifest", params).await?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    pub async fn sessions_read(
        &mut self,
        source_id: &str,
        offset: u64,
    ) -> Result<tsunagiai_sessions::model::IngestChunk, String> {
        let params = json!({
            "sourceId": source_id,
            "offset": offset,
        });
        let result = self.call("sessions.read", params).await?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    pub async fn sessions_live(
        &mut self,
    ) -> Result<Vec<tsunagiai_sessions::model::SessionLiveBinding>, String> {
        let result = self.call("sessions.live", Value::Null).await?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    #[cfg(test)]
    pub async fn stop(&mut self) -> Result<(), String> {
        self.call("stop", Value::Null).await.map(|_| ())
    }

    /// The one that was subscribed before, if any, is closed by the daemon.
    pub async fn subscribe(mut self) -> Result<Pushes, String> {
        self.call("subscribe", Value::Null).await?;
        Ok(Pushes {
            socket: self.socket,
            channel: self.channel,
        })
    }
}

pub type PushHandler = Arc<
    dyn Fn(PushRequest) -> Pin<Box<dyn Future<Output = Result<Option<Value>, String>> + Send>>
        + Send
        + Sync,
>;

pub struct Pushes {
    socket: WebSocketStream<TcpStream>,
    channel: Channel,
}

impl Pushes {
    /// The pushes run side by side, so a long one (a group start) does not hold the ones behind it, and each answer goes back under the `id` of its push. A push that is still running when the connection ends is stopped with it (#1957).
    pub async fn run(mut self, handler: &PushHandler) -> String {
        const BAD: &str = "サーバーの答えの形式が正しくありません";
        let mut running: JoinSet<(Option<u64>, PushAnswer)> = JoinSet::new();
        let mut silent_by = Instant::now() + PUSH_SILENCE;
        loop {
            let (id, done) = tokio::select! {
                frame = next_binary(&mut self.socket) => {
                    silent_by = Instant::now() + PUSH_SILENCE;
                    let Some(frame) = frame else {
                        return "接続が閉じられました".to_owned();
                    };
                    let Some(plain) = self.channel.open(&frame) else {
                        return "サーバーの答えを開けませんでした".to_owned();
                    };
                    let Ok(message) = serde_json::from_slice::<Value>(&plain) else {
                        return BAD.to_owned();
                    };
                    if message["heartbeat"] == true {
                        continue;
                    }
                    let Ok(request) = serde_json::from_value::<PushRequest>(message["push"].clone()) else {
                        return BAD.to_owned();
                    };
                    let (id, work) = (message["id"].as_u64(), handler(request));
                    running.spawn(async move { (id, work.await) });
                    continue;
                }
                _ = tokio::time::sleep_until(silent_by) => return "サーバーが黙っています".to_owned(),
                Some(ended) = running.join_next(), if !running.is_empty() => match ended {
                    Ok(ended) => ended,
                    Err(_) => return "アプリの処理が止まりました".to_owned(),
                },
            };
            let mut answer = match done {
                Ok(Some(result)) if result.to_string().len() > MAX_RESULT => {
                    json!({"ack": false, "error": "答えが大きすぎます"})
                }
                Ok(Some(result)) => json!({"ack": true, "result": result}),
                Ok(None) => json!({"ack": true}),
                Err(error) => json!({"ack": false, "error": error}),
            };
            if let Some(id) = id {
                answer["id"] = json!(id);
            }
            let sent = match serde_json::to_vec(&answer) {
                Ok(bytes) => self.channel.seal(&bytes),
                Err(e) => Err(e.to_string()),
            };
            let Ok(sealed) = sent else {
                return BAD.to_owned();
            };
            if self
                .socket
                .send(Message::Binary(sealed.into()))
                .await
                .is_err()
            {
                return "接続が閉じられました".to_owned();
            }
        }
    }
}

pub fn remote_dir(config: &Path) -> PathBuf {
    config.join(REMOTE_DIR)
}

fn private_dir(dir: &Path) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("{} を作れません: {e}", dir.display());
    std::fs::create_dir_all(dir).map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(failed)?;
    }
    Ok(())
}

/// Written through a temporary file and a rename, readable by this user only.
fn write_private(dir: &Path, file: &str, text: &str) -> Result<(), String> {
    use std::io::Write;
    let (path, tmp) = (dir.join(file), dir.join(format!("{file}.tmp")));
    let write = || -> std::io::Result<()> {
        let _ = std::fs::remove_file(&tmp);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut handle = options.open(&tmp)?;
        handle.write_all(text.as_bytes())?;
        handle.sync_all()?;
        std::fs::rename(&tmp, &path)
    };
    write().map_err(|e| format!("{} を書けません: {e}", path.display()))
}

fn read_key(dir: &Path, file: &str) -> Result<Option<[u8; 32]>, String> {
    match std::fs::read_to_string(dir.join(file)) {
        Ok(text) => canonical_32(text.trim())
            .map(Some)
            .ok_or_else(|| format!("{file} の形式が正しくありません")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{file} を読めません: {e}")),
    }
}

fn load_or_create_keys(dir: &Path) -> Result<([u8; 32], [u8; 32]), String> {
    let secret = match read_key(dir, SERVER_KEY_FILE)? {
        Some(secret) => secret,
        None => {
            let secret = random_32()?;
            write_private(dir, SERVER_KEY_FILE, &STANDARD.encode(secret))?;
            secret
        }
    };
    let public = public_of(&secret);
    write_private(dir, SERVER_PUB_FILE, &STANDARD.encode(public))?;
    Ok((secret, public))
}

fn pin_client_key(dir: &Path, given: Option<&str>) -> Result<bool, String> {
    let pinned = read_key(dir, CLIENT_PUB_FILE)?;
    let Some(given) = given else {
        return pinned
            .map(|_| false)
            .ok_or_else(|| "アプリの公開鍵が固定されていません".to_owned());
    };
    let key = canonical_32(given).ok_or("アプリの公開鍵の形式が正しくありません")?;
    if pinned.is_some_and(|p| equal(&p, &key)) {
        return Ok(false);
    }
    write_private(dir, CLIENT_PUB_FILE, &STANDARD.encode(key))?;
    Ok(true)
}

fn read_version(dir: &Path) -> String {
    std::fs::read_to_string(dir.join(VERSION_FILE))
        .ok()
        .map(|text| text.trim().to_owned())
        .filter(|v| !v.is_empty() && v.len() <= 32 && v.chars().all(|c| c.is_ascii_graphic()))
        .unwrap_or_else(|| DEFAULT_VERSION.to_owned())
}

pub fn bind_address(bind: &str) -> Result<IpAddr, String> {
    bind.parse()
        .map_err(|_| "--bind には IP アドレスを指定してください".to_owned())
}

#[derive(Debug, PartialEq)]
struct Running {
    pid: i32,
    version: String,
    bind: String,
}

fn pid_line(pid: u32, version: &str, bind: &str) -> String {
    format!("{pid} {version} {bind}")
}

fn parse_pid_line(text: &str) -> Option<Running> {
    let mut words = text.split_whitespace();
    let pid = words.next()?.parse::<i32>().ok().filter(|p| *p > 1)?;
    let (version, bind) = (words.next()?, words.next()?);
    words.next().is_none().then(|| Running {
        pid,
        version: version.to_owned(),
        bind: bind.to_owned(),
    })
}

#[derive(Debug, PartialEq)]
enum Plan {
    Keep,
    Restart,
    Start,
}

fn plan(running: Option<&Running>, version: &str, bind: &str, key_changed: bool) -> Plan {
    match running {
        None => Plan::Start,
        Some(r) if r.version == version && r.bind == bind && !key_changed => Plan::Keep,
        Some(_) => Plan::Restart,
    }
}

pub fn ready_line(public_key_b64: &str, version: &str) -> String {
    format!("{READY_PREFIX}{public_key_b64} {version}")
}

pub fn parse_ready_line(line: &str) -> Option<(String, String)> {
    let mut words = line.trim().strip_prefix(READY_PREFIX)?.split(' ');
    let (key, version) = (words.next()?, words.next()?);
    (words.next().is_none() && canonical_32(key).is_some() && !version.is_empty())
        .then(|| (key.to_owned(), version.to_owned()))
}

pub fn error_line(reason: &str) -> String {
    let one_line: Vec<&str> = reason.split_whitespace().collect();
    format!("{ERROR_PREFIX}{}", one_line.join(" "))
}

pub fn parse_error_line(line: &str) -> Option<String> {
    line.trim().strip_prefix(ERROR_PREFIX).map(str::to_owned)
}

#[cfg(unix)]
mod process {
    use std::{path::Path, time::Duration};

    pub fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    /// A pid that the system gave to another program is left alone.
    pub fn is_server(pid: i32) -> bool {
        std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "args="])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .is_some_and(|o| {
                let args = String::from_utf8_lossy(&o.stdout);
                args.contains("tsunagiai-mcp") && args.contains("--serve-run")
            })
    }

    fn wait_gone(pid: i32, tries: u32) -> bool {
        for _ in 0..tries {
            if !alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        !alive(pid)
    }

    pub fn terminate(pid: i32) -> bool {
        // SAFETY: a signal to a process that `is_server` named.
        unsafe { libc::kill(pid, libc::SIGTERM) };
        if wait_gone(pid, 60) {
            return true;
        }
        // SAFETY: as above.
        unsafe { libc::kill(pid, libc::SIGKILL) };
        wait_gone(pid, 60)
    }

    pub fn spawn(exe: &Path, bind: &str) -> std::io::Result<std::process::Child> {
        use std::os::unix::process::CommandExt;
        let mut command = std::process::Command::new(exe);
        command
            .args(["--serve-run", "--bind", bind])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        // SAFETY: setsid is async-signal-safe, and nothing else runs between fork and exec.
        unsafe {
            command.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        command.spawn()
    }
}

#[cfg(not(unix))]
mod process {
    use std::path::Path;

    pub fn alive(_: i32) -> bool {
        false
    }

    pub fn is_server(_: i32) -> bool {
        false
    }

    pub fn terminate(_: i32) -> bool {
        false
    }

    pub fn spawn(_: &Path, _: &str) -> std::io::Result<std::process::Child> {
        Err(std::io::Error::other("unix のみ対応しています"))
    }
}

fn running_server(dir: &Path) -> Option<Running> {
    let running = parse_pid_line(&std::fs::read_to_string(dir.join(PID_FILE)).ok()?)?;
    (process::alive(running.pid) && process::is_server(running.pid)).then_some(running)
}

fn stop_running(dir: &Path, running: &Running) -> Result<(), String> {
    if !process::terminate(running.pid) {
        return Err("動いているサーバーを止められません".to_owned());
    }
    let _ = std::fs::remove_file(dir.join(PID_FILE));
    let _ = std::fs::remove_file(dir.join(PUSH_SOCKET_FILE));
    Ok(())
}

/// Returns when the daemon listens: it writes its `pid` file once it has bound the port.
fn start_daemon(dir: &Path, exe: &Path, bind: &str) -> Result<(), String> {
    let _ = std::fs::remove_file(dir.join(PID_FILE));
    let mut child =
        process::spawn(exe, bind).map_err(|e| format!("サーバーを起動できません: {e}"))?;
    let pid = i32::try_from(child.id()).unwrap_or(0);
    let started = |text: String| parse_pid_line(&text).is_some_and(|r| r.pid == pid);
    for _ in 0..100 {
        if std::fs::read_to_string(dir.join(PID_FILE)).is_ok_and(started) {
            return Ok(());
        }
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(format!(
        "サーバーが待ち受けを始められませんでした（{bind}:{PORT} が使われていないか確かめてください）"
    ))
}

pub fn serve_command(
    config: &Path,
    exe: &Path,
    bind: &str,
    client_key: Option<&str>,
) -> Result<String, String> {
    bind_address(bind)?;
    let dir = remote_dir(config);
    private_dir(&dir)?;
    let (_, public) = load_or_create_keys(&dir)?;
    let key_changed = pin_client_key(&dir, client_key)?;
    let version = read_version(&dir);
    let running = running_server(&dir);
    match plan(running.as_ref(), &version, bind, key_changed) {
        Plan::Keep => {}
        Plan::Restart => {
            if let Some(running) = &running {
                stop_running(&dir, running)?;
            }
            start_daemon(&dir, exe, bind)?;
        }
        Plan::Start => start_daemon(&dir, exe, bind)?,
    }
    Ok(ready_line(&STANDARD.encode(public), &version))
}

pub fn serve_stop(config: &Path) -> Result<(), String> {
    let dir = remote_dir(config);
    if let Some(running) = running_server(&dir) {
        stop_running(&dir, &running)?;
    }
    Ok(())
}

pub async fn run_daemon(config: &Path, bind: &str) -> Result<(), String> {
    let address = bind_address(bind)?;
    let dir = remote_dir(config);
    let secret = read_key(&dir, SERVER_KEY_FILE)?.ok_or("サーバーの鍵がありません")?;
    let client_public = read_key(&dir, CLIENT_PUB_FILE)?
        .ok_or("アプリの公開鍵が固定されていないので、待ち受けません")?;
    let version = read_version(&dir);
    let listener = TcpListener::bind((address, PORT))
        .await
        .map_err(|e| format!("{bind}:{PORT} で待ち受けられません: {e}"))?;
    let pid = std::process::id();
    let hub = Hub::new();
    let local = serve_local(&push_socket(config), hub.clone())?;
    // A failure is only logged (A-48, #2039; see `ai_usage::sync_fetch_script_if_installed`).
    #[cfg(all(target_os = "macos", not(feature = "e2e")))]
    tokio::task::spawn_blocking(crate::ai_usage::sync_fetch_script_if_installed);
    write_private(&dir, PID_FILE, &pid_line(pid, &version, bind))?;
    serve_with(
        listener,
        Setup {
            secret,
            client_public,
            version,
        },
        hub,
    )
    .await;
    local.abort();
    // The files of a server that was replaced are another process's: leave them.
    if std::fs::read_to_string(dir.join(PID_FILE))
        .ok()
        .and_then(|text| parse_pid_line(&text))
        .is_some_and(|r| r.pid as u32 == pid)
    {
        let _ = std::fs::remove_file(dir.join(PID_FILE));
        let _ = std::fs::remove_file(dir.join(PUSH_SOCKET_FILE));
    }
    Ok(())
}

#[derive(Debug, PartialEq)]
pub enum Mode {
    /// `--serve --bind {host} [--client-key {key}]`
    Serve {
        bind: String,
        client_key: Option<String>,
    },
    /// `--serve-run --bind {host}`: what `--serve` starts as the daemon.
    Run { bind: String },
    /// `--serve-stop`
    Stop,
}

/// A `--serve-stop` that is the value of another flag (`--calendar --serve-stop`) is no mode.
pub fn mode_of(args: impl IntoIterator<Item = String>) -> Result<Option<Mode>, String> {
    let args: Vec<String> = args.into_iter().collect();
    let has = |flag: &str| args.first().is_some_and(|a| a == flag);
    let value = |flag: &str| -> Result<Option<String>, String> {
        match args.iter().position(|a| a == flag) {
            None => Ok(None),
            Some(at) => args
                .get(at + 1)
                .cloned()
                .map(Some)
                .ok_or_else(|| format!("{flag} に値がありません")),
        }
    };
    let bind = || value("--bind")?.ok_or_else(|| "--bind がありません".to_owned());
    if has("--serve-stop") {
        Ok(Some(Mode::Stop))
    } else if has("--serve-run") {
        Ok(Some(Mode::Run { bind: bind()? }))
    } else if has("--serve") {
        Ok(Some(Mode::Serve {
            bind: bind()?,
            client_key: value("--client-key")?,
        }))
    } else {
        Ok(None)
    }
}

/// A line is on standard output, which the app reads from a terminal; the daemon prints nothing (its standard output is gone).
pub fn run(mode: Mode) -> i32 {
    let finish = |done: Result<Option<String>, String>| match done {
        Ok(line) => {
            if let Some(line) = line {
                println!("{line}");
            }
            0
        }
        Err(reason) => {
            println!("{}", error_line(&reason));
            1
        }
    };
    let config = match crate::identity::config_dir() {
        Ok(config) => config,
        Err(e) => return finish(Err(e)),
    };
    match mode {
        Mode::Serve { bind, client_key } => finish(
            std::env::current_exe()
                .map_err(|e| format!("自分の場所を知れません: {e}"))
                .and_then(|exe| serve_command(&config, &exe, &bind, client_key.as_deref()))
                .map(Some),
        ),
        Mode::Stop => finish(serve_stop(&config).map(|()| Some(STOPPED_LINE.to_owned()))),
        Mode::Run { bind } => {
            let done = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())
                .and_then(|runtime| runtime.block_on(run_daemon(&config, &bind)));
            i32::from(done.is_err())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-formation-server-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn pair(seed: u8) -> ([u8; 32], [u8; 32]) {
        let secret = [seed; 32];
        (secret, public_of(&secret))
    }

    fn channels(
        client_secret: [u8; 32],
        pinned_server: [u8; 32],
        server_secret: [u8; 32],
        pinned_client: [u8; 32],
    ) -> (Channel, Channel) {
        let client = ClientHandshake::with_ephemeral([7; 32], client_secret, pinned_server);
        let (ready, server) =
            answer_hello(&[9; 32], &server_secret, &pinned_client, &client.hello()).unwrap();
        (client.accept_ready(&ready).unwrap(), server)
    }

    fn matched() -> (Channel, Channel) {
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        channels(client_secret, server_public, server_secret, client_public)
    }

    #[test]
    fn frames_go_both_ways_in_order() {
        let (mut client, mut server) = matched();
        for i in 0..3u8 {
            let frame = client.seal(&[i; 5]).unwrap();
            assert_eq!(server.open(&frame), Some(vec![i; 5]));
            let frame = server.seal(&[i; 7]).unwrap();
            assert_eq!(client.open(&frame), Some(vec![i; 7]));
        }
    }

    #[test]
    fn a_frame_is_not_opened_twice_nor_out_of_order() {
        let (mut client, mut server) = matched();
        let first = client.seal(b"one").unwrap();
        let second = client.seal(b"two").unwrap();
        assert_eq!(server.open(&second), None, "out of order");
        assert_eq!(server.open(&first), Some(b"one".to_vec()));
        assert_eq!(server.open(&first), None, "replay");
        assert_eq!(server.open(&second), Some(b"two".to_vec()));
    }

    #[test]
    fn a_frame_sent_back_to_its_sender_is_not_opened() {
        let (mut client, mut server) = matched();
        let frame = client.seal(b"one").unwrap();
        assert_eq!(client.open(&frame), None);
        assert_eq!(server.open(&frame), Some(b"one".to_vec()));
    }

    #[test]
    fn a_changed_frame_is_not_opened_and_the_counter_stays() {
        let (mut client, mut server) = matched();
        let frame = client.seal(b"payload").unwrap();
        for at in [0, TAG_LENGTH, frame.len() - 1] {
            let mut bad = frame.clone();
            bad[at] ^= 1;
            assert_eq!(server.open(&bad), None, "byte {at}");
        }
        assert_eq!(server.open(&frame[..frame.len() - 1]), None);
        assert_eq!(server.open(&[]), None);
        assert_eq!(server.open(&frame), Some(b"payload".to_vec()));
    }

    #[test]
    fn a_frame_over_the_limit_is_refused_both_ways() {
        let (mut client, mut server) = matched();
        assert!(client.seal(&vec![0; MAX_PAYLOAD + 1]).is_err());
        let frame = client.seal(&vec![1; MAX_PAYLOAD]).unwrap();
        assert_eq!(frame.len(), MAX_FRAME);
        assert_eq!(server.open(&frame).map(|p| p.len()), Some(MAX_PAYLOAD));
        assert_eq!(server.open(&vec![0; MAX_FRAME + 1]), None);
    }

    #[test]
    fn the_counter_is_spent_after_u64_max_frames() {
        let (mut client, _) = matched();
        client.sent = u64::MAX;
        assert!(client.seal(b"x").is_err());
    }

    #[test]
    fn a_client_with_another_static_key_derives_other_keys() {
        let (_, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let (mut stranger, mut server) =
            channels([3; 32], server_public, server_secret, client_public);
        let frame = stranger.seal(b"hello").unwrap();
        assert_eq!(server.open(&frame), None);
    }

    #[test]
    fn a_server_that_does_not_hold_the_pinned_key_cannot_answer() {
        let (client_secret, client_public) = pair(1);
        let (_, server_public) = pair(2);
        // The impostor knows the client's public key but not the secret of the key the client pinned.
        let (mut client, mut impostor) =
            channels(client_secret, server_public, [4; 32], client_public);
        let frame = impostor.seal(b"answer").unwrap();
        assert_eq!(client.open(&frame), None);
        let frame = client.seal(b"ask").unwrap();
        assert_eq!(impostor.open(&frame), None);
    }

    #[test]
    fn another_ephemeral_key_makes_other_keys() {
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let client = ClientHandshake::with_ephemeral([7; 32], client_secret, server_public);
        let (ready, _) =
            answer_hello(&[9; 32], &server_secret, &client_public, &client.hello()).unwrap();
        let (_, mut other_server) =
            answer_hello(&[10; 32], &server_secret, &client_public, &client.hello()).unwrap();
        let mut channel = client.accept_ready(&ready).unwrap();
        let frame = channel.seal(b"x").unwrap();
        assert_eq!(other_server.open(&frame), None);
    }

    #[test]
    fn a_handshake_message_of_another_shape_is_refused() {
        let (secret, public) = pair(1);
        let mut hello = handshake_message(&public_of(&[7; 32]));
        assert!(answer_hello(&[9; 32], &secret, &public, &hello).is_ok());
        hello[0] = 2;
        assert!(answer_hello(&[9; 32], &secret, &public, &hello).is_err());
        assert!(answer_hello(&[9; 32], &secret, &public, &[]).is_err());
        assert!(answer_hello(&[9; 32], &secret, &public, &hello[..32]).is_err());
        let client = ClientHandshake::with_ephemeral([7; 32], secret, public);
        assert!(client.accept_ready(&[HANDSHAKE_VERSION; 10]).is_err());
    }

    #[test]
    fn a_low_order_public_key_is_refused() {
        let (secret, public) = pair(1);
        let zero_ephemeral = handshake_message(&[0; 32]);
        assert!(answer_hello(&[9; 32], &secret, &public, &zero_ephemeral).is_err());
        let hello = handshake_message(&public_of(&[7; 32]));
        assert!(answer_hello(&[9; 32], &secret, &[0; 32], &hello).is_err());
    }

    #[test]
    fn the_ready_line_goes_round() {
        let key = STANDARD.encode(public_of(&[5; 32]));
        let line = ready_line(&key, "0.82.5");
        assert!(line.len() < 80, "it must fit a line of a terminal");
        assert_eq!(
            parse_ready_line(&line),
            Some((key.clone(), "0.82.5".to_owned()))
        );
        assert_eq!(
            parse_ready_line(&format!("  {line}\r\n")),
            Some((key, "0.82.5".to_owned()))
        );
    }

    #[test]
    fn a_line_that_is_not_the_ready_line_is_not_read_as_one() {
        let key = STANDARD.encode(public_of(&[5; 32]));
        assert_eq!(parse_ready_line(&error_line("だめです")), None);
        assert_eq!(
            parse_ready_line(&format!("TSUNAGIAI-SERVE-ERROR {key} 1")),
            None
        );
        assert_eq!(
            parse_ready_line(&format!("{READY_PREFIX}not-a-key 1.0")),
            None
        );
        assert_eq!(parse_ready_line(&format!("{READY_PREFIX}{key}")), None);
        assert_eq!(
            parse_ready_line(&format!("{READY_PREFIX}{key} 1.0 extra")),
            None
        );
        assert_eq!(
            parse_ready_line("$ tsunagiai-mcp --serve --bind 10.0.0.1"),
            None
        );
    }

    #[test]
    fn the_error_line_goes_round_in_one_line() {
        let line = error_line("ポートが\n使われています\r\n  です");
        assert!(!line.contains('\n') && !line.contains('\r'));
        assert_eq!(
            parse_error_line(&line),
            Some("ポートが 使われています です".to_owned())
        );
        assert_eq!(
            parse_error_line(&ready_line(&STANDARD.encode([1; 32]), "1")),
            None
        );
        assert_eq!(parse_error_line(STOPPED_LINE), None);
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|a| (*a).to_owned()).collect()
    }

    #[test]
    fn the_server_modes_are_read_from_the_arguments() {
        assert_eq!(
            mode_of(args(&["--serve", "--bind", "10.0.0.2"])),
            Ok(Some(Mode::Serve {
                bind: "10.0.0.2".to_owned(),
                client_key: None
            }))
        );
        assert_eq!(
            mode_of(args(&[
                "--serve",
                "--client-key",
                "k",
                "--bind",
                "10.0.0.2"
            ])),
            Ok(Some(Mode::Serve {
                bind: "10.0.0.2".to_owned(),
                client_key: Some("k".to_owned())
            }))
        );
        assert_eq!(
            mode_of(args(&["--serve-run", "--bind", "::1"])),
            Ok(Some(Mode::Run {
                bind: "::1".to_owned()
            }))
        );
        assert_eq!(mode_of(args(&["--serve-stop"])), Ok(Some(Mode::Stop)));
        assert_eq!(mode_of(args(&["--calendar"])), Ok(None));
        assert_eq!(mode_of(args(&[])), Ok(None));
        for other in [
            &["--calendar", "--serve-stop"][..],
            &["--calendar", "--serve-run"],
            &["--calendar", "--serve"],
            &["--calendar", "--serve", "--bind", "10.0.0.2"],
        ] {
            assert_eq!(mode_of(args(other)), Ok(None), "{other:?}");
        }
        for bad in [
            &["--serve"][..],
            &["--serve", "--bind"],
            &["--serve", "--bind", "1.2.3.4", "--client-key"],
            &["--serve-run"],
        ] {
            assert!(mode_of(args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_bind_is_an_ip_address() {
        assert!(bind_address("127.0.0.1").is_ok());
        assert!(bind_address("fe80::1").is_ok());
        assert!(bind_address("example.com").is_err());
        assert!(bind_address("").is_err());
    }

    #[test]
    fn the_pid_line_goes_round() {
        let line = pid_line(4242, "0.82.5", "10.0.0.2");
        assert_eq!(
            parse_pid_line(&line),
            Some(Running {
                pid: 4242,
                version: "0.82.5".to_owned(),
                bind: "10.0.0.2".to_owned()
            })
        );
        for bad in [
            "",
            "4242",
            "4242 1.0",
            "x 1.0 a",
            "1 1.0 a",
            "4242 1.0 a b",
            "-5 1.0 a",
        ] {
            assert_eq!(parse_pid_line(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_running_server_is_kept_only_when_nothing_differs() {
        let running = Running {
            pid: 10,
            version: "1.0".to_owned(),
            bind: "10.0.0.2".to_owned(),
        };
        assert_eq!(plan(None, "1.0", "10.0.0.2", false), Plan::Start);
        assert_eq!(plan(Some(&running), "1.0", "10.0.0.2", false), Plan::Keep);
        assert_eq!(
            plan(Some(&running), "1.1", "10.0.0.2", false),
            Plan::Restart
        );
        assert_eq!(
            plan(Some(&running), "1.0", "10.0.0.3", false),
            Plan::Restart
        );
        assert_eq!(plan(Some(&running), "1.0", "10.0.0.2", true), Plan::Restart);
    }

    #[test]
    fn the_keys_are_made_once_and_kept_private() {
        let config = temp_dir("keys");
        let dir = remote_dir(&config);
        private_dir(&dir).unwrap();
        let (secret, public) = load_or_create_keys(&dir).unwrap();
        assert_eq!(public, public_of(&secret));
        assert_eq!(load_or_create_keys(&dir).unwrap(), (secret, public));
        assert_eq!(read_key(&dir, SERVER_PUB_FILE).unwrap(), Some(public));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(dir.clone()), 0o700);
            assert_eq!(mode(dir.join(SERVER_KEY_FILE)), 0o600);
        }
        std::fs::write(dir.join(SERVER_KEY_FILE), "broken").unwrap();
        assert!(load_or_create_keys(&dir).is_err());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_apps_key_is_pinned_by_the_argument_and_never_without_one() {
        let config = temp_dir("pin");
        let dir = remote_dir(&config);
        private_dir(&dir).unwrap();
        let key = STANDARD.encode(public_of(&[1; 32]));
        let other = STANDARD.encode(public_of(&[2; 32]));
        assert!(pin_client_key(&dir, None).is_err(), "nothing pinned");
        assert!(pin_client_key(&dir, Some("short")).is_err());
        assert_eq!(pin_client_key(&dir, Some(&key)), Ok(true));
        assert_eq!(pin_client_key(&dir, Some(&key)), Ok(false));
        assert_eq!(pin_client_key(&dir, None), Ok(false));
        assert_eq!(pin_client_key(&dir, Some(&other)), Ok(true));
        assert_eq!(
            read_key(&dir, CLIENT_PUB_FILE).unwrap(),
            canonical_32(&other)
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_version_is_the_file_or_0_0_0() {
        let config = temp_dir("version");
        let dir = remote_dir(&config);
        private_dir(&dir).unwrap();
        assert_eq!(read_version(&dir), "0.0.0");
        std::fs::write(dir.join(VERSION_FILE), "0.82.5\n").unwrap();
        assert_eq!(read_version(&dir), "0.82.5");
        for bad in ["", "a b", "1.0\n2.0", "あ"] {
            std::fs::write(dir.join(VERSION_FILE), bad).unwrap();
            assert_eq!(read_version(&dir), "0.0.0", "{bad:?}");
        }
        std::fs::remove_dir_all(&config).unwrap();
    }

    fn call(method: &str, params: Value) -> Reply {
        let request = serde_json::to_vec(&json!({"method": method, "params": params})).unwrap();
        dispatch("1.2.3", &request)
    }

    #[test]
    fn version_stop_and_the_unknown_are_answered() {
        let reply = call("version", Value::Null);
        assert_eq!(
            reply.body,
            json!({"ok": true, "result": {"version": "1.2.3"}})
        );
        assert!(!reply.stop);
        assert!(call("stop", Value::Null).stop);
        let unknown = call("nope", Value::Null);
        assert_eq!(unknown.body["ok"], false);
        assert!(!unknown.stop);
        assert_eq!(dispatch("1", b"not json").body["ok"], false);
        assert_eq!(call("html.read", json!({"x": 1})).body["ok"], false);
        assert_eq!(call("image.read", json!({"x": 1})).body["ok"], false);
    }

    #[tokio::test]
    async fn the_right_key_gets_the_version_and_a_second_connection_works_beside_the_first() {
        let served = served("net-ok").await;
        let mut client = served.client().await;
        assert_eq!(client.version().await.unwrap(), "9.9.9");
        let mut other = served.client().await;
        assert_eq!(other.version().await.unwrap(), "9.9.9");
        assert_eq!(client.version().await.unwrap(), "9.9.9");
        client.stop().await.unwrap();
        timeout(Duration::from_secs(5), served.task)
            .await
            .unwrap()
            .unwrap();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn another_static_key_gets_no_answer() {
        let served = served("net-wrong-client").await;
        let mut stranger = Client::connect("127.0.0.1", served.port, [3; 32], served.server_public)
            .await
            .unwrap();
        assert!(stranger.version().await.is_err());
        assert_eq!(served.client().await.version().await.unwrap(), "9.9.9");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[test]
    fn an_answer_that_is_too_big_is_an_error() {
        let (mut client, mut server) = matched();
        let body = json!({"ok": true, "result": "x".repeat(MAX_PAYLOAD)});
        let frame = sealed_reply(&mut server, &body).unwrap();
        let answer: Value = serde_json::from_slice(&client.open(&frame).unwrap()).unwrap();
        assert_eq!(answer["ok"], false);
        assert_eq!(answer["error"], "答えが大きすぎます");
    }

    struct Served {
        config: PathBuf,
        hub: Arc<Hub>,
        port: u16,
        client_secret: [u8; 32],
        server_public: [u8; 32],
        task: tokio::task::JoinHandle<()>,
    }

    async fn served(name: &str) -> Served {
        let config = temp_dir(name);
        std::fs::create_dir_all(&config).unwrap();
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let hub = Hub::new();
        let task = tokio::spawn(serve_with(listener, setup, hub.clone()));
        Served {
            config,
            hub,
            port,
            client_secret,
            server_public,
            task,
        }
    }

    impl Served {
        async fn client(&self) -> Client {
            Client::connect(
                "127.0.0.1",
                self.port,
                self.client_secret,
                self.server_public,
            )
            .await
            .unwrap()
        }
    }

    #[tokio::test]
    async fn a_server_with_another_key_is_not_believed() {
        let served = served("net-wrong-server").await;
        let (_, other_public) = pair(5);
        let mut client =
            Client::connect("127.0.0.1", served.port, served.client_secret, other_public)
                .await
                .unwrap();
        assert!(client.version().await.is_err());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    async fn raw(served: &Served) -> (WebSocketStream<TcpStream>, Channel) {
        let stream = TcpStream::connect(("127.0.0.1", served.port))
            .await
            .unwrap();
        let (mut socket, _) = client_async_with_config(
            format!("ws://127.0.0.1:{}/", served.port),
            stream,
            Some(socket_config()),
        )
        .await
        .unwrap();
        let handshake = ClientHandshake::new(served.client_secret, served.server_public).unwrap();
        socket
            .send(Message::Binary(handshake.hello().into()))
            .await
            .unwrap();
        let ready = next_binary(&mut socket).await.unwrap();
        (socket, handshake.accept_ready(&ready).unwrap())
    }

    #[tokio::test]
    async fn a_replayed_a_changed_and_an_oversized_frame_end_the_connection() {
        let served = served("net-frames").await;
        let request = serde_json::to_vec(&json!({"method": "version"})).unwrap();

        let (mut socket, mut channel) = raw(&served).await;
        let frame = channel.seal(&request).unwrap();
        socket
            .send(Message::Binary(frame.clone().into()))
            .await
            .unwrap();
        assert!(channel
            .open(&next_binary(&mut socket).await.unwrap())
            .is_some());
        socket.send(Message::Binary(frame.into())).await.unwrap();
        assert_eq!(next_binary(&mut socket).await, None, "a replay ends it");

        let (mut socket, mut channel) = raw(&served).await;
        let mut frame = channel.seal(&request).unwrap();
        frame[TAG_LENGTH] ^= 1;
        socket.send(Message::Binary(frame.into())).await.unwrap();
        assert_eq!(next_binary(&mut socket).await, None, "a change ends it");

        let (mut socket, _) = raw(&served).await;
        // Over the limit of a message: the sending side may be refused by its own library, and the server closes either way.
        let _ = socket
            .send(Message::Binary(vec![0; MAX_FRAME + 1].into()))
            .await;
        assert_eq!(next_binary(&mut socket).await, None, "a big frame ends it");

        assert_eq!(served.client().await.version().await.unwrap(), "9.9.9");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn the_deadline_to_the_first_frame_is_one_for_the_accept_and_the_steps_after_it() {
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let (client_end, server_end) = tokio::io::duplex(64 * 1024);
        let server =
            tokio::spawn(
                async move { handle(server_end, &setup, &Hub::new(), &Notify::new()).await },
            );
        let (mut socket, _) =
            client_async_with_config("ws://x/".to_owned(), client_end, Some(socket_config()))
                .await
                .unwrap();
        // The hello comes 6 seconds after the accept, which leaves 4 of the 10 for the first request.
        tokio::time::sleep(Duration::from_secs(6)).await;
        let handshake = ClientHandshake::new(client_secret, server_public).unwrap();
        socket
            .send(Message::Binary(handshake.hello().into()))
            .await
            .unwrap();
        assert!(next_binary(&mut socket).await.is_some());
        // No request follows: the server closes at 10 seconds from the accept (4 from now), not 10 from the answer.
        let heard = timeout(Duration::from_secs(8), next_binary(&mut socket)).await;
        assert_eq!(heard, Ok(None), "the server must have closed it");
        assert_eq!(server.await.unwrap(), None);
    }

    #[tokio::test]
    async fn text_before_the_handshake_ends_the_connection() {
        let served = served("net-text").await;
        let stream = TcpStream::connect(("127.0.0.1", served.port))
            .await
            .unwrap();
        let (mut socket, _) = client_async_with_config(
            format!("ws://127.0.0.1:{}/", served.port),
            stream,
            Some(socket_config()),
        )
        .await
        .unwrap();
        socket.send(Message::Text("hello".into())).await.unwrap();
        assert_eq!(next_binary(&mut socket).await, None);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    fn request(method: &str) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params: json!({"path": "a.html"}),
        }
    }

    fn recording(seen: &Arc<Mutex<Vec<PushRequest>>>, refuse: Option<&'static str>) -> PushHandler {
        let seen = seen.clone();
        Arc::new(move |request| {
            seen.lock().unwrap().push(request);
            Box::pin(async move { refuse.map_or(Ok(None), |reason| Err(reason.to_owned())) })
        })
    }

    async fn subscribed(served: &Served, handler: PushHandler) -> tokio::task::JoinHandle<String> {
        let pushes = served.client().await.subscribe().await.unwrap();
        tokio::spawn(async move { pushes.run(&handler).await })
    }

    #[tokio::test]
    async fn a_request_of_the_daemon_is_pushed_to_the_app_and_its_answer_comes_back() {
        let served = served("net-push").await;
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
        let seen = Arc::new(Mutex::new(Vec::new()));
        let _app = subscribed(&served, recording(&seen, None)).await;
        served.hub.push(request("preview.open")).await.unwrap();
        served.hub.push(request("other")).await.unwrap();
        assert_eq!(
            *seen.lock().unwrap(),
            [request("preview.open"), request("other")]
        );
        tokio::time::sleep(HEARTBEAT * 3).await;
        served.hub.push(request("late")).await.unwrap();
        assert_eq!(seen.lock().unwrap().len(), 3);
        assert_eq!(served.client().await.version().await.unwrap(), "9.9.9");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    fn answering(result: Value) -> PushHandler {
        Arc::new(move |_| {
            let result = result.clone();
            Box::pin(async move { Ok(Some(result)) })
        })
    }

    #[tokio::test]
    async fn the_value_that_the_app_gives_back_reaches_the_one_who_pushed() {
        let served = served("net-push-result").await;
        let _app = subscribed(&served, answering(json!({"servers": ["ruby-lsp"]}))).await;
        assert_eq!(
            served.hub.push(request("lsp.settings")).await,
            Ok(Some(json!({"servers": ["ruby-lsp"]})))
        );
        let big = answering(json!("x".repeat(MAX_RESULT)));
        let _bigger = subscribed(&served, big).await;
        assert_eq!(
            served.hub.push(request("lsp.settings")).await,
            Err("答えが大きすぎます".to_owned())
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    fn answering_after(pause: Duration, result: Value) -> PushHandler {
        Arc::new(move |_| {
            let result = result.clone();
            Box::pin(async move {
                tokio::time::sleep(pause).await;
                Ok(Some(result))
            })
        })
    }

    #[test]
    fn only_a_db_query_waits_longer_than_the_other_pushes() {
        let other = waits(&request("lsp.settings"));
        assert_eq!(
            other,
            PushWaits {
                ack: PUSH_ACK_TIMEOUT,
                whole: PUSH_WAIT
            }
        );
        assert_eq!(waits(&request("preview.open")), other);
        assert_eq!(waits(&request("db.profiles")), other);
        let query = waits(&request("db.query"));
        assert!(query.ack > other.ack && query.whole > other.whole);
        assert!(query.whole > query.ack);
        // The wait of production, not the short one of the tests.
        let run = crate::database::query::RUN_LIMIT;
        assert!(DB_QUERY_ACK > run);
        assert!(DB_QUERY_WAIT > DB_QUERY_ACK);
        let auth = waits(&request(crate::mcp_auth::PUSH_METHOD));
        assert!(auth.ack > other.ack && auth.whole > other.whole);
        assert!(auth.whole > auth.ack);
        assert!(MCP_AUTH_ACK > crate::mcp_auth::AUTH_TIMEOUT);
        assert!(MCP_AUTH_WAIT > MCP_AUTH_ACK);
        let start = waits(&request(crate::teammate::PUSH_METHOD));
        assert!(start.ack > other.ack && start.whole > other.whole);
        assert!(start.whole > start.ack);
        assert!(TEAMMATE_ACK > crate::orca::READ_TIMEOUT * 2 + crate::orca::WRITE_TIMEOUT);
        assert!(TEAMMATE_WAIT > TEAMMATE_ACK);
        // A folder makes a worktree, as a start with a `branch` does before it launches: the same two writes.
        for method in crate::teammate::TALK_PUSH_METHODS {
            assert_eq!(waits(&request(method)), start, "{method}");
        }
        assert!(TEAMMATE_ACK > crate::orca::READ_TIMEOUT * 2 + crate::orca::WRITE_TIMEOUT * 2);
        let stop = waits(&request(crate::teammate::STOP_PUSH_METHOD));
        assert!(stop.ack > other.ack && stop.whole > other.whole);
        assert!(stop.whole > stop.ack);
        assert!(TEAMMATE_STOP_ACK > crate::orca::READ_TIMEOUT * 3);
        assert!(TEAMMATE_STOP_WAIT > TEAMMATE_STOP_ACK);
        assert!(TEAMMATE_STOP_ACK < TEAMMATE_ACK);
        let group = waits(&request(crate::teammate::GROUP_PUSH_METHOD));
        assert!(group.ack >= start.ack && group.whole > start.whole);
        assert!(GROUP_START_ACK > TEAMMATE_ACK);
        assert!(group.whole > group.ack);
        assert!(
            GROUP_START_ACK
                > crate::teammate::GROUP_BUDGET
                    + crate::orca::READ_TIMEOUT * 2
                    + crate::orca::WRITE_TIMEOUT
        );
        assert!(GROUP_START_WAIT > GROUP_START_ACK);
        for method in [
            crate::mail_push::INBOX_METHOD,
            crate::mail_push::THREAD_METHOD,
        ] {
            let mail = waits(&request(method));
            assert!(mail.ack > other.ack && mail.whole > other.whole, "{method}");
            assert!(mail.whole > mail.ack, "{method}");
        }
        assert!(MAIL_ACK > Duration::from_secs(30) * tsunagiai_core::api_error::MAX_RETRIES as u32);
        assert!(MAIL_WAIT > MAIL_ACK);
        for method in [
            todo_push::PROJECTS_METHOD,
            todo_push::TASKS_METHOD,
            todo_push::ADD_TASK_METHOD,
        ] {
            let todo = waits(&request(method));
            assert!(todo.ack > other.ack && todo.whole > other.whole, "{method}");
            assert!(todo.whole > todo.ack, "{method}");
        }
        // Two requests of 30 seconds each (a read of both providers, or the read and the write of an add) fit in the app's time.
        assert!(TODO_ACK > Duration::from_secs(30) * 2);
        assert!(TODO_WAIT > TODO_ACK);
        let place = waits(&request(crate::document_place::PUSH_METHOD));
        assert!(place.ack > other.ack && place.whole > place.ack);
        assert!(PLACE_ACK > crate::document_place::TIMEOUT);
        assert!(PLACE_WAIT > PLACE_ACK);
        let bot = waits(&request(crate::orca_bots::PUSH_METHOD));
        assert!(bot.ack > other.ack && bot.whole > bot.ack);
        // The handshake and the request of the connection to the PC's Orca (`orca_link`), with room to spare.
        assert!(BOT_CREATE_ACK > Duration::from_secs(10 + 15 + 15));
        assert!(BOT_CREATE_WAIT > BOT_CREATE_ACK);
        for method in crate::orca_bot_chat::by_id::PUSH_METHODS {
            let chat = waits(&request(method));
            assert!(chat.ack > other.ack && chat.whole > chat.ack, "{method}");
        }
        assert!(BOT_CHAT_ACK > Duration::from_secs(10 + 15 + 15 + 15));
        assert!(BOT_CHAT_WAIT > BOT_CHAT_ACK);
    }

    #[tokio::test]
    async fn a_push_whose_sender_gave_up_while_it_waited_is_not_given_to_the_app() {
        let served = served("net-push-gave-up").await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let _app = subscribed(&served, recording(&seen, None)).await;
        // Let the connection attach, then queue a push whose answer nobody waits for any more (`Hub::push` timed out and dropped it).
        served.hub.push(request("first")).await.unwrap();
        let sender = served.hub.app.lock().unwrap().clone().unwrap();
        let (done, answer) = oneshot::channel();
        drop(answer);
        sender
            .send(Delivery {
                request: request("gave-up"),
                done,
            })
            .await
            .unwrap();
        served.hub.push(request("after")).await.unwrap();
        assert_eq!(*seen.lock().unwrap(), [request("first"), request("after")]);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_db_query_may_take_longer_to_answer_than_another_push_may() {
        let slow = PUSH_ACK_TIMEOUT * 2;
        let served = served("net-push-long").await;
        let _app = subscribed(&served, answering_after(slow, json!("{\"rows\":[]}"))).await;
        assert_eq!(
            served.hub.push(request("db.query")).await,
            Ok(Some(json!("{\"rows\":[]}")))
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
        let served = self::served("net-push-long-other").await;
        let _app = subscribed(&served, answering_after(slow, json!("{}"))).await;
        let error = served.hub.push(request("lsp.settings")).await.unwrap_err();
        assert!(error.contains("答えませんでした"), "{error}");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_request_that_gives_no_value_comes_back_with_none() {
        let served = served("net-push-none").await;
        let _app = subscribed(&served, recording(&Arc::new(Mutex::new(Vec::new())), None)).await;
        assert_eq!(served.hub.push(request("preview.open")).await, Ok(None));
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_request_that_the_app_refuses_comes_back_with_its_reason() {
        let served = served("net-push-refused").await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let _app = subscribed(&served, recording(&seen, Some("html ではありません"))).await;
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Err("html ではありません".to_owned())
        );
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Err("html ではありません".to_owned())
        );
        assert_eq!(seen.lock().unwrap().len(), 2);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_newer_subscription_takes_the_place_of_the_one_before_it() {
        let served = served("net-push-replace").await;
        let (first_seen, second_seen) = (
            Arc::new(Mutex::new(Vec::new())),
            Arc::new(Mutex::new(Vec::new())),
        );
        let first = subscribed(&served, recording(&first_seen, None)).await;
        let _second = subscribed(&served, recording(&second_seen, None)).await;
        assert_eq!(
            timeout(Duration::from_secs(5), first)
                .await
                .unwrap()
                .unwrap(),
            "接続が閉じられました"
        );
        served.hub.push(request("preview.open")).await.unwrap();
        assert!(first_seen.lock().unwrap().is_empty());
        assert_eq!(second_seen.lock().unwrap().len(), 1);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn another_key_gets_no_connection_of_pushes_and_takes_nothing_from_the_app() {
        let served = served("net-push-keys").await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let _app = subscribed(&served, recording(&seen, None)).await;
        let stranger = Client::connect("127.0.0.1", served.port, [3; 32], served.server_public)
            .await
            .unwrap();
        assert!(stranger.subscribe().await.is_err());
        let (_, other_public) = pair(5);
        let believed =
            Client::connect("127.0.0.1", served.port, served.client_secret, other_public)
                .await
                .unwrap();
        assert!(believed.subscribe().await.is_err());
        served.hub.push(request("preview.open")).await.unwrap();
        assert_eq!(seen.lock().unwrap().len(), 1);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_long_push_does_not_hold_the_pushes_behind_it_and_each_answer_reaches_its_own_sender()
    {
        let served = served("net-push-side-by-side").await;
        let handler: PushHandler = Arc::new(|request| {
            Box::pin(async move {
                if request.method == crate::teammate::GROUP_PUSH_METHOD {
                    tokio::time::sleep(Duration::from_millis(900)).await;
                }
                Ok(Some(json!(request.method)))
            })
        });
        let _app = subscribed(&served, handler).await;
        let hub = served.hub.clone();
        let group =
            tokio::spawn(
                async move { hub.push(request(crate::teammate::GROUP_PUSH_METHOD)).await },
            );
        tokio::time::sleep(Duration::from_millis(150)).await;
        let begun = Instant::now();
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Ok(Some(json!("preview.open")))
        );
        assert!(begun.elapsed() < Duration::from_millis(500));
        assert!(!group.is_finished());
        assert_eq!(
            group.await.unwrap(),
            Ok(Some(json!(crate::teammate::GROUP_PUSH_METHOD)))
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn an_answer_of_the_app_with_no_id_is_the_oldest_pushes() {
        let served = served("net-push-no-id").await;
        let (mut socket, mut channel) = raw(&served).await;
        let subscribe = channel
            .seal(&serde_json::to_vec(&json!({"method": "subscribe"})).unwrap())
            .unwrap();
        socket
            .send(Message::Binary(subscribe.into()))
            .await
            .unwrap();
        let reply = channel
            .open(&next_binary(&mut socket).await.unwrap())
            .unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&reply).unwrap()["ok"], true);
        let hub = served.hub.clone();
        let pushed = tokio::spawn(async move { hub.push(request("lsp.settings")).await });
        loop {
            let frame = next_binary(&mut socket).await.unwrap();
            let message: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
            if message["push"]["method"] != "lsp.settings" {
                continue;
            }
            assert!(message["id"].is_u64());
            let answer = channel
                .seal(&serde_json::to_vec(&json!({"ack": true, "result": 7})).unwrap())
                .unwrap();
            socket.send(Message::Binary(answer.into())).await.unwrap();
            break;
        }
        assert_eq!(pushed.await.unwrap(), Ok(Some(json!(7))));
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_connection_that_does_not_answer_a_push_is_cut_and_the_push_fails() {
        let served = served("net-push-silent").await;
        let (mut socket, mut channel) = raw(&served).await;
        let subscribe = channel
            .seal(&serde_json::to_vec(&json!({"method": "subscribe"})).unwrap())
            .unwrap();
        socket
            .send(Message::Binary(subscribe.into()))
            .await
            .unwrap();
        let reply = channel
            .open(&next_binary(&mut socket).await.unwrap())
            .unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&reply).unwrap()["ok"], true);
        let frame = next_binary(&mut socket).await.unwrap();
        let beat: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
        assert_eq!(beat, json!({"heartbeat": true}));
        let hub = served.hub.clone();
        let pushed = tokio::spawn(async move { hub.push(request("preview.open")).await });
        let mut pushes = 0;
        while let Some(frame) = next_binary(&mut socket).await {
            let message: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
            if message["push"]["method"] == "preview.open" {
                pushes += 1;
            }
        }
        assert_eq!(pushes, 1);
        let error = pushed.await.unwrap().unwrap_err();
        assert!(error.contains("答えませんでした"), "{error}");
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_push_that_runs_out_of_time_fails_alone_and_the_others_keep_waiting() {
        let served = served("net-push-one-expires").await;
        let (mut socket, mut channel) = raw(&served).await;
        let subscribe = channel
            .seal(&serde_json::to_vec(&json!({"method": "subscribe"})).unwrap())
            .unwrap();
        socket
            .send(Message::Binary(subscribe.into()))
            .await
            .unwrap();
        let reply = channel
            .open(&next_binary(&mut socket).await.unwrap())
            .unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&reply).unwrap()["ok"], true);
        let hub = served.hub.clone();
        let group =
            tokio::spawn(
                async move { hub.push(request(crate::teammate::GROUP_PUSH_METHOD)).await },
            );
        tokio::time::sleep(Duration::from_millis(50)).await;
        let hub = served.hub.clone();
        let short = tokio::spawn(async move { hub.push(request("preview.open")).await });
        let (mut group_id, mut short_id) = (None, None);
        while group_id.is_none() || short_id.is_none() {
            let frame = next_binary(&mut socket).await.unwrap();
            let message: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
            match message["push"]["method"].as_str() {
                Some(crate::teammate::GROUP_PUSH_METHOD) => group_id = message["id"].as_u64(),
                Some("preview.open") => short_id = message["id"].as_u64(),
                _ => {}
            }
        }
        let error = short.await.unwrap().unwrap_err();
        assert!(error.contains("答えませんでした"), "{error}");
        assert!(!group.is_finished());
        // The app answers the short one late, which is dropped, and then the long one in its own time.
        for answer in [
            json!({"id": short_id, "ack": true}),
            json!({"id": group_id, "ack": true, "result": 1}),
        ] {
            let sealed = channel.seal(&serde_json::to_vec(&answer).unwrap()).unwrap();
            socket.send(Message::Binary(sealed.into())).await.unwrap();
        }
        assert_eq!(group.await.unwrap(), Ok(Some(json!(1))));
        // The connection is still the app's: the next push is given to it.
        let hub = served.hub.clone();
        let next = tokio::spawn(async move { hub.push(request("lsp.settings")).await });
        loop {
            let frame = next_binary(&mut socket).await.unwrap();
            let message: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
            if message["push"]["method"] != "lsp.settings" {
                continue;
            }
            let answer = json!({"id": message["id"], "ack": true, "result": 2});
            let sealed = channel.seal(&serde_json::to_vec(&answer).unwrap()).unwrap();
            socket.send(Message::Binary(sealed.into())).await.unwrap();
            break;
        }
        assert_eq!(next.await.unwrap(), Ok(Some(json!(2))));
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_request_of_the_pcs_mcp_reaches_the_app_through_the_socket_of_the_daemon() {
        use std::os::unix::fs::PermissionsExt;
        // A short path: the name of a socket has a limit of about a hundred bytes.
        let config = std::env::temp_dir().join(format!("tsg{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&config);
        private_dir(&remote_dir(&config)).unwrap();
        let hub = Hub::new();
        let local = serve_local(&push_socket(&config), hub.clone()).unwrap();
        assert_eq!(
            std::fs::metadata(push_socket(&config))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let server = tokio::spawn(serve_with(listener, setup, hub));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let pushes = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap()
            .subscribe()
            .await
            .unwrap();
        let handler = recording(&seen, None);
        let app = tokio::spawn(async move { pushes.run(&handler).await });
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Ok(None)
        );
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Ok(None)
        );
        assert_eq!(seen.lock().unwrap().len(), 2);
        app.abort();
        let pushes = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap()
            .subscribe()
            .await
            .unwrap();
        let handler = answering(json!({"ok": 1}));
        let app = tokio::spawn(async move { pushes.run(&handler).await });
        assert_eq!(
            push_to_daemon_result(&config, &request("lsp.settings")).await,
            Ok(Some(json!({"ok": 1})))
        );
        seen.lock().unwrap().truncate(1);
        let refused = {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let mut stream = tokio::net::UnixStream::connect(push_socket(&config))
                .await
                .unwrap();
            stream.write_all(b"not json").await.unwrap();
            stream.shutdown().await.unwrap();
            let mut text = String::new();
            stream.read_to_string(&mut text).await.unwrap();
            serde_json::from_str::<Value>(&text).unwrap()
        };
        assert_eq!(refused["ok"], false);
        assert_eq!(seen.lock().unwrap().len(), 1);
        local.abort();
        let _ = local.await;
        std::fs::remove_file(push_socket(&config)).unwrap();
        std::fs::write(push_socket(&config), "stale").unwrap();
        let again = serve_local(&push_socket(&config), Hub::new()).unwrap();
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
        again.abort();
        std::fs::remove_file(push_socket(&config)).unwrap();
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Err("サーバーが動いていません".to_owned())
        );
        app.abort();
        server.abort();
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[tokio::test]
    async fn ai_usage_rpcs_serve_usage_and_launchd_status_and_validate_set_params() {
        let config = std::env::temp_dir().join(format!("tsg-ai-usage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&config);
        std::fs::create_dir_all(&config).unwrap();

        let (client_secret, client_public) = pair(11);
        let (server_secret, server_public) = pair(12);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();

        let usage = client.ai_usage_read().await.unwrap();
        let expected_usage = crate::ai_usage::read_ai_usage().unwrap();
        assert_eq!(usage, expected_usage);

        let status = client.ai_usage_launchd_status().await.unwrap();
        let expected_status = crate::ai_usage::launchd_status().unwrap();
        assert_eq!(status, expected_status);

        // ai_usage.launchd_set rejects invalid params without touching launchd.
        for bad in [
            json!({"method": "ai_usage.launchd_set"}),
            json!({"method": "ai_usage.launchd_set", "params": {}}),
            json!({"method": "ai_usage.launchd_set", "params": {"enabled": "true"}}),
            json!({"method": "ai_usage.launchd_set", "params": {"enabled": 1}}),
        ] {
            let reply = dispatch("9.9.9", &serde_json::to_vec(&bad).unwrap());
            assert_eq!(reply.body["ok"], false, "{bad}");
            assert_eq!(reply.body["error"], "引数が正しくありません", "{bad}");
        }

        client.stop().await.unwrap();
        server.await.unwrap();
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn orca_account_requests_refuse_what_the_daemon_must_not_run() {
        for bad in [
            json!({"method": "orca_account.select"}),
            json!({"method": "orca_account.select", "params": {}}),
            json!({"method": "orca_account.select", "params": {"account": 1}}),
            json!({"method": "orca_account.select", "params": {"account": "a1", "agent": "codex"}}),
        ] {
            let reply = dispatch("9.9.9", &serde_json::to_vec(&bad).unwrap());
            assert_eq!(reply.body["ok"], false, "{bad}");
            assert_eq!(reply.body["error"], "引数が正しくありません", "{bad}");
        }
        for value in ["", "-x", "--agent"] {
            let bad = json!({"method": "orca_account.select", "params": {"account": value}});
            let reply = dispatch("9.9.9", &serde_json::to_vec(&bad).unwrap());
            assert_eq!(reply.body["ok"], false, "{value}");
            assert_eq!(reply.body["error"], "アカウントを選べません", "{value}");
        }
    }

    #[tokio::test]
    async fn orca_account_select_over_the_connection_is_refused_for_a_dash_value() {
        let (client_secret, client_public) = pair(21);
        let (server_secret, server_public) = pair(22);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();
        assert_eq!(
            client.orca_account_select("-x").await,
            Err("アカウントを選べません".to_owned())
        );
        client.stop().await.unwrap();
        server.await.unwrap();
    }

    #[test]
    fn check_html_path_validates_absolute_html_paths() {
        for good in [
            "/tmp/a.html",
            "/Users/me/Desktop/Report.HTML",
            "/var/tmp/page.htm",
            "/tmp/A.HTM",
            "/tmp/a b/あ.html",
        ] {
            assert_eq!(check_html_path(good), Ok(()), "{good}");
        }
        let long = format!("/{}.html", "a".repeat(crate::orca_files::MAX_PATH));
        for bad in [
            "",
            "/",
            "tmp/a.html",
            "./a.html",
            "/tmp/../a.html",
            "/tmp/./a.html",
            "/tmp//a.html",
            "/tmp/a.html/",
            "/tmp/a\0b.html",
            "/tmp/a\nb.html",
            "/tmp/a\u{FFFD}b.html",
            long.as_str(),
        ] {
            assert!(check_html_path(bad).is_err(), "{bad:?}");
        }
        for non_html in [
            "/etc/passwd",
            "/tmp/a.txt",
            "/tmp/a.htmx",
            "/tmp/a.html.txt",
            "/tmp/.html",
            "/tmp/.htm",
        ] {
            assert_eq!(
                check_html_path(non_html),
                Err("HTML のファイルだけを読めます".to_owned()),
                "{non_html}"
            );
        }
    }

    #[test]
    fn read_file_enforces_regular_html_symlink_and_size_limit() {
        let dir = temp_dir("html-read");
        std::fs::create_dir_all(dir.join("bundle.html")).unwrap();
        let page = dir.join("page.html");
        let secret = dir.join("secret.txt");
        let alias = dir.join("alias.html");
        let fake = dir.join("fake.html");
        let to_dir = dir.join("dir_link.html");
        let huge = dir.join("huge.html");
        std::fs::write(&page, b"<!doctype html><h1>ok</h1>").unwrap();
        std::fs::write(&secret, b"secret").unwrap();
        std::os::unix::fs::symlink(&page, &alias).unwrap();
        std::os::unix::fs::symlink(&secret, &fake).unwrap();
        std::os::unix::fs::symlink(dir.join("bundle.html"), &to_dir).unwrap();
        std::fs::write(&huge, vec![b'a'; HTML_LIMIT + 1]).unwrap();

        assert_eq!(
            read_file(page.to_str().unwrap(), HTML),
            Ok(b"<!doctype html><h1>ok</h1>".to_vec())
        );
        assert_eq!(
            read_file(alias.to_str().unwrap(), HTML),
            Ok(b"<!doctype html><h1>ok</h1>".to_vec())
        );
        for (path, expected) in [
            (fake.to_str().unwrap(), "HTML のファイルだけを読めます"),
            (
                dir.join("bundle.html").to_str().unwrap(),
                "HTML のファイルだけを読めます",
            ),
            (to_dir.to_str().unwrap(), "HTML のファイルだけを読めます"),
            (
                dir.join("missing.html").to_str().unwrap(),
                "ファイルが見つかりません",
            ),
        ] {
            let err = read_file(path, HTML).unwrap_err();
            assert_eq!(err, expected, "{path}");
            assert!(!err.contains(path), "error must not leak path: {err}");
        }
        let err = read_file(huge.to_str().unwrap(), HTML).unwrap_err();
        assert_eq!(err, html_too_large());
        assert!(!err.contains(huge.to_str().unwrap()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn map_read_error_prompts_update_on_unknown_method() {
        assert_eq!(
            map_read_error(UNKNOWN_METHOD.to_owned()),
            UPDATE_MCP_FOR_READ
        );
        assert_eq!(
            map_read_error("ファイルが見つかりません".to_owned()),
            "ファイルが見つかりません"
        );
    }

    #[test]
    fn check_image_path_validates_absolute_image_paths() {
        for good in [
            "/tmp/a.png",
            "/Users/me/Desktop/Shot.PNG",
            "/tmp/a.jpg",
            "/tmp/a.jpeg",
            "/tmp/a.gif",
            "/tmp/a.webp",
            "/tmp/a b/あ.png",
        ] {
            assert_eq!(check_image_path(good), Ok(()), "{good}");
        }
        for bad in [
            "tmp/a.png",
            "./a.png",
            "/tmp/../a.png",
            "/tmp/./a.png",
            "/tmp//a.png",
            "/tmp/a.png/",
            "/tmp/a\0b.png",
            "/tmp/a\nb.png",
            "/tmp/a\u{FFFD}b.png",
        ] {
            assert!(check_image_path(bad).is_err(), "{bad:?}");
        }
        for non_image in [
            "/tmp/a.svg",
            "/tmp/a.html",
            "/tmp/a.png.txt",
            "/tmp/.png",
            "/tmp/png",
            "/tmp/a.",
        ] {
            assert_eq!(
                check_image_path(non_image),
                Err("画像のファイルだけを読めます".to_owned()),
                "{non_image}"
            );
        }
    }

    #[test]
    fn read_file_enforces_regular_image_symlink_and_size_limit() {
        let dir = temp_dir("image-read");
        std::fs::create_dir_all(dir.join("bundle.png")).unwrap();
        let shot = dir.join("shot.png");
        let alias = dir.join("alias.png");
        let fake = dir.join("fake.png");
        let text = dir.join("text.txt");
        let to_dir = dir.join("dir_link.png");
        let huge = dir.join("huge.png");
        std::fs::write(&shot, b"\x89PNG").unwrap();
        std::os::unix::fs::symlink(&shot, &alias).unwrap();
        std::fs::write(&text, b"not an image").unwrap();
        std::os::unix::fs::symlink(&text, &fake).unwrap();
        std::os::unix::fs::symlink(dir.join("bundle.png"), &to_dir).unwrap();
        std::fs::write(&huge, vec![b'a'; IMAGE_LIMIT + 1]).unwrap();

        assert_eq!(
            read_file(shot.to_str().unwrap(), IMAGE),
            Ok(b"\x89PNG".to_vec())
        );
        assert_eq!(
            read_file(alias.to_str().unwrap(), IMAGE),
            Ok(b"\x89PNG".to_vec())
        );
        for (path, message) in [
            (fake.to_str().unwrap(), "画像のファイルだけを読めます"),
            (
                dir.join("bundle.png").to_str().unwrap(),
                "画像のファイルだけを読めます",
            ),
            (to_dir.to_str().unwrap(), "画像のファイルだけを読めます"),
            (
                dir.join("missing.png").to_str().unwrap(),
                "ファイルが見つかりません",
            ),
        ] {
            let err = read_file(path, IMAGE).unwrap_err();
            assert_eq!(err, message, "{path}");
        }
        assert_eq!(
            read_file(huge.to_str().unwrap(), IMAGE).unwrap_err(),
            image_too_large()
        );
        // An HTML file is not an image and the other way round.
        assert!(read_file(shot.to_str().unwrap(), HTML).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn image_read_rpc_serves_small_empty_and_multichunk_files() {
        let dir = temp_dir("image-rpc");
        std::fs::create_dir_all(&dir).unwrap();
        let small = dir.join("small.png");
        let empty = dir.join("empty.webp");
        let large = dir.join("large.JPG");
        let page = dir.join("page.html");
        let large_body: Vec<u8> = (0..(HTML_CHUNK * 2 + 123))
            .map(|i| b'a' + (i % 26) as u8)
            .collect();
        std::fs::write(&small, b"\x89PNG small").unwrap();
        std::fs::write(&empty, b"").unwrap();
        std::fs::write(&large, &large_body).unwrap();
        std::fs::write(&page, b"<p>hi</p>").unwrap();

        let (client_secret, client_public) = pair(23);
        let (server_secret, server_public) = pair(24);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();

        assert_eq!(
            client.image_read(small.to_str().unwrap()).await,
            Ok(b"\x89PNG small".to_vec())
        );
        assert_eq!(client.image_read(empty.to_str().unwrap()).await, Ok(vec![]));
        assert_eq!(
            client.image_read(large.to_str().unwrap()).await,
            Ok(large_body)
        );
        assert_eq!(
            client
                .image_read(dir.join("missing.png").to_str().unwrap())
                .await,
            Err("ファイルが見つかりません".to_owned())
        );
        assert_eq!(
            client.image_read(page.to_str().unwrap()).await,
            Err("画像のファイルだけを読めます".to_owned())
        );
        // The server refuses a page asked as an image even from a client that skips its own check.
        assert_eq!(
            client
                .call("image.read", json!({"path": page.to_str().unwrap()}))
                .await,
            Err("画像のファイルだけを読めます".to_owned())
        );

        client.stop().await.unwrap();
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn html_read_rpc_serves_small_empty_and_multichunk_files() {
        let dir = temp_dir("html-rpc");
        std::fs::create_dir_all(&dir).unwrap();
        let small = dir.join("small.html");
        let empty = dir.join("empty.htm");
        let large = dir.join("large.html");
        let large_body: Vec<u8> = (0..(HTML_CHUNK * 2 + 123))
            .map(|i| b'a' + (i % 26) as u8)
            .collect();
        std::fs::write(&small, b"<p>hello</p>").unwrap();
        std::fs::write(&empty, b"").unwrap();
        std::fs::write(&large, &large_body).unwrap();

        let (client_secret, client_public) = pair(21);
        let (server_secret, server_public) = pair(22);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();

        assert_eq!(
            client.html_read(small.to_str().unwrap()).await,
            Ok(b"<p>hello</p>".to_vec())
        );
        assert_eq!(client.html_read(empty.to_str().unwrap()).await, Ok(vec![]));
        assert_eq!(
            client.html_read(large.to_str().unwrap()).await,
            Ok(large_body)
        );
        assert_eq!(
            client
                .html_read(dir.join("missing.html").to_str().unwrap())
                .await,
            Err("ファイルが見つかりません".to_owned())
        );

        client.stop().await.unwrap();
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
