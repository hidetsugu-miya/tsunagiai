//! The OS keychain, in one place: every module reads, writes and deletes its secrets through here.
//! On macOS the secrets are in one keychain item (service `jp.mysis.tsunagiai.secrets`, user `all`) as JSON, so the OS asks its permission once for each program, not once for each secret.
//! On the other OSs each secret is its own item of its service and user: the Windows Credential Manager limits the size of one item (CRED_MAX_CREDENTIAL_BLOB_SIZE, 2560 bytes), which the JSON of all the secrets can pass.
//! The read, the change and the write of that item are under one lock of this process and one `flock` on `keychain.lock` of the config folder, because the app and `tsunagiai-mcp` are two processes that write it.
//! The JSON is read again at each call and never kept, so a value that the other process wrote is not missed.
//! A secret that is not in the item is looked for once in the item it was kept in before (one item for each service and user) and in the same item of the old identifier (`jp.mysis.cookapps...`), and moved to the JSON; those items are kept, not deleted by a read.
//! The items of the services are asked once for each secret in a process, so a permission prompt of the OS is not asked twice.
//! A delete takes those items too, or the next read would move the secret back.
//! A secret is in no log, error text or `Debug` here: an error carries the keychain's own message only, and never the text of the JSON.

use std::{
    collections::BTreeSet,
    sync::{Mutex, PoisonError},
};

#[cfg(any(target_os = "macos", test))]
use std::{
    collections::BTreeMap,
    fs::OpenOptions,
    path::{Path, PathBuf},
    sync::MutexGuard,
};

#[cfg(any(target_os = "macos", test))]
use serde::{Deserialize, Serialize};

#[cfg(any(target_os = "macos", test))]
use crate::identity::config_dir;
use crate::identity::{IDENTIFIER, OLD_IDENTIFIER};

#[cfg(any(target_os = "macos", test))]
const SECRETS_SERVICE: &str = "jp.mysis.tsunagiai.secrets";
#[cfg(any(target_os = "macos", test))]
const SECRETS_USER: &str = "all";
#[cfg(any(target_os = "macos", test))]
const VERSION: u32 = 1;
#[cfg(any(target_os = "macos", test))]
const LOCK_FILE: &str = "keychain.lock";

pub trait Store {
    fn get(&self, service: &str, user: &str) -> Result<Option<String>, String>;
    fn set(&self, service: &str, user: &str, value: &str) -> Result<(), String>;
    /// A missing item counts as deleted, so a repeated or concurrent run ends in the same state.
    fn delete(&self, service: &str, user: &str) -> Result<(), String>;
}

struct Os;

fn os_entry(service: &str, user: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, user).map_err(|e| e.to_string())
}

impl Store for Os {
    fn get(&self, service: &str, user: &str) -> Result<Option<String>, String> {
        match os_entry(service, user)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("資格情報の読み取りに失敗: {e}")),
        }
    }

    fn set(&self, service: &str, user: &str, value: &str) -> Result<(), String> {
        os_entry(service, user)?
            .set_password(value)
            .map_err(|e| format!("資格情報の保存に失敗: {e}"))
    }

    fn delete(&self, service: &str, user: &str) -> Result<(), String> {
        match os_entry(service, user)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("資格情報の削除に失敗: {e}")),
        }
    }
}

/// The secrets of every service and user. No `Debug`, so a secret cannot reach a log through it.
#[cfg(any(target_os = "macos", test))]
#[derive(Serialize, Deserialize)]
struct Secrets {
    version: u32,
    items: BTreeMap<String, BTreeMap<String, String>>,
}

#[cfg(any(target_os = "macos", test))]
impl Secrets {
    fn get(&self, service: &str, user: &str) -> Option<String> {
        self.items.get(service)?.get(user).cloned()
    }

    fn set(&mut self, service: &str, user: &str, value: &str) {
        self.items
            .entry(service.to_owned())
            .or_default()
            .insert(user.to_owned(), value.to_owned());
    }

    fn remove(&mut self, service: &str, user: &str) -> bool {
        let Some(users) = self.items.get_mut(service) else {
            return false;
        };
        let removed = users.remove(user).is_some();
        if users.is_empty() {
            self.items.remove(service);
        }
        removed
    }
}

/// An item that cannot be read as the JSON is an error and is never replaced, so a write does not wipe the other secrets.
/// The message names no part of the text: a parse error of serde_json may quote a value.
#[cfg(any(target_os = "macos", test))]
fn load(store: &impl Store) -> Result<Secrets, String> {
    let Some(text) = store.get(SECRETS_SERVICE, SECRETS_USER)? else {
        return Ok(Secrets {
            version: VERSION,
            items: BTreeMap::new(),
        });
    };
    let secrets: Secrets = serde_json::from_str(&text).map_err(|_| {
        "キーチェーンにまとめた資格情報を読めません（形式が壊れています）".to_string()
    })?;
    if secrets.version != VERSION {
        return Err(format!(
            "キーチェーンにまとめた資格情報の版（{}）に対応していません",
            secrets.version
        ));
    }
    Ok(secrets)
}

#[cfg(any(target_os = "macos", test))]
fn save(store: &impl Store, secrets: &Secrets) -> Result<(), String> {
    let text = serde_json::to_string(secrets).map_err(|e| e.to_string())?;
    store.set(SECRETS_SERVICE, SECRETS_USER, &text)
}

/// The lock of this process. `flock` also holds threads apart (each `lock` opens the file again), but not on Windows, which this lock covers.
#[cfg(any(target_os = "macos", test))]
static LOCK: Mutex<()> = Mutex::new(());

/// Closing the file frees the `flock`, so a process that dies frees it too.
#[cfg(any(target_os = "macos", test))]
struct Guard {
    _file: std::fs::File,
    _process: MutexGuard<'static, ()>,
}

#[cfg(any(target_os = "macos", test))]
fn lock(dir: &Path) -> Result<Guard, String> {
    let process = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    std::fs::create_dir_all(dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    let path = dir.join(LOCK_FILE);
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|e| format!("{} を開けません: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        loop {
            // SAFETY: `flock` on a file descriptor that `file` owns.
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
                break;
            }
            let e = std::io::Error::last_os_error();
            if e.kind() != std::io::ErrorKind::Interrupted {
                return Err(format!("{} をロックできません: {e}", path.display()));
            }
        }
    }
    Ok(Guard {
        _file: file,
        _process: process,
    })
}

/// The secrets that no item of the services held, so a secret that is not set is not asked of the keychain at each read.
type Asked = Mutex<BTreeSet<(String, String)>>;

static ASKED: Asked = Mutex::new(BTreeSet::new());

#[cfg(target_os = "macos")]
pub fn read(service: &str, user: &str) -> Result<Option<String>, String> {
    read_in(&Os, &config_dir, &ASKED, service, user)
}

#[cfg(not(target_os = "macos"))]
pub fn read(service: &str, user: &str) -> Result<Option<String>, String> {
    read_per_item(&Os, &ASKED, service, user)
}

#[cfg(target_os = "macos")]
pub fn write(service: &str, user: &str, value: &str) -> Result<(), String> {
    write_in(&Os, &config_dir()?, service, user, value)
}

#[cfg(not(target_os = "macos"))]
pub fn write(service: &str, user: &str, value: &str) -> Result<(), String> {
    Os.set(service, user, value)
}

#[cfg(target_os = "macos")]
pub fn delete(service: &str, user: &str) -> Result<(), String> {
    delete_in(&Os, &config_dir()?, service, user)
}

#[cfg(not(target_os = "macos"))]
pub fn delete(service: &str, user: &str) -> Result<(), String> {
    delete_per_item(&Os, service, user)
}

pub fn old_service(service: &str) -> Option<String> {
    service
        .strip_prefix(IDENTIFIER)
        .map(|rest| format!("{OLD_IDENTIFIER}{rest}"))
}

/// `dir` is a function, so a read that finds its secret in the JSON asks for no folder and takes no lock.
#[cfg(any(target_os = "macos", test))]
fn read_in(
    store: &impl Store,
    dir: &dyn Fn() -> Result<PathBuf, String>,
    asked: &Asked,
    service: &str,
    user: &str,
) -> Result<Option<String>, String> {
    if let Some(value) = load(store)?.get(service, user) {
        return Ok(Some(value));
    }
    let key = (service.to_owned(), user.to_owned());
    if asked
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(&key)
    {
        return Ok(None);
    }
    // The move into the JSON and a delete are under the same lock, so a delete never lets the item it took be moved back.
    let _guard = lock(&dir()?)?;
    let mut secrets = load(store)?;
    if let Some(value) = secrets.get(service, user) {
        return Ok(Some(value));
    }
    let kept = match store.get(service, user)? {
        Some(value) => Some(value),
        None => match old_service(service) {
            Some(old) => store.get(&old, user)?,
            None => None,
        },
    };
    let Some(value) = kept else {
        asked
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(key);
        return Ok(None);
    };
    secrets.set(service, user, &value);
    save(store, &secrets)?;
    Ok(Some(value))
}

#[cfg(any(target_os = "macos", test))]
fn write_in(
    store: &impl Store,
    dir: &Path,
    service: &str,
    user: &str,
    value: &str,
) -> Result<(), String> {
    let _guard = lock(dir)?;
    let mut secrets = load(store)?;
    secrets.set(service, user, value);
    save(store, &secrets)
}

/// The items of the services go first, so a failure in the middle leaves the secret in the JSON, where the delete is seen to have failed, and not an item that the next read would move back. Each step runs even when an earlier one failed.
#[cfg(any(target_os = "macos", test))]
fn delete_in(store: &impl Store, dir: &Path, service: &str, user: &str) -> Result<(), String> {
    let _guard = lock(dir)?;
    let old = old_service(service).map_or(Ok(()), |old| store.delete(&old, user));
    let new = store.delete(service, user);
    let secrets = load(store).and_then(|mut secrets| {
        if secrets.remove(service, user) {
            save(store, &secrets)
        } else {
            Ok(())
        }
    });
    old.and(new).and(secrets)
}

#[cfg(any(not(target_os = "macos"), test))]
fn read_per_item(
    store: &impl Store,
    asked: &Asked,
    service: &str,
    user: &str,
) -> Result<Option<String>, String> {
    if let Some(value) = store.get(service, user)? {
        return Ok(Some(value));
    }
    let Some(old_service) = old_service(service) else {
        return Ok(None);
    };
    // One read of the old service at a time: the reads that wait find the item copied, or the answer remembered.
    let mut asked = asked.lock().unwrap_or_else(PoisonError::into_inner);
    let key = (service.to_owned(), user.to_owned());
    if asked.contains(&key) {
        return Ok(None);
    }
    if let Some(value) = store.get(service, user)? {
        return Ok(Some(value));
    }
    let Some(value) = store.get(&old_service, user)? else {
        asked.insert(key);
        return Ok(None);
    };
    store.set(service, user, &value)?;
    // A delete (the app and `tsunagiai-mcp` are two processes) takes the old item first and the new one after, so an old item that is gone now was deleted while this read copied it.
    if store.get(&old_service, user)?.is_none() {
        store.delete(service, user)?;
        return Ok(None);
    }
    Ok(Some(value))
}

/// The old one goes first, so a read that copies the old item to the new service while a delete runs finds the old item gone when it looks again.
#[cfg(any(not(target_os = "macos"), test))]
fn delete_per_item(store: &impl Store, service: &str, user: &str) -> Result<(), String> {
    let old = old_service(service).map_or(Ok(()), |old| store.delete(&old, user));
    let new = store.delete(service, user);
    old.and(new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::{
        cell::RefCell,
        collections::HashMap,
        sync::atomic::{AtomicUsize, Ordering},
    };

    const NEW: &str = "jp.mysis.tsunagiai.slack";
    const OLD: &str = "jp.mysis.cookapps.slack";

    /// The folder of the lock: a temporary one, so no test touches the real config folder.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> TempDir {
            static COUNT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "tsunagiai-keychain-test-{}-{}",
                std::process::id(),
                COUNT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = std::fs::remove_dir_all(&path);
            TempDir(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn read_fresh(
        store: &impl Store,
        dir: &TempDir,
        service: &str,
        user: &str,
    ) -> Result<Option<String>, String> {
        read_in(
            store,
            &|| Ok(dir.0.clone()),
            &Mutex::new(BTreeSet::new()),
            service,
            user,
        )
    }

    #[derive(Default)]
    struct Memory {
        items: RefCell<HashMap<(String, String), String>>,
        failing_service: Option<&'static str>,
    }

    impl Memory {
        fn with(items: &[(&str, &str, &str)]) -> Memory {
            let memory = Memory::default();
            for (service, user, value) in items {
                memory
                    .items
                    .borrow_mut()
                    .insert((service.to_string(), user.to_string()), value.to_string());
            }
            memory
        }

        fn item(&self, service: &str, user: &str) -> Option<String> {
            self.items
                .borrow()
                .get(&(service.to_owned(), user.to_owned()))
                .cloned()
        }

        /// What the JSON item holds.
        fn secrets(&self) -> Value {
            serde_json::from_str(&self.item(SECRETS_SERVICE, SECRETS_USER).unwrap()).unwrap()
        }

        fn check(&self, service: &str) -> Result<(), String> {
            match self.failing_service {
                Some(failing) if failing == service => Err("locked".into()),
                _ => Ok(()),
            }
        }
    }

    impl Store for Memory {
        fn get(&self, service: &str, user: &str) -> Result<Option<String>, String> {
            self.check(service)?;
            Ok(self.item(service, user))
        }

        fn set(&self, service: &str, user: &str, value: &str) -> Result<(), String> {
            self.check(service)?;
            self.items
                .borrow_mut()
                .insert((service.to_owned(), user.to_owned()), value.to_owned());
            Ok(())
        }

        fn delete(&self, service: &str, user: &str) -> Result<(), String> {
            self.check(service)?;
            self.items
                .borrow_mut()
                .remove(&(service.to_owned(), user.to_owned()));
            Ok(())
        }
    }

    #[test]
    fn the_old_service_replaces_the_identifier_in_the_name() {
        assert_eq!(old_service(IDENTIFIER).as_deref(), Some(OLD_IDENTIFIER));
        assert_eq!(
            old_service("jp.mysis.tsunagiai.slack-app").as_deref(),
            Some("jp.mysis.cookapps.slack-app")
        );
        assert_eq!(old_service("other.service"), None);
    }

    #[test]
    fn a_read_finding_the_secret_in_the_json_asks_for_no_folder_and_touches_no_other_item() {
        let json = r#"{"version":1,"items":{"jp.mysis.tsunagiai.slack":{"u":"bundled"}}}"#;
        let store = Memory::with(&[
            (SECRETS_SERVICE, SECRETS_USER, json),
            (NEW, "u", "kept"),
            (OLD, "u", "old"),
        ]);
        let value = read_in(
            &store,
            &|| Err("no folder".into()),
            &Mutex::new(BTreeSet::new()),
            NEW,
            "u",
        );
        assert_eq!(value.unwrap().as_deref(), Some("bundled"));
        assert_eq!(store.item(NEW, "u").as_deref(), Some("kept"));
        assert_eq!(store.item(OLD, "u").as_deref(), Some("old"));
    }

    #[test]
    fn a_read_moves_the_item_of_the_service_into_the_json_and_keeps_the_item() {
        let dir = TempDir::new();
        let store = Memory::with(&[(NEW, "u", "kept"), (NEW, "other", "x")]);
        assert_eq!(
            read_fresh(&store, &dir, NEW, "u").unwrap().as_deref(),
            Some("kept")
        );
        assert_eq!(
            store.secrets(),
            json!({"version": 1, "items": {NEW: {"u": "kept"}}})
        );
        assert_eq!(store.item(NEW, "u").as_deref(), Some("kept"));
    }

    #[test]
    fn a_read_moves_the_item_of_the_old_identifier_into_the_json_and_keeps_the_item() {
        let dir = TempDir::new();
        let store = Memory::with(&[(OLD, "u", "old"), (OLD, "other", "x")]);
        assert_eq!(
            read_fresh(&store, &dir, NEW, "u").unwrap().as_deref(),
            Some("old")
        );
        assert_eq!(
            store.secrets(),
            json!({"version": 1, "items": {NEW: {"u": "old"}}})
        );
        assert_eq!(store.item(OLD, "u").as_deref(), Some("old"));
    }

    #[test]
    fn a_read_prefers_the_item_of_the_service_to_the_old_one() {
        let dir = TempDir::new();
        let store = Memory::with(&[(NEW, "u", "kept"), (OLD, "u", "old")]);
        assert_eq!(
            read_fresh(&store, &dir, NEW, "u").unwrap().as_deref(),
            Some("kept")
        );
    }

    #[test]
    fn a_read_finding_nothing_writes_nothing() {
        let dir = TempDir::new();
        let store = Memory::default();
        assert_eq!(read_fresh(&store, &dir, NEW, "u").unwrap(), None);
        assert!(store.items.borrow().is_empty());
    }

    #[test]
    fn a_service_outside_the_identifier_has_no_old_one() {
        let dir = TempDir::new();
        let store = Memory::with(&[("other.service", "u", "x")]);
        assert_eq!(
            read_fresh(&store, &dir, "another.service", "u").unwrap(),
            None
        );
        assert!(store.item(SECRETS_SERVICE, SECRETS_USER).is_none());
    }

    #[test]
    fn a_write_keeps_the_other_secrets_and_replaces_the_same_one() {
        let dir = TempDir::new();
        let store = Memory::default();
        write_in(&store, &dir.0, NEW, "a", "1").unwrap();
        write_in(&store, &dir.0, NEW, "b", "2").unwrap();
        write_in(&store, &dir.0, "jp.mysis.tsunagiai.todoist", "a", "3").unwrap();
        write_in(&store, &dir.0, NEW, "a", "4").unwrap();
        assert_eq!(
            store.secrets(),
            json!({"version": 1, "items": {
                NEW: {"a": "4", "b": "2"},
                "jp.mysis.tsunagiai.todoist": {"a": "3"},
            }})
        );
        assert_eq!(
            read_fresh(&store, &dir, NEW, "a").unwrap().as_deref(),
            Some("4")
        );
    }

    #[test]
    fn a_write_is_read_back_and_makes_no_item_of_the_service() {
        let dir = TempDir::new();
        let store = Memory::default();
        write_in(&store, &dir.0, NEW, "u", "secret").unwrap();
        assert_eq!(
            read_fresh(&store, &dir, NEW, "u").unwrap().as_deref(),
            Some("secret")
        );
        assert_eq!(store.item(NEW, "u"), None);
        assert_eq!(store.item(OLD, "u"), None);
    }

    #[test]
    fn a_delete_removes_the_json_entry_and_both_items_so_nothing_is_moved_back() {
        let dir = TempDir::new();
        let store = Memory::with(&[(NEW, "u", "kept"), (OLD, "u", "old"), (OLD, "keep", "k")]);
        assert_eq!(
            read_fresh(&store, &dir, NEW, "u").unwrap().as_deref(),
            Some("kept")
        );
        delete_in(&store, &dir.0, NEW, "u").unwrap();
        assert_eq!(store.secrets(), json!({"version": 1, "items": {}}));
        assert_eq!(store.item(NEW, "u"), None);
        assert_eq!(store.item(OLD, "u"), None);
        assert_eq!(read_fresh(&store, &dir, NEW, "u").unwrap(), None);
        assert_eq!(store.item(OLD, "keep").as_deref(), Some("k"));
    }

    #[test]
    fn a_delete_leaves_the_other_secrets_of_the_service() {
        let dir = TempDir::new();
        let store = Memory::default();
        write_in(&store, &dir.0, NEW, "a", "1").unwrap();
        write_in(&store, &dir.0, NEW, "b", "2").unwrap();
        delete_in(&store, &dir.0, NEW, "a").unwrap();
        assert_eq!(
            store.secrets(),
            json!({"version": 1, "items": {NEW: {"b": "2"}}})
        );
    }

    #[test]
    fn a_delete_of_nothing_succeeds() {
        let dir = TempDir::new();
        assert_eq!(delete_in(&Memory::default(), &dir.0, NEW, "u"), Ok(()));
    }

    #[test]
    fn a_failed_delete_of_the_item_of_the_service_still_deletes_the_rest() {
        let dir = TempDir::new();
        let mut store = Memory::default();
        write_in(&store, &dir.0, NEW, "u", "new").unwrap();
        store
            .items
            .borrow_mut()
            .insert((OLD.into(), "u".into()), "old".into());
        store.failing_service = Some(NEW);
        assert_eq!(
            delete_in(&store, &dir.0, NEW, "u"),
            Err("locked".to_owned())
        );
        assert_eq!(store.item(OLD, "u"), None);
        assert_eq!(store.secrets(), json!({"version": 1, "items": {}}));
    }

    #[test]
    fn a_failed_delete_of_the_old_item_still_deletes_the_rest() {
        let dir = TempDir::new();
        let mut store = Memory::with(&[(NEW, "u", "kept")]);
        write_in(&store, &dir.0, NEW, "u", "new").unwrap();
        store.failing_service = Some(OLD);
        assert_eq!(
            delete_in(&store, &dir.0, NEW, "u"),
            Err("locked".to_owned())
        );
        assert_eq!(store.item(NEW, "u"), None);
        assert_eq!(store.secrets(), json!({"version": 1, "items": {}}));
    }

    #[test]
    fn an_item_that_is_not_the_json_is_an_error_and_is_not_replaced() {
        let dir = TempDir::new();
        let store = Memory::with(&[(SECRETS_SERVICE, SECRETS_USER, "not json")]);
        assert!(read_fresh(&store, &dir, NEW, "u").is_err());
        assert!(write_in(&store, &dir.0, NEW, "u", "v").is_err());
        assert!(delete_in(&store, &dir.0, NEW, "u").is_err());
        assert_eq!(
            store.item(SECRETS_SERVICE, SECRETS_USER).as_deref(),
            Some("not json")
        );
    }

    #[test]
    fn an_item_of_a_version_it_does_not_know_is_an_error_and_is_not_replaced() {
        let dir = TempDir::new();
        let json = r#"{"version":2,"items":{}}"#;
        let store = Memory::with(&[(SECRETS_SERVICE, SECRETS_USER, json)]);
        assert!(read_fresh(&store, &dir, NEW, "u").is_err());
        assert!(write_in(&store, &dir.0, NEW, "u", "v").is_err());
        assert_eq!(
            store.item(SECRETS_SERVICE, SECRETS_USER).as_deref(),
            Some(json)
        );
    }

    #[test]
    fn the_error_of_a_broken_item_does_not_quote_a_secret() {
        let dir = TempDir::new();
        let json = r#"{"version":1,"items":{"s":"hunter2-secret"}}"#;
        let store = Memory::with(&[(SECRETS_SERVICE, SECRETS_USER, json)]);
        let error = read_fresh(&store, &dir, NEW, "u").unwrap_err();
        assert!(!error.contains("hunter2"), "{error}");
    }

    #[test]
    fn the_items_of_the_services_are_asked_once_for_a_secret_that_is_not_set() {
        struct Counting(Memory, RefCell<Vec<String>>);
        impl Store for Counting {
            fn get(&self, s: &str, u: &str) -> Result<Option<String>, String> {
                self.1.borrow_mut().push(s.to_owned());
                self.0.get(s, u)
            }
            fn set(&self, s: &str, u: &str, v: &str) -> Result<(), String> {
                self.0.set(s, u, v)
            }
            fn delete(&self, s: &str, u: &str) -> Result<(), String> {
                self.0.delete(s, u)
            }
        }
        let dir = TempDir::new();
        let store = Counting(Memory::default(), RefCell::default());
        let asked = Mutex::new(BTreeSet::new());
        let read = |user: &str| read_in(&store, &|| Ok(dir.0.clone()), &asked, NEW, user);
        for _ in 0..3 {
            assert_eq!(read("u").unwrap(), None);
        }
        let count = |service: &str| store.1.borrow().iter().filter(|s| *s == service).count();
        assert_eq!(count(NEW), 1);
        assert_eq!(count(OLD), 1);
        assert_eq!(read("other").unwrap(), None);
        assert_eq!(count(OLD), 2);
    }

    #[test]
    fn a_secret_written_after_it_was_found_missing_is_read() {
        let dir = TempDir::new();
        let store = Memory::default();
        let asked = Mutex::new(BTreeSet::new());
        let read = || read_in(&store, &|| Ok(dir.0.clone()), &asked, NEW, "u");
        assert_eq!(read().unwrap(), None);
        write_in(&store, &dir.0, NEW, "u", "set later").unwrap();
        assert_eq!(read().unwrap().as_deref(), Some("set later"));
    }

    #[test]
    fn a_failed_read_of_the_json_is_an_error_and_the_other_items_are_not_read() {
        let dir = TempDir::new();
        let mut store = Memory::with(&[(OLD, "u", "old")]);
        store.failing_service = Some(SECRETS_SERVICE);
        assert_eq!(read_fresh(&store, &dir, NEW, "u"), Err("locked".to_owned()));
        assert_eq!(store.item(SECRETS_SERVICE, SECRETS_USER), None);
    }

    #[test]
    fn a_failed_write_of_the_json_is_an_error_and_the_secret_is_not_used() {
        let dir = TempDir::new();
        struct NoWrite(Memory);
        impl Store for NoWrite {
            fn get(&self, s: &str, u: &str) -> Result<Option<String>, String> {
                self.0.get(s, u)
            }
            fn set(&self, _: &str, _: &str, _: &str) -> Result<(), String> {
                Err("full".into())
            }
            fn delete(&self, s: &str, u: &str) -> Result<(), String> {
                self.0.delete(s, u)
            }
        }
        let store = NoWrite(Memory::with(&[(OLD, "u", "old")]));
        assert_eq!(read_fresh(&store, &dir, NEW, "u"), Err("full".to_owned()));
    }

    #[test]
    fn a_folder_that_cannot_be_made_is_an_error_and_nothing_is_written() {
        let dir = TempDir::new();
        std::fs::write(&dir.0, "a file").unwrap();
        let store = Memory::default();
        assert!(write_in(&store, &dir.0, NEW, "u", "v").is_err());
        assert!(delete_in(&store, &dir.0, NEW, "u").is_err());
        assert!(store.items.borrow().is_empty());
    }

    #[test]
    fn writes_from_several_threads_all_stay() {
        // The read and the write of each call are apart, so without the lock one thread's JSON replaces another's.
        #[derive(Default)]
        struct Shared(Mutex<HashMap<(String, String), String>>);
        impl Store for Shared {
            fn get(&self, s: &str, u: &str) -> Result<Option<String>, String> {
                let value = self.0.lock().unwrap().get(&(s.into(), u.into())).cloned();
                std::thread::yield_now();
                Ok(value)
            }
            fn set(&self, s: &str, u: &str, v: &str) -> Result<(), String> {
                std::thread::yield_now();
                self.0
                    .lock()
                    .unwrap()
                    .insert((s.into(), u.into()), v.into());
                Ok(())
            }
            fn delete(&self, s: &str, u: &str) -> Result<(), String> {
                self.0.lock().unwrap().remove(&(s.into(), u.into()));
                Ok(())
            }
        }
        let dir = TempDir::new();
        let store = Shared::default();
        std::thread::scope(|scope| {
            for thread in 0..8 {
                let (store, dir) = (&store, &dir);
                scope.spawn(move || {
                    for i in 0..10 {
                        write_in(store, &dir.0, NEW, &format!("t{thread}-{i}"), "v").unwrap();
                    }
                });
            }
        });
        let secrets = load(&store).unwrap();
        assert_eq!(secrets.items[NEW].len(), 80);
    }

    fn read_per_item_fresh(
        store: &impl Store,
        service: &str,
        user: &str,
    ) -> Result<Option<String>, String> {
        read_per_item(store, &Mutex::new(BTreeSet::new()), service, user)
    }

    #[test]
    fn per_item_read_of_the_item_of_the_service_leaves_the_old_one() {
        let store = Memory::with(&[(NEW, "u", "new"), (OLD, "u", "old")]);
        assert_eq!(
            read_per_item_fresh(&store, NEW, "u").unwrap().as_deref(),
            Some("new")
        );
        assert_eq!(store.item(OLD, "u").as_deref(), Some("old"));
        assert_eq!(store.item(SECRETS_SERVICE, SECRETS_USER), None);
    }

    #[test]
    fn per_item_read_copies_the_old_item_to_the_service_and_keeps_the_old_one() {
        let store = Memory::with(&[(OLD, "u", "old"), (OLD, "other", "x")]);
        assert_eq!(
            read_per_item_fresh(&store, NEW, "u").unwrap().as_deref(),
            Some("old")
        );
        assert_eq!(store.item(NEW, "u").as_deref(), Some("old"));
        assert_eq!(store.item(OLD, "u").as_deref(), Some("old"));
        assert_eq!(store.item(NEW, "other"), None);
        assert_eq!(store.item(SECRETS_SERVICE, SECRETS_USER), None);
    }

    #[test]
    fn per_item_read_finding_nothing_writes_nothing() {
        let store = Memory::default();
        assert_eq!(read_per_item_fresh(&store, NEW, "u").unwrap(), None);
        assert!(store.items.borrow().is_empty());
    }

    #[test]
    fn per_item_delete_removes_both_so_the_old_item_is_not_copied_back() {
        let store = Memory::with(&[(OLD, "u", "old"), (OLD, "keep", "k")]);
        assert_eq!(
            read_per_item_fresh(&store, NEW, "u").unwrap().as_deref(),
            Some("old")
        );
        delete_per_item(&store, NEW, "u").unwrap();
        assert_eq!(store.item(NEW, "u"), None);
        assert_eq!(store.item(OLD, "u"), None);
        assert_eq!(read_per_item_fresh(&store, NEW, "u").unwrap(), None);
        assert_eq!(store.item(OLD, "keep").as_deref(), Some("k"));
    }

    #[test]
    fn per_item_delete_of_nothing_succeeds() {
        assert_eq!(delete_per_item(&Memory::default(), NEW, "u"), Ok(()));
    }

    #[test]
    fn per_item_failed_delete_of_one_item_still_deletes_the_other() {
        let mut store = Memory::with(&[(NEW, "u", "new"), (OLD, "u", "old")]);
        store.failing_service = Some(NEW);
        assert_eq!(delete_per_item(&store, NEW, "u"), Err("locked".to_owned()));
        assert_eq!(store.item(OLD, "u"), None);
        let mut store = Memory::with(&[(NEW, "u", "new"), (OLD, "u", "old")]);
        store.failing_service = Some(OLD);
        assert_eq!(delete_per_item(&store, NEW, "u"), Err("locked".to_owned()));
        assert_eq!(store.item(NEW, "u"), None);
    }

    #[test]
    fn per_item_read_asks_the_old_service_once_for_an_item_it_does_not_hold() {
        struct Counting(Memory, RefCell<Vec<String>>);
        impl Store for Counting {
            fn get(&self, s: &str, u: &str) -> Result<Option<String>, String> {
                self.1.borrow_mut().push(s.to_owned());
                self.0.get(s, u)
            }
            fn set(&self, s: &str, u: &str, v: &str) -> Result<(), String> {
                self.0.set(s, u, v)
            }
            fn delete(&self, s: &str, u: &str) -> Result<(), String> {
                self.0.delete(s, u)
            }
        }
        let store = Counting(Memory::default(), RefCell::default());
        let asked = Mutex::new(BTreeSet::new());
        for _ in 0..3 {
            assert_eq!(read_per_item(&store, &asked, NEW, "u").unwrap(), None);
        }
        assert_eq!(store.1.borrow().iter().filter(|s| *s == OLD).count(), 1);
    }

    #[test]
    fn per_item_delete_that_lands_between_the_read_and_the_copy_does_not_bring_the_item_back() {
        // Another process deletes the item after this read found the old one and before it writes the new one.
        struct DeleteBeforeSet(Memory);
        impl Store for DeleteBeforeSet {
            fn get(&self, s: &str, u: &str) -> Result<Option<String>, String> {
                self.0.get(s, u)
            }
            fn set(&self, s: &str, u: &str, v: &str) -> Result<(), String> {
                delete_per_item(&self.0, s, u)?;
                self.0.set(s, u, v)
            }
            fn delete(&self, s: &str, u: &str) -> Result<(), String> {
                self.0.delete(s, u)
            }
        }
        let store = DeleteBeforeSet(Memory::with(&[(OLD, "u", "old")]));
        assert_eq!(read_per_item_fresh(&store, NEW, "u").unwrap(), None);
        assert_eq!(store.0.item(NEW, "u"), None);
        assert_eq!(store.0.item(OLD, "u"), None);
    }

    /// Uses a service name only this test uses.
    #[cfg(windows)]
    #[test]
    fn credential_manager_round_trip() {
        let user = format!("round-trip-{}", std::process::id());
        let service = "jp.mysis.tsunagiai.test";
        let written = Os.set(service, &user, "secret-value");
        let read = Os.get(service, &user);
        // Deleted before any assertion, so a failed assertion leaves nothing behind.
        let deleted = Os.delete(service, &user);
        written.unwrap();
        assert_eq!(read.unwrap().as_deref(), Some("secret-value"));
        deleted.unwrap();
        assert_eq!(Os.get(service, &user).unwrap(), None);
    }
}
