//! A-41: the folder of the owner's plugins, `~/.local/share/tsunagiai/plugins/` of this PC.
//! Each folder in it is one plugin (`.claude-plugin/plugin.json`, its skills and agents). The leader of a formation and its Claude Code children are given the folder as a whole with `claude --plugin-dir {folder}`, which loads each child folder as a plugin (`claude --help`: "a folder of plugins loads each child").
//! The app writes none of its files into it but the new plugin that the Plugins tab of the settings makes (A-51, `plugin_create`: `{name}/.claude-plugin/plugin.json`) and the file that the owner saves in the editor of that tab (`plugin_file_write`): the owner makes the plugins. It makes the folder when it is missing, lists the plugins and their skills for that tab (`plugins_list`), and reads `.mcp.json` of each plugin to find the plugins that have the Figma server (`figma_permissions`).
//! The file tree and the editor of that tab (A-51) read and write the files of one plugin's folder only (`plugin_files`, `plugin_file_read`, `plugin_file_write`; `resolve` keeps every path inside the folder, a link that leads out included).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
#[cfg(test)]
use ts_rs::TS;

use crate::orca_attach::AttachedFile;
use crate::orca_files::{
    check_written, disk_text, editor_text, OrcaFileText, OrcaSaveState, OrcaSaved, NOT_UTF8,
};

/// The folder of the plugins in the home folder, as names of folders.
pub(crate) const FOLDERS: [&str; 4] = [".local", "share", "tsunagiai", "plugins"];

/// A-51 (#1644): folder inside `app_config_dir` where files attached to plugin panes are stored, outside the plugin folder so they never enter the file tree or remote sync.
const DROPS_DIR: &str = "plugin-drops";

/// A-51: the longest name of a new plugin.
const NAME_MAX: usize = 64;

/// A-51: the largest file of a plugin that the editor opens and saves.
const FILE_MAX: usize = 2 * 1024 * 1024;

/// A-51: the names that the file tree leaves out.
const TREE_HIDDEN: [&str; 2] = [".git", ".DS_Store"];

/// The server of a plugin's `.mcp.json` whose tools a child's settings allow and deny (A-41, #1162).
const FIGMA_SERVER: &str = "figma";

/// `~/.local/share/tsunagiai/plugins`, with the home folder of the environment variable `HOME`.
pub fn plugins_dir() -> Result<PathBuf, String> {
    plugins_dir_in(std::env::var_os("HOME").as_deref().map(Path::new))
}

pub(crate) fn plugins_dir_in(home: Option<&Path>) -> Result<PathBuf, String> {
    let Some(home) = home.filter(|home| home.is_absolute()) else {
        return Err("環境変数 HOME がないので、プラグインのフォルダを決められません".to_owned());
    };
    Ok(FOLDERS
        .iter()
        .fold(home.to_path_buf(), |dir, name| dir.join(name)))
}

/// Makes `dir` when it is missing (with the folders above it), and answers it.
pub fn ensure_dir(dir: PathBuf) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    Ok(dir)
}

/// The folder of the plugins of this PC, made when it is missing.
pub fn prepared_dir() -> Result<PathBuf, String> {
    ensure_dir(plugins_dir()?)
}

/// The names of the plugins of `dir` whose `.mcp.json` has the server `figma` under `mcpServers`, in order of folder name. The name is the `name` of the plugin's `.claude-plugin/plugin.json`, which is what Claude Code names the plugin's tools by, and the folder's name when that file is missing or holds no valid name (`manifest_name`). A folder that starts with a dot, a file, and a `.mcp.json` that is missing or is not JSON are left out.
fn figma_plugins(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut folders: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .filter(|name| has_figma(&dir.join(name).join(".mcp.json")))
        .collect();
    folders.sort();
    let mut names: Vec<String> = Vec::new();
    for folder in folders {
        let name = manifest_name(&dir.join(&folder)).unwrap_or(folder);
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// The `name` of `.claude-plugin/plugin.json` of the plugin folder `plugin`, when it is a text that a permission rule can hold: not empty, with no blank, control character, parenthesis or `*`.
fn manifest_name(plugin: &Path) -> Option<String> {
    let text = std::fs::read_to_string(plugin.join(".claude-plugin/plugin.json")).ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let name = json["name"].as_str()?;
    let valid = !name.is_empty()
        && !name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '(' | ')' | '*'));
    valid.then(|| name.to_owned())
}

fn has_figma(mcp_json: &Path) -> bool {
    std::fs::read_to_string(mcp_json)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|json| json["mcpServers"][FIGMA_SERVER].is_object())
}

/// The `permissions` of a child's `--settings` (A-41, #1162): for each plugin of `dir` that has the Figma server, the read tools allowed and the write tools denied, named `mcp__plugin_{name in plugin.json, else the folder's name}_figma__{tool}`. No plugin with the server gives empty lists.
pub fn figma_permissions(dir: &Path) -> Value {
    crate::formation_assets::figma_permissions_of(&figma_plugins(dir))
}

/// The `permissions.deny` rule that stops the agents of a formation from changing the owner's plugins (A-41): Claude Code's `Edit` rule covers every built-in tool that edits files (Edit, Write, MultiEdit, NotebookEdit), and `//` before the path makes it an absolute one (Claude Code's documentation of permissions, "How path patterns match"). The leader and the children run in the auto mode and load the folder with `--plugin-dir`, so a hook or an MCP server that one of them wrote there would run in every later start and be sent to the PCs of saved environments. A folder whose path holds a character of the pattern syntax or of the rule's own (`(`, `)`, `*`, `?`, `[`, `]`, `\\`, `!`, `#`, a control character) is refused: the rule would not name it.
pub fn edit_deny_rule(dir: &Path) -> Result<String, String> {
    let path = dir
        .to_str()
        .map(|text| text.trim_end_matches('/'))
        .filter(|text| text.starts_with('/'))
        .filter(|text| {
            !text.chars().any(|c| {
                c.is_control() || matches!(c, '(' | ')' | '*' | '?' | '[' | ']' | '\\' | '!' | '#')
            })
        })
        .ok_or_else(|| {
            format!(
                "プラグインのフォルダの場所を、権限の規則に書けません: {}",
                dir.display()
            )
        })?;
    Ok(format!("Edit(/{path}/**)"))
}

/// The `permissions` of the settings of a leader or of a Claude Code child (A-41): the Figma rules (`figma_permissions`) and the rule that denies editing the plugins' folder `dir` (`edit_deny_rule`).
pub fn agent_permissions(dir: &Path) -> Result<Value, String> {
    agent_permissions_for(dir, dir)
}

/// Like `agent_permissions`, reading the Figma plugin rules from `plugins_dir` (on this PC) while denying edits to `deny_dir` (which may be the synced plugins folder on a saved environment's PC).
pub fn agent_permissions_for(plugins_dir: &Path, deny_dir: &Path) -> Result<Value, String> {
    let mut permissions = figma_permissions(plugins_dir);
    let rule = edit_deny_rule(deny_dir)?;
    if let Some(deny) = permissions["deny"].as_array_mut() {
        deny.push(Value::String(rule));
    }
    Ok(permissions)
}

// ---- the MCP servers of the plugins and of a child's folder (A-37) ----

/// The largest `.mcp.json` that is read.
const MCP_JSON_MAX: u64 = 1024 * 1024;

/// A server of a plugin's `.mcp.json`: `name` is what Claude Code calls it (`plugin:{name in plugin.json, else the folder's}:{server}`), `url` the address of an HTTP server, as `normalize_url` writes it, and none for a server that is started by a command.
#[derive(Debug, Clone, PartialEq)]
pub struct PluginServer {
    pub name: String,
    pub url: Option<String>,
}

/// An address as two `.mcp.json` are compared: the scheme and the host in lower case, and no `/` at the end.
pub fn normalize_url(url: &str) -> String {
    let url = url.trim();
    match url::Url::parse(url) {
        Ok(parsed) => parsed.as_str().trim_end_matches('/').to_owned(),
        Err(_) => url.trim_end_matches('/').to_owned(),
    }
}

/// The servers of the text of an `.mcp.json`, each with its `url` as written (none for one with no `url`): the ones under `mcpServers`, or, when the file has no such key, the entries of the file itself (a bare map of servers). A text that is not a JSON object has none. In order of name.
pub fn mcp_servers(text: &str) -> Vec<(String, Option<String>)> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let servers = match root.get("mcpServers") {
        Some(Value::Object(servers)) => servers,
        Some(_) => return Vec::new(),
        None => &root,
    };
    servers
        .iter()
        .filter(|(_, server)| server.is_object())
        .map(|(name, server)| {
            let url = server["url"].as_str().map(str::to_owned);
            (name.clone(), url)
        })
        .collect()
}

fn read_mcp_json(dir: &Path) -> Option<String> {
    let path = dir.join(".mcp.json");
    let meta = std::fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MCP_JSON_MAX {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// The servers of every plugin of `dir` (the folders that do not start with a dot, in order of folder name), named as Claude Code names them. A plugin whose `.mcp.json` is missing or is not JSON has none; a name that an earlier folder already holds is left out.
pub fn plugin_servers(dir: &Path) -> Vec<PluginServer> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut folders: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect();
    folders.sort();
    let mut servers: Vec<PluginServer> = Vec::new();
    for folder in folders {
        let path = dir.join(&folder);
        let plugin = manifest_name(&path).unwrap_or(folder);
        let Some(text) = read_mcp_json(&path) else {
            continue;
        };
        for (server, url) in mcp_servers(&text) {
            let name = format!("plugin:{plugin}:{server}");
            if !servers.iter().any(|s| s.name == name) {
                servers.push(PluginServer {
                    name,
                    url: url.as_deref().map(normalize_url),
                });
            }
        }
    }
    servers
}

/// The names of the servers of `project_texts` (the texts of `.mcp.json` files of a child's folder) whose address is the address of a server of a plugin (`plugin`), so that the child does not hold the same server twice: sorted, each once.
pub fn overlapping_servers(project_texts: &[String], plugin: &[PluginServer]) -> Vec<String> {
    let urls: HashSet<&str> = plugin.iter().filter_map(|s| s.url.as_deref()).collect();
    let mut names: Vec<String> = Vec::new();
    for text in project_texts {
        for (name, url) in mcp_servers(text) {
            if url.is_some_and(|url| urls.contains(normalize_url(&url).as_str())) {
                names.push(name);
            }
        }
    }
    names.sort();
    names.dedup();
    names
}

/// The folders whose `.mcp.json` Claude Code reads for a child that works in `folder`: the folder, then each folder above it up to the home folder `home`, which is left out (Claude Code reads the `.mcp.json` of the parents of its folder too). A folder that is not under `home` (or a `home` that is not given) has itself only.
pub fn mcp_json_dirs(folder: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = vec![folder.to_path_buf()];
    if let Some(home) =
        home.filter(|home| home.is_absolute() && folder.starts_with(home) && folder != *home)
    {
        dirs.extend(
            folder
                .ancestors()
                .skip(1)
                .take_while(|dir| *dir != home)
                .map(Path::to_path_buf),
        );
    }
    dirs
}

/// The servers that a child of this PC works in `folder` would hold twice (`overlapping_servers` of the `.mcp.json` of `mcp_json_dirs` and the plugins of `plugins`). A file that cannot be read is left out.
pub fn local_overlap(plugins: &Path, folder: &Path, home: Option<&Path>) -> Vec<String> {
    let texts: Vec<String> = mcp_json_dirs(folder, home)
        .iter()
        .filter_map(|dir| read_mcp_json(dir))
        .collect();
    overlapping_servers(&texts, &plugin_servers(plugins))
}

/// One plugin of the folder (A-51): `folder` is its folder's name, `name` is the name Claude Code calls it by (`manifest_name`, else the folder's), `path` is where the folder is, for the head of the file tree (`~/.local/share/tsunagiai/plugins/{folder}`), and `skills` are the folders of `skills/` that hold a `SKILL.md`, by name.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    pub folder: String,
    pub name: String,
    pub path: String,
    pub skills: Vec<String>,
}

/// `~/.local/share/tsunagiai/plugins/{folder}`, as the head of the file tree shows it.
fn shown_path(folder: &str) -> String {
    format!("~/{}/{folder}", FOLDERS.join("/"))
}

/// The plugins of `dir`, in order of folder name: each folder that does not start with a dot (a link to a folder counts). A folder that cannot be read has no skills.
fn list_plugins(dir: &Path) -> Vec<Plugin> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut plugins: Vec<Plugin> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|folder| !folder.starts_with('.'))
        .map(|folder| {
            let path = dir.join(&folder);
            Plugin {
                name: manifest_name(&path).unwrap_or_else(|| folder.clone()),
                skills: skills_of(&path),
                path: shown_path(&folder),
                folder,
            }
        })
        .collect();
    plugins.sort_by(|a, b| a.folder.cmp(&b.folder));
    plugins
}

/// The names of the folders of `skills/` of the plugin folder `plugin` that hold a `SKILL.md`, in order.
fn skills_of(plugin: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(plugin.join("skills")) else {
        return Vec::new();
    };
    let mut skills: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.path().join("SKILL.md").is_file())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect();
    skills.sort();
    skills
}

/// The name of a new plugin (A-51): 1 to 64 of a to z, 0 to 9 and `-`, starting with a letter or a digit. It is the folder's name, so nothing else gets through: no `/`, `.` or `..` can leave the folder of the plugins.
fn check_name(name: &str) -> Result<(), String> {
    let valid = (1..=NAME_MAX).contains(&name.chars().count())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-');
    if valid {
        return Ok(());
    }
    Err(format!(
        "プラグインの名前は、英小文字・数字・- の {NAME_MAX} 文字までで、英小文字か数字から始めてください"
    ))
}

/// Makes the plugin `name` in `dir`: the folder and `.claude-plugin/plugin.json` with the name. A name that is taken is refused, and a half-made folder is removed.
fn create_plugin(dir: &Path, name: &str) -> Result<Plugin, String> {
    check_name(name)?;
    let path = dir.join(name);
    std::fs::create_dir(&path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!("プラグイン「{name}」はもうあります")
        } else {
            format!("{} を作れません: {e}", path.display())
        }
    })?;
    let manifest = serde_json::to_string_pretty(&serde_json::json!({ "name": name }))
        .map_err(|e| e.to_string())?;
    let written = std::fs::create_dir(path.join(".claude-plugin"))
        .and_then(|()| std::fs::write(path.join(".claude-plugin/plugin.json"), manifest + "\n"));
    if let Err(e) = written {
        let _ = std::fs::remove_dir_all(&path);
        return Err(format!("プラグイン「{name}」を作れません: {e}"));
    }
    Ok(Plugin {
        folder: name.to_owned(),
        name: name.to_owned(),
        path: shown_path(name),
        skills: Vec::new(),
    })
}

/// The folder `folder` in `root` (A-51, A-32: where a Claude Code pane of the Plugins/Skills tab runs). `folder` comes from the screen, so it must be one name of a folder of `root`, not starting with a dot (as the list leaves them out), and no path: nothing with `/`, `\` or a NUL, which could lead out of `root`. A link to a folder is the owner's own and is followed.
pub(crate) fn folder_dir(root: &Path, folder: &str, label: &str) -> Result<PathBuf, String> {
    let one_name =
        !folder.is_empty() && !folder.starts_with('.') && !folder.contains(['/', '\\', '\0']);
    let path = root.join(folder);
    if one_name && path.is_dir() {
        return Ok(path);
    }
    Err(format!("{label}「{folder}」がありません"))
}

/// The folder of the plugin `folder` in `root` (A-51: where a Claude Code pane of the Plugins tab runs).
pub fn plugin_dir(root: &Path, folder: &str) -> Result<PathBuf, String> {
    folder_dir(root, folder, "プラグイン")
}

/// One entry of a folder of a plugin or skill (A-51, A-32): its name, and whether it is a folder (a link to a folder is one).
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

#[cfg(test)]
fn resolve(root: &Path, relative: &str, allow_empty: bool) -> Result<Option<PathBuf>, String> {
    resolve_in(root, relative, allow_empty, "プラグイン")
}

/// The entries of the folder `relative` of `root` (the empty one is `root` itself): the folders first and then the files, each by name (the case of a letter breaks a tie last). `.git` and `.DS_Store` are left out and the other dot names are shown (`.claude-plugin`, `.mcp.json`).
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

fn list_dir(root: &Path, relative: &str) -> Result<Vec<PluginEntry>, String> {
    list_dir_in(root, relative, "プラグイン")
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

fn read_file(root: &Path, relative: &str, known: Option<&str>) -> Result<OrcaFileText, String> {
    read_file_in(root, relative, known, "プラグイン")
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

fn write_file(
    root: &Path,
    relative: &str,
    content: &str,
    crlf: bool,
    signature: &str,
) -> Result<OrcaSaved, String> {
    write_file_in(root, relative, content, crlf, signature, "プラグイン")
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

/// The plugins of this PC with their skills (A-51); the folder is made when it is missing.
#[tauri::command]
pub async fn plugins_list() -> Result<Vec<Plugin>, String> {
    tokio::task::spawn_blocking(|| Ok(list_plugins(&prepared_dir()?)))
        .await
        .map_err(|e| e.to_string())?
}

/// Makes a new plugin of that name (A-51) and answers it; a name that is not valid, or that is taken, is refused in Japanese.
#[tauri::command]
pub async fn plugin_create(name: String) -> Result<Plugin, String> {
    tokio::task::spawn_blocking(move || create_plugin(&prepared_dir()?, &name))
        .await
        .map_err(|e| e.to_string())?
}

/// The folder of the plugin `folder` of this PC (A-51), checked as one folder name of the plugins' folder.
fn plugin_root(folder: &str) -> Result<PathBuf, String> {
    plugin_dir(&plugins_dir()?, folder)
}

/// The entries of the folder `dir` of the plugin `folder` (A-51; `dir` is from the plugin's folder, the empty one is that folder), the folders first. A path that leaves the plugin's folder is refused.
#[tauri::command]
pub async fn plugin_files(folder: String, dir: String) -> Result<Vec<PluginEntry>, String> {
    tokio::task::spawn_blocking(move || list_dir(&plugin_root(&folder)?, &dir))
        .await
        .map_err(|e| e.to_string())?
}

/// The text of the file `path` of the plugin `folder` (A-51) for the editor, with its signature; a file that is too large or is not text is refused in Japanese. With `known`, the signature that the editor holds, a file that still has it is answered with no content (`read_file_unless`).
#[tauri::command]
pub async fn plugin_file_read(
    folder: String,
    path: String,
    known: Option<String>,
) -> Result<OrcaFileText, String> {
    tokio::task::spawn_blocking(move || read_file(&plugin_root(&folder)?, &path, known.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Saves `content` over the file `path` of the plugin `folder` (A-51) when the disk still holds the text whose `signature` is given, and answers what happened. It is not tried again: a refusal is a state, and a failure carries its message.
#[tauri::command]
pub async fn plugin_file_write(
    folder: String,
    path: String,
    content: String,
    crlf: bool,
    signature: String,
) -> Result<OrcaSaved, String> {
    tokio::task::spawn_blocking(move || {
        write_file(&plugin_root(&folder)?, &path, &content, crlf, &signature)
    })
    .await
    .map_err(|e| e.to_string())?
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

/// A-51 (#1644), A-32 (#1698): validates `folder` against `root`, prepares `name` and `data` (base64, up to 20 MiB, non-empty, magic-byte image detection and extension completion via `orca_attach::prepare`), writes the bytes atomically into `{config_dir}/{drops_dir}/{folder}/` outside the workspace folder, and returns `AttachedFile { text, bracketed }`.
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

fn attach_file(
    plugins_root: &Path,
    config_dir: &Path,
    folder: &str,
    name: &str,
    data: &str,
) -> Result<AttachedFile, String> {
    attach_file_in(
        plugins_root,
        config_dir,
        DROPS_DIR,
        folder,
        name,
        data,
        "プラグイン",
    )
}

/// A-51 (#1644): saves a file dropped or pasted on a plugin's terminal (`data` is base64, up to 20 MiB) into `app_config_dir/plugin-drops/{folder}/` (outside the plugin folder) and answers `AttachedFile { text, bracketed }`, identical to A-10.
#[tauri::command]
pub async fn plugin_attach_file(
    app: tauri::AppHandle,
    folder: String,
    name: String,
    data: String,
) -> Result<AttachedFile, String> {
    let config = crate::auth::config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        attach_file(&plugins_dir()?, &config, &folder, &name, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- A-41 (#1754): apply approved skill patches (`skills/**/*.md` only) ----

/// Push method name used by `formation_plugin_apply` on a saved environment's PC to apply skill patches on the Mac app and sync them back.
pub const APPLY_PUSH_METHOD: &str = "plugins.apply";

/// Maximum number of skill files in a single `formation_plugin_apply`.
pub const SKILL_PATCH_MAX_FILES: usize = 50;

/// Maximum UTF-8 byte size of a single skill Markdown file in `formation_plugin_apply`.
pub const SKILL_PATCH_MAX_FILE_BYTES: usize = 256 * 1024;

/// Maximum total UTF-8 byte size across all written skill files in one `formation_plugin_apply` (fits comfortably inside `formation_server::MAX_PAYLOAD`, 1 MiB, even after JSON serialization).
pub const SKILL_PATCH_MAX_TOTAL_BYTES: usize = 512 * 1024;

/// Maximum byte length of a relative skill path (`skills/**/*.md`).
const SKILL_PATH_MAX_LEN: usize = 300;

/// Serializes `apply_skill_patches` within the process so concurrent calls do not interleave on the same plugin folder.
static APPLY_LOCK: Mutex<()> = Mutex::new(());

/// Monotonic counter for unique temporary file names during atomic skill writes.
static APPLY_TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// One file operation of `formation_plugin_apply` (A-41, #1754): only `skills/**/*.md` paths are accepted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum SkillPatch {
    Write { path: String, content: String },
    Delete { path: String },
}

impl SkillPatch {
    pub fn path(&self) -> &str {
        match self {
            Self::Write { path, .. } | Self::Delete { path } => path,
        }
    }
}

/// Summary returned after `apply_skill_patches` succeeds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPatchSummary {
    pub plugin: String,
    pub written: Vec<String>,
    pub deleted: Vec<String>,
}

/// Parameters carried by the `plugins.apply` push request (A-41, #1754).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplyPushParams {
    pub plugin: String,
    pub patches: Vec<SkillPatch>,
}

/// Builds a `plugins.apply` `PushRequest` for sending from a saved environment's PC to the Mac app.
pub fn apply_push(plugin: &str, patches: Vec<SkillPatch>) -> crate::formation_server::PushRequest {
    crate::formation_server::PushRequest {
        method: APPLY_PUSH_METHOD.to_owned(),
        params: serde_json::json!({
            "plugin": plugin,
            "patches": patches,
        }),
    }
}

/// Parses a `PushRequest` if its method is `plugins.apply`; returns `None` for any other method.
pub fn parse_apply_push(
    request: &crate::formation_server::PushRequest,
) -> Option<Result<ApplyPushParams, String>> {
    if request.method != APPLY_PUSH_METHOD {
        return None;
    }
    Some(
        serde_json::from_value::<ApplyPushParams>(request.params.clone())
            .map_err(|_| "プラグイン適用の引数が正しくありません".to_owned()),
    )
}

/// Validates that `path` is strictly a relative `skills/**/*.md` path with no leading `/`, no `\` or control characters (including NUL), no empty/`.`/`..`/hidden segments, and lowercase `.md` extension.
pub fn validate_skill_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.len() > SKILL_PATH_MAX_LEN {
        return Err(format!(
            "対象外のパスです（skills/**/*.md のみ許可）: {path}"
        ));
    }
    if path.contains(['\\', '\0']) || path.chars().any(char::is_control) {
        return Err(format!("使用できない文字がパスに含まれています: {path}"));
    }
    if !path.starts_with("skills/") || !path.ends_with(".md") {
        return Err(format!(
            "skills/**/*.md 以外のファイルは取り込めません: {path}"
        ));
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() < 2 {
        return Err(format!(
            "対象外のパスです（skills/**/*.md のみ許可）: {path}"
        ));
    }
    for part in &parts {
        if part.is_empty() || *part == "." || *part == ".." || part.starts_with('.') {
            return Err(format!(
                "許可されないパスセグメントが含まれています: {path}"
            ));
        }
    }
    Ok(())
}

/// Validates an entire patch set before touching the filesystem: non-empty, within file count and byte size limits, all paths strictly `skills/**/*.md` with no duplicates (case-insensitively), and no NUL bytes in content.
pub fn validate_skill_patches(patches: &[SkillPatch]) -> Result<(), String> {
    if patches.is_empty() {
        return Err("適用するスキルの変更がありません".to_owned());
    }
    if patches.len() > SKILL_PATCH_MAX_FILES {
        return Err(format!(
            "一度に取り込めるファイル数の上限（{SKILL_PATCH_MAX_FILES} 件）を超えています"
        ));
    }
    let mut seen = HashSet::with_capacity(patches.len());
    let mut total_bytes: usize = 0;
    for patch in patches {
        let path = patch.path();
        validate_skill_path(path)?;
        if !seen.insert(path.to_lowercase()) {
            return Err(format!("同じパスが重複しています: {path}"));
        }
        if let SkillPatch::Write { content, .. } = patch {
            if content.contains('\0') {
                return Err(format!("バイナリ内容は取り込めません: {path}"));
            }
            if content.len() > SKILL_PATCH_MAX_FILE_BYTES {
                return Err(format!(
                    "ファイルサイズの上限（{} KiB）を超えています: {path}",
                    SKILL_PATCH_MAX_FILE_BYTES / 1024
                ));
            }
            total_bytes = total_bytes
                .checked_add(content.len())
                .filter(|&n| n <= SKILL_PATCH_MAX_TOTAL_BYTES)
                .ok_or_else(|| {
                    format!(
                        "合計サイズの上限（{} KiB）を超えています",
                        SKILL_PATCH_MAX_TOTAL_BYTES / 1024
                    )
                })?;
        }
    }
    Ok(())
}

/// Verifies before any write or delete that no existing ancestor directory or target file under `canonical_root` is a symlink or escapes `canonical_root`, and that any existing target is a regular file.
fn preflight_skill_path(canonical_root: &Path, relative: &str) -> Result<(), String> {
    let parts: Vec<&str> = relative.split('/').collect();
    let (parents, file_name) = parts.split_at(parts.len() - 1);
    let mut cur = canonical_root.to_path_buf();
    for part in parents {
        cur.push(part);
        match std::fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!(
                        "シンボリックリンクを経由して変更できません: {relative}"
                    ));
                }
                if !meta.is_dir() {
                    return Err(format!("親パスがフォルダではありません: {relative}"));
                }
                let real = cur
                    .canonicalize()
                    .map_err(|e| format!("{relative} の親を確認できません: {e}"))?;
                if !real.starts_with(canonical_root) {
                    return Err(format!(
                        "プラグインフォルダの外は変更できません: {relative}"
                    ));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("{relative} を確認できません: {e}")),
        }
    }
    cur.push(file_name[0]);
    match std::fs::symlink_metadata(&cur) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "シンボリックリンクは変更・削除できません: {relative}"
                ));
            }
            if !meta.is_file() {
                return Err(format!("通常ファイルではありません: {relative}"));
            }
            let real = cur
                .canonicalize()
                .map_err(|e| format!("{relative} を確認できません: {e}"))?;
            if !real.starts_with(canonical_root) {
                return Err(format!(
                    "プラグインフォルダの外は変更できません: {relative}"
                ));
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{relative} を確認できません: {e}")),
    }
    Ok(())
}

/// Ensures every parent directory of `relative` exists under `canonical_root`, creating missing ones step by step and verifying via `symlink_metadata` + `canonicalize` that none is a symlink or escapes `canonical_root`.
fn ensure_skill_parents(canonical_root: &Path, relative: &str) -> Result<PathBuf, String> {
    let parts: Vec<&str> = relative.split('/').collect();
    let (parents, file_name) = parts.split_at(parts.len() - 1);
    let mut cur = canonical_root.to_path_buf();
    for part in parents {
        cur.push(part);
        match std::fs::create_dir(&cur) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("{relative} のフォルダを作れません: {e}")),
        }
        let meta = std::fs::symlink_metadata(&cur)
            .map_err(|e| format!("{relative} のフォルダを確認できません: {e}"))?;
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(format!(
                "シンボリックリンクまたは通常ファイルがあるため作れません: {relative}"
            ));
        }
        let real = cur
            .canonicalize()
            .map_err(|e| format!("{relative} のフォルダを確認できません: {e}"))?;
        if !real.starts_with(canonical_root) {
            return Err(format!(
                "プラグインフォルダの外は変更できません: {relative}"
            ));
        }
    }
    Ok(cur.join(file_name[0]))
}

/// Writes `bytes` atomically to `target` using a newly-created temporary file in the same directory (mode `0o644` on Unix, no execute bits), `sync_all()`, and `rename`.
fn write_skill_file_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let seq = APPLY_TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp = target.with_file_name(format!(
        ".{name}.tsunagiai-{}-{seq}.tmp",
        std::process::id()
    ));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o644);
    }
    let result = (|| -> std::io::Result<()> {
        let mut file = opts.open(&temp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o644))?;
        }
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match std::fs::symlink_metadata(target) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "target is not a regular file",
                ));
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        std::fs::rename(&temp, target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

/// Validates and atomically applies `patches` (`skills/**/*.md` only) to the existing plugin `plugin` under `plugins_root` (A-41, #1754).
/// All patches and existing filesystem targets are validated before any file is written or deleted; if any check fails, nothing is modified.
/// Deleting a file that does not exist is treated as a no-op (idempotent); deleting a symlink or directory is an error.
/// Never runs `git` in the plugin folder.
pub fn apply_skill_patches(
    plugins_root: &Path,
    plugin: &str,
    patches: &[SkillPatch],
) -> Result<SkillPatchSummary, String> {
    let _guard = APPLY_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    validate_skill_patches(patches)?;
    let root = plugin_dir(plugins_root, plugin)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("プラグインのフォルダを開けません: {e}"))?;

    for patch in patches {
        preflight_skill_path(&canonical_root, patch.path())?;
    }

    let mut written = Vec::new();
    let mut deleted = Vec::new();
    for patch in patches {
        match patch {
            SkillPatch::Write { path, content } => {
                let target = ensure_skill_parents(&canonical_root, path)?;
                write_skill_file_atomic(&target, content.as_bytes())
                    .map_err(|e| format!("{path} を書き込めません: {e}"))?;
                written.push(path.clone());
            }
            SkillPatch::Delete { path } => {
                let target = canonical_root.join(path);
                match std::fs::symlink_metadata(&target) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() || !meta.is_file() {
                            return Err(format!(
                                "シンボリックリンクまたはフォルダは削除できません: {path}"
                            ));
                        }
                        let real = target
                            .canonicalize()
                            .map_err(|e| format!("{path} を確認できません: {e}"))?;
                        if !real.starts_with(&canonical_root) {
                            return Err(format!("プラグインフォルダの外は削除できません: {path}"));
                        }
                        std::fs::remove_file(&target)
                            .map_err(|e| format!("{path} を削除できません: {e}"))?;
                        deleted.push(path.clone());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(format!("{path} を確認できません: {e}")),
                }
            }
        }
    }

    Ok(SkillPatchSummary {
        plugin: plugin.to_owned(),
        written,
        deleted,
    })
}

#[cfg(test)]
mod tests {
    /// `read_file` with no signature held.
    fn read_text(root: &Path, relative: &str) -> Result<OrcaFileText, String> {
        read_file(root, relative, None)
    }

    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-plugins-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn plugin(dir: &Path, name: &str, mcp_json: Option<&str>) {
        std::fs::create_dir_all(dir.join(name).join(".claude-plugin")).unwrap();
        std::fs::write(
            dir.join(name).join(".claude-plugin/plugin.json"),
            format!(r#"{{"name": "{name}"}}"#),
        )
        .unwrap();
        if let Some(text) = mcp_json {
            std::fs::write(dir.join(name).join(".mcp.json"), text).unwrap();
        }
    }

    fn rules(permissions: &Value, key: &str) -> Vec<String> {
        permissions[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|rule| rule.as_str().unwrap().to_owned())
            .collect()
    }

    const WITH_FIGMA: &str =
        r#"{"mcpServers": {"figma": {"type": "http", "url": "https://mcp.figma.com/mcp"}}}"#;

    #[test]
    fn the_folder_is_local_share_tsunagiai_plugins_of_the_home_folder() {
        assert_eq!(
            plugins_dir_in(Some(Path::new("/Users/x"))).unwrap(),
            Path::new("/Users/x/.local/share/tsunagiai/plugins")
        );
        // No home folder, or one that is not absolute, is an error and never a path under the working folder.
        assert!(plugins_dir_in(None).unwrap_err().contains("HOME"));
        assert!(plugins_dir_in(Some(Path::new("home"))).is_err());
    }

    #[test]
    fn the_folder_is_made_when_it_is_missing_and_left_as_it_is_when_it_is_there() {
        let root = temp_dir("ensure");
        let dir = root.join(".local/share/tsunagiai/plugins");
        assert_eq!(ensure_dir(dir.clone()).unwrap(), dir);
        assert!(dir.is_dir());
        std::fs::create_dir_all(dir.join("mine")).unwrap();
        assert_eq!(ensure_dir(dir.clone()).unwrap(), dir);
        assert!(dir.join("mine").is_dir());
        // A file in its place is an error naming the folder.
        let blocked = root.join("file");
        std::fs::write(&blocked, "x").unwrap();
        assert!(ensure_dir(blocked.join("plugins"))
            .unwrap_err()
            .contains("を作れません"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_agents_may_not_edit_the_plugins_folder_and_a_path_the_rule_cannot_name_is_refused() {
        assert_eq!(
            edit_deny_rule(Path::new("/Users/x/.local/share/tsunagiai/plugins")).unwrap(),
            "Edit(//Users/x/.local/share/tsunagiai/plugins/**)"
        );
        assert_eq!(
            edit_deny_rule(Path::new("/Users/x/My Files/plugins/")).unwrap(),
            "Edit(//Users/x/My Files/plugins/**)"
        );
        for bad in [
            "plugins",
            "",
            "/Users/x (old)/plugins",
            "/Users/x/*/plugins",
            "/Users/x/[a]/plugins",
            "/Users/x/a\\b",
            "/Users/x/!y",
            "/Users/x/#y",
            "/Users/x/a\nb",
        ] {
            assert!(edit_deny_rule(Path::new(bad)).is_err(), "{bad:?}");
        }
        // The rule joins the Figma ones: the lists of a plugin that has the server, then the Edit rule.
        let dir = temp_dir("agent-permissions");
        assert_eq!(
            agent_permissions(&dir).unwrap(),
            serde_json::json!({"allow": [], "deny": [edit_deny_rule(&dir).unwrap()]})
        );
        plugin(&dir, "client-a", Some(r#"{"mcpServers": {"figma": {}}}"#));
        let permissions = agent_permissions(&dir).unwrap();
        assert_eq!(permissions["allow"], figma_permissions(&dir)["allow"]);
        let deny = permissions["deny"].as_array().unwrap();
        assert_eq!(
            deny.len(),
            figma_permissions(&dir)["deny"].as_array().unwrap().len() + 1
        );
        assert_eq!(
            deny.last().unwrap(),
            &Value::String(edit_deny_rule(&dir).unwrap())
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn no_plugin_with_the_figma_server_gives_empty_lists() {
        let dir = temp_dir("figma-none");
        assert_eq!(
            figma_permissions(&dir),
            serde_json::json!({"allow": [], "deny": []})
        );
        plugin(&dir, "plain", None);
        plugin(
            &dir,
            "other-server",
            Some(r#"{"mcpServers": {"github": {}}}"#),
        );
        plugin(&dir, "broken", Some("{"));
        plugin(&dir, "flat", Some(r#"{"figma": {}}"#));
        std::fs::write(dir.join("file.md"), "x").unwrap();
        assert_eq!(
            figma_permissions(&dir),
            serde_json::json!({"allow": [], "deny": []})
        );
        // A folder that is not there is the same.
        assert_eq!(
            figma_permissions(&dir.join("missing")),
            serde_json::json!({"allow": [], "deny": []})
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_rules_name_the_plugin_by_its_manifest_and_by_its_folder_when_the_manifest_has_no_valid_name(
    ) {
        let dir = temp_dir("figma-manifest");
        // The folder's name differs from the name in plugin.json: the name in plugin.json is the one Claude Code uses.
        plugin(&dir, "folder-a", Some(WITH_FIGMA));
        std::fs::write(
            dir.join("folder-a/.claude-plugin/plugin.json"),
            r#"{"name": "client-a"}"#,
        )
        .unwrap();
        // No plugin.json, no name, an empty name, a name that is not a text, a name a rule cannot hold, and a broken file: the folder's name.
        plugin(&dir, "no-file", Some(WITH_FIGMA));
        std::fs::remove_file(dir.join("no-file/.claude-plugin/plugin.json")).unwrap();
        for (folder, manifest) in [
            ("no-name", "{}"),
            ("empty-name", r#"{"name": ""}"#),
            ("number-name", r#"{"name": 3}"#),
            ("star-name", r#"{"name": "a*"}"#),
            ("space-name", r#"{"name": "a b"}"#),
            ("broken", "{"),
        ] {
            plugin(&dir, folder, Some(WITH_FIGMA));
            std::fs::write(
                dir.join(folder).join(".claude-plugin/plugin.json"),
                manifest,
            )
            .unwrap();
        }
        let allow = rules(&figma_permissions(&dir), "allow");
        let mut named: Vec<&str> = allow
            .iter()
            .filter_map(|rule| rule.strip_suffix("__get_metadata"))
            .collect();
        named.sort_unstable();
        assert_eq!(
            named,
            [
                "mcp__plugin_broken_figma",
                "mcp__plugin_client-a_figma",
                "mcp__plugin_empty-name_figma",
                "mcp__plugin_no-file_figma",
                "mcp__plugin_no-name_figma",
                "mcp__plugin_number-name_figma",
                "mcp__plugin_space-name_figma",
                "mcp__plugin_star-name_figma",
            ]
        );
        assert!(allow.iter().all(|rule| !rule.contains("folder-a")));
        // Two folders with one manifest name give its rules once.
        plugin(&dir, "folder-b", Some(WITH_FIGMA));
        std::fs::write(
            dir.join("folder-b/.claude-plugin/plugin.json"),
            r#"{"name": "client-a"}"#,
        )
        .unwrap();
        assert_eq!(rules(&figma_permissions(&dir), "allow").len(), allow.len());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_plugin_with_the_figma_server_gets_its_own_allow_and_deny_rules() {
        let dir = temp_dir("figma-some");
        plugin(&dir, "client-a", Some(WITH_FIGMA));
        plugin(&dir, "plain", None);
        let one = figma_permissions(&dir);
        let (allow, deny) = (rules(&one, "allow"), rules(&one, "deny"));
        assert_eq!(
            allow,
            [
                "mcp__plugin_client-a_figma__get_metadata",
                "mcp__plugin_client-a_figma__get_design_context",
                "mcp__plugin_client-a_figma__get_screenshot"
            ]
        );
        assert!(deny.contains(&"mcp__plugin_client-a_figma__use_figma".to_owned()));
        assert!(deny
            .iter()
            .all(|rule| rule.starts_with("mcp__plugin_client-a_figma__")));
        plugin(&dir, "client-b", Some(WITH_FIGMA));
        plugin(&dir, ".hidden", Some(WITH_FIGMA));
        let two = figma_permissions(&dir);
        let (allow, deny) = (rules(&two, "allow"), rules(&two, "deny"));
        assert_eq!(allow.len(), 6);
        assert!(allow.contains(&"mcp__plugin_client-a_figma__get_screenshot".to_owned()));
        assert!(allow.contains(&"mcp__plugin_client-b_figma__get_screenshot".to_owned()));
        assert_eq!(deny.len(), rules(&one, "deny").len() * 2);
        assert!(allow
            .iter()
            .chain(&deny)
            .all(|rule| !rule.contains("hidden")));
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn skill(dir: &Path, plugin: &str, skill: &str, file: bool) {
        let folder = dir.join(plugin).join("skills").join(skill);
        std::fs::create_dir_all(&folder).unwrap();
        if file {
            std::fs::write(folder.join("SKILL.md"), "---\nname: x\n---\n").unwrap();
        }
    }

    #[test]
    fn a_name_is_one_to_sixty_four_of_a_to_z_digits_and_hyphens_and_starts_with_a_letter_or_a_digit(
    ) {
        for good in [
            "a",
            "0",
            "client-a",
            "a-",
            "a--b",
            "9lives",
            &"a".repeat(64),
        ] {
            assert!(check_name(good).is_ok(), "{good}");
        }
        for bad in [
            "",
            "-a",
            "A",
            "Client",
            "a_b",
            "a b",
            "a.b",
            ".",
            "..",
            "a/b",
            "../x",
            "a\\b",
            "a\0b",
            "あ",
            &"a".repeat(65),
        ] {
            assert!(check_name(bad).is_err(), "{bad:?}");
        }
        assert!(check_name("A").unwrap_err().contains("英小文字"));
    }

    #[test]
    fn the_list_has_each_plugin_with_the_skills_that_have_a_skill_file() {
        let dir = temp_dir("list");
        assert_eq!(list_plugins(&dir), []);
        assert_eq!(list_plugins(&dir.join("missing")), []);
        plugin(&dir, "zeta", None);
        plugin(&dir, "alpha", None);
        skill(&dir, "alpha", "review", true);
        skill(&dir, "alpha", "design", true);
        // A folder with no SKILL.md, and a file in skills/, are no skill.
        skill(&dir, "alpha", "empty", false);
        std::fs::write(dir.join("alpha/skills/notes.md"), "x").unwrap();
        // The name of plugin.json is the plugin's name, and the folder's name is the fallback.
        plugin(&dir, "folder-b", None);
        std::fs::write(
            dir.join("folder-b/.claude-plugin/plugin.json"),
            r#"{"name": "client-b"}"#,
        )
        .unwrap();
        std::fs::create_dir_all(dir.join("no-manifest")).unwrap();
        // A hidden folder and a file are not plugins.
        plugin(&dir, ".hidden", None);
        std::fs::write(dir.join("file.md"), "x").unwrap();
        let list = list_plugins(&dir);
        let seen: Vec<(&str, &str, &[String])> = list
            .iter()
            .map(|p| (p.folder.as_str(), p.name.as_str(), p.skills.as_slice()))
            .collect();
        assert_eq!(
            seen,
            [
                (
                    "alpha",
                    "alpha",
                    &["design".to_owned(), "review".to_owned()][..]
                ),
                ("folder-b", "client-b", &[][..]),
                ("no-manifest", "no-manifest", &[][..]),
                ("zeta", "zeta", &[][..]),
            ]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_new_plugin_has_its_folder_and_a_manifest_with_its_name() {
        let dir = temp_dir("create");
        let made = create_plugin(&dir, "client-a").unwrap();
        assert_eq!(
            made,
            Plugin {
                folder: "client-a".to_owned(),
                name: "client-a".to_owned(),
                path: "~/.local/share/tsunagiai/plugins/client-a".to_owned(),
                skills: Vec::new()
            }
        );
        let manifest: Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("client-a/.claude-plugin/plugin.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(manifest, serde_json::json!({"name": "client-a"}));
        // The list reads it back as the same plugin.
        assert_eq!(list_plugins(&dir), [made]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_name_that_is_taken_or_not_valid_makes_nothing() {
        let dir = temp_dir("create-refused");
        std::fs::create_dir_all(dir.join("mine")).unwrap();
        std::fs::write(dir.join("mine/keep.md"), "keep").unwrap();
        let taken = create_plugin(&dir, "mine").unwrap_err();
        assert!(taken.contains("もうあります"), "{taken}");
        // The folder of the owner is left as it was: no manifest was written into it.
        assert!(!dir.join("mine/.claude-plugin").exists());
        assert_eq!(
            std::fs::read_to_string(dir.join("mine/keep.md")).unwrap(),
            "keep"
        );
        // A file of that name is taken too.
        std::fs::write(dir.join("file"), "x").unwrap();
        assert!(create_plugin(&dir, "file")
            .unwrap_err()
            .contains("もうあります"));
        for bad in ["", "A", "../outside", "a/b"] {
            assert!(create_plugin(&dir, bad).is_err(), "{bad:?}");
        }
        assert!(!dir.parent().unwrap().join("outside").exists());
        // A folder that is not there cannot be written, and nothing is left behind.
        let error = create_plugin(&dir.join("missing"), "x").unwrap_err();
        assert!(error.contains("作れません"), "{error}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_pane_runs_only_in_one_folder_of_the_plugins() {
        let root = temp_dir("pane-dir");
        std::fs::create_dir_all(root.join("mine")).unwrap();
        std::fs::create_dir_all(root.join(".hidden")).unwrap();
        std::fs::write(root.join("file"), "x").unwrap();
        assert_eq!(plugin_dir(&root, "mine").unwrap(), root.join("mine"));
        for bad in [
            "", ".", "..", ".hidden", "file", "missing", "mine/..", "../x", "/", "mine/", "a\\b",
            "a\0b",
        ] {
            let error = plugin_dir(&root, bad).unwrap_err();
            assert!(error.contains("がありません"), "{bad:?}: {error}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A plugin folder with the files `files` (relative path, text).
    fn plugin_with(name: &str, files: &[(&str, &str)]) -> PathBuf {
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
    fn a_path_of_the_screen_stays_inside_the_plugin_folder() {
        let root = plugin_with("resolve", &[("a/b.md", "x"), ("c.md", "y")]);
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
    fn a_link_that_leads_out_of_the_plugin_folder_is_refused_and_one_that_stays_is_followed() {
        let outer = temp_dir("link");
        let root = outer.join("plugin");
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
        let root = plugin_with(
            "list-dir",
            &[
                (".claude-plugin/plugin.json", "{}"),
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
                (".claude-plugin", true),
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
        let root = plugin_with(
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
        let root = plugin_with(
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
        let root = plugin_with("write", &[("a.md", "one\n"), ("crlf.md", "a\r\nb\r\n")]);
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
        let root = plugin_with("write-refused", &[("a.md", "one\n"), ("x/b.md", "b")]);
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
        let root = plugin_with("write-mode", &[("run.sh", "echo 1\n")]);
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
    fn attach_saves_images_and_files_outside_the_plugin_folder_with_dedup_and_formatting() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let base = temp_dir("attach");
        let plugins_root = base.join("plugins");
        let config_dir = base.join("Application Support");
        std::fs::create_dir_all(&plugins_root).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        plugin(&plugins_root, "alpha", None);

        let png = [b"\x89PNG\r\n\x1a\n".as_slice(), b"pixels"].concat();
        let png_b64 = STANDARD.encode(&png);
        // Image without extension gets `.png`, saved under `{config_dir}/plugin-drops/alpha/`, escaped path with bracketed paste.
        let first = attach_file(&plugins_root, &config_dir, "alpha", "image", &png_b64).unwrap();
        let expected_path = config_dir.join("plugin-drops/alpha/image.png");
        assert!(expected_path.is_file());
        assert_eq!(std::fs::read(&expected_path).unwrap(), png);
        assert!(first.bracketed);
        assert_eq!(
            first.text,
            format!("{} ", expected_path.to_str().unwrap().replace(' ', "\\ "))
        );
        // Nothing was written inside the plugin folder itself.
        assert!(!plugins_root.join("alpha/.orca").exists());
        assert_eq!(
            names(&list_dir(&plugins_root.join("alpha"), "").unwrap()),
            [(".claude-plugin", true)]
        );

        // Dedup: second and third uploads with the same name become `copy` and `copy 2`.
        let second = attach_file(&plugins_root, &config_dir, "alpha", "image", &png_b64).unwrap();
        let third = attach_file(&plugins_root, &config_dir, "alpha", "image", &png_b64).unwrap();
        assert!(config_dir
            .join("plugin-drops/alpha/image copy.png")
            .is_file());
        assert!(config_dir
            .join("plugin-drops/alpha/image copy 2.png")
            .is_file());
        assert!(second.text.contains("image\\ copy.png "));
        assert!(third.text.contains("image\\ copy\\ 2.png "));

        // Non-image (even with `.png` extension) is single-quoted with `bracketed: false`.
        let txt_b64 = STANDARD.encode(b"hello world");
        let note = attach_file(&plugins_root, &config_dir, "alpha", "notes.txt", &txt_b64).unwrap();
        let note_path = config_dir.join("plugin-drops/alpha/notes.txt");
        assert_eq!(std::fs::read(&note_path).unwrap(), b"hello world");
        assert!(!note.bracketed);
        assert_eq!(note.text, format!("'{}' ", note_path.to_str().unwrap()));

        let fake_png =
            attach_file(&plugins_root, &config_dir, "alpha", "fake.png", &txt_b64).unwrap();
        assert!(!fake_png.bracketed);

        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn attach_refuses_invalid_folder_name_empty_and_oversized_files() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let base = temp_dir("attach-refused");
        let plugins_root = base.join("plugins");
        let config_dir = base.join("config");
        std::fs::create_dir_all(&plugins_root).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        plugin(&plugins_root, "alpha", None);
        std::fs::create_dir_all(plugins_root.join(".hidden")).unwrap();
        std::fs::write(plugins_root.join("not-a-dir"), "x").unwrap();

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
            let err =
                attach_file(&plugins_root, &config_dir, bad_folder, "a.txt", &data).unwrap_err();
            assert!(err.contains("がありません"), "{bad_folder:?}: {err}");
        }
        for bad_name in ["", ".", "..", "../a.txt", "a/b.txt", "a\\b.txt", "a\0b.txt"] {
            assert!(
                attach_file(&plugins_root, &config_dir, "alpha", bad_name, &data).is_err(),
                "{bad_name:?}"
            );
        }
        // Empty file rejected.
        assert!(attach_file(&plugins_root, &config_dir, "alpha", "empty.txt", "").is_err());
        // Over 20 MiB rejected.
        let over = STANDARD.encode(vec![0u8; 20 * 1024 * 1024 + 1]);
        assert!(
            attach_file(&plugins_root, &config_dir, "alpha", "big.bin", &over)
                .unwrap_err()
                .contains("20 MiB")
        );
        // No drops directory was created on any refused call.
        assert!(!config_dir.join("plugin-drops").exists());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn attach_uses_mode_0600_and_refuses_symlinks_in_drops_dir() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use std::os::unix::fs::PermissionsExt;
        let base = temp_dir("attach-unix");
        let plugins_root = base.join("plugins");
        let config_dir = base.join("config");
        let outside = base.join("outside");
        std::fs::create_dir_all(&plugins_root).unwrap();
        std::fs::create_dir_all(&config_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        plugin(&plugins_root, "alpha", None);
        plugin(&plugins_root, "beta", None);

        let data = STANDARD.encode(b"secret");
        attach_file(&plugins_root, &config_dir, "alpha", "doc.txt", &data).unwrap();
        let mode = std::fs::metadata(config_dir.join("plugin-drops/alpha/doc.txt"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);

        // A symlink in place of `plugin-drops/{folder}` is refused and writes nothing outside.
        std::os::unix::fs::symlink(&outside, config_dir.join("plugin-drops/beta")).unwrap();
        assert!(attach_file(&plugins_root, &config_dir, "beta", "x.txt", &data).is_err());
        assert!(!outside.join("x.txt").exists());

        // A symlink at the target file path is never followed (`create_new` skips it to `copy`).
        let target = outside.join("victim.txt");
        std::fs::write(&target, "original").unwrap();
        std::os::unix::fs::symlink(&target, config_dir.join("plugin-drops/alpha/link.txt"))
            .unwrap();
        let res = attach_file(&plugins_root, &config_dir, "alpha", "link.txt", &data).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "original");
        assert!(res.text.contains("link copy.txt"));
        assert!(config_dir
            .join("plugin-drops/alpha/link copy.txt")
            .is_file());

        // A symlink in place of `plugin-drops` itself is refused before creating `{folder}` inside its target.
        let config_dir_link = base.join("config-link");
        let outside_root = base.join("outside-root");
        std::fs::create_dir_all(&config_dir_link).unwrap();
        std::fs::create_dir_all(&outside_root).unwrap();
        std::os::unix::fs::symlink(&outside_root, config_dir_link.join("plugin-drops")).unwrap();
        assert!(attach_file(&plugins_root, &config_dir_link, "alpha", "x.txt", &data).is_err());
        assert!(!outside_root.join("alpha").exists());

        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn apply_skill_patches_writes_updates_and_deletes_markdown_under_skills() {
        let root = temp_dir("skill-apply-ok");
        plugin(&root, "alpha", None);
        std::fs::create_dir_all(root.join("alpha/skills/existing")).unwrap();
        std::fs::write(root.join("alpha/skills/existing/SKILL.md"), "old\n").unwrap();
        std::fs::write(root.join("alpha/skills/existing/obsolete.md"), "bye\n").unwrap();

        let patches = vec![
            SkillPatch::Write {
                path: "skills/existing/SKILL.md".to_owned(),
                content: "updated\n".to_owned(),
            },
            SkillPatch::Write {
                path: "skills/new-skill/references/guide.md".to_owned(),
                content: "# Guide\n".to_owned(),
            },
            SkillPatch::Delete {
                path: "skills/existing/obsolete.md".to_owned(),
            },
            // Deleting a non-existent file is idempotent (no error, not listed in deleted).
            SkillPatch::Delete {
                path: "skills/existing/already-gone.md".to_owned(),
            },
        ];

        let summary = apply_skill_patches(&root, "alpha", &patches).unwrap();
        assert_eq!(summary.plugin, "alpha");
        assert_eq!(
            summary.written,
            vec![
                "skills/existing/SKILL.md",
                "skills/new-skill/references/guide.md"
            ]
        );
        assert_eq!(summary.deleted, vec!["skills/existing/obsolete.md"]);
        assert_eq!(
            std::fs::read_to_string(root.join("alpha/skills/existing/SKILL.md")).unwrap(),
            "updated\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("alpha/skills/new-skill/references/guide.md"))
                .unwrap(),
            "# Guide\n"
        );
        assert!(!root.join("alpha/skills/existing/obsolete.md").exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(root.join("alpha/skills/new-skill/references/guide.md"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o644);
        }

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn apply_skill_patches_rejects_disallowed_paths_and_leaves_disk_untouched() {
        let root = temp_dir("skill-apply-bad-paths");
        plugin(&root, "alpha", None);
        std::fs::create_dir_all(root.join("alpha/skills/s1")).unwrap();
        std::fs::write(root.join("alpha/skills/s1/SKILL.md"), "original\n").unwrap();

        let disallowed = [
            ".mcp.json",
            ".claude-plugin/plugin.json",
            "hooks/hooks.json",
            "hooks/run.sh",
            "agents/reviewer.md",
            "skills/s1/run.sh",
            "skills/s1/helper.py",
            "skills/s1/SKILL.MD",
            "skills/s1/SKILL.Md",
            "/skills/s1/SKILL.md",
            "skills/../.mcp.json",
            "skills/./s1/SKILL.md",
            "skills//s1/SKILL.md",
            "skills/.hidden/SKILL.md",
            "skills/s1/.secret.md",
            "skills/.md",
            "skills\\s1\\SKILL.md",
            "skills/s1/bad\n.md",
            "skills/s1/bad\0.md",
            "README.md",
            "",
        ];

        for bad in disallowed {
            // Mix a valid patch with a disallowed patch: the entire apply must be rejected and nothing written.
            let patches = vec![
                SkillPatch::Write {
                    path: "skills/s1/SKILL.md".to_owned(),
                    content: "mutated\n".to_owned(),
                },
                SkillPatch::Write {
                    path: bad.to_owned(),
                    content: "x".to_owned(),
                },
            ];
            assert!(
                apply_skill_patches(&root, "alpha", &patches).is_err(),
                "{bad:?}"
            );
            assert_eq!(
                std::fs::read_to_string(root.join("alpha/skills/s1/SKILL.md")).unwrap(),
                "original\n",
                "{bad:?}"
            );
        }

        // Non-existent plugin folder is rejected.
        let valid_only = vec![SkillPatch::Write {
            path: "skills/s1/SKILL.md".to_owned(),
            content: "ok\n".to_owned(),
        }];
        assert!(apply_skill_patches(&root, "missing-plugin", &valid_only).is_err());
        assert!(apply_skill_patches(&root, "../alpha", &valid_only).is_err());
        assert!(apply_skill_patches(&root, ".hidden", &valid_only).is_err());

        // Empty patch list is rejected.
        assert!(apply_skill_patches(&root, "alpha", &[]).is_err());

        // NUL byte in content is rejected.
        let binary = vec![SkillPatch::Write {
            path: "skills/s1/SKILL.md".to_owned(),
            content: "abc\0def".to_owned(),
        }];
        assert!(apply_skill_patches(&root, "alpha", &binary).is_err());

        // Single file over SKILL_PATCH_MAX_FILE_BYTES is rejected.
        let too_big_file = vec![SkillPatch::Write {
            path: "skills/s1/SKILL.md".to_owned(),
            content: "a".repeat(SKILL_PATCH_MAX_FILE_BYTES + 1),
        }];
        assert!(apply_skill_patches(&root, "alpha", &too_big_file).is_err());

        // Total size over SKILL_PATCH_MAX_TOTAL_BYTES is rejected.
        let chunk = "a".repeat(200 * 1024);
        let too_big_total = vec![
            SkillPatch::Write {
                path: "skills/s1/a.md".to_owned(),
                content: chunk.clone(),
            },
            SkillPatch::Write {
                path: "skills/s1/b.md".to_owned(),
                content: chunk.clone(),
            },
            SkillPatch::Write {
                path: "skills/s1/c.md".to_owned(),
                content: chunk,
            },
        ];
        assert!(apply_skill_patches(&root, "alpha", &too_big_total).is_err());
        assert!(!root.join("alpha/skills/s1/a.md").exists());

        // File count over SKILL_PATCH_MAX_FILES is rejected.
        let too_many: Vec<SkillPatch> = (0..=SKILL_PATCH_MAX_FILES)
            .map(|i| SkillPatch::Write {
                path: format!("skills/many/f{i}.md"),
                content: "x".to_owned(),
            })
            .collect();
        assert!(apply_skill_patches(&root, "alpha", &too_many).is_err());
        assert!(!root.join("alpha/skills/many").exists());

        // Duplicate paths (including case-insensitive) are rejected.
        let dup = vec![
            SkillPatch::Write {
                path: "skills/s1/Doc.md".to_owned(),
                content: "a".to_owned(),
            },
            SkillPatch::Write {
                path: "skills/s1/doc.md".to_owned(),
                content: "b".to_owned(),
            },
        ];
        assert!(apply_skill_patches(&root, "alpha", &dup).is_err());

        assert_eq!(
            std::fs::read_to_string(root.join("alpha/skills/s1/SKILL.md")).unwrap(),
            "original\n"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn apply_skill_patches_refuses_symlinks_in_parent_or_target() {
        let base = temp_dir("skill-apply-symlink");
        let root = base.join("plugins");
        let outside = base.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        plugin(&root, "alpha", None);
        std::fs::create_dir_all(root.join("alpha/skills")).unwrap();

        // Symlinked directory inside skills/
        std::os::unix::fs::symlink(&outside, root.join("alpha/skills/escape")).unwrap();
        let via_dir = vec![SkillPatch::Write {
            path: "skills/escape/evil.md".to_owned(),
            content: "pwned".to_owned(),
        }];
        assert!(apply_skill_patches(&root, "alpha", &via_dir).is_err());
        assert!(!outside.join("evil.md").exists());

        // Symlinked target file for write and delete
        let victim = outside.join("victim.md");
        std::fs::write(&victim, "keep").unwrap();
        std::os::unix::fs::symlink(&victim, root.join("alpha/skills/link.md")).unwrap();

        let write_link = vec![SkillPatch::Write {
            path: "skills/link.md".to_owned(),
            content: "overwritten".to_owned(),
        }];
        assert!(apply_skill_patches(&root, "alpha", &write_link).is_err());
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");

        let delete_link = vec![SkillPatch::Delete {
            path: "skills/link.md".to_owned(),
        }];
        assert!(apply_skill_patches(&root, "alpha", &delete_link).is_err());
        assert!(root.join("alpha/skills/link.md").symlink_metadata().is_ok());
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");

        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn the_servers_of_an_mcp_json_are_read_from_mcp_servers_or_from_a_bare_map() {
        let both = [
            r#"{"mcpServers": {"figma": {"type": "http", "url": "https://mcp.figma.com/mcp"}, "local": {"command": "x"}}}"#,
            r#"{"figma": {"type": "http", "url": "https://mcp.figma.com/mcp"}, "local": {"command": "x"}}"#,
        ];
        for text in both {
            assert_eq!(
                mcp_servers(text),
                [
                    (
                        "figma".to_owned(),
                        Some("https://mcp.figma.com/mcp".to_owned())
                    ),
                    ("local".to_owned(), None)
                ],
                "{text}"
            );
        }
        for bad in ["", "[]", "not json", r#"{"mcpServers": []}"#, r#"{"a": 1}"#] {
            assert!(mcp_servers(bad).is_empty(), "{bad:?}");
        }
    }

    #[test]
    fn an_address_is_compared_without_the_slash_at_its_end_and_with_a_host_in_lower_case() {
        assert_eq!(
            normalize_url(" HTTPS://MCP.Figma.com/mcp/ "),
            "https://mcp.figma.com/mcp"
        );
        assert_eq!(normalize_url("https://a.test"), "https://a.test");
        assert_eq!(
            normalize_url("https://a.test/Path?x=1"),
            "https://a.test/Path?x=1"
        );
        assert_eq!(normalize_url("not a url/"), "not a url");
    }

    #[test]
    fn the_servers_of_the_plugins_are_named_as_claude_code_names_them() {
        let dir = temp_dir("plugin-servers");
        plugin(
            &dir,
            "b-plugin",
            Some(
                r#"{"mcpServers": {"figma": {"url": "https://MCP.figma.com/mcp/"}, "tool": {"command": "x"}}}"#,
            ),
        );
        plugin(
            &dir,
            "a-plugin",
            Some(r#"{"x": {"url": "https://x.test/mcp"}}"#),
        );
        plugin(&dir, "no-mcp", None);
        // The name in plugin.json is the name, not the folder's.
        std::fs::write(
            dir.join("a-plugin/.claude-plugin/plugin.json"),
            r#"{"name": "wonder-tech"}"#,
        )
        .unwrap();
        std::fs::create_dir_all(dir.join(".hidden")).unwrap();
        std::fs::write(
            dir.join(".hidden/.mcp.json"),
            r#"{"h": {"url": "https://h.test"}}"#,
        )
        .unwrap();
        assert_eq!(
            plugin_servers(&dir),
            [
                PluginServer {
                    name: "plugin:wonder-tech:x".to_owned(),
                    url: Some("https://x.test/mcp".to_owned())
                },
                PluginServer {
                    name: "plugin:b-plugin:figma".to_owned(),
                    url: Some("https://mcp.figma.com/mcp".to_owned())
                },
                PluginServer {
                    name: "plugin:b-plugin:tool".to_owned(),
                    url: None
                },
            ]
        );
        assert!(plugin_servers(&dir.join("missing")).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_server_of_the_folder_with_the_address_of_a_plugins_server_is_named_once_and_sorted() {
        let plugin = [
            PluginServer {
                name: "plugin:p:figma".to_owned(),
                url: Some("https://mcp.figma.com/mcp".to_owned()),
            },
            PluginServer {
                name: "plugin:p:atlassian".to_owned(),
                url: Some("https://mcp.atlassian.com/v2/mcp".to_owned()),
            },
            PluginServer {
                name: "plugin:p:tool".to_owned(),
                url: None,
            },
        ];
        let texts = [
            r#"{"mcpServers": {"figma": {"url": "https://MCP.figma.com/mcp/"}, "mine": {"url": "https://mine.test/mcp"}, "cmd": {"command": "x"}}}"#.to_owned(),
            r#"{"atlassian": {"url": "https://mcp.atlassian.com/v2/mcp"}, "figma": {"url": "https://mcp.figma.com/mcp"}}"#.to_owned(),
            "not json".to_owned(),
        ];
        assert_eq!(overlapping_servers(&texts, &plugin), ["atlassian", "figma"]);
        assert!(overlapping_servers(&texts, &[]).is_empty());
        assert!(overlapping_servers(&[], &plugin).is_empty());
    }

    #[test]
    fn the_folders_that_claude_code_reads_are_the_folder_and_its_parents_up_to_home() {
        let home = Path::new("/Users/me");
        assert_eq!(
            mcp_json_dirs(Path::new("/Users/me/r/.claude/worktrees/r/f-a"), Some(home)),
            [
                "/Users/me/r/.claude/worktrees/r/f-a",
                "/Users/me/r/.claude/worktrees/r",
                "/Users/me/r/.claude/worktrees",
                "/Users/me/r/.claude",
                "/Users/me/r",
            ]
            .map(PathBuf::from)
        );
        // The home folder itself, a folder outside it, and no home: the folder only.
        for (folder, home) in [
            ("/Users/me", Some(home)),
            ("/srv/r/f", Some(home)),
            ("/Users/me/r", None),
            ("/Users/me/r", Some(Path::new("relative"))),
        ] {
            assert_eq!(
                mcp_json_dirs(Path::new(folder), home),
                [PathBuf::from(folder)],
                "{folder}"
            );
        }
        assert!(mcp_json_dirs(Path::new("/Users/me/r"), Some(home)).len() == 1);
    }

    #[test]
    fn the_overlap_of_a_local_child_reads_the_mcp_json_of_its_folder_and_of_the_folders_above() {
        let base = temp_dir("local-overlap");
        let plugins = base.join("plugins");
        plugin(
            &plugins,
            "p",
            Some(r#"{"mcpServers": {"figma": {"url": "https://mcp.figma.com/mcp"}}}"#),
        );
        let home = base.join("home");
        let folder = home.join("repo/.claude/worktrees/repo/f-a");
        std::fs::create_dir_all(&folder).unwrap();
        // The repository's own file is above the worktree; one in the home folder is not read.
        std::fs::write(
            home.join("repo/.mcp.json"),
            r#"{"mcpServers": {"figma": {"url": "https://mcp.figma.com/mcp/"}, "mine": {"url": "https://m.test"}}}"#,
        )
        .unwrap();
        std::fs::write(
            home.join(".mcp.json"),
            r#"{"mcpServers": {"home-one": {"url": "https://mcp.figma.com/mcp"}}}"#,
        )
        .unwrap();
        assert_eq!(local_overlap(&plugins, &folder, Some(&home)), ["figma"]);
        // The worktree's own file counts too, and a broken one or a directory in its place is left out.
        std::fs::write(
            folder.join(".mcp.json"),
            r#"{"other": {"url": "https://mcp.figma.com/mcp"}}"#,
        )
        .unwrap();
        assert_eq!(
            local_overlap(&plugins, &folder, Some(&home)),
            ["figma", "other"]
        );
        std::fs::remove_file(folder.join(".mcp.json")).unwrap();
        std::fs::create_dir(folder.join(".mcp.json")).unwrap();
        assert_eq!(local_overlap(&plugins, &folder, Some(&home)), ["figma"]);
        std::fs::remove_dir_all(base).unwrap();
    }
}
