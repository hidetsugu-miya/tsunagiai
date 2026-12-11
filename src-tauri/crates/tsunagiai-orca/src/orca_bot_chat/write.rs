//! A-66: what is written to a bot's Home Chat, and what the screen asks of the session besides its rows: a message, the answer to an approval or a question, a stop, and the model and effort.
//! Each write goes only to a session that `orca_bot_chat_open` opened (`require_open`), so only to the chat of a recorded bot, and it is sent as Orca's own screens send it: `agentSession.*` with an envelope of the session, a fresh operation id, the fence Orca reports now and the fingerprint of the fields (stablyai/orca `src/shared/agent-session/lifecycle/operations/agent-session-mutation-envelope.ts`).
//! Orca's own refusal text is never shown, only its code.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(test)]
use ts_rs::TS;

use super::{
    check_environment, check_id, check_session, link_of, page_of, require_open, BotChatItem,
    BotChatOption, OpenChat, HISTORY_MAX, SESSION_ID_MAX,
};
use crate::{
    bot_log::{Fault, Subject},
    orca_link::WsLink,
};

const MESSAGE_MAX: usize = 20_000;
/// What `agentSession.respondToQuestion` takes: up to 4 questions, 64 options of each, and an id of up to 1024 characters.
const QUESTIONS_MAX: usize = 4;
const CHOICES_MAX: usize = 64;
const OPTION_ID_MAX: usize = 1024;
const NO_FENCE: &str = "会話の状態を読めませんでした";
const NOT_ANSWERED: &str = "Orca の答えが読めません";

// ---- what the screen gives and is given -----------------------------------------------------

/// The answer to one question of a `question` row. A row with `single` (no list of questions) is answered with one answer whose `question_id` is empty and one option.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotChatAnswer {
    pub question_id: String,
    pub option_ids: Vec<String>,
}

/// The choices Orca offers for the session now. `efforts` are those of the current `model` (its own and the ones only a chat takes); `model` and `effort` are none when Orca names none.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct BotChatOptions {
    pub models: Vec<BotChatOption>,
    pub efforts: Vec<BotChatOption>,
    pub model: Option<String>,
    pub effort: Option<String>,
}

// ---- the envelope (pure) --------------------------------------------------------------------

/// Orca's `canonicalize`: keys sorted (by UTF-16 code unit, as JavaScript compares strings) at every depth. A field that is not there is the `undefined` Orca drops; a `null` stays.
fn canonical(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            let items: Vec<String> = items.iter().map(canonical).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(map) => {
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            let entries: Vec<String> = entries
                .into_iter()
                .map(|(key, entry)| format!("{}:{}", Value::from(key.as_str()), canonical(entry)))
                .collect();
            format!("{{{}}}", entries.join(","))
        }
        other => other.to_string(),
    }
}

/// The sha256 hex of the canonical `{method, sessionId, fields}`, `fields` being the params without the envelope. Orca computes it again from what it receives and refuses a write that differs.
fn fingerprint(method: &str, session_id: &str, fields: &Value) -> String {
    let text = canonical(&json!({"method": method, "sessionId": session_id, "fields": fields}));
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A timestamp of 13 digits and 32 hex digits, as Orca's own clients make it: Orca remembers the id of each write and answers a repeat with the first outcome.
fn operation_id() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "乱数を作れませんでした".to_owned())?;
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{:013}-{hex}",
        chrono::Utc::now().timestamp_millis()
    ))
}

/// The method name Orca puts in the fingerprint of a write: the plan's own `method`, which is the RPC method for every write but the two answers, whose plan is `agentSession.respondTo:{kind}` (stablyai/orca v1.4.304 `src/main/native-chat/agent-session-wire/operations/structured-agent-session-prompt-plan.ts:18`; its own renderer sends the same, `structured-agent-session-prompt-response.ts:50-53`).
fn plan_method(method: &str) -> &str {
    match method {
        "agentSession.respondToApproval" => "agentSession.respondTo:approval",
        "agentSession.respondToQuestion" => "agentSession.respondTo:question",
        other => other,
    }
}

/// The params of a write: `fields` (an object) and the `envelope` that names the session, the operation, the fence and the fingerprint of those fields.
fn mutation(
    method: &str,
    session_id: &str,
    fence: u64,
    operation_id: &str,
    fields: Value,
) -> Value {
    let envelope = json!({
        "sessionId": session_id,
        "clientOperationId": operation_id,
        "expectedRuntimeFence": fence,
        "payloadFingerprint": fingerprint(plan_method(method), session_id, &fields),
    });
    let mut params = fields.as_object().cloned().unwrap_or_default();
    params.insert("envelope".into(), envelope);
    Value::Object(params)
}

/// The fence of a session as `agentSession.history` reports it: on its page, or beside the page of a reset (Orca's own composer reads it so).
fn fence_in(answer: &Value) -> Option<u64> {
    [&answer["page"]["fence"], &answer["fence"]]
        .into_iter()
        .filter_map(Value::as_u64)
        .find(|fence| *fence > 0)
}

// ---- the fields of each write (pure) --------------------------------------------------------

fn send_fields(text: &str) -> Value {
    json!({"body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": text}]}})
}

fn approve_fields(item_id: &str, revision: u64, option_id: &str) -> Value {
    json!({"itemId": item_id, "expectedRevision": revision, "optionId": option_id})
}

/// One answer with no question id answers a row that has one question and no list: it goes as `optionId`, the form Orca takes for it; any other goes as `answers`.
fn answer_fields(item_id: &str, revision: u64, answers: &[BotChatAnswer]) -> Value {
    match answers {
        [only] if only.question_id.is_empty() => json!({
            "itemId": item_id, "expectedRevision": revision, "optionId": only.option_ids[0],
        }),
        _ => {
            let answers: Vec<Value> = answers
                .iter()
                .map(|a| json!({"questionId": a.question_id, "optionIds": a.option_ids}))
                .collect();
            json!({"itemId": item_id, "expectedRevision": revision, "answers": answers})
        }
    }
}

/// No turn is named, so whatever the chat has in flight stops.
fn cancel_fields() -> Value {
    json!({})
}

fn set_option_fields(key: &str, value: &str) -> Value {
    json!({"key": key, "value": value})
}

// ---- checks (pure) --------------------------------------------------------------------------

/// The text as it is sent: hidden and control characters out (a line break and a tab stay), 1 to 20,000 characters, not only blanks.
pub(super) fn check_message(text: &str) -> Result<String, String> {
    let clean: String = tsunagiai_core::without_hidden(text)
        .chars()
        .filter(|c| *c != '\0' && !('\u{80}'..='\u{9f}').contains(c))
        .collect();
    if clean.trim().is_empty() {
        return Err("メッセージを入力してください".into());
    }
    let count = clean.chars().count();
    if count > MESSAGE_MAX {
        return Err(format!(
            "メッセージは {MESSAGE_MAX} 文字までです（今は {count} 文字）"
        ));
    }
    Ok(clean)
}

fn check_item(item_id: &str) -> Result<(), String> {
    check_id(item_id, SESSION_ID_MAX, "カードの id が正しくありません").map(|_| ())
}

fn check_option(option_id: &str) -> Result<(), String> {
    check_id(option_id, OPTION_ID_MAX, "選択肢の id が正しくありません").map(|_| ())
}

fn check_revision(revision: u64) -> Result<(), String> {
    if revision == 0 {
        return Err("カードの版が正しくありません".into());
    }
    Ok(())
}

fn check_answers(answers: &[BotChatAnswer]) -> Result<(), String> {
    let wrong = || Err("答えが正しくありません".to_owned());
    if answers.is_empty() || answers.len() > QUESTIONS_MAX {
        return wrong();
    }
    if let [only] = answers {
        if only.question_id.is_empty() && only.option_ids.len() != 1 {
            return wrong();
        }
    }
    for answer in answers {
        let id_len = answer.question_id.chars().count();
        let unnamed = answers.len() == 1 && answer.question_id.is_empty();
        if (id_len == 0 && !unnamed)
            || id_len > OPTION_ID_MAX
            || answer.option_ids.is_empty()
            || answer.option_ids.len() > CHOICES_MAX
        {
            return wrong();
        }
        answer
            .option_ids
            .iter()
            .try_for_each(|id| check_option(id))?;
    }
    Ok(())
}

/// What Orca's `agentSession.options` answer offers. A model with no id is Orca's "not reported" row and is left out.
fn options_read(answer: &Value) -> BotChatOptions {
    let named = |value: &Value| value.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let model = named(&answer["current"]["model"]);
    let listed = answer["models"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let models = listed
        .iter()
        .filter_map(|m| {
            let id = m["id"].as_str().filter(|id| !id.is_empty())?;
            Some(BotChatOption {
                id: id.to_owned(),
                label: m["label"].as_str().unwrap_or(id).to_owned(),
            })
        })
        .collect();
    let efforts = model
        .as_deref()
        .and_then(|current| listed.iter().find(|m| m["id"] == current))
        .map(|m| {
            let mut efforts = choices_of(&m["efforts"]);
            efforts.extend(choices_of(&m["chatEfforts"]));
            efforts
        })
        .unwrap_or_default();
    BotChatOptions {
        models,
        efforts,
        model,
        effort: named(&answer["current"]["effort"]),
    }
}

/// Orca's `{value, label}` choices.
fn choices_of(choices: &Value) -> Vec<BotChatOption> {
    choices
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let id = c["value"].as_str()?;
            Some(BotChatOption {
                id: id.to_owned(),
                label: c["label"].as_str().unwrap_or(id).to_owned(),
            })
        })
        .collect()
}

/// Only `model` and `effort`, and only a value Orca listed for them just now.
fn check_set_option(options: &BotChatOptions, key: &str, value: &str) -> Result<(), String> {
    let listed = match key {
        "model" => &options.models,
        "effort" => &options.efforts,
        _ => return Err("この項目は変えられません".into()),
    };
    if listed.iter().any(|option| option.id == value) {
        Ok(())
    } else {
        Err("Orca が示した選択肢にありません".into())
    }
}

/// The words for a refusal of Orca's. Its own message is a text for a log and is never shown; the code, when it has only the characters of one, follows.
fn refusal_text(code: &str) -> String {
    let words = match code {
        "agent_session_item_revision_stale" => {
            "カードが更新されました。表示を確かめてもう一度操作してください"
        }
        "agent_session_already_resolved" => "このカードにはすでに答えています",
        "agent_session_conflict"
        | "execution_owner_reconciling"
        | "agent_session_ownership_unknown"
        | "agent_session_owner_restart_failed" => {
            "会話の準備ができていません。少し待ってからやり直してください"
        }
        "agent_session_checkpoint_stale" | "agent_session_journal_unreadable" => {
            "会話が更新されました。読み直してください"
        }
        _ => "Orca が操作を受け付けませんでした",
    };
    let code: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        .take(64)
        .collect();
    if code.is_empty() {
        words.to_owned()
    } else {
        format!("{words}（{code}）")
    }
}

/// A write is done when Orca's answer is `ok` (a repeat of an operation it has answered is `ok` too); `ok: false` carries a refusal.
fn outcome_of(answer: &Value) -> Result<(), String> {
    match answer["ok"] {
        Value::Bool(true) => Ok(()),
        Value::Bool(false) => Err(refusal_text(
            answer["refusal"]["code"].as_str().unwrap_or_default(),
        )),
        _ => Err(NOT_ANSWERED.into()),
    }
}

// ---- over the connection --------------------------------------------------------------------

async fn fence_of(link: &mut WsLink, session_id: &str) -> Result<u64, Fault> {
    let answer = link
        .request(
            "agentSession.history",
            json!({"sessionId": session_id, "direction": "tail", "limit": 1}),
        )
        .await
        .map_err(|e| Fault::call("agentSession.history", e))?;
    fence_in(&answer).ok_or_else(|| NO_FENCE.to_owned().into())
}

async fn write_on(
    link: &mut WsLink,
    session_id: &str,
    method: &str,
    fields: Value,
) -> Result<(), Fault> {
    let fence = fence_of(link, session_id).await?;
    let params = mutation(method, session_id, fence, &operation_id()?, fields);
    let answer = link
        .request(method, params)
        .await
        .map_err(|e| Fault::call(method, e))?;
    outcome_of(&answer).map_err(|shown| Fault {
        log: format!("{method}: {shown}"),
        shown,
    })
}

async fn options_on(link: &mut WsLink, session_id: &str) -> Result<BotChatOptions, Fault> {
    let answer = link
        .request("agentSession.options", json!({"sessionId": session_id}))
        .await
        .map_err(|e| Fault::call("agentSession.options", e))?;
    Ok(options_read(&answer))
}

async fn set_option_on(
    link: &mut WsLink,
    session_id: &str,
    key: &str,
    value: &str,
) -> Result<(), Fault> {
    check_set_option(&options_on(link, session_id).await?, key, value)?;
    write_on(
        link,
        session_id,
        "agentSession.setOption",
        set_option_fields(key, value),
    )
    .await
}

/// Sends `text` as the owner's message to the session on `link`. For a caller that names its session itself (the tool of `tsunagiai-mcp`, which opens no stream): the check that the bot is recorded is its own.
pub async fn send_text(link: &mut WsLink, session_id: &str, text: &str) -> Result<(), Fault> {
    check_session(session_id)?;
    write_on(
        link,
        session_id,
        "agentSession.send",
        send_fields(&check_message(text)?),
    )
    .await
}

/// The newest rows of the session (up to `limit`, 1 to 200) with no stream, for a caller that only reads.
pub async fn tail_of(
    link: &mut WsLink,
    session_id: &str,
    limit: u32,
) -> Result<Vec<BotChatItem>, Fault> {
    check_session(session_id)?;
    let answer = link
        .request(
            "agentSession.history",
            json!({"sessionId": session_id, "direction": "tail", "limit": limit.clamp(1, HISTORY_MAX)}),
        )
        .await
        .map_err(|e| Fault::call("agentSession.history", e))?;
    Ok(page_of(&answer["page"], false).items)
}

// ---- the commands ---------------------------------------------------------------------------

/// The config folder of the app, which the log lines go to; none when it is not known, and then nothing is written.
fn config_of(app: &tauri::AppHandle) -> Option<PathBuf> {
    crate::auth::config_dir(app).ok()
}

/// The first check of every command: the place and the session are well formed, and the session is one that `orca_bot_chat_open` opened.
fn opened(environment: Option<&str>, session_id: &str) -> Result<OpenChat, String> {
    check_environment(environment)?;
    check_session(session_id)?;
    require_open(environment, session_id)
}

/// The log line of a write names the operation only (never its text, answer or value): `done` on success, and on a failure the call and Orca's code and message.
fn settled(log: &Subject, what: &str, result: Result<(), Fault>) -> Result<bool, String> {
    match result {
        Ok(()) => {
            log.info("chat", &format!("{what} 完了"));
            Ok(true)
        }
        Err(fault) => Err(log.failed("chat", &format!("{what} 失敗"), fault)),
    }
}

async fn write_to(
    environment: Option<&str>,
    session_id: &str,
    method: &str,
    fields: Value,
) -> Result<(), Fault> {
    let mut link = link_of(environment).await?;
    write_on(&mut link, session_id, method, fields).await
}

/// Sends the owner's message to the chat. `true` when Orca took it.
#[tauri::command]
pub async fn orca_bot_chat_send(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
    text: String,
) -> Result<bool, String> {
    send_in(config_of(&app), environment, session_id, text).await
}

async fn send_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
    text: String,
) -> Result<bool, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    let text = check_message(&text)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let sent = async {
        let mut link = link_of(environment.as_deref()).await?;
        send_text(&mut link, &session_id, &text).await
    };
    settled(&log, "送信", sent.await)
}

/// Answers the approval row `item_id` (of the `revision` the screen shows) with one of its options.
#[tauri::command]
pub async fn orca_bot_chat_approve(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
    item_id: String,
    revision: u64,
    option_id: String,
) -> Result<bool, String> {
    approve_in(
        config_of(&app),
        environment,
        session_id,
        item_id,
        revision,
        option_id,
    )
    .await
}

async fn approve_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
    item_id: String,
    revision: u64,
    option_id: String,
) -> Result<bool, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    check_item(&item_id)?;
    check_revision(revision)?;
    check_option(&option_id)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let written = write_to(
        environment.as_deref(),
        &session_id,
        "agentSession.respondToApproval",
        approve_fields(&item_id, revision, &option_id),
    )
    .await;
    settled(&log, "承認", written)
}

/// Answers the question row `item_id` (of the `revision` the screen shows), one answer for each question; a row with `single` takes one answer with an empty `question_id` and one option.
#[tauri::command]
pub async fn orca_bot_chat_answer(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
    item_id: String,
    revision: u64,
    answers: Vec<BotChatAnswer>,
) -> Result<bool, String> {
    answer_in(
        config_of(&app),
        environment,
        session_id,
        item_id,
        revision,
        answers,
    )
    .await
}

async fn answer_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
    item_id: String,
    revision: u64,
    answers: Vec<BotChatAnswer>,
) -> Result<bool, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    check_item(&item_id)?;
    check_revision(revision)?;
    check_answers(&answers)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let written = write_to(
        environment.as_deref(),
        &session_id,
        "agentSession.respondToQuestion",
        answer_fields(&item_id, revision, &answers),
    )
    .await;
    settled(&log, "質問への回答", written)
}

/// Stops whatever the chat has in flight.
#[tauri::command]
pub async fn orca_bot_chat_cancel(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
) -> Result<bool, String> {
    cancel_in(config_of(&app), environment, session_id).await
}

async fn cancel_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
) -> Result<bool, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let written = write_to(
        environment.as_deref(),
        &session_id,
        "agentSession.cancel",
        cancel_fields(),
    )
    .await;
    settled(&log, "取り消し", written)
}

/// The models and efforts Orca offers for the chat, and the ones it uses now.
#[tauri::command]
pub async fn orca_bot_chat_options(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
) -> Result<BotChatOptions, String> {
    options_in(config_of(&app), environment, session_id).await
}

async fn options_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
) -> Result<BotChatOptions, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let read = async {
        let mut link = link_of(environment.as_deref()).await?;
        options_on(&mut link, &session_id).await
    };
    read.await
        .map_err(|fault| log.failed("chat", "選択肢の取得 失敗", fault))
}

/// Sets `model` or `effort` of the chat to a value that `orca_bot_chat_options` listed (read again before it is written).
#[tauri::command]
pub async fn orca_bot_chat_set_option(
    app: tauri::AppHandle,
    environment: Option<String>,
    session_id: String,
    key: String,
    value: String,
) -> Result<bool, String> {
    set_option_in(config_of(&app), environment, session_id, key, value).await
}

async fn set_option_in(
    config: Option<PathBuf>,
    environment: Option<String>,
    session_id: String,
    key: String,
    value: String,
) -> Result<bool, String> {
    let chat = opened(environment.as_deref(), &session_id)?;
    let log = Subject::new(config, &chat.bot_id, environment.as_deref());
    let set = async {
        let mut link = link_of(environment.as_deref()).await?;
        set_option_on(&mut link, &session_id, &key, &value).await
    };
    settled(&log, "設定の変更", set.await)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::{
        orca_bot_chat::{table, Entry, NOT_OPEN},
        orca_e2ee::testing::Desktop,
        orca_link::ws_testing::{bind, FakeDesktop},
    };

    fn answer(question_id: &str, option_ids: &[&str]) -> BotChatAnswer {
        BotChatAnswer {
            question_id: question_id.into(),
            option_ids: option_ids.iter().map(|id| (*id).into()).collect(),
        }
    }

    fn keys(value: &Value) -> Vec<&str> {
        let mut keys: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        keys
    }

    /// What Orca does with a write it receives: the fingerprint of every field but the envelope.
    fn host_fingerprint(method: &str, params: &Value) -> String {
        let mut fields = params.clone();
        let envelope = fields.as_object_mut().unwrap().remove("envelope").unwrap();
        assert_eq!(
            fingerprint(
                plan_method(method),
                envelope["sessionId"].as_str().unwrap(),
                &fields
            ),
            envelope["payloadFingerprint"]
        );
        envelope["payloadFingerprint"].as_str().unwrap().to_owned()
    }

    // The expected values below come from Orca's own rule, run with node: `canonicalize` copied verbatim from
    // stablyai/orca v1.4.304 src/shared/agent-session/lifecycle/operations/agent-session-mutation-envelope.ts:33-44,
    // and `createHash('sha256').update(canonicalize({method, sessionId, fields})).digest('hex')` over the same fields
    // (a field that is `undefined` there is a field that is not here). The method of an answer is its plan's, `agentSession.respondTo:{kind}`
    // (prompt-plan.ts:18), not the RPC method, so `plan_method` is checked on its own below.
    #[test]
    fn the_canonical_form_and_the_fingerprint_are_what_orcas_rule_gives() {
        let text = "こんにちは \"quote\"\n2行目\t\u{1}";
        assert_eq!(
            canonical(
                &json!({"method": "agentSession.send", "sessionId": "s1", "fields": send_fields(text)})
            ),
            r#"{"fields":{"body":{"blocks":[{"text":"こんにちは \"quote\"\n2行目\t\u0001","type":"text"}],"kind":"message","role":"user"}},"method":"agentSession.send","sessionId":"s1"}"#
        );
        let cases = [
            (
                "agentSession.send",
                send_fields(text),
                "cb6fa5d8a5ba2efb8924ce7b3713464ba105773ce96476a732f3ed172bb26648",
            ),
            (
                "agentSession.respondTo:approval",
                approve_fields("i1", 3, "allow"),
                "723a842e72399a4b10bc3e5207d38a8d8ed619c720a765247b2e59bbe318a204",
            ),
            (
                "agentSession.respondTo:question",
                answer_fields("i2", 5, &[answer("q1", &["a", "b"]), answer("q2", &["c"])]),
                "1c069afea6e55d5a074c48860d47a44233852f329c1db903ab8fb4dc2012a149",
            ),
            (
                "agentSession.respondTo:question",
                answer_fields("i3", 2, &[answer("", &["yes"])]),
                "cec07e69803b48378e28aba01edb6f722b7fc4ef1838573d89da2fc500ce524b",
            ),
            (
                "agentSession.cancel",
                cancel_fields(),
                "f5028fc7bfa54130a4caa7b3f24c18b02121d1a7e31b1fe5522a53f137f19107",
            ),
            (
                "agentSession.setOption",
                set_option_fields("model", "opus"),
                "9e4d26e677527a237c9a96360a4018c530c7a8f3270bfe366a70530e516e8353",
            ),
        ];
        for (method, fields, expected) in cases {
            assert_eq!(fingerprint(method, "s1", &fields), expected, "{method}");
        }
    }

    #[test]
    fn an_answer_is_fingerprinted_by_its_plan_method_and_every_other_write_by_its_rpc_method() {
        assert_eq!(
            plan_method("agentSession.respondToApproval"),
            "agentSession.respondTo:approval"
        );
        assert_eq!(
            plan_method("agentSession.respondToQuestion"),
            "agentSession.respondTo:question"
        );
        for method in [
            "agentSession.send",
            "agentSession.cancel",
            "agentSession.setOption",
        ] {
            assert_eq!(plan_method(method), method);
        }
        let params = mutation(
            "agentSession.respondToApproval",
            "s1",
            4,
            "1700000000000-aa",
            approve_fields("i1", 3, "allow"),
        );
        assert_eq!(
            params["envelope"]["payloadFingerprint"],
            "723a842e72399a4b10bc3e5207d38a8d8ed619c720a765247b2e59bbe318a204"
        );
    }

    #[test]
    fn keys_are_sorted_by_utf16_code_unit_at_every_depth_and_null_stays() {
        // U+FF5E is one code unit and U+1F600 two (the first of which sorts below it), so JavaScript puts the emoji key first.
        let value: Value =
            serde_json::from_str("{\"\u{ff5e}\":1,\"\u{1f600}\":null,\"b\":{\"z\":[],\"a\":{}}}")
                .unwrap();
        assert_eq!(
            canonical(&value),
            "{\"b\":{\"a\":{},\"z\":[]},\"\u{1f600}\":null,\"\u{ff5e}\":1}"
        );
    }

    #[test]
    fn a_write_is_its_fields_and_one_envelope_that_names_the_fence_and_the_fingerprint() {
        let params = mutation(
            "agentSession.send",
            "s1",
            7,
            "1700000000000-aa",
            send_fields("hi"),
        );
        assert_eq!(keys(&params), ["body", "envelope"]);
        assert_eq!(
            keys(&params["envelope"]),
            [
                "clientOperationId",
                "expectedRuntimeFence",
                "payloadFingerprint",
                "sessionId"
            ]
        );
        assert_eq!(params["envelope"]["expectedRuntimeFence"], 7);
        assert_eq!(params["envelope"]["clientOperationId"], "1700000000000-aa");
        let print = host_fingerprint("agentSession.send", &params);
        assert!(print.len() == 64 && print.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
        assert_eq!(keys(&params["body"]), ["blocks", "kind", "role"]);
        assert_eq!(keys(&params["body"]["blocks"][0]), ["text", "type"]);
        assert_eq!(params["body"]["role"], "user");
    }

    #[test]
    fn each_write_carries_only_the_fields_orcas_strict_params_take() {
        assert_eq!(
            keys(&approve_fields("i", 1, "o")),
            ["expectedRevision", "itemId", "optionId"]
        );
        assert_eq!(keys(&set_option_fields("model", "m")), ["key", "value"]);
        let many = answer_fields("i", 1, &[answer("q1", &["a"]), answer("q2", &["b", "c"])]);
        assert_eq!(keys(&many), ["answers", "expectedRevision", "itemId"]);
        assert_eq!(
            many["answers"][1],
            json!({"questionId": "q2", "optionIds": ["b", "c"]})
        );
        let single = answer_fields("i", 1, &[answer("", &["yes"])]);
        assert_eq!(keys(&single), ["expectedRevision", "itemId", "optionId"]);
        assert_eq!(single["optionId"], "yes");
        // A stop names no turn, so it stops whatever is in flight.
        let stop = mutation("agentSession.cancel", "s1", 2, "x", cancel_fields());
        assert_eq!(keys(&stop), ["envelope"]);
    }

    #[test]
    fn an_operation_id_is_a_timestamp_and_32_hex_digits_and_never_repeats() {
        let id = operation_id().unwrap();
        let (time, random) = id.split_once('-').unwrap();
        assert!(time.len() == 13 && time.chars().all(|c| c.is_ascii_digit()));
        assert!(random.len() == 32 && random.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
        assert_ne!(id, operation_id().unwrap());
    }

    #[test]
    fn a_message_is_cleaned_and_bounded() {
        assert_eq!(
            check_message("a\u{200b}b\u{1b}c\u{85}d\n\te").unwrap(),
            "abcd\n\te"
        );
        assert!(check_message("").is_err());
        assert!(check_message(" \n\t\u{200b}").is_err());
        assert!(check_message(&"あ".repeat(MESSAGE_MAX)).is_ok());
        let long = check_message(&"あ".repeat(MESSAGE_MAX + 1)).unwrap_err();
        assert!(long.contains("20000") && long.contains("20001"));
    }

    #[test]
    fn the_item_the_revision_the_option_and_the_answers_are_checked() {
        assert!(check_item("item-1").is_ok());
        assert!(
            check_item(" item").is_err() && check_item("").is_err() && check_item("a\nb").is_err()
        );
        assert!(check_revision(1).is_ok() && check_revision(0).is_err());
        assert!(check_option(&"x".repeat(OPTION_ID_MAX)).is_ok());
        assert!(check_option(&"x".repeat(OPTION_ID_MAX + 1)).is_err());
        assert!(check_option("o k").is_ok() && check_option(" ok").is_err());

        assert!(check_answers(&[answer("", &["yes"])]).is_ok());
        assert!(check_answers(&[answer("q1", &["a", "b"]), answer("q2", &["c"])]).is_ok());
        let many = |n: usize| {
            (0..n)
                .map(|i| answer(&format!("q{i}"), &["a"]))
                .collect::<Vec<_>>()
        };
        assert!(check_answers(&many(QUESTIONS_MAX)).is_ok());
        assert!(check_answers(&many(QUESTIONS_MAX + 1)).is_err());
        assert!(check_answers(&[]).is_err());
        // An answer with no question id is only the form of a single row: one answer, one option.
        assert!(check_answers(&[answer("", &["a", "b"])]).is_err());
        assert!(check_answers(&[answer("", &[])]).is_err());
        assert!(check_answers(&[answer("", &["a"]), answer("q2", &["b"])]).is_err());
        assert!(check_answers(&[answer("q1", &[])]).is_err());
        let wide: Vec<&str> = vec!["a"; CHOICES_MAX + 1];
        assert!(check_answers(&[answer("q1", &wide)]).is_err());
        assert!(check_answers(&[answer("q1", &["a "])]).is_err());
    }

    fn options_answer() -> Value {
        json!({
            "models": [
                {"id": "", "label": "Model not reported", "isDefault": false, "efforts": []},
                {"id": "opus", "label": "Opus", "isDefault": true,
                 "efforts": [{"value": "low", "label": "Low"}, {"value": "high"}],
                 "chatEfforts": [{"value": "ultracode", "label": "Ultracode"}]},
                {"id": "haiku", "label": "Haiku", "isDefault": false, "efforts": []}],
            "current": {"model": "opus", "effort": "high"}
        })
    }

    #[test]
    fn the_options_are_the_models_and_the_efforts_of_the_current_model() {
        let options = options_read(&options_answer());
        let ids = |list: &[BotChatOption]| list.iter().map(|o| o.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&options.models), ["opus", "haiku"]);
        assert_eq!(ids(&options.efforts), ["low", "high", "ultracode"]);
        assert_eq!(options.efforts[1].label, "high");
        assert_eq!(options.efforts[2].label, "Ultracode");
        assert_eq!(options.model.as_deref(), Some("opus"));
        assert_eq!(options.effort.as_deref(), Some("high"));

        let mut unnamed = options_answer();
        unnamed["current"] = json!({"model": ""});
        let options = options_read(&unnamed);
        assert!(options.model.is_none() && options.effort.is_none() && options.efforts.is_empty());
        assert_eq!(options.models.len(), 2);
        let empty = options_read(&json!({}));
        assert!(empty.models.is_empty() && empty.model.is_none());
    }

    #[test]
    fn only_a_model_or_an_effort_that_orca_listed_can_be_set() {
        let options = options_read(&options_answer());
        assert!(check_set_option(&options, "model", "haiku").is_ok());
        assert!(check_set_option(&options, "effort", "ultracode").is_ok());
        assert!(check_set_option(&options, "model", "gpt").is_err());
        assert!(check_set_option(&options, "model", "low").is_err());
        assert!(check_set_option(&options, "effort", "opus").is_err());
        assert!(check_set_option(&options, "permissionMode", "full-access").is_err());
    }

    #[test]
    fn a_refusal_is_told_in_words_and_its_own_message_is_never_shown() {
        for (code, words) in [
            ("agent_session_item_revision_stale", "更新されました"),
            ("agent_session_already_resolved", "すでに答えています"),
            ("execution_owner_reconciling", "準備ができていません"),
            ("agent_session_checkpoint_stale", "読み直してください"),
            ("agent_session_operation_conflict", "受け付けませんでした"),
        ] {
            let shown =
                outcome_of(&json!({"ok": false, "refusal": {"code": code, "message": "secret"}}))
                    .unwrap_err();
            assert!(shown.contains(words) && shown.contains(code), "{shown}");
            assert!(!shown.contains("secret"));
        }
        assert_eq!(
            refusal_text("bad code\n!"),
            "Orca が操作を受け付けませんでした（badcode）"
        );
        assert_eq!(refusal_text(""), "Orca が操作を受け付けませんでした");
        assert!(outcome_of(&json!({"ok": true, "replayed": true})).is_ok());
        assert_eq!(
            outcome_of(&json!({"refusal": {}})).unwrap_err(),
            NOT_ANSWERED
        );
    }

    #[test]
    fn the_fence_is_read_from_the_page_or_from_a_reset_answer() {
        assert_eq!(
            fence_in(&json!({"ok": true, "page": {"fence": 7}})),
            Some(7)
        );
        assert_eq!(
            fence_in(&json!({"ok": false, "fence": 9, "page": {}})),
            Some(9)
        );
        assert_eq!(fence_in(&json!({"ok": true, "page": {"fence": 0}})), None);
        assert_eq!(fence_in(&json!({"ok": true, "page": {}})), None);
    }

    fn open(session: &str, id: &str) {
        table().put(Entry {
            environment: None,
            session_id: session.into(),
            id: id.into(),
            bot_id: "bot".into(),
            commands: tokio::sync::mpsc::unbounded_channel().0,
        });
    }

    #[tokio::test]
    async fn no_write_reaches_a_session_that_was_not_opened() {
        let s = || "write-test-never-opened".to_owned();
        let not_open = Err(NOT_OPEN.to_owned());
        assert_eq!(send_in(None, None, s(), "hi".into()).await, not_open);
        assert_eq!(
            approve_in(None, None, s(), "i".into(), 1, "o".into()).await,
            not_open
        );
        assert_eq!(
            answer_in(None, None, s(), "i".into(), 1, vec![answer("", &["a"])]).await,
            not_open
        );
        assert_eq!(cancel_in(None, None, s()).await, not_open);
        assert_eq!(options_in(None, None, s()).await.unwrap_err(), NOT_OPEN);
        assert_eq!(
            set_option_in(None, None, s(), "model".into(), "m".into()).await,
            not_open
        );
        // The place counts: a session open on this Mac is not open on a saved environment.
        open("write-test-mac-only", "botchat-write-1");
        assert_eq!(
            send_in(
                None,
                Some("Studio".into()),
                "write-test-mac-only".into(),
                "hi".into()
            )
            .await,
            not_open
        );
        table().take("botchat-write-1");
        assert!(cancel_in(None, None, "bad id\n".into())
            .await
            .unwrap_err()
            .contains("会話の id"));
    }

    #[tokio::test]
    async fn an_open_session_still_refuses_what_is_not_well_formed_before_it_connects() {
        open("write-test-open", "botchat-write-2");
        let s = || "write-test-open".to_owned();
        assert!(send_in(None, None, s(), " \n".into())
            .await
            .unwrap_err()
            .contains("入力"));
        assert!(approve_in(None, None, s(), "i".into(), 0, "o".into())
            .await
            .unwrap_err()
            .contains("版"));
        assert!(approve_in(None, None, s(), " ".into(), 1, "o".into())
            .await
            .unwrap_err()
            .contains("カード"));
        assert!(approve_in(None, None, s(), "i".into(), 1, "".into())
            .await
            .unwrap_err()
            .contains("選択肢"));
        assert!(answer_in(None, None, s(), "i".into(), 1, vec![])
            .await
            .unwrap_err()
            .contains("答え"));
        table().take("botchat-write-2");
    }

    async fn linked(
        listener: &tokio::net::TcpListener,
        url: &str,
        seed: u8,
    ) -> (WsLink, FakeDesktop) {
        let key = Desktop::new([seed; 32]).public_key_b64();
        let (link, server) = tokio::join!(
            WsLink::connect(url, "device-token", &key),
            FakeDesktop::accept(listener, Desktop::new([seed; 32]), "device-token", None)
        );
        (link.ok().unwrap(), server)
    }

    async fn answered(server: &mut FakeDesktop, method: &str, result: Value) -> Value {
        let request = server.request().await;
        assert_eq!(request["method"], method);
        server
            .send(json!({"id": request["id"], "ok": true, "result": result}))
            .await;
        request["params"].clone()
    }

    async fn finished<T>(task: tokio::task::JoinHandle<T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn a_message_is_sent_with_the_fence_orca_reports_and_a_fingerprint_it_can_check() {
        let (listener, url) = bind().await;
        let (mut link, mut server) = linked(&listener, &url, 61).await;
        let task =
            tokio::spawn(async move { send_text(&mut link, "sess-1", "こんにちは\u{200b}").await });
        let read = answered(
            &mut server,
            "agentSession.history",
            json!({"ok": true, "page": {"fence": 7}}),
        )
        .await;
        assert_eq!(
            read,
            json!({"sessionId": "sess-1", "direction": "tail", "limit": 1})
        );
        let sent = answered(
            &mut server,
            "agentSession.send",
            json!({"ok": true, "replayed": false, "fence": 7, "cursor": {"epoch": "e", "sequence": 3}, "value": {"clientMessageId": "x"}}),
        )
        .await;
        assert_eq!(sent["envelope"]["sessionId"], "sess-1");
        assert_eq!(sent["envelope"]["expectedRuntimeFence"], 7);
        host_fingerprint("agentSession.send", &sent);
        assert_eq!(
            sent["body"]["blocks"],
            json!([{"type": "text", "text": "こんにちは"}])
        );
        assert!(finished(task).await.is_ok());
    }

    #[tokio::test]
    async fn a_refusal_of_a_write_is_the_error_and_a_session_with_no_fence_is_not_written_to() {
        let (listener, url) = bind().await;
        let (mut link, mut server) = linked(&listener, &url, 62).await;
        let task = tokio::spawn(async move {
            let refused = write_on(
                &mut link,
                "sess-1",
                "agentSession.respondToApproval",
                approve_fields("i1", 3, "allow"),
            )
            .await;
            let no_fence =
                write_on(&mut link, "sess-1", "agentSession.cancel", cancel_fields()).await;
            (refused, no_fence)
        });
        answered(
            &mut server,
            "agentSession.history",
            json!({"ok": true, "page": {"fence": 4}}),
        )
        .await;
        let request = server.request().await;
        assert_eq!(request["method"], "agentSession.respondToApproval");
        // Orca recomputes it from its plan's method, `agentSession.respondTo:approval`, and refuses any other.
        assert_eq!(
            request["params"]["envelope"]["payloadFingerprint"],
            fingerprint(
                "agentSession.respondTo:approval",
                "sess-1",
                &approve_fields("i1", 3, "allow")
            )
        );
        server
            .send(json!({"id": request["id"], "ok": true, "result": {"ok": false, "refusal": {"code": "agent_session_item_revision_stale", "message": "secret"}}}))
            .await;
        // The second write finds no fence, so it sends nothing after the read.
        answered(
            &mut server,
            "agentSession.history",
            json!({"ok": true, "page": {}}),
        )
        .await;
        let (refused, no_fence) = finished(task).await;
        let refused = refused.unwrap_err();
        assert!(
            refused.shown.contains("agent_session_item_revision_stale")
                && !refused.shown.contains("secret")
        );
        assert!(
            refused.log.starts_with("agentSession.respondToApproval: "),
            "{}",
            refused.log
        );
        assert!(refused.log.contains("agent_session_item_revision_stale"));
        assert_eq!(no_fence.unwrap_err().shown, NO_FENCE);
    }

    #[tokio::test]
    async fn the_options_are_read_and_a_value_orca_did_not_list_is_not_set() {
        let (listener, url) = bind().await;
        let (mut link, mut server) = linked(&listener, &url, 63).await;
        let task = tokio::spawn(async move {
            let refused = set_option_on(&mut link, "sess-1", "effort", "max").await;
            let set = set_option_on(&mut link, "sess-1", "effort", "low").await;
            (refused, set)
        });
        let asked = answered(&mut server, "agentSession.options", options_answer()).await;
        assert_eq!(asked, json!({"sessionId": "sess-1"}));
        // Nothing follows the refused value: the next request is the read of the second call.
        answered(&mut server, "agentSession.options", options_answer()).await;
        answered(
            &mut server,
            "agentSession.history",
            json!({"ok": true, "page": {"fence": 2}}),
        )
        .await;
        let set = answered(
            &mut server,
            "agentSession.setOption",
            json!({"ok": true, "replayed": false, "fence": 2, "cursor": {"epoch": "e", "sequence": 1}, "value": {"key": "effort", "value": "low"}}),
        )
        .await;
        assert_eq!(
            (set["key"].as_str(), set["value"].as_str()),
            (Some("effort"), Some("low"))
        );
        host_fingerprint("agentSession.setOption", &set);
        let (refused, done) = finished(task).await;
        assert!(refused.is_err());
        assert!(done.is_ok());
    }

    #[tokio::test]
    async fn the_newest_rows_are_read_with_no_stream() {
        let (listener, url) = bind().await;
        let (mut link, mut server) = linked(&listener, &url, 64).await;
        let task = tokio::spawn(async move { tail_of(&mut link, "sess-1", 900).await });
        let asked = answered(
            &mut server,
            "agentSession.history",
            json!({"ok": true, "page": {"epoch": "e", "items": [
                {"itemId": "a", "revision": 1, "sequence": 4, "observedAt": 5, "body": {"kind": "status", "text": "x"}}]}}),
        )
        .await;
        assert_eq!(
            asked,
            json!({"sessionId": "sess-1", "direction": "tail", "limit": 200})
        );
        let items = finished(task).await.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].item_id, "a");
    }

    fn logged_in(name: &str) -> (PathBuf, Subject) {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-write-log-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let log = Subject::new(
            Some(dir.clone()),
            "0f3a9c1e-77b2-4d0a-9a55-5a2d8f41c0aa",
            Some("pc-a"),
        );
        (dir, log)
    }

    #[test]
    fn a_write_that_is_done_logs_its_name_only() {
        let (dir, log) = logged_in("done");
        assert_eq!(settled(&log, "送信", Ok(())), Ok(true));
        let logged = crate::app_log::read(&dir).unwrap();
        assert_eq!(logged.len(), 1);
        assert_eq!(logged[0].level, crate::app_log::LogLevel::Info);
        assert_eq!(logged[0].source, "bot:chat");
        assert_eq!(logged[0].message, "送信 完了 bot=0f3a9c1e place=pc-a");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_write_that_failed_logs_orcas_message_and_tells_the_screen_the_code_only() {
        let (dir, log) = logged_in("failed");
        let fault = Fault {
            shown: "Orca がエラーを返しました（runtime_error）".into(),
            log: "agentSession.send: Orca がエラーを返しました（runtime_error）: structured_agent_session_unsupported".into(),
        };
        assert_eq!(
            settled(&log, "送信", Err(fault)),
            Err("Orca がエラーを返しました（runtime_error）".to_owned())
        );
        let logged = crate::app_log::read(&dir).unwrap();
        assert_eq!(logged.len(), 1);
        assert_eq!(logged[0].level, crate::app_log::LogLevel::Error);
        assert_eq!(
            logged[0].message,
            "送信 失敗 bot=0f3a9c1e place=pc-a: agentSession.send: Orca がエラーを返しました（runtime_error）: structured_agent_session_unsupported"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
