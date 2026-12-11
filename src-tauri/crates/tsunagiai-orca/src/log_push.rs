//! A saved environment's PC asks for the app's log through a push (A-28): the log is the app's, not that PC's, so `tsunagiai-mcp` never reads a file there.

use std::path::Path;

use serde_json::{json, Value};
use tsunagiai_core::{
    app_log::{self, LogEntry, LogQuery},
    push::{PushRequest, MAX_RESULT},
};

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to read the app's log.
pub const PUSH_METHOD: &str = "log.read";
const UNREADABLE_REQUEST: &str = "ログを読む依頼の形式が正しくありません";
/// `{"entries":[]}`
const EMPTY_ANSWER_LEN: usize = 14;

/// The values are checked before anything is pushed, as the app checks them again.
pub fn to_push(query: &LogQuery) -> Result<PushRequest, String> {
    query.check()?;
    Ok(PushRequest {
        method: PUSH_METHOD.to_owned(),
        params: serde_json::to_value(query).map_err(|e| e.to_string())?,
    })
}

/// `None` for another method, so the other handlers get it. The reason quotes nothing of the request: what the PC sent is data.
pub fn of_push(request: &PushRequest) -> Option<Result<LogQuery, String>> {
    if request.method != PUSH_METHOD {
        return None;
    }
    Some(
        serde_json::from_value::<LogQuery>(request.params.clone())
            .map_err(|_| UNREADABLE_REQUEST.to_owned()),
    )
}

/// `{entries}`, newest first, held to `MAX_RESULT` by dropping the oldest lines: an answer over it would be refused whole, and the newest lines are what a reader asks for.
pub fn answer(mut entries: Vec<LogEntry>) -> Result<Value, String> {
    let mut sizes = entries
        .iter()
        .map(|e| serde_json::to_string(e).map(|text| text.len()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut total = EMPTY_ANSWER_LEN + sizes.iter().sum::<usize>() + sizes.len().saturating_sub(1);
    while total > MAX_RESULT {
        let (Some(size), Some(_)) = (sizes.pop(), entries.pop()) else {
            break;
        };
        total -= size + usize::from(!sizes.is_empty());
    }
    Ok(json!({ "entries": entries }))
}

/// The query is checked again here, whatever the PC's `tsunagiai-mcp` checked. The file is read off the async threads.
pub async fn answer_for(config: &Path, parsed: Result<LogQuery, String>) -> Result<Value, String> {
    let query = parsed?;
    query.check()?;
    let dir = config.to_owned();
    let entries = tokio::task::spawn_blocking(move || app_log::read_selected(&dir, &query))
        .await
        .map_err(|e| e.to_string())??;
    answer(entries)
}

#[cfg(test)]
mod tests {
    use tsunagiai_core::app_log::LogLevel;

    use super::*;

    fn entry(n: usize, message: String) -> LogEntry {
        LogEntry {
            time: format!("2026-12-11T00:00:{n:02}.000Z"),
            level: LogLevel::Info,
            source: "orca".to_owned(),
            message,
        }
    }

    fn request(method: &str, params: Value) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params,
        }
    }

    #[test]
    fn the_values_of_a_query_go_through_the_request_and_come_back() {
        for query in [
            LogQuery::default(),
            LogQuery {
                source: Some("orca:".to_owned()),
                level: Some(LogLevel::Warn),
                limit: Some(200),
            },
        ] {
            let push = to_push(&query).unwrap();
            assert_eq!(push.method, PUSH_METHOD);
            assert_eq!(of_push(&push), Some(Ok(query)));
        }
    }

    #[test]
    fn a_query_out_of_range_is_not_pushed() {
        for query in [
            LogQuery {
                limit: Some(0),
                ..LogQuery::default()
            },
            LogQuery {
                limit: Some(201),
                ..LogQuery::default()
            },
            LogQuery {
                source: Some(String::new()),
                ..LogQuery::default()
            },
        ] {
            assert!(to_push(&query).is_err());
        }
    }

    #[test]
    fn another_method_is_left_to_the_other_handlers() {
        assert_eq!(of_push(&request("log.write", json!({}))), None);
        assert_eq!(of_push(&request("todo.tasks", Value::Null)), None);
    }

    #[test]
    fn a_request_that_cannot_be_read_is_refused_without_quoting_it() {
        for params in [
            json!({"environment": "pc-b"}),
            json!({"source": "orca", "path": "pc-b"}),
            json!({"level": "fatal"}),
            json!({"level": 1}),
            json!({"limit": "pc-b"}),
            json!({"limit": -5}),
            json!("pc-b"),
            Value::Null,
        ] {
            let reason = of_push(&request(PUSH_METHOD, params)).unwrap().unwrap_err();
            assert_eq!(reason, UNREADABLE_REQUEST);
        }
    }

    #[test]
    fn an_answer_that_fits_keeps_every_line_in_order() {
        let entries = vec![entry(2, "b".to_owned()), entry(1, "a".to_owned())];
        let value = answer(entries.clone()).unwrap();
        assert_eq!(value, json!({ "entries": entries }));
    }

    #[test]
    fn an_answer_over_the_limit_drops_the_oldest_lines_until_it_fits() {
        let big = "x".repeat(100_000);
        let entries: Vec<LogEntry> = (0..20).rev().map(|n| entry(n, big.clone())).collect();
        let value = answer(entries.clone()).unwrap();
        let kept = value["entries"].as_array().unwrap();
        assert!(value.to_string().len() <= MAX_RESULT);
        assert!(kept.len() < entries.len());
        assert!(
            json!({ "entries": &entries[..kept.len() + 1] })
                .to_string()
                .len()
                > MAX_RESULT,
            "one more line would not fit"
        );
        for (kept, original) in kept.iter().zip(&entries) {
            assert_eq!(kept["time"], original.time);
        }
    }

    #[test]
    fn the_size_counted_is_the_size_of_the_json_sent() {
        let entries: Vec<LogEntry> = (0..3).map(|n| entry(n, "あ\"\n".repeat(10))).collect();
        let counted = EMPTY_ANSWER_LEN
            + entries
                .iter()
                .map(|e| serde_json::to_string(e).unwrap().len())
                .sum::<usize>()
            + 2;
        assert_eq!(counted, json!({ "entries": entries }).to_string().len());
    }

    #[tokio::test]
    async fn the_app_answers_its_own_log_filtered_by_the_query_and_checks_it_again() {
        let dir = std::env::temp_dir().join(format!("log-push-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        app_log::write(&dir, LogLevel::Info, "orca:tab", "first").unwrap();
        app_log::write(&dir, LogLevel::Error, "orca:files", "second").unwrap();
        app_log::write(&dir, LogLevel::Error, "slack", "third").unwrap();
        let query = LogQuery {
            source: Some("orca".to_owned()),
            level: Some(LogLevel::Error),
            limit: None,
        };
        let value = answer_for(&dir, Ok(query)).await.unwrap();
        let entries = value["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["message"], "second");
        let empty = tempfile_free_dir("empty");
        assert_eq!(
            answer_for(&empty, Ok(LogQuery::default())).await.unwrap(),
            json!({"entries": []})
        );
        let out_of_range = LogQuery {
            limit: Some(0),
            ..LogQuery::default()
        };
        let error = answer_for(&dir, Ok(out_of_range)).await.unwrap_err();
        assert!(error.contains("にしてください"), "{error}");
        let error = answer_for(&dir, Err(UNREADABLE_REQUEST.to_owned()))
            .await
            .unwrap_err();
        assert_eq!(error, UNREADABLE_REQUEST);
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&empty).unwrap();
    }

    fn tempfile_free_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("log-push-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
}
