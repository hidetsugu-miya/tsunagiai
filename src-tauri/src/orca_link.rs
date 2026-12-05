//! The connection to the Orca of a target: this machine's runtime over its unix socket, or a paired server over an end-to-end encrypted WebSocket (A-8, A-10, A-12, A-18 and the hand-over of A-9 call Orca through it). Nothing is written to a file here; the WebSocket of a saved environment waits in memory for up to 30 seconds for the next command (#2007).
//! What is read from Orca's files: `orca-runtime.json` (this machine) and `orca-environments.json` (a paired server), at each connect and never written.
//! A token, a key or an auth frame is in no log line, no error text and no `Debug` output (the types that hold one derive none).

use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, OnceLock},
    time::Duration,
};

use futures_util::{
    stream::{SplitSink, SplitStream},
    FutureExt, SinkExt, StreamExt,
};
use serde_json::{json, Value};
use tokio::time::{timeout, Instant};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

use crate::{
    orca::text_of,
    orca_e2ee::{AuthReply, Channel as Sealed, Handshake},
};

/// From the socket's open to the answer to the auth frame (`PAIRED_E2EE_HANDSHAKE_DEADLINE_MS` of Orca).
const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);
/// The server pings every 15 seconds; no frame at all for this long is a dead connection.
const SILENCE_LIMIT: Duration = Duration::from_secs(60);
/// One request over an open connection.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How long the link of a saved environment waits unused for the next command (#2007).
const IDLE_LIMIT: Duration = Duration::from_secs(30);
/// The most links of one saved environment that wait unused.
const IDLE_PER_ENVIRONMENT: usize = 4;
/// A call over the unix socket.
const UNIX_TIMEOUT: Duration = Duration::from_secs(15);
/// The size of one WebSocket message, and of one reply line of the unix socket.
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const ENVIRONMENTS_FILE: &str = "orca-environments.json";
pub(crate) const RUNTIME_FILE: &str = "orca-runtime.json";

/// How long to wait before connecting again after the `attempt`th failure in a row (counting from 0).
pub(crate) fn backoff(attempt: usize) -> Duration {
    Duration::from_secs([1, 2, 5, 10, 30][attempt.min(4)])
}

// ---- the pairing ----

/// How to reach Orca. Each holds a secret, so none derives `Debug`.
enum Pairing {
    Unix {
        endpoint: String,
        token: String,
    },
    WebSocket {
        url: String,
        device_token: String,
        public_key_b64: String,
    },
}

pub(crate) fn orca_dir() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("orca"))
}

/// This machine: the unix transport of `orca-runtime.json`.
fn runtime_pairing(doc: &Value) -> Result<Pairing, String> {
    let token = text_of(doc, "authToken");
    let endpoint = doc["transports"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["kind"] == "unix")
        .and_then(|t| text_of(t, "endpoint"));
    match (token, endpoint) {
        (Some(token), Some(endpoint)) if Path::new(endpoint).is_absolute() => Ok(Pairing::Unix {
            endpoint: endpoint.to_owned(),
            token: token.to_owned(),
        }),
        _ => Err("Orca の接続情報（orca-runtime.json）を読めません".into()),
    }
}

/// A saved environment, chosen by its name (an unnamed one by its id), with its preferred endpoint, else the first WebSocket one.
fn environment_pairing(doc: &Value, environment: &str) -> Result<Pairing, String> {
    let entry = doc["environments"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|e| {
            e.is_object()
                && text_of(e, "name")
                    .or_else(|| text_of(e, "id"))
                    .is_some_and(|label| label == environment)
        })
        .ok_or("接続先の登録（ペアリング）が見つかりません")?;
    let endpoints: &[Value] = entry["endpoints"].as_array().map_or(&[], Vec::as_slice);
    let endpoint = text_of(entry, "preferredEndpointId")
        .and_then(|id| endpoints.iter().find(|e| e["id"] == id))
        .or_else(|| endpoints.iter().find(|e| e["kind"] == "websocket"))
        .ok_or("接続先の登録に WebSocket のエンドポイントがありません")?;
    let url = text_of(endpoint, "endpoint").unwrap_or_default();
    // The frames are end-to-end encrypted, but TLS is not built in: only `ws://` is reached.
    if !url
        .get(..5)
        .is_some_and(|p| p.eq_ignore_ascii_case("ws://"))
    {
        return Err("ws:// 以外の接続先にはつなげません".into());
    }
    match (
        text_of(endpoint, "deviceToken"),
        text_of(endpoint, "publicKeyB64"),
    ) {
        (Some(device_token), Some(public_key_b64)) => Ok(Pairing::WebSocket {
            url: url.to_owned(),
            device_token: device_token.to_owned(),
            public_key_b64: public_key_b64.to_owned(),
        }),
        _ => Err("接続先の登録にトークンまたは鍵がありません".into()),
    }
}

pub(crate) fn read_json(path: &Path, missing: &str) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|_| missing.to_owned())?;
    serde_json::from_str(&text).map_err(|_| format!("{} を読めません", path.display()))
}

/// The pairing of the target, read from Orca's files now.
fn load_pairing(environment: Option<&str>) -> Result<Pairing, String> {
    let dir = orca_dir().ok_or("設定フォルダが見つかりません")?;
    match environment {
        Some(name) => environment_pairing(
            &read_json(
                &dir.join(ENVIRONMENTS_FILE),
                "接続先の登録（orca-environments.json）が見つかりません",
            )?,
            name,
        ),
        None => runtime_pairing(&read_json(
            &dir.join(RUNTIME_FILE),
            "Orca が起動していません（orca-runtime.json がありません）",
        )?),
    }
}

/// The host of the endpoint that `environment_pairing` chooses for a saved environment: what the PC of that environment is reached at, and what the server of A-33 listens on (`formation_remote`). The name of the host is as Orca stores it, so it may be a name and not an address.
fn host_of_environment(doc: &Value, environment: &str) -> Result<String, String> {
    match environment_pairing(doc, environment)? {
        Pairing::WebSocket { url, .. } => host_of_url(&url),
        Pairing::Unix { .. } => Err("接続先の登録に WebSocket のエンドポイントがありません".into()),
    }
}

/// The host of a `ws://` URL, with no brackets round an IPv6 address, and no port, user or path.
fn host_of_url(url: &str) -> Result<String, String> {
    let bad = || format!("接続先の URL のホストを読めません: {url}");
    let rest = url.get(5..).ok_or_else(bad)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    let host = match host_port.strip_prefix('[') {
        Some(inner) => inner.split_once(']').ok_or_else(bad)?.0,
        None => host_port.split(':').next().unwrap_or_default(),
    };
    if host.is_empty() {
        return Err(bad());
    }
    Ok(host.to_owned())
}

/// The names of the saved environments of `orca-environments.json`, by the label that `environment_pairing` matches (a name, else an id), once each and in the order of the file. A string entry has no pairing and is left out.
pub(crate) fn environment_labels(doc: &Value) -> Vec<String> {
    let mut labels: Vec<String> = Vec::new();
    for entry in doc["environments"].as_array().into_iter().flatten() {
        let label = text_of(entry, "name").or_else(|| text_of(entry, "id"));
        if let Some(label) = label.filter(|l| entry.is_object() && !labels.iter().any(|x| x == l)) {
            labels.push(label.to_owned());
        }
    }
    labels
}

/// The saved environments, read from Orca's file now: none when the file is not there (this Mac has none paired).
pub(crate) fn environment_names() -> Result<Vec<String>, String> {
    let path = orca_dir()
        .ok_or("設定フォルダが見つかりません")?
        .join(ENVIRONMENTS_FILE);
    if !path.exists() {
        return Ok(Vec::new());
    }
    read_json(
        &path,
        "接続先の登録（orca-environments.json）が見つかりません",
    )
    .map(|doc| environment_labels(&doc))
}

/// The host of the saved environment `environment`, read from Orca's file now.
pub fn environment_host(environment: &str) -> Result<String, String> {
    let dir = orca_dir().ok_or("設定フォルダが見つかりません")?;
    host_of_environment(
        &read_json(
            &dir.join(ENVIRONMENTS_FILE),
            "接続先の登録（orca-environments.json）が見つかりません",
        )?,
        environment,
    )
}

// ---- the connection ----

pub(crate) enum LinkError {
    /// The connection or a frame failed: the session reconnects.
    Broken(String),
    /// Orca answered `ok: false`: the text to show (the code), and the message of Orca, which is only looked at (A-10 tells a missing file by it) and never shown.
    Remote(String, String),
}

fn broken(message: &str) -> LinkError {
    LinkError::Broken(message.to_owned())
}

/// How many characters of the message of an error Orca sent are held (`LinkError::Remote`, `CallError::detail`). A refusal of `worktree.create` names a branch and a path, so 200 cut it before its reason.
const MESSAGE_LIMIT: usize = 1000;

/// The `result` of `{id, ok, result, error: {code}}`. The code is shown, never the message: it is the text of another program.
pub(crate) fn result_of(response: &Value) -> Result<Value, LinkError> {
    match response["ok"] {
        Value::Bool(true) => Ok(response["result"].clone()),
        Value::Bool(false) => {
            let code: String = response["error"]["code"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
                .take(64)
                .collect();
            let message: String = response["error"]["message"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(MESSAGE_LIMIT)
                .collect();
            Err(LinkError::Remote(
                if code.is_empty() {
                    "Orca がエラーを返しました".into()
                } else {
                    format!("Orca がエラーを返しました（{code}）")
                },
                message,
            ))
        }
        _ => Err(broken("Orca の応答を読めません")),
    }
}

fn is_keepalive(value: &Value) -> bool {
    value["_keepalive"] == true
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

/// A paired server: a WebSocket whose frames are sealed. Answers are matched by `id`; a streamed answer carries its subscription's.
pub(crate) struct WsLink {
    write: SplitSink<Socket, Message>,
    read: SplitStream<Socket>,
    sealed: Sealed,
    device_token: String,
    next_id: u64,
    last_frame: Instant,
    /// Answers of other requests that arrived while one was waited for.
    queued: VecDeque<Value>,
}

/// What one WebSocket message was.
enum Frame {
    /// A ping, pong, binary payload or keepalive: only a sign of life.
    Idle,
    Json(Value),
}

impl WsLink {
    /// Connects and authenticates within the handshake deadline.
    pub(crate) async fn connect(
        url: &str,
        device_token: &str,
        public_key_b64: &str,
    ) -> Result<Self, String> {
        let handshake = Handshake::new(public_key_b64).map_err(str::to_owned)?;
        timeout(HANDSHAKE_DEADLINE, async {
            let config = WebSocketConfig::default()
                .max_message_size(Some(MAX_MESSAGE))
                .max_frame_size(Some(MAX_MESSAGE));
            let (socket, _) = connect_async_with_config(url, Some(config), false)
                .await
                .map_err(|_| "接続先に接続できません")?;
            let (mut write, mut read) = socket.split();
            write
                .send(Message::text(handshake.hello_text()))
                .await
                .map_err(|_| "接続先に送れません")?;
            let ready = Self::next_text(&mut read).await?;
            let mut sealed = handshake.accept_ready(&ready).map_err(str::to_owned)?;
            write
                .send(Message::text(sealed.auth_frame(device_token)))
                .await
                .map_err(|_| "接続先に送れません")?;
            let reply = Self::next_text(&mut read).await?;
            let reply = sealed.open_text(&reply).ok_or("接続先の応答を開けません")?;
            if sealed.auth_reply(&reply) != AuthReply::Authenticated {
                return Err(
                    "接続先に認証されませんでした（登録したトークンを確認してください）".to_owned(),
                );
            }
            Ok(Self {
                write,
                read,
                sealed,
                device_token: device_token.to_owned(),
                next_id: 1,
                last_frame: Instant::now(),
                queued: VecDeque::new(),
            })
        })
        .await
        .map_err(|_| "接続先が時間内に応答しませんでした".to_owned())?
        .map_err(|e: String| e)
    }

    /// The next text message of the socket before the sealing starts (control messages are skipped).
    async fn next_text(read: &mut SplitStream<Socket>) -> Result<String, String> {
        loop {
            match read.next().await {
                Some(Ok(Message::Text(text))) => return Ok(text.as_str().to_owned()),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => return Err("接続先が接続を閉じました".into()),
            }
        }
    }

    pub(crate) fn silence_deadline(&self) -> Instant {
        self.last_frame + SILENCE_LIMIT
    }

    /// Sends `method` as the sealed request `{id, deviceToken, method, params}` and gives its id.
    pub(crate) async fn send_request(
        &mut self,
        method: &str,
        params: Value,
    ) -> Result<String, LinkError> {
        let id = format!("c{}", self.next_id);
        self.next_id += 1;
        let text = json!({
            "id": id, "deviceToken": self.device_token, "method": method, "params": params,
        })
        .to_string();
        let frame = self.sealed.seal_text(&text);
        self.write
            .send(Message::text(frame))
            .await
            .map_err(|_| broken("接続先に送れません"))?;
        Ok(id)
    }

    /// One message of the socket, opened. Anything that does not open ends the connection.
    async fn read_frame(&mut self) -> Result<Frame, String> {
        let message = self
            .read
            .next()
            .await
            .ok_or("接続先が接続を閉じました")?
            .map_err(|_| "接続先との通信が途切れました")?;
        self.last_frame = Instant::now();
        match message {
            Message::Text(text) => {
                let plaintext = self
                    .sealed
                    .open_text(text.as_str())
                    .ok_or("接続先の応答を開けません")?;
                let value: Value = serde_json::from_str(&plaintext)
                    .map_err(|_| "接続先の応答を読めません".to_owned())?;
                Ok(if is_keepalive(&value) {
                    Frame::Idle
                } else {
                    Frame::Json(value)
                })
            }
            Message::Binary(bytes) => {
                // The payload is of no use, but opening it moves the counter both kinds share.
                self.sealed
                    .open_binary(&bytes)
                    .ok_or("接続先の応答を開けません")?;
                Ok(Frame::Idle)
            }
            Message::Close(_) => Err("接続先が接続を閉じました".into()),
            _ => Ok(Frame::Idle),
        }
    }

    /// The next answer: one queued, else one read. `None` is a message that carries none.
    pub(crate) async fn next_response(&mut self) -> Result<Option<Value>, String> {
        if let Some(value) = self.queued.pop_front() {
            return Ok(Some(value));
        }
        Ok(match self.read_frame().await? {
            Frame::Json(value) => Some(value),
            Frame::Idle => None,
        })
    }

    /// Whether the socket shows no close and no error when it is looked at without waiting (the frames that are there are read: signs of life and answers nobody waits for). The server's end may have gone while the link was unused.
    fn is_open(&mut self) -> bool {
        loop {
            match self.read_frame().now_or_never() {
                None => return true,
                Some(Ok(_)) => {}
                Some(Err(_)) => return false,
            }
        }
    }

    /// A request and its one answer; answers of other requests that come first are queued.
    pub(crate) async fn request(
        &mut self,
        method: &str,
        params: Value,
    ) -> Result<Value, LinkError> {
        let id = self.send_request(method, params).await?;
        self.answer(&id).await
    }

    /// The answer to the request `id`; answers of other requests that come first are queued.
    async fn answer(&mut self, id: &str) -> Result<Value, LinkError> {
        let wait = async {
            loop {
                let Frame::Json(value) = self.read_frame().await.map_err(LinkError::Broken)? else {
                    continue;
                };
                if value["id"] == id {
                    return result_of(&value);
                }
                self.queued.push_back(value);
            }
        };
        timeout(REQUEST_TIMEOUT, wait)
            .await
            .map_err(|_| broken("接続先が時間内に応答しませんでした"))?
    }
}

/// This machine: one connection and one JSON line for each call.
#[cfg(unix)]
async fn unix_request(
    endpoint: &str,
    token: &str,
    method: &str,
    params: Value,
) -> Result<Value, LinkError> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    let call = async {
        let stream = tokio::net::UnixStream::connect(endpoint)
            .await
            .map_err(|_| broken("Orca に接続できません。Orca が起動しているか確認してください"))?;
        let (read, mut write) = stream.into_split();
        let line = format!(
            "{}\n",
            json!({"id": "1", "authToken": token, "method": method, "params": params})
        );
        write
            .write_all(line.as_bytes())
            .await
            .map_err(|_| broken("Orca に送れません"))?;
        let mut reader = BufReader::new(read.take(0));
        loop {
            reader.get_mut().set_limit(MAX_MESSAGE as u64 + 1);
            let mut buf = Vec::new();
            let n = reader
                .read_until(b'\n', &mut buf)
                .await
                .map_err(|_| broken("Orca の応答を読めません"))?;
            if n == 0 {
                return Err(broken("Orca が接続を閉じました"));
            }
            if buf.len() > MAX_MESSAGE {
                return Err(broken("Orca の応答が大きすぎます"));
            }
            let value: Value =
                serde_json::from_slice(&buf).map_err(|_| broken("Orca の応答を読めません"))?;
            if !is_keepalive(&value) {
                return result_of(&value);
            }
        }
    };
    timeout(UNIX_TIMEOUT, call)
        .await
        .map_err(|_| broken("Orca が時間内に応答しませんでした"))?
}

#[cfg(not(unix))]
async fn unix_request(_: &str, _: &str, _: &str, _: Value) -> Result<Value, LinkError> {
    Err(broken(
        "このマシンの Orca には macOS からつなげますが、この OS からはつなげません",
    ))
}

/// A WebSocket to the saved environment `environment`, with its pairing read from Orca's files now (A-12 streams the Orca screen over it). No token is in the error.
pub(crate) async fn connect_environment(environment: String) -> Result<WsLink, String> {
    let pairing = tokio::task::spawn_blocking(move || load_pairing(Some(&environment)))
        .await
        .map_err(|e| e.to_string())??;
    match pairing {
        Pairing::WebSocket {
            url,
            device_token,
            public_key_b64,
        } => WsLink::connect(&url, &device_token, &public_key_b64).await,
        Pairing::Unix { .. } => Err("接続先の登録（ペアリング）が見つかりません".into()),
    }
}

/// A call of this machine's Orca over its unix socket (A-8 sends the keys of a mirrored terminal, which the CLI would put in its arguments). The `result`, or a Japanese message; no token is in it.
pub(crate) async fn local_call(method: &str, params: Value) -> Result<Value, String> {
    // The file is read off the async workers.
    let pairing = tokio::task::spawn_blocking(|| load_pairing(None))
        .await
        .map_err(|e| e.to_string())??;
    match pairing {
        Pairing::Unix { endpoint, token } => unix_request(&endpoint, &token, method, params)
            .await
            .map_err(|e| match e {
                LinkError::Broken(message) | LinkError::Remote(message, _) => message,
            }),
        Pairing::WebSocket { .. } => Err("Orca の接続情報を読めません".into()),
    }
}

/// A call that failed: `shown` is for the screen (Japanese, with Orca's code, never its message); `detail` is the message Orca sent (empty when the connection failed), for the caller to look at and not to show.
pub(crate) struct CallError {
    pub(crate) shown: String,
    pub(crate) detail: String,
}

/// How a pairing is told from another: the three values that decide where the link goes and who it is. Never shown, never in a log.
#[derive(Clone, PartialEq)]
struct PairingKey {
    url: String,
    device_token: String,
    public_key_b64: String,
}

/// A link of a saved environment that waits for the next command.
struct Idle {
    environment: String,
    key: PairingKey,
    link: WsLink,
    since: Instant,
}

/// The links of saved environments that wait unused, in memory only (#2007). Each environment keeps at most `IDLE_PER_ENVIRONMENT` of them, and each waits at most `limit`.
struct Pool {
    limit: Duration,
    idle: Vec<Idle>,
    /// Whether a task is already waiting to drop the links that outlive `limit`.
    sweeping: bool,
}

fn locked(pool: &Mutex<Pool>) -> MutexGuard<'_, Pool> {
    pool.lock().unwrap_or_else(|e| e.into_inner())
}

fn shared_pool() -> &'static Arc<Mutex<Pool>> {
    static POOL: OnceLock<Arc<Mutex<Pool>>> = OnceLock::new();
    POOL.get_or_init(|| Arc::new(Mutex::new(Pool::new(IDLE_LIMIT))))
}

impl Pool {
    fn new(limit: Duration) -> Self {
        Self {
            limit,
            idle: Vec::new(),
            sweeping: false,
        }
    }

    /// Drops the links that have waited `limit` or longer.
    fn purge(&mut self) {
        let limit = self.limit;
        self.idle.retain(|i| i.since.elapsed() < limit);
    }

    /// Drops every link of `environment` (its pairing is gone).
    fn forget(&mut self, environment: &str) {
        self.idle.retain(|i| i.environment != environment);
    }

    /// A waiting link of `environment` made with this very pairing and still open; the links of that environment made with another pairing are dropped, and the links of other environments are left.
    fn take(&mut self, environment: &str, key: &PairingKey) -> Option<WsLink> {
        self.purge();
        self.idle
            .retain(|i| i.environment != environment || i.key == *key);
        while let Some(position) = self.idle.iter().rposition(|i| i.environment == environment) {
            let mut idle = self.idle.remove(position);
            if idle.link.is_open() {
                return Some(idle.link);
            }
        }
        None
    }

    fn give(&mut self, environment: String, key: PairingKey, link: WsLink) {
        self.purge();
        if self
            .idle
            .iter()
            .filter(|i| i.environment == environment)
            .count()
            >= IDLE_PER_ENVIRONMENT
        {
            return;
        }
        self.idle.push(Idle {
            environment,
            key,
            link,
            since: Instant::now(),
        });
    }
}

/// Starts the one task that drops the waiting links when their time is over, so that no socket stays open after the last command. It ends when none waits.
fn sweep_later(pool: &Arc<Mutex<Pool>>) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    {
        let mut guard = locked(pool);
        if guard.sweeping || guard.idle.is_empty() {
            return;
        }
        guard.sweeping = true;
    }
    let pool = Arc::clone(pool);
    runtime.spawn(async move {
        loop {
            let wait = {
                let mut guard = locked(&pool);
                guard.purge();
                let Some(oldest) = guard.idle.iter().map(|i| i.since).min() else {
                    guard.sweeping = false;
                    return;
                };
                (oldest + guard.limit).saturating_duration_since(Instant::now())
            };
            tokio::time::sleep(wait).await;
        }
    });
}

/// Where a connection of a saved environment goes back to.
struct Lease {
    pool: Arc<Mutex<Pool>>,
    environment: String,
    key: PairingKey,
}

/// One connection to the Orca of a target, kept for several calls (A-10 sends a file in many): for a paired server one WebSocket, for this machine the unix socket (a connection for each call, as `local_call`).
/// The pairing is read from Orca's files each time one is opened. The WebSocket of a saved environment is taken from the pool of links that waited less than `IDLE_LIMIT` when the pairing read is the same as the link's (#2007), and goes back to it when the connection is dropped unless a call on it failed; no token is in a return value or a log.
pub(crate) struct Connection {
    link: Option<Link>,
    lease: Option<Lease>,
    /// The link came from the pool, so the server may have closed it meanwhile.
    reused: bool,
    /// False while a call is under way and after one failed: the link is not given back.
    healthy: bool,
}

impl Connection {
    pub(crate) async fn open(environment: Option<String>) -> Result<Self, String> {
        let name = environment.clone();
        let loaded = tokio::task::spawn_blocking(move || load_pairing(environment.as_deref()))
            .await
            .map_err(|e| e.to_string())?;
        match loaded {
            Ok(pairing) => Self::open_in(shared_pool(), name, pairing).await,
            Err(error) => {
                // The pairing is gone or unreadable: no link made with it may stay.
                if let Some(name) = &name {
                    locked(shared_pool()).forget(name);
                }
                Err(error)
            }
        }
    }

    async fn open_in(
        pool: &Arc<Mutex<Pool>>,
        environment: Option<String>,
        pairing: Pairing,
    ) -> Result<Self, String> {
        match (environment, pairing) {
            (
                Some(environment),
                Pairing::WebSocket {
                    url,
                    device_token,
                    public_key_b64,
                },
            ) => {
                let key = PairingKey {
                    url,
                    device_token,
                    public_key_b64,
                };
                let waiting = locked(pool).take(&environment, &key);
                let reused = waiting.is_some();
                let link = match waiting {
                    Some(link) => link,
                    None => {
                        WsLink::connect(&key.url, &key.device_token, &key.public_key_b64).await?
                    }
                };
                Ok(Self {
                    link: Some(Link::Ws(Box::new(link))),
                    lease: Some(Lease {
                        pool: Arc::clone(pool),
                        environment,
                        key,
                    }),
                    reused,
                    healthy: true,
                })
            }
            (_, pairing) => Ok(Self {
                link: Some(Link::open(pairing).await?),
                lease: None,
                reused: false,
                healthy: true,
            }),
        }
    }

    pub(crate) async fn call(&mut self, method: &str, params: Value) -> Result<Value, CallError> {
        self.healthy = false;
        let result = self.request(method, params).await;
        self.healthy = result.is_ok();
        result.map_err(|e| match e {
            LinkError::Broken(shown) => CallError {
                shown,
                detail: String::new(),
            },
            LinkError::Remote(shown, detail) => CallError { shown, detail },
        })
    }

    /// One request. When the link came from the pool and the request cannot be sent (the server closed it), it connects again once and sends it again; a failure after the request was sent is returned, so a write is never sent twice.
    async fn request(&mut self, method: &str, params: Value) -> Result<Value, LinkError> {
        let Some(link) = self.link.as_mut() else {
            return Err(broken("接続先に接続できません"));
        };
        match link {
            Link::Unix { endpoint, token } => unix_request(endpoint, token, method, params).await,
            Link::Ws(ws) => {
                let again = self.reused.then(|| params.clone());
                let id = match ws.send_request(method, params).await {
                    Ok(id) => id,
                    Err(error) => {
                        let (Some(params), Some(lease)) = (again, self.lease.as_ref()) else {
                            return Err(error);
                        };
                        let key = &lease.key;
                        **ws = WsLink::connect(&key.url, &key.device_token, &key.public_key_b64)
                            .await
                            .map_err(LinkError::Broken)?;
                        self.reused = false;
                        ws.send_request(method, params).await?
                    }
                };
                ws.answer(&id).await
            }
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        let (Some(Link::Ws(link)), Some(lease)) = (self.link.take(), self.lease.take()) else {
            return;
        };
        if !self.healthy {
            return;
        }
        locked(&lease.pool).give(lease.environment, lease.key, *link);
        sweep_later(&lease.pool);
    }
}

enum Link {
    Ws(Box<WsLink>),
    Unix { endpoint: String, token: String },
}

impl Link {
    async fn open(pairing: Pairing) -> Result<Self, String> {
        match pairing {
            Pairing::WebSocket {
                url,
                device_token,
                public_key_b64,
            } => Ok(Self::Ws(Box::new(
                WsLink::connect(&url, &device_token, &public_key_b64).await?,
            ))),
            Pairing::Unix { endpoint, token } => Ok(Self::Unix { endpoint, token }),
        }
    }
}
pub(crate) fn reason_of(error: LinkError) -> String {
    match error {
        LinkError::Broken(message) | LinkError::Remote(message, _) => message,
    }
}

/// Orca's side of a paired connection, for the tests of this module and of A-12.
#[cfg(test)]
pub(crate) mod ws_testing {
    use futures_util::{SinkExt, StreamExt};
    use serde_json::{json, Value};
    use tokio::net::TcpListener;
    use tokio_tungstenite::{tungstenite::Message, WebSocketStream};

    use crate::orca_e2ee::testing::Desktop;

    /// Orca's side of a paired connection, over a local socket.
    pub(crate) struct FakeDesktop {
        pub(crate) socket: WebSocketStream<tokio::net::TcpStream>,
        pub(crate) desktop: Desktop,
    }

    pub(crate) async fn next_text(socket: &mut WebSocketStream<tokio::net::TcpStream>) -> String {
        loop {
            match socket.next().await.unwrap().unwrap() {
                Message::Text(text) => return text.as_str().to_owned(),
                Message::Ping(_) | Message::Pong(_) => {}
                other => panic!("{other:?}"),
            }
        }
    }

    impl FakeDesktop {
        /// Takes a connection, answers the hello, and checks the auth frame before it says the client is authenticated (`reply` unset) or refuses it.
        pub(crate) async fn accept(
            listener: &TcpListener,
            mut desktop: Desktop,
            token: &str,
            reply: Option<Value>,
        ) -> Self {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let hello = next_text(&mut socket).await;
            socket
                .send(Message::text(desktop.ready_for(&hello)))
                .await
                .unwrap();
            let auth = desktop.open_text(&next_text(&mut socket).await).unwrap();
            let auth: Value = serde_json::from_str(&auth).unwrap();
            assert_eq!(auth["type"], "e2ee_auth");
            assert_eq!(auth["v"], 2);
            assert_eq!(auth["deviceToken"], token);
            assert_eq!(auth["transcriptHashB64"], desktop.transcript_hash_b64());
            assert_eq!(auth.as_object().unwrap().len(), 4);
            let reply = reply.unwrap_or_else(|| {
                json!({"type": "e2ee_authenticated", "v": 2, "transcriptHashB64": desktop.transcript_hash_b64()})
            });
            let sealed = desktop.seal_text(&reply.to_string());
            socket.send(Message::text(sealed)).await.unwrap();
            Self { socket, desktop }
        }

        /// The next request of the client, opened.
        pub(crate) async fn request(&mut self) -> Value {
            let text = next_text(&mut self.socket).await;
            serde_json::from_str(&self.desktop.open_text(&text).unwrap()).unwrap()
        }

        pub(crate) async fn send(&mut self, value: Value) {
            let sealed = self.desktop.seal_text(&value.to_string());
            self.socket.send(Message::text(sealed)).await.unwrap();
        }
    }

    pub(crate) async fn bind() -> (TcpListener, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        (listener, url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wait_before_connecting_again_grows_to_thirty_seconds() {
        let waits: Vec<u64> = (0..7).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(waits, [1, 2, 5, 10, 30, 30, 30]);
        assert_eq!(backoff(usize::MAX).as_secs(), 30);
    }

    // -- the pairing --

    fn environments() -> Value {
        json!({"environments": [
            "plain",
            {"id": "env-1", "name": "Studio", "preferredEndpointId": "e2", "endpoints": [
                {"id": "e1", "kind": "websocket", "endpoint": "ws://10.0.0.1:6768", "deviceToken": "tok1", "publicKeyB64": "key1"},
                {"id": "e2", "kind": "websocket", "endpoint": "ws://10.0.0.2:6768", "deviceToken": "tok2", "publicKeyB64": "key2"},
            ]},
            {"id": "env-2", "endpoints": [
                {"id": "r", "kind": "relay", "endpoint": "wss://relay.example/x", "deviceToken": "t", "publicKeyB64": "k"},
                {"id": "w", "kind": "websocket", "endpoint": "WS://lan:1", "deviceToken": "tok3", "publicKeyB64": "key3"},
            ]},
            {"name": "Tls", "endpoints": [
                {"id": "w", "kind": "websocket", "endpoint": "wss://host:1", "deviceToken": "t", "publicKeyB64": "k"}]},
            {"name": "NoToken", "endpoints": [
                {"id": "w", "kind": "websocket", "endpoint": "ws://host:1", "publicKeyB64": "k"}]},
            {"name": "NoEndpoint", "endpoints": [{"id": "r", "kind": "relay", "endpoint": "ws://x"}]},
        ]})
    }

    fn ws_of(pairing: Result<Pairing, String>) -> (String, String, String) {
        match pairing {
            Ok(Pairing::WebSocket {
                url,
                device_token,
                public_key_b64,
            }) => (url, device_token, public_key_b64),
            Ok(Pairing::Unix { .. }) => panic!("unix"),
            Err(e) => panic!("{e}"),
        }
    }

    #[test]
    fn an_environment_is_chosen_by_name_else_id_and_its_preferred_endpoint() {
        let doc = environments();
        assert_eq!(
            ws_of(environment_pairing(&doc, "Studio")),
            ("ws://10.0.0.2:6768".into(), "tok2".into(), "key2".into())
        );
        // An environment without a name is listed by its id; with no preferred endpoint the first WebSocket one is used.
        assert_eq!(
            ws_of(environment_pairing(&doc, "env-2")),
            ("WS://lan:1".into(), "tok3".into(), "key3".into())
        );
        // A name hides the id.
        assert!(environment_pairing(&doc, "env-1").is_err());
        assert!(environment_pairing(&doc, "plain").is_err());
        assert!(environment_pairing(&doc, "studio").is_err());
    }

    #[test]
    fn the_saved_environments_are_listed_by_the_label_of_their_pairing_once_each() {
        let mut doc = environments();
        doc["environments"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name": "Studio", "endpoints": []}));
        // "plain" is a string and has no pairing; a name hides the id; a name given twice is one.
        assert_eq!(
            environment_labels(&doc),
            ["Studio", "env-2", "Tls", "NoToken", "NoEndpoint"]
        );
        assert!(environment_labels(&Value::Null).is_empty());
        assert!(environment_labels(&json!({"environments": null})).is_empty());
    }

    #[test]
    fn only_a_ws_endpoint_with_a_token_and_a_key_is_used() {
        let doc = environments();
        for name in ["Tls", "NoToken", "NoEndpoint", "Missing"] {
            assert!(environment_pairing(&doc, name).is_err(), "{name}");
        }
        assert!(environment_pairing(&Value::Null, "Studio").is_err());
        assert!(environment_pairing(&json!({"environments": null}), "Studio").is_err());
        let tls = environment_pairing(&doc, "Tls").err().unwrap();
        assert!(tls.contains("ws://"));
        // A token never reaches an error text.
        for name in ["Tls", "NoToken", "NoEndpoint"] {
            let message = environment_pairing(&doc, name).err().unwrap();
            assert!(!message.contains("tok"), "{message}");
        }
    }

    #[test]
    fn this_machine_is_the_unix_transport_of_the_runtime_file() {
        let doc = json!({"authToken": "secret", "transports": [
            {"kind": "ws", "endpoint": "ws://x"},
            {"kind": "unix", "endpoint": "/tmp/orca.sock"},
        ]});
        assert!(matches!(
            runtime_pairing(&doc),
            Ok(Pairing::Unix { endpoint, token }) if endpoint == "/tmp/orca.sock" && token == "secret"
        ));
        for bad in [
            json!({"transports": [{"kind": "unix", "endpoint": "/tmp/x"}]}),
            json!({"authToken": "t", "transports": [{"kind": "ws", "endpoint": "/tmp/x"}]}),
            json!({"authToken": "t", "transports": [{"kind": "unix", "endpoint": "relative.sock"}]}),
            json!({"authToken": "t"}),
            Value::Null,
        ] {
            let error = runtime_pairing(&bad).err().unwrap();
            assert!(
                !error.contains('t') || error.contains("orca-runtime.json"),
                "{error}"
            );
        }
    }

    #[test]
    fn an_answer_gives_its_result_or_the_code_and_never_the_message() {
        assert_eq!(
            result_of(&json!({"id": "1", "ok": true, "result": {"a": 1}})).ok(),
            Some(json!({"a": 1}))
        );
        let remote = |v: Value| match result_of(&v) {
            Err(LinkError::Remote(m, _)) => m,
            _ => panic!("{v}"),
        };
        assert_eq!(
            remote(
                json!({"ok": false, "error": {"code": "not_found", "message": "secret path /x"}})
            ),
            "Orca がエラーを返しました（not_found）"
        );
        assert_eq!(remote(json!({"ok": false})), "Orca がエラーを返しました");
        // The message is held for the caller to look at, cut at `MESSAGE_LIMIT` characters.
        let held = |v: Value| match result_of(&v) {
            Err(LinkError::Remote(_, m)) => m,
            _ => panic!("{v}"),
        };
        assert_eq!(
            held(json!({"ok": false, "error": {"code": "runtime_error", "message": "ENOENT: x"}})),
            "ENOENT: x"
        );
        assert_eq!(held(json!({"ok": false})), "");
        assert_eq!(
            held(json!({"ok": false, "error": {"message": "x".repeat(MESSAGE_LIMIT + 500)}})).len(),
            MESSAGE_LIMIT
        );
        // Odd characters of a code are dropped and the code is cut.
        let odd =
            remote(json!({"ok": false, "error": {"code": format!("a b\n{}", "x".repeat(100))}}));
        assert!(!odd.contains(' ') || odd.starts_with("Orca がエラーを返しました（"));
        assert!(odd.chars().count() < 100);
        assert!(matches!(
            result_of(&json!({"id": "1"})),
            Err(LinkError::Broken(_))
        ));
        assert!(matches!(result_of(&Value::Null), Err(LinkError::Broken(_))));
    }

    // -- the sockets --

    use std::sync::{Arc, Mutex};

    use crate::orca_e2ee::testing::Desktop;

    use super::ws_testing::{bind, next_text, FakeDesktop};

    #[tokio::test]
    async fn a_websocket_handshakes_authenticates_and_answers_a_request() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([21; 32]);
        let key = desktop.public_key_b64();
        let server = tokio::spawn(async move {
            let mut server = FakeDesktop::accept(&listener, desktop, "device-token", None).await;
            let request = server.request().await;
            assert_eq!(request["method"], "session.tabs.list");
            assert_eq!(request["params"], json!({"worktree": "path:/w"}));
            assert_eq!(request["deviceToken"], "device-token");
            assert_eq!(request.as_object().unwrap().len(), 4);
            let id = request["id"].clone();
            // A keepalive, a binary frame, a streamed answer of another request, then the answer.
            server.send(json!({"_keepalive": true})).await;
            let binary = server.desktop.seal_binary(b"ignored");
            server.socket.send(Message::binary(binary)).await.unwrap();
            server
                .socket
                .send(Message::Ping(Vec::new().into()))
                .await
                .unwrap();
            server
                .send(json!({"id": "other", "ok": true, "result": {"type": "appended"}}))
                .await;
            server
                .send(json!({"id": id, "ok": true, "result": {"tabs": []}}))
                .await;
            // A failure of the next request.
            let request = server.request().await;
            server.send(json!({"id": request["id"], "ok": false, "error": {"code": "not_found", "message": "x"}})).await;
        });
        let mut link = WsLink::connect(&url, "device-token", &key).await.unwrap();
        let result = link
            .request("session.tabs.list", json!({"worktree": "path:/w"}))
            .await;
        assert_eq!(result.ok(), Some(json!({"tabs": []})));
        // The answer of the other request waits for whoever reads it.
        let queued = link.next_response().await.unwrap().unwrap();
        assert_eq!(queued["id"], "other");
        let failed = link.request("nativeChat.readSession", json!({})).await;
        assert!(matches!(failed, Err(LinkError::Remote(m, _)) if m.contains("not_found")));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_refused_token_or_another_key_fails_without_the_token_in_the_error() {
        let (listener, url) = bind().await;
        let desktop = Desktop::new([22; 32]);
        let key = desktop.public_key_b64();
        let server = tokio::spawn(async move {
            let refusal = json!({"type": "error", "error": {"code": "unauthorized"}});
            FakeDesktop::accept(&listener, desktop, "secret-token", Some(refusal)).await;
        });
        let error = WsLink::connect(&url, "secret-token", &key)
            .await
            .err()
            .unwrap();
        assert!(error.contains("認証"), "{error}");
        assert!(!error.contains("secret-token"));
        server.await.unwrap();

        // The desktop answers with a key other than the one the pairing names.
        let (listener, url) = bind().await;
        let other = Desktop::new([23; 32]);
        let pinned = Desktop::new([24; 32]).public_key_b64();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let hello = next_text(&mut socket).await;
            let mut other = other;
            socket
                .send(Message::text(other.ready_for(&hello)))
                .await
                .unwrap();
        });
        let error = WsLink::connect(&url, "secret-token", &pinned)
            .await
            .err()
            .unwrap();
        assert!(error.contains("鍵"), "{error}");
        server.await.unwrap();

        // Nobody listens; a pairing with a broken key.
        let (closed, url) = bind().await;
        drop(closed);
        assert!(
            WsLink::connect(&url, "t", &Desktop::new([1; 32]).public_key_b64())
                .await
                .is_err()
        );
        assert!(WsLink::connect(&url, "t", "bad key").await.is_err());
    }

    /// Orca's unix socket: one JSON line in, `answer` of it out (after a keepalive line), a connection at a time.
    fn unix_server(
        name: &str,
        answer: impl Fn(&Value) -> Value + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<Value>>>) {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let path = std::env::temp_dir().join(format!("ck-{}-{name}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let log = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&log);
        let answer = Arc::new(answer);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let (seen, answer) = (Arc::clone(&seen), Arc::clone(&answer));
                tokio::spawn(async move {
                    let (read, mut write) = stream.into_split();
                    let mut line = String::new();
                    BufReader::new(read).read_line(&mut line).await.unwrap();
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let response = answer(&request);
                    seen.lock().unwrap().push(request);
                    write.write_all(b"{\"_keepalive\":true}\n").await.unwrap();
                    write
                        .write_all(format!("{response}\n").as_bytes())
                        .await
                        .unwrap();
                });
            }
        });
        (path.to_str().unwrap().to_owned(), log)
    }

    #[tokio::test]
    async fn a_unix_call_sends_a_line_and_reads_the_answer() {
        let (path, log) = unix_server("call", |request| {
            if request["authToken"] != "runtime-token" {
                return json!({"id": request["id"], "ok": false, "error": {"code": "unauthorized"}});
            }
            json!({"id": request["id"], "ok": true, "result": {"echo": request["params"]}})
        });
        let result = unix_request(
            &path,
            "runtime-token",
            "session.tabs.list",
            json!({"worktree": "path:/w"}),
        )
        .await;
        assert_eq!(result.ok(), Some(json!({"echo": {"worktree": "path:/w"}})));
        {
            let seen = log.lock().unwrap();
            assert_eq!(seen[0]["method"], "session.tabs.list");
            assert_eq!(seen[0].as_object().unwrap().len(), 4);
        }
        let refused = unix_request(&path, "wrong", "x", json!({})).await;
        assert!(matches!(refused, Err(LinkError::Remote(m, _)) if m.contains("unauthorized")));
        let missing = unix_request("/nonexistent/orca.sock", "t", "x", json!({})).await;
        assert!(matches!(missing, Err(LinkError::Broken(m)) if m.contains("起動")));
    }
}

#[cfg(test)]
mod pool_tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use futures_util::StreamExt;
    use serde_json::{json, Value};
    use tokio_tungstenite::tungstenite::Message;

    use super::ws_testing::{bind, FakeDesktop};
    use super::*;
    use crate::orca_e2ee::testing::Desktop;

    /// A fake desktop that takes any number of links, counts each finished handshake, and closes a link after it answered `per_link` requests.
    struct Server {
        url: String,
        key: String,
        handshakes: Arc<AtomicUsize>,
    }

    async fn server(seed: u8, per_link: usize) -> Server {
        let (listener, url) = bind().await;
        let key = Desktop::new([seed; 32]).public_key_b64();
        let handshakes = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&handshakes);
        tokio::spawn(async move {
            loop {
                let desktop =
                    FakeDesktop::accept(&listener, Desktop::new([seed; 32]), "pool-token", None)
                        .await;
                counter.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(answer(desktop, per_link));
            }
        });
        Server {
            url,
            key,
            handshakes,
        }
    }

    async fn answer(mut server: FakeDesktop, mut left: usize) {
        while left > 0 {
            match server.socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    let request: Value =
                        serde_json::from_str(&server.desktop.open_text(text.as_str()).unwrap())
                            .unwrap();
                    let reply = if request["method"] == "fail" {
                        json!({"id": request["id"], "ok": false, "error": {"code": "not_found", "message": "x"}})
                    } else {
                        json!({"id": request["id"], "ok": true, "result": {"fine": true}})
                    };
                    server.send(reply).await;
                    left -= 1;
                }
                Some(Ok(_)) => {}
                _ => return,
            }
        }
    }

    fn pairing(server: &Server) -> Pairing {
        Pairing::WebSocket {
            url: server.url.clone(),
            device_token: "pool-token".into(),
            public_key_b64: server.key.clone(),
        }
    }

    fn new_pool(limit: Duration) -> Arc<Mutex<Pool>> {
        Arc::new(Mutex::new(Pool::new(limit)))
    }

    fn handshakes(server: &Server) -> usize {
        server.handshakes.load(Ordering::SeqCst)
    }

    /// One command on a connection that is dropped after it.
    async fn command(
        pool: &Arc<Mutex<Pool>>,
        environment: &str,
        pairing: Pairing,
        method: &str,
    ) -> Result<Value, String> {
        let mut connection =
            Connection::open_in(pool, Some(environment.to_owned()), pairing).await?;
        connection
            .call(method, json!({}))
            .await
            .map_err(|e| e.shown)
    }

    #[tokio::test]
    async fn two_commands_in_a_row_do_one_handshake() {
        let server = server(31, usize::MAX).await;
        let pool = new_pool(IDLE_LIMIT);
        for _ in 0..2 {
            let result = command(&pool, "E", pairing(&server), "session.tabs.list").await;
            assert_eq!(result.ok(), Some(json!({"fine": true})));
        }
        assert_eq!(handshakes(&server), 1);
        assert_eq!(locked(&pool).idle.len(), 1);
    }

    #[tokio::test]
    async fn a_changed_pairing_makes_a_new_handshake_and_drops_the_old_link() {
        let (old, new) = (server(32, usize::MAX).await, server(33, usize::MAX).await);
        let pool = new_pool(IDLE_LIMIT);
        command(&pool, "E", pairing(&old), "x").await.unwrap();
        command(&pool, "E", pairing(&new), "x").await.unwrap();
        assert_eq!((handshakes(&old), handshakes(&new)), (1, 1));
        let guard = locked(&pool);
        assert_eq!(guard.idle.len(), 1);
        assert_eq!(guard.idle[0].key.url, new.url);
    }

    #[tokio::test]
    async fn a_link_the_server_closed_is_not_reused() {
        let server = server(34, 1).await;
        let pool = new_pool(IDLE_LIMIT);
        command(&pool, "E", pairing(&server), "x").await.unwrap();
        // The server closes the link after its one answer.
        tokio::time::sleep(Duration::from_millis(150)).await;
        let key = PairingKey {
            url: server.url.clone(),
            device_token: "pool-token".into(),
            public_key_b64: server.key.clone(),
        };
        assert!(locked(&pool).take("E", &key).is_none());
        let result = command(&pool, "E", pairing(&server), "x").await;
        assert_eq!(result.ok(), Some(json!({"fine": true})));
        assert_eq!(handshakes(&server), 2);
    }

    #[tokio::test]
    async fn a_link_that_waited_over_the_limit_is_not_reused() {
        let server = server(35, usize::MAX).await;
        let pool = new_pool(Duration::ZERO);
        for _ in 0..2 {
            command(&pool, "E", pairing(&server), "x").await.unwrap();
        }
        assert_eq!(handshakes(&server), 2);
    }

    #[tokio::test]
    async fn a_link_whose_call_failed_is_not_given_back() {
        let server = server(36, usize::MAX).await;
        let pool = new_pool(IDLE_LIMIT);
        let failed = command(&pool, "E", pairing(&server), "fail").await;
        assert!(failed.is_err_and(|m| m.contains("not_found")));
        assert_eq!(locked(&pool).idle.len(), 0);
        command(&pool, "E", pairing(&server), "x").await.unwrap();
        assert_eq!(handshakes(&server), 2);
    }

    #[tokio::test]
    async fn the_link_of_another_environment_stays_when_one_is_opened() {
        let server = server(37, usize::MAX).await;
        let pool = new_pool(IDLE_LIMIT);
        command(&pool, "A", pairing(&server), "x").await.unwrap();
        command(&pool, "B", pairing(&server), "x").await.unwrap();
        command(&pool, "A", pairing(&server), "x").await.unwrap();
        assert_eq!(handshakes(&server), 2);
        assert_eq!(locked(&pool).idle.len(), 2);
    }

    #[tokio::test]
    async fn at_most_four_links_of_an_environment_wait() {
        let server = server(38, usize::MAX).await;
        let pool = new_pool(IDLE_LIMIT);
        let mut open = Vec::new();
        for _ in 0..5 {
            open.push(
                Connection::open_in(&pool, Some("E".into()), pairing(&server))
                    .await
                    .unwrap(),
            );
        }
        drop(open);
        assert_eq!(locked(&pool).idle.len(), IDLE_PER_ENVIRONMENT);
    }

    #[tokio::test]
    async fn a_pooled_link_that_cannot_send_connects_again_once() {
        let server = server(39, usize::MAX).await;
        let pool = new_pool(IDLE_LIMIT);
        let mut connection = Connection::open_in(&pool, Some("E".into()), pairing(&server))
            .await
            .unwrap();
        // As if the link came from the pool and the server had closed it: nothing can be sent on it.
        connection.reused = true;
        let Some(Link::Ws(ws)) = connection.link.as_mut() else {
            panic!("a WebSocket link");
        };
        ws.write.close().await.unwrap();
        let result = connection.call("x", json!({})).await;
        assert_eq!(result.ok(), Some(json!({"fine": true})));
        assert_eq!(handshakes(&server), 2);
        assert!(!connection.reused);
    }
}
