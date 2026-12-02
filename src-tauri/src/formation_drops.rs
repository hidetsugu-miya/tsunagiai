//! A-37, A-10: a file pasted or dropped on the terminal of a formation's leader.
//! The leader runs in `formations/{name}/` of its PC's config folder, which is no worktree of Orca, so the file is put in `formations/{name}/drops/` of that folder under its own name, and the screen types the path of the file in the terminal.
//! For a formation of this Mac the app writes the file (`attach_here`). For a formation of a saved environment the app sends it to the server of that PC (`attach.begin`, `attach.write` and `attach.commit` of `formation_server`), which stages it in `drops/` and puts it under its name when all of it is there; `check_drop_path` is the app's check of the path that PC answers.
//! `formation_delete` removes `drops/` with the folder of the formation; nothing else cleans it.

use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use base64::{engine::general_purpose::STANDARD, Engine};

use crate::{
    auth::config_dir,
    formation::{self, LOCAL},
    formation_server::Client,
    orca,
    orca_attach::{self, AttachedFile, MAX_FILE},
    plugins::{ensure_real_dir, write_unique},
};

/// The folder of a formation's `drops/`: where the files of the leader's terminal go.
const DROPS: &str = "drops";
/// The name of a staged file (`.incoming-{id}`) in `drops/`.
const STAGE: &str = ".incoming-";
/// How old a staged file may be before the next `attach.begin` removes it: a send that ended in the middle leaves one.
const STALE: Duration = Duration::from_secs(60 * 60);
/// The bytes of a file one `attach.write` carries at most (a frame is 1 MiB, and base64 is a third more).
pub const PIECE: usize = 256 * 1024;
/// How long the app waits for the whole send of a file to a PC, the connection included.
pub(crate) const SEND_WAIT: Duration = Duration::from_secs(180);

/// `formations/{formation}/drops/` in `config`.
fn drops_dir(config: &Path, formation: &str) -> PathBuf {
    formation::dir(config, formation).join(DROPS)
}

/// The folder `drops/` of `formation`, made when it is missing: `formation` must have passed `check_name`, and the formation's own folder must be there (a formation that was deleted is not made again by a drop), a real folder and no link. `drops/` is made one level at a time (`ensure_real_dir`), so a link in its place is refused.
fn prepared_dir(config: &Path, formation: &str) -> Result<PathBuf, String> {
    formation::check_name(formation)?;
    let home = formation::dir(config, formation);
    let meta = std::fs::symlink_metadata(&home)
        .map_err(|_| format!("フォーメーション「{formation}」のフォルダがありません"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!(
            "フォーメーション「{formation}」のフォルダがフォルダではありません"
        ));
    }
    let dir = drops_dir(config, formation);
    ensure_real_dir(&dir)?;
    Ok(dir)
}

/// A-10: puts the file `data` (base64, up to 20 MiB) in `drops/` of the formation on this Mac under `name` (the first free name when it is taken, never over a file) and answers what the screen types for it.
pub fn attach_here(
    config: &Path,
    formation: &str,
    name: &str,
    data: &str,
) -> Result<AttachedFile, String> {
    let (placed, image, bytes) = orca_attach::prepare(name, data)?;
    let dir = prepared_dir(config, formation)?;
    let path = write_unique(&dir, &placed, &bytes)?;
    typed_of(&path, image)
}

/// The text to type for the file at `path`; a file whose path cannot be typed is removed.
fn typed_of(path: &Path, image: bool) -> Result<AttachedFile, String> {
    let text = path
        .to_str()
        .ok_or_else(|| "ファイルの保存先を文字にできません".to_owned())
        .and_then(|text| orca_attach::typed_text(text, image));
    if text.is_err() {
        let _ = std::fs::remove_file(path);
    }
    text
}

/// The text to type for a file that a PC put at `path` (what `attach.commit` answered): `path` is a value from outside, so it must be an absolute path with no empty, `.` or `..` part, which ends with `formations/{formation}/drops/{file}`.
pub fn typed_for_pc(formation: &str, path: &str, image: bool) -> Result<AttachedFile, String> {
    check_drop_path(formation, path)?;
    orca_attach::typed_text(path, image)
}

fn check_drop_path(formation: &str, path: &str) -> Result<(), String> {
    let refused = || {
        format!(
            "PC が答えたファイルの場所「{}」は、絶対パスの formations/{formation}/{DROPS}/ の中のファイルではありません",
            path.chars().take(200).collect::<String>()
        )
    };
    let Some(rest) = path.strip_prefix('/') else {
        return Err(refused());
    };
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.iter().any(|part| matches!(*part, "" | "." | "..")) {
        return Err(refused());
    }
    match parts.as_slice() {
        [.., "formations", home, DROPS, file] if *home == formation && !file.is_empty() => Ok(()),
        _ => Err(refused()),
    }
}

/// The file `data` (base64) for the leader of `formation`: written here for a formation of this Mac, and sent to the server of its PC for a formation of a saved environment (the leader's folder is on that PC), where the path it answers is checked before the text to type is made of it.
pub(crate) fn attach_for_screen(
    config: &Path,
    formation: &str,
    name: &str,
    data: &str,
    open: &impl AsyncFn(&str) -> Result<Client, String>,
) -> Result<AttachedFile, String> {
    formation::check_name(formation)?;
    let (environment, started) = formation::formation_home(config, formation);
    if environment == LOCAL {
        return attach_here(config, formation, name, data);
    }
    if !started {
        return Err("リーダーがまだ起動していないので、ファイルを添付できません".to_owned());
    }
    let (_, _, bytes) = orca_attach::prepare(name, data)?;
    let (path, image) = formation::on_pc(&environment, open, SEND_WAIT, async |client| {
        client.attach_send(formation, name, &bytes).await
    })?;
    typed_for_pc(formation, &path, image)
}

/// A-37, A-10: puts the file `data` (base64, up to 20 MiB) that was pasted or dropped on the terminal of the leader of the formation `name` in `formations/{name}/drops/` (on the PC the formation belongs to) under `file`, and answers what the screen types for it, as `orca_attach_file` does.
#[tauri::command]
pub async fn formation_attach_file(
    app: tauri::AppHandle,
    name: String,
    file: String,
    data: String,
) -> Result<AttachedFile, String> {
    let dir = config_dir(&app)?;
    let version = app.package_info().version.to_string();
    orca::blocking(move || {
        attach_for_screen(
            &dir,
            &name,
            &file,
            &data,
            &formation::pc_connect(&dir, &version, true),
        )
    })
    .await?
}

// ---- the server of a PC: `attach.begin`, `attach.write` and `attach.commit` ----

/// The id of a send: 32 lowercase hex digits, as the app makes it.
fn check_id(id: &str) -> Result<(), String> {
    if id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        Ok(())
    } else {
        Err("送りの ID が正しくありません".to_owned())
    }
}

fn check_size(size: u64) -> Result<(), String> {
    if size == 0 {
        return Err("ファイルを読めません".to_owned());
    }
    if size > MAX_FILE as u64 {
        return Err(format!(
            "ファイルは {} MiB までです",
            MAX_FILE / 1024 / 1024
        ));
    }
    Ok(())
}

fn stage_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{STAGE}{id}"))
}

/// The staged file of `id` when it is a regular file (never a link).
fn open_stage(dir: &Path, id: &str) -> Result<(std::fs::File, u64), String> {
    let path = stage_path(dir, id);
    let meta =
        std::fs::symlink_metadata(&path).map_err(|_| "この送りは始まっていません".to_owned())?;
    if !meta.file_type().is_file() {
        return Err("この送りは始まっていません".to_owned());
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
        .map_err(|e| format!("ファイルを保存できません: {e}"))?;
    Ok((file, meta.len()))
}

/// Removes the staged files of `dir` that are older than `STALE`.
fn remove_stale(dir: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let stage = entry
            .file_name()
            .to_str()
            .is_some_and(|n| n.starts_with(STAGE));
        let old = entry
            .metadata()
            .ok()
            .filter(|meta| meta.file_type().is_file())
            .and_then(|meta| meta.modified().ok())
            .is_some_and(|at| now.duration_since(at).is_ok_and(|age| age > STALE));
        if stage && old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// `attach.begin`: checks the send (the formation, the id, the name and the size) and makes its staged file in `drops/`, empty; a staged file of the same id is replaced, and the old ones of other sends go.
pub fn begin(
    config: &Path,
    formation: &str,
    id: &str,
    name: &str,
    size: u64,
    now: SystemTime,
) -> Result<(), String> {
    check_id(id)?;
    orca_attach::check_name(name)?;
    check_size(size)?;
    let dir = prepared_dir(config, formation)?;
    remove_stale(&dir, now);
    let path = stage_path(&dir, id);
    if let Ok(meta) = std::fs::symlink_metadata(&path) {
        if !meta.file_type().is_file() {
            return Err("ファイルを保存できません".to_owned());
        }
        std::fs::remove_file(&path).map_err(|e| format!("ファイルを保存できません: {e}"))?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(&path)
        .map(|_| ())
        .map_err(|e| format!("ファイルを保存できません: {e}"))
}

/// `attach.write`: appends the piece `data` (base64, at most `PIECE` bytes) to the staged file of `id`; `offset` must be the length so far, so a piece that was sent twice or out of order is refused, and the file cannot grow past 20 MiB.
pub fn write(
    config: &Path,
    formation: &str,
    id: &str,
    offset: u64,
    data: &str,
) -> Result<(), String> {
    check_id(id)?;
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| "ファイルを読めません".to_owned())?;
    if bytes.is_empty() || bytes.len() > PIECE {
        return Err("一度に送れる大きさを超えています".to_owned());
    }
    let dir = prepared_dir(config, formation)?;
    let (mut file, length) = open_stage(&dir, id)?;
    if offset != length {
        return Err("送りの位置が合いません".to_owned());
    }
    if length + bytes.len() as u64 > MAX_FILE as u64 {
        return Err(format!(
            "ファイルは {} MiB までです",
            MAX_FILE / 1024 / 1024
        ));
    }
    file.seek(SeekFrom::Start(length))
        .and_then(|_| file.write_all(&bytes))
        .map_err(|e| format!("ファイルを保存できません: {e}"))
}

/// `attach.commit`: when the staged file of `id` holds `size` bytes, puts it in `drops/` under `name` (the first free name, an image with no extension getting the one of its kind, as A-10 does), removes the staged file, and answers the absolute path of the file and whether it is an image. A staged file that is not whole stays, and is replaced by the next `attach.begin` of that id or removed when it is stale.
pub fn commit(
    config: &Path,
    formation: &str,
    id: &str,
    name: &str,
    size: u64,
) -> Result<(String, bool), String> {
    check_id(id)?;
    check_size(size)?;
    let dir = prepared_dir(config, formation)?;
    let (mut file, length) = open_stage(&dir, id)?;
    if length != size {
        return Err("ファイルが全部は届いていません".to_owned());
    }
    let mut bytes = Vec::with_capacity(usize::try_from(length).unwrap_or(0));
    file.read_to_end(&mut bytes)
        .map_err(|e| format!("ファイルを保存できません: {e}"))?;
    let (placed, image) = orca_attach::placed_of(name, &bytes)?;
    let path = write_unique(&dir, &placed, &bytes)?;
    let _ = std::fs::remove_file(stage_path(&dir, id));
    let text = path
        .to_str()
        .ok_or_else(|| "ファイルの保存先を文字にできません".to_owned())?
        .to_owned();
    // A path that the app would refuse to type is not left behind.
    if let Err(e) = orca_attach::typed_text(&text, image) {
        let _ = std::fs::remove_file(&path);
        return Err(e);
    }
    Ok((text, image))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789abcdef0123456789abcdef";
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0";

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-drops-{}-{}-{name}",
            std::process::id(),
            formation::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A config folder that has the folder of the formation `work`.
    fn config_with_formation(name: &str) -> PathBuf {
        let config = temp_dir(name);
        std::fs::create_dir_all(formation::dir(&config, "work")).unwrap();
        config
    }

    fn b64(bytes: &[u8]) -> String {
        STANDARD.encode(bytes)
    }

    fn now() -> SystemTime {
        SystemTime::now()
    }

    #[test]
    fn a_file_for_the_leader_of_this_mac_is_put_in_drops_under_its_name_and_never_over_another() {
        let config = config_with_formation("here");
        let first = attach_here(&config, "work", "notes.txt", &b64(b"one")).unwrap();
        let dir = config.join("formations/work/drops");
        let path = dir.join("notes.txt");
        assert_eq!(std::fs::read(&path).unwrap(), b"one");
        assert_eq!(first.text, format!("'{}' ", path.display()));
        assert!(!first.bracketed);
        let second = attach_here(&config, "work", "notes.txt", &b64(b"two")).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("notes copy.txt")).unwrap(), b"two");
        assert!(second.text.contains("notes copy.txt"));
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn an_image_for_the_leader_gets_its_extension_and_is_a_bracketed_paste() {
        let config = config_with_formation("image");
        let shot = attach_here(&config, "work", "shot", &b64(PNG)).unwrap();
        let path = config.join("formations/work/drops/shot.png");
        assert!(path.is_file());
        assert_eq!(shot.text, format!("{} ", path.display()));
        assert!(shot.bracketed);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_drop_refuses_a_bad_name_data_and_formation_and_makes_nothing_of_a_deleted_formation() {
        let config = config_with_formation("refused");
        let data = b64(b"x");
        for name in ["", ".", "..", "a/b", "a\\b", "a\u{0}b"] {
            assert!(
                attach_here(&config, "work", name, &data).is_err(),
                "{name:?}"
            );
        }
        assert!(attach_here(&config, "work", "a.txt", "").is_err());
        assert!(attach_here(&config, "work", "a.txt", "***").is_err());
        let over = b64(&vec![0u8; MAX_FILE + 1]);
        assert!(attach_here(&config, "work", "big.bin", &over).is_err());
        for formation in ["", "../work", "Work", "work/x"] {
            assert!(
                attach_here(&config, formation, "a.txt", &data).is_err(),
                "{formation:?}"
            );
        }
        let gone = attach_here(&config, "gone", "a.txt", &data).unwrap_err();
        assert!(gone.contains("gone"));
        assert!(!formation::dir(&config, "gone").exists());
        assert!(!config.join("formations/work/drops").exists());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_drops_folder_or_a_formation_folder_that_is_a_link_is_refused() {
        let config = config_with_formation("link");
        let elsewhere = temp_dir("link-elsewhere");
        std::os::unix::fs::symlink(&elsewhere, config.join("formations/work/drops")).unwrap();
        assert!(attach_here(&config, "work", "a.txt", &b64(b"x")).is_err());
        assert!(begin(&config, "work", ID, "a.txt", 1, now()).is_err());
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        std::fs::remove_file(config.join("formations/work/drops")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, formation::dir(&config, "linked")).unwrap();
        assert!(attach_here(&config, "linked", "a.txt", &b64(b"x")).is_err());
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        std::fs::remove_dir_all(&config).unwrap();
        std::fs::remove_dir_all(&elsewhere).unwrap();
    }

    #[test]
    fn the_path_a_pc_answers_must_be_a_file_of_drops_of_the_formation() {
        let good = "/home/me/.config/jp.mysis.tsunagiai/formations/work/drops/a b.png";
        assert!(typed_for_pc("work", good, true).unwrap().bracketed);
        let typed = typed_for_pc("work", good, false).unwrap();
        assert_eq!(typed.text, format!("'{good}' "));
        for bad in [
            "",
            "formations/work/drops/a.txt",
            "/formations/work/drops",
            "/formations/work/drops/",
            "/formations/other/drops/a.txt",
            "/formations/work/drops/a/b.txt",
            "/formations/work/drops/../a.txt",
            "/formations/work/drops/./a.txt",
            "/formations//work/drops/a.txt",
            "/x/formations/work/drops/a.txt\n",
            "/x/formations/work/drops/a\u{0}.txt",
            "/x/formation/work/drops/a.txt",
            "/x/formations/work/plugin-drops/a.txt",
        ] {
            assert!(typed_for_pc("work", bad, false).is_err(), "{bad:?}");
        }
    }

    fn put(config: &Path, name: &str, bytes: &[u8]) -> Result<(String, bool), String> {
        begin(config, "work", ID, name, bytes.len() as u64, now())?;
        for (n, piece) in bytes.chunks(PIECE).enumerate() {
            write(config, "work", ID, (n * PIECE) as u64, &b64(piece))?;
        }
        commit(config, "work", ID, name, bytes.len() as u64)
    }

    #[test]
    fn a_staged_send_puts_the_file_under_its_name_and_leaves_no_stage() {
        let config = config_with_formation("stage");
        // More than two pieces, so that the offsets are each piece's place.
        let bytes: Vec<u8> = (0..PIECE * 2 + 7).map(|i| (i % 251) as u8).collect();
        let (path, image) = put(&config, "data.bin", &bytes).unwrap();
        let dir = config.join("formations/work/drops");
        assert_eq!(path, dir.join("data.bin").to_str().unwrap());
        assert!(!image);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert!(!dir.join(format!("{STAGE}{ID}")).exists());
        // The same name again is a copy, never over the first.
        let (second, _) = put(&config, "data.bin", b"other").unwrap();
        assert_eq!(second, dir.join("data copy.bin").to_str().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        // An image with no extension is told by its bytes.
        let (shot, image) = put(&config, "shot", PNG).unwrap();
        assert!(image);
        assert_eq!(shot, dir.join("shot.png").to_str().unwrap());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_piece_that_is_not_at_the_end_of_the_staged_file_is_refused() {
        let config = config_with_formation("offset");
        begin(&config, "work", ID, "a.txt", 10, now()).unwrap();
        assert_eq!(
            write(&config, "work", ID, 3, &b64(b"abc")).unwrap_err(),
            "送りの位置が合いません"
        );
        write(&config, "work", ID, 0, &b64(b"abc")).unwrap();
        assert!(write(&config, "work", ID, 0, &b64(b"abc")).is_err());
        assert!(write(&config, "work", ID, 5, &b64(b"abc")).is_err());
        write(&config, "work", ID, 3, &b64(b"def")).unwrap();
        // The file is not whole yet.
        assert_eq!(
            commit(&config, "work", ID, "a.txt", 10).unwrap_err(),
            "ファイルが全部は届いていません"
        );
        assert!(commit(&config, "work", ID, "a.txt", 6).is_ok());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_send_refuses_a_bad_id_name_size_piece_and_a_send_that_was_not_begun() {
        let config = config_with_formation("bad-send");
        for id in [
            "",
            "abc",
            &ID.to_uppercase(),
            &format!("{}/", &ID[1..]),
            &"g".repeat(32),
        ] {
            assert!(
                begin(&config, "work", id, "a.txt", 1, now()).is_err(),
                "{id:?}"
            );
            assert!(write(&config, "work", id, 0, &b64(b"a")).is_err(), "{id:?}");
            assert!(commit(&config, "work", id, "a.txt", 1).is_err(), "{id:?}");
        }
        for name in ["", ".", "..", "a/b", "a\\b", "a\u{0}b", &"n".repeat(256)] {
            assert!(
                begin(&config, "work", ID, name, 1, now()).is_err(),
                "{name:?}"
            );
        }
        assert!(begin(&config, "work", ID, "a.txt", 0, now()).is_err());
        assert!(begin(&config, "work", ID, "a.txt", MAX_FILE as u64 + 1, now()).is_err());
        assert!(begin(&config, "bad/name", ID, "a.txt", 1, now()).is_err());
        // Nothing was begun: a write or a commit finds no staged file.
        assert!(write(&config, "work", ID, 0, &b64(b"a")).is_err());
        assert!(commit(&config, "work", ID, "a.txt", 1).is_err());
        begin(&config, "work", ID, "a.txt", 4, now()).unwrap();
        assert!(write(&config, "work", ID, 0, "***").is_err());
        assert!(write(&config, "work", ID, 0, "").is_err());
        let over = b64(&vec![0u8; PIECE + 1]);
        assert!(write(&config, "work", ID, 0, &over).is_err());
        assert!(commit(&config, "work", ID, "a.txt", 0).is_err());
        assert!(commit(&config, "work", ID, "../a.txt", 0).is_err());
        write(&config, "work", ID, 0, &b64(b"abcd")).unwrap();
        // The name is checked again at the end, and the staged file stays for a good one.
        assert!(commit(&config, "work", ID, "a/b", 4).is_err());
        assert!(commit(&config, "work", ID, "a.txt", 4).is_ok());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_staged_file_cannot_grow_past_the_limit() {
        let config = config_with_formation("limit");
        begin(&config, "work", ID, "a.bin", MAX_FILE as u64, now()).unwrap();
        let piece = b64(&vec![1u8; PIECE]);
        for n in 0..MAX_FILE / PIECE {
            write(&config, "work", ID, (n * PIECE) as u64, &piece).unwrap();
        }
        assert!(write(&config, "work", ID, MAX_FILE as u64, &b64(b"x")).is_err());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_begin_replaces_the_stage_of_its_id_and_removes_the_stale_stages_of_other_sends() {
        let config = config_with_formation("stale");
        let dir = config.join("formations/work/drops");
        let other = "f".repeat(32);
        begin(&config, "work", ID, "a.txt", 6, now()).unwrap();
        write(&config, "work", ID, 0, &b64(b"abc")).unwrap();
        begin(&config, "work", &other, "b.txt", 1, now()).unwrap();
        // Begun again, the send starts from nothing.
        begin(&config, "work", ID, "a.txt", 6, now()).unwrap();
        assert_eq!(std::fs::metadata(stage_path(&dir, ID)).unwrap().len(), 0);
        // A stage that is a day old goes at the next begin, and a young one stays.
        std::fs::write(dir.join("kept.txt"), "kept").unwrap();
        let later = now() + STALE + Duration::from_secs(60);
        begin(&config, "work", ID, "a.txt", 1, later).unwrap();
        assert!(!stage_path(&dir, &other).exists());
        assert!(dir.join("kept.txt").exists());
        assert!(stage_path(&dir, ID).exists());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_stage_that_is_a_link_is_never_followed() {
        let config = config_with_formation("stage-link");
        let dir = config.join("formations/work/drops");
        std::fs::create_dir_all(&dir).unwrap();
        let target = config.join("target.txt");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, stage_path(&dir, ID)).unwrap();
        assert!(write(&config, "work", ID, 4, &b64(b"x")).is_err());
        assert!(commit(&config, "work", ID, "a.txt", 4).is_err());
        assert!(begin(&config, "work", ID, "a.txt", 1, now()).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_screen_command_writes_here_for_this_mac_and_refuses_a_pc_that_was_not_started() {
        let config = config_with_formation("screen");
        let refuse =
            async |_: &str| -> Result<Client, String> { Err("つなげません".to_owned()) };
        // No `formation.json`: the formation is this Mac's.
        let typed = attach_for_screen(&config, "work", "a.txt", &b64(b"x"), &refuse).unwrap();
        assert!(typed.text.contains("formations/work/drops/a.txt"));
        std::fs::write(
            formation::dir(&config, "work").join("formation.json"),
            r#"{"projects":[{"environment":"mac-studio","repo":"api"}]}"#,
        )
        .unwrap();
        let error = attach_for_screen(&config, "work", "a.txt", &b64(b"x"), &refuse).unwrap_err();
        assert_eq!(
            error,
            "リーダーがまだ起動していないので、ファイルを添付できません"
        );
        assert!(attach_for_screen(&config, "Bad", "a.txt", &b64(b"x"), &refuse).is_err());
        std::fs::remove_dir_all(&config).unwrap();
    }
}
