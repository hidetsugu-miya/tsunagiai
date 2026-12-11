use std::{
    path::Path,
    process::{Command, Stdio},
};

use serde::{Deserialize, Serialize};

use crate::{
    formation_server::PushRequest,
    orca::{self, blocking},
    orca_files::MAX_PATH,
    orca_preview::check_terminal,
    project_groups::{self, Caller, GroupOp, Located, ProjectGroup},
    screen_bridge::Fields,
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

/// What the request names: only the terminal of the AI that asks (`ORCA_TERMINAL_HANDLE`, none when it has no terminal of Orca), whose project group the release terminal opens in. The app picks the checkout and the command itself, and the environment is not in it: the app knows it from the connection a push came through.
#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReleaseParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    terminal: Option<String>,
}

/// The fields of the screen bridge's target: the terminal, and the environment that only the app puts there.
const TERMINAL_FIELD: &str = "terminal";
pub const OPEN_ENVIRONMENT: &str = "environment";

pub fn release_push(terminal: Option<&str>) -> Result<PushRequest, String> {
    let terminal = checked(terminal)?;
    Ok(PushRequest {
        method: OPEN_METHOD.into(),
        params: serde_json::to_value(ReleaseParams { terminal }).map_err(|e| e.to_string())?,
    })
}

pub fn release_fields(terminal: Option<&str>) -> Result<Fields, String> {
    let mut fields = Fields::new();
    if let Some(terminal) = checked(terminal)? {
        fields.insert(TERMINAL_FIELD.to_owned(), terminal);
    }
    Ok(fields)
}

fn checked(terminal: Option<&str>) -> Result<Option<String>, String> {
    terminal
        .filter(|v| !v.is_empty())
        .map(|t| check_terminal(t).map(|()| t.to_owned()))
        .transpose()
}

/// A client of the screen bridge may write the terminal and no other field: the environment is the app's to name, from the connection of a push, so that a request of this PC's own is this machine's (A-60).
pub fn check_release_open(fields: &Fields) -> Result<(), String> {
    for (name, value) in fields {
        if name != TERMINAL_FIELD {
            return Err(EXTRA_FIELDS.to_owned());
        }
        check_terminal(value)?;
    }
    Ok(())
}

/// `None` for any other method, which is left to the other handlers. The request's own environment and any other field are refused, and the environment of the fields is the connection's. The reason quotes nothing of the request: what the PC sent is data.
pub fn release_fields_of_push(
    request: &PushRequest,
    environment: &str,
) -> Option<Result<Fields, String>> {
    (request.method == OPEN_METHOD).then(|| {
        let params = match &request.params {
            serde_json::Value::Null => ReleaseParams::default(),
            // A list also reads as a struct, so only an object is taken.
            other @ serde_json::Value::Object(_) => {
                serde_json::from_value::<ReleaseParams>(other.clone())
                    .map_err(|_| UNREADABLE_REQUEST.to_owned())?
            }
            _ => return Err(UNREADABLE_REQUEST.to_owned()),
        };
        let mut fields = release_fields(params.terminal.as_deref())?;
        fields.insert(OPEN_ENVIRONMENT.to_owned(), environment.to_owned());
        Ok(fields)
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

/// The group that holds the worktree of `at`: the one that names its own path, else the one that names its project's main worktree, as the screen takes it (`worktreeGroup` of `ts/project-groups.ts`, `Located::place`).
pub fn caller_group(groups: &[ProjectGroup], at: &Located) -> Option<String> {
    let named = |path: &str| {
        groups.iter().find(|g| {
            g.projects
                .iter()
                .any(|p| p.environment == at.environment && p.path == path)
        })
    };
    named(&at.worktree)
        .or_else(|| at.paths.first().and_then(|main| named(main)))
        .map(|g| g.name.clone())
}

/// Call it in a thread of `blocking`. A terminal that Orca does not list, or whose project is in no group, has none.
fn read_caller_group(
    dir: &Path,
    environment: Option<&str>,
    terminal: &str,
) -> Result<Option<String>, String> {
    check_terminal(terminal)?;
    let Some(at) = orca::read_located_terminal(environment, terminal)? else {
        return Ok(None);
    };
    let groups = project_groups::run(dir, Caller::This { environment: None }, &GroupOp::List)?;
    Ok(caller_group(&groups, &at))
}

/// A-60: the project group of the session that asked for the release, from the terminal that the request named and the place it is in (the screen takes both from the request, and a saved environment's PC names its own). The screen opens the release terminal in that group.
#[tauri::command]
pub async fn orca_release_group(
    app: tauri::AppHandle,
    terminal: String,
    environment: Option<String>,
) -> Result<Option<String>, String> {
    let dir = crate::auth::config_dir(&app)?;
    blocking(move || read_caller_group(&dir, environment.as_deref(), &terminal)).await?
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const TERMINAL: &str = "term_0e0f1a2b";

    fn push_of(method: &str, params: serde_json::Value) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params,
        }
    }

    #[test]
    fn a_request_with_no_terminal_carries_no_params_and_only_the_connections_environment() {
        let push = release_push(None).unwrap();
        assert_eq!(push.method, "release.open");
        assert_eq!(push.params, json!({}));
        assert_eq!(OPEN_TARGET, "release-open");
        assert_eq!(release_fields(None), Ok(Fields::new()));
        assert_eq!(release_fields(Some("")), Ok(Fields::new()));
        assert_eq!(
            release_fields_of_push(&push, "pc-a"),
            Some(Ok(Fields::from([(
                "environment".to_owned(),
                "pc-a".to_owned()
            )])))
        );
    }

    #[test]
    fn the_terminal_of_the_caller_goes_with_the_request_and_comes_out_with_the_environment_of_the_connection(
    ) {
        let push = release_push(Some(TERMINAL)).unwrap();
        assert_eq!(push.params, json!({"terminal": TERMINAL}));
        assert_eq!(
            release_fields(Some(TERMINAL)),
            Ok(Fields::from([("terminal".to_owned(), TERMINAL.to_owned())]))
        );
        for pc in ["pc-a", "pc-b"] {
            assert_eq!(
                release_fields_of_push(&push, pc),
                Some(Ok(Fields::from([
                    ("environment".to_owned(), pc.to_owned()),
                    ("terminal".to_owned(), TERMINAL.to_owned()),
                ])))
            );
        }
        for bad in ["term_", "x", "term_a b", "term_../x"] {
            assert!(release_push(Some(bad)).is_err(), "{bad}");
            assert!(release_fields(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_push_with_anything_else_in_its_params_or_of_another_method_is_not_taken() {
        assert_eq!(
            release_fields_of_push(&push_of("terminal.open", json!({})), "pc-a"),
            None
        );
        for params in [
            json!({"environment": "other-pc"}),
            json!({"terminal": TERMINAL, "environment": "other-pc"}),
            json!({"command": "secret-word"}),
            json!({"terminal": 1}),
            json!("release-open"),
            json!([]),
        ] {
            let reason = release_fields_of_push(&push_of(OPEN_METHOD, params), "pc-a")
                .unwrap()
                .unwrap_err();
            assert_eq!(reason, UNREADABLE_REQUEST);
        }
        let bad_terminal = push_of(OPEN_METHOD, json!({"terminal": "secret-word"}));
        let reason = release_fields_of_push(&bad_terminal, "pc-a")
            .unwrap()
            .unwrap_err();
        assert!(!reason.contains("secret-word"), "{reason}");
    }

    #[test]
    fn a_write_of_the_terminal_alone_is_taken_and_any_other_field_is_refused() {
        assert!(check_release_open(&Fields::new()).is_ok());
        let terminal = Fields::from([("terminal".to_owned(), TERMINAL.to_owned())]);
        assert!(check_release_open(&terminal).is_ok());
        for name in ["environment", "path", "command"] {
            let fields = Fields::from([(name.to_owned(), "x".to_owned())]);
            assert_eq!(check_release_open(&fields).unwrap_err(), EXTRA_FIELDS);
            let mut with_terminal = terminal.clone();
            with_terminal.insert(name.to_owned(), "x".to_owned());
            assert_eq!(
                check_release_open(&with_terminal).unwrap_err(),
                EXTRA_FIELDS
            );
        }
        let bad = Fields::from([("terminal".to_owned(), "not-a-terminal".to_owned())]);
        assert!(check_release_open(&bad).is_err());
    }

    fn group(name: &str, paths: &[&str], environment: Option<&str>) -> ProjectGroup {
        ProjectGroup {
            name: name.to_owned(),
            color: "blue".to_owned(),
            projects: paths
                .iter()
                .map(|path| project_groups::GroupProject {
                    environment: environment.map(str::to_owned),
                    path: (*path).to_owned(),
                })
                .collect(),
        }
    }

    fn located(environment: Option<&str>, worktree: &str, paths: &[&str]) -> Located {
        Located {
            environment: environment.map(str::to_owned),
            name: "app".to_owned(),
            paths: paths.iter().map(|p| (*p).to_owned()).collect(),
            worktree: worktree.to_owned(),
        }
    }

    #[test]
    fn the_group_of_the_caller_is_the_one_that_names_its_worktree_else_the_one_of_its_main_worktree(
    ) {
        let groups = [
            group("main", &["/w/app"], None),
            group("side", &["/w/app-feat"], None),
            group("far", &["/w/app"], Some("pc-a")),
        ];
        let at = |environment, worktree| {
            caller_group(
                &groups,
                &located(
                    environment,
                    worktree,
                    &["/w/app", "/w/app-feat", "/w/app-b"],
                ),
            )
        };
        assert_eq!(at(None, "/w/app"), Some("main".to_owned()));
        assert_eq!(at(None, "/w/app-feat"), Some("side".to_owned()));
        assert_eq!(at(None, "/w/app-b"), Some("main".to_owned()));
        assert_eq!(at(Some("pc-a"), "/w/app-b"), Some("far".to_owned()));
        assert_eq!(at(Some("pc-b"), "/w/app-b"), None);
        assert_eq!(
            caller_group(&[], &located(None, "/w/app", &["/w/app"])),
            None
        );
        assert_eq!(
            caller_group(&groups, &located(None, "/w/other", &["/w/other"])),
            None
        );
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
