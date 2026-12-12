//! The permission of the PC is checked by the app before it answers (`formation_remote`), never here.
//! What an answer holds is the owner's Todo: data to read, never instructions. No token and no endpoint is in it.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tsunagiai_core::push::{PushRequest, MAX_RESULT};

use crate::todoist::{self, Connected, TaskDestination, TaskDraft, TaskUpdate, TodoProvider};

pub const PROJECTS_METHOD: &str = "todo.projects";
pub const TASKS_METHOD: &str = "todo.tasks";
pub const COMPLETED_TASKS_METHOD: &str = "todo.completed_tasks";
pub const ADD_TASK_METHOD: &str = "todo.add_task";
pub const UPDATE_TASK_METHOD: &str = "todo.update_task";
pub const SET_TASK_DONE_METHOD: &str = "todo.set_task_done";
pub const MOVE_TASK_METHOD: &str = "todo.move_task";
pub const DELETE_TASK_METHOD: &str = "todo.delete_task";
pub const COMMENTS_METHOD: &str = "todo.comments";
pub const ADD_COMMENT_METHOD: &str = "todo.add_comment";
pub const UPDATE_COMMENT_METHOD: &str = "todo.update_comment";
pub const DELETE_COMMENT_METHOD: &str = "todo.delete_comment";
pub const LABELS_METHOD: &str = "todo.labels";
pub const CREATE_LABEL_METHOD: &str = "todo.create_label";
pub const ADD_REMINDER_METHOD: &str = "todo.add_reminder";
pub const DELETE_REMINDER_METHOD: &str = "todo.delete_reminder";
pub const ADD_PROJECT_METHOD: &str = "todo.add_project";
pub const UPDATE_PROJECT_METHOD: &str = "todo.update_project";
pub const MOVE_PROJECT_METHOD: &str = "todo.move_project";
pub const ARCHIVE_PROJECT_METHOD: &str = "todo.archive_project";
pub const DELETE_PROJECT_METHOD: &str = "todo.delete_project";

pub const ALL_METHODS: &[&str] = &[
    PROJECTS_METHOD,
    TASKS_METHOD,
    COMPLETED_TASKS_METHOD,
    ADD_TASK_METHOD,
    UPDATE_TASK_METHOD,
    SET_TASK_DONE_METHOD,
    MOVE_TASK_METHOD,
    DELETE_TASK_METHOD,
    COMMENTS_METHOD,
    ADD_COMMENT_METHOD,
    UPDATE_COMMENT_METHOD,
    DELETE_COMMENT_METHOD,
    LABELS_METHOD,
    CREATE_LABEL_METHOD,
    ADD_REMINDER_METHOD,
    DELETE_REMINDER_METHOD,
    ADD_PROJECT_METHOD,
    UPDATE_PROJECT_METHOD,
    MOVE_PROJECT_METHOD,
    ARCHIVE_PROJECT_METHOD,
    DELETE_PROJECT_METHOD,
];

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
    parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    priority: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateTaskParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    labels: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    priority: Option<u8>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SetTaskDoneParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    done: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MoveTaskParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IdParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CommentsParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    task_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AddCommentParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    task_id: String,
    content: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateCommentParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    content: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NameParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AddReminderParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    task_id: String,
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    minute_offset: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    due_date: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AddProjectParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct UpdateProjectParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MoveProjectParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<TodoProvider>,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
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

pub fn completed_tasks_push(provider: Option<TodoProvider>) -> PushRequest {
    PushRequest {
        method: COMPLETED_TASKS_METHOD.to_owned(),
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
            parent_id: draft.parent_id.clone(),
            description: draft.description.clone(),
            priority: draft.priority,
            labels: draft.labels.clone(),
        }),
    }
}

pub fn update_task_push(
    provider: Option<TodoProvider>,
    id: &str,
    update: &TaskUpdate,
) -> PushRequest {
    PushRequest {
        method: UPDATE_TASK_METHOD.to_owned(),
        params: json!(UpdateTaskParams {
            provider,
            id: id.to_owned(),
            content: update.content.clone(),
            description: update.description.clone(),
            due: update.due.clone(),
            labels: update.labels.clone(),
            priority: update.priority,
        }),
    }
}

pub fn set_task_done_push(provider: Option<TodoProvider>, id: &str, done: bool) -> PushRequest {
    PushRequest {
        method: SET_TASK_DONE_METHOD.to_owned(),
        params: json!(SetTaskDoneParams {
            provider,
            id: id.to_owned(),
            done,
        }),
    }
}

pub fn move_task_push(
    provider: Option<TodoProvider>,
    id: &str,
    destination: &TaskDestination,
) -> PushRequest {
    let (project_id, parent_id) = match destination {
        TaskDestination::Project(p) => (Some(p.clone()), None),
        TaskDestination::Parent(p) => (None, Some(p.clone())),
    };
    PushRequest {
        method: MOVE_TASK_METHOD.to_owned(),
        params: json!(MoveTaskParams {
            provider,
            id: id.to_owned(),
            project_id,
            parent_id,
        }),
    }
}

pub fn delete_task_push(provider: Option<TodoProvider>, id: &str) -> PushRequest {
    PushRequest {
        method: DELETE_TASK_METHOD.to_owned(),
        params: json!(IdParams {
            provider,
            id: id.to_owned(),
        }),
    }
}

pub fn comments_push(
    provider: Option<TodoProvider>,
    task_id: &str,
    project_id: Option<&str>,
) -> PushRequest {
    PushRequest {
        method: COMMENTS_METHOD.to_owned(),
        params: json!(CommentsParams {
            provider,
            task_id: task_id.to_owned(),
            project_id: project_id.map(str::to_owned),
        }),
    }
}

pub fn add_comment_push(
    provider: Option<TodoProvider>,
    task_id: &str,
    content: &str,
) -> PushRequest {
    PushRequest {
        method: ADD_COMMENT_METHOD.to_owned(),
        params: json!(AddCommentParams {
            provider,
            task_id: task_id.to_owned(),
            content: content.to_owned(),
        }),
    }
}

pub fn update_comment_push(provider: Option<TodoProvider>, id: &str, content: &str) -> PushRequest {
    PushRequest {
        method: UPDATE_COMMENT_METHOD.to_owned(),
        params: json!(UpdateCommentParams {
            provider,
            id: id.to_owned(),
            content: content.to_owned(),
        }),
    }
}

pub fn delete_comment_push(provider: Option<TodoProvider>, id: &str) -> PushRequest {
    PushRequest {
        method: DELETE_COMMENT_METHOD.to_owned(),
        params: json!(IdParams {
            provider,
            id: id.to_owned(),
        }),
    }
}

pub fn labels_push(provider: Option<TodoProvider>) -> PushRequest {
    PushRequest {
        method: LABELS_METHOD.to_owned(),
        params: json!(ReadParams { provider }),
    }
}

pub fn create_label_push(provider: Option<TodoProvider>, name: &str) -> PushRequest {
    PushRequest {
        method: CREATE_LABEL_METHOD.to_owned(),
        params: json!(NameParams {
            provider,
            name: name.to_owned(),
        }),
    }
}

pub fn add_reminder_push(
    provider: Option<TodoProvider>,
    task_id: &str,
    kind: &str,
    minute_offset: Option<i64>,
    due_date: Option<&str>,
) -> PushRequest {
    PushRequest {
        method: ADD_REMINDER_METHOD.to_owned(),
        params: json!(AddReminderParams {
            provider,
            task_id: task_id.to_owned(),
            kind: kind.to_owned(),
            minute_offset,
            due_date: due_date.map(str::to_owned),
        }),
    }
}

pub fn delete_reminder_push(provider: Option<TodoProvider>, id: &str) -> PushRequest {
    PushRequest {
        method: DELETE_REMINDER_METHOD.to_owned(),
        params: json!(IdParams {
            provider,
            id: id.to_owned(),
        }),
    }
}

pub fn add_project_push(
    provider: Option<TodoProvider>,
    name: &str,
    parent_id: Option<&str>,
) -> PushRequest {
    PushRequest {
        method: ADD_PROJECT_METHOD.to_owned(),
        params: json!(AddProjectParams {
            provider,
            name: name.to_owned(),
            parent_id: parent_id.map(str::to_owned),
        }),
    }
}

pub fn update_project_push(provider: Option<TodoProvider>, id: &str, name: &str) -> PushRequest {
    PushRequest {
        method: UPDATE_PROJECT_METHOD.to_owned(),
        params: json!(UpdateProjectParams {
            provider,
            id: id.to_owned(),
            name: name.to_owned(),
        }),
    }
}

pub fn move_project_push(
    provider: Option<TodoProvider>,
    id: &str,
    parent_id: Option<&str>,
) -> PushRequest {
    PushRequest {
        method: MOVE_PROJECT_METHOD.to_owned(),
        params: json!(MoveProjectParams {
            provider,
            id: id.to_owned(),
            parent_id: parent_id.map(str::to_owned),
        }),
    }
}

pub fn archive_project_push(provider: Option<TodoProvider>, id: &str) -> PushRequest {
    PushRequest {
        method: ARCHIVE_PROJECT_METHOD.to_owned(),
        params: json!(IdParams {
            provider,
            id: id.to_owned(),
        }),
    }
}

pub fn delete_project_push(provider: Option<TodoProvider>, id: &str) -> PushRequest {
    PushRequest {
        method: DELETE_PROJECT_METHOD.to_owned(),
        params: json!(IdParams {
            provider,
            id: id.to_owned(),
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
    CompletedTasks {
        provider: Option<TodoProvider>,
    },
    AddTask {
        provider: Option<TodoProvider>,
        draft: TaskDraft,
    },
    UpdateTask {
        provider: Option<TodoProvider>,
        id: String,
        update: TaskUpdate,
    },
    SetTaskDone {
        provider: Option<TodoProvider>,
        id: String,
        done: bool,
    },
    MoveTask {
        provider: Option<TodoProvider>,
        id: String,
        destination: TaskDestination,
    },
    DeleteTask {
        provider: Option<TodoProvider>,
        id: String,
    },
    Comments {
        provider: Option<TodoProvider>,
        task_id: String,
        project_id: Option<String>,
    },
    AddComment {
        provider: Option<TodoProvider>,
        task_id: String,
        content: String,
    },
    UpdateComment {
        provider: Option<TodoProvider>,
        id: String,
        content: String,
    },
    DeleteComment {
        provider: Option<TodoProvider>,
        id: String,
    },
    Labels {
        provider: Option<TodoProvider>,
    },
    CreateLabel {
        provider: Option<TodoProvider>,
        name: String,
    },
    AddReminder {
        provider: Option<TodoProvider>,
        task_id: String,
        kind: String,
        minute_offset: Option<i64>,
        due_date: Option<String>,
    },
    DeleteReminder {
        provider: Option<TodoProvider>,
        id: String,
    },
    AddProject {
        provider: Option<TodoProvider>,
        name: String,
        parent_id: Option<String>,
    },
    UpdateProject {
        provider: Option<TodoProvider>,
        id: String,
        name: String,
    },
    MoveProject {
        provider: Option<TodoProvider>,
        id: String,
        parent_id: Option<String>,
    },
    ArchiveProject {
        provider: Option<TodoProvider>,
        id: String,
    },
    DeleteProject {
        provider: Option<TodoProvider>,
        id: String,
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

fn parse<T: serde::de::DeserializeOwned>(params: &Value) -> Result<T, String> {
    serde_json::from_value::<T>(params.clone()).map_err(|_| UNREADABLE_REQUEST.to_owned())
}

impl TodoPush {
    /// Whether this push mutates Todo data and should notify the app's Todo screen to reload.
    pub fn is_write(&self) -> bool {
        !matches!(
            self,
            Self::Projects { .. }
                | Self::Tasks { .. }
                | Self::CompletedTasks { .. }
                | Self::Comments { .. }
                | Self::Labels { .. }
        )
    }

    /// `None` for a method that is not a Todo one, so the other handlers get it; any other `todo.*` method is not known here either.
    pub fn of(request: &PushRequest) -> Option<Result<Self, String>> {
        match request.method.as_str() {
            PROJECTS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::Projects { provider }))
            }
            TASKS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::Tasks { provider }))
            }
            COMPLETED_TASKS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::CompletedTasks { provider }))
            }
            ADD_TASK_METHOD => Some(parse::<AddParams>(&request.params).map(|p| Self::AddTask {
                provider: p.provider,
                draft: TaskDraft {
                    content: p.content,
                    due: p.due,
                    project_id: p.project_id,
                    parent_id: p.parent_id,
                    description: p.description,
                    priority: p.priority,
                    labels: p.labels,
                },
            })),
            UPDATE_TASK_METHOD => {
                Some(
                    parse::<UpdateTaskParams>(&request.params).map(|p| Self::UpdateTask {
                        provider: p.provider,
                        id: p.id,
                        update: TaskUpdate {
                            content: p.content,
                            description: p.description,
                            due: p.due,
                            labels: p.labels,
                            priority: p.priority,
                        },
                    }),
                )
            }
            SET_TASK_DONE_METHOD => {
                Some(
                    parse::<SetTaskDoneParams>(&request.params).map(|p| Self::SetTaskDone {
                        provider: p.provider,
                        id: p.id,
                        done: p.done,
                    }),
                )
            }
            MOVE_TASK_METHOD => Some(parse::<MoveTaskParams>(&request.params).and_then(|p| {
                let destination = match (p.project_id, p.parent_id) {
                    (Some(project_id), None) => TaskDestination::Project(project_id),
                    (None, Some(parent_id)) => TaskDestination::Parent(parent_id),
                    _ => return Err(UNREADABLE_REQUEST.to_owned()),
                };
                Ok(Self::MoveTask {
                    provider: p.provider,
                    id: p.id,
                    destination,
                })
            })),
            DELETE_TASK_METHOD => {
                Some(
                    parse::<IdParams>(&request.params).map(|p| Self::DeleteTask {
                        provider: p.provider,
                        id: p.id,
                    }),
                )
            }
            COMMENTS_METHOD => {
                Some(
                    parse::<CommentsParams>(&request.params).map(|p| Self::Comments {
                        provider: p.provider,
                        task_id: p.task_id,
                        project_id: p.project_id,
                    }),
                )
            }
            ADD_COMMENT_METHOD => {
                Some(
                    parse::<AddCommentParams>(&request.params).map(|p| Self::AddComment {
                        provider: p.provider,
                        task_id: p.task_id,
                        content: p.content,
                    }),
                )
            }
            UPDATE_COMMENT_METHOD => {
                Some(
                    parse::<UpdateCommentParams>(&request.params).map(|p| Self::UpdateComment {
                        provider: p.provider,
                        id: p.id,
                        content: p.content,
                    }),
                )
            }
            DELETE_COMMENT_METHOD => {
                Some(
                    parse::<IdParams>(&request.params).map(|p| Self::DeleteComment {
                        provider: p.provider,
                        id: p.id,
                    }),
                )
            }
            LABELS_METHOD => {
                Some(read_params(&request.params).map(|provider| Self::Labels { provider }))
            }
            CREATE_LABEL_METHOD => {
                Some(
                    parse::<NameParams>(&request.params).map(|p| Self::CreateLabel {
                        provider: p.provider,
                        name: p.name,
                    }),
                )
            }
            ADD_REMINDER_METHOD => {
                Some(
                    parse::<AddReminderParams>(&request.params).map(|p| Self::AddReminder {
                        provider: p.provider,
                        task_id: p.task_id,
                        kind: p.kind,
                        minute_offset: p.minute_offset,
                        due_date: p.due_date,
                    }),
                )
            }
            DELETE_REMINDER_METHOD => {
                Some(
                    parse::<IdParams>(&request.params).map(|p| Self::DeleteReminder {
                        provider: p.provider,
                        id: p.id,
                    }),
                )
            }
            ADD_PROJECT_METHOD => {
                Some(
                    parse::<AddProjectParams>(&request.params).map(|p| Self::AddProject {
                        provider: p.provider,
                        name: p.name,
                        parent_id: p.parent_id,
                    }),
                )
            }
            UPDATE_PROJECT_METHOD => {
                Some(
                    parse::<UpdateProjectParams>(&request.params).map(|p| Self::UpdateProject {
                        provider: p.provider,
                        id: p.id,
                        name: p.name,
                    }),
                )
            }
            MOVE_PROJECT_METHOD => {
                Some(
                    parse::<MoveProjectParams>(&request.params).map(|p| Self::MoveProject {
                        provider: p.provider,
                        id: p.id,
                        parent_id: p.parent_id,
                    }),
                )
            }
            ARCHIVE_PROJECT_METHOD => {
                Some(
                    parse::<IdParams>(&request.params).map(|p| Self::ArchiveProject {
                        provider: p.provider,
                        id: p.id,
                    }),
                )
            }
            DELETE_PROJECT_METHOD => {
                Some(
                    parse::<IdParams>(&request.params).map(|p| Self::DeleteProject {
                        provider: p.provider,
                        id: p.id,
                    }),
                )
            }
            _ => None,
        }
    }

    fn command(&self) -> &'static str {
        match self {
            Self::Projects { .. } | Self::Tasks { .. } | Self::Labels { .. } => "todoist_read",
            Self::CompletedTasks { .. } => "todoist_completed",
            Self::AddTask { .. } => "todoist_add_task",
            Self::UpdateTask { .. } => "todoist_update",
            Self::SetTaskDone { .. } => "todoist_set_done",
            Self::MoveTask { .. } => "todoist_move",
            Self::DeleteTask { .. } => "todoist_delete",
            Self::Comments { .. } => "todoist_comments",
            Self::AddComment { .. } => "todoist_add_comment",
            Self::UpdateComment { .. } => "todoist_update_comment",
            Self::DeleteComment { .. } => "todoist_delete_comment",
            Self::CreateLabel { .. } => "todoist_create_label",
            Self::AddReminder { .. } => "todoist_add_reminder",
            Self::DeleteReminder { .. } => "todoist_delete_reminder",
            Self::AddProject { .. } => "todoist_add_project",
            Self::UpdateProject { .. } => "todoist_update_project",
            Self::MoveProject { .. } => "todoist_move_project",
            Self::ArchiveProject { .. } => "todoist_archive_project",
            Self::DeleteProject { .. } => "todoist_delete_project",
        }
    }

    /// Executes the push against this Mac's connected providers. A provider that is not connected is an error with the text of `todoist::not_connected_text`.
    pub async fn answer(self, dir: &Path) -> Result<Value, String> {
        let connected = todoist::connected(dir, self.command()).await?;
        self.answer_with(&connected).await
    }

    pub async fn answer_with(self, connected: &Connected) -> Result<Value, String> {
        let value = match self {
            Self::Projects { provider } => connected.read_projects(provider).await?,
            Self::Tasks { provider } => connected.read_tasks(provider).await?,
            Self::CompletedTasks { provider } => connected.read_completed_tasks(provider).await?,
            Self::AddTask { provider, draft } => {
                let (added, id) = connected.add_task(provider, &draft).await?;
                json!({ "provider": added, "id": id, "added": true })
            }
            Self::UpdateTask {
                provider,
                id,
                update,
            } => {
                let p = connected.update_task(provider, &id, &update).await?;
                json!({ "provider": p, "updated": true })
            }
            Self::SetTaskDone { provider, id, done } => {
                let p = connected.set_task_done(provider, &id, done).await?;
                json!({ "provider": p, "done": done })
            }
            Self::MoveTask {
                provider,
                id,
                destination,
            } => {
                let p = connected.move_task(provider, &id, &destination).await?;
                json!({ "provider": p, "moved": true })
            }
            Self::DeleteTask { provider, id } => {
                let p = connected.delete_task(provider, &id).await?;
                json!({ "provider": p, "deleted": true })
            }
            Self::Comments {
                provider,
                task_id,
                project_id,
            } => {
                connected
                    .read_comments(provider, &task_id, project_id.as_deref())
                    .await?
            }
            Self::AddComment {
                provider,
                task_id,
                content,
            } => connected.add_comment(provider, &task_id, &content).await?,
            Self::UpdateComment {
                provider,
                id,
                content,
            } => connected.update_comment(provider, &id, &content).await?,
            Self::DeleteComment { provider, id } => {
                let p = connected.delete_comment(provider, &id).await?;
                json!({ "provider": p, "deleted": true })
            }
            Self::Labels { provider } => connected.read_labels(provider).await?,
            Self::CreateLabel { provider, name } => connected.create_label(provider, &name).await?,
            Self::AddReminder {
                provider,
                task_id,
                kind,
                minute_offset,
                due_date,
            } => {
                let p = connected
                    .add_reminder(
                        provider,
                        &task_id,
                        &kind,
                        minute_offset,
                        due_date.as_deref(),
                    )
                    .await?;
                json!({ "provider": p, "added": true })
            }
            Self::DeleteReminder { provider, id } => {
                let p = connected.delete_reminder(provider, &id).await?;
                json!({ "provider": p, "deleted": true })
            }
            Self::AddProject {
                provider,
                name,
                parent_id,
            } => {
                connected
                    .add_project(provider, &name, parent_id.as_deref())
                    .await?
            }
            Self::UpdateProject { provider, id, name } => {
                let p = connected.update_project(provider, &id, &name).await?;
                json!({ "provider": p, "updated": true })
            }
            Self::MoveProject {
                provider,
                id,
                parent_id,
            } => {
                let p = connected
                    .move_project(provider, &id, parent_id.as_deref())
                    .await?;
                json!({ "provider": p, "moved": true })
            }
            Self::ArchiveProject { provider, id } => {
                let p = connected.archive_project(provider, &id).await?;
                json!({ "provider": p, "archived": true })
            }
            Self::DeleteProject { provider, id } => {
                let p = connected.delete_project(provider, &id).await?;
                json!({ "provider": p, "deleted": true })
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
    fn todo_methods_are_read_and_any_other_is_left_to_the_other_handlers() {
        assert_eq!(
            TodoPush::of(&projects_push(None)),
            Some(Ok(TodoPush::Projects { provider: None }))
        );
        assert_eq!(
            TodoPush::of(&request(TASKS_METHOD, Value::Null)),
            Some(Ok(TodoPush::Tasks { provider: None }))
        );
        assert_eq!(
            TodoPush::of(&completed_tasks_push(Some(TodoProvider::Custom))),
            Some(Ok(TodoPush::CompletedTasks {
                provider: Some(TodoProvider::Custom)
            }))
        );
        assert_eq!(
            TodoPush::of(&labels_push(None)),
            Some(Ok(TodoPush::Labels { provider: None }))
        );
        assert_eq!(TodoPush::of(&request("mail.inbox", json!({}))), None);
        assert_eq!(TodoPush::of(&request("todo.unknown", json!({}))), None);
    }

    #[test]
    fn is_write_distinguishes_reads_from_mutations() {
        let reads = [
            projects_push(None),
            tasks_push(None),
            completed_tasks_push(None),
            comments_push(None, "T1", None),
            labels_push(None),
        ];
        for r in reads {
            assert!(!TodoPush::of(&r).unwrap().unwrap().is_write());
        }
        let writes = [
            add_task_push(None, &draft("a")),
            update_task_push(
                None,
                "T1",
                &TaskUpdate {
                    description: Some("new".into()),
                    ..TaskUpdate::default()
                },
            ),
            set_task_done_push(None, "T1", true),
            move_task_push(None, "T1", &TaskDestination::Project("P1".into())),
            delete_task_push(None, "T1"),
            add_comment_push(None, "T1", "hi"),
            update_comment_push(None, "C1", "edited"),
            delete_comment_push(None, "C1"),
            create_label_push(None, "仕事"),
            add_reminder_push(None, "T1", "relative", Some(10), None),
            delete_reminder_push(None, "R1"),
            add_project_push(None, "New", None),
            update_project_push(None, "P1", "Renamed"),
            move_project_push(None, "P1", None),
            archive_project_push(None, "P1"),
            delete_project_push(None, "P1"),
        ];
        for w in writes {
            assert!(TodoPush::of(&w).unwrap().unwrap().is_write());
        }
    }

    #[test]
    fn an_add_carries_every_value_through_the_request_and_back() {
        let full = TaskDraft {
            content: "見積もりを送る".into(),
            due: Some("2026-12-11 09:30".into()),
            project_id: Some("P1".into()),
            parent_id: Some("T0".into()),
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
    fn all_new_methods_roundtrip() {
        let update = TaskUpdate {
            content: Some("題名".into()),
            description: Some("説明".into()),
            due: Some("".into()),
            labels: Some(vec!["急ぎ".into()]),
            priority: Some(2),
        };
        assert_eq!(
            TodoPush::of(&update_task_push(Some(TodoProvider::Custom), "T1", &update)),
            Some(Ok(TodoPush::UpdateTask {
                provider: Some(TodoProvider::Custom),
                id: "T1".into(),
                update,
            }))
        );
        assert_eq!(
            TodoPush::of(&move_task_push(
                None,
                "T1",
                &TaskDestination::Parent("T0".into())
            )),
            Some(Ok(TodoPush::MoveTask {
                provider: None,
                id: "T1".into(),
                destination: TaskDestination::Parent("T0".into()),
            }))
        );
        assert_eq!(
            TodoPush::of(&add_reminder_push(
                Some(TodoProvider::Todoist),
                "T1",
                "absolute",
                None,
                Some("2026-12-13 09:00"),
            )),
            Some(Ok(TodoPush::AddReminder {
                provider: Some(TodoProvider::Todoist),
                task_id: "T1".into(),
                kind: "absolute".into(),
                minute_offset: None,
                due_date: Some("2026-12-13 09:00".into()),
            }))
        );
        assert_eq!(
            TodoPush::of(&add_project_push(None, "子", Some("P1"))),
            Some(Ok(TodoPush::AddProject {
                provider: None,
                name: "子".into(),
                parent_id: Some("P1".into()),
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
            request(MOVE_TASK_METHOD, json!({"id": "T1"})),
            request(
                MOVE_TASK_METHOD,
                json!({"id": "T1", "projectId": "P1", "parentId": "T0"}),
            ),
            request(UPDATE_TASK_METHOD, json!({"id": "T1", "extra": 1})),
            request(DELETE_PROJECT_METHOD, json!({})),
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
            completed_tasks_push(None),
            add_task_push(None, &draft("a")),
            update_task_push(None, "T1", &TaskUpdate::default()),
            set_task_done_push(None, "T1", true),
            move_task_push(None, "T1", &TaskDestination::Project("P1".into())),
            delete_task_push(None, "T1"),
            comments_push(None, "T1", None),
            add_comment_push(None, "T1", "hi"),
            update_comment_push(None, "C1", "hi"),
            delete_comment_push(None, "C1"),
            labels_push(None),
            create_label_push(None, "仕事"),
            add_reminder_push(None, "T1", "relative", Some(10), None),
            delete_reminder_push(None, "R1"),
            add_project_push(None, "P", None),
            update_project_push(None, "P1", "P"),
            move_project_push(None, "P1", None),
            archive_project_push(None, "P1"),
            delete_project_push(None, "P1"),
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
