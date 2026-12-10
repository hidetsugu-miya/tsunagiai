//! The Claude accounts that this Mac's Orca holds (A-63): read with `orca account list --json` and chosen with `orca account select`.
//! Only the id and the address leave this module: the other fields of a row (`home` and the like) are never carried.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

use crate::formation_remote::connect_pinned_within;
use crate::orca::{blocking, call, message_of, READ_TIMEOUT, WRITE_TIMEOUT};

const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// The account that Claude itself is signed in with, which `orca account select` takes in place of an id.
const SYSTEM: &str = "system";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccount {
    pub id: String,
    pub email: String,
}

/// `active_account_id` is `None` while the system's own sign-in is the chosen one.
/// `reachable` is false when the PC of a saved environment could not be reached; `accounts` is empty then.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccounts {
    pub reachable: bool,
    pub accounts: Vec<OrcaAccount>,
    pub active_account_id: Option<String>,
}

/// `result` is what `parse_output` takes out of the answer of `orca account list --json`.
fn parse_accounts(result: &Value) -> OrcaAccounts {
    let claude = &result["claude"];
    let accounts = claude["accounts"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    Some(OrcaAccount {
                        id: row["id"].as_str()?.to_owned(),
                        email: row["email"].as_str().unwrap_or_default().to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    // The order of Orca's own `account list` output: the host runtime's choice, then the global one.
    let active = claude["activeAccountIdsByRuntime"]["host"]
        .as_str()
        .or_else(|| claude["activeAccountId"].as_str());
    OrcaAccounts {
        reachable: true,
        accounts,
        active_account_id: active.map(str::to_owned),
    }
}

fn list_args() -> Vec<String> {
    ["account", "list", "--json"].map(String::from).into()
}

/// A value that is empty or starts with `-` is never an id, and is refused before `orca` is run.
pub(crate) fn check_account(account: &str) -> Result<(), String> {
    if account.starts_with('-') || account.is_empty() {
        return Err("アカウントを選べません".into());
    }
    Ok(())
}

/// `account` must be an id of `listed`, the list read just before, or `system`.
fn select_args(account: &str, listed: &OrcaAccounts) -> Result<Vec<String>, String> {
    check_account(account)?;
    if account != SYSTEM && !listed.accounts.iter().any(|a| a.id == account) {
        return Err("Orca に登録されていないアカウントです".into());
    }
    Ok([
        "account",
        "select",
        "--agent",
        "claude",
        "--account",
        account,
        "--json",
    ]
    .map(String::from)
    .into())
}

pub(crate) fn list_here() -> Result<OrcaAccounts, String> {
    call(&list_args(), READ_TIMEOUT)
        .map(|result| parse_accounts(&result))
        .map_err(message_of)
}

/// `run` is not called when the id is refused.
fn select_with(
    account: &str,
    list: impl Fn() -> Result<OrcaAccounts, String>,
    run: impl FnOnce(&[String]) -> Result<(), String>,
) -> Result<OrcaAccounts, String> {
    run(&select_args(account, &list()?)?)?;
    list()
}

/// Never run twice.
pub(crate) fn select_here(account: &str) -> Result<OrcaAccounts, String> {
    select_with(account, list_here, |args| {
        call(args, WRITE_TIMEOUT).map(|_| ()).map_err(message_of)
    })
}

/// Raised only when the PC could not be reached, never for a PC that answered with no account.
fn unreachable() -> OrcaAccounts {
    OrcaAccounts {
        reachable: false,
        accounts: Vec::new(),
        active_account_id: None,
    }
}

/// Never starts or places the server (it is a read the screen makes at every look).
async fn connect(
    app: &tauri::AppHandle,
    environment: &str,
) -> Result<crate::formation_server::Client, String> {
    let config = crate::auth::config_dir(app)?;
    connect_pinned_within(&config, environment, REMOTE_CONNECT_TIMEOUT).await
}

/// `environment` is `None` for this Mac; a saved environment's PC that cannot be reached gives `reachable: false`, not an error.
#[tauri::command]
pub async fn orca_account_list(
    app: tauri::AppHandle,
    environment: Option<String>,
) -> Result<OrcaAccounts, String> {
    let Some(environment) = environment else {
        return blocking(list_here).await?;
    };
    match connect(&app, &environment).await {
        Ok(mut client) => client.orca_account_list().await,
        Err(_) => Ok(unreachable()),
    }
}

/// `account` is an id of a list just read, or `system`. Never run twice.
#[tauri::command]
pub async fn orca_account_select(
    app: tauri::AppHandle,
    environment: Option<String>,
    account: String,
) -> Result<OrcaAccounts, String> {
    check_account(&account)?;
    let Some(environment) = environment else {
        return blocking(move || select_here(&account)).await?;
    };
    connect(&app, &environment)
        .await?
        .orca_account_select(&account)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listed(ids: &[&str]) -> OrcaAccounts {
        OrcaAccounts {
            reachable: true,
            accounts: ids
                .iter()
                .map(|id| OrcaAccount {
                    id: (*id).into(),
                    email: format!("{id}@example.com"),
                })
                .collect(),
            active_account_id: None,
        }
    }

    #[test]
    fn an_orca_with_no_claude_account_gives_an_empty_list_with_no_choice() {
        let parsed = parse_accounts(&json!({"claude": {"accounts": [], "activeAccountId": null}}));
        assert_eq!(parsed, listed(&[]));
        assert_eq!(parse_accounts(&json!({})), listed(&[]));
    }

    #[test]
    fn a_row_keeps_its_id_and_address_and_nothing_else() {
        let parsed = parse_accounts(&json!({"claude": {"accounts": [{
            "id": "a1", "email": "me@example.com", "home": "/Users/x/.claude-a1",
            "organizationName": "Org", "authMethod": "oauth"
        }], "activeAccountId": null}}));
        assert_eq!(
            parsed.accounts,
            vec![OrcaAccount {
                id: "a1".into(),
                email: "me@example.com".into()
            }]
        );
        assert_eq!(parsed.active_account_id, None);
        let sent = serde_json::to_string(&parsed).unwrap();
        assert!(!sent.contains("home") && !sent.contains("Org"));
    }

    #[test]
    fn the_chosen_account_is_read_and_a_row_with_no_id_is_left_out() {
        let parsed = parse_accounts(&json!({"claude": {
            "accounts": [{"id": "a1", "email": "a@example.com"}, {"email": "no-id@example.com"}, {"id": "a2"}],
            "activeAccountId": "a2",
            "activeAccountIdsByRuntime": {"host": "a2"}
        }}));
        let ids: Vec<_> = parsed.accounts.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["a1", "a2"]);
        assert_eq!(parsed.accounts[1].email, "");
        assert_eq!(parsed.active_account_id.as_deref(), Some("a2"));
    }

    #[test]
    fn the_account_of_the_host_runtime_wins_over_the_global_one_and_the_global_one_is_the_fallback()
    {
        let both = parse_accounts(&json!({"claude": {
            "accounts": [{"id": "a1"}, {"id": "a2"}],
            "activeAccountId": "a1",
            "activeAccountIdsByRuntime": {"host": "a2"}
        }}));
        assert_eq!(both.active_account_id.as_deref(), Some("a2"));
        let global = parse_accounts(&json!({"claude": {
            "accounts": [{"id": "a1"}],
            "activeAccountId": "a1",
            "activeAccountIdsByRuntime": {"host": null, "other": "a9"}
        }}));
        assert_eq!(global.active_account_id.as_deref(), Some("a1"));
        let host_only = parse_accounts(&json!({"claude": {
            "accounts": [{"id": "a1"}],
            "activeAccountIdsByRuntime": {"host": "a1"}
        }}));
        assert_eq!(host_only.active_account_id.as_deref(), Some("a1"));
    }

    #[test]
    fn selecting_a_listed_id_builds_the_claude_select_arguments() {
        let args = select_args("a1", &listed(&["a1", "a2"])).unwrap();
        assert_eq!(
            args,
            [
                "account",
                "select",
                "--agent",
                "claude",
                "--account",
                "a1",
                "--json"
            ]
        );
    }

    #[test]
    fn selecting_system_needs_no_listed_account() {
        let args = select_args("system", &listed(&[])).unwrap();
        assert_eq!(args[5], "system");
    }

    #[test]
    fn an_id_the_list_lacks_is_refused() {
        assert!(select_args("a3", &listed(&["a1"])).is_err());
        assert!(select_args("me@a1.example.com", &listed(&["a1"])).is_err());
        assert!(select_args("", &listed(&["a1"])).is_err());
    }

    #[test]
    fn a_value_that_starts_with_a_dash_is_refused_even_when_listed() {
        assert!(select_args("--agent", &listed(&["a1"])).is_err());
        assert!(select_args("-x", &listed(&["-x"])).is_err());
    }

    #[test]
    fn a_listed_id_is_selected_and_the_list_is_read_again() {
        let reads = std::cell::Cell::new(0);
        let ran = std::cell::RefCell::new(Vec::new());
        let result = select_with(
            "a2",
            || {
                reads.set(reads.get() + 1);
                let mut accounts = listed(&["a1", "a2"]);
                if reads.get() > 1 {
                    accounts.active_account_id = Some("a2".into());
                }
                Ok(accounts)
            },
            |args| {
                ran.borrow_mut().push(args.to_vec());
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(reads.get(), 2);
        assert_eq!(ran.borrow().len(), 1);
        assert_eq!(ran.borrow()[0][5], "a2");
        assert_eq!(result.active_account_id.as_deref(), Some("a2"));
    }

    #[test]
    fn an_id_the_fresh_list_lacks_runs_nothing() {
        let ran = std::cell::Cell::new(false);
        let result = select_with(
            "gone",
            || Ok(listed(&["a1"])),
            |_| {
                ran.set(true);
                Ok(())
            },
        );
        assert!(result.is_err());
        assert!(!ran.get());
    }

    #[test]
    fn a_failed_list_runs_nothing() {
        let ran = std::cell::Cell::new(false);
        let result = select_with(
            "system",
            || Err("Orca が動いていません".to_owned()),
            |_| {
                ran.set(true);
                Ok(())
            },
        );
        assert_eq!(result, Err("Orca が動いていません".to_owned()));
        assert!(!ran.get());
    }

    #[test]
    fn a_pc_that_could_not_be_reached_has_no_account_and_is_marked() {
        let sent = serde_json::to_value(unreachable()).unwrap();
        assert_eq!(
            sent,
            json!({"reachable": false, "accounts": [], "activeAccountId": null})
        );
    }
}
