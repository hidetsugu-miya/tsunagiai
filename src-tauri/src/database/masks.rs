//! The columns whose values are hidden from the answers of a query run for the AI (D-11, #1727).
//!
//! They are in `database-masks.json` (version 1) in the app config directory, written through `write_atomic`: for each saved connection (its id, D-1), the columns as the database, the table and the column, all three texts that this module only checks and keeps.
//! Whether the database, the table or the column still exists is not checked: a name that is not there hides nothing, and one that comes back is hidden again.
//! A save replaces the columns of the connection as a whole (a connection with none has no entry), a connection that is not saved is refused, and a connection that is deleted takes its columns with it (`forget`, called by `database::delete`).
//! A text that is empty or too long, a control character, and a column over the limit are refused with a message, and nothing is written then. A file that cannot be read is an error and is never replaced, so a save does not wipe it.
//! The read, the change and the write of a save and of a forget are under one lock of this process and one `flock` on `database-masks.json.lock`, because `tsunagiai-mcp` and the app are two processes that write the file.
//! The screens of the app hide nothing: only the answer of the query for the AI does (D-11), so only `tsunagiai-mcp` reads and writes this file.

use std::{path::Path, sync::Mutex};

use serde::{Deserialize, Serialize};

use super::{load as load_profiles, SAVING};
use crate::accounts::write_atomic;

const FILE: &str = "database-masks.json";
const VERSION: u32 = 1;
/// The most columns of one connection.
const MAX_COLUMNS: usize = 500;
/// The longest database, table or column, in characters.
const MAX_TEXT: usize = 256;
/// The file beside `database-masks.json` that carries the lock between processes.
const LOCK_FILE: &str = "database-masks.json.lock";
/// The file is read and written in turn by the tools and by a delete of a connection, which may overlap. This is the lock of this process; `FileLock` holds the other processes apart (`tsunagiai-mcp` and the app).
static LOCK: Mutex<()> = Mutex::new(());

/// An exclusive `flock` on `LOCK_FILE`, for as long as it lives (closing the file frees it, so a process that dies frees it too). `tsunagiai-mcp` (`db_mask_save`) and the app (the delete of a connection) are separate processes that read, change and write the same file, and `LOCK` does not reach between them.
struct FileLock(#[allow(dead_code)] std::fs::File);

fn lock_file(dir: &Path) -> Result<FileLock, String> {
    let path = dir.join(LOCK_FILE);
    let file = std::fs::OpenOptions::new()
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
    Ok(FileLock(file))
}

/// A column whose values are hidden: `database` and `table` are the names under the connection (D-3) and `column` the column of the table, as MySQL gives them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MaskedColumn {
    pub database: String,
    pub table: String,
    pub column: String,
}

/// What `database-masks.json` holds.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Store {
    version: u32,
    connections: Vec<ConnectionMasks>,
}

/// The columns of the connection `connection`; never saved empty.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct ConnectionMasks {
    connection: String,
    columns: Vec<MaskedColumn>,
}

fn load(dir: &Path) -> Result<Store, String> {
    let path = dir.join(FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Store {
                version: VERSION,
                connections: Vec::new(),
            })
        }
        Err(e) => return Err(format!("{} を読めません: {e}", path.display())),
    };
    let store: Store = serde_json::from_str(&text)
        .map_err(|e| format!("{} の形式が不正です: {e}", path.display()))?;
    if store.version != VERSION {
        return Err(format!(
            "{} の版 {} は読めません",
            path.display(),
            store.version
        ));
    }
    Ok(store)
}

fn store(dir: &Path, store: &Store) -> Result<(), String> {
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    write_atomic(dir, FILE, &text)
}

/// A name: not empty, not longer than `MAX_TEXT` characters, with no control character.
fn check_text(what: &str, text: &str) -> Result<(), String> {
    if text.is_empty() || text.chars().count() > MAX_TEXT || text.chars().any(char::is_control) {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

/// `columns` without the ones that repeat an earlier one, after every name is checked and the count is held to the limit.
fn checked(columns: Vec<MaskedColumn>) -> Result<Vec<MaskedColumn>, String> {
    let mut kept: Vec<MaskedColumn> = Vec::new();
    for column in columns {
        check_text("データベース", &column.database)?;
        check_text("テーブル", &column.table)?;
        check_text("列", &column.column)?;
        if !kept.contains(&column) {
            kept.push(column);
        }
    }
    if kept.len() > MAX_COLUMNS {
        return Err(format!("伏せる列は 1 接続に {MAX_COLUMNS} 件までです"));
    }
    Ok(kept)
}

/// Fails unless `id` is a saved connection (D-1).
fn check_connection(dir: &Path, id: &str) -> Result<(), String> {
    if load_profiles(dir)?.iter().any(|p| p.id == id) {
        Ok(())
    } else {
        Err("接続が見つかりません。一覧を読み直してください".to_owned())
    }
}

/// The columns hidden for the saved connection `id`, in the order they were saved; none when nothing is saved for it. A connection that is not saved is refused.
pub fn read(dir: &Path, id: &str) -> Result<Vec<MaskedColumn>, String> {
    check_connection(dir, id)?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Ok(load(dir)?
        .connections
        .into_iter()
        .find(|c| c.connection == id)
        .map(|c| c.columns)
        .unwrap_or_default())
}

/// Replaces the columns hidden for the saved connection `id` with `columns` as a whole (a column that repeats one is kept once), and answers them as saved. None takes them all away. The check of the connection, the read and the write are under the locks that a delete of a connection holds too (of this process and of the other, `FileLock`), so a connection deleted meanwhile does not get its columns back, a save of the other process does not lose this one, and nothing is written when the save is refused or changes nothing.
pub fn save(dir: &Path, id: &str, columns: Vec<MaskedColumn>) -> Result<Vec<MaskedColumn>, String> {
    let columns = checked(columns)?;
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _other_processes = lock_file(dir)?;
    check_connection(dir, id)?;
    let mut saved = load(dir)?;
    let at = saved.connections.iter().position(|c| c.connection == id);
    let before = at.map(|at| saved.connections[at].columns.as_slice());
    if before.unwrap_or_default() == columns.as_slice() {
        return Ok(columns);
    }
    match (at, columns.is_empty()) {
        (Some(at), true) => {
            saved.connections.remove(at);
        }
        (Some(at), false) => saved.connections[at].columns = columns.clone(),
        (None, _) => saved.connections.push(ConnectionMasks {
            connection: id.to_owned(),
            columns: columns.clone(),
        }),
    }
    store(dir, &saved)?;
    Ok(columns)
}

/// Takes the columns of the connection `id` away, whether or not it is saved; nothing is written when it has none.
pub(super) fn forget(dir: &Path, id: &str) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _other_processes = lock_file(dir)?;
    let mut saved = load(dir)?;
    let before = saved.connections.len();
    saved.connections.retain(|c| c.connection != id);
    if saved.connections.len() == before {
        return Ok(());
    }
    store(dir, &saved)
}

#[cfg(test)]
mod tests {
    use super::super::{store as store_profiles, DatabaseProfile};
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-database-masks-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A directory with the saved connections of the ids given.
    fn dir_with(name: &str, ids: &[&str]) -> std::path::PathBuf {
        let dir = temp_dir(name);
        let profiles: Vec<DatabaseProfile> = ids
            .iter()
            .map(|id| DatabaseProfile {
                id: (*id).to_owned(),
                name: format!("name-{id}"),
                username: "u".to_owned(),
                script: String::new(),
                db_host: "127.0.0.1".to_owned(),
                db_port: 3306,
            })
            .collect();
        store_profiles(&dir, &profiles).unwrap();
        dir
    }

    fn col(database: &str, table: &str, column: &str) -> MaskedColumn {
        MaskedColumn {
            database: database.to_owned(),
            table: table.to_owned(),
            column: column.to_owned(),
        }
    }

    #[test]
    fn nothing_saved_gives_no_columns_and_makes_no_file() {
        let dir = dir_with("none", &["a"]);
        assert_eq!(read(&dir, "a").unwrap(), vec![]);
        assert_eq!(save(&dir, "a", vec![]).unwrap(), vec![]);
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_save_keeps_the_order_and_survives_a_reload() {
        let dir = dir_with("order", &["a"]);
        let columns = vec![
            col("shop", "users", "email"),
            col("shop", "orders", "address"),
            col("crm", "users", "email"),
        ];
        assert_eq!(save(&dir, "a", columns.clone()).unwrap(), columns);
        assert_eq!(read(&dir, "a").unwrap(), columns);
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["connections"][0]["connection"], "a");
        assert_eq!(json["connections"][0]["columns"][1]["table"], "orders");
        assert!(!dir.join(format!("{FILE}.tmp")).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_save_replaces_the_columns_as_a_whole_and_none_takes_them_all_away() {
        let dir = dir_with("replace", &["a", "b"]);
        save(&dir, "a", vec![col("d", "t", "x"), col("d", "t", "y")]).unwrap();
        save(&dir, "b", vec![col("d", "t", "z")]).unwrap();
        let replaced = save(&dir, "a", vec![col("d", "t", "y"), col("d", "u", "w")]).unwrap();
        assert_eq!(replaced, vec![col("d", "t", "y"), col("d", "u", "w")]);
        assert_eq!(read(&dir, "a").unwrap(), replaced);
        assert_eq!(read(&dir, "b").unwrap(), vec![col("d", "t", "z")]);
        assert_eq!(save(&dir, "a", vec![]).unwrap(), vec![]);
        assert_eq!(read(&dir, "a").unwrap(), vec![]);
        assert_eq!(load(&dir).unwrap().connections.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_column_that_repeats_is_kept_once_and_a_save_that_changes_nothing_writes_nothing() {
        let dir = dir_with("again", &["a"]);
        let saved = save(
            &dir,
            "a",
            vec![col("d", "t", "x"), col("d", "t", "y"), col("d", "t", "x")],
        )
        .unwrap();
        assert_eq!(saved, vec![col("d", "t", "x"), col("d", "t", "y")]);
        let path = dir.join(FILE);
        std::fs::write(&path, std::fs::read_to_string(&path).unwrap() + "\n").unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        save(&dir, "a", saved).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_connection_that_is_not_saved_is_refused_and_writes_nothing() {
        let dir = dir_with("unknown", &["a"]);
        let err = save(&dir, "gone", vec![col("d", "t", "x")]).unwrap_err();
        assert!(err.contains("接続が見つかりません"), "{err}");
        let err = read(&dir, "gone").unwrap_err();
        assert!(err.contains("接続が見つかりません"), "{err}");
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_name_that_is_empty_long_or_has_a_control_character_is_refused_and_writes_nothing() {
        let dir = dir_with("refuse", &["a"]);
        let long = "あ".repeat(MAX_TEXT + 1);
        let bad = [
            col("", "t", "c"),
            col("d", "", "c"),
            col("d", "t", ""),
            col("d\n", "t", "c"),
            col("d", "t\u{0}", "c"),
            col("d", "t", "c\td"),
            col(&long, "t", "c"),
            col("d", &long, "c"),
            col("d", "t", &long),
        ];
        for column in bad {
            let err = save(&dir, "a", vec![col("d", "t", "ok"), column]).unwrap_err();
            assert!(err.ends_with("が正しくありません"), "{err}");
        }
        assert!(!dir.join(FILE).exists());
        // A name at the limit is taken.
        let longest = "あ".repeat(MAX_TEXT);
        save(&dir, "a", vec![col(&longest, &longest, &longest)]).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn more_columns_than_the_limit_are_refused_and_the_file_stays() {
        let dir = dir_with("limit", &["a"]);
        let many = |n: usize| -> Vec<MaskedColumn> {
            (0..n).map(|i| col("d", "t", &format!("c{i}"))).collect()
        };
        save(&dir, "a", many(MAX_COLUMNS)).unwrap();
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        let err = save(&dir, "a", many(MAX_COLUMNS + 1)).unwrap_err();
        assert!(err.contains(&MAX_COLUMNS.to_string()), "{err}");
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
        assert_eq!(read(&dir, "a").unwrap().len(), MAX_COLUMNS);
        // A repeat is not a new column.
        let mut again = many(MAX_COLUMNS);
        again.push(col("d", "t", "c0"));
        assert_eq!(save(&dir, "a", again).unwrap().len(), MAX_COLUMNS);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn forget_takes_only_that_connection_and_writes_nothing_when_it_has_none() {
        let dir = dir_with("forget", &["a", "b"]);
        forget(&dir, "a").unwrap();
        assert!(!dir.join(FILE).exists());
        save(&dir, "a", vec![col("d", "t", "x")]).unwrap();
        save(&dir, "b", vec![col("d", "t", "y")]).unwrap();
        forget(&dir, "a").unwrap();
        assert_eq!(read(&dir, "a").unwrap(), vec![]);
        assert_eq!(read(&dir, "b").unwrap(), vec![col("d", "t", "y")]);
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        forget(&dir, "a").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_and_a_change_leaves_it_as_it_is() {
        let broken = [
            "not json",
            r#"{"version":2,"connections":[]}"#,
            r#"{"version":1}"#,
            r#"{"version":1,"connections":[{"connection":"a","columns":[{"database":"d"}]}]}"#,
        ];
        for (n, text) in broken.into_iter().enumerate() {
            let dir = dir_with(&format!("broken{n}"), &["a"]);
            std::fs::write(dir.join(FILE), text).unwrap();
            let err = read(&dir, "a").unwrap_err();
            assert!(err.contains(FILE), "{err}");
            let err = save(&dir, "a", vec![col("d", "t", "x")]).unwrap_err();
            assert!(err.contains(FILE), "{err}");
            let err = forget(&dir, "a").unwrap_err();
            assert!(err.contains(FILE), "{err}");
            assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
            assert!(!dir.join(format!("{FILE}.tmp")).exists());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    #[cfg(unix)]
    fn a_save_and_a_forget_wait_for_the_lock_that_another_process_holds() {
        // The lock of another process is the `flock` on its own open file, which blocks this one too (the app and `tsunagiai-mcp` are two processes).
        let dir = dir_with("flock", &["a", "b"]);
        let other = lock_file(&dir).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        let (saving, forgetting) = (dir.clone(), dir.clone());
        let (sender_forget, receiver_forget) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            sender
                .send(save(&saving, "a", vec![col("d", "t", "x")]))
                .unwrap();
        });
        std::thread::spawn(move || {
            sender_forget.send(forget(&forgetting, "b")).unwrap();
        });
        let wait = std::time::Duration::from_millis(300);
        assert!(receiver.recv_timeout(wait).is_err());
        assert!(receiver_forget.recv_timeout(wait).is_err());
        assert!(!dir.join(FILE).exists());
        drop(other);
        let long = std::time::Duration::from_secs(10);
        assert!(receiver.recv_timeout(long).unwrap().is_ok());
        assert!(receiver_forget.recv_timeout(long).unwrap().is_ok());
        assert_eq!(read(&dir, "a").unwrap(), vec![col("d", "t", "x")]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
