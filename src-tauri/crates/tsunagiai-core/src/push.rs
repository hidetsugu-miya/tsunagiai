use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MAX_PAYLOAD: usize = 1024 * 1024;
/// The most bytes of the value a handler gives back for one push; more is answered as a refusal, so that the answer (and the daemon's reply to the `tsunagiai-mcp`) stays under `MAX_PAYLOAD`.
pub const MAX_RESULT: usize = MAX_PAYLOAD - 1024;

/// What the daemon asks of the app: a method and its parameters, as a `Request` is. The daemon does not read them; the app's handler does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PushRequest {
    pub method: String,
    #[serde(default)]
    pub params: Value,
}
