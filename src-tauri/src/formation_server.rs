//! The server mode of `tsunagiai-mcp` (A-37, #890): it runs on the PC of a saved environment and lets the app read the records of the formations there, and take closed children out of them, over a WebSocket of its own.
//! Orca's `files.*` do not reach the config folder, so the records are served here instead.
//!
//! The pieces, from the bottom up.
//! - The frame: XSalsa20-Poly1305 under a key for each direction, with a nonce that is the direction and a counter, so that a replayed, reordered or reused frame does not open.
//! - The handshake: each side sends an ephemeral public key, and the keys are derived from the DH of the ephemeral keys and the DH of the two pinned (static) keys together with the transcript, so that one who does not know its static key cannot derive them.
//! - The API: JSON inside a frame (`version`, `children.read`, `children.drop`, `pages.read`, `messages.read`, `asked.read`, `asked.clear`, `page.read`, `image.read`, `dpage.read`, `dpage.image`, `html.read`, `page.answer`, `attach.begin`, `attach.write`, `attach.commit`, `ai_usage.read`, `ai_usage.launchd_status`, `ai_usage.launchd_set`, `subscribe`, `stop`).
//! - The pushes (#983): `subscribe` turns the connection into one that the daemon pushes requests through, so the PC can ask something of the app without a port on the app's PC. `Hub` is the daemon's end (`Hub::push`, fed by `push.sock` of `remote/`, which a `tsunagiai-mcp` of that PC reaches with `push_to_daemon_result`), `Pushes` is the app's end.
//! - The server (`serve`, the daemon of `--serve`) and the client (`Client`), which the app uses.
//!
//! A key is in no error text and no `Debug` output (the types that hold one derive none).
//! The files are in `remote/` of the config folder: `server.key` (secret, 0600), `server.pub`, `client.pub` (the app's key, pinned by `--client-key`), `version` (written by whoever puts the program there; `0.0.0` when missing), `pid` and `push.sock` (the socket of the pushes, for this user only).

use std::{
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
use serde::{Deserialize, Serialize};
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
use x25519_dalek::{x25519, X25519_BASEPOINT_BYTES};

use crate::{
    formation::{self, Child, CHILDREN_FILE},
    formation_ask, formation_assets, formation_drops, formation_image, formation_message,
    formation_page::{self, DecisionPage, PageRecord},
};

/// The one port the server listens on, at the address `--bind` names.
pub const PORT: u16 = 47823;
const PROTOCOL: &str = "tsunagiai-formation/v1";
const HANDSHAKE_VERSION: u8 = 1;
/// The most a frame carries before it is sealed (a request or a reply).
pub const MAX_PAYLOAD: usize = 1024 * 1024;
const TAG_LENGTH: usize = 16;
/// A sealed frame: the tag, then the payload.
const MAX_FRAME: usize = MAX_PAYLOAD + TAG_LENGTH;
/// From the open of the socket to the first sealed frame.
pub(crate) const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);
/// How long a connection may stay silent before the server closes it.
const IDLE_LIMIT: Duration = Duration::from_secs(60);
/// One call of the client.
const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// One `worktree.git`: the server lists the worktrees of its Orca (15 seconds at most) and runs three `git`.
const WORKTREE_GIT_TIMEOUT: Duration = Duration::from_secs(60);
/// Connections served at once; more are closed at once.
const MAX_CONNECTIONS: usize = 16;
/// The most formations one `children.read` names.
const MAX_FORMATIONS: usize = 200;
/// How often the daemon sends a frame on a connection of pushes that has nothing to push, so that the app hears a connection that was cut without a close.
#[cfg(not(test))]
const HEARTBEAT: Duration = Duration::from_secs(20);
#[cfg(test)]
const HEARTBEAT: Duration = Duration::from_millis(100);
/// How long the app waits for any frame of a connection of pushes before it takes the connection for lost (three heartbeats).
const PUSH_SILENCE: Duration = Duration::from_secs(60);
/// How long the daemon waits for the app's answer to one push.
#[cfg(not(test))]
const PUSH_ACK_TIMEOUT: Duration = Duration::from_secs(10);
#[cfg(test)]
const PUSH_ACK_TIMEOUT: Duration = Duration::from_millis(300);
/// How long `Hub::push` takes in all: the wait for the line, the push and the answer.
const PUSH_WAIT: Duration = Duration::from_secs(15);
/// How long the daemon waits for the app's answer to a `db.query` (D-11, #1730): the longest run of the app (`database::query::RUN_LIMIT`: the script of a connection that is not open, 120 seconds, its login, 15, the connection of the query, 15, and the statement, 35) fits, with room to spare.
const DB_QUERY_ACK: Duration = Duration::from_secs(190);
#[cfg(not(test))]
const DB_QUERY_ACK_TIMEOUT: Duration = DB_QUERY_ACK;
#[cfg(test)]
const DB_QUERY_ACK_TIMEOUT: Duration = Duration::from_secs(2);
/// How long `Hub::push` takes in all for a `db.query`.
const DB_QUERY_WAIT: Duration = Duration::from_secs(195);
/// How long the daemon waits for the app's answer to a `plugins.apply` (A-41, #1754): the app applies the skill patches on the Mac and then syncs the plugins folder back to this PC (`PLUGINS_SEND_WAIT`, 180 seconds), with room to spare.
const PLUGINS_APPLY_ACK: Duration = Duration::from_secs(190);
#[cfg(not(test))]
const PLUGINS_APPLY_ACK_TIMEOUT: Duration = PLUGINS_APPLY_ACK;
#[cfg(test)]
const PLUGINS_APPLY_ACK_TIMEOUT: Duration = Duration::from_secs(2);
/// How long `Hub::push` takes in all for a `plugins.apply`.
const PLUGINS_APPLY_WAIT: Duration = Duration::from_secs(195);
/// How long the daemon waits for the app's answer to a `mcp.auth_browser` (A-54): covers `mcp_auth::AUTH_TIMEOUT` (300 seconds) with room to spare so the app's own timeout message arrives first.
const MCP_AUTH_ACK: Duration = Duration::from_secs(310);
#[cfg(not(test))]
const MCP_AUTH_ACK_TIMEOUT: Duration = MCP_AUTH_ACK;
#[cfg(test)]
const MCP_AUTH_ACK_TIMEOUT: Duration = Duration::from_secs(2);
/// How long `Hub::push` takes in all for a `mcp.auth_browser`.
const MCP_AUTH_WAIT: Duration = Duration::from_secs(315);
/// The pushes that wait for the connection at once.
const PUSH_QUEUE: usize = 8;
/// The most bytes of the value a handler gives back for one push; more is answered as a refusal, so that the answer (and the daemon's reply to the `tsunagiai-mcp`) stays under `MAX_PAYLOAD`.
pub const MAX_RESULT: usize = MAX_PAYLOAD - 1024;
/// The most bytes of an HTML file `html.read` reads (A-31, #1795).
pub const HTML_LIMIT: usize = 10 * 1024 * 1024;
/// The bytes of an HTML file one `html.read` reply carries (base64 in a frame of 1 MiB).
const HTML_CHUNK: usize = 512 * 1024;
const UNKNOWN_METHOD: &str = "その要求はありません";
const UPDATE_MCP_FOR_HTML: &str = "接続先の tsunagiai-mcp がこの機能に対応していません。接続先 PC の tsunagiai-mcp を更新してください";
const NOT_CONNECTED: &str = "アプリがつながっていません";

const REMOTE_DIR: &str = "remote";
const SERVER_KEY_FILE: &str = "server.key";
const SERVER_PUB_FILE: &str = "server.pub";
const CLIENT_PUB_FILE: &str = "client.pub";
const VERSION_FILE: &str = "version";
const PID_FILE: &str = "pid";
const PUSH_SOCKET_FILE: &str = "push.sock";
const DEFAULT_VERSION: &str = "0.0.0";

/// The line `--serve` prints when the server is up: this prefix, the server's public key (base64) and its version, each after a space. The app reads it from the screen of a terminal, so it stays short.
const READY_PREFIX: &str = "TSUNAGIAI-SERVE ";
/// The line `--serve` and `--serve-stop` print when they fail: this prefix and the reason, in one line.
const ERROR_PREFIX: &str = "TSUNAGIAI-SERVE-ERROR ";
/// The line `--serve-stop` prints when no server runs any more.
pub const STOPPED_LINE: &str = "TSUNAGIAI-SERVE-STOPPED";

fn equal(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len() && left.iter().zip(right).fold(0, |d, (l, r)| d | (l ^ r)) == 0
}

/// A 32-byte value in canonical padded base64 (`None` for anything else, so one value has one spelling).
pub(crate) fn canonical_32(value: &str) -> Option<[u8; 32]> {
    let bytes = STANDARD.decode(value).ok()?;
    if STANDARD.encode(&bytes) != value {
        return None;
    }
    bytes.try_into().ok()
}

pub(crate) fn random_32() -> Result<[u8; 32], String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "乱数を作れません".to_owned())?;
    Ok(bytes)
}

pub(crate) fn public_of(secret: &[u8; 32]) -> [u8; 32] {
    x25519(*secret, X25519_BASEPOINT_BYTES)
}

// ---- the frame ----

#[derive(Clone, Copy)]
enum Role {
    Client,
    Server,
}

/// The keyed connection: a key and a counter for each direction.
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
    /// The frame of `payload`: the tag, then the sealed payload. An error when the payload is over `MAX_PAYLOAD`, or the counter is spent.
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

    /// The payload of `frame` when it is the next frame of the other side: `None` for a frame that is too big or too short, that does not open (another key, a change in it), or that is a replay or out of order. A frame that does not open leaves the counter where it was.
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

// ---- the handshake ----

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

/// The keys of a connection, from this side's ephemeral and static secrets and the other side's two public keys.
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

/// The one message of each side of the handshake: the version and the ephemeral public key.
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

/// The client's half before the ready: its ephemeral key, its static secret and the server key it is pinned to.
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

    /// The first message to send.
    pub fn hello(&self) -> Vec<u8> {
        handshake_message(&public_of(&self.ephemeral_secret))
    }

    /// The channel, from the server's message.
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

/// The server's answer to a hello, and its channel. `client_public` is the key the app pinned: one who does not hold its secret derives other keys, and its first frame does not open.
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

// ---- the API ----

#[derive(Deserialize)]
struct Request {
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Deserialize)]
struct ReadParams {
    formations: Vec<String>,
}

#[derive(Deserialize)]
struct PagesParams {
    formation: String,
}

#[derive(Deserialize)]
struct PageParams {
    formation: String,
    child: String,
    /// The cards alone: the evidence is checked for its shape and not read (`formation_page::build_input`). A client that does not send it gets the page with its evidence.
    #[serde(default)]
    light: bool,
}

/// `image.read`: the chunk of an image of the page of `child` from `offset` (bytes), `CHUNK` at most; the reply says the whole size, so that the client asks again until it has it.
#[derive(Deserialize)]
struct ImageParams {
    formation: String,
    child: String,
    root: String,
    path: String,
    offset: usize,
}

/// Where an image of a page is: the formation, the child, the root and the path.
type Place = (String, String, String, String);

/// How many images that `image.read` has checked are held for their next chunks.
const SERVED_MAX: usize = 4;

/// How many bytes of files one `plugins.write` carries at most (a request holds them as base64, a third more, and the frame is 1 MiB), and how many pieces: a file of no byte is a piece too.
const PLUGINS_PIECE: usize = 256 * 1024;
const PLUGINS_BATCH: usize = 200;

/// The images that the first chunk (offset 0) of `image.read` checked and prepared, the newest first, so that the chunks that follow are cut from them and do not ask Orca, check the page and make the image again for each chunk.
#[derive(Default)]
struct HeldImages(Vec<(Place, Arc<formation_image::Prepared>)>);

impl HeldImages {
    fn get(&self, place: &Place) -> Option<Arc<formation_image::Prepared>> {
        self.0
            .iter()
            .find(|(held, _)| held == place)
            .map(|(_, image)| image.clone())
    }

    fn put(&mut self, place: Place, image: Arc<formation_image::Prepared>) {
        self.0.retain(|(held, _)| *held != place);
        self.0.insert(0, (place, image));
        self.0.truncate(SERVED_MAX);
    }
}

/// Whether a chunk's type and whole size are those of the first chunk, which `first` holds (it takes them when it is empty).
fn same_image(first: &mut Option<(&'static str, u64)>, mime: &'static str, total: u64) -> bool {
    *first.get_or_insert((mime, total)) == (mime, total)
}

static SERVED: Mutex<HeldImages> = Mutex::new(HeldImages(Vec::new()));
static SERVED_DPAGE: Mutex<HeldImages> = Mutex::new(HeldImages(Vec::new()));

/// `dpage.read`: reads and validates a standalone decision page (A-55) on this PC.
#[derive(Deserialize)]
struct DpageReadParams {
    worktree: String,
    file: String,
    #[serde(default)]
    light: bool,
}

/// `dpage.image`: reads an image of a standalone decision page (A-55) on this PC in chunks.
#[derive(Deserialize)]
struct DpageImageParams {
    worktree: String,
    file: String,
    root: String,
    path: String,
    #[serde(default)]
    offset: usize,
}

fn served_dpage_image(params: &DpageImageParams) -> Result<Arc<formation_image::Prepared>, String> {
    let place = (
        params.worktree.clone(),
        params.file.clone(),
        params.root.clone(),
        params.path.clone(),
    );
    if params.offset > 0 {
        if let Some(image) = SERVED_DPAGE
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&place)
        {
            return Ok(image);
        }
    }
    let image = crate::decision_pages::image_standalone_here(
        &params.worktree,
        &params.file,
        &params.root,
        &params.path,
    )?;
    SERVED_DPAGE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .put(place, image.clone());
    Ok(image)
}

/// The image of `image.read`: checked against the page and prepared at the first chunk (offset 0), and taken from what that left for the chunks after it. A chunk that finds nothing held (the daemon started in between, or other images pushed it out) is checked in full, as the first one is.
fn served_image(
    config: &Path,
    params: &ImageParams,
) -> Result<Arc<formation_image::Prepared>, String> {
    let place = (
        params.formation.clone(),
        params.child.clone(),
        params.root.clone(),
        params.path.clone(),
    );
    if params.offset > 0 {
        if let Some(image) = SERVED
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&place)
        {
            return Ok(image);
        }
    }
    let image = formation_page::image_here(
        config,
        &params.formation,
        &params.child,
        &params.root,
        &params.path,
    )?;
    SERVED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .put(place, image.clone());
    Ok(image)
}

/// `html.read`: reads a regular HTML file (`.html` / `.htm`, also after symlink resolution) on this PC in chunks of `HTML_CHUNK` bytes (A-31, #1795).
#[derive(Deserialize)]
struct HtmlParams {
    path: String,
    #[serde(default)]
    offset: usize,
}

#[derive(Default)]
struct HeldHtml(Vec<(String, Arc<Vec<u8>>)>);

impl HeldHtml {
    fn get(&self, path: &str) -> Option<Arc<Vec<u8>>> {
        self.0
            .iter()
            .find(|(held, _)| held == path)
            .map(|(_, bytes)| bytes.clone())
    }

    fn put(&mut self, path: String, bytes: Arc<Vec<u8>>) {
        self.0.retain(|(held, _)| *held != path);
        self.0.insert(0, (path, bytes));
        self.0.truncate(SERVED_MAX);
    }
}

static SERVED_HTML: Mutex<HeldHtml> = Mutex::new(HeldHtml(Vec::new()));

fn html_too_large() -> String {
    format!(
        "HTML ファイルが大きすぎます（{} MiB までです）",
        HTML_LIMIT / (1024 * 1024)
    )
}

/// Validates an absolute HTML file path for `html.read` and `orca_remote_html_open` (A-31, #1795).
/// Rejects relative paths, control characters, `..` / `.` / empty path components, U+FFFD, paths over `MAX_PATH`, and non-HTML names.
pub(crate) fn check_html_path(path: &str) -> Result<(), String> {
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
    if !crate::orca::has_html_name(Path::new(path)) {
        return Err("HTML のファイルだけを読めます".to_owned());
    }
    Ok(())
}

/// Reads a validated regular HTML file (verifying `.html`/`.htm` and regular file even after symlink resolution) up to `HTML_LIMIT` bytes. Never logs the path or body.
fn read_html_file(path: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    check_html_path(path)?;
    let real = std::fs::canonicalize(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "ファイルが見つかりません".to_owned()
        } else {
            "ファイルを読めません".to_owned()
        }
    })?;
    if !crate::orca::has_html_name(&real) {
        return Err("HTML のファイルだけを読めます".to_owned());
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
        return Err("HTML のファイルだけを読めます".to_owned());
    }
    if meta.len() > HTML_LIMIT as u64 {
        return Err(html_too_large());
    }
    let mut bytes = Vec::with_capacity(usize::try_from(meta.len()).unwrap_or(0));
    file.take(HTML_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "ファイルを読めません".to_owned())?;
    if bytes.len() > HTML_LIMIT {
        return Err(html_too_large());
    }
    Ok(bytes)
}

fn served_html(params: &HtmlParams) -> Result<Arc<Vec<u8>>, String> {
    check_html_path(&params.path)?;
    if params.offset > 0 {
        if let Some(bytes) = SERVED_HTML
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&params.path)
        {
            return Ok(bytes);
        }
    }
    let bytes = Arc::new(read_html_file(&params.path)?);
    SERVED_HTML
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .put(params.path.clone(), bytes.clone());
    Ok(bytes)
}

fn map_html_read_error(error: String) -> String {
    if error == UNKNOWN_METHOD {
        UPDATE_MCP_FOR_HTML.to_owned()
    } else {
        error
    }
}

#[derive(Deserialize)]
struct AnswerParams {
    formation: String,
    child: String,
    at: u64,
}

#[derive(Deserialize)]
struct AskedClearParams {
    formation: String,
    at: u64,
}

#[derive(Deserialize)]
struct DropParams {
    formation: String,
    names: Vec<String>,
}

#[derive(Deserialize)]
struct AiUsageLaunchdSetParams {
    enabled: bool,
}

/// `plugins.begin` and `plugins.commit`: the id of the send, the hash of the set of the owner's plugins and its files with their sizes.
#[derive(Deserialize)]
struct PluginsBeginParams {
    id: String,
    mark: String,
    files: Vec<formation_assets::PluginEntry>,
}

/// `attach.begin`: the send of one file dropped on the leader's terminal (A-37, A-10): the formation, the id of the send, the file's name and its size in bytes.
#[derive(Deserialize)]
struct AttachBeginParams {
    formation: String,
    id: String,
    name: String,
    size: u64,
}

/// `attach.write`: a piece of the file of the send, as base64, at its place in the file.
#[derive(Deserialize)]
struct AttachWriteParams {
    formation: String,
    id: String,
    offset: u64,
    data: String,
}

/// `attach.commit`: the end of the send, with the name and the size that `attach.begin` was given.
#[derive(Deserialize)]
struct AttachCommitParams {
    formation: String,
    id: String,
    name: String,
    size: u64,
}

/// `plugins.write`: pieces of files, each at its place in the file, as base64.
#[derive(Deserialize)]
struct PluginsWriteParams {
    id: String,
    mark: String,
    items: Vec<PluginPiece>,
}

#[derive(Deserialize)]
struct PluginPiece {
    path: String,
    offset: u64,
    data: String,
}

/// The record of one formation as `children.read` answers it: its children, `None` when it has no `children.json` (the formation is not there, or has had no child), or why it could not be read.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct RemoteChildren {
    pub formation: String,
    pub children: Option<Vec<Child>>,
    pub error: Option<String>,
}

/// The answer to one request, and whether the server stops after sending it.
struct Reply {
    body: Value,
    stop: bool,
    /// The connection becomes a connection of pushes after this reply.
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

fn read_one(config: &Path, formation: &str) -> RemoteChildren {
    let found = formation::dir(config, formation)
        .join(CHILDREN_FILE)
        .is_file();
    let read = if found {
        formation::read_record(config, formation).map(Some)
    } else {
        Ok(None)
    };
    match read {
        Ok(children) => RemoteChildren {
            formation: formation.to_owned(),
            children,
            error: None,
        },
        Err(error) => RemoteChildren {
            formation: formation.to_owned(),
            children: None,
            error: Some(error),
        },
    }
}

/// Takes `names` out of the record of `formation`: it is read again and only those names go, so that a child added meanwhile stays (as `formation::drop_from_pc` asks it to). A record that holds none of them, or that is not there, is left alone. The number taken out.
fn drop_children(config: &Path, formation: &str, names: &[String]) -> Result<usize, String> {
    formation::check_name(formation)?;
    for name in names {
        formation::check_name(name)?;
    }
    if !formation::dir(config, formation)
        .join(CHILDREN_FILE)
        .is_file()
    {
        return Ok(0);
    }
    let current = formation::read_record(config, formation)?;
    if !current.iter().any(|c| names.contains(&c.name)) {
        return Ok(0);
    }
    let mut removed = 0;
    formation::update(config, formation, |children| {
        let before = children.len();
        let kept = formation::without_names(children, names);
        removed = before - kept.len();
        Ok(kept)
    })?;
    Ok(removed)
}

/// The git of one worktree of this PC as the app's close reads it (`worktree.git`, A-37): `status` is the first lines of `git status --porcelain` (a changed or an untracked file) and `unpushed` the first lines of `git rev-list HEAD --not --remotes` (a commit that no remote has; empty for a repository with no remote), both as `formation::close_refusal` takes them. Nothing of it is not empty only when git says so.
/// `head` is `HEAD` as `git rev-parse HEAD` printed it, read before `unpushed` was asked (#1842), with which the app decides to delete the branch Orca kept: absent for a repository with no remote and when the read failed, and absent from the answer of a server of before it, which the app reads as "not told" (the branch is kept).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WorktreeGit {
    pub status: String,
    pub unpushed: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
}

/// The most bytes the app takes for each text of a `worktree.git` answer: the server sends the first lines of git only (`formation::quoted_lines`), so more is not its answer.
const MAX_GIT_TEXT: usize = 256 * 1024;

#[derive(Deserialize)]
struct WorktreeGitParams {
    path: String,
}

/// `worktree.git`: reads the git of the worktree at `path`, and only that. The path must be absolute, with no control character and not longer than a path of the file pane, and `ps` (`orca worktree ps`, its `result`, of this PC) must list a worktree at exactly that path that is not the repository's own folder (`formation::is_listed`), as the close of a child asks. The commands are fixed (`formation::git_texts`), and the path is their only argument. `run` is `git`.
fn worktree_git(
    path: &str,
    ps: &dyn Fn() -> Result<Value, String>,
    run: &dyn Fn(&[String]) -> Result<String, String>,
) -> Result<WorktreeGit, String> {
    crate::orca::check_path(path)?;
    if path.len() > crate::orca_files::MAX_PATH || path.chars().any(char::is_control) {
        return Err("worktree の場所が正しくありません".to_owned());
    }
    if !formation::is_listed(&ps()?, path) {
        return Err(
            "その worktree はこの PC の Orca の一覧になく、または repository 本体のフォルダです"
                .to_owned(),
        );
    }
    let git = formation::git_texts(path, run)?;
    Ok(WorktreeGit {
        status: formation::quoted_lines(&git.status),
        unpushed: formation::quoted_lines(&git.unpushed),
        head: git.head,
    })
}

/// The answer of `worktree.git` if it is of the form: an object with the two texts, each within `MAX_GIT_TEXT`, and a `head` that is missing or null (a server of before #1842, or no remote) or the name of a commit (`formation::is_commit_name`). An answer of another form is not read as "no change": it is an error.
fn checked_git(result: &Value) -> Result<WorktreeGit, String> {
    let text = |key: &str| {
        result[key]
            .as_str()
            .filter(|text| text.len() <= MAX_GIT_TEXT)
            .map(str::to_owned)
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    };
    let head = match &result["head"] {
        Value::Null => None,
        Value::String(head) if formation::is_commit_name(head) => Some(head.clone()),
        _ => return Err("サーバーの答えの形式が正しくありません".to_owned()),
    };
    Ok(WorktreeGit {
        status: text("status")?,
        unpushed: text("unpushed")?,
        head,
    })
}

fn dispatch(
    config: &Path,
    plugins: &Result<PathBuf, String>,
    version: &str,
    request: &[u8],
) -> Reply {
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return Reply::error("要求の形式が正しくありません");
    };
    let bad_params = || Reply::error("引数が正しくありません");
    match request.method.as_str() {
        "version" => Reply::ok(json!({"version": version})),
        "children.read" => {
            let Ok(params) = serde_json::from_value::<ReadParams>(request.params) else {
                return bad_params();
            };
            if params.formations.len() > MAX_FORMATIONS {
                return Reply::error("一度に読めるフォーメーションの数を超えました");
            }
            if let Some(Err(e)) = params
                .formations
                .iter()
                .map(|name| formation::check_name(name))
                .find(Result::is_err)
            {
                return Reply::error(&e);
            }
            let entries: Vec<RemoteChildren> = params
                .formations
                .iter()
                .map(|name| read_one(config, name))
                .collect();
            Reply::ok(json!({"formations": entries}))
        }
        "children.drop" => {
            let Ok(params) = serde_json::from_value::<DropParams>(request.params) else {
                return bad_params();
            };
            match drop_children(config, &params.formation, &params.names) {
                Ok(removed) => Reply::ok(json!({"removed": removed})),
                Err(e) => Reply::error(&e),
            }
        }
        "pages.read" => {
            let Ok(params) = serde_json::from_value::<PagesParams>(request.params) else {
                return bad_params();
            };
            if let Err(e) = formation::check_name(&params.formation) {
                return Reply::error(&e);
            }
            Reply::ok(json!({"pages": formation_page::read_pages(config, &params.formation)}))
        }
        "messages.read" => {
            let Ok(params) = serde_json::from_value::<PagesParams>(request.params) else {
                return bad_params();
            };
            if let Err(e) = formation::check_name(&params.formation) {
                return Reply::error(&e);
            }
            Reply::ok(
                json!({"messages": formation_message::read_synced(config, &params.formation)}),
            )
        }
        "asked.read" => {
            let Ok(params) = serde_json::from_value::<PagesParams>(request.params) else {
                return bad_params();
            };
            if let Err(e) = formation::check_name(&params.formation) {
                return Reply::error(&e);
            }
            Reply::ok(json!({"at": formation_ask::read(config, &params.formation)}))
        }
        "asked.clear" => {
            let Ok(params) = serde_json::from_value::<AskedClearParams>(request.params) else {
                return bad_params();
            };
            match formation_ask::clear_if(config, &params.formation, params.at) {
                Ok(cleared) => Reply::ok(json!({"cleared": cleared})),
                Err(e) => Reply::error(&e),
            }
        }
        "page.read" => {
            let Ok(params) = serde_json::from_value::<PageParams>(request.params) else {
                return bad_params();
            };
            match formation_page::read_here_at(
                config,
                &params.formation,
                &params.child,
                !params.light,
            ) {
                Ok((page, at)) => Reply::ok(json!({"page": page, "at": at})),
                Err(e) => Reply::error(&e),
            }
        }
        "image.read" => {
            let Ok(params) = serde_json::from_value::<ImageParams>(request.params) else {
                return bad_params();
            };
            match served_image(config, &params) {
                Ok(image) => Reply::ok(json!({
                    "mime": image.mime,
                    "total": image.bytes.len(),
                    "data": STANDARD.encode(formation_image::chunk(&image, params.offset)),
                })),
                Err(e) => Reply::error(&e),
            }
        }
        "dpage.read" => {
            let Ok(params) = serde_json::from_value::<DpageReadParams>(request.params) else {
                return bad_params();
            };
            match crate::decision_pages::read_standalone_here(
                &params.worktree,
                &params.file,
                !params.light,
            ) {
                Ok(page) => Reply::ok(json!({"page": page})),
                Err(e) => Reply::error(&e),
            }
        }
        "dpage.image" => {
            let Ok(params) = serde_json::from_value::<DpageImageParams>(request.params) else {
                return bad_params();
            };
            match served_dpage_image(&params) {
                Ok(image) => Reply::ok(json!({
                    "mime": image.mime,
                    "total": image.bytes.len(),
                    "data": STANDARD.encode(formation_image::chunk(&image, params.offset)),
                })),
                Err(e) => Reply::error(&e),
            }
        }
        "html.read" => {
            let Ok(params) = serde_json::from_value::<HtmlParams>(request.params) else {
                return bad_params();
            };
            match served_html(&params) {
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
        "page.answer" => {
            let Ok(params) = serde_json::from_value::<AnswerParams>(request.params) else {
                return bad_params();
            };
            match formation_page::mark_answered(
                config,
                &params.formation,
                &params.child,
                params.at,
                formation::now_ms(),
            ) {
                Ok(()) => Reply::ok(json!({"answered": true})),
                Err(e) => Reply::error(&e),
            }
        }
        "attach.begin" => {
            let Ok(params) = serde_json::from_value::<AttachBeginParams>(request.params) else {
                return bad_params();
            };
            match formation_drops::begin(
                config,
                &params.formation,
                &params.id,
                &params.name,
                params.size,
                std::time::SystemTime::now(),
            ) {
                Ok(()) => Reply::ok(json!({"begun": true})),
                Err(e) => Reply::error(&e),
            }
        }
        "attach.write" => {
            let Ok(params) = serde_json::from_value::<AttachWriteParams>(request.params) else {
                return bad_params();
            };
            match formation_drops::write(
                config,
                &params.formation,
                &params.id,
                params.offset,
                &params.data,
            ) {
                Ok(()) => Reply::ok(json!({"written": true})),
                Err(e) => Reply::error(&e),
            }
        }
        "attach.commit" => {
            let Ok(params) = serde_json::from_value::<AttachCommitParams>(request.params) else {
                return bad_params();
            };
            match formation_drops::commit(
                config,
                &params.formation,
                &params.id,
                &params.name,
                params.size,
            ) {
                Ok((path, image)) => Reply::ok(json!({"path": path, "image": image})),
                Err(e) => Reply::error(&e),
            }
        }
        "plugins.begin" => {
            let Ok(params) = serde_json::from_value::<PluginsBeginParams>(request.params) else {
                return bad_params();
            };
            let dir = match plugins {
                Ok(dir) => dir,
                Err(e) => return Reply::error(e),
            };
            match formation_assets::plugins_begin(dir, &params.id, &params.mark, &params.files) {
                Ok(same) => Reply::ok(json!({"same": same})),
                Err(e) => Reply::error(&e),
            }
        }
        "plugins.write" => {
            let Ok(params) = serde_json::from_value::<PluginsWriteParams>(request.params) else {
                return bad_params();
            };
            let dir = match plugins {
                Ok(dir) => dir,
                Err(e) => return Reply::error(e),
            };
            let Ok(pieces) = params
                .items
                .into_iter()
                .map(|piece| {
                    STANDARD
                        .decode(&piece.data)
                        .map(|bytes| (piece.path, piece.offset, bytes))
                })
                .collect::<Result<Vec<_>, _>>()
            else {
                return bad_params();
            };
            match formation_assets::plugins_write(dir, &params.id, &params.mark, &pieces) {
                Ok(()) => Reply::ok(json!({"written": pieces.len()})),
                Err(e) => Reply::error(&e),
            }
        }
        "plugins.commit" => {
            let Ok(params) = serde_json::from_value::<PluginsBeginParams>(request.params) else {
                return bad_params();
            };
            let dir = match plugins {
                Ok(dir) => dir,
                Err(e) => return Reply::error(e),
            };
            match formation_assets::plugins_commit(dir, &params.id, &params.mark, &params.files) {
                Ok(()) => Reply::ok(json!({"replaced": true})),
                Err(e) => Reply::error(&e),
            }
        }
        "plugins.dir" => match plugins {
            Ok(dir) => match dir.to_str() {
                Some(dir) => Reply::ok(json!({"dir": dir})),
                None => Reply::error("プラグインのフォルダの場所が文字として読めません"),
            },
            Err(e) => Reply::error(e),
        },
        "worktree.git" => {
            let Ok(params) = serde_json::from_value::<WorktreeGitParams>(request.params) else {
                return bad_params();
            };
            match worktree_git(
                &params.path,
                &|| formation::orca_read(&crate::orca::ps_args(None)),
                &formation::git,
            ) {
                Ok(git) => Reply::ok(json!(git)),
                Err(e) => Reply::error(&e),
            }
        }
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
            match crate::ai_usage::set_launchd(params.enabled) {
                Ok(enabled) => Reply::ok(json!({"enabled": enabled})),
                Err(e) => Reply::error(&e),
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

// ---- the pushes ----

/// What the daemon asks of the app: a method and its parameters, as a `Request` is. The daemon does not read them; the app's handler does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PushRequest {
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

/// How long a push waits: for the app's answer (`ack`), and in all (`whole`: the wait for the line, the push and the answer).
#[derive(Clone, Copy, Debug, PartialEq)]
struct PushWaits {
    ack: Duration,
    whole: Duration,
}

/// The waits of `request`: `PUSH_ACK_TIMEOUT` and `PUSH_WAIT`, except for `db.query` (D-11, #1730) and `plugins.apply` (A-41, #1754), which may run a script/query or sync the plugins folder back to this PC. The daemon reads the method for this and nothing else of the request.
fn waits(request: &PushRequest) -> PushWaits {
    if request.method == crate::database::query::QUERY_METHOD {
        PushWaits {
            ack: DB_QUERY_ACK_TIMEOUT,
            whole: DB_QUERY_WAIT,
        }
    } else if request.method == crate::plugins::APPLY_PUSH_METHOD {
        PushWaits {
            ack: PLUGINS_APPLY_ACK_TIMEOUT,
            whole: PLUGINS_APPLY_WAIT,
        }
    } else if request.method == crate::mcp_auth::PUSH_METHOD {
        PushWaits {
            ack: MCP_AUTH_ACK_TIMEOUT,
            whole: MCP_AUTH_WAIT,
        }
    } else {
        PushWaits {
            ack: PUSH_ACK_TIMEOUT,
            whole: PUSH_WAIT,
        }
    }
}

/// One push on its way to the app, and where the answer of the app goes.
struct Delivery {
    request: PushRequest,
    done: oneshot::Sender<Result<Option<Value>, String>>,
}

/// The daemon's end of the pushes: the one connection of the app that is open now (the newest `subscribe` replaces the one before it, which is closed).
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

    /// Pushes `request` to the app and waits for its answer: Ok when the app's handler took it (with the value it gave back, if any), the handler's reason when it refused, and an error when no app is connected or the push did not reach it.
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

/// One push on the connection and the app's answer to it (the value the handler gave back is the `result` of the answer). The outer error is a connection that failed (it ends); the inner one is the app's handler refusing the request.
async fn deliver<S>(
    socket: &mut WebSocketStream<S>,
    channel: &mut Channel,
    request: &PushRequest,
) -> Result<Result<Option<Value>, String>, String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    const BROKEN: &str = "アプリとの接続が切れました";
    let frame =
        channel.seal(&serde_json::to_vec(&json!({"push": request})).map_err(|e| e.to_string())?)?;
    socket
        .send(Message::Binary(frame.into()))
        .await
        .map_err(|_| BROKEN.to_owned())?;
    let answer = timeout(waits(request).ack, next_binary(socket))
        .await
        .map_err(|_| "アプリが時間内に答えませんでした".to_owned())?
        .and_then(|frame| channel.open(&frame))
        .and_then(|plain| serde_json::from_slice::<Value>(&plain).ok())
        .ok_or(BROKEN)?;
    Ok(match answer["ack"].as_bool() {
        Some(true) => Ok(answer.get("result").filter(|v| !v.is_null()).cloned()),
        Some(false) => Err(answer["error"]
            .as_str()
            .unwrap_or("アプリが断りました")
            .to_owned()),
        None => return Err(BROKEN.to_owned()),
    })
}

/// A connection after `subscribe`, to its end: the pushes that come to `deliveries` go out one at a time, each with the app's answer waited for, and a heartbeat goes out while there is none. Anything else the app sends ends it. It ends too when a newer `subscribe` took the place of this one (`deliveries` is closed).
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
    loop {
        tokio::select! {
            delivery = deliveries.recv() => {
                let delivery = delivery?;
                // The one who pushed gave up while this waited its turn (`Hub::push` ran out of time and failed): the app is not asked, or the request it was told had failed would be done later.
                if delivery.done.is_closed() {
                    continue;
                }
                let answer = deliver(socket, channel, &delivery.request).await;
                let broken = answer.is_err();
                let _ = delivery.done.send(answer.and_then(|app| app));
                if broken {
                    return None;
                }
            }
            _ = next_binary(socket) => return None,
            _ = beat.tick() => {
                let frame = channel.seal(&serde_json::to_vec(&json!({"heartbeat": true})).ok()?).ok()?;
                socket.send(Message::Binary(frame.into())).await.ok()?;
            }
        }
    }
}

// ---- the socket of the pushes ----

/// The socket that the daemon listens on for the requests of the `tsunagiai-mcp` of its PC, in `remote/` (a folder for this user only).
pub fn push_socket(config: &Path) -> PathBuf {
    remote_dir(config).join(PUSH_SOCKET_FILE)
}

/// Whether this PC is a saved environment's PC where `--serve` was placed (has `remote/push.sock` or `remote/client.pub`): a tool that must write to the owner's Mac (such as `formation_plugin_apply`) pushes to the app and never falls back to writing locally on that PC.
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

/// Listens on `socket` and hands what comes to `hub`, until the task ends. A file left by a daemon that is gone is replaced; the socket is for this user only.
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

/// What a `tsunagiai-mcp` of the PC calls to ask something of the app: the daemon pushes `request` to the app that is connected and gives its answer, with the value that the app's handler gave back, if any. An error when no daemon runs, no app is connected or the app refused.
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

// ---- the server ----

/// What a server needs to serve: the config folder the records are in, its static secret, the app's pinned public key and the version it answers.
pub struct Setup {
    pub config: PathBuf,
    pub secret: [u8; 32],
    pub client_public: [u8; 32],
    pub version: String,
    /// The folder of the owner's plugins of this PC (`plugins::plugins_dir`) that `plugins.begin`, `plugins.write` and `plugins.commit` replace, or why it cannot be told.
    pub plugins: Result<PathBuf, String>,
}

fn socket_config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME))
}

/// The next binary message; `None` when the peer closed, sent text, or broke the protocol (a message over the size limit included).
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

/// The sealed reply: the answer itself, or an error when it is too big to send.
fn sealed_reply(channel: &mut Channel, body: &Value) -> Option<Vec<u8>> {
    let bytes = serde_json::to_vec(body).ok()?;
    if bytes.len() > MAX_PAYLOAD {
        let error = Reply::error("答えが大きすぎます").body;
        return channel.seal(&serde_json::to_vec(&error).ok()?).ok();
    }
    channel.seal(&bytes).ok()
}

/// One connection, to its end. Anything that is not right (a frame that does not open included) ends it with no answer. A `subscribe` turns it into a connection of pushes (`push_loop`), which it stays until it ends.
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
        let (config, version, plugins) = (
            setup.config.clone(),
            setup.version.clone(),
            setup.plugins.clone(),
        );
        let reply =
            tokio::task::spawn_blocking(move || dispatch(&config, &plugins, &version, &request))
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

/// Serves `listener` until a client sends `stop`, with a hub of its own.
pub async fn serve(listener: TcpListener, setup: Setup) {
    serve_with(listener, setup, Hub::new()).await;
}

/// `serve` with the hub that the pushes of the daemon go through. The connections end when this does.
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

// ---- the client ----

/// A connection to a server, for the app. Each call is one request and one answer.
pub struct Client {
    socket: WebSocketStream<TcpStream>,
    channel: Channel,
}

impl Client {
    /// Connects to `host:port` and does the handshake. The server is not known to hold the pinned key until a call is answered: with another key, the answer does not open.
    pub async fn connect(
        host: &str,
        port: u16,
        client_secret: [u8; 32],
        server_public: [u8; 32],
    ) -> Result<Self, String> {
        Self::connect_within(host, port, client_secret, server_public, HANDSHAKE_DEADLINE).await
    }

    /// `connect` with its own limit for the connection and the handshake together, for a caller that has less time than `HANDSHAKE_DEADLINE`.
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

    /// The records of `formations`, in the order asked.
    pub async fn children_read(
        &mut self,
        formations: &[String],
    ) -> Result<Vec<RemoteChildren>, String> {
        let result = self
            .call("children.read", json!({"formations": formations}))
            .await?;
        serde_json::from_value(result["formations"].clone())
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// Takes `names` out of the record of `formation`; the number taken out.
    pub async fn children_drop(
        &mut self,
        formation: &str,
        names: &[String],
    ) -> Result<usize, String> {
        let result = self
            .call(
                "children.drop",
                json!({"formation": formation, "names": names}),
            )
            .await?;
        result["removed"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The decision pages that the PC records for `formation` (A-41, `pages.json`).
    pub async fn pages_read(&mut self, formation: &str) -> Result<Vec<PageRecord>, String> {
        let result = self
            .call("pages.read", json!({"formation": formation}))
            .await?;
        serde_json::from_value(result["pages"].clone())
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The messages that the leader and the children of `formation` sent each other, as the PC records them (#1084, `messages.jsonl`).
    pub async fn messages_read(
        &mut self,
        formation: &str,
    ) -> Result<Vec<formation_message::FormationMessage>, String> {
        let result = self
            .call("messages.read", json!({"formation": formation}))
            .await?;
        serde_json::from_value(result["messages"].clone())
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The time of the mark that the leader of `formation` asked the owner a question (#1105, `asked-owner.json`); none when there is none.
    pub async fn asked_read(&mut self, formation: &str) -> Result<Option<u64>, String> {
        let result = self
            .call("asked.read", json!({"formation": formation}))
            .await?;
        match &result["at"] {
            Value::Null => Ok(None),
            at => at
                .as_u64()
                .map(Some)
                .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned()),
        }
    }

    /// Takes the mark of `formation` away when it has the time `at`; whether it did.
    pub async fn asked_clear(&mut self, formation: &str, at: u64) -> Result<bool, String> {
        let result = self
            .call("asked.clear", json!({"formation": formation, "at": at}))
            .await?;
        result["cleared"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The page that waits on `child`, checked and with its evidence resolved on that PC (A-41). A refusal is the violations, one on each line.
    pub async fn page_read(
        &mut self,
        formation: &str,
        child: &str,
    ) -> Result<DecisionPage, String> {
        self.page_read_at(formation, child, false)
            .await
            .map(|(page, _)| page)
    }

    /// `page_read`, and the time the PC recorded the page at (#923). `light` asks for the cards alone, with the evidence's shape and none of its content (the reply of the owner's answers needs no more).
    pub async fn page_read_at(
        &mut self,
        formation: &str,
        child: &str,
        light: bool,
    ) -> Result<(DecisionPage, u64), String> {
        let result = self
            .call(
                "page.read",
                json!({"formation": formation, "child": child, "light": light}),
            )
            .await?;
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        let page = serde_json::from_value(result["page"].clone()).map_err(|_| bad())?;
        Ok((page, result["at"].as_u64().ok_or_else(bad)?))
    }

    /// An image of the page of `child` as a `data:` URI (A-41, #1153): the file `path` of the page's root `root` on that PC, asked for chunk by chunk (a frame is 1 MiB) until the whole of it is here. A type that is no image type is refused, so the URI can be nothing else.
    pub async fn image_read(
        &mut self,
        formation: &str,
        child: &str,
        root: &str,
        path: &str,
    ) -> Result<String, String> {
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        let mut bytes: Vec<u8> = Vec::new();
        // The type and the size the first chunk told: a file that is replaced while it is read gives other ones.
        let mut first = None;
        loop {
            let result = self
                .call(
                    "image.read",
                    json!({"formation": formation, "child": child, "root": root, "path": path, "offset": bytes.len()}),
                )
                .await?;
            let mime = result["mime"]
                .as_str()
                .and_then(|mime| {
                    formation_image::MIMES
                        .iter()
                        .copied()
                        .find(|known| *known == mime)
                })
                .ok_or_else(bad)?;
            let total = result["total"].as_u64().ok_or_else(bad)?;
            if total > formation_image::IMAGE_LIMIT as u64 {
                return Err(bad());
            }
            if !same_image(&mut first, mime, total) {
                return Err("画像が読んでいる間に差し替わりました".to_owned());
            }
            let part = STANDARD
                .decode(result["data"].as_str().ok_or_else(bad)?)
                .map_err(|_| bad())?;
            bytes.extend_from_slice(&part);
            if bytes.len() as u64 >= total {
                return Ok(formation_image::data_uri(mime, &bytes));
            }
            if part.is_empty() {
                return Err(bad());
            }
        }
    }

    /// Reads a standalone decision page (`dpage.read`, A-55) on that PC, checking `worktree` and `file` against its Orca repositories and resolving evidence (unless `light` is true).
    pub async fn dpage_read(
        &mut self,
        worktree: &str,
        file: &str,
        light: bool,
    ) -> Result<DecisionPage, String> {
        let result = self
            .call(
                "dpage.read",
                json!({"worktree": worktree, "file": file, "light": light}),
            )
            .await?;
        serde_json::from_value(result["page"].clone())
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// Reads an image of a standalone decision page (`dpage.image`, A-55) on that PC chunk by chunk as a `data:` URI.
    pub async fn dpage_image(
        &mut self,
        worktree: &str,
        file: &str,
        root: &str,
        path: &str,
    ) -> Result<String, String> {
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        let mut bytes: Vec<u8> = Vec::new();
        let mut first = None;
        loop {
            let result = self
                .call(
                    "dpage.image",
                    json!({"worktree": worktree, "file": file, "root": root, "path": path, "offset": bytes.len()}),
                )
                .await?;
            let mime = result["mime"]
                .as_str()
                .and_then(|mime| {
                    formation_image::MIMES
                        .iter()
                        .copied()
                        .find(|known| *known == mime)
                })
                .ok_or_else(bad)?;
            let total = result["total"].as_u64().ok_or_else(bad)?;
            if total > formation_image::IMAGE_LIMIT as u64 {
                return Err(bad());
            }
            if !same_image(&mut first, mime, total) {
                return Err("画像が読んでいる間に差し替わりました".to_owned());
            }
            let part = STANDARD
                .decode(result["data"].as_str().ok_or_else(bad)?)
                .map_err(|_| bad())?;
            bytes.extend_from_slice(&part);
            if bytes.len() as u64 >= total {
                return Ok(formation_image::data_uri(mime, &bytes));
            }
            if part.is_empty() {
                return Err(bad());
            }
        }
    }

    /// Reads a regular HTML file (`.html` / `.htm`) at `path` on that PC chunk by chunk (A-31, #1795).
    /// When the remote `tsunagiai-mcp` does not support `html.read` yet, returns a Japanese error prompting an update.
    pub async fn html_read(&mut self, path: &str) -> Result<Vec<u8>, String> {
        check_html_path(path)?;
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        let mut bytes: Vec<u8> = Vec::new();
        let mut first_total: Option<u64> = None;
        loop {
            let result = self
                .call("html.read", json!({"path": path, "offset": bytes.len()}))
                .await
                .map_err(map_html_read_error)?;
            let total = result["total"].as_u64().ok_or_else(bad)?;
            if total > HTML_LIMIT as u64 {
                return Err(bad());
            }
            if *first_total.get_or_insert(total) != total {
                return Err("HTML ファイルが読んでいる間に差し替わりました".to_owned());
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

    /// Marks the page of `child` recorded at `at` as answered on that PC, so that it no longer waits (#923). A page that was replaced or is answered already is refused with the reason.
    pub async fn page_answered(
        &mut self,
        formation: &str,
        child: &str,
        at: u64,
    ) -> Result<(), String> {
        self.call(
            "page.answer",
            json!({"formation": formation, "child": child, "at": at}),
        )
        .await
        .map(|_| ())
    }

    /// The folder of the owner's plugins on that PC (`{its home}/.local/share/tsunagiai/plugins`, A-37), as it works it out from its own home folder (`plugins::plugins_dir`): the app checks it before it uses it (`formation_remote::plugins_dir_from_here`). A PC that cannot tell its home folder refuses.
    pub async fn plugins_dir(&mut self) -> Result<String, String> {
        let result = self.call("plugins.dir", Value::Null).await?;
        result["dir"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// The git of the worktree at `path` on that PC (`worktree.git`, A-37): what the close of a child needs to know of it. `Ok(None)` when the server does not know the method (a `tsunagiai-mcp` of before it); an error when it refused (the worktree is not one of that PC's Orca, git failed) or its answer is not of the form, which is never taken for a clean worktree.
    pub async fn worktree_git(&mut self, path: &str) -> Result<Option<WorktreeGit>, String> {
        match self
            .call_within("worktree.git", json!({"path": path}), WORKTREE_GIT_TIMEOUT)
            .await
        {
            Ok(result) => checked_git(&result).map(Some),
            Err(e) if e == UNKNOWN_METHOD => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Reads the PC's `~/.local/share/tsunagiai/ai-usage.json` snapshot (A-48, #1700).
    pub async fn ai_usage_read(&mut self) -> Result<crate::ai_usage::AiUsage, String> {
        let result = self.call("ai_usage.read", Value::Null).await?;
        serde_json::from_value(result)
            .map_err(|_| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// Reads whether the macOS `launchd` periodic AI usage fetcher is installed on that PC (A-48, #1700).
    pub async fn ai_usage_launchd_status(&mut self) -> Result<bool, String> {
        let result = self.call("ai_usage.launchd_status", Value::Null).await?;
        result["enabled"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// Installs or removes the macOS `launchd` periodic AI usage fetcher on that PC (A-48, #1700).
    pub async fn ai_usage_launchd_set(&mut self, enabled: bool) -> Result<bool, String> {
        let result = self
            .call("ai_usage.launchd_set", json!({"enabled": enabled}))
            .await?;
        result["enabled"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())
    }

    /// Makes the plugins' folder of that PC hold `files` (as `formation_assets::read_plugins_folder` gives them) as a whole, and answers whether it sent them: a PC that holds the very set already (by its hash) is sent nothing (#1535). What is sent goes in requests whose files add up to `PLUGINS_PIECE` bytes at most, so that one is far under the frame of 1 MiB, and a file that is larger goes in several; the PC checks the whole against the hash before it replaces its folder.
    pub async fn plugins_send(&mut self, files: &[(String, Vec<u8>)]) -> Result<bool, String> {
        let mark = formation_assets::plugins_mark_of(files);
        let entries = formation_assets::plugin_entries(files);
        // A send of its own: two sends of one set to one PC at once (two children launched side by side) do not share the folder that the files arrive in.
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| "乱数を作れません".to_owned())?;
        let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let begun = self
            .call(
                "plugins.begin",
                json!({"id": id, "mark": mark, "files": entries}),
            )
            .await?;
        let same = begun["same"]
            .as_bool()
            .ok_or_else(|| "サーバーの答えの形式が正しくありません".to_owned())?;
        if same {
            return Ok(false);
        }
        let mut batch: Vec<Value> = Vec::new();
        let mut budget = 0usize;
        for (path, bytes) in files {
            let mut offset = 0usize;
            loop {
                if budget >= PLUGINS_PIECE || batch.len() >= PLUGINS_BATCH {
                    self.plugins_flush(&id, &mark, &mut batch).await?;
                    budget = 0;
                }
                let take = (bytes.len() - offset).min(PLUGINS_PIECE - budget);
                batch.push(json!({
                    "path": path,
                    "offset": offset,
                    "data": STANDARD.encode(&bytes[offset..offset + take]),
                }));
                budget += take;
                offset += take;
                if offset >= bytes.len() {
                    break;
                }
            }
        }
        self.plugins_flush(&id, &mark, &mut batch).await?;
        self.call(
            "plugins.commit",
            json!({"id": id, "mark": mark, "files": entries}),
        )
        .await?;
        Ok(true)
    }

    async fn plugins_flush(
        &mut self,
        id: &str,
        mark: &str,
        batch: &mut Vec<Value>,
    ) -> Result<(), String> {
        if batch.is_empty() {
            return Ok(());
        }
        let items = std::mem::take(batch);
        self.call(
            "plugins.write",
            json!({"id": id, "mark": mark, "items": items}),
        )
        .await
        .map(|_| ())
    }

    /// Puts a file dropped on the leader's terminal in `drops/` of `formation` on that PC (A-37, A-10), and answers the absolute path it took there and whether it is an image. The bytes go in pieces of `formation_drops::PIECE`, one send of its own (a random id), so two drops at once do not share a staged file.
    pub async fn attach_send(
        &mut self,
        formation: &str,
        name: &str,
        bytes: &[u8],
    ) -> Result<(String, bool), String> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| "乱数を作れません".to_owned())?;
        let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
        let size = bytes.len();
        self.call(
            "attach.begin",
            json!({"formation": formation, "id": id, "name": name, "size": size}),
        )
        .await?;
        for (n, piece) in bytes.chunks(formation_drops::PIECE).enumerate() {
            self.call(
                "attach.write",
                json!({
                    "formation": formation,
                    "id": id,
                    "offset": n * formation_drops::PIECE,
                    "data": STANDARD.encode(piece),
                }),
            )
            .await?;
        }
        let result = self
            .call(
                "attach.commit",
                json!({"formation": formation, "id": id, "name": name, "size": size}),
            )
            .await?;
        let bad = || "サーバーの答えの形式が正しくありません".to_owned();
        Ok((
            result["path"].as_str().ok_or_else(bad)?.to_owned(),
            result["image"].as_bool().ok_or_else(bad)?,
        ))
    }

    /// Stops the server.
    pub async fn stop(&mut self) -> Result<(), String> {
        self.call("stop", Value::Null).await.map(|_| ())
    }

    /// Turns the connection into one that the daemon pushes requests through (`Pushes::run`). The one that was subscribed before, if any, is closed by the daemon.
    pub async fn subscribe(mut self) -> Result<Pushes, String> {
        self.call("subscribe", Value::Null).await?;
        Ok(Pushes {
            socket: self.socket,
            channel: self.channel,
        })
    }
}

/// What the app does with one push: Ok when it took the request, with a value for whoever asked if it has one (the request that wants none gives `None`), the reason when it refuses it (the daemon passes the value or the reason to whoever asked).
pub type PushHandler = Arc<
    dyn Fn(PushRequest) -> Pin<Box<dyn Future<Output = Result<Option<Value>, String>> + Send>>
        + Send
        + Sync,
>;

/// The app's end of a connection of pushes.
pub struct Pushes {
    socket: WebSocketStream<TcpStream>,
    channel: Channel,
}

impl Pushes {
    /// Takes the pushes of the daemon one at a time, answers each with what `handler` says, and goes on until the connection ends: closed, silent for `PUSH_SILENCE` (the daemon's heartbeat did not come), or broken. The reason it ended.
    pub async fn run(mut self, handler: &PushHandler) -> String {
        const BAD: &str = "サーバーの答えの形式が正しくありません";
        loop {
            let frame = match timeout(PUSH_SILENCE, next_binary(&mut self.socket)).await {
                Ok(Some(frame)) => frame,
                Ok(None) => return "接続が閉じられました".to_owned(),
                Err(_) => return "サーバーが黙っています".to_owned(),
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
            let answer = match handler(request).await {
                Ok(Some(result)) if result.to_string().len() > MAX_RESULT => {
                    json!({"ack": false, "error": "答えが大きすぎます"})
                }
                Ok(Some(result)) => json!({"ack": true, "result": result}),
                Ok(None) => json!({"ack": true}),
                Err(error) => json!({"ack": false, "error": error}),
            };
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

// ---- the files of remote/ ----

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

/// Writes `text` to `file` in `dir` through a temporary file and a rename, readable by this user only.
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

/// The server's key pair, made and kept when it is not there yet.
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

/// Pins the app's public key when `--client-key` gives one; whether it changed what was pinned. Without one, a key pinned before stands, and none pinned is an error.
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

/// The text of the `version` file, or `0.0.0` when it is missing or is not a single word.
fn read_version(dir: &Path) -> String {
    std::fs::read_to_string(dir.join(VERSION_FILE))
        .ok()
        .map(|text| text.trim().to_owned())
        .filter(|v| !v.is_empty() && v.len() <= 32 && v.chars().all(|c| c.is_ascii_graphic()))
        .unwrap_or_else(|| DEFAULT_VERSION.to_owned())
}

pub(crate) fn bind_address(bind: &str) -> Result<IpAddr, String> {
    bind.parse()
        .map_err(|_| "--bind には IP アドレスを指定してください".to_owned())
}

/// What the `pid` file holds: the process, the version it serves and the address it listens on.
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
    /// The server that runs is the one asked for.
    Keep,
    /// Another version, address or key: stop it and start again.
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

// ---- the lines `--serve` prints ----

/// The line of a started server.
pub fn ready_line(public_key_b64: &str, version: &str) -> String {
    format!("{READY_PREFIX}{public_key_b64} {version}")
}

/// The public key and the version of a line `ready_line` made; `None` for any other line (an error line included).
pub fn parse_ready_line(line: &str) -> Option<(String, String)> {
    let mut words = line.trim().strip_prefix(READY_PREFIX)?.split(' ');
    let (key, version) = (words.next()?, words.next()?);
    (words.next().is_none() && canonical_32(key).is_some() && !version.is_empty())
        .then(|| (key.to_owned(), version.to_owned()))
}

/// The line of a failure, with the reason in one line.
pub fn error_line(reason: &str) -> String {
    let one_line: Vec<&str> = reason.split_whitespace().collect();
    format!("{ERROR_PREFIX}{}", one_line.join(" "))
}

/// The reason of a line `error_line` made; `None` for any other line.
pub fn parse_error_line(line: &str) -> Option<String> {
    line.trim().strip_prefix(ERROR_PREFIX).map(str::to_owned)
}

// ---- the processes ----

#[cfg(unix)]
mod process {
    use std::{path::Path, time::Duration};

    pub fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process exists.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    /// Whether `pid` is a `tsunagiai-mcp` that runs the server, so that a pid the system gave to another program is left alone.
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

    /// Ends the server: SIGTERM, and SIGKILL when it does not go.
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

    /// Starts `exe --serve-run --bind {bind}` as a daemon: a session of its own, and no standard input or output.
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

/// The server that the `pid` file names, when it runs.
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

/// Starts the daemon, and returns when it listens (it writes its `pid` file once it has bound the port).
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

/// `--serve`: makes the keys, pins the app's key, starts the daemon unless one of this version already runs, and gives the line to print.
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

/// `--serve-stop`: ends the server that runs, if one does.
pub fn serve_stop(config: &Path) -> Result<(), String> {
    let dir = remote_dir(config);
    if let Some(running) = running_server(&dir) {
        stop_running(&dir, &running)?;
    }
    Ok(())
}

/// `--serve-run`, the daemon itself: binds, writes the `pid` file and serves until a client sends `stop`.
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
    write_private(&dir, PID_FILE, &pid_line(pid, &version, bind))?;
    serve_with(
        listener,
        Setup {
            config: config.to_owned(),
            secret,
            client_public,
            version,
            plugins: crate::plugins::plugins_dir(),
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

// ---- the arguments of tsunagiai-mcp ----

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

/// The server mode that `args` ask for, or none when the first argument is no `--serve*` flag: a `--serve-stop` that is the value of another flag (`--formation-start x --project --serve-stop`) is no mode. A flag with no value, or `--serve` with no `--bind`, is an error.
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

/// Does what `mode` asks, prints its line and gives the exit code. A line is on standard output, which the app reads from a terminal; the daemon prints nothing (its standard output is gone).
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

    /// Both ends of a handshake with the keys each side holds: the client's static secret and the server key it pins, the server's static secret and the client key it pins.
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

    fn child(name: &str) -> Child {
        Child {
            name: name.to_owned(),
            repo: "repo".to_owned(),
            environment: "pc".to_owned(),
            agent: formation::FormationAgent::Claude,
            launch: None,
        }
    }

    fn write_record(config: &Path, formation: &str, names: &[&str]) {
        let dir = formation::dir(config, formation);
        std::fs::create_dir_all(&dir).unwrap();
        let children: Vec<Child> = names.iter().map(|n| child(n)).collect();
        std::fs::write(
            dir.join(CHILDREN_FILE),
            serde_json::to_string(&json!({"children": children})).unwrap(),
        )
        .unwrap();
    }

    fn names_of(config: &Path, formation: &str) -> Vec<String> {
        formation::read_record(config, formation)
            .unwrap()
            .into_iter()
            .map(|c| c.name)
            .collect()
    }

    // ---- the frame ----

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

    // ---- the handshake ----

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

    // ---- the lines ----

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

    // ---- the arguments and the decisions ----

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
        assert_eq!(mode_of(args(&["--formation", "a"])), Ok(None));
        assert_eq!(mode_of(args(&[])), Ok(None));
        // Only the first argument names a mode: the same words further on are the values of other flags.
        for other in [
            &["--formation-start", "x", "--project", "--serve-stop"][..],
            &["--formation-start", "x", "--project", "--serve-run"],
            &["--formation-start", "x", "--project", "--serve"],
            &["--formation", "a", "--serve", "--bind", "10.0.0.2"],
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

    // ---- the files ----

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

    // ---- the API ----

    /// The plugins' folder of the server's PC in the tests.
    const PC_PLUGINS: &str = "/home/pc/.local/share/tsunagiai/plugins";

    fn call(config: &Path, method: &str, params: Value) -> Reply {
        let request = serde_json::to_vec(&json!({"method": method, "params": params})).unwrap();
        dispatch(config, &Ok(config.join("owner-plugins")), "1.2.3", &request)
    }

    #[test]
    fn version_stop_and_the_unknown_are_answered() {
        let config = temp_dir("api-basic");
        let reply = call(&config, "version", Value::Null);
        assert_eq!(
            reply.body,
            json!({"ok": true, "result": {"version": "1.2.3"}})
        );
        assert!(!reply.stop);
        assert!(call(&config, "stop", Value::Null).stop);
        let unknown = call(&config, "nope", Value::Null);
        assert_eq!(unknown.body["ok"], false);
        assert!(!unknown.stop);
        assert_eq!(
            dispatch(&config, &Err("x".to_owned()), "1", b"not json").body["ok"],
            false
        );
        assert_eq!(
            call(&config, "children.read", json!({"x": 1})).body["ok"],
            false
        );
        assert_eq!(
            call(&config, "children.drop", json!({"formation": "a"})).body["ok"],
            false
        );
    }

    #[test]
    fn the_mark_of_a_question_is_read_and_cleared_by_name_and_time() {
        let config = temp_dir("api-asked");
        let none = call(&config, "asked.read", json!({"formation": "api-work"}));
        assert_eq!(none.body, json!({"ok": true, "result": {"at": null}}));
        formation_ask::mark(&config, "api-work", 7).unwrap();
        let read = call(&config, "asked.read", json!({"formation": "api-work"}));
        assert_eq!(read.body["result"]["at"], 7);
        // A mark of another time stays.
        let other = call(
            &config,
            "asked.clear",
            json!({"formation": "api-work", "at": 6}),
        );
        assert_eq!(other.body["result"]["cleared"], false);
        assert_eq!(formation_ask::read(&config, "api-work"), Some(7));
        let clear = call(
            &config,
            "asked.clear",
            json!({"formation": "api-work", "at": 7}),
        );
        assert_eq!(clear.body["result"]["cleared"], true);
        assert_eq!(formation_ask::read(&config, "api-work"), None);
        // A name that leaves the folder, and arguments that do not fit, are refused.
        assert_eq!(
            call(&config, "asked.read", json!({"formation": "../x"})).body["ok"],
            false
        );
        assert_eq!(
            call(
                &config,
                "asked.clear",
                json!({"formation": "../x", "at": 1})
            )
            .body["ok"],
            false
        );
        assert_eq!(
            call(&config, "asked.clear", json!({"formation": "api-work"})).body["ok"],
            false
        );
        assert_eq!(call(&config, "asked.read", json!({})).body["ok"], false);
        let _ = std::fs::remove_dir_all(&config);
    }

    #[test]
    fn the_messages_of_a_formation_are_read_by_name() {
        let config = temp_dir("api-messages");
        let none = call(&config, "messages.read", json!({"formation": "api-work"}));
        assert_eq!(none.body, json!({"ok": true, "result": {"messages": []}}));
        let message = json!({"from": "api-work", "to": "one", "atMs": 5, "line": "ANSWER x"});
        std::fs::create_dir_all(formation::dir(&config, "api-work")).unwrap();
        std::fs::write(
            formation::dir(&config, "api-work").join(formation_message::FILE),
            format!("{message}\n"),
        )
        .unwrap();
        let read = call(&config, "messages.read", json!({"formation": "api-work"}));
        assert_eq!(read.body["result"]["messages"], json!([message]));
        // A name that leaves the folder, and arguments that do not fit, are refused.
        assert_eq!(
            call(&config, "messages.read", json!({"formation": "../x"})).body["ok"],
            false
        );
        assert_eq!(call(&config, "messages.read", json!({})).body["ok"], false);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_pages_of_a_formation_are_read_by_name_and_a_page_that_is_not_there_is_refused() {
        let config = temp_dir("api-pages");
        write_record(&config, "api-work", &["one"]);
        let none = call(&config, "pages.read", json!({"formation": "api-work"}));
        assert_eq!(none.body, json!({"ok": true, "result": {"pages": []}}));
        let page = json!({"child": "one", "path": "/p.json", "title": "t", "page_kind": "approval", "subject": "design", "at": 5});
        std::fs::write(
            formation::dir(&config, "api-work").join("pages.json"),
            json!({"pages": [page]}).to_string(),
        )
        .unwrap();
        let read = call(&config, "pages.read", json!({"formation": "api-work"}));
        assert_eq!(read.body["result"]["pages"], json!([page]));
        // A name that leaves the folder, and arguments that do not fit, are refused and nothing is read.
        assert_eq!(
            call(&config, "pages.read", json!({"formation": "../x"})).body["ok"],
            false
        );
        assert_eq!(call(&config, "pages.read", json!({})).body["ok"], false);
        assert_eq!(
            call(&config, "page.read", json!({"formation": "api-work"})).body["ok"],
            false
        );
        // A child with no page waiting (its launch is after the page, or it has none) is refused before Orca is asked.
        let missing = call(
            &config,
            "page.read",
            json!({"formation": "api-work", "child": "two"}),
        );
        assert_eq!(missing.body["ok"], false);
        assert!(missing.body["error"].as_str().unwrap().contains("two"));
        let bad = call(
            &config,
            "page.read",
            json!({"formation": "api-work", "child": "../x"}),
        );
        assert_eq!(bad.body["ok"], false);
        // An image of a page is asked for by its place and the offset; with no offset, or for a child with no page waiting, it is refused before Orca is asked.
        let image = |params: Value| call(&config, "image.read", params);
        let place = json!({"formation": "api-work", "child": "two", "root": "deliverables", "path": "a.png"});
        assert_eq!(image(place.clone()).body["ok"], false);
        let mut with_offset = place;
        with_offset["offset"] = json!(0);
        let missing = image(with_offset.clone());
        assert_eq!(missing.body["ok"], false);
        assert!(missing.body["error"].as_str().unwrap().contains("two"));
        with_offset["child"] = json!("../x");
        assert_eq!(image(with_offset).body["ok"], false);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_chunks_of_an_image_are_served_from_the_one_that_the_first_prepared() {
        let place = |n: &str| ("f".to_owned(), "c".to_owned(), "r".to_owned(), n.to_owned());
        let image = |b: u8| {
            Arc::new(formation_image::Prepared {
                mime: "image/png",
                bytes: vec![b],
            })
        };
        let mut served = HeldImages::default();
        assert!(served.get(&place("a")).is_none());
        for n in 0..SERVED_MAX {
            served.put(place(&n.to_string()), image(n as u8));
        }
        // The first chunk of an image read again takes the place of what was held.
        served.put(place("0"), image(9));
        assert_eq!(served.get(&place("0")).unwrap().bytes, [9]);
        assert_eq!(served.0.len(), SERVED_MAX);
        // One more image lets the oldest go.
        served.put(place("new"), image(7));
        assert!(served.get(&place("1")).is_none());
        assert_eq!(served.get(&place("new")).unwrap().bytes, [7]);
        assert_eq!(served.0.len(), SERVED_MAX);
    }

    #[test]
    fn a_chunk_of_another_type_or_size_than_the_first_is_another_file() {
        let mut first = None;
        assert!(same_image(&mut first, "image/png", 100));
        assert!(same_image(&mut first, "image/png", 100));
        assert!(!same_image(&mut first, "image/png", 101));
        assert!(!same_image(&mut first, "image/jpeg", 100));
    }

    #[test]
    fn a_page_read_is_for_the_whole_page_unless_it_asks_for_the_cards_alone() {
        let params: PageParams =
            serde_json::from_value(json!({"formation": "f", "child": "c"})).unwrap();
        assert!(!params.light);
        let params: PageParams =
            serde_json::from_value(json!({"formation": "f", "child": "c", "light": true})).unwrap();
        assert!(params.light);
    }

    #[test]
    fn a_page_is_marked_answered_by_the_time_it_was_recorded_at_and_by_no_other() {
        let config = temp_dir("api-answer");
        write_record(&config, "api-work", &["one"]);
        let page = json!({"child": "one", "path": "/p.json", "title": "t", "page_kind": "approval", "subject": "design", "at": 5});
        std::fs::write(
            formation::dir(&config, "api-work").join("pages.json"),
            json!({"pages": [page]}).to_string(),
        )
        .unwrap();
        let ask = |at: u64| {
            call(
                &config,
                "page.answer",
                json!({"formation": "api-work", "child": "one", "at": at}),
            )
        };
        // A page that was replaced (another time) is refused and the record stays as it was.
        assert_eq!(ask(4).body["ok"], false);
        let pages = call(&config, "pages.read", json!({"formation": "api-work"}));
        assert_eq!(pages.body["result"]["pages"], json!([page]));
        assert_eq!(
            ask(5).body,
            json!({"ok": true, "result": {"answered": true}})
        );
        let pages = call(&config, "pages.read", json!({"formation": "api-work"}));
        assert!(pages.body["result"]["pages"][0]["answered_at"].is_u64());
        // The second answer of the same page is refused.
        assert_eq!(ask(5).body["ok"], false);
        // A name that leaves the folder, and arguments that do not fit, are refused.
        let bad = call(
            &config,
            "page.answer",
            json!({"formation": "../x", "child": "one", "at": 5}),
        );
        assert_eq!(bad.body["ok"], false);
        assert_eq!(
            call(&config, "page.answer", json!({"formation": "api-work"})).body["ok"],
            false
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_records_are_read_by_name_and_a_missing_one_is_none() {
        let config = temp_dir("api-read");
        write_record(&config, "api-work", &["one", "two"]);
        std::fs::create_dir_all(formation::dir(&config, "empty")).unwrap();
        write_record(&config, "broken", &[]);
        std::fs::write(formation::dir(&config, "broken").join(CHILDREN_FILE), "{").unwrap();
        let names = ["api-work", "gone", "empty", "broken"].map(str::to_owned);
        let reply = call(&config, "children.read", json!({"formations": names}));
        let entries: Vec<RemoteChildren> =
            serde_json::from_value(reply.body["result"]["formations"].clone()).unwrap();
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[0].formation, "api-work");
        assert_eq!(entries[0].children, Some(vec![child("one"), child("two")]));
        assert_eq!(entries[1].children, None);
        assert_eq!(entries[1].error, None);
        assert_eq!(entries[2].children, None);
        assert!(entries[3].children.is_none() && entries[3].error.is_some());
        assert!(
            !formation::dir(&config, "gone").exists(),
            "a read makes nothing"
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_name_that_leaves_the_folder_is_refused_and_nothing_outside_is_touched() {
        let config = temp_dir("api-names");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(config.join(CHILDREN_FILE), "outside").unwrap();
        for bad in ["../x", "a/b", "..", ".", "", "A", "a b", "-a"] {
            let read = call(&config, "children.read", json!({"formations": [bad]}));
            assert_eq!(read.body["ok"], false, "{bad:?}");
            let dropped = call(
                &config,
                "children.drop",
                json!({"formation": bad, "names": []}),
            );
            assert_eq!(dropped.body["ok"], false, "{bad:?}");
        }
        write_record(&config, "ok", &["one"]);
        let bad_child = call(
            &config,
            "children.drop",
            json!({"formation": "ok", "names": ["../one"]}),
        );
        assert_eq!(bad_child.body["ok"], false);
        assert_eq!(names_of(&config, "ok"), ["one"]);
        assert_eq!(
            std::fs::read_to_string(config.join(CHILDREN_FILE)).unwrap(),
            "outside"
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_drop_takes_out_only_the_names_and_keeps_the_children_added_since() {
        let config = temp_dir("api-drop");
        write_record(&config, "api-work", &["one", "two", "three"]);
        let reply = call(
            &config,
            "children.drop",
            json!({"formation": "api-work", "names": ["one", "three", "unknown"]}),
        );
        assert_eq!(reply.body, json!({"ok": true, "result": {"removed": 2}}));
        assert_eq!(names_of(&config, "api-work"), ["two"]);
        // The orchestrator adds a child after the app read the record: the drop is made on what is there now.
        write_record(&config, "api-work", &["two", "four"]);
        let reply = call(
            &config,
            "children.drop",
            json!({"formation": "api-work", "names": ["two"]}),
        );
        assert_eq!(reply.body["result"]["removed"], 1);
        assert_eq!(names_of(&config, "api-work"), ["four"]);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_drop_that_changes_nothing_writes_nothing_and_makes_no_folder() {
        let config = temp_dir("api-drop-none");
        write_record(&config, "api-work", &["one"]);
        let path = formation::dir(&config, "api-work").join(CHILDREN_FILE);
        std::fs::write(
            &path,
            r#"{"children":[{"name":"one","repo":"r","environment":"pc"}]}"#,
        )
        .unwrap();
        let before = std::fs::read_to_string(&path).unwrap();
        let reply = call(
            &config,
            "children.drop",
            json!({"formation": "api-work", "names": ["other"]}),
        );
        assert_eq!(reply.body["result"]["removed"], 0);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
        let reply = call(
            &config,
            "children.drop",
            json!({"formation": "gone", "names": ["one"]}),
        );
        assert_eq!(reply.body["result"]["removed"], 0);
        assert!(!formation::dir(&config, "gone").exists());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_drop_does_not_write_over_a_record_it_cannot_read() {
        let config = temp_dir("api-drop-broken");
        write_record(&config, "api-work", &["one"]);
        let path = formation::dir(&config, "api-work").join(CHILDREN_FILE);
        std::fs::write(&path, "{").unwrap();
        let reply = call(
            &config,
            "children.drop",
            json!({"formation": "api-work", "names": ["one"]}),
        );
        assert_eq!(reply.body["ok"], false);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{");
        std::fs::remove_dir_all(&config).unwrap();
    }

    // ---- both ends over a local socket ----

    struct Served {
        config: PathBuf,
        /// The plugins' folder of the server's PC.
        plugins: PathBuf,
        hub: Arc<Hub>,
        port: u16,
        client_secret: [u8; 32],
        server_public: [u8; 32],
        task: tokio::task::JoinHandle<()>,
    }

    async fn served(name: &str) -> Served {
        let config = temp_dir(name);
        std::fs::create_dir_all(&config).unwrap();
        let plugins = config.join("owner-plugins");
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            config: config.clone(),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Ok(plugins.clone()),
        };
        let hub = Hub::new();
        let task = tokio::spawn(serve_with(listener, setup, hub.clone()));
        Served {
            plugins,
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
    async fn the_owners_plugins_are_sent_over_the_socket_in_pieces_and_not_again_when_the_same() {
        let served = served("net-plugins").await;
        let mut client = served.client().await;
        std::fs::create_dir_all(served.plugins.join("old")).unwrap();
        std::fs::write(served.plugins.join("old/stale.md"), "stale").unwrap();
        // A file of more than one piece, a few small ones and an empty one: pieces fill requests up to `PLUGINS_PIECE`.
        let big: Vec<u8> = (0..PLUGINS_PIECE * 2 + 5)
            .map(|i| (i % 253) as u8)
            .collect();
        let mut files = vec![
            ("a/.claude-plugin/plugin.json".to_owned(), b"{}".to_vec()),
            ("a/big.bin".to_owned(), big.clone()),
            ("a/skills/x/SKILL.md".to_owned(), b"skill".to_vec()),
            ("empty".to_owned(), Vec::new()),
        ];
        assert!(client.plugins_send(&files).await.unwrap());
        assert_eq!(
            std::fs::read(served.plugins.join("a/big.bin")).unwrap(),
            big
        );
        assert_eq!(
            std::fs::read_to_string(served.plugins.join("a/skills/x/SKILL.md")).unwrap(),
            "skill"
        );
        assert!(served.plugins.join("empty").is_file());
        assert!(!served.plugins.join("old").exists());
        // The same set is sent nothing, also over another connection; another set replaces the folder.
        assert!(!client.plugins_send(&files).await.unwrap());
        assert!(!served.client().await.plugins_send(&files).await.unwrap());
        files[2].1 = b"changed".to_vec();
        assert!(client.plugins_send(&files).await.unwrap());
        assert_eq!(
            std::fs::read_to_string(served.plugins.join("a/skills/x/SKILL.md")).unwrap(),
            "changed"
        );
        assert!(client.plugins_send(&[]).await.unwrap());
        assert!(!served.plugins.join("a").exists());
        // The connection still answers after all of it.
        assert_eq!(client.version().await.unwrap(), "9.9.9");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn two_sends_of_one_set_at_once_both_succeed_and_leave_nothing_beside() {
        let served = served("net-plugins-twice").await;
        let (mut one, mut two) = (served.client().await, served.client().await);
        let files = vec![
            ("a/big.bin".to_owned(), vec![7u8; PLUGINS_PIECE * 2 + 1]),
            ("b.md".to_owned(), b"b".to_vec()),
        ];
        let (first, second) = tokio::join!(one.plugins_send(&files), two.plugins_send(&files));
        first.unwrap();
        second.unwrap();
        assert_eq!(
            std::fs::read(served.plugins.join("a/big.bin")).unwrap(),
            files[0].1
        );
        let beside: Vec<String> = std::fs::read_dir(&served.config)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".owner-plugins."))
            .collect();
        assert_eq!(beside, Vec::<String>::new());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[test]
    fn a_pc_that_cannot_tell_its_plugins_folder_and_a_bad_request_are_refused() {
        let config = temp_dir("api-plugins");
        let call_with = |plugins: &Result<PathBuf, String>, method: &str, params: Value| {
            let request = serde_json::to_vec(&json!({"method": method, "params": params})).unwrap();
            dispatch(&config, plugins, "1", &request).body
        };
        let none = Err("環境変数 HOME がありません".to_owned());
        let mark = "0".repeat(64);
        let id = "1".repeat(32);
        for method in ["plugins.begin", "plugins.write", "plugins.commit"] {
            let params = if method == "plugins.write" {
                json!({"id": id, "mark": mark, "items": []})
            } else {
                json!({"id": id, "mark": mark, "files": []})
            };
            let body = call_with(&none, method, params);
            assert_eq!(body["ok"], false, "{method}");
            assert!(body["error"].as_str().unwrap().contains("HOME"), "{method}");
            // Parameters that are not the method's are a bad request, whatever the folder is.
            assert_eq!(
                call_with(&none, method, json!({"mark": 1}))["error"],
                "引数が正しくありません",
                "{method}"
            );
        }
        let here = Ok(config.join("plugins"));
        let body = call_with(
            &here,
            "plugins.write",
            json!({"id": id, "mark": mark, "items": [{"path": "a", "offset": 0, "data": "***"}]}),
        );
        assert_eq!(body["error"], "引数が正しくありません");
        let body = call_with(
            &here,
            "plugins.begin",
            json!({"id": id, "mark": "x", "files": []}),
        );
        assert!(body["error"].as_str().unwrap().contains("ハッシュ"));
        assert!(!config.join("plugins").exists());
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn a_file_is_sent_over_the_socket_in_pieces_into_drops_of_the_formation_of_that_pc() {
        let served = served("net-attach").await;
        std::fs::create_dir_all(formation::dir(&served.config, "work")).unwrap();
        let mut client = served.client().await;
        let bytes: Vec<u8> = (0..formation_drops::PIECE * 2 + 9)
            .map(|i| (i % 253) as u8)
            .collect();
        let (path, image) = client.attach_send("work", "big.bin", &bytes).await.unwrap();
        let dir = served.config.join("formations/work/drops");
        assert_eq!(path, dir.join("big.bin").to_str().unwrap());
        assert!(!image);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        // The same name again is a copy; an image is told by its bytes.
        let (copy, _) = client.attach_send("work", "big.bin", b"x").await.unwrap();
        assert_eq!(copy, dir.join("big copy.bin").to_str().unwrap());
        let png = b"\x89PNG\r\n\x1a\n\0";
        let (shot, image) = client.attach_send("work", "shot", png).await.unwrap();
        assert!(image);
        assert_eq!(shot, dir.join("shot.png").to_str().unwrap());
        let staged: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with(".incoming-"))
            .collect();
        assert!(staged.is_empty());
        // A formation of that PC that has no folder, and a bad name, are refused and make nothing.
        assert!(client.attach_send("other", "a.txt", b"x").await.is_err());
        assert!(client.attach_send("../work", "a.txt", b"x").await.is_err());
        assert!(client.attach_send("work", "a/b", b"x").await.is_err());
        assert!(client.attach_send("work", "a.txt", b"").await.is_err());
        assert!(!formation::dir(&served.config, "other").exists());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_file_for_the_leader_of_a_saved_environment_goes_to_its_pc_and_its_path_is_typed() {
        let served = served("net-attach-screen").await;
        std::fs::create_dir_all(formation::dir(&served.config, "work")).unwrap();
        let app = temp_dir("net-attach-app");
        let home = formation::dir(&app, "work");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join("formation.json"),
            r#"{"projects":[{"environment":"studio","repo":"api"}],"orchestratorTerminal":"term_orch"}"#,
        )
        .unwrap();
        let (port, secret, public) = (served.port, served.client_secret, served.server_public);
        let (config, data) = (app.clone(), STANDARD.encode(b"hello"));
        let typed = tokio::task::spawn_blocking(move || {
            let open = async |environment: &str| {
                assert_eq!(environment, "studio");
                Client::connect("127.0.0.1", port, secret, public).await
            };
            formation_drops::attach_for_screen(&config, "work", "notes.txt", &data, &open)
        })
        .await
        .unwrap()
        .unwrap();
        // The file is on the PC, not on this Mac, and the text names the PC's path.
        let path = served.config.join("formations/work/drops/notes.txt");
        assert_eq!(std::fs::read(&path).unwrap(), b"hello");
        assert_eq!(typed.text, format!("'{}' ", path.display()));
        assert!(!formation::dir(&app, "work").join("drops").exists());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
        std::fs::remove_dir_all(&app).unwrap();
    }

    #[test]
    fn a_bad_attach_request_is_refused_and_a_good_one_begins() {
        let config = temp_dir("api-attach");
        std::fs::create_dir_all(formation::dir(&config, "work")).unwrap();
        let call = |method: &str, params: Value| {
            let request = serde_json::to_vec(&json!({"method": method, "params": params})).unwrap();
            dispatch(&config, &Ok(config.join("plugins")), "1", &request).body
        };
        let id = "1".repeat(32);
        for method in ["attach.begin", "attach.write", "attach.commit"] {
            assert_eq!(
                call(method, json!({"formation": "work"}))["error"],
                "引数が正しくありません",
                "{method}"
            );
        }
        let begin = json!({"formation": "work", "id": id, "name": "a.txt", "size": 1});
        assert_eq!(call("attach.begin", begin.clone())["ok"], true);
        let bad_size = json!({"formation": "work", "id": id, "name": "a.txt", "size": -1});
        assert_eq!(
            call("attach.begin", bad_size)["error"],
            "引数が正しくありません"
        );
        let piece = json!({"formation": "work", "id": id, "offset": 1, "data": "eA=="});
        assert_eq!(call("attach.write", piece)["ok"], false);
        let piece = json!({"formation": "work", "id": id, "offset": 0, "data": "eA=="});
        assert_eq!(call("attach.write", piece)["ok"], true);
        let end = json!({"formation": "work", "id": id, "name": "a.txt", "size": 1});
        let done = call("attach.commit", end);
        assert_eq!(done["result"]["image"], false);
        assert!(done["result"]["path"]
            .as_str()
            .unwrap()
            .ends_with("/formations/work/drops/a.txt"));
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_plugins_folder_is_told_and_a_pc_with_no_home_folder_refuses() {
        let config = temp_dir("api-plugins-dir");
        let ask = |plugins: &Result<PathBuf, String>, params: Value| {
            let request =
                serde_json::to_vec(&json!({"method": "plugins.dir", "params": params})).unwrap();
            dispatch(&config, plugins, "1", &request).body
        };
        // The folder is the PC's own, in any case of the parameters.
        let place = Ok(PathBuf::from(PC_PLUGINS));
        assert_eq!(
            ask(&place, Value::Null),
            json!({"ok": true, "result": {"dir": PC_PLUGINS}})
        );
        assert_eq!(ask(&place, json!({"x": 1}))["result"]["dir"], PC_PLUGINS);
        // The folder that this PC works out from its home folder is the one that is told.
        let told = crate::plugins::plugins_dir_in(Some(Path::new("/home/pc")));
        assert_eq!(ask(&told, Value::Null)["result"]["dir"], PC_PLUGINS);
        // No home folder: the reason is the answer.
        let none = crate::plugins::plugins_dir_in(None);
        let body = ask(&none, Value::Null);
        assert_eq!(body["ok"], false);
        assert!(body["error"].as_str().unwrap().contains("HOME"));
    }

    /// Runs `git` in `dir` and answers what it printed.
    fn git_in(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    }

    /// A clone whose branch `feature` was pushed, taken into `main` and deleted on the remote: its upstream is gone from the remote, and all its commits are on the remote.
    fn clone_with_gone_upstream(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let origin = dir.join("origin.git");
        std::fs::create_dir_all(&origin).unwrap();
        git_in(&origin, &["init", "--bare", "--initial-branch=main"]);
        let work = dir.join("work");
        git_in(dir, &["clone", origin.to_str().unwrap(), "work"]);
        git_in(&work, &["checkout", "-b", "feature"]);
        std::fs::write(work.join("a.txt"), "a\n").unwrap();
        git_in(&work, &["add", "."]);
        git_in(&work, &["commit", "-m", "first"]);
        git_in(&work, &["push", "-u", "origin", "feature"]);
        git_in(&work, &["push", "origin", "feature:main"]);
        git_in(&work, &["push", "origin", "--delete", "feature"]);
        git_in(&work, &["fetch", "--prune"]);
        work
    }

    fn listing(path: &Path, is_main: bool) -> Value {
        json!({"worktrees": [{"path": path.to_str().unwrap(), "isMainWorktree": is_main}]})
    }

    fn read_git(path: &Path, ps: Value) -> Result<WorktreeGit, String> {
        worktree_git(path.to_str().unwrap(), &|| Ok(ps.clone()), &formation::git)
    }

    #[test]
    fn the_git_of_a_worktree_whose_upstream_is_gone_is_clean_when_every_commit_is_on_the_remote() {
        let dir = temp_dir("git-gone-upstream");
        let work = clone_with_gone_upstream(&dir);
        // The branch's upstream is gone (Orca's `upstreamStatus` could not tell), and nothing is left to push.
        assert!(git_in(&work, &["status", "-sb"]).contains("gone"));
        // `head` is read for the deletion of the branch: it is the commit that was looked at.
        let clean = WorktreeGit {
            status: String::new(),
            unpushed: String::new(),
            head: Some(git_in(&work, &["rev-parse", "HEAD"]).trim().to_owned()),
        };
        assert_eq!(read_git(&work, listing(&work, false)), Ok(clean));
        // A commit that no remote has.
        std::fs::write(work.join("a.txt"), "b\n").unwrap();
        git_in(&work, &["commit", "-am", "second"]);
        let ahead = read_git(&work, listing(&work, false)).unwrap();
        assert_eq!(ahead.status, "");
        assert_eq!(
            ahead.unpushed.trim(),
            git_in(&work, &["rev-parse", "HEAD"]).trim()
        );
        // A change and an untracked file.
        std::fs::write(work.join("a.txt"), "c\n").unwrap();
        std::fs::write(work.join("new.txt"), "n\n").unwrap();
        let dirty = read_git(&work, listing(&work, false)).unwrap();
        assert_eq!(dirty.status, " M a.txt\n?? new.txt");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_git_of_a_repository_with_no_remote_asks_no_unpushed_commit() {
        let dir = temp_dir("git-no-remote");
        std::fs::create_dir_all(&dir).unwrap();
        git_in(&dir, &["init"]);
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        git_in(&dir, &["add", "."]);
        git_in(&dir, &["commit", "-m", "first"]);
        assert_eq!(
            read_git(&dir, listing(&dir, false)),
            Ok(WorktreeGit {
                status: String::new(),
                unpushed: String::new(),
                // With no remote nothing proves that a commit is on one, so no head is given.
                head: None,
            })
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_git_of_a_worktree_is_read_only_for_a_worktree_that_orca_lists_and_that_is_not_the_main_one(
    ) {
        let never = |_: &[String]| -> Result<String, String> { panic!("git must not run") };
        let ask =
            |path: &str, ps: Result<Value, String>| worktree_git(path, &|| ps.clone(), &never);
        let listed = json!({"worktrees": [
            {"path": "/w/a", "isMainWorktree": false},
            {"path": "/w/main", "isMainWorktree": true},
        ]});
        // A path that is not absolute, or holds a control character, or is too long.
        for path in [
            "w/a",
            "",
            "/w/a\n",
            "/w/a\u{0}",
            &format!("/{}", "a".repeat(crate::orca_files::MAX_PATH)),
        ] {
            assert!(ask(path, Ok(listed.clone())).is_err(), "{path:?}");
        }
        // Not in the list (a path that merely resembles one), the repository's own folder, and a list that could not be read.
        for path in ["/w/b", "/w/a/", "/w/a/../a", "/w/main"] {
            let err = ask(path, Ok(listed.clone())).unwrap_err();
            assert!(err.contains("一覧になく"), "{path}: {err}");
        }
        assert_eq!(
            ask("/w/a", Err("orca が答えません".into())),
            Err("orca が答えません".into())
        );
    }

    #[test]
    fn the_git_of_a_worktree_is_cut_to_the_first_lines_that_close_refusal_quotes() {
        let many = (0..100)
            .map(|n| format!("?? file-{n}.txt\n"))
            .collect::<String>();
        let run = move |args: &[String]| -> Result<String, String> {
            Ok(if args[2] == "status" {
                many.clone()
            } else {
                String::new()
            })
        };
        let ps = json!({"worktrees": [{"path": "/w/a"}]});
        let git = worktree_git("/w/a", &|| Ok(ps.clone()), &run).unwrap();
        assert_eq!(git.status.lines().count(), 20);
        assert!(git.status.starts_with("?? file-0.txt\n"));
        assert!(git.unpushed.is_empty());
    }

    #[test]
    fn the_answer_of_worktree_git_is_read_only_when_it_is_of_the_form() {
        let git = WorktreeGit {
            status: " M a\n".into(),
            unpushed: String::new(),
            head: None,
        };
        assert_eq!(checked_git(&json!(git)), Ok(git.clone()));
        // A server of before `head` says none, and `null` says none too.
        assert_eq!(
            checked_git(&json!({"status": " M a\n", "unpushed": ""})),
            Ok(git.clone())
        );
        assert_eq!(
            checked_git(&json!({"status": " M a\n", "unpushed": "", "head": null})),
            Ok(git)
        );
        let head = "0123456789abcdef0123456789abcdef01234567";
        let told = checked_git(&json!({"status": "", "unpushed": "", "head": head})).unwrap();
        assert_eq!(told.head.as_deref(), Some(head));
        assert_eq!(json!(told)["head"], head);
        for bad in [
            json!(1),
            json!(""),
            json!("abc"),
            json!("-n"),
            json!([head]),
        ] {
            assert!(
                checked_git(&json!({"status": "", "unpushed": "", "head": bad})).is_err(),
                "{bad}"
            );
        }
        let big = "x".repeat(MAX_GIT_TEXT + 1);
        let fit = "x".repeat(MAX_GIT_TEXT);
        assert!(checked_git(&json!({"status": fit, "unpushed": ""})).is_ok());
        for broken in [
            json!(null),
            json!([]),
            json!({}),
            json!({"status": ""}),
            json!({"unpushed": ""}),
            json!({"status": "", "unpushed": null}),
            json!({"status": [], "unpushed": ""}),
            json!({"status": 0, "unpushed": ""}),
            json!({"status": "", "unpushed": big}),
            json!({"status": big, "unpushed": ""}),
        ] {
            assert!(checked_git(&broken).is_err(), "{broken}");
        }
    }

    #[test]
    fn worktree_git_is_a_method_whose_bad_path_and_bad_arguments_are_refused_before_anything_runs()
    {
        let config = temp_dir("api-worktree-git");
        for params in [json!({"path": "relative/a"}), json!({"path": "/w/a\n"})] {
            let reply = call(&config, "worktree.git", params);
            assert_eq!(reply.body["ok"], false);
            assert_ne!(reply.body["error"], UNKNOWN_METHOD);
        }
        for params in [Value::Null, json!({}), json!({"path": 1})] {
            let reply = call(&config, "worktree.git", params);
            assert_eq!(
                reply.body,
                json!({"ok": false, "error": "引数が正しくありません"})
            );
        }
    }

    #[tokio::test]
    async fn a_refusal_of_worktree_git_over_the_socket_is_an_error_and_not_a_server_that_lacks_it()
    {
        let served = served("net-worktree-git").await;
        let mut client = served.client().await;
        let err = client.worktree_git("relative/a").await.unwrap_err();
        assert!(err.contains("worktree の場所が正しくありません"), "{err}");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn the_plugins_folder_is_read_over_the_socket() {
        let served = served("net-plugins-dir").await;
        let mut client = served.client().await;
        assert_eq!(
            client.plugins_dir().await.unwrap(),
            served.plugins.to_str().unwrap()
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn the_messages_of_a_formation_are_read_over_the_socket() {
        let served = served("net-messages").await;
        let mut client = served.client().await;
        assert_eq!(client.messages_read("api-work").await.unwrap(), []);
        let message = formation_message::FormationMessage {
            from: "one".to_owned(),
            to: "api-work".to_owned(),
            at_ms: 7,
            line: "DONE x: y".to_owned(),
        };
        formation_message::append(&served.config, "api-work", &message).unwrap();
        assert_eq!(client.messages_read("api-work").await.unwrap(), [message]);
        assert!(client.messages_read("../x").await.is_err());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn the_mark_of_a_question_is_read_and_cleared_over_the_socket() {
        let served = served("net-asked").await;
        let mut client = served.client().await;
        assert_eq!(client.asked_read("api-work").await.unwrap(), None);
        formation_ask::mark(&served.config, "api-work", 7).unwrap();
        assert_eq!(client.asked_read("api-work").await.unwrap(), Some(7));
        assert!(!client.asked_clear("api-work", 6).await.unwrap());
        assert!(client.asked_clear("api-work", 7).await.unwrap());
        assert_eq!(client.asked_read("api-work").await.unwrap(), None);
        assert!(client.asked_read("../x").await.is_err());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn the_pages_and_the_page_of_a_child_are_read_over_the_socket() {
        let served = served("net-pages").await;
        write_record(&served.config, "api-work", &["one"]);
        let mut client = served.client().await;
        assert_eq!(client.pages_read("api-work").await.unwrap(), []);
        let page = json!({"child": "one", "path": "/p.json", "title": "t", "page_kind": "approval", "subject": "design", "at": 5});
        std::fs::write(
            formation::dir(&served.config, "api-work").join("pages.json"),
            json!({"pages": [page]}).to_string(),
        )
        .unwrap();
        let pages = client.pages_read("api-work").await.unwrap();
        assert_eq!((pages[0].child.as_str(), pages[0].at), ("one", 5));
        assert!(client.pages_read("../x").await.is_err());
        // The page of a child whose record has no launch is refused with the reason, before Orca is asked.
        let error = client.page_read("api-work", "one").await.unwrap_err();
        assert!(error.contains("one"), "{error}");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn a_page_is_marked_answered_over_the_socket_and_a_replaced_one_is_refused() {
        let served = served("net-answer").await;
        write_record(&served.config, "api-work", &["one"]);
        let page = json!({"child": "one", "path": "/p.json", "title": "t", "page_kind": "approval", "subject": "design", "at": 5});
        std::fs::write(
            formation::dir(&served.config, "api-work").join("pages.json"),
            json!({"pages": [page]}).to_string(),
        )
        .unwrap();
        let mut client = served.client().await;
        assert!(client.page_answered("api-work", "one", 4).await.is_err());
        client.page_answered("api-work", "one", 5).await.unwrap();
        let pages = client.pages_read("api-work").await.unwrap();
        assert!(pages[0].answered_at.is_some());
        assert!(client.page_answered("api-work", "one", 5).await.is_err());
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    #[tokio::test]
    async fn the_right_key_reads_drops_and_stops() {
        let served = served("net-ok").await;
        write_record(&served.config, "api-work", &["one", "two"]);
        let mut client = served.client().await;
        assert_eq!(client.version().await.unwrap(), "9.9.9");
        let read = client
            .children_read(&["api-work".to_owned(), "gone".to_owned()])
            .await
            .unwrap();
        assert_eq!(read[0].children, Some(vec![child("one"), child("two")]));
        assert_eq!(read[1].children, None);
        assert_eq!(
            client
                .children_drop("api-work", &["one".to_owned()])
                .await
                .unwrap(),
            1
        );
        assert!(client.children_drop("../x", &[]).await.is_err());
        let read = client
            .children_read(&["api-work".to_owned()])
            .await
            .unwrap();
        assert_eq!(read[0].children, Some(vec![child("two")]));
        // A second connection works while the first is open, and the first still does.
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
        write_record(&served.config, "api-work", &["one"]);
        let mut stranger = Client::connect("127.0.0.1", served.port, [3; 32], served.server_public)
            .await
            .unwrap();
        assert!(stranger.version().await.is_err());
        assert!(stranger
            .children_read(&["api-work".to_owned()])
            .await
            .is_err());
        // The server is still there for the right key.
        assert_eq!(served.client().await.version().await.unwrap(), "9.9.9");
        assert_eq!(names_of(&served.config, "api-work"), ["one"]);
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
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

    /// A raw socket that did the handshake with the right keys, so that frames can be sent as the test likes.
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
            config: temp_dir("net-deadline"),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Err("プラグインのフォルダがありません".to_owned()),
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

    #[tokio::test]
    async fn an_answer_that_is_too_big_is_an_error() {
        let served = served("net-big").await;
        let mut client = served.client().await;
        // Each record is about 100 bytes: 200 formations of 600 children each do not fit one frame.
        let names: Vec<String> = (0..600)
            .map(|i| format!("child-{i}-{}", "x".repeat(20)))
            .collect();
        let children: Vec<Child> = names.iter().map(|n| child(n)).collect();
        let formations: Vec<String> = (0..200).map(|i| format!("f{i}")).collect();
        for formation in &formations {
            let dir = formation::dir(&served.config, formation);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join(CHILDREN_FILE),
                serde_json::to_string(&json!({"children": children})).unwrap(),
            )
            .unwrap();
        }
        let error = client.children_read(&formations).await.unwrap_err();
        assert_eq!(error, "答えが大きすぎます");
        assert_eq!(
            client.version().await.unwrap(),
            "9.9.9",
            "the connection goes on"
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    // ---- the pushes ----

    fn request(method: &str) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params: json!({"path": "a.html"}),
        }
    }

    /// A handler that keeps what it is given and answers with `refuse` (a refusal) or Ok.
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
        // Nobody is connected yet.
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
        // The connection stays: a push after some heartbeats arrives too.
        tokio::time::sleep(HEARTBEAT * 3).await;
        served.hub.push(request("late")).await.unwrap();
        assert_eq!(seen.lock().unwrap().len(), 3);
        // The server still answers the calls of other connections.
        assert_eq!(served.client().await.version().await.unwrap(), "9.9.9");
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    /// A handler that answers every request with `result`.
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
        // A value that is too big is a refusal, and the connection goes on.
        let big = answering(json!("x".repeat(MAX_RESULT)));
        let _bigger = subscribed(&served, big).await;
        assert_eq!(
            served.hub.push(request("lsp.settings")).await,
            Err("答えが大きすぎます".to_owned())
        );
        served.task.abort();
        std::fs::remove_dir_all(&served.config).unwrap();
    }

    /// A handler that answers every request with `result` after `pause`.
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
        // The longest run of the app fits in the wait for its answer (the one of production, not the short one of the tests), and that in the wait in all.
        let run = crate::database::query::RUN_LIMIT;
        assert!(DB_QUERY_ACK > run);
        assert!(DB_QUERY_WAIT > DB_QUERY_ACK);
        // `plugins.apply` waits long enough for the Mac app to apply and sync the plugins folder back (`PLUGINS_SEND_WAIT`).
        let apply = waits(&request(crate::plugins::APPLY_PUSH_METHOD));
        assert!(apply.ack > other.ack && apply.whole > other.whole);
        assert!(apply.whole > apply.ack);
        assert!(PLUGINS_APPLY_ACK > crate::formation_remote::PLUGINS_SEND_WAIT);
        assert!(PLUGINS_APPLY_WAIT > PLUGINS_APPLY_ACK);
        // `mcp.auth_browser` waits long enough for the owner to complete browser OAuth (`mcp_auth::AUTH_TIMEOUT`).
        let auth = waits(&request(crate::mcp_auth::PUSH_METHOD));
        assert!(auth.ack > other.ack && auth.whole > other.whole);
        assert!(auth.whole > auth.ack);
        assert!(MCP_AUTH_ACK > crate::mcp_auth::AUTH_TIMEOUT);
        assert!(MCP_AUTH_WAIT > MCP_AUTH_ACK);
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
        // The app answers after more than the other pushes wait for.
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
        // A refusal is the answer to one request and the connection goes on.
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
        // A client that holds another static key is not answered, so it cannot subscribe.
        let stranger = Client::connect("127.0.0.1", served.port, [3; 32], served.server_public)
            .await
            .unwrap();
        assert!(stranger.subscribe().await.is_err());
        // A server that does not hold the pinned key is not believed either.
        let (_, other_public) = pair(5);
        let believed =
            Client::connect("127.0.0.1", served.port, served.client_secret, other_public)
                .await
                .unwrap();
        assert!(believed.subscribe().await.is_err());
        // Neither displaced the app: its connection still takes the pushes.
        served.hub.push(request("preview.open")).await.unwrap();
        assert_eq!(seen.lock().unwrap().len(), 1);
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
        // The daemon's frames while there is nothing to push are heartbeats.
        let frame = next_binary(&mut socket).await.unwrap();
        let beat: Value = serde_json::from_slice(&channel.open(&frame).unwrap()).unwrap();
        assert_eq!(beat, json!({"heartbeat": true}));
        // A push that is not answered ends the connection and fails.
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
        // The connection is gone, so nobody is connected.
        assert_eq!(
            served.hub.push(request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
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
        // No app is connected.
        assert_eq!(
            push_to_daemon_result(&config, &request("preview.open")).await,
            Err(NOT_CONNECTED.to_owned())
        );
        // The app subscribes on a server that shares the hub.
        let (client_secret, client_public) = pair(1);
        let (server_secret, server_public) = pair(2);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            config: config.clone(),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Err("プラグインのフォルダがありません".to_owned()),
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
        // The value the app's handler gives back comes through the socket of the daemon.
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
        // Something that is not a request is refused, and nothing reaches the app.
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
        // A file left where the socket goes is replaced, and a daemon that has gone leaves nothing to push to.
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
            config: config.clone(),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Err("プラグインのフォルダがありません".to_owned()),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();

        // ai_usage.read and ai_usage.launchd_status succeed over the encrypted channel.
        let usage = client.ai_usage_read().await.unwrap();
        let expected_usage = crate::ai_usage::read_ai_usage().unwrap();
        assert_eq!(usage, expected_usage);

        let status = client.ai_usage_launchd_status().await.unwrap();
        let expected_status = crate::ai_usage::launchd_status().unwrap();
        assert_eq!(status, expected_status);

        // ai_usage.launchd_set rejects invalid params without touching launchd.
        let plugins_err = Err("no plugins".to_owned());
        for bad in [
            json!({"method": "ai_usage.launchd_set"}),
            json!({"method": "ai_usage.launchd_set", "params": {}}),
            json!({"method": "ai_usage.launchd_set", "params": {"enabled": "true"}}),
            json!({"method": "ai_usage.launchd_set", "params": {"enabled": 1}}),
        ] {
            let reply = dispatch(
                &config,
                &plugins_err,
                "9.9.9",
                &serde_json::to_vec(&bad).unwrap(),
            );
            assert_eq!(reply.body["ok"], false, "{bad}");
            assert_eq!(reply.body["error"], "引数が正しくありません", "{bad}");
        }

        client.stop().await.unwrap();
        server.await.unwrap();
        std::fs::remove_dir_all(&config).unwrap();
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
    fn read_html_file_enforces_regular_html_symlink_and_size_limit() {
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
            read_html_file(page.to_str().unwrap()),
            Ok(b"<!doctype html><h1>ok</h1>".to_vec())
        );
        assert_eq!(
            read_html_file(alias.to_str().unwrap()),
            Ok(b"<!doctype html><h1>ok</h1>".to_vec())
        );
        // Symlink to non-HTML, directory named .html, symlink to directory, missing file, and oversized file are refused without leaking paths.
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
            let err = read_html_file(path).unwrap_err();
            assert_eq!(err, expected, "{path}");
            assert!(!err.contains(path), "error must not leak path: {err}");
        }
        let err = read_html_file(huge.to_str().unwrap()).unwrap_err();
        assert_eq!(err, html_too_large());
        assert!(!err.contains(huge.to_str().unwrap()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn map_html_read_error_prompts_update_on_unknown_method() {
        assert_eq!(
            map_html_read_error(UNKNOWN_METHOD.to_owned()),
            UPDATE_MCP_FOR_HTML
        );
        assert_eq!(
            map_html_read_error("ファイルが見つかりません".to_owned()),
            "ファイルが見つかりません"
        );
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
            config: dir.clone(),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Err("no plugins".to_owned()),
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

    #[test]
    fn dpage_read_refuses_bad_params_and_outside_paths_and_dpage_answer_does_not_exist() {
        let config = temp_dir("dpage-dispatch");
        std::fs::create_dir_all(&config).unwrap();

        // Missing params.
        assert_eq!(
            call(&config, "dpage.read", json!({"worktree": "/tmp/wt"})).body["ok"],
            false
        );
        // Relative worktree or file.
        assert_eq!(
            call(
                &config,
                "dpage.read",
                json!({"worktree": "relative/wt", "file": "/tmp/wt/page.json"})
            )
            .body["ok"],
            false
        );
        assert_eq!(
            call(
                &config,
                "dpage.read",
                json!({"worktree": "/tmp/wt", "file": "page.json"})
            )
            .body["ok"],
            false
        );
        // `..` traversal in file or worktree.
        assert_eq!(
            call(
                &config,
                "dpage.read",
                json!({"worktree": "/tmp/wt", "file": "/tmp/wt/../secret.json"})
            )
            .body["ok"],
            false
        );
        assert_eq!(
            call(
                &config,
                "dpage.read",
                json!({"worktree": "/tmp/../wt", "file": "/tmp/wt/page.json"})
            )
            .body["ok"],
            false
        );
        // `dpage.answer` must not exist (answered_at is recorded only on the app).
        let answer_reply = call(&config, "dpage.answer", json!({"id": "page-1"}));
        assert_eq!(answer_reply.body["ok"], false);
        assert_eq!(answer_reply.body["error"], UNKNOWN_METHOD);

        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn dpage_read_rpc_refuses_traversal_over_encrypted_channel() {
        let dir = temp_dir("dpage-rpc");
        std::fs::create_dir_all(&dir).unwrap();

        let (client_secret, client_public) = pair(31);
        let (server_secret, server_public) = pair(32);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let setup = Setup {
            config: dir.clone(),
            secret: server_secret,
            client_public,
            version: "9.9.9".to_owned(),
            plugins: Err("no plugins".to_owned()),
        };
        let server = tokio::spawn(serve(listener, setup));
        let mut client = Client::connect("127.0.0.1", port, client_secret, server_public)
            .await
            .unwrap();

        let err = client
            .dpage_read("/tmp/wt", "/tmp/wt/../etc/passwd", false)
            .await
            .unwrap_err();
        assert!(err.contains(".."), "unexpected err: {err}");

        let img_err = client
            .dpage_image("/tmp/wt", "/tmp/wt/../page.json", "repo", "a.png")
            .await
            .unwrap_err();
        assert!(img_err.contains(".."), "unexpected err: {img_err}");

        client.stop().await.unwrap();
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
