//! What the Orca screens and the server of a saved environment's PC share (A-6, A-9, A-33): the name of this Mac's environment (`LOCAL`), the saved environments of `orca environment list`, the checks of a first instruction, of a Claude Code profile name and of an id that Orca gave, and the arguments that close a terminal.
//! Every command of Orca is run with an argument list, never through a shell, and what it prints is data.

use serde_json::Value;

use crate::orca;

/// The environment of this Mac: the CLI's own `--environment=local`, which is this machine's Orca whatever `ORCA_ENVIRONMENT` holds. A saved environment is named by its name (or its id) in `orca environment list`.
pub const LOCAL: &str = "local";
const PROMPT_LIMIT: usize = 20_000;

/// Orca's floating terminal: it belongs to no repository and opens in the home folder of its PC. The terminals that place and start the server of a saved environment's PC are made in it (`formation_remote`).
pub(crate) const FLOATING_WORKTREE: &str = "global-floating-terminal";

/// The first instruction as it is sent: 1 to 20,000 characters, not only blanks, and with no NUL (an argument cannot hold one). The characters that are hidden or act as controls in a terminal are taken out first, as A-9 does for a card (`orca_handoff::without_hidden`: C0 controls other than the line break and the tab, DEL, zero-width, bidi and tag characters) and the C1 controls (U+0080 to U+009F) too, so the text typed into a terminal holds no escape or hidden text.
pub fn check_prompt(prompt: &str) -> Result<String, String> {
    if prompt.contains('\0') {
        return Err("最初の指示に NUL は使えません".into());
    }
    let clean: String = crate::orca_handoff::without_hidden(prompt)
        .chars()
        .filter(|c| !('\u{80}'..='\u{9f}').contains(c))
        .collect();
    let count = clean.chars().count();
    if clean.trim().is_empty() {
        return Err("最初の指示を書いてください".into());
    }
    if count > PROMPT_LIMIT {
        return Err(format!(
            "最初の指示は {PROMPT_LIMIT} 文字までです（今は {count} 文字）"
        ));
    }
    Ok(clean)
}

/// A saved environment of `orca environment list`: the name and the id the CLI takes as `--environment`.
#[derive(Debug, Clone, PartialEq)]
struct Environment {
    id: String,
    name: String,
}

/// The saved environments of `orca environment list` (its `result`): an entry is a name, or an object with a `name` and an `id`, either of which stands for the other when it is missing.
fn environments_listed(result: &Value) -> Vec<Environment> {
    result["environments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let (id, name) = match e {
                Value::String(name) if !name.trim().is_empty() => {
                    (Some(name.as_str()), Some(name.as_str()))
                }
                Value::Object(_) => (orca::text_of(e, "id"), orca::text_of(e, "name")),
                _ => return None,
            };
            let (id, name) = (id.or(name)?, name.or(id)?);
            Some(Environment {
                id: id.to_owned(),
                name: name.to_owned(),
            })
        })
        .collect()
}

/// Whether no saved environment has the name or the id `wanted` (an environment that is not `local` and is in none of `saved`), as against one that fits two of them.
fn environment_is_gone(saved: &[Environment], wanted: &str) -> bool {
    wanted != LOCAL
        && !saved
            .iter()
            .any(|e| !wanted.is_empty() && (e.name == wanted || e.id == wanted))
}

/// `orca environment list` answers from this machine's pairing store and refuses `--environment`.
fn environment_list_args() -> Vec<String> {
    orca::args_of(&["environment", "list", "--json"])
}

/// Every command is run against its environment: `--environment=NAME` after its own arguments, `local` for this Mac.
fn on(args: Vec<String>, environment: &str) -> Vec<String> {
    orca::with_environment(args, Some(environment))
}

/// Whether `id` is an id that Orca's orchestration gave (`run_...`, `task_...`, `ctx_...`): a letter or a digit first, then letters, digits, `_` and `-`, at most 64. The ids come back from the CLI or from the environment of a terminal, so they are checked again before they go into an argument.
pub(crate) fn check_orca_id(id: &str) -> Result<(), String> {
    if id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Ok(())
    } else {
        Err(format!(
            "Orca の orchestration の id が正しくありません: {id}"
        ))
    }
}

pub(crate) fn terminal_close_args(handle: &str, environment: &str) -> Vec<String> {
    let mut args = orca::args_of(&["terminal", "close", "--terminal"]);
    args.extend([handle.into(), "--json".into()]);
    on(args, environment)
}

pub(crate) fn orca_read(args: &[String]) -> Result<Value, String> {
    orca::call(args, orca::READ_TIMEOUT).map_err(orca::message_of)
}

/// Whether `environment` is gone from `orca environment list` (a list that cannot be read does not say it is).
fn environment_gone(read: &dyn Fn(&[String]) -> Result<Value, String>, environment: &str) -> bool {
    read(&environment_list_args())
        .is_ok_and(|list| environment_is_gone(&environments_listed(&list), environment))
}

/// Whether `environment` is gone from `orca environment list` now (a list that cannot be read does not say it is).
pub(crate) fn environment_gone_now(environment: &str) -> bool {
    environment_gone(&orca_read, environment)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_prompt_is_one_to_twenty_thousand_characters() {
        assert!(check_prompt("あ").is_ok());
        assert!(check_prompt(&"あ".repeat(20_000)).is_ok());
        assert!(check_prompt(&"あ".repeat(20_001))
            .unwrap_err()
            .contains("20000"));
        for bad in ["", "  \n\t", "a\0b"] {
            assert!(check_prompt(bad).is_err(), "{bad:?}");
        }
        assert!(check_prompt("-- --help").is_ok());
    }

    #[test]
    fn a_prompt_is_sent_without_hidden_text_or_controls_and_keeps_its_lines() {
        let sent = check_prompt(
            "一行目\n\t二行目\u{1b}[31m\u{200b}x\u{202e}y\u{7f}\u{85}\u{9b}z\u{e0041}",
        )
        .unwrap();
        assert_eq!(sent, "一行目\n\t二行目[31mxyz");
        assert_eq!(check_prompt("  go  ").unwrap(), "  go  ");
        // A text that is only hidden is blank.
        for blank in ["\u{1b}", "\u{85}\u{200b}", " \u{9f} "] {
            assert!(
                check_prompt(blank).unwrap_err().contains("書いてください"),
                "{blank:?}"
            );
        }
        // The limit counts what is sent.
        assert!(check_prompt(&format!("{}\u{1b}", "あ".repeat(20_000))).is_ok());
    }

    #[test]
    fn an_id_that_orca_gave_is_checked_before_it_is_used() {
        assert!(check_orca_id("ctx_a216846d92ef").is_ok());
        for bad in ["", "a b", "--run=x", "-x", "ctx/1", &"x".repeat(65)] {
            assert!(check_orca_id(bad).is_err(), "{bad}");
        }
    }

    fn saved(entries: &[(&str, &str)]) -> Vec<Environment> {
        entries
            .iter()
            .map(|(id, name)| Environment {
                id: (*id).into(),
                name: (*name).into(),
            })
            .collect()
    }

    #[test]
    fn the_saved_environments_are_read_by_name_and_id() {
        let result = json!({"environments": [
            "plain",
            {"id": "e1", "name": "mac-studio", "status": "connected"},
            {"id": "only-id"},
            {"name": "only-name"},
            {"id": "", "name": ""},
            {"status": "odd"},
            "  ",
            7,
        ]});
        assert_eq!(
            environments_listed(&result),
            saved(&[
                ("plain", "plain"),
                ("e1", "mac-studio"),
                ("only-id", "only-id"),
                ("only-name", "only-name")
            ])
        );
        assert!(environments_listed(&Value::Null).is_empty());
        assert!(environments_listed(&json!({"environments": {}})).is_empty());
    }

    #[test]
    fn the_file_and_the_cli_list_the_same_names_for_the_environments_that_have_a_pairing() {
        // `orca-environments.json` (read by `orca_link::environment_labels`, which the screens and the pushes use) and the `result` of `orca environment list` (read by `environments_listed`) name an environment alike: the name, else the id.
        let doc = json!({"environments": [
            {"id": "e1", "name": "mac-studio", "endpoints": []},
            {"id": "only-id", "endpoints": []},
            {"id": "e3", "name": "lab"},
            {"id": "e4", "name": "", "endpoints": []},
        ]});
        let cli: Vec<String> = environments_listed(&doc)
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(cli, ["mac-studio", "only-id", "lab", "e4"]);
        assert_eq!(crate::orca_link::environment_labels(&doc), cli);
        // They differ only where the file has no pairing to use: a bare name is left out, and a name given twice is one.
        let odd = json!({"environments": ["plain", {"name": "lab"}, {"name": "lab"}]});
        assert_eq!(environments_listed(&odd).len(), 3);
        assert_eq!(crate::orca_link::environment_labels(&odd), ["lab"]);
    }
}
