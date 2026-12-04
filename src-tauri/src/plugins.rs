//! The file helpers of the Skills tab (A-32, `skills.rs`) and of the files dropped on the terminal of a formation's leader (A-37, `formation_drops.rs`): a folder of the owner's skills is read, listed, saved and given attachments through the checks here (the name of a folder is one name of a folder, a path stays inside it, a link that leads out is refused, a save writes only when the disk still holds the text that was read).
//! The Plugins tab (A-51) and the owner's plugins folder `~/.local/share/tsunagiai/plugins/` that this module once managed are retired (#1925); the name of the module stays for the commands that call these helpers.

use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
#[cfg(test)]
use ts_rs::TS;

use crate::orca_attach::AttachedFile;
use crate::orca_files::{
    check_written, disk_text, editor_text, OrcaFileText, OrcaSaveState, OrcaSaved, NOT_UTF8,
};

/// A-32: the largest file of a skill that the editor opens and saves.
const FILE_MAX: usize = 2 * 1024 * 1024;

/// A-32: the names that the file tree leaves out.
const TREE_HIDDEN: [&str; 2] = [".git", ".DS_Store"];

/// The folder `folder` in `root` (A-32: where a Claude Code pane of the Skills tab runs). `folder` comes from the screen, so it must be one name of a folder of `root`, not starting with a dot (as the list leaves them out), and no path: nothing with `/`, `\` or a NUL, which could lead out of `root`. A link to a folder is the owner's own and is followed.
pub(crate) fn folder_dir(root: &Path, folder: &str, label: &str) -> Result<PathBuf, String> {
    let one_name =
        !folder.is_empty() && !folder.starts_with('.') && !folder.contains(['/', '\\', '\0']);
    let path = root.join(folder);
    if one_name && path.is_dir() {
        return Ok(path);
    }
    Err(format!("{label}「{folder}」がありません"))
}

/// One entry of a folder of a skill (A-32): its name, and whether it is a folder (a link to a folder is one).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct PluginEntry {
    pub name: String,
    pub folder: bool,
}

/// The real path of `relative` (from the folder `root`; `allow_empty`: the empty one is `root` itself), kept inside `root`. `relative` comes from the screen, so it is checked as a path of the worktrees is (`check_written`: no empty part, `.`, `..`, `\`, control character such as NUL, and no absolute path, whose first part is empty), and the path that is found after the links are followed must still be under the real path of `root`: a link that leads out is refused, whatever it points at. `None` is a path that is not there (a link that leads nowhere too).
fn resolve_in(
    root: &Path,
    relative: &str,
    allow_empty: bool,
    label: &str,
) -> Result<Option<PathBuf>, String> {
    check_written(relative, allow_empty)?;
    let root = root
        .canonicalize()
        .map_err(|e| format!("{label}のフォルダを開けません: {e}"))?;
    let real = match root.join(relative).canonicalize() {
        Ok(real) => real,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{relative} を開けません: {e}")),
    };
    if !real.starts_with(&root) {
        return Err(format!("{label}のフォルダの外は開けません"));
    }
    Ok(Some(real))
}

/// The entries of the folder `relative` of `root` (the empty one is `root` itself): the folders first and then the files, each by name (the case of a letter breaks a tie last). `.git` and `.DS_Store` are left out and the other dot names are shown (`.mcp.json`).
pub(crate) fn list_dir_in(
    root: &Path,
    relative: &str,
    label: &str,
) -> Result<Vec<PluginEntry>, String> {
    let dir = resolve_in(root, relative, true, label)?.ok_or("フォルダが見つかりません")?;
    if !dir.is_dir() {
        return Err(format!("{relative} はフォルダではありません"));
    }
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("フォルダを読めません: {e}"))?;
    let mut list: Vec<PluginEntry> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            (!TREE_HIDDEN.contains(&name.as_str())).then(|| PluginEntry {
                folder: entry.path().is_dir(),
                name,
            })
        })
        .collect();
    list.sort_by(|a, b| {
        b.folder
            .cmp(&a.folder)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(list)
}

/// The signature of a text: SHA-256 of it, in hex. The save compares it with the file on the disk, so a file that another process changed is never overwritten.
fn signature_of(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn too_large() -> String {
    format!(
        "{} MiB を超えるファイルは開けません",
        FILE_MAX / 1024 / 1024
    )
}

/// The text of the file `relative` for the editor: the whole file as UTF-8 up to `FILE_MAX`, with LF line ends (`crlf` says it has CRLF), its language and its signature. A file that is too large, is not UTF-8 or holds a NUL (a binary file), and one whose line ends are mixed, is refused in Japanese.
///
/// A file whose signature is `known` (the editor's reread of a text it holds already, every few seconds) is answered with no content: the signature alone, an empty `content` and `language`, and `crlf` false, so that the text does not cross to the screen for nothing, which keeps what it has when the signature is the one it holds.
pub(crate) fn read_file_in(
    root: &Path,
    relative: &str,
    known: Option<&str>,
    label: &str,
) -> Result<OrcaFileText, String> {
    let path = resolve_in(root, relative, false, label)?.ok_or("ファイルが見つかりません")?;
    let meta = std::fs::metadata(&path).map_err(|e| format!("{relative} を読めません: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{relative} はファイルではありません"));
    }
    if meta.len() > FILE_MAX as u64 {
        return Err(too_large());
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("{relative} を読めません: {e}"))?;
    let text = String::from_utf8(bytes).map_err(|_| NOT_UTF8.to_owned())?;
    if text.contains('\0') {
        return Err("バイナリのファイルは開けません".to_owned());
    }
    let signature = signature_of(&text);
    if known == Some(signature.as_str()) {
        return Ok(OrcaFileText {
            content: String::new(),
            crlf: false,
            signature,
            language: String::new(),
        });
    }
    editor_text(&text, relative, signature)
}

/// Saves `content` (LF line ends; `crlf` brings the file's own back) over the file `relative` when the disk still holds the text whose signature is `signature`: else nothing is written and the state says why (`changed`: another text, `missing`: no file, `not-utf8`). The text goes to a temporary file beside the file and is renamed over it, so a failed write leaves the file as it was, and the file keeps its mode.
pub(crate) fn write_file_in(
    root: &Path,
    relative: &str,
    content: &str,
    crlf: bool,
    signature: &str,
    label: &str,
) -> Result<OrcaSaved, String> {
    if content.len() > FILE_MAX {
        return Err(too_large());
    }
    let refused = |state| {
        Ok(OrcaSaved {
            state,
            signature: signature.to_owned(),
        })
    };
    let Some(path) = resolve_in(root, relative, false, label)? else {
        return refused(OrcaSaveState::Missing);
    };
    let current = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return refused(OrcaSaveState::Missing)
        }
        Err(e) => return Err(format!("{relative} を読めません: {e}")),
    };
    let Ok(current) = String::from_utf8(current) else {
        return refused(OrcaSaveState::NotUtf8);
    };
    if signature_of(&current) != signature {
        return refused(OrcaSaveState::Changed);
    }
    let text = disk_text(content, crlf);
    replace_file(&path, text.as_bytes())
        .map_err(|e| format!("{relative} を保存できません: {e}"))?;
    Ok(OrcaSaved {
        state: OrcaSaveState::Saved,
        signature: signature_of(&text),
    })
}

/// Writes `bytes` to a temporary file beside `path`, gives it the mode of `path` and renames it over `path`; the temporary file is removed when a step fails.
fn replace_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temp = path.with_file_name(format!(".{name}.tsunagiai-{}.tmp", std::process::id()));
    let written = std::fs::write(&temp, bytes)
        .and_then(|()| std::fs::set_permissions(&temp, std::fs::metadata(path)?.permissions()))
        .and_then(|()| std::fs::rename(&temp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    written
}

/// Writes `bytes` to a new file in `dir` under the first free name of `orca_attach::numbered` (`name`, `{stem} copy{ext}`, ...), using `create_new` (mode 0600 on Unix) so nothing is overwritten and symlinks are never followed.
pub(crate) fn write_unique(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    for n in 0..=crate::orca_attach::COPIES {
        let candidate = crate::orca_attach::numbered(name, n)?;
        let path = dir.join(&candidate);
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes) {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("ファイルを保存できません: {e}"));
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("ファイルを保存できません: {e}")),
        }
    }
    Err("同じ名前のファイルが多すぎます".into())
}

/// Creates one directory level (mode `0o700` on Unix, allowing `AlreadyExists`) and immediately verifies via `symlink_metadata` that it is a real directory, not a symlink.
pub(crate) fn ensure_real_dir(dir: &Path) -> Result<(), String> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(format!("添付ファイルの保存先を作れません: {e}")),
    }
    let meta = std::fs::symlink_metadata(dir)
        .map_err(|e| format!("添付ファイルの保存先を確認できません: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("添付ファイルの保存先がフォルダではありません".to_owned());
    }
    Ok(())
}

/// A-32 (#1698): validates `folder` against `root`, prepares `name` and `data` (base64, up to 20 MiB, non-empty, magic-byte image detection and extension completion via `orca_attach::prepare`), writes the bytes atomically into `{config_dir}/{drops_dir}/{folder}/` outside the workspace folder, and returns `AttachedFile { text, bracketed }`.
pub(crate) fn attach_file_in(
    root: &Path,
    config_dir: &Path,
    drops_dir: &str,
    folder: &str,
    name: &str,
    data: &str,
    label: &str,
) -> Result<AttachedFile, String> {
    folder_dir(root, folder, label)?;
    let (placed, image, bytes) = crate::orca_attach::prepare(name, data)?;
    std::fs::create_dir_all(config_dir)
        .map_err(|e| format!("添付ファイルの保存先を作れません: {e}"))?;
    let drops_root = config_dir.join(drops_dir);
    ensure_real_dir(&drops_root)?;
    let dest_dir = drops_root.join(folder);
    ensure_real_dir(&dest_dir)?;
    let path = write_unique(&dest_dir, &placed, &bytes)?;
    let path_str = match path.to_str() {
        Some(s) => s,
        None => {
            let _ = std::fs::remove_file(&path);
            return Err("ファイルの保存先を文字にできません".to_owned());
        }
    };
    let attached = crate::orca_attach::typed_text(path_str, image);
    if attached.is_err() {
        let _ = std::fs::remove_file(&path);
    }
    attached
}

#[cfg(test)]
mod tests {
    use super::*;

    const LABEL: &str = "スキル";
    const DROPS_DIR: &str = "skill-drops";

    fn resolve(root: &Path, relative: &str, allow_empty: bool) -> Result<Option<PathBuf>, String> {
        resolve_in(root, relative, allow_empty, LABEL)
    }

    fn list_dir(root: &Path, relative: &str) -> Result<Vec<PluginEntry>, String> {
        list_dir_in(root, relative, LABEL)
    }

    fn read_file(root: &Path, relative: &str, known: Option<&str>) -> Result<OrcaFileText, String> {
        read_file_in(root, relative, known, LABEL)
    }

    /// `read_file` with no signature held.
    fn read_text(root: &Path, relative: &str) -> Result<OrcaFileText, String> {
        read_file(root, relative, None)
    }

    fn write_file(
        root: &Path,
        relative: &str,
        content: &str,
        crlf: bool,
        signature: &str,
    ) -> Result<OrcaSaved, String> {
        write_file_in(root, relative, content, crlf, signature, LABEL)
    }

    fn attach_file(
        root: &Path,
        config_dir: &Path,
        folder: &str,
        name: &str,
        data: &str,
    ) -> Result<AttachedFile, String> {
        attach_file_in(root, config_dir, DROPS_DIR, folder, name, data, LABEL)
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-workspace-files-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_pane_runs_only_in_one_folder_of_the_root() {
        let root = temp_dir("pane-dir");
        std::fs::create_dir_all(root.join("mine")).unwrap();
        std::fs::create_dir_all(root.join(".hidden")).unwrap();
        std::fs::write(root.join("file"), "x").unwrap();
        assert_eq!(folder_dir(&root, "mine", LABEL).unwrap(), root.join("mine"));
        for bad in [
            "", ".", "..", ".hidden", "file", "missing", "mine/..", "../x", "/", "mine/", "a\\b",
            "a\0b",
        ] {
            let error = folder_dir(&root, bad, LABEL).unwrap_err();
            assert!(error.contains("がありません"), "{bad:?}: {error}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A folder with the files `files` (relative path, text).
    fn folder_with(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let root = temp_dir(name);
        for (relative, text) in files {
            let path = root.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        root
    }

    fn names(entries: &[PluginEntry]) -> Vec<(&str, bool)> {
        entries
            .iter()
            .map(|e| (e.name.as_str(), e.folder))
            .collect()
    }

    #[test]
    fn a_path_of_the_screen_stays_inside_the_folder() {
        let root = folder_with("resolve", &[("a/b.md", "x"), ("c.md", "y")]);
        let real = root.canonicalize().unwrap();
        assert_eq!(resolve(&root, "", true).unwrap(), Some(real.clone()));
        assert_eq!(resolve(&root, "a", true).unwrap(), Some(real.join("a")));
        assert_eq!(
            resolve(&root, "a/b.md", false).unwrap(),
            Some(real.join("a/b.md"))
        );
        // A path that is not there is none, and is no error.
        assert_eq!(resolve(&root, "a/none.md", false).unwrap(), None);
        // The empty path is the folder only where it is allowed.
        assert!(resolve(&root, "", false).is_err());
        for bad in [
            "..",
            "../x",
            "a/../c.md",
            ".",
            "./c.md",
            "/etc/passwd",
            "/c.md",
            "a//b.md",
            "a/",
            "a\\b.md",
            "a\0b.md",
            "a\nb.md",
        ] {
            assert!(resolve(&root, bad, true).is_err(), "{bad:?}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_out_of_the_folder_is_refused_and_one_that_stays_is_followed() {
        let outer = temp_dir("link");
        let root = outer.join("root");
        std::fs::create_dir_all(root.join("inner")).unwrap();
        std::fs::write(root.join("inner/in.md"), "in").unwrap();
        std::fs::create_dir_all(outer.join("other")).unwrap();
        std::fs::write(outer.join("secret.md"), "secret").unwrap();
        std::fs::write(outer.join("other/o.md"), "o").unwrap();
        std::os::unix::fs::symlink(outer.join("secret.md"), root.join("file-out")).unwrap();
        std::os::unix::fs::symlink(outer.join("other"), root.join("dir-out")).unwrap();
        std::os::unix::fs::symlink("inner/in.md", root.join("file-in")).unwrap();
        std::os::unix::fs::symlink(root.join("inner"), root.join("dir-in")).unwrap();
        std::os::unix::fs::symlink("nowhere", root.join("dangling")).unwrap();
        // Out: read, list and write are all refused, and the file outside is left as it was.
        assert!(read_text(&root, "file-out").unwrap_err().contains("の外"));
        assert!(read_text(&root, "dir-out/o.md")
            .unwrap_err()
            .contains("の外"));
        assert!(list_dir(&root, "dir-out").unwrap_err().contains("の外"));
        assert!(
            write_file(&root, "file-out", "x", false, &signature_of("secret"))
                .unwrap_err()
                .contains("の外")
        );
        assert_eq!(
            std::fs::read_to_string(outer.join("secret.md")).unwrap(),
            "secret"
        );
        // In: followed.
        assert_eq!(read_text(&root, "file-in").unwrap().content, "in");
        assert_eq!(read_text(&root, "dir-in/in.md").unwrap().content, "in");
        // A link that leads nowhere is no file.
        assert!(read_text(&root, "dangling")
            .unwrap_err()
            .contains("見つかりません"));
        // The list shows each link as what it leads to, and a link that leaves is still listed (it cannot be opened).
        let listed = list_dir(&root, "").unwrap();
        assert_eq!(
            names(&listed),
            [
                ("dir-in", true),
                ("dir-out", true),
                ("inner", true),
                ("dangling", false),
                ("file-in", false),
                ("file-out", false)
            ]
        );
        std::fs::remove_dir_all(outer).unwrap();
    }

    #[test]
    fn a_folder_is_listed_with_its_folders_first_by_name_and_without_git_and_ds_store() {
        let root = folder_with(
            "list-dir",
            &[
                (".config/settings.json", "{}"),
                (".git/HEAD", "x"),
                (".DS_Store", "x"),
                (".mcp.json", "{}"),
                ("skills/review/SKILL.md", "x"),
                ("agents/a.md", "x"),
                ("README.md", "x"),
                ("alpha.md", "x"),
                ("Beta.md", "x"),
            ],
        );
        assert_eq!(
            names(&list_dir(&root, "").unwrap()),
            [
                (".config", true),
                ("agents", true),
                ("skills", true),
                (".mcp.json", false),
                ("alpha.md", false),
                ("Beta.md", false),
                ("README.md", false),
            ]
        );
        assert_eq!(
            names(&list_dir(&root, "skills/review").unwrap()),
            [("SKILL.md", false)]
        );
        // A file is no folder, and a folder that is not there is refused.
        assert!(list_dir(&root, "alpha.md")
            .unwrap_err()
            .contains("フォルダではありません"));
        assert!(list_dir(&root, "none")
            .unwrap_err()
            .contains("見つかりません"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_file_is_read_as_text_with_its_language_and_a_signature_of_the_disk() {
        let root = folder_with(
            "read",
            &[
                ("skills/x/SKILL.md", "---\nname: x\n---\n"),
                (".mcp.json", "{}\n"),
                ("crlf.md", "a\r\nb\r\n"),
                ("empty.md", ""),
            ],
        );
        let skill = read_text(&root, "skills/x/SKILL.md").unwrap();
        assert_eq!(skill.content, "---\nname: x\n---\n");
        assert_eq!(skill.language, "markdown");
        assert!(!skill.crlf);
        assert_eq!(skill.signature, signature_of("---\nname: x\n---\n"));
        assert_eq!(read_text(&root, ".mcp.json").unwrap().language, "json");
        // CRLF is given as LF, and the signature is the disk's.
        let crlf = read_text(&root, "crlf.md").unwrap();
        assert_eq!((crlf.content.as_str(), crlf.crlf), ("a\nb\n", true));
        assert_eq!(crlf.signature, signature_of("a\r\nb\r\n"));
        assert_eq!(read_text(&root, "empty.md").unwrap().content, "");
        // A reread with the signature the editor holds gets no text back, and any other signature gets the text.
        let same = read_file(&root, "crlf.md", Some(crlf.signature.as_str())).unwrap();
        assert_eq!(same.signature, crlf.signature);
        assert_eq!((same.content.as_str(), same.language.as_str()), ("", ""));
        let other = read_file(&root, "crlf.md", Some("old")).unwrap();
        assert_eq!(other.content, "a\nb\n");
        assert_eq!(other.language, crlf.language);
        // A file that cannot be read is an error with the signature too.
        assert!(read_file(&root, "none.md", Some("x")).is_err());
        // SHA-256 of "abc".
        assert_eq!(
            signature_of("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_file_that_is_not_text_or_too_large_or_not_there_is_refused_in_japanese() {
        let root = folder_with(
            "read-refused",
            &[("dir/x.md", "x"), ("mixed.md", "a\r\nb\n")],
        );
        std::fs::write(root.join("latin.md"), [0x66, 0x6f, 0x80, 0x6f]).unwrap();
        std::fs::write(root.join("bin.dat"), b"a\0b").unwrap();
        std::fs::write(root.join("big.md"), vec![b'a'; FILE_MAX + 1]).unwrap();
        std::fs::write(root.join("limit.md"), vec![b'a'; FILE_MAX]).unwrap();
        assert!(read_text(&root, "latin.md").unwrap_err().contains("UTF-8"));
        assert!(read_text(&root, "bin.dat")
            .unwrap_err()
            .contains("バイナリ"));
        assert!(read_text(&root, "big.md").unwrap_err().contains("2 MiB"));
        assert_eq!(
            read_text(&root, "limit.md").unwrap().content.len(),
            FILE_MAX
        );
        assert!(read_text(&root, "mixed.md")
            .unwrap_err()
            .contains("改行コード"));
        assert!(read_text(&root, "dir")
            .unwrap_err()
            .contains("ファイルではありません"));
        assert!(read_text(&root, "none.md")
            .unwrap_err()
            .contains("見つかりません"));
        assert!(read_text(&root, "../x").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_save_writes_the_text_when_the_disk_is_as_it_was_read() {
        let root = folder_with("write", &[("a.md", "one\n"), ("crlf.md", "a\r\nb\r\n")]);
        let read = read_text(&root, "a.md").unwrap();
        let saved = write_file(&root, "a.md", "two\n", false, &read.signature).unwrap();
        assert_eq!(saved.state, OrcaSaveState::Saved);
        assert_eq!(std::fs::read_to_string(root.join("a.md")).unwrap(), "two\n");
        assert_eq!(saved.signature, signature_of("two\n"));
        // The signature that the save answers is the one of the next save.
        let again = write_file(&root, "a.md", "three\n", false, &saved.signature).unwrap();
        assert_eq!(again.state, OrcaSaveState::Saved);
        // The line ends of the file come back.
        let crlf = read_text(&root, "crlf.md").unwrap();
        let saved = write_file(&root, "crlf.md", "a\nb\nc\n", crlf.crlf, &crlf.signature).unwrap();
        assert_eq!(saved.state, OrcaSaveState::Saved);
        assert_eq!(
            std::fs::read_to_string(root.join("crlf.md")).unwrap(),
            "a\r\nb\r\nc\r\n"
        );
        // No temporary file is left beside it.
        let left: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().into_string().unwrap())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_save_is_refused_and_writes_nothing_when_the_disk_changed_or_the_file_is_gone() {
        let root = folder_with("write-refused", &[("a.md", "one\n"), ("x/b.md", "b")]);
        let stale = read_text(&root, "a.md").unwrap().signature;
        std::fs::write(root.join("a.md"), "changed elsewhere\n").unwrap();
        let refused = write_file(&root, "a.md", "mine\n", false, &stale).unwrap();
        assert_eq!(refused.state, OrcaSaveState::Changed);
        assert_eq!(refused.signature, stale);
        assert_eq!(
            std::fs::read_to_string(root.join("a.md")).unwrap(),
            "changed elsewhere\n"
        );
        // A file that is not there, and a file that is not UTF-8 now.
        assert_eq!(
            write_file(&root, "none.md", "x", false, &stale)
                .unwrap()
                .state,
            OrcaSaveState::Missing
        );
        std::fs::write(root.join("a.md"), [0xff, 0xfe]).unwrap();
        assert_eq!(
            write_file(&root, "a.md", "x", false, &stale).unwrap().state,
            OrcaSaveState::NotUtf8
        );
        assert_eq!(std::fs::read(root.join("a.md")).unwrap(), [0xff, 0xfe]);
        // A path out of the folder and a text over the limit are errors.
        assert!(write_file(&root, "../a.md", "x", false, &stale).is_err());
        let big = "a".repeat(FILE_MAX + 1);
        assert!(write_file(&root, "x/b.md", &big, false, &signature_of("b"))
            .unwrap_err()
            .contains("2 MiB"));
        assert_eq!(std::fs::read_to_string(root.join("x/b.md")).unwrap(), "b");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_save_keeps_the_mode_of_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let root = folder_with("write-mode", &[("run.sh", "echo 1\n")]);
        std::fs::set_permissions(root.join("run.sh"), std::fs::Permissions::from_mode(0o755))
            .unwrap();
        let read = read_text(&root, "run.sh").unwrap();
        write_file(&root, "run.sh", "echo 2\n", false, &read.signature).unwrap();
        let mode = std::fs::metadata(root.join("run.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn attach_saves_images_and_files_outside_the_folder_with_dedup_and_formatting() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let base = temp_dir("attach");
        let root_dir = base.join("root");
        let config_dir = base.join("Application Support");
        std::fs::create_dir_all(&root_dir).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::create_dir_all(root_dir.join("alpha")).unwrap();

        let png = [b"\x89PNG\r\n\x1a\n".as_slice(), b"pixels"].concat();
        let png_b64 = STANDARD.encode(&png);
        // Image without extension gets `.png`, saved under `{config_dir}/skill-drops/alpha/`, escaped path with bracketed paste.
        let first = attach_file(&root_dir, &config_dir, "alpha", "image", &png_b64).unwrap();
        let expected_path = config_dir.join("skill-drops/alpha/image.png");
        assert!(expected_path.is_file());
        assert_eq!(std::fs::read(&expected_path).unwrap(), png);
        assert!(first.bracketed);
        assert_eq!(
            first.text,
            format!("{} ", expected_path.to_str().unwrap().replace(' ', "\\ "))
        );
        // Nothing was written inside the folder itself.
        assert!(!root_dir.join("alpha/.orca").exists());
        assert!(list_dir(&root_dir.join("alpha"), "").unwrap().is_empty());

        // Dedup: second and third uploads with the same name become `copy` and `copy 2`.
        let second = attach_file(&root_dir, &config_dir, "alpha", "image", &png_b64).unwrap();
        let third = attach_file(&root_dir, &config_dir, "alpha", "image", &png_b64).unwrap();
        assert!(config_dir
            .join("skill-drops/alpha/image copy.png")
            .is_file());
        assert!(config_dir
            .join("skill-drops/alpha/image copy 2.png")
            .is_file());
        assert!(second.text.contains("image\\ copy.png "));
        assert!(third.text.contains("image\\ copy\\ 2.png "));

        // Non-image (even with `.png` extension) is single-quoted with `bracketed: false`.
        let txt_b64 = STANDARD.encode(b"hello world");
        let note = attach_file(&root_dir, &config_dir, "alpha", "notes.txt", &txt_b64).unwrap();
        let note_path = config_dir.join("skill-drops/alpha/notes.txt");
        assert_eq!(std::fs::read(&note_path).unwrap(), b"hello world");
        assert!(!note.bracketed);
        assert_eq!(note.text, format!("'{}' ", note_path.to_str().unwrap()));

        let fake_png = attach_file(&root_dir, &config_dir, "alpha", "fake.png", &txt_b64).unwrap();
        assert!(!fake_png.bracketed);

        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn attach_refuses_invalid_folder_name_empty_and_oversized_files() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let base = temp_dir("attach-refused");
        let root_dir = base.join("root");
        let config_dir = base.join("config");
        std::fs::create_dir_all(&root_dir).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::create_dir_all(root_dir.join("alpha")).unwrap();
        std::fs::create_dir_all(root_dir.join(".hidden")).unwrap();
        std::fs::write(root_dir.join("not-a-dir"), "x").unwrap();

        let data = STANDARD.encode(b"abc");
        for bad_folder in [
            "",
            ".",
            "..",
            ".hidden",
            "missing",
            "not-a-dir",
            "../alpha",
            "alpha/sub",
            "a\\b",
            "a\0b",
        ] {
            let err = attach_file(&root_dir, &config_dir, bad_folder, "a.txt", &data).unwrap_err();
            assert!(err.contains("がありません"), "{bad_folder:?}: {err}");
        }
        for bad_name in ["", ".", "..", "../a.txt", "a/b.txt", "a\\b.txt", "a\0b.txt"] {
            assert!(
                attach_file(&root_dir, &config_dir, "alpha", bad_name, &data).is_err(),
                "{bad_name:?}"
            );
        }
        // Empty file rejected.
        assert!(attach_file(&root_dir, &config_dir, "alpha", "empty.txt", "").is_err());
        // Over 20 MiB rejected.
        let over = STANDARD.encode(vec![0u8; 20 * 1024 * 1024 + 1]);
        assert!(
            attach_file(&root_dir, &config_dir, "alpha", "big.bin", &over)
                .unwrap_err()
                .contains("20 MiB")
        );
        // No drops directory was created on any refused call.
        assert!(!config_dir.join("skill-drops").exists());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn attach_uses_mode_0600_and_refuses_symlinks_in_drops_dir() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use std::os::unix::fs::PermissionsExt;
        let base = temp_dir("attach-unix");
        let root_dir = base.join("root");
        let config_dir = base.join("config");
        let outside = base.join("outside");
        std::fs::create_dir_all(&root_dir).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(root_dir.join("alpha")).unwrap();
        std::fs::create_dir_all(root_dir.join("beta")).unwrap();

        let data = STANDARD.encode(b"secret");
        attach_file(&root_dir, &config_dir, "alpha", "doc.txt", &data).unwrap();
        let mode = std::fs::metadata(config_dir.join("skill-drops/alpha/doc.txt"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);

        // A symlink in place of `skill-drops/{folder}` is refused and writes nothing outside.
        std::os::unix::fs::symlink(&outside, config_dir.join("skill-drops/beta")).unwrap();
        assert!(attach_file(&root_dir, &config_dir, "beta", "x.txt", &data).is_err());
        assert!(!outside.join("x.txt").exists());

        // A symlink at the target file path is never followed (`create_new` skips it to `copy`).
        let target = outside.join("victim.txt");
        std::fs::write(&target, "original").unwrap();
        std::os::unix::fs::symlink(&target, config_dir.join("skill-drops/alpha/link.txt")).unwrap();
        let res = attach_file(&root_dir, &config_dir, "alpha", "link.txt", &data).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "original");
        assert!(res.text.contains("link copy.txt"));
        assert!(config_dir.join("skill-drops/alpha/link copy.txt").is_file());

        // A symlink in place of `skill-drops` itself is refused before creating `{folder}` inside its target.
        let config_dir_link = base.join("config-link");
        let outside_root = base.join("outside-root");
        std::fs::create_dir_all(&config_dir_link).unwrap();
        std::fs::create_dir_all(&outside_root).unwrap();
        std::os::unix::fs::symlink(&outside_root, config_dir_link.join("skill-drops")).unwrap();
        assert!(attach_file(&root_dir, &config_dir_link, "alpha", "x.txt", &data).is_err());
        assert!(!outside_root.join("alpha").exists());

        std::fs::remove_dir_all(base).unwrap();
    }
}
