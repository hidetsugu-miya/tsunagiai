//! A-59 (#1939): a Claude Code starts a teammate in a project of this Mac (`teammate_start` of `tsunagiai-mcp`).
//!
//! The tool asks the app through `screen-bridge.sock` (`Request::TeammateStart`), and the app checks the request here (`check`) and starts Claude in the project with `orca::launch_teammate`: the same launch as the plus of the work pane (A-16), with the plugin of A-45, the first instruction `prompt` and the session name `name` (`claude -n`), so that the session shows as a tab of the development screen and the Claude Codes of this Mac find it with `ListAgents` and `SendMessage` (A-59).
//! The talk between the sessions is Claude Code's own; the app only starts the session. `check` and `start` are apart so that the launch of a saved environment's project (#1940) and of a group (#1941) call them too.

use serde::Serialize;

use crate::{formation, orca, project_groups};

/// The longest session name, in characters.
pub const NAME_LIMIT: usize = 64;
/// The fields of the answer of the socket: the name of the session and the project it was started in.
pub const NAME_FIELD: &str = "name";
pub const PROJECT_FIELD: &str = "project";

/// A request that passed `check`: the project as kept (no `/` at its end), the first instruction as it is sent (`formation::check_prompt`) and the name of the session.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    pub project: String,
    pub prompt: String,
    pub name: String,
}

/// The teammate that was started: what the caller sends `SendMessage` to. `environment` is `None` for this Mac.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Teammate {
    pub name: String,
    pub project: String,
    pub environment: Option<String>,
}

/// A session name: 1 to `NAME_LIMIT` characters with no control character, no backslash (a word of the command line that every login shell reads the same way, `orca::command_word`) and no `-` at its start (`claude -n` would read it as an option).
pub fn check_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let count = name.chars().count();
    if count == 0 || count > NAME_LIMIT || name.chars().any(|c| c.is_control() || c == '\\') {
        return Err(format!(
            "チームメイトの名前は、制御文字とバックスラッシュを含まない 1 から {NAME_LIMIT} 文字にしてください"
        ));
    }
    if name.starts_with('-') {
        return Err("チームメイトの名前は - で始められません".to_owned());
    }
    Ok(name.to_owned())
}

/// The name made from the project when none is given: the last part of its path (the characters `check_name` refuses are dropped and it is cut to `NAME_LIMIT`), or `teammate` when nothing is left.
pub fn default_name(project: &str) -> String {
    let last = project
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    let kept: String = last
        .chars()
        .filter(|c| !c.is_control() && *c != '\\')
        .take(NAME_LIMIT)
        .collect();
    check_name(kept.trim_start_matches('-')).unwrap_or_else(|_| "teammate".to_owned())
}

/// Checks a request before anything is started: the project is an absolute path (the app checks that Orca lists it when it starts), the prompt passes `formation::check_prompt`, and the name (the default when none) passes `check_name`.
pub fn check(project: &str, prompt: &str, name: Option<&str>) -> Result<Checked, String> {
    let project = project_groups::clean_path(project)?;
    let prompt = formation::check_prompt(prompt)?;
    let name = match name {
        Some(name) => check_name(name)?,
        None => default_name(&project),
    };
    Ok(Checked {
        project,
        prompt,
        name,
    })
}

/// Starts the teammate in `environment` (`None`: this Mac): the project must be one that Orca lists there, and nothing is started when it is not. Call it in a thread of `orca::blocking`.
pub fn start(checked: &Checked, environment: Option<&str>) -> Result<Teammate, String> {
    orca::launch_teammate(
        &checked.project,
        &checked.prompt,
        &checked.name,
        environment,
    )?;
    Ok(Teammate {
        name: checked.name.clone(),
        project: checked.project.clone(),
        environment: environment.map(str::to_owned),
    })
}

/// What the app does with a request of the socket: the checks, then the start in this Mac's project.
pub async fn start_here(
    project: &str,
    prompt: &str,
    name: Option<&str>,
) -> Result<Teammate, String> {
    let checked = check(project, prompt, name)?;
    orca::blocking(move || start(&checked, None)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_one_to_sixty_four_characters_without_control_characters_backslashes_or_a_leading_dash(
    ) {
        assert_eq!(check_name("  reviewer-1 ").unwrap(), "reviewer-1");
        assert_eq!(check_name("レビュー担当").unwrap(), "レビュー担当");
        assert_eq!(check_name("it's").unwrap(), "it's");
        assert!(check_name(&"a".repeat(NAME_LIMIT)).is_ok());
        for bad in [
            "",
            "   ",
            "a\nb",
            "a\u{1b}b",
            "a\\b",
            "-n",
            &"a".repeat(NAME_LIMIT + 1),
        ] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_default_name_is_the_last_part_of_the_project_and_always_passes_the_check() {
        assert_eq!(default_name("/w/tsunagiai/"), "tsunagiai");
        assert_eq!(default_name("/w/feat-A-59"), "feat-A-59");
        assert_eq!(default_name("/w/--x"), "x");
        assert_eq!(default_name("/"), "teammate");
        assert_eq!(default_name("/w/a\\b"), "ab");
        let long = format!("/w/{}", "b".repeat(100));
        assert_eq!(default_name(&long).chars().count(), NAME_LIMIT);
        for project in ["/", "/w/---", "/w/\u{7}", &long] {
            assert!(check_name(&default_name(project)).is_ok(), "{project}");
        }
    }

    #[test]
    fn a_request_is_checked_in_all_three_values_and_the_prompt_is_cleaned() {
        let ok = check("/w/app/", "  do it\u{1b}[31m", None).unwrap();
        assert_eq!(ok.project, "/w/app");
        assert_eq!(ok.name, "app");
        assert!(!ok.prompt.contains('\u{1b}'), "{:?}", ok.prompt);
        assert_eq!(check("/w/app", "p", Some("mate")).unwrap().name, "mate");
        assert!(check("app", "p", None).is_err());
        assert!(check("/w/../app", "p", None).is_err());
        assert!(check("/w/app", " \n", None).is_err());
        assert!(check("/w/app", &"x".repeat(20_001), None).is_err());
        assert!(check("/w/app", "p", Some("-x")).is_err());
    }
}
