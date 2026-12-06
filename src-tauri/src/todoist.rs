use tauri::{AppHandle, State};

pub use tsunagiai_todoist::todoist::*;

use crate::{
    auth::{config_dir, Auth},
    claude::{self, Summary},
    gmail::log_failure,
    slack,
};

#[tauri::command]
pub async fn todoist_summarize_slack(
    app: AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, TodoistState>,
    slack_state: State<'_, slack::SlackState>,
    url: String,
) -> Result<Option<Summary>, String> {
    let command = "todoist_summarize_slack";
    let dir = config_dir(&app).map_err(|e| log_failure(command, TOKEN_USER, e))?;
    if !state
        .has_active_token(&dir)
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?
    {
        return Ok(None);
    }
    let thread = slack::message_context(&dir, auth.http(), &slack_state, url.trim())
        .await
        .map_err(|e| log_failure(command, TOKEN_USER, e))?;
    let projects = state.cached_projects();
    let summary = claude::summarize(&dir, &thread, &projects)
        .await
        .map_err(|e| {
            log_failure(command, TOKEN_USER, e.log);
            e.screen
        })?;
    Ok(Some(with_plain_due(summary)))
}
