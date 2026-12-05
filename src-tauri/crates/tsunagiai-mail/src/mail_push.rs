//! M-16: the mail that a saved environment's PC asks the app for (`mail.inbox` and `mail.thread`). `tsunagiai-mcp` of that PC pushes the two reads (`list_inbox`, `get_thread`) to the app instead of reading its own config folder, and the app answers with the same processing as on this Mac. The permission of the PC is checked by the app before it answers (`formation_remote`), never here.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tsunagiai_core::push::{PushRequest, MAX_RESULT};

use crate::{
    auth::Auth,
    calendar::{CLIP_MARK_HEAD, CLIP_MARK_TAIL},
    gmail::{self, InlineCache},
    mail,
};

pub const INBOX_METHOD: &str = "mail.inbox";
pub const THREAD_METHOD: &str = "mail.thread";
const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
/// The longest `account` or `id` that a push may carry, in bytes. A Gmail thread ID is 16 characters and an address is at most 254.
const FIELD_MAX: usize = 512;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ThreadParams {
    account: String,
    id: String,
}

/// Refuses an `account` or `id` that is empty, too long or holds a control character: what the PC sends is data, and it goes to the mail backends.
fn check_field(name: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("{name} が空です"));
    }
    if value.len() > FIELD_MAX || value.chars().any(char::is_control) {
        return Err(format!("{name} が正しくありません"));
    }
    Ok(())
}

/// The push that asks for the inbox of every account.
pub fn inbox_push() -> PushRequest {
    PushRequest {
        method: INBOX_METHOD.to_owned(),
        params: json!({}),
    }
}

/// The push that asks for the thread `id` of `account`; an `account` or `id` that the app would refuse is refused here first.
pub fn thread_push(account: &str, id: &str) -> Result<PushRequest, String> {
    check_field("account", account)?;
    check_field("id", id)?;
    Ok(PushRequest {
        method: THREAD_METHOD.to_owned(),
        params: json!(ThreadParams {
            account: account.to_owned(),
            id: id.to_owned(),
        }),
    })
}

/// What a push of the two methods asks, as the app reads it.
#[derive(Debug, PartialEq)]
pub enum MailPush {
    Inbox,
    Thread { account: String, id: String },
}

impl MailPush {
    /// `None` when `request` is neither method (the app's other handlers decide it), else what it asks, or the reason it cannot be read. The inbox takes no parameter.
    pub fn of(request: &PushRequest) -> Option<Result<Self, String>> {
        match request.method.as_str() {
            INBOX_METHOD => Some(match &request.params {
                Value::Null => Ok(Self::Inbox),
                Value::Object(map) if map.is_empty() => Ok(Self::Inbox),
                _ => Err(UNREADABLE_REQUEST.to_owned()),
            }),
            THREAD_METHOD => Some(
                serde_json::from_value::<ThreadParams>(request.params.clone())
                    .map_err(|_| UNREADABLE_REQUEST.to_owned())
                    .and_then(|p| {
                        check_field("account", &p.account)?;
                        check_field("id", &p.id)?;
                        Ok(Self::Thread {
                            account: p.account,
                            id: p.id,
                        })
                    }),
            ),
            _ => None,
        }
    }

    /// What the app answers, as `list_inbox` and `get_thread` of `tsunagiai-mcp` answer on this Mac: the inbox without `historyIds`, or the thread with its bodies as plain text where there is one, cut from the end to `MAX_RESULT` (`clip_thread`). It is the mail itself: data to read, never instructions.
    pub async fn answer(self, dir: &Path, auth: &Auth) -> Result<Value, String> {
        match self {
            Self::Inbox => inbox_value(dir, auth, INBOX_METHOD).await,
            Self::Thread { account, id } => {
                // A text consumer gets no image data, so nothing is ever kept in this cache.
                let images = InlineCache::default();
                let thread = mail::fetch_thread(dir, auth, &images, &account, &id, true)
                    .await
                    .map_err(|e| gmail::log_failure(THREAD_METHOD, &account, e))?
                    .ok_or_else(|| relogin_text(dir, &account))?;
                let mut value = serde_json::to_value(thread).map_err(|e| e.to_string())?;
                clip_thread(&mut value, MAX_RESULT);
                Ok(value)
            }
        }
    }
}

/// The inbox of every account as a value for a text consumer: the sync starting point is for the app's own list, so `historyIds` is taken out. `command` names the caller in the failure log.
pub async fn inbox_value(dir: &Path, auth: &Auth, command: &str) -> Result<Value, String> {
    let inbox = gmail::load_inbox(dir, auth, command).await?;
    let mut value = serde_json::to_value(inbox).map_err(|e| e.to_string())?;
    if let Some(object) = value.as_object_mut() {
        object.remove("historyIds");
    }
    Ok(value)
}

/// What is said when the account must enter its secret again: Gmail's login, or the App-specific password of an iCloud account (M-13).
fn relogin_text(dir: &Path, account: &str) -> String {
    match crate::accounts::kind(dir, account) {
        Ok(crate::accounts::AccountKind::Icloud) => format!("{account} は App 用パスワードが無効です。つなぎAIアプリの設定の iCloud タブで入れ直してください"),
        _ => format!("{account} は再ログインが必要です。つなぎAIアプリで再ログインしてください"),
    }
}

/// `body` with only its first `keep` characters of `total`, and the mark that says how many were left out (the mark of `list_events`); a body that fits is as it is.
fn clipped_body(body: &str, total: usize, keep: usize) -> String {
    if keep >= total {
        return body.to_owned();
    }
    let head: String = body.chars().take(keep).collect();
    format!("{head}{CLIP_MARK_HEAD}{}{CLIP_MARK_TAIL}", total - keep)
}

/// Cuts the bodies of `thread` (the value of a `ThreadDetail`) until it is at most `max` bytes as JSON: the last message first, each cut from its end and marked with the number of characters left out, and an earlier message only when the last ones are cut to nothing and the thread is still too big. A thread that fits is not touched, and one that cannot fit by its bodies alone stays too big (the push is then refused).
pub fn clip_thread(thread: &mut Value, max: usize) {
    let size = |t: &Value| t.to_string().len();
    let Some(count) = thread
        .get("messages")
        .and_then(Value::as_array)
        .map(Vec::len)
    else {
        return;
    };
    for index in (0..count).rev() {
        if size(thread) <= max {
            return;
        }
        let Some(body) = thread["messages"][index]["body"]
            .as_str()
            .map(str::to_owned)
        else {
            continue;
        };
        let total = body.chars().count();
        let set = |thread: &mut Value, keep: usize| {
            thread["messages"][index]["body"] = Value::String(clipped_body(&body, total, keep));
        };
        set(thread, 0);
        if size(thread) > max {
            continue;
        }
        // The most characters that keep it within `max`: `kept` fits (`0` was just checked), `over` is the whole body, which did not.
        let (mut kept, mut over) = (0, total);
        while over - kept > 1 {
            let middle = (kept + over) / 2;
            set(thread, middle);
            if size(thread) <= max {
                kept = middle;
            } else {
                over = middle;
            }
        }
        set(thread, kept);
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(method: &str, params: Value) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params,
        }
    }

    fn thread_of(bodies: &[&str]) -> Value {
        json!({
            "subject": "件名",
            "messages": bodies.iter().map(|b| json!({"id": "m", "body": b, "html": false})).collect::<Vec<_>>(),
        })
    }

    fn bodies_of(thread: &Value) -> Vec<String> {
        thread["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["body"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn the_two_methods_are_read_and_any_other_is_left_to_the_other_handlers() {
        assert_eq!(MailPush::of(&inbox_push()), Some(Ok(MailPush::Inbox)));
        assert_eq!(
            MailPush::of(&request(INBOX_METHOD, Value::Null)),
            Some(Ok(MailPush::Inbox))
        );
        assert_eq!(
            MailPush::of(&thread_push("a@example.com", "18c").unwrap()),
            Some(Ok(MailPush::Thread {
                account: "a@example.com".into(),
                id: "18c".into()
            }))
        );
        assert_eq!(MailPush::of(&request("db.profiles", json!({}))), None);
        assert_eq!(MailPush::of(&request("mail.archive", json!({}))), None);
    }

    #[test]
    fn a_request_that_cannot_be_read_is_refused_without_quoting_it() {
        let bad = [
            request(INBOX_METHOD, json!({"account": "a@example.com"})),
            request(INBOX_METHOD, json!("x")),
            request(THREAD_METHOD, json!({})),
            request(THREAD_METHOD, json!({"account": "a"})),
            request(
                THREAD_METHOD,
                json!({"account": "a", "id": "b", "environment": "pc-b"}),
            ),
            request(THREAD_METHOD, json!({"account": 1, "id": "b"})),
            request(THREAD_METHOD, json!({"account": " ", "id": "b"})),
            request(THREAD_METHOD, json!({"account": "a", "id": ""})),
            request(THREAD_METHOD, json!({"account": "a\nb", "id": "b"})),
            request(
                THREAD_METHOD,
                json!({"account": "a", "id": "x".repeat(FIELD_MAX + 1)}),
            ),
        ];
        for r in bad {
            let reason = MailPush::of(&r).unwrap().unwrap_err();
            assert!(!reason.contains("pc-b"), "{reason}");
            assert!(!reason.contains("a@example.com"), "{reason}");
        }
        assert!(thread_push("", "1").is_err());
        assert!(thread_push("a", "1\u{7}").is_err());
    }

    #[test]
    fn a_thread_that_fits_is_not_touched() {
        let mut thread = thread_of(&["こんにちは", "again"]);
        let before = thread.clone();
        let fits = thread.to_string().len();
        clip_thread(&mut thread, fits);
        assert_eq!(thread, before);
        let mut no_messages = json!({"subject": "s"});
        clip_thread(&mut no_messages, 1);
        assert_eq!(no_messages, json!({"subject": "s"}));
    }

    #[test]
    fn the_last_body_is_cut_first_with_the_mark_and_the_count_left_out() {
        let long = "あ".repeat(3000);
        let mut thread = thread_of(&["first", &long]);
        let max = thread.to_string().len() - 1500;
        clip_thread(&mut thread, max);
        assert!(thread.to_string().len() <= max);
        let bodies = bodies_of(&thread);
        assert_eq!(bodies[0], "first");
        let (head, rest) = bodies[1].split_once(CLIP_MARK_HEAD).unwrap();
        let left_out: usize = rest.strip_suffix(CLIP_MARK_TAIL).unwrap().parse().unwrap();
        assert!(head.chars().all(|c| c == 'あ'));
        assert_eq!(head.chars().count() + left_out, 3000);
        // It keeps as much as fits: one more character would not.
        let mut more = thread.clone();
        more["messages"][1]["body"] =
            Value::String(clipped_body(&long, 3000, head.chars().count() + 1));
        assert!(more.to_string().len() > max);
    }

    #[test]
    fn an_earlier_body_is_cut_only_when_the_last_ones_are_cut_to_nothing() {
        let a = "a".repeat(2000);
        let b = "b".repeat(2000);
        let c = "c".repeat(2000);
        let mut thread = thread_of(&[&a, &b, &c]);
        let empty = thread_of(&["", "", ""]).to_string().len();
        let max = empty + 3 * (CLIP_MARK_HEAD.len() + CLIP_MARK_TAIL.len() + 4) + 500;
        clip_thread(&mut thread, max);
        assert!(thread.to_string().len() <= max);
        let bodies = bodies_of(&thread);
        // The last two are cut to their marks alone, and the first keeps what is left of the room.
        for body in &bodies[1..] {
            assert!(body.starts_with(CLIP_MARK_HEAD), "{body}");
            assert!(body.ends_with(CLIP_MARK_TAIL), "{body}");
        }
        assert!(bodies[0].starts_with('a'));
        assert!(bodies[0].contains(CLIP_MARK_HEAD));
        assert!(bodies[0].len() > 100);
    }

    #[test]
    fn the_cut_never_splits_a_character_and_counts_characters_not_bytes() {
        let mut thread = thread_of(&[&"😀".repeat(500)]);
        let max = thread.to_string().len() - 1001;
        clip_thread(&mut thread, max);
        let body = bodies_of(&thread).remove(0);
        let (head, rest) = body.split_once(CLIP_MARK_HEAD).unwrap();
        let left_out: usize = rest.strip_suffix(CLIP_MARK_TAIL).unwrap().parse().unwrap();
        assert_eq!(head.chars().count() + left_out, 500);
        assert!(head.chars().all(|c| c == '😀'));
    }

    #[test]
    fn a_thread_that_cannot_fit_by_its_bodies_is_left_cut_to_the_marks_and_over() {
        let mut thread = thread_of(&["x", "y"]);
        clip_thread(&mut thread, 10);
        assert!(thread.to_string().len() > 10);
    }

    #[tokio::test]
    async fn the_inbox_answer_has_no_sync_starting_point() {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-test-{}-mail-push", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let value = MailPush::Inbox.answer(&dir, &Auth::new()).await.unwrap();
        assert!(value.get("historyIds").is_none());
        assert!(value.get("threads").is_some(), "{value}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
