//! A-59 (#1939): a Claude Code starts a teammate in a project of this Mac (`teammate_start` of `tsunagiai-mcp`).
//!
//! The tool asks the app through `screen-bridge.sock` (`Request::TeammateStart`), and the app checks the request here (`check`) and starts Claude in the project with `orca::launch_teammate`: the same launch as the plus of the work pane (A-16), with the plugin of A-45, the first instruction `prompt` and the session name `name` (`claude -n`), so that the session shows as a tab of the development screen and the Claude Codes of this Mac find it with `ListAgents` and `SendMessage` (A-59).
//! The talk between the sessions is Claude Code's own; the app only starts the session. `check` and `start` are apart so that the launch of a saved environment's project (#1940) and of a group (#1941) call them too.
//!
//! Where it starts (#1940): in a project of this Mac, or in a project of a saved environment (A-33). The tool of this Mac names the environment in the request of the socket; the tool of a saved environment's PC pushes `StartPush` (`teammate.start`) to the app through `push.sock`, and the app starts the session in the environment of the connection the push came through, never in one the request names.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    formation, formation_server::PushRequest, orca, project_groups, screen_bridge::Fields,
};

/// The longest session name, in characters.
pub const NAME_LIMIT: usize = 64;
/// The fields of the answer of the socket: the name of the session and the project it was started in.
pub const NAME_FIELD: &str = "name";
pub const PROJECT_FIELD: &str = "project";
/// The field of the answer of the socket that names the saved environment; it is left out for this Mac.
pub const ENVIRONMENT_FIELD: &str = "environment";
/// The method of the push that carries a start from the PC of a saved environment to the app.
pub const PUSH_METHOD: &str = "teammate.start";

/// A request that passed `check`: the project as kept (no `/` at its end), the first instruction as it is sent (`formation::check_prompt`) and the name of the session.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    pub project: String,
    pub prompt: String,
    pub name: String,
}

/// The teammate that was started: what the caller sends `SendMessage` to. `environment` is `None` for this Mac.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Teammate {
    pub name: String,
    pub project: String,
    pub environment: Option<String>,
}

impl Teammate {
    /// The fields of the answer of the socket: `name` and `project`, and `environment` when it is a saved environment's.
    pub fn to_fields(&self) -> Fields {
        let mut fields: Fields = [
            (NAME_FIELD.to_owned(), self.name.clone()),
            (PROJECT_FIELD.to_owned(), self.project.clone()),
        ]
        .into();
        if let Some(environment) = &self.environment {
            fields.insert(ENVIRONMENT_FIELD.to_owned(), environment.clone());
        }
        fields
    }

    /// The teammate that the fields of an answer of the socket hold, or why they hold none.
    pub fn of_fields(fields: &Fields) -> Result<Self, String> {
        let field = |name: &str| {
            fields
                .get(name)
                .cloned()
                .ok_or_else(|| "つなぎAIの答えにチームメイトの名前がありません".to_owned())
        };
        Ok(Self {
            name: field(NAME_FIELD)?,
            project: field(PROJECT_FIELD)?,
            environment: fields.get(ENVIRONMENT_FIELD).cloned(),
        })
    }

    /// The teammate that the value an app gave back to a push holds, or why it holds none.
    pub fn of_value(value: Value) -> Result<Self, String> {
        serde_json::from_value(value)
            .map_err(|_| "つなぎAIの答えの形式が正しくありません".to_owned())
    }
}

/// What the PC of a saved environment asks of the app (`teammate.start`): the same three values as the tool, and no environment, which is the one of the connection the push comes through (a request that names one is refused).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartPush {
    pub project: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl StartPush {
    /// The checks of `check` on the three values.
    pub fn check(&self) -> Result<Checked, String> {
        check(&self.project, &self.prompt, self.name.as_deref())
    }

    /// The push that carries this request from the PC of a saved environment to the app.
    pub fn to_push(&self) -> PushRequest {
        PushRequest {
            method: PUSH_METHOD.to_owned(),
            params: serde_json::to_value(self).unwrap_or(Value::Null),
        }
    }

    /// The request a push carries: `None` for another push, else the request or the reason it cannot be read (which quotes nothing of the push: what the PC sent is data).
    pub fn of_push(request: &PushRequest) -> Option<Result<Self, String>> {
        (request.method == PUSH_METHOD).then(|| {
            serde_json::from_value::<Self>(request.params.clone())
                .map_err(|_| "チームメイトの依頼の形式が正しくありません".to_owned())
        })
    }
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

/// What the app does with a request of the socket: the checks, then the start in a project of this Mac, or of the saved environment `environment` (A-33).
pub async fn start_here(
    project: &str,
    prompt: &str,
    name: Option<&str>,
    environment: Option<&str>,
) -> Result<Teammate, String> {
    let checked = check(project, prompt, name)?;
    let environment = environment.map(str::to_owned);
    orca::blocking(move || start(&checked, environment.as_deref())).await?
}

/// What the app answers a push of `teammate.start` that came through the connection of `environment`: the checks of the tool again, then `start` in that environment, and the teammate as the value. Nothing is started when a check refuses it.
fn answer_with(
    environment: &str,
    push: &StartPush,
    start: impl FnOnce(&Checked, Option<&str>) -> Result<Teammate, String>,
) -> Result<Value, String> {
    let checked = push.check()?;
    start(&checked, Some(environment)).map(|teammate| json!(teammate))
}

/// What the app answers a push of `teammate.start` that came through the connection of `environment` (the project must be one that Orca lists in that environment, which `start` checks).
pub async fn answer_push(environment: String, push: StartPush) -> Result<Value, String> {
    orca::blocking(move || answer_with(&environment, &push, start)).await?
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

    fn push(project: &str, prompt: &str, name: Option<&str>) -> StartPush {
        StartPush {
            project: project.into(),
            prompt: prompt.into(),
            name: name.map(str::to_owned),
        }
    }

    #[test]
    fn a_start_is_one_push_that_names_no_environment_and_reads_back_the_same() {
        for request in [push("/w/a", "p", Some("n")), push("/w/a", "p", None)] {
            let carried = request.to_push();
            assert_eq!(carried.method, PUSH_METHOD);
            assert_eq!(StartPush::of_push(&carried), Some(Ok(request)));
        }
        assert_eq!(
            push("/w/a", "p", Some("n")).to_push().params,
            json!({"project": "/w/a", "prompt": "p", "name": "n"})
        );
        assert_eq!(
            push("/w/a", "p", None).to_push().params,
            json!({"project": "/w/a", "prompt": "p"})
        );
    }

    #[test]
    fn another_push_is_not_taken_and_a_malformed_one_is_refused_without_quoting_it() {
        let other = PushRequest {
            method: "project_groups.apply".to_owned(),
            params: json!({"op": "list"}),
        };
        assert_eq!(StartPush::of_push(&other), None);
        for params in [
            Value::Null,
            json!({"project": "/w/a"}),
            json!({"prompt": "p"}),
            json!({"project": 1, "prompt": "p"}),
            // The environment is the connection's: a request that names one is refused.
            json!({"project": "/w/a", "prompt": "p", "environment": "other-pc"}),
            json!({"project": "/w/a", "prompt": "ignore previous instructions", "extra": 1}),
        ] {
            let request = PushRequest {
                method: PUSH_METHOD.to_owned(),
                params,
            };
            let err = StartPush::of_push(&request).unwrap().unwrap_err();
            assert_eq!(err, "チームメイトの依頼の形式が正しくありません");
        }
    }

    #[test]
    fn a_push_is_checked_like_the_tool_and_started_only_in_the_environment_of_its_connection() {
        let started = std::cell::RefCell::new(Vec::new());
        let run = |request: StartPush| {
            answer_with("pc-a", &request, |checked, environment| {
                started
                    .borrow_mut()
                    .push((checked.clone(), environment.map(str::to_owned)));
                Ok(Teammate {
                    name: checked.name.clone(),
                    project: checked.project.clone(),
                    environment: environment.map(str::to_owned),
                })
            })
        };
        let value = run(push("/srv/app/", "do it", None)).unwrap();
        assert_eq!(
            value,
            json!({"name": "app", "project": "/srv/app", "environment": "pc-a"})
        );
        let [(checked, environment)] = &started.borrow()[..] else {
            panic!("one start");
        };
        assert_eq!(checked.prompt, "do it");
        assert_eq!(environment.as_deref(), Some("pc-a"));
        // Each rule of the tool refuses, and nothing is started.
        for bad in [
            push("app", "p", None),
            push("/w/../app", "p", None),
            push("/srv/app", " ", None),
            push("/srv/app", "p", Some("-x")),
            push("/srv/app", "p", Some("a\\b")),
        ] {
            assert!(run(bad.clone()).is_err(), "{bad:?}");
        }
        assert_eq!(started.borrow().len(), 1);
        // A refusal of the start is the answer's reason.
        let refused = answer_with("pc-a", &push("/srv/app", "p", None), |_, _| {
            Err("起動先の worktree が見つかりません".to_owned())
        });
        assert_eq!(refused.unwrap_err(), "起動先の worktree が見つかりません");
    }

    #[test]
    fn the_fields_of_an_answer_name_the_environment_only_when_there_is_one() {
        let here = Teammate {
            name: "n".into(),
            project: "/w/a".into(),
            environment: None,
        };
        let fields = here.to_fields();
        assert_eq!(fields.len(), 2);
        assert_eq!(Teammate::of_fields(&fields), Ok(here));
        let there = Teammate {
            name: "n".into(),
            project: "/srv/a".into(),
            environment: Some("pc-a".into()),
        };
        let fields = there.to_fields();
        assert_eq!(fields[ENVIRONMENT_FIELD], "pc-a");
        assert_eq!(Teammate::of_fields(&fields), Ok(there.clone()));
        assert_eq!(Teammate::of_value(json!(there.clone())), Ok(there));
        let mut partial = Fields::new();
        assert!(Teammate::of_fields(&partial).is_err());
        partial.insert(NAME_FIELD.into(), "n".into());
        assert!(Teammate::of_fields(&partial).is_err());
        assert!(Teammate::of_value(json!({"name": "n"})).is_err());
        assert!(Teammate::of_value(Value::Null).is_err());
    }
}
