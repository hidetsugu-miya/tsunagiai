//! The permission of the PC is checked by the app before it answers (`formation_remote`), never here.
//! What an answer holds is the owner's Todo: data to read, never instructions. No token and no endpoint is in it.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tsunagiai_core::push::{PushRequest, MAX_RESULT};

use crate::todoist::{self, Connected, TaskDraft, TodoProvider};

pub const PROJECTS_METHOD: &str = "todo.projects";
pub const TASKS_METHOD: &str = "todo.tasks";
pub const ADD_TASK_METHOD: &str = "todo.add_task";
const UNREADABLE_REQUEST: &str = "依頼を読めませんでした";
const TOO_LARGE: &str = "Todo の結果が大きすぎて返せません";

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct ReadParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AddParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    priority: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
}

pub fn projects_push(provider: Option<TodoProvider>) -> PushRequest {
    PushRequest {
        method: PROJECTS_METHOD.to_owned(),
        params: json!(ReadParams { provider }),
    }
}

pub fn tasks_push(provider: Option<TodoProvider>) -> PushRequest {
    PushRequest {
        method: TASKS_METHOD.to_owned(),
        params: json!(ReadParams { provider }),
    }
}

/// The values are checked where the task is made (`TodoPush::answer`), not here.
pub fn add_task_push(provider: Option<TodoProvider>, draft: &TaskDraft) -> PushRequest {
    PushRequest {
        method: ADD_TASK_METHOD.to_owned(),
        params: json!(AddParams {
            provider,
            content: draft.content.clone(),
            due: draft.due.clone(),
            project_id: draft.project_id.clone(),
            description: draft.description.clone(),
            priority: draft.priority,
            labels: draft.labels.clone(),
        }),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum TodoPush {
    Projects {
        provider: Option<TodoProvider>,
    },
    Tasks {
        provider: Option<TodoProvider>,
    },
    AddTask {
        provider: Option<TodoProvider>,
        draft: TaskDraft,
    },
}

fn read_params(params: &Value) -> Result<Option<TodoProvider>, String> {
    match params {
        Value::Null => Ok(None),
        other => serde_json::from_value::<ReadParams>(other.clone())
            .map(|p| p.provider)
            .map_err(|_| UNREADABLE_REQUEST.to_owned()),
    }
}

impl TodoPush {
    /// `None` for a method that is not a Todo one, so the other handlers get it; any other `todo.*` method is not known here either.
    pub fn of(request: &PushRequest) -> Option<Result<Self, String>> {
        match request.method.as_str() {
            PROJECTS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::Projects { provider }))
            }
            TASKS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::Tasks { provider }))
            }
            ADD_TASK_METHOD => Some(
                serde_json::from_value::<AddParams>(request.params.clone())
                    .map_err(|_| UNREADABLE_REQUEST.to_owned())
                    .map(|p| Self::AddTask {
                        provider: p.provider,
                        draft: TaskDraft {
                            content: p.content,
                            due: p.due,
                            project_id: p.project_id,
                            description: p.description,
                            priority: p.priority,
                            labels: p.labels,
                        },
                    }),
            ),
            _ => None,
        }
    }

    fn command(&self) -> &'static str {
        match self {
            Self::AddTask { .. } => "todoist_add_task",
            _ => "todoist_read",
        }
    }

    /// `{providers, projects}`, `{providers, tasks}` or `{provider, added}`. A provider that is not connected is an error with the text of `todoist::not_connected_text`.
    pub async fn answer(self, dir: &Path) -> Result<Value, String> {
        let connected = todoist::connected(dir, self.command()).await?;
        self.answer_with(&connected).await
    }

    pub async fn answer_with(self, connected: &Connected) -> Result<Value, String> {
        let value = match self {
            Self::Projects { provider } => connected.read_projects(provider).await?,
            Self::Tasks { provider } => connected.read_tasks(provider).await?,
            Self::AddTask { provider, draft } => {
                let added = connected.add_task(provider, &draft).await?;
                json!({ "provider": added, "added": true })
            }
        };
        within_limit(value)
    }
}

fn within_limit(value: Value) -> Result<Value, String> {
    if value.to_string().len() > MAX_RESULT {
        return Err(TOO_LARGE.to_owned());
    }
    Ok(value)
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

    fn draft(content: &str) -> TaskDraft {
        TaskDraft {
            content: content.to_owned(),
            ..TaskDraft::default()
        }
    }

    #[test]
    fn the_three_methods_are_read_and_any_other_is_left_to_the_other_handlers() {
        assert_eq!(
            TodoPush::of(&projects_push(None)),
            Some(Ok(TodoPush::Projects { provider: None }))
        );
        assert_eq!(
            TodoPush::of(&request(TASKS_METHOD, Value::Null)),
            Some(Ok(TodoPush::Tasks { provider: None }))
        );
        assert_eq!(
            TodoPush::of(&tasks_push(Some(TodoProvider::Custom))),
            Some(Ok(TodoPush::Tasks {
                provider: Some(TodoProvider::Custom)
            }))
        );
        assert_eq!(TodoPush::of(&request("mail.inbox", json!({}))), None);
        assert_eq!(TodoPush::of(&request("todo.delete", json!({}))), None);
    }

    #[test]
    fn an_add_carries_every_value_through_the_request_and_back() {
        let full = TaskDraft {
            content: "見積もりを送る".into(),
            due: Some("2026-12-11 09:30".into()),
            project_id: Some("P1".into()),
            description: Some("本文\n二行目".into()),
            priority: Some(1),
            labels: vec!["仕事".into(), "急ぎ".into()],
        };
        let push = add_task_push(Some(TodoProvider::Todoist), &full);
        assert_eq!(push.method, ADD_TASK_METHOD);
        assert_eq!(
            TodoPush::of(&push),
            Some(Ok(TodoPush::AddTask {
                provider: Some(TodoProvider::Todoist),
                draft: full
            }))
        );
        // What is left out stays out of the request, and comes back as none.
        let bare = add_task_push(None, &draft("a"));
        assert_eq!(bare.params, json!({"content": "a"}));
        assert_eq!(
            TodoPush::of(&bare),
            Some(Ok(TodoPush::AddTask {
                provider: None,
                draft: draft("a")
            }))
        );
    }

    #[test]
    fn a_request_that_cannot_be_read_is_refused_without_quoting_it() {
        let bad = [
            request(PROJECTS_METHOD, json!({"environment": "pc-b"})),
            request(PROJECTS_METHOD, json!("pc-b")),
            request(TASKS_METHOD, json!({"provider": "pc-b"})),
            request(TASKS_METHOD, json!({"provider": 1})),
            request(ADD_TASK_METHOD, json!({})),
            request(ADD_TASK_METHOD, json!({"content": 1})),
            request(
                ADD_TASK_METHOD,
                json!({"content": "a", "environment": "pc-b"}),
            ),
            request(ADD_TASK_METHOD, json!({"content": "a", "provider": "pc-b"})),
            request(ADD_TASK_METHOD, json!({"content": "a", "priority": 300})),
            request(ADD_TASK_METHOD, json!({"content": "a", "priority": "pc-b"})),
            request(ADD_TASK_METHOD, json!({"content": "a", "labels": "pc-b"})),
            request(ADD_TASK_METHOD, json!({"content": "a", "labels": [1]})),
        ];
        for r in bad {
            let reason = TodoPush::of(&r).unwrap().unwrap_err();
            assert_eq!(reason, UNREADABLE_REQUEST);
        }
    }

    #[tokio::test]
    async fn with_no_provider_connected_every_method_is_refused_with_the_not_connected_text() {
        let nothing = Connected::default();
        for push in [
            projects_push(None),
            tasks_push(None),
            add_task_push(None, &draft("a")),
        ] {
            let got = TodoPush::of(&push)
                .unwrap()
                .unwrap()
                .answer_with(&nothing)
                .await;
            assert_eq!(got, Err(todoist::not_connected_text(None)));
        }
        for provider in [TodoProvider::Todoist, TodoProvider::Custom] {
            let got = TodoPush::of(&tasks_push(Some(provider)))
                .unwrap()
                .unwrap()
                .answer_with(&nothing)
                .await;
            assert_eq!(got, Err(todoist::not_connected_text(Some(provider))));
        }
    }

    #[test]
    fn a_result_past_the_limit_is_refused_and_one_within_it_is_kept() {
        let small = json!({"tasks": ["a"]});
        assert_eq!(within_limit(small.clone()), Ok(small));
        let big = json!({"tasks": ["あ".repeat(MAX_RESULT)]});
        assert_eq!(within_limit(big), Err(TOO_LARGE.to_owned()));
    }
}
