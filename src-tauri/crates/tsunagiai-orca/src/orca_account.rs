//! The Claude accounts that this Mac's Orca holds (A-63): read with `orca account list --json` and chosen with `orca account select`.
//! Only the id and the address leave this module: the other fields of a row (`home` and the like) are never carried.

use serde::Serialize;
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

use crate::orca::{blocking, call, message_of, READ_TIMEOUT, WRITE_TIMEOUT};

/// The account that Claude itself is signed in with, which `orca account select` takes in place of an id.
const SYSTEM: &str = "system";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccount {
    pub id: String,
    pub email: String,
}

/// `active_account_id` is `None` while the system's own sign-in is the chosen one.
/// `reachable` is false when the PC of a saved environment could not be reached; `accounts` is empty then.
#[derive(Serialize, Clone, Debug, PartialEq)]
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
    OrcaAccounts {
        reachable: true,
        accounts,
        active_account_id: claude["activeAccountId"].as_str().map(str::to_owned),
    }
}

fn list_args() -> Vec<String> {
    ["account", "list", "--json"].map(String::from).into()
}

/// `account` must be an id of `listed`, the list read just before, or `system`; a value that starts with `-` is never an id.
fn select_args(account: &str, listed: &OrcaAccounts) -> Result<Vec<String>, String> {
    if account.starts_with('-') || account.is_empty() {
        return Err("アカウントを選べません".into());
    }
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

fn list_here() -> Result<OrcaAccounts, String> {
    call(&list_args(), READ_TIMEOUT)
        .map(|result| parse_accounts(&result))
        .map_err(message_of)
}

/// Never run twice.
fn select_here(account: &str) -> Result<OrcaAccounts, String> {
    let args = select_args(account, &list_here()?)?;
    call(&args, WRITE_TIMEOUT).map_err(message_of)?;
    list_here()
}

fn not_supported_yet() -> String {
    "保存済み環境の PC にはまだ対応していません".into()
}

/// `environment` is `None` for this Mac.
#[tauri::command]
pub async fn orca_account_list(environment: Option<String>) -> Result<OrcaAccounts, String> {
    if environment.is_some() {
        return Err(not_supported_yet());
    }
    blocking(list_here).await?
}

/// `account` is an id of a list just read, or `system`. Never run twice.
#[tauri::command]
pub async fn orca_account_select(
    environment: Option<String>,
    account: String,
) -> Result<OrcaAccounts, String> {
    if environment.is_some() {
        return Err(not_supported_yet());
    }
    blocking(move || select_here(&account)).await?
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
    fn a_saved_environment_is_not_served_yet() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let env = Some("pc".to_owned());
        assert!(rt.block_on(orca_account_list(env.clone())).is_err());
        assert!(rt
            .block_on(orca_account_select(env, "system".into()))
            .is_err());
    }
}
