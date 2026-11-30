//! A-32: the folder of the owner's skills, `~/.local/share/tsunagiai/skills/` of this PC, outside `app_config_dir` so that `auto` mode with Claude Code's built-in tools never runs inside the config directory that holds secrets.
//! Each folder in it is one skill (`SKILL.md` and any supporting files). On first read (`prepared_dir`), any existing skill folders in the legacy `app_config_dir/claude-plugin/skills/` are moved into `~/.local/share/tsunagiai/skills/`, skipping any folder that already exists in the destination.
//! The Skills tab of the settings screen (A-32, #1698) lists the skills (`skills_list`), creates a new skill (`skill_create`: `{name}/SKILL.md`), reads and writes files inside one skill's folder (`skill_files`, `skill_file_read`, `skill_file_write`), and saves dropped/pasted terminal attachments under `app_config_dir/skill-drops/{folder}/` (`skill_attach_file`).
//! `plugin_for` is what a Claude Code pane given a skill asks (A-36, `claude_code_start`): it builds a temporary `--plugin-dir` holding only `.claude-plugin/plugin.json` and `skills/{name}/SKILL.md` for a saved skill that lists the pane's screen, and deletes it when dropped.

use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(test)]
use ts_rs::TS;

use crate::{
    auth::config_dir,
    orca_attach::AttachedFile,
    orca_files::{OrcaFileText, OrcaSaved},
    plugins::{self, PluginEntry},
};

/// The folder of the skills in the home folder, as names of folders.
const FOLDERS: [&str; 4] = [".local", "share", "tsunagiai", "skills"];
/// Legacy root of skills in `app_config_dir` (`claude-plugin/skills/`), migrated into `FOLDERS` on first read.
const LEGACY_PLUGIN_DIR: &str = "claude-plugin";
const DIR: &str = "skills";
const FILE: &str = "SKILL.md";
/// A-32 (#1698): folder inside `app_config_dir` where files attached to skill panes are stored, outside the skill folder so they never enter the file tree.
const DROPS_DIR: &str = "skill-drops";
/// The plugin's name: the `tsunagiai` of `/tsunagiai:{name}`.
pub const PLUGIN_NAME: &str = "tsunagiai";
const MANIFEST_DIR: &str = ".claude-plugin";
const MANIFEST_FILE: &str = "plugin.json";
const NAME_MAX: usize = 64;

/// Guards one-time migration from `app_config_dir/claude-plugin/skills/` so concurrent reads do not race.
static MIGRATING: Mutex<()> = Mutex::new(());

/// A screen that can use skills: the ones that talk to Claude.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "kebab-case")]
pub enum SkillScreen {
    /// The screen that pasted a mail into Slack (S-1, S-4, retired: no pane uses a skill of it, #1225).
    SlackPaste,
    /// The talk about a Slack thread (S-7).
    SlackThread,
}

impl SkillScreen {
    const ALL: [SkillScreen; 2] = [SkillScreen::SlackPaste, SkillScreen::SlackThread];

    fn key(self) -> &'static str {
        match self {
            SkillScreen::SlackPaste => "slack-paste",
            SkillScreen::SlackThread => "slack-thread",
        }
    }
}

/// One skill of the folder (A-32, #1698): `folder` is its folder's name, `name` is its display name (`tsunagiai-display-name` / `cookapps-display-name` of `SKILL.md`, else the folder's), and `path` is where the folder is, for the head of the file tree (`~/.local/share/tsunagiai/skills/{folder}`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub folder: String,
    pub name: String,
    pub path: String,
}

/// Parsed `SKILL.md` used internally for `plugin_for` and display-name extraction.
#[derive(Clone, Debug, PartialEq)]
struct ParsedSkill {
    name: String,
    display_name: String,
    screens: Vec<SkillScreen>,
    description: String,
    instructions: String,
}

/// `~/.local/share/tsunagiai/skills`, with the home folder of the environment variable `HOME`.
pub fn skills_dir() -> Result<PathBuf, String> {
    skills_dir_in(std::env::var_os("HOME").as_deref().map(Path::new))
}

fn skills_dir_in(home: Option<&Path>) -> Result<PathBuf, String> {
    let Some(home) = home.filter(|home| home.is_absolute()) else {
        return Err("環境変数 HOME がないので、スキルのフォルダを決められません".to_owned());
    };
    Ok(FOLDERS
        .iter()
        .fold(home.to_path_buf(), |dir, name| dir.join(name)))
}

fn legacy_skills_dir(config: &Path) -> PathBuf {
    config.join(LEGACY_PLUGIN_DIR).join(DIR)
}

/// Makes `dir` when it is missing (with the folders above it), and answers it.
pub fn ensure_dir(dir: PathBuf) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    Ok(dir)
}

/// Recursively copies `src` to `dst` (used only when `std::fs::rename` fails across filesystems during legacy migration).
fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            copy_dir_all(&from, &to)?;
        } else if file_type.is_file() {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Moves any existing non-hidden skill folders from `legacy_dir` into `dest_dir`, skipping any folder that already exists in `dest_dir`.
fn migrate_legacy_skills(legacy_dir: &Path, dest_dir: &Path) {
    let _guard = MIGRATING.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(entries) = std::fs::read_dir(legacy_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let src = entry.path();
        if !src.is_dir() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let dst = dest_dir.join(&name);
        if std::fs::symlink_metadata(&dst).is_ok() {
            continue;
        }
        if std::fs::rename(&src, &dst).is_err() {
            if copy_dir_all(&src, &dst).is_ok() {
                let _ = std::fs::remove_dir_all(&src);
            } else {
                let _ = std::fs::remove_dir_all(&dst);
            }
        }
    }
}

/// The folder of the skills of this PC, made when it is missing, with any legacy skills in `config/claude-plugin/skills/` migrated into it.
pub fn prepared_dir(config: &Path) -> Result<PathBuf, String> {
    let dest = ensure_dir(skills_dir()?)?;
    migrate_legacy_skills(&legacy_skills_dir(config), &dest);
    Ok(dest)
}

/// `~/.local/share/tsunagiai/skills/{folder}`, as the head of the file tree shows it.
fn shown_path(folder: &str) -> String {
    format!("~/{}/{folder}", FOLDERS.join("/"))
}

/// Whether `name` can follow `/tsunagiai:` and be a folder: 1 to 64 of a to z, 0 to 9 and `-`, not starting or ending with `-`, with no `--`.
/// Nothing else gets through, so no `/`, `\`, `.` or `..` can leave `skills/`.
pub fn validate_name(name: &str) -> Result<(), String> {
    let allowed = !name.is_empty()
        && name.len() <= NAME_MAX
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--");
    if allowed {
        Ok(())
    } else {
        Err(format!(
            "スキルの名前は、半角の小文字、数字、ハイフンだけで、{NAME_MAX} 文字までにしてください。ハイフンは先頭と末尾に置けず、続けて 2 つ置くこともできません"
        ))
    }
}

/// The folder of the skill `folder` in `root` (A-32: where a Claude Code / Antigravity pane of the Skills tab runs).
pub fn skill_dir(root: &Path, folder: &str) -> Result<PathBuf, String> {
    plugins::folder_dir(root, folder, "スキル")
}

/// A text as a double-quoted YAML scalar: JSON's escapes are YAML's, so Claude Code reads the same text back.
fn quoted(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_string())
}

/// The `SKILL.md` text of a parsed skill (used by `plugin_for`).
fn render(skill: &ParsedSkill) -> String {
    let screens: Vec<&str> = skill.screens.iter().map(|s| s.key()).collect();
    format!(
        "---\nname: {}\ndescription: {}\ntsunagiai-display-name: {}\ntsunagiai-screens: {}\n---\n\n{}\n",
        quoted(&skill.name),
        quoted(&skill.description),
        quoted(&skill.display_name),
        screens.join(", "),
        skill.instructions
    )
}

/// A front matter value: a double-quoted one is read as JSON, anything else as it stands, trimmed.
fn scalar(value: &str) -> String {
    let value = value.trim();
    if value.starts_with('"') {
        if let Ok(text) = serde_json::from_str::<String>(value) {
            return text;
        }
    }
    value.to_string()
}

/// `|` (literal) or `>` (folded) when `value` opens a YAML block scalar, with or without a chomping or indent mark (`|-`, `>+`, `|2`).
fn block_style(value: &str) -> Option<char> {
    let value = value.trim();
    let style = value.chars().next().filter(|c| matches!(c, '|' | '>'))?;
    value[1..]
        .chars()
        .all(|c| matches!(c, '+' | '-') || c.is_ascii_digit())
        .then_some(style)
}

/// The lines of a block scalar: the indented (or blank) lines that follow, with their common indent taken off.
/// A literal block keeps its line breaks; a folded one joins its lines with a space, and a blank line is one line break.
fn block(lines: &mut std::iter::Peekable<std::str::Lines<'_>>, style: char) -> String {
    let mut raw = Vec::new();
    while let Some(line) = lines.next_if(|l| l.trim().is_empty() || l.starts_with([' ', '\t'])) {
        raw.push(line);
    }
    let indent = raw
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.len() - l.trim_start().len())
        .min()
        .unwrap_or(0);
    let rows = raw.iter().map(|l| l.get(indent..).unwrap_or("").trim_end());
    if style == '|' {
        return rows.collect::<Vec<_>>().join("\n").trim().to_string();
    }
    let mut text = String::new();
    let mut after_text = false;
    for row in rows {
        if row.is_empty() {
            text.push('\n');
            after_text = false;
        } else {
            if after_text {
                text.push(' ');
            }
            text.push_str(row);
            after_text = true;
        }
    }
    text.trim().to_string()
}

/// A skill from the text of its `SKILL.md`, which a hand may have written, as Claude Code's own are: `name` is the folder's,
/// a missing display name is the name, and a missing front matter makes the whole text the instructions.
fn parse(name: &str, text: &str) -> ParsedSkill {
    let text = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n");
    let (front, body) = split_front_matter(&text);
    // The keys of the new name win over the ones of the old name, wherever they stand in the file.
    let (mut display_name, mut old_display_name) = (None, None);
    let (mut screens, mut old_screens) = (None, None);
    let mut description = String::new();
    let screens_of = |value: &str| -> Vec<SkillScreen> {
        SkillScreen::ALL
            .into_iter()
            .filter(|screen| value.split(',').any(|word| word.trim() == screen.key()))
            .collect()
    };
    let mut lines = front.lines().peekable();
    while let Some(line) = lines.next() {
        // An indented line is a continuation of a value the reader does not take.
        if line.starts_with([' ', '\t']) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        match key.trim() {
            "description" => {
                description = match block_style(value) {
                    Some(style) => block(&mut lines, style),
                    None => scalar(value),
                }
            }
            "tsunagiai-display-name" => display_name = Some(scalar(value)),
            "cookapps-display-name" => old_display_name = Some(scalar(value)),
            "tsunagiai-screens" => screens = Some(screens_of(value)),
            "cookapps-screens" => old_screens = Some(screens_of(value)),
            _ => {}
        }
    }
    ParsedSkill {
        name: name.to_string(),
        display_name: display_name
            .or(old_display_name)
            .filter(|shown| !shown.trim().is_empty())
            .unwrap_or_else(|| name.to_string()),
        screens: screens.or(old_screens).unwrap_or_default(),
        description,
        instructions: body.trim().to_string(),
    }
}

/// The front matter (between the first line `---` and the next) and the rest; no front matter gives an empty one and the whole text.
fn split_front_matter(text: &str) -> (&str, &str) {
    let Some(rest) = text.strip_prefix("---\n") else {
        return ("", text);
    };
    let mut start = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return (&rest[..start], &rest[start + line.len()..]);
        }
        start += line.len();
    }
    ("", text)
}

/// The display name of a skill folder: `tsunagiai-display-name` (or `cookapps-display-name`) from `SKILL.md` if present, else the folder name.
fn display_name_of(folder_path: &Path, folder: &str) -> String {
    std::fs::read_to_string(folder_path.join(FILE))
        .ok()
        .map(|text| parse(folder, &text).display_name)
        .unwrap_or_else(|| folder.to_owned())
}

/// The skills of `dir`, in order of folder name: each folder that does not start with a dot (a link to a folder counts).
fn list_skills(dir: &Path) -> Vec<Skill> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut skills: Vec<Skill> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|folder| !folder.starts_with('.'))
        .map(|folder| {
            let path = dir.join(&folder);
            Skill {
                name: display_name_of(&path, &folder),
                path: shown_path(&folder),
                folder,
            }
        })
        .collect();
    skills.sort_by(|a, b| a.folder.cmp(&b.folder));
    skills
}

/// Makes the skill `name` in `dir`: the folder and `SKILL.md` with front matter. A name that is taken is refused, and a half-made folder is removed.
fn create_skill(dir: &Path, name: &str) -> Result<Skill, String> {
    validate_name(name)?;
    let path = dir.join(name);
    std::fs::create_dir(&path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!("スキル「{name}」はもうあります")
        } else {
            format!("{} を作れません: {e}", path.display())
        }
    })?;
    let template = format!("---\nname: {}\ndescription: \"\"\n---\n", quoted(name));
    if let Err(e) = std::fs::write(path.join(FILE), template) {
        let _ = std::fs::remove_dir_all(&path);
        return Err(format!("スキル「{name}」を作れません: {e}"));
    }
    Ok(Skill {
        folder: name.to_owned(),
        name: name.to_owned(),
        path: shown_path(name),
    })
}

/// The text of `plugin.json`.
fn manifest() -> String {
    format!("{{\"name\": {}}}\n", quoted(PLUGIN_NAME))
}

/// The plugin folder of one call, in the system's temporary directory. It is deleted when this is dropped, so the call keeps it until `claude` has ended, and a failed call leaves none behind.
pub struct CallPlugin {
    root: PathBuf,
}

impl CallPlugin {
    /// The folder `--plugin-dir` is given.
    pub fn path(&self) -> &Path {
        &self.root
    }
}

impl Drop for CallPlugin {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// A folder only the owner can open, made new (an existing one is an error), so that no one else can put a file in it before the call.
fn private_dir(path: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn read_parsed_skill(skills_root: &Path, name: &str) -> Result<ParsedSkill, String> {
    validate_name(name)?;
    match std::fs::read_to_string(skills_root.join(name).join(FILE)) {
        Ok(text) => Ok(parse(name, &text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("スキル「{name}」がありません"))
        }
        Err(e) => Err(format!("スキル「{name}」を読めません: {e}")),
    }
}

/// The plugin folder of a call of the skill `name` on `screen`, reading from `skills_root`.
fn plugin_for_in(
    skills_root: &Path,
    name: &str,
    screen: SkillScreen,
) -> Result<CallPlugin, String> {
    let skill = read_parsed_skill(skills_root, name)?;
    if !skill.screens.contains(&screen) {
        return Err(format!("スキル「{name}」は、この画面では使えません"));
    }
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let root = std::env::temp_dir().join(format!(
        "tsunagiai-skill-{}",
        random
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    ));
    let failed = |e: std::io::Error| format!("スキルの用意ができません: {e}");
    private_dir(&root).map_err(failed)?;
    // From here the folder is the plugin's, and a failure below deletes it.
    let plugin = CallPlugin { root };
    let manifest_dir = plugin.root.join(MANIFEST_DIR);
    let skill_dir = plugin.root.join(DIR).join(name);
    std::fs::create_dir_all(&manifest_dir).map_err(failed)?;
    std::fs::create_dir_all(&skill_dir).map_err(failed)?;
    std::fs::write(manifest_dir.join(MANIFEST_FILE), manifest()).map_err(failed)?;
    std::fs::write(skill_dir.join(FILE), render(&skill)).map_err(failed)?;
    Ok(plugin)
}

/// The plugin folder of a call of the skill `name` on `screen`, for a name that passes `validate_name`, has a saved `SKILL.md` and lists `screen` among its screens; any other name is refused, in Japanese.
/// Migrates legacy skills from `config/claude-plugin/skills/` if needed, then reads from `~/.local/share/tsunagiai/skills/`.
pub fn plugin_for(config: &Path, name: &str, screen: SkillScreen) -> Result<CallPlugin, String> {
    let skills_root = prepared_dir(config)?;
    plugin_for_in(&skills_root, name, screen)
}

/// The folder of the skill `folder` of this PC (A-32), checked as one folder name of the skills' folder.
fn skill_root(folder: &str) -> Result<PathBuf, String> {
    skill_dir(&skills_dir()?, folder)
}

/// The skills of this PC (A-32, #1698); the folder is made when missing and legacy skills from `app_config_dir/claude-plugin/skills/` are migrated on first read.
#[tauri::command]
pub async fn skills_list(app: AppHandle) -> Result<Vec<Skill>, String> {
    let config = config_dir(&app)?;
    tokio::task::spawn_blocking(move || Ok(list_skills(&prepared_dir(&config)?)))
        .await
        .map_err(|e| e.to_string())?
}

/// Makes a new skill of that name (A-32, #1698) and answers it; a name that is not valid, or that is taken, is refused in Japanese.
#[tauri::command]
pub async fn skill_create(app: AppHandle, name: String) -> Result<Skill, String> {
    let config = config_dir(&app)?;
    tokio::task::spawn_blocking(move || create_skill(&prepared_dir(&config)?, &name))
        .await
        .map_err(|e| e.to_string())?
}

/// The entries of the folder `dir` of the skill `folder` (A-32, #1698; `dir` is from the skill's folder, the empty one is that folder), the folders first. A path that leaves the skill's folder is refused.
#[tauri::command]
pub async fn skill_files(folder: String, dir: String) -> Result<Vec<PluginEntry>, String> {
    tokio::task::spawn_blocking(move || plugins::list_dir_in(&skill_root(&folder)?, &dir, "スキル"))
        .await
        .map_err(|e| e.to_string())?
}

/// The text of the file `path` of the skill `folder` (A-32, #1698) for the editor, with its signature; a file that is too large or is not text is refused in Japanese.
#[tauri::command]
pub async fn skill_file_read(
    folder: String,
    path: String,
    known: Option<String>,
) -> Result<OrcaFileText, String> {
    tokio::task::spawn_blocking(move || {
        plugins::read_file_in(&skill_root(&folder)?, &path, known.as_deref(), "スキル")
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves `content` over the file `path` of the skill `folder` (A-32, #1698) when the disk still holds the text whose `signature` is given, and answers what happened.
#[tauri::command]
pub async fn skill_file_write(
    folder: String,
    path: String,
    content: String,
    crlf: bool,
    signature: String,
) -> Result<OrcaSaved, String> {
    tokio::task::spawn_blocking(move || {
        plugins::write_file_in(
            &skill_root(&folder)?,
            &path,
            &content,
            crlf,
            &signature,
            "スキル",
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A-32 (#1698): saves a file dropped or pasted on a skill's terminal (`data` is base64, up to 20 MiB) into `app_config_dir/skill-drops/{folder}/` (outside the skill folder) and answers `AttachedFile { text, bracketed }`, identical to A-51 / A-10.
#[tauri::command]
pub async fn skill_attach_file(
    app: AppHandle,
    folder: String,
    name: String,
    data: String,
) -> Result<AttachedFile, String> {
    let config = config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        plugins::attach_file_in(
            &skills_dir()?,
            &config,
            DROPS_DIR,
            &folder,
            &name,
            &data,
            "スキル",
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orca_files::OrcaSaveState;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-skills-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_skill_md(
        skills_root: &Path,
        name: &str,
        display_name: &str,
        screens: &str,
        body: &str,
    ) {
        let folder = skills_root.join(name);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(
            folder.join(FILE),
            format!(
                "---\nname: \"{name}\"\ndescription: \"説明\"\ntsunagiai-display-name: \"{display_name}\"\ntsunagiai-screens: {screens}\n---\n\n{body}\n"
            ),
        )
        .unwrap();
    }

    /// The files under `dir`, as paths relative to it with `/`, sorted.
    fn files_under(dir: &Path) -> Vec<String> {
        fn walk(base: &Path, at: &Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(at).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(base, &path, found);
                } else {
                    let relative = path.strip_prefix(base).unwrap();
                    found.push(relative.to_string_lossy().replace('\\', "/"));
                }
            }
        }
        let mut found = Vec::new();
        walk(dir, dir, &mut found);
        found.sort();
        found
    }

    #[test]
    fn the_folder_is_local_share_tsunagiai_skills_of_the_home_folder() {
        assert_eq!(
            skills_dir_in(Some(Path::new("/Users/x"))).unwrap(),
            Path::new("/Users/x/.local/share/tsunagiai/skills")
        );
        assert!(skills_dir_in(None).unwrap_err().contains("HOME"));
        assert!(skills_dir_in(Some(Path::new("home"))).is_err());
    }

    #[test]
    fn a_name_of_lowercase_digits_and_hyphens_is_valid() {
        for name in ["proofread", "a", "a1-b2", "0", &"a".repeat(64)] {
            assert!(validate_name(name).is_ok(), "{name}");
        }
    }

    #[test]
    fn a_name_that_could_leave_the_folder_or_is_not_callable_is_refused_in_japanese() {
        let too_long = "a".repeat(65);
        for name in [
            "", "../evil", "..", ".", "a/b", "a\\b", "/abs", "a.b", "A", "a b", "a\0b", "a\nb",
            "-a", "a-", "a--b", "校正", &too_long,
        ] {
            let err = validate_name(name).unwrap_err();
            assert!(err.contains("スキルの名前"), "{name:?}: {err}");
        }
    }

    #[test]
    fn migrate_moves_legacy_skills_and_skips_existing_destinations() {
        let root = temp_dir("migrate");
        let legacy = root.join("config/claude-plugin/skills");
        let dest = root.join("share/skills");
        std::fs::create_dir_all(&dest).unwrap();

        // Two legacy skills: `alpha` (new to dest) and `beta` (already in dest).
        write_skill_md(&legacy, "alpha", "アルファ", "slack-thread", "Legacy alpha");
        std::fs::write(legacy.join("alpha/extra.txt"), "support").unwrap();
        write_skill_md(&legacy, "beta", "古いベータ", "", "Legacy beta");
        write_skill_md(&dest, "beta", "新しいベータ", "", "Existing beta");
        // Dot folder in legacy is ignored.
        std::fs::create_dir_all(legacy.join(".hidden")).unwrap();

        migrate_legacy_skills(&legacy, &dest);

        // `alpha` was moved with its supporting files.
        assert!(dest.join("alpha/SKILL.md").is_file());
        assert_eq!(
            std::fs::read_to_string(dest.join("alpha/extra.txt")).unwrap(),
            "support"
        );
        assert!(!legacy.join("alpha").exists());
        // `beta` in destination was not overwritten.
        assert!(std::fs::read_to_string(dest.join("beta/SKILL.md"))
            .unwrap()
            .contains("Existing beta"));
        // `.hidden` was not moved.
        assert!(!dest.join(".hidden").exists());

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn list_and_create_skills_in_folder() {
        let dir = temp_dir("list-create");
        assert_eq!(list_skills(&dir), Vec::<Skill>::new());

        let created = create_skill(&dir, "proofread").unwrap();
        assert_eq!(
            created,
            Skill {
                folder: "proofread".to_owned(),
                name: "proofread".to_owned(),
                path: "~/.local/share/tsunagiai/skills/proofread".to_owned(),
            }
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("proofread/SKILL.md")).unwrap(),
            "---\nname: \"proofread\"\ndescription: \"\"\n---\n"
        );
        // Duplicate name is refused.
        assert_eq!(
            create_skill(&dir, "proofread").unwrap_err(),
            "スキル「proofread」はもうあります"
        );
        // A skill with tsunagiai-display-name uses it as `name`.
        write_skill_md(&dir, "another", "校正スキル", "slack-thread", "手順");
        // Dot folders and plain files are ignored.
        std::fs::create_dir_all(dir.join(".hidden")).unwrap();
        std::fs::write(dir.join("notes.md"), "x").unwrap();

        assert_eq!(
            list_skills(&dir),
            vec![
                Skill {
                    folder: "another".to_owned(),
                    name: "校正スキル".to_owned(),
                    path: "~/.local/share/tsunagiai/skills/another".to_owned(),
                },
                Skill {
                    folder: "proofread".to_owned(),
                    name: "proofread".to_owned(),
                    path: "~/.local/share/tsunagiai/skills/proofread".to_owned(),
                },
            ]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn skill_file_tree_read_write_and_attach_work_and_block_escapes() {
        let root = temp_dir("files");
        let skills_root = root.join("skills");
        let config_dir = root.join("config");
        std::fs::create_dir_all(&skills_root).unwrap();
        create_skill(&skills_root, "alpha").unwrap();
        let alpha = skill_dir(&skills_root, "alpha").unwrap();
        std::fs::create_dir_all(alpha.join("refs")).unwrap();
        std::fs::write(alpha.join("refs/guide.md"), "hello\n").unwrap();

        // Directory listing: folders first, then files.
        let entries = plugins::list_dir_in(&alpha, "", "スキル").unwrap();
        assert_eq!(
            entries,
            vec![
                PluginEntry {
                    name: "refs".to_owned(),
                    folder: true
                },
                PluginEntry {
                    name: "SKILL.md".to_owned(),
                    folder: false
                },
            ]
        );

        // Read + write with signature check.
        let read = plugins::read_file_in(&alpha, "refs/guide.md", None, "スキル").unwrap();
        assert_eq!(read.content, "hello\n");
        let saved = plugins::write_file_in(
            &alpha,
            "refs/guide.md",
            "updated\n",
            false,
            &read.signature,
            "スキル",
        )
        .unwrap();
        assert_eq!(saved.state, OrcaSaveState::Saved);
        // Stale signature is refused.
        let stale = plugins::write_file_in(
            &alpha,
            "refs/guide.md",
            "conflict\n",
            false,
            &read.signature,
            "スキル",
        )
        .unwrap();
        assert_eq!(stale.state, OrcaSaveState::Changed);

        // Traversal is refused.
        assert!(skill_dir(&skills_root, "../escape").is_err());
        assert!(plugins::read_file_in(&alpha, "../escape", None, "スキル").is_err());

        // Attach writes into config_dir/skill-drops/alpha/ outside skills_root.
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b"hello");
        let attached = plugins::attach_file_in(
            &skills_root,
            &config_dir,
            DROPS_DIR,
            "alpha",
            "note.txt",
            &b64,
            "スキル",
        )
        .unwrap();
        assert!(attached.text.contains("skill-drops/alpha/note.txt"));
        assert!(config_dir.join("skill-drops/alpha/note.txt").is_file());
        assert!(!alpha.join("note.txt").exists());

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn parse_reads_hand_written_and_legacy_cookapps_front_matter() {
        let old = "---\nname: a\ncookapps-display-name: \"古い\"\ncookapps-screens: slack-paste\n---\nbody";
        let parsed = parse("a", old);
        assert_eq!(parsed.display_name, "古い");
        assert_eq!(parsed.screens, vec![SkillScreen::SlackPaste]);
        let both = "---\ncookapps-display-name: \"古い\"\ntsunagiai-display-name: \"新しい\"\ntsunagiai-screens: slack-thread\ncookapps-screens: slack-paste\n---\nbody";
        let parsed = parse("a", both);
        assert_eq!(parsed.display_name, "新しい");
        assert_eq!(parsed.screens, vec![SkillScreen::SlackThread]);
        let folded = "---\ndescription: >\n  Line one\n  line two\n\n  Line three\n---\nbody";
        assert_eq!(
            parse("a", folded).description,
            "Line one line two\nLine three"
        );
    }

    #[test]
    fn a_call_gets_a_plugin_of_its_own_with_the_one_skill_and_nothing_else() {
        let dir = temp_dir("plugin-for");
        write_skill_md(
            &dir,
            "proofread",
            "校正",
            "slack-paste, slack-thread",
            "手順",
        );
        write_skill_md(&dir, "thread-only", "スレッド", "slack-thread", "手順2");

        let plugin = plugin_for_in(&dir, "proofread", SkillScreen::SlackPaste).unwrap();
        let root = plugin.path().to_path_buf();
        assert!(root.starts_with(std::env::temp_dir()));
        assert_eq!(
            files_under(&root),
            vec![".claude-plugin/plugin.json", "skills/proofread/SKILL.md"]
        );
        drop(plugin);
        assert!(!root.exists());

        assert_eq!(
            plugin_for_in(&dir, "thread-only", SkillScreen::SlackPaste).err(),
            Some("スキル「thread-only」は、この画面では使えません".to_owned())
        );
        assert_eq!(
            plugin_for_in(&dir, "missing", SkillScreen::SlackThread).err(),
            Some("スキル「missing」がありません".to_owned())
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
