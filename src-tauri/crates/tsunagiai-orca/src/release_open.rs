use std::process::{Command, Stdio};

use crate::{
    formation_server::PushRequest, orca::blocking, orca_files::MAX_PATH, screen_bridge::Fields,
};

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to open the terminal of the release (A-60), and the target of the screen bridge that does the same for the app of the PC the tool runs on.
pub const OPEN_METHOD: &str = "release.open";
pub const OPEN_TARGET: &str = "release-open";

const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
const EXTRA_FIELDS: &str = "この依頼に欄はありません";
const BAD_PATH: &str = "フォルダのパスが正しくありません";
const TOO_MANY: &str = "チェックアウトの数が多すぎます";
/// The checkouts the screen offers are the main worktrees of the list, one for each project.
pub const MAX_CHECKOUTS: usize = 256;
const REPOSITORY: &str = "hidetsugu-miya/tsunagiai";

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

/// Whether the `origin` URL names this repository: only the two forms of GitHub, each with or without `.git`.
pub fn is_release_remote(url: &str) -> bool {
    let named = |rest: &str| rest == REPOSITORY || rest.strip_suffix(".git") == Some(REPOSITORY);
    url.strip_prefix("https://github.com/").is_some_and(named)
        || url.strip_prefix("git@github.com:").is_some_and(named)
}

/// The paths come from the screen, which takes them from Orca's list; they are checked again before git is run in them.
pub fn check_checkouts(paths: &[String]) -> Result<(), String> {
    if paths.len() > MAX_CHECKOUTS {
        return Err(TOO_MANY.to_owned());
    }
    if paths
        .iter()
        .any(|p| !p.starts_with('/') || p.len() > MAX_PATH || p.chars().any(char::is_control))
    {
        return Err(BAD_PATH.to_owned());
    }
    Ok(())
}

/// Reads the config of the checkout only, so no network is touched.
fn origin_url(path: &str) -> Option<String> {
    let out = Command::new("git")
        .args(["-C", path, "config", "--get", "remote.origin.url"])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// The first checkout whose `origin` is this repository, in the order given.
pub fn release_checkout_of(paths: &[String]) -> Option<String> {
    paths
        .iter()
        .find(|p| origin_url(p).is_some_and(|url| is_release_remote(&url)))
        .cloned()
}

/// A-60 (#2550): which of the main worktrees of this Mac's list is the checkout to release from. The screen asks once, and runs no terminal when the answer is none.
#[tauri::command]
pub async fn orca_release_checkout(paths: Vec<String>) -> Result<Option<String>, String> {
    check_checkouts(&paths)?;
    blocking(move || release_checkout_of(&paths)).await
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
    fn only_this_repository_on_github_is_the_release_remote() {
        for url in [
            "https://github.com/hidetsugu-miya/tsunagiai",
            "https://github.com/hidetsugu-miya/tsunagiai.git",
            "git@github.com:hidetsugu-miya/tsunagiai",
            "git@github.com:hidetsugu-miya/tsunagiai.git",
        ] {
            assert!(is_release_remote(url), "{url}");
        }
        for url in [
            "",
            "https://github.com/other/tsunagiai",
            "https://github.com/hidetsugu-miya/tsunagiai-x",
            "https://github.com/hidetsugu-miya/tsunagiai/extra",
            "https://github.com/hidetsugu-miya/tsunagiai.git.git",
            "https://example.com/hidetsugu-miya/tsunagiai",
            "git@example.com:hidetsugu-miya/tsunagiai.git",
            "ssh://git@github.com/hidetsugu-miya/tsunagiai.git",
            "http://github.com/hidetsugu-miya/tsunagiai",
            "https://github.com/hidetsugu-miya/tsunagiai ",
        ] {
            assert!(!is_release_remote(url), "{url}");
        }
    }

    #[test]
    fn the_checkouts_are_absolute_clean_and_few() {
        let paths = |items: &[&str]| items.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert!(check_checkouts(&[]).is_ok());
        assert!(check_checkouts(&paths(&["/work/a", "/work/b"])).is_ok());
        for bad in ["work/a", "-C", "/work/a\nb", "/work/a\u{7f}", ""] {
            assert_eq!(
                check_checkouts(&paths(&[bad])),
                Err(BAD_PATH.to_owned()),
                "{bad:?}"
            );
        }
        let long = format!("/{}", "a".repeat(MAX_PATH));
        assert!(check_checkouts(&[long]).is_err());
        let many = vec!["/work/a".to_owned(); MAX_CHECKOUTS + 1];
        assert_eq!(check_checkouts(&many), Err(TOO_MANY.to_owned()));
    }

    #[test]
    fn the_checkout_of_this_repository_is_found_among_others_and_folders_that_are_none() {
        let root =
            std::env::temp_dir().join(format!("tsunagiai-release-open-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let made = |name: &str, origin: Option<&str>| {
            let dir = root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let git = |args: &[&str]| {
                assert!(Command::new("git")
                    .arg("-C")
                    .arg(&dir)
                    .args(args)
                    .output()
                    .unwrap()
                    .status
                    .success());
            };
            git(&["init", "-q"]);
            if let Some(url) = origin {
                git(&["remote", "add", "origin", url]);
            }
            dir.to_string_lossy().into_owned()
        };
        let no_origin = made("no-origin", None);
        let other = made("other", Some("https://github.com/other/tsunagiai.git"));
        let ours = made("ours", Some("git@github.com:hidetsugu-miya/tsunagiai.git"));
        let nowhere = root.join("none").to_string_lossy().into_owned();
        let found = release_checkout_of(&[
            nowhere.clone(),
            no_origin.clone(),
            other.clone(),
            ours.clone(),
        ]);
        assert_eq!(found, Some(ours));
        assert_eq!(release_checkout_of(&[nowhere, no_origin, other]), None);
        assert_eq!(release_checkout_of(&[]), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn release_failed_says_what_each_way_answered() {
        let text = release_failed("サーバーが動いていません", "つなぎAIが動いていません");
        assert!(text.contains("サーバーが動いていません"), "{text}");
        assert!(text.contains("つなぎAIが動いていません"), "{text}");
        assert!(text.contains("リリースの端末を開けませんでした"), "{text}");
    }
}
