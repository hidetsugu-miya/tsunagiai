//! Only a head start for the screen, so a broken file is as good as none.

use std::{path::Path, sync::Mutex};

use serde::{de::DeserializeOwned, Serialize};

use crate::accounts::{self, write_atomic};

// One writer at a time: two saves would otherwise share the temporary file, and an update reads what the other wrote.
static WRITING: Mutex<()> = Mutex::new(());

fn write<T: Serialize>(dir: &Path, file: &str, value: &T) -> Result<(), String> {
    let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
    write_atomic(dir, file, &text)
}

fn all_listed<'a>(listed: &[String], used: impl IntoIterator<Item = &'a str>) -> bool {
    used.into_iter().all(|u| listed.iter().any(|l| l == u))
}

/// Called under the lock: a save that began before `remove_account` must not bring a removed account's data back.
fn registered<'a>(dir: &Path, used: impl IntoIterator<Item = &'a str>) -> bool {
    matches!(accounts::load(dir), Ok(Some(listed)) if all_listed(&listed, used))
}

pub fn update<'a, T: Serialize + DeserializeOwned + Default>(
    dir: &Path,
    file: &str,
    used: impl IntoIterator<Item = &'a str>,
    change: impl FnOnce(T) -> Option<T>,
) -> Result<(), String> {
    update_and_remove(dir, file, used, change, &[])
}

pub fn update_and_remove<'a, T: Serialize + DeserializeOwned + Default>(
    dir: &Path,
    file: &str,
    used: impl IntoIterator<Item = &'a str>,
    change: impl FnOnce(T) -> Option<T>,
    stale: &[&str],
) -> Result<(), String> {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if !registered(dir, used) {
        return Ok(());
    }
    rewrite(dir, file, change, stale)
}

/// Not `update`: that takes the lock which `exclusive` already holds.
pub fn rewrite<T: Serialize + DeserializeOwned + Default>(
    dir: &Path,
    file: &str,
    change: impl FnOnce(T) -> Option<T>,
    stale: &[&str],
) -> Result<(), String> {
    match change(load(dir, file).unwrap_or_default()) {
        Some(value) => {
            write(dir, file, &value)?;
            stale.iter().try_for_each(|f| remove(dir, f))
        }
        None => Ok(()),
    }
}

/// Runs `f` while no save or update runs, so each of them sees the account list either before `f` or after it.
pub fn exclusive<R>(f: impl FnOnce() -> R) -> R {
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

pub fn load<T: DeserializeOwned>(dir: &Path, file: &str) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(file)).ok()?).ok()
}

pub fn remove(dir: &Path, file: &str) -> Result<(), String> {
    match std::fs::remove_file(dir.join(file)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("キャッシュを消せません: {e}"))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-disk-cache-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    const A: &str = "a@example.com";

    fn save<'a, T: Serialize + DeserializeOwned + Default>(
        dir: &Path,
        file: &str,
        value: T,
        used: impl IntoIterator<Item = &'a str>,
    ) -> Result<(), String> {
        update(dir, file, used, |_| Some(value))
    }

    fn register(dir: &Path, listed: &[&str]) {
        accounts::save(
            dir,
            &listed.iter().map(|a| a.to_string()).collect::<Vec<_>>(),
        )
        .unwrap();
    }

    #[test]
    fn all_listed_needs_every_used_account_in_the_list() {
        let listed = vec![A.to_string(), "b@example.com".to_string()];
        assert!(all_listed(&listed, [A, "b@example.com"]));
        assert!(all_listed(&listed, []));
        assert!(!all_listed(&listed, [A, "c@example.com"]));
        assert!(!all_listed(&[], [A]));
    }

    #[test]
    fn nothing_is_kept_for_a_removed_account_or_without_an_account_list() {
        let dir = temp_dir("removed");
        save(&dir, "a.json", vec![1], [A]).unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), None);
        register(&dir, &["b@example.com"]);
        save(&dir, "a.json", vec![1], [A]).unwrap();
        update(&dir, "a.json", [A], |v: Vec<u32>| Some(v)).unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn update_that_returns_none_leaves_the_file_alone() {
        let dir = temp_dir("none");
        register(&dir, &[A]);
        save(&dir, "a.json", vec![1], [A]).unwrap();
        update(&dir, "a.json", [A], |_: Vec<u32>| None).unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), Some(vec![1]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn saved_value_loads_back_and_leaves_no_temporary_file() {
        let dir = temp_dir("round-trip");
        register(&dir, &[A]);
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), None);
        save(&dir, "a.json", vec![1, 2], [A]).unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), Some(vec![1, 2]));
        assert!(!dir.join("a.json.tmp").exists());
        remove(&dir, "a.json").unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), None);
        remove(&dir, "a.json").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn broken_file_is_none() {
        let dir = temp_dir("broken");
        std::fs::create_dir_all(&dir).unwrap();
        for text in ["", "{", "[1,", "\"x\""] {
            std::fs::write(dir.join("a.json"), text).unwrap();
            assert_eq!(load::<Vec<u32>>(&dir, "a.json"), None, "{text}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn update_starts_from_the_kept_value_or_the_default() {
        let dir = temp_dir("update");
        register(&dir, &[A]);
        update(&dir, "a.json", [A], |mut v: Vec<u32>| {
            v.push(1);
            Some(v)
        })
        .unwrap();
        update(&dir, "a.json", [A], |mut v: Vec<u32>| {
            v.push(2);
            Some(v)
        })
        .unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), Some(vec![1, 2]));
        std::fs::write(dir.join("a.json"), "{").unwrap();
        update(&dir, "a.json", [A], |mut v: Vec<u32>| {
            v.push(3);
            Some(v)
        })
        .unwrap();
        assert_eq!(load::<Vec<u32>>(&dir, "a.json"), Some(vec![3]));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
