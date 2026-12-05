//! The commands of `gmail.rs` and `mail_send.rs` and the tools of `tsunagiai-mcp` come in here, and nothing else reaches `gmail` for an account.

use std::path::Path;

use crate::{
    accounts::{self, AccountKind},
    auth::Auth,
    gmail::{self, ApiError, InlineCache, ThreadDetail},
    icloud,
    mail_send::{self, OutgoingMail},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Backend {
    Gmail,
    Icloud,
}

pub fn backend(kind: AccountKind) -> Result<Backend, String> {
    match kind {
        AccountKind::Gmail => Ok(Backend::Gmail),
        AccountKind::Icloud => Ok(Backend::Icloud),
    }
}

async fn icloud_move(account: &str, id: &str, how: icloud::Move) -> Result<Option<bool>, ApiError> {
    icloud::change(account, id, icloud::Change::Move(how)).await
}

pub fn backend_of(dir: &Path, account: &str) -> Result<Backend, String> {
    backend(accounts::kind(dir, account)?)
}

pub fn attachment_limit(dir: &Path, account: &str) -> Result<u64, String> {
    Ok(match backend_of(dir, account)? {
        Backend::Gmail => mail_send::MAX_ATTACHMENTS,
        Backend::Icloud => icloud::ATTACHMENTS_LIMIT,
    })
}

pub async fn fetch_thread(
    dir: &Path,
    auth: &Auth,
    cache: &InlineCache,
    account: &str,
    id: &str,
    prefer_plain: bool,
) -> Result<Option<ThreadDetail>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => gmail::fetch_thread(dir, auth, cache, account, id, prefer_plain).await,
        Backend::Icloud => icloud::fetch_thread(account, id, prefer_plain).await,
    }
}

pub async fn trash_thread(
    dir: &Path,
    auth: &Auth,
    account: &str,
    id: &str,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => gmail::trash_thread(dir, auth, account, id).await,
        Backend::Icloud => icloud_move(account, id, icloud::Move::Trash).await,
    }
}

pub async fn untrash_thread(
    dir: &Path,
    auth: &Auth,
    account: &str,
    id: &str,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => {
            // threads.untrash may not bring INBOX back, so put it on again.
            if gmail::untrash_thread(dir, auth, account, id)
                .await?
                .is_none()
            {
                return Ok(None);
            }
            gmail::unarchive_thread(dir, auth, account, id).await
        }
        Backend::Icloud => icloud_move(account, id, icloud::Move::Untrash).await,
    }
}

pub async fn archive_thread(
    dir: &Path,
    auth: &Auth,
    account: &str,
    id: &str,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => gmail::archive_thread(dir, auth, account, id).await,
        Backend::Icloud => icloud_move(account, id, icloud::Move::Archive).await,
    }
}

pub async fn unarchive_thread(
    dir: &Path,
    auth: &Auth,
    account: &str,
    id: &str,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => gmail::unarchive_thread(dir, auth, account, id).await,
        Backend::Icloud => icloud_move(account, id, icloud::Move::Unarchive).await,
    }
}

pub async fn set_thread_read(
    dir: &Path,
    auth: &Auth,
    account: &str,
    id: &str,
    read: bool,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => gmail::set_thread_read(dir, auth, account, id, read).await,
        Backend::Icloud => icloud::change(account, id, icloud::Change::Read(read)).await,
    }
}

pub async fn send(
    dir: &Path,
    auth: &Auth,
    account: &str,
    mail: &OutgoingMail,
) -> Result<Option<bool>, ApiError> {
    match backend_of(dir, account)? {
        Backend::Gmail => mail_send::send(dir, auth, account, mail).await,
        Backend::Icloud => icloud::send(account, mail).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::{save_accounts, Account};

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-test-{}-mail-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn with_icloud(dir: &Path) {
        let icloud = Account {
            address: "b@icloud.com".into(),
            kind: AccountKind::Icloud,
        };
        save_accounts(dir, &[Account::gmail("a@example.com"), icloud]).unwrap();
    }

    #[test]
    fn each_kind_has_its_backend() {
        assert_eq!(backend(AccountKind::Gmail), Ok(Backend::Gmail));
        assert_eq!(backend(AccountKind::Icloud), Ok(Backend::Icloud));
    }

    #[test]
    fn the_backend_follows_the_kind_in_accounts_json() {
        let dir = temp_dir("backend");
        assert_eq!(backend_of(&dir, "a@example.com"), Ok(Backend::Gmail));
        with_icloud(&dir);
        assert_eq!(backend_of(&dir, "a@example.com"), Ok(Backend::Gmail));
        assert_eq!(backend_of(&dir, "x@example.com"), Ok(Backend::Gmail));
        assert_eq!(backend_of(&dir, "b@icloud.com"), Ok(Backend::Icloud));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_broken_accounts_json_is_an_error_not_gmail() {
        let dir = temp_dir("broken");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("accounts.json"), "not json").unwrap();
        assert!(backend_of(&dir, "a@example.com")
            .unwrap_err()
            .contains("形式が不正"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_limit_of_the_files_follows_the_backend() {
        let dir = temp_dir("limit");
        with_icloud(&dir);
        assert_eq!(
            attachment_limit(&dir, "a@example.com"),
            Ok(mail_send::MAX_ATTACHMENTS)
        );
        let limit = attachment_limit(&dir, "b@icloud.com").unwrap();
        assert_eq!(limit, icloud::ATTACHMENTS_LIMIT);
        assert!(limit < mail_send::MAX_ATTACHMENTS);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
