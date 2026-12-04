//! A-45 and #1242: the files of `src-tauri/preview-plugin/` and `src-tauri/lsp-plugin/` that are embedded in the binary at build time (`build.rs`), and how a folder is written whole (`replace_dir`, `ensure_plugin`).
//! `PREVIEW_PLUGIN` (A-45) is the plugin of `src-tauri/preview-plugin/`, which `preview_plugin` writes with `ensure_plugin`.
//! Each list is `(path relative to its folder with "/", contents)`.

use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

use sha2::{Digest, Sha256};

include!(concat!(env!("OUT_DIR"), "/formation_assets.rs"));

/// The file of a plugin's folder that holds the hash of the plugin that was written (`plugin_mark`): it is replaced with the folder, so the two cannot disagree.
const MARK_FILE: &str = ".tsunagiai-plugin-hash";

/// The hash of `files` (their paths and contents, in order): what tells that the folder holds this very plugin.
fn plugin_mark(files: &[(&str, &str)]) -> String {
    let mut hash = Sha256::new();
    for (path, text) in files {
        hash.update(path.as_bytes());
        hash.update([0]);
        hash.update(text.as_bytes());
        hash.update([0]);
    }
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Whether `dir` holds `files` as `replace_dir` wrote them for `mark`: a real folder (not a link), the mark file with `mark`, and every file there with the length it has, so that a file that a crash left empty or cut is told. The contents are not read again.
fn holds_plugin(dir: &Path, files: &[(&str, &str)], mark: &str) -> bool {
    std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir())
        && std::fs::read_to_string(dir.join(MARK_FILE)).is_ok_and(|text| text == mark)
        && files.iter().all(|(path, text)| {
            std::fs::symlink_metadata(dir.join(path))
                .is_ok_and(|m| m.is_file() && m.len() == text.len() as u64)
        })
}

/// Makes `dir` hold `plugin`, as a whole, with its mark. A folder that already holds this plugin (`holds_plugin`) is left as it is: a launch does not write the files again, and the others that read the folder never see it replaced.
pub(crate) fn ensure_plugin(dir: &Path, plugin: &[(&str, &str)]) -> Result<(), String> {
    let mark = plugin_mark(plugin);
    if !holds_plugin(dir, plugin, &mark) {
        let mut files = plugin.to_vec();
        files.push((MARK_FILE, &mark));
        replace_dir(dir, &files)?;
    }
    Ok(())
}

static STAGING: AtomicUsize = AtomicUsize::new(0);

/// The folder that holds `target`.
fn parent_of(target: &Path) -> Result<&Path, String> {
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(_)) => Ok(parent),
        _ => Err(format!("{} を作れません", target.display())),
    }
}

/// A name beside `target` for the folder of the kind `kind` that is written or moved aside while `target` is replaced: it starts with a dot and holds the process and a count, so that two writers do not meet in it.
fn beside(target: &Path, kind: &str) -> Result<PathBuf, String> {
    let name = target.file_name().unwrap_or_default();
    Ok(parent_of(target)?.join(format!(
        ".{}.{kind}-{}-{}",
        name.to_string_lossy(),
        std::process::id(),
        STAGING.fetch_add(1, Ordering::Relaxed)
    )))
}

/// Makes `target` a folder that holds exactly `files` and nothing else: the files are written in a folder beside it, which then takes its place, so a file that `files` no longer lists does not stay and a failure leaves the old `target` as it was, with no half-written folder.
/// The folder beside it has a name that starts with a dot and holds the process and a count, so that two writers do not meet in it; it is removed when the write fails.
/// What was at `target` is moved aside by a rename and removed only after the new folder is in its place, so a reader never waits for a removal: `target` is missing for the time between two renames and no longer. The files are not synced one by one: the folder is synced before it is renamed.
/// A link in `target`'s place is moved aside and removed, not followed. When another process has put a folder there first, its folder is kept: both wrote the same files.
pub(crate) fn replace_dir<T: AsRef<[u8]>>(
    target: &Path,
    files: &[(&str, T)],
) -> Result<(), String> {
    let parent = parent_of(target)?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("{} を作れません: {e}", parent.display()))?;
    let (staging, old) = (beside(target, "new")?, beside(target, "old")?);
    let _ = remove_old(&staging);
    let moved = write_files(&staging, files).and_then(|()| swap(&staging, target, &old));
    let _ = remove_old(&staging);
    let _ = remove_old(&old);
    moved
}

/// Puts the folder `staging` in the place of `target`: what is at `target` goes to `old` first (and comes back when `staging` cannot be placed).
fn swap(staging: &Path, target: &Path, old: &Path) -> Result<(), String> {
    let aside = std::fs::symlink_metadata(target).is_ok()
        && std::fs::rename(target, old)
            .map_err(|e| format!("{} を外せません: {e}", target.display()))
            .map(|()| true)?;
    std::fs::rename(staging, target)
        .or_else(|e| if target.is_dir() { Ok(()) } else { Err(e) })
        .map_err(|e| {
            if aside {
                let _ = std::fs::rename(old, target);
            }
            format!("{} を置けません: {e}", target.display())
        })
}

fn write_files<T: AsRef<[u8]>>(dir: &Path, files: &[(&str, T)]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    for (relative, text) in files {
        let path = dir.join(relative);
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)
                .map_err(|e| format!("{} を作れません: {e}", folder.display()))?;
        }
        std::fs::write(&path, text).map_err(|e| format!("{} を書けません: {e}", path.display()))?;
    }
    // The entries of the folder reach the disk before the rename that publishes it; a platform that cannot open a folder is left to its own order.
    if let Ok(folder) = std::fs::File::open(dir) {
        let _ = folder.sync_all();
    }
    Ok(())
}

/// Removes what is at `path` (a folder with its contents, a file, or a link, which is not followed). Nothing there is fine.
pub(crate) fn remove_old(path: &Path) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return Ok(());
    };
    let removed = if meta.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    removed.map_err(|e| format!("{} を外せません: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-formation-assets-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn replacing_a_folder_leaves_exactly_the_listed_files() {
        let root = temp_dir("replace");
        let target = root.join("a/b");
        std::fs::create_dir_all(target.join("old")).unwrap();
        std::fs::write(target.join("old/stale.md"), "stale").unwrap();
        std::fs::write(target.join("SKILL.md"), "old").unwrap();
        replace_dir(&target, &[("SKILL.md", "new"), ("references/x/y.md", "y")]).unwrap();
        assert_eq!(entries(&target), ["SKILL.md", "references"]);
        assert_eq!(
            std::fs::read_to_string(target.join("SKILL.md")).unwrap(),
            "new"
        );
        assert_eq!(
            std::fs::read_to_string(target.join("references/x/y.md")).unwrap(),
            "y"
        );
        // Nothing of the writing stays beside the folder, and the next replacement works the same.
        assert_eq!(entries(&root.join("a")), ["b"]);
        replace_dir(&target, &[("only.md", "1")]).unwrap();
        assert_eq!(entries(&target), ["only.md"]);
        replace_dir::<&str>(&target, &[]).unwrap();
        assert!(entries(&target).is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failed_write_keeps_the_old_folder_and_leaves_no_half_written_one() {
        let root = temp_dir("replace-fails");
        let target = root.join("skill");
        replace_dir(&target, &[("SKILL.md", "old")]).unwrap();
        // `a` is a file, so `a/b` cannot be written.
        let err = replace_dir(&target, &[("a", "x"), ("a/b", "y")]).unwrap_err();
        assert!(err.contains("を作れません"), "{err}");
        assert_eq!(
            std::fs::read_to_string(target.join("SKILL.md")).unwrap(),
            "old"
        );
        assert_eq!(entries(&root), ["skill"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_place_of_the_folder_is_removed_and_not_followed() {
        let root = temp_dir("replace-link");
        let elsewhere = root.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("keep.md"), "keep").unwrap();
        let target = root.join("skill");
        std::os::unix::fs::symlink(&elsewhere, &target).unwrap();
        replace_dir(&target, &[("SKILL.md", "new")]).unwrap();
        assert!(!std::fs::symlink_metadata(&target).unwrap().is_symlink());
        assert_eq!(entries(&target), ["SKILL.md"]);
        assert_eq!(entries(&elsewhere), ["keep.md"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    const SAMPLE: &[(&str, &str)] = &[
        (".claude-plugin/plugin.json", "{}"),
        ("skills/x/SKILL.md", "skill"),
    ];

    #[test]
    fn a_plugin_is_written_as_a_whole_with_its_hash() {
        let config = temp_dir("plugin");
        let dir = config.join("plugin");
        std::fs::create_dir_all(dir.join("skills/gone")).unwrap();
        std::fs::write(dir.join("skills/gone/SKILL.md"), "old").unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(!dir.join("skills/gone").exists());
        for (path, text) in SAMPLE {
            assert_eq!(&std::fs::read_to_string(dir.join(path)).unwrap(), text);
        }
        assert_eq!(
            std::fs::read_to_string(dir.join(MARK_FILE)).unwrap(),
            plugin_mark(SAMPLE)
        );
        assert_eq!(entries(&config), ["plugin"]);
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn a_folder_that_holds_this_plugin_is_not_written_again_and_any_other_is() {
        let config = temp_dir("plugin-again");
        let dir = config.join("plugin");
        ensure_plugin(&dir, SAMPLE).unwrap();
        // A file that the plugin does not list stays: nothing was replaced.
        std::fs::write(dir.join("marker.txt"), "still here").unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(dir.join("marker.txt").exists());
        let (path, text) = SAMPLE[1];
        // A file that a crash cut short, or left missing, makes the folder be written again.
        std::fs::write(dir.join(path), &text[..text.len() - 1]).unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(!dir.join("marker.txt").exists());
        assert_eq!(std::fs::read_to_string(dir.join(path)).unwrap(), text);
        std::fs::write(dir.join("marker.txt"), "x").unwrap();
        std::fs::remove_file(dir.join(path)).unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(!dir.join("marker.txt").exists());
        // So does another mark (another plugin), and a folder with none.
        std::fs::write(dir.join("marker.txt"), "x").unwrap();
        std::fs::write(dir.join(MARK_FILE), "another").unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(!dir.join("marker.txt").exists());
        std::fs::write(dir.join("marker.txt"), "x").unwrap();
        std::fs::remove_file(dir.join(MARK_FILE)).unwrap();
        ensure_plugin(&dir, SAMPLE).unwrap();
        assert!(!dir.join("marker.txt").exists());
        assert_eq!(entries(&config), ["plugin"]);
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_mark_of_a_plugin_changes_with_any_path_or_text() {
        let base = plugin_mark(&[("a.md", "1"), ("b.md", "2")]);
        assert_eq!(base, plugin_mark(&[("a.md", "1"), ("b.md", "2")]));
        assert_ne!(base, plugin_mark(&[("a.md", "1"), ("b.md", "3")]));
        assert_ne!(base, plugin_mark(&[("a.md", "1"), ("c.md", "2")]));
        assert_ne!(base, plugin_mark(&[("a.md", "12"), ("b.md", "")]));
        assert_ne!(base, plugin_mark(&[("a.md", "1")]));
    }

    #[test]
    fn a_replaced_folder_is_swapped_in_with_the_old_one_removed_only_afterwards() {
        let root = temp_dir("swap");
        let target = root.join("skill");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("SKILL.md"), "old").unwrap();
        let (staging, old) = (root.join(".new"), root.join(".old"));
        write_files(&staging, &[("SKILL.md", "new")]).unwrap();
        swap(&staging, &target, &old).unwrap();
        assert_eq!(
            std::fs::read_to_string(target.join("SKILL.md")).unwrap(),
            "new"
        );
        // What was there is beside it until it is removed, whole.
        assert_eq!(
            std::fs::read_to_string(old.join("SKILL.md")).unwrap(),
            "old"
        );
        assert!(!staging.exists());
        // A staging folder that cannot be placed gives the old folder back.
        let missing = root.join(".missing");
        let again_old = root.join(".old2");
        std::fs::remove_dir_all(&target).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("SKILL.md"), "kept").unwrap();
        assert!(swap(&missing, &target, &again_old).is_err());
        assert_eq!(
            std::fs::read_to_string(target.join("SKILL.md")).unwrap(),
            "kept"
        );
        assert!(!again_old.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
