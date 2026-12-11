use crate::{formation_server::PushRequest, screen_bridge::Fields};

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to open the terminal of the release (A-60), and the target of the screen bridge that does the same for the app of the PC the tool runs on.
pub const OPEN_METHOD: &str = "release.open";
pub const OPEN_TARGET: &str = "release-open";

const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
const EXTRA_FIELDS: &str = "この依頼に欄はありません";

/// The request names nothing: the app picks the checkout and the command itself, and never takes an environment, not even from the connection a push came through.
pub fn release_push() -> PushRequest {
    PushRequest {
        method: OPEN_METHOD.into(),
        params: serde_json::json!({}),
    }
}

/// A client of the screen bridge may write no field to the target: what the request carries is data it cannot ask for.
pub fn check_release_open(fields: &Fields) -> Result<(), String> {
    if fields.is_empty() {
        Ok(())
    } else {
        Err(EXTRA_FIELDS.to_owned())
    }
}

/// `None` for any other method, which is left to the other handlers. The reason quotes nothing of the request: what the PC sent is data.
pub fn release_fields_of_push(request: &PushRequest) -> Option<Result<Fields, String>> {
    (request.method == OPEN_METHOD).then(|| match &request.params {
        serde_json::Value::Null => Ok(Fields::new()),
        serde_json::Value::Object(map) if map.is_empty() => Ok(Fields::new()),
        _ => Err(UNREADABLE_REQUEST.to_owned()),
    })
}

/// Both are fixed words of ours, never what a request held.
pub fn release_failed(pushed: &str, local: &str) -> String {
    format!(
        "リリースの端末を開けませんでした。保存した環境の PC のサーバー: {pushed}。この PC のつなぎAI: {local}"
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_push_carries_no_params_and_becomes_a_write_of_no_fields() {
        let push = release_push();
        assert_eq!(push.method, "release.open");
        assert_eq!(push.params, json!({}));
        assert_eq!(OPEN_TARGET, "release-open");
        assert_eq!(release_fields_of_push(&push), Some(Ok(Fields::new())));
    }

    #[test]
    fn a_push_with_anything_in_its_params_or_of_another_method_is_not_taken() {
        let with = |method: &str, params: serde_json::Value| PushRequest {
            method: method.to_owned(),
            params,
        };
        assert_eq!(
            release_fields_of_push(&with("terminal.open", json!({}))),
            None
        );
        for params in [
            json!({"environment": "other-pc"}),
            json!({"command": "secret-word"}),
            json!("release-open"),
            json!([]),
        ] {
            let reason = release_fields_of_push(&with(OPEN_METHOD, params))
                .unwrap()
                .unwrap_err();
            assert_eq!(reason, UNREADABLE_REQUEST);
        }
    }

    #[test]
    fn a_write_with_a_field_is_refused_and_one_with_none_is_taken() {
        assert!(check_release_open(&Fields::new()).is_ok());
        for name in ["environment", "path", "command"] {
            let fields = Fields::from([(name.to_owned(), "x".to_owned())]);
            assert_eq!(check_release_open(&fields).unwrap_err(), EXTRA_FIELDS);
        }
    }

    #[test]
    fn release_failed_says_what_each_way_answered() {
        let text = release_failed("サーバーが動いていません", "つなぎAIが動いていません");
        assert!(text.contains("サーバーが動いていません"), "{text}");
        assert!(text.contains("つなぎAIが動いていません"), "{text}");
        assert!(text.contains("リリースの端末を開けませんでした"), "{text}");
    }
}
