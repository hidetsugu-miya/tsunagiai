use serde::{Deserialize, Serialize};

use crate::{formation_server::PushRequest, screen_bridge::Fields};

/// The method of the push that a PC's `tsunagiai-mcp` gives the app to open a terminal in a pop-out window for a worktree (A-60), and the target of the screen bridge that does the same for the app of the PC the tool runs on.
pub const OPEN_METHOD: &str = "terminal.open";
pub const OPEN_TARGET: &str = "terminal-open";
/// The field that carries the environment to the screen that takes the request. Only the app puts it there (a push's connection tells the environment); a client of the screen bridge may not write it, so that a request of this PC's own is this machine's.
pub const OPEN_ENVIRONMENT: &str = "environment";

const NOT_WORKTREE: &str = "worktree のパスは、制御文字のない / から始まる絶対パスにしてください";
const BAD_COMMAND: &str = "実行できるコマンドは aws login --profile <プロファイル名> --remote（プロファイル名は半角英数字・_・- のみ）と orca account add --agent claude だけです";
const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
const AWS_LOGIN_PREFIX: &str = "aws login --profile ";
const AWS_LOGIN_SUFFIX: &str = " --remote";
const ORCA_ACCOUNT_ADD: &str = "orca account add --agent claude";

/// What a request to open a terminal names: the worktree and the command to run in it. The environment is not in it: the app knows it from the connection a push came through (a saved environment), and a request of this PC's own is this machine's.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TerminalParams {
    pub path: String,
    pub command: String,
}

/// Validates the worktree path and the command before anything is sent or accepted.
/// Only `aws login --profile {profile} --remote` (where `{profile}` is non-empty ASCII alphanumeric, `_`, or `-`, and does not start with `-`) and `orca account add --agent claude` (A-63, whole, with nothing appended) are allowed.
pub fn check_terminal_open(path: &str, command: &str) -> Result<(), String> {
    if !path.starts_with('/')
        || path.len() > crate::orca_files::MAX_PATH
        || path.chars().any(char::is_control)
    {
        return Err(NOT_WORKTREE.into());
    }
    if command == ORCA_ACCOUNT_ADD {
        return Ok(());
    }
    let Some(profile) = command
        .strip_prefix(AWS_LOGIN_PREFIX)
        .and_then(|rest| rest.strip_suffix(AWS_LOGIN_SUFFIX))
    else {
        return Err(BAD_COMMAND.into());
    };
    if profile.is_empty()
        || profile.starts_with('-')
        || !profile
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(BAD_COMMAND.into());
    }
    Ok(())
}

pub fn terminal_push(path: &str, command: &str) -> Result<PushRequest, String> {
    check_terminal_open(path, command)?;
    Ok(PushRequest {
        method: OPEN_METHOD.into(),
        params: serde_json::to_value(TerminalParams {
            path: path.into(),
            command: command.into(),
        })
        .map_err(|e| e.to_string())?,
    })
}

pub fn terminal_fields(path: &str, command: &str) -> Result<Fields, String> {
    check_terminal_open(path, command)?;
    Ok(Fields::from([
        ("path".to_owned(), path.to_owned()),
        ("command".to_owned(), command.to_owned()),
    ]))
}

/// The reason quotes nothing of the request: what the PC sent is data (A-60).
pub fn terminal_fields_of_push(
    request: &PushRequest,
    environment: &str,
) -> Option<Result<Fields, String>> {
    if request.method != OPEN_METHOD {
        return None;
    }
    Some(
        serde_json::from_value::<TerminalParams>(request.params.clone())
            .map_err(|_| UNREADABLE_REQUEST.to_owned())
            .and_then(|p| terminal_fields(&p.path, &p.command))
            .map(|mut fields| {
                fields.insert(OPEN_ENVIRONMENT.to_owned(), environment.to_owned());
                fields
            }),
    )
}

/// Both are fixed words of ours, never what a request held.
pub fn terminal_failed(pushed: &str, local: &str) -> String {
    format!(
        "端末を開けませんでした。保存した環境の PC のサーバー: {pushed}。この PC のつなぎAI: {local}"
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn check_terminal_open_accepts_only_the_two_allowed_commands_with_valid_path_and_profile() {
        let good_path = "/Users/a/ws/app";
        for command in [
            "orca account add --agent claude",
            "aws login --profile dev --remote",
            "aws login --profile prod_1-a --remote",
            "aws login --profile A0 --remote",
            "aws login --profile _-09azAZ --remote",
        ] {
            assert!(check_terminal_open(good_path, command).is_ok(), "{command}");
            assert!(terminal_push(good_path, command).is_ok(), "{command}");
            assert!(terminal_fields(good_path, command).is_ok(), "{command}");
        }

        for bad_command in [
            "",
            "orca account add",
            "orca account add --agent",
            "orca account add --agent codex",
            "orca account add --agent claude --label main",
            "orca account add --agent claude ",
            " orca account add --agent claude",
            "orca account add --agent  claude",
            "orca account add --agent Claude",
            "orca account add --agent claude\n",
            "orca account add --agent claude;id",
            "orca account add --agent claude && id",
            "orca account list --agent claude",
            "orca account select --agent claude --account system",
            "aws login --remote",
            "aws login --profile -dev --remote",
            "aws login --profile --remote",
            "aws login --profile  --remote",
            "aws login --profile dev",
            "aws login --profile dev --remote ",
            " aws login --profile dev --remote",
            "aws login --profile  dev --remote",
            "aws login --profile dev  --remote",
            "aws login --profile dev --remote\n",
            "aws login --profile dev\n --remote",
            "aws login --profile dev\0 --remote",
            "aws login --profile dev;id --remote",
            "aws login --profile dev --remote; id",
            "aws login --profile $(id) --remote",
            "aws login --profile `id` --remote",
            "aws login --profile dev|cat --remote",
            "aws login --profile dev& --remote",
            "aws login --profile dev.1 --remote",
            "aws login --profile dev/1 --remote",
            "aws login --profile 日本 --remote",
            "aws login --profile dev --region us-east-1 --remote",
            "aws sso login --profile dev",
            "sh -c 'aws login --profile dev --remote'",
        ] {
            assert_eq!(
                check_terminal_open(good_path, bad_command).unwrap_err(),
                BAD_COMMAND,
                "{bad_command:?}"
            );
            assert_eq!(
                terminal_push(good_path, bad_command).unwrap_err(),
                BAD_COMMAND,
                "{bad_command:?}"
            );
            assert_eq!(
                terminal_fields(good_path, bad_command).unwrap_err(),
                BAD_COMMAND,
                "{bad_command:?}"
            );
        }

        for bad_path in ["", "w/app", "relative", "/w/a\nb", "/w/a\0b", "/w/a\x1bb"] {
            assert_eq!(
                check_terminal_open(bad_path, "aws login --profile dev --remote").unwrap_err(),
                NOT_WORKTREE,
                "{bad_path:?}"
            );
        }

        let max_path = format!("/{}", "a".repeat(crate::orca_files::MAX_PATH - 1));
        assert!(check_terminal_open(&max_path, "aws login --profile dev --remote").is_ok());
        assert_eq!(
            check_terminal_open(&format!("{max_path}a"), "aws login --profile dev --remote")
                .unwrap_err(),
            NOT_WORKTREE
        );
    }

    #[test]
    fn terminal_push_and_fields_of_push_roundtrip_and_force_connection_environment() {
        let push = terminal_push("/Users/a/ws/app", "aws login --profile dev-1 --remote").unwrap();
        assert_eq!(push.method, OPEN_METHOD);
        assert_eq!(
            push.params,
            json!({
                "path": "/Users/a/ws/app",
                "command": "aws login --profile dev-1 --remote",
            })
        );
        let fields = terminal_fields_of_push(&push, "pc-a").unwrap().unwrap();
        assert_eq!(
            fields,
            Fields::from([
                (
                    "command".to_owned(),
                    "aws login --profile dev-1 --remote".to_owned()
                ),
                ("environment".to_owned(), "pc-a".to_owned()),
                ("path".to_owned(), "/Users/a/ws/app".to_owned()),
            ])
        );
        assert_eq!(OPEN_TARGET, "terminal-open");
        assert_eq!(OPEN_ENVIRONMENT, "environment");
    }

    #[test]
    fn terminal_fields_of_push_ignores_other_methods_and_rejects_bad_or_extra_fields_without_quoting(
    ) {
        let other = PushRequest {
            method: "preview.open".into(),
            params: json!({"path": "/w", "relative": "a.html"}),
        };
        assert!(terminal_fields_of_push(&other, "pc-a").is_none());

        // Attempting to spoof environment in params is rejected by deny_unknown_fields.
        let spoofed = PushRequest {
            method: OPEN_METHOD.into(),
            params: json!({
                "path": "/w/app",
                "command": "aws login --profile dev --remote",
                "environment": "spoofed-env",
            }),
        };
        let err = terminal_fields_of_push(&spoofed, "pc-a")
            .unwrap()
            .unwrap_err();
        assert_eq!(err, UNREADABLE_REQUEST);
        assert!(!err.contains("spoofed-env"), "{err}");

        // Invalid command is rejected without quoting the command.
        let bad_cmd = PushRequest {
            method: OPEN_METHOD.into(),
            params: json!({
                "path": "/w/app",
                "command": "rm -rf /secret-token",
            }),
        };
        let err = terminal_fields_of_push(&bad_cmd, "pc-a")
            .unwrap()
            .unwrap_err();
        assert_eq!(err, BAD_COMMAND);
        assert!(!err.contains("secret-token"), "{err}");

        // Invalid path is rejected without quoting the path.
        let bad_path = PushRequest {
            method: OPEN_METHOD.into(),
            params: json!({
                "path": "relative/secret-dir",
                "command": "aws login --profile dev --remote",
            }),
        };
        let err = terminal_fields_of_push(&bad_path, "pc-a")
            .unwrap()
            .unwrap_err();
        assert_eq!(err, NOT_WORKTREE);
        assert!(!err.contains("secret-dir"), "{err}");
    }

    #[test]
    fn terminal_failed_says_what_each_way_answered() {
        let text = terminal_failed("サーバーが動いていません", "つなぎAIが動いていません");
        assert!(text.contains("サーバーが動いていません"), "{text}");
        assert!(text.contains("つなぎAIが動いていません"), "{text}");
        assert!(text.contains("端末を開けませんでした"), "{text}");
    }
}
