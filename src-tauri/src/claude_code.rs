//! A-36: the shared part of the Claude Code panes. tsunagiai opens a pseudo terminal itself (`portable-pty`, no Orca in between) and runs Claude Code in it; the screen draws it with xterm.js (`ts/claude-code.ts`).
//! Claude Code runs in a folder of its own, `claude-code/` in the app config directory, which holds a launch script and the `--mcp-config` file. The script is written by the app in a fixed form
//! (only paths the app decided are in it: nothing that comes from a mail, a message or a Todo), and it starts `claude --tools '' --permission-mode manual --setting-sources user --strict-mcp-config --mcp-config {the file}` (the built-in tools stay on when the screen asks, as the database screen does).
//! `manual` asks for every tool that writes, whatever `defaultMode` the owner's settings hold, and `--setting-sources user` leaves out the project and local settings of the shared folder, so an "always allow" chosen in one pane does not reach the others.
//! The calendar pane (C-6) starts in `auto` (#1074, `start-auto.sh`): it runs with no built-in tools and with an MCP config (`mcp-calendar.json`) that starts `tsunagiai-mcp --calendar`, which offers only the tools of the calendar screen (`CALENDAR_TOOLS`), so that no other tool that writes runs unasked.
//! The MCP config names `tsunagiai-mcp` next to the app's own executable (`Contents/MacOS/` in the bundle) and nothing else; the child is started as an argument array, with no shell of ours in between except `/bin/sh` running the script.
//! A session is a process group of its own (the pseudo terminal makes the child a session leader): closing a pane, the end of the app, and a screen that no longer takes the output stop the whole group.
//! What the terminal prints and the keys typed are only in the channel of the pane: no log line, no error text.

use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, State};
#[cfg(test)]
use ts_rs::TS;

use crate::{
    claude_auth::{self, EnvChange},
    orca_stream::OrcaViewport,
    pty_daemon,
    skills::{self, CallPlugin, SkillScreen},
};

/// The folder of Claude Code in the app config directory, which `claude` runs in.
const FOLDER: &str = "claude-code";
const MCP_FILE: &str = "mcp.json";
const SCRIPT_FILE: &str = "start.sh";
const SCRIPT_WITH_TOOLS_FILE: &str = "start-with-tools.sh";
/// #1074: the script and the MCP config of a pane in the `auto` permission mode.
const SCRIPT_AUTO_FILE: &str = "start-auto.sh";
const MCP_CALENDAR_FILE: &str = "mcp-calendar.json";
/// A-51 (#1643): the script and empty MCP config of a plugin pane in the `auto` permission mode (keeps Claude Code's own tools, disables MCP tools).
const SCRIPT_PLUGIN_AUTO_FILE: &str = "start-plugin-auto.sh";
const MCP_NONE_FILE: &str = "mcp-none.json";
const EMPTY_MCP_CONFIG: &str = r#"{"mcpServers":{}}"#;
/// The argument that makes `tsunagiai-mcp` offer the tools of the calendar pane only (`CALENDAR_TOOLS`, C-6).
const CALENDAR_MCP_ARG: &str = "--calendar";
const FORMATION_CLAUDE_MD_FILE: &str = "CLAUDE.md";
/// The text of the orchestrator's `CLAUDE.md`: its role and its steps, with `{name}` where its own name goes. It holds nothing that comes from outside.
const FORMATION_CLAUDE_MD: &str = include_str!("formation_claude.md");
const FORMATION_NAME_MARK: &str = "{name}";
/// A-51: the pane of a plugin of the Plugins tab is the pane `plugin:{folder}/{n}` (the screen names its pane so): it runs in that plugin's folder of `plugins::plugins_dir`, not in `claude-code/`. `n` tells the panes of one plugin apart.
const PLUGIN_ID_PREFIX: &str = "plugin:";
/// A-32 (#1698): the pane of a skill of the Skills tab is the pane `skill:{folder}/{n}`: it runs in that skill's folder of `skills::skills_dir`, identically to a plugin pane.
const SKILL_ID_PREFIX: &str = "skill:";
/// A-41: the skill that older versions wrote into `.claude/skills/` of the orchestrator's folder, which `write_formation_files` removes. The leader reads the owner's plugins (`plugins::plugins_dir`) instead.
const LEADER_SKILL_FOLDER: &str = "feature-dev";
/// The argument that makes `tsunagiai-mcp` offer the tools of the orchestrator (`formation_*`), which the panes' own `mcp.json` does not pass. The name of the formation follows it.
const FORMATION_MCP_ARG: &str = "--formation";
/// The name the MCP server has in Claude Code (`mcp__tsunagiai__...`), as in `.mcp.json` of the repository.
const MCP_NAME: &str = "tsunagiai";
const MCP_BINARY: &str = "tsunagiai-mcp";
/// The name and endpoint of CircleCI's hosted MCP server, added to the formation leader's `mcp.json` (#1755).
const CIRCLECI_MCP_NAME: &str = "circleci";
const CIRCLECI_MCP_URL: &str = "https://mcp.circleci.com/v1/mcp";
/// CircleCI MCP tools that change CircleCI state, denied in the formation leader's `permissions.deny` (#1755).
const CIRCLECI_DENY_TOOLS: &[&str] = &[
    "mcp__circleci__rerun_workflow",
    "mcp__circleci__cancel_workflow",
    "mcp__circleci__rollback_deploy_component",
];
/// The characters one send of keys may carry (the screen sends at most half of it).
const INPUT_LIMIT: usize = 100_000;
/// The most cells a side of the terminal may have.
const SIZE_LIMIT: u16 = 1000;
/// How long a process group may take to end after SIGTERM before SIGKILL.
const GRACE: Duration = Duration::from_secs(2);
const POLL: Duration = Duration::from_millis(25);
const READ_BUFFER: usize = 16 * 1024;
/// The id of a pane, as the screen names it.
const ID_LIMIT: usize = 200;

/// What a pane's channel carries.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ClaudeCodeEvent {
    /// What the terminal printed.
    Output { data: String },
    /// The process ended (`message` says how, in Japanese; `clean` is true only when it ended by itself with the exit code 0). Nothing follows.
    Ended { message: String, clean: bool },
}

/// How the pane's Claude Code asks for a tool (#1074): `manual` asks the owner for every tool that writes, `auto` runs the tools with no question (without Claude Code's own tools on non-plugin panes, and with them on a plugin pane, A-51 #1643).
/// The screen names one of the two, and any other text is refused when the argument is read.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum ClaudeCodePermissionMode {
    #[default]
    Manual,
    Auto,
}

/// Which AI CLI the pane runs (A-36, A-51, #1643): `claude` (default) is Claude Code, `agy` is Antigravity (`agy --mode auto`, allowed only on a plugin pane).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "lowercase")]
pub enum ClaudeCodeAgent {
    #[default]
    Claude,
    Agy,
}

impl ClaudeCodeAgent {
    fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Agy => "Antigravity",
        }
    }

    #[cfg(unix)]
    fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Agy => "agy",
        }
    }

    #[cfg(unix)]
    fn parse(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(Self::Claude),
            "agy" => Some(Self::Agy),
            _ => None,
        }
    }
}

/// A running persistent workspace PTY session held by the local PTY daemon (`plugin:` / `skill:`, #1785).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct ClaudeCodeSession {
    pub id: String,
    pub agent: ClaudeCodeAgent,
    #[cfg_attr(test, ts(type = "number"))]
    pub launch: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub started_at: u64,
}

/// Which AI CLIs are installed on this Mac for the Plugins tab (A-51, #1643).
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PluginAgents {
    pub claude: bool,
    pub agy: bool,
}

/// Whether `agy` (Antigravity CLI) is installed on this Mac, its path and version (A-53, #1701).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct AntigravityStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

/// A saved skill that the pane's Claude Code is given with `--plugin-dir` (A-32).
#[derive(Deserialize, Debug)]
pub struct ClaudeCodeSkill {
    pub name: String,
    pub screen: SkillScreen,
}

// ---- the files Claude Code starts from ----

/// `claude-code/` in the config directory.
pub fn claude_code_dir(config: &Path) -> PathBuf {
    config.join(FOLDER)
}

/// The text of `mcp.json`: the one MCP server, `tsunagiai-mcp` at `mcp`, started with `args`.
pub(crate) fn mcp_config(mcp: &Path, args: &[&str]) -> String {
    serde_json::to_string_pretty(&serde_json::json!({
        "mcpServers": { MCP_NAME: { "command": mcp.to_string_lossy(), "args": args } }
    }))
    .unwrap_or_default()
}

/// The text of the formation leader's `mcp.json` (#1755): `tsunagiai-mcp --formation {name}` plus CircleCI's hosted HTTP MCP server.
fn formation_mcp_config(mcp: &Path, name: &str) -> String {
    serde_json::to_string_pretty(&serde_json::json!({
        "mcpServers": {
            MCP_NAME: { "command": mcp.to_string_lossy(), "args": [FORMATION_MCP_ARG, name] },
            CIRCLECI_MCP_NAME: { "type": "http", "url": CIRCLECI_MCP_URL },
        }
    }))
    .unwrap_or_default()
}

/// `text` as one word of a POSIX shell: in single quotes, a quote in it closed, escaped and opened again.
pub(crate) fn sh_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// The launch script. Only the three paths the app decided and the fixed flags are in it; what the app adds at the start (`--plugin-dir`) comes as arguments of the script, `"$@"`.
/// `--tools ''` takes the built-in tools off, so that a text in a mail or a message cannot make Claude Code run a command; `--permission-mode manual` asks the owner for every tool that writes (the `defaultMode` of the user settings does not decide it);
/// `--setting-sources user` does not read the `.claude/settings*.json` of the shared folder, where an "always allow" would stay for every pane; `--strict-mcp-config` leaves the MCP servers of any other file out.
fn launch_script(claude: &Path, mcp_config: &Path, builtin_tools: bool) -> String {
    let tools = if builtin_tools { "" } else { " --tools ''" };
    format!(
        "#!/bin/sh\n\
         # Written by tsunagiai (A-36) at each start of a Claude Code pane; a change here is lost.\n\
         PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
         exec {claude}{tools} --permission-mode manual --setting-sources user --strict-mcp-config --mcp-config {config} \"$@\"\n",
        claude = sh_quote(&claude.to_string_lossy()),
        config = sh_quote(&mcp_config.to_string_lossy()),
    )
}

/// The launch script of a pane in the `auto` permission mode (#1074): the same shape as `launch_script` without the built-in tools, with `--permission-mode auto`, and the MCP config that offers the calendar tools only.
fn auto_launch_script(claude: &Path, mcp_config: &Path) -> String {
    format!(
        "#!/bin/sh\n\
         # Written by tsunagiai (A-36) at each start of a Claude Code pane; a change here is lost.\n\
         PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
         exec {claude} --tools '' --permission-mode auto --setting-sources user --strict-mcp-config --mcp-config {config} \"$@\"\n",
        claude = sh_quote(&claude.to_string_lossy()),
        config = sh_quote(&mcp_config.to_string_lossy()),
    )
}

/// The launch script of a plugin pane in the `auto` permission mode (A-51, #1643): keeps Claude Code's own tools, runs with `--permission-mode auto`, and uses the empty MCP config (`mcp-none.json`) so MCP tools are disabled (matching Antigravity).
fn plugin_auto_launch_script(claude: &Path, mcp_config: &Path) -> String {
    format!(
        "#!/bin/sh\n\
         # Written by tsunagiai (A-36) at each start of a Claude Code pane; a change here is lost.\n\
         PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
         exec {claude} --permission-mode auto --setting-sources user --strict-mcp-config --mcp-config {config} \"$@\"\n",
        claude = sh_quote(&claude.to_string_lossy()),
        config = sh_quote(&mcp_config.to_string_lossy()),
    )
}

/// What a start may ask for: `auto` runs tools with no question, so it is never given Claude Code's own tools on non-plugin panes (Bash would run unasked).
/// On a plugin pane (`plugin:{folder}/{n}`, A-51 #1643), `Auto` with `builtin_tools: true` is allowed.
fn check_permission_mode(
    builtin_tools: bool,
    mode: ClaudeCodePermissionMode,
    plugin: bool,
) -> Result<(), String> {
    let allowed = matches!(
        (mode, builtin_tools, plugin),
        (ClaudeCodePermissionMode::Manual, _, _)
            | (ClaudeCodePermissionMode::Auto, false, _)
            | (ClaudeCodePermissionMode::Auto, true, true)
    );
    if !allowed {
        return Err("auto mode のペインでは、Claude Code 自身のツールは使えません".to_owned());
    }
    Ok(())
}

/// Antigravity (`agy`) may only be launched on a plugin pane (A-51, #1643).
fn check_agent(agent: ClaudeCodeAgent, plugin: bool) -> Result<(), String> {
    if agent == ClaudeCodeAgent::Agy && !plugin {
        return Err("Antigravity はプラグインのペインでのみ起動できます".to_owned());
    }
    Ok(())
}

/// The launch script of the orchestrator (A-37): the same shape, with Claude Code's own tools (no `--tools ''`), named by its formation (`-n {name}`), in the `auto` permission mode, at the effort `high` (#911), given the folder of the owner's plugins (`--plugin-dir`, A-41), and reading the project settings of its folder too.
/// Only the paths that the app decided (the MCP config, `plugins` and, for a formation with a profile, `config_dir`, the folder of that profile, which the script exports as `CLAUDE_CONFIG_DIR` before it runs Claude Code; none adds nothing) and the name (`name` has passed `check_name`) and the fixed flags are in it.
fn formation_script(
    claude: &Path,
    mcp_config: &Path,
    name: &str,
    plugins: &Path,
    config_dir: Option<&Path>,
) -> String {
    let config_dir = config_dir.map_or_else(String::new, |dir| {
        format!(
            "export CLAUDE_CONFIG_DIR={}\n",
            sh_quote(&dir.to_string_lossy())
        )
    });
    format!(
        "#!/bin/sh\n\
         # Written by tsunagiai (A-37) at each start of the orchestrator; a change here is lost.\n\
         PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
         {config_dir}\
         exec {claude} -n {name} --permission-mode auto --effort high --plugin-dir {plugins} --setting-sources user,project --strict-mcp-config --mcp-config {config} \"$@\"\n",
        claude = sh_quote(&claude.to_string_lossy()),
        name = sh_quote(name),
        plugins = sh_quote(&plugins.to_string_lossy()),
        config = sh_quote(&mcp_config.to_string_lossy()),
    )
}

/// The `CLAUDE.md` of the orchestrator named `name`: its own name is the one the children's first instructions call it by.
fn formation_claude_md(name: &str) -> String {
    FORMATION_CLAUDE_MD.replace(FORMATION_NAME_MARK, name)
}

/// A workspace pane target parsed from a pane id (`plugin:{folder}/{n}` for A-51 or `skill:{folder}/{n}` for A-32).
#[derive(Clone, Debug, PartialEq)]
enum WorkspaceTarget {
    Plugin(String),
    Skill(String),
}

/// Parses `{folder}/{n}` after `prefix`, refusing a missing folder or non-digit `n`.
fn parse_workspace_rest<'a>(rest: &'a str, err: &str) -> Result<&'a str, String> {
    match rest.rsplit_once('/') {
        Some((folder, n))
            if !folder.is_empty() && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) =>
        {
            Ok(folder)
        }
        _ => Err(err.to_owned()),
    }
}

/// The workspace target (plugin or skill folder) named by `id`: `plugin:{folder}/{n}` (A-51) or `skill:{folder}/{n}` (A-32), none for any other pane. An id with either prefix that has no folder or no number is refused, so it never runs as a pane of another folder.
fn workspace_of(id: &str) -> Result<Option<WorkspaceTarget>, String> {
    if let Some(rest) = id.strip_prefix(PLUGIN_ID_PREFIX) {
        return parse_workspace_rest(rest, "プラグインのペインの名前が正しくありません")
            .map(|folder| Some(WorkspaceTarget::Plugin(folder.to_owned())));
    }
    if let Some(rest) = id.strip_prefix(SKILL_ID_PREFIX) {
        return parse_workspace_rest(rest, "スキルのペインの名前が正しくありません")
            .map(|folder| Some(WorkspaceTarget::Skill(folder.to_owned())));
    }
    Ok(None)
}

#[cfg(test)]
fn plugin_of(id: &str) -> Result<Option<&str>, String> {
    let Some(rest) = id.strip_prefix(PLUGIN_ID_PREFIX) else {
        return Ok(None);
    };
    parse_workspace_rest(rest, "プラグインのペインの名前が正しくありません").map(Some)
}

/// A pane of a plugin runs Claude Code with its own tools, in the `manual` mode (A-51): without them it would have nothing to work on the plugin's files with. The `auto` modes are refused with the tools already (`check_permission_mode`).
fn check_plugin_pane(plugin: bool, builtin_tools: bool) -> Result<(), String> {
    if plugin && !builtin_tools {
        return Err("プラグインのペインでは、Claude Code 自身のツールを使います".to_owned());
    }
    Ok(())
}

/// The arguments of `/bin/sh`: the script, then `--plugin-dir {folder}` when the pane has a skill, then the first instruction `prompt`. A pane's is given as `--append-system-prompt {prompt}` (A-36, #1293): it is the system prompt, so it is not shown in the terminal as a first message that Claude answers (measured: a value that starts with `-` stays the one value of the flag, also after `--mcp-config`). The orchestrator's (`formation`, A-37, started by `formation_start`) is a work to start, so it stays the one positional argument of `claude [prompt]`, after a `--`: the script ends with `--mcp-config`, which takes several values, and would take the prompt for one of them (measured: `claude --mcp-config a.json "x"` reads `x` as a config file), and the `--` also keeps a prompt from being read as an option. The shell is not asked to read the prompt: it is one element of the list, and the script passes it on as `"$@"`.
fn launch_args(
    script: &Path,
    plugin_dir: Option<&Path>,
    prompt: Option<String>,
    formation: bool,
) -> Vec<String> {
    let mut args = vec![script.to_string_lossy().into_owned()];
    if let Some(dir) = plugin_dir {
        args.push("--plugin-dir".to_owned());
        args.push(dir.to_string_lossy().into_owned());
    }
    if let Some(prompt) = prompt {
        args.push(if formation {
            "--".to_owned()
        } else {
            "--append-system-prompt".to_owned()
        });
        args.push(prompt);
    }
    args
}

/// `tsunagiai-mcp` next to the executable `exe`: in the app bundle it is `Contents/MacOS/tsunagiai-mcp`.
fn mcp_binary(exe: &Path) -> PathBuf {
    let name = if cfg!(windows) {
        format!("{MCP_BINARY}.exe")
    } else {
        MCP_BINARY.to_owned()
    };
    exe.with_file_name(name)
}

/// `tsunagiai-mcp` for `exe`, or why there is none (a development build has it only after `cargo build --bin tsunagiai-mcp`).
pub(crate) fn checked_mcp_binary(exe: &Path) -> Result<PathBuf, String> {
    let path = mcp_binary(exe);
    if path.is_file() {
        return Ok(path);
    }
    Err(format!(
        "{MCP_BINARY} が見つかりません（{}）。開発ビルドでは cargo build --bin {MCP_BINARY} で作ってください",
        path.display()
    ))
}

/// Where `claude` is: the first of `candidates` that is a file, a name with no folder searched in `path_dirs`.
fn find_claude(
    candidates: &[PathBuf],
    path_dirs: &[PathBuf],
    is_file: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    candidates.iter().find_map(|candidate| {
        if candidate.components().count() > 1 {
            return is_file(candidate).then(|| candidate.clone());
        }
        path_dirs
            .iter()
            .map(|dir| dir.join(candidate))
            .find(|path| is_file(path))
    })
}

/// The folders `claude` is searched in: the app's own PATH (a GUI app has a short one), then the two folders a package manager puts it in.
fn search_dirs() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .chain(["/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from))
        .collect()
}

pub(crate) fn claude_path() -> Result<PathBuf, String> {
    find_claude(
        &crate::claude::locations(dirs::home_dir(), cfg!(windows)),
        &search_dirs(),
        Path::is_file,
    )
    .ok_or_else(|| "Claude Code が見つかりません。入れてから、もう一度試してください".to_owned())
}

/// Where `agy` (Antigravity CLI) is looked for, matching `claude::locations`: `~/.local/bin/agy` first, then `PATH`, `/usr/local/bin` and `/opt/homebrew/bin`.
fn agy_locations(home: Option<PathBuf>, windows: bool) -> Vec<PathBuf> {
    let file = if windows { "agy.exe" } else { "agy" };
    home.map(|h| h.join(".local").join("bin").join(file))
        .into_iter()
        .chain([PathBuf::from(file)])
        .collect()
}

fn agy_path() -> Result<PathBuf, String> {
    find_claude(
        &agy_locations(dirs::home_dir(), cfg!(windows)),
        &search_dirs(),
        Path::is_file,
    )
    .ok_or_else(|| "Antigravity が見つかりません。入れてから、もう一度試してください".to_owned())
}

/// Builds the PTY spec for Antigravity (`agy --mode auto`) in a plugin folder: no Claude-only flags, no `claude_auth` env changes.
fn agy_spec(agy: &Path, plugin_dir: PathBuf, (cols, rows): (u16, u16)) -> Spec {
    Spec {
        program: agy.to_string_lossy().into_owned(),
        args: vec!["--mode".to_owned(), "auto".to_owned()],
        cwd: plugin_dir,
        env: Vec::new(),
        cols,
        rows,
        agent: ClaudeCodeAgent::Agy,
    }
}

/// Two panes may start together and write the same files: one at a time (the files are replaced whole, with the same text for the same choice).
static FILES: Mutex<()> = Mutex::new(());

/// Writes `mcp.json` and the launch script in `claude-code/` of `config` and answers the script's path.
/// In the `auto` mode with `builtin_tools` (plugin panes only, checked by `check_permission_mode`) it writes the empty `mcp-none.json` (`{"mcpServers":{}}`) and `start-plugin-auto.sh`.
/// In the `auto` mode without `builtin_tools` it writes `mcp-calendar.json` (`--calendar`) and `start-auto.sh`.
fn write_files(
    config: &Path,
    claude: &Path,
    mcp: &Path,
    builtin_tools: bool,
    mode: ClaudeCodePermissionMode,
) -> Result<PathBuf, String> {
    let dir = claude_code_dir(config);
    let _writing = FILES.lock().unwrap_or_else(|e| e.into_inner());
    if mode == ClaudeCodePermissionMode::Auto && builtin_tools {
        crate::accounts::write_atomic(&dir, MCP_NONE_FILE, EMPTY_MCP_CONFIG)?;
        crate::accounts::write_atomic(
            &dir,
            SCRIPT_PLUGIN_AUTO_FILE,
            &plugin_auto_launch_script(claude, &dir.join(MCP_NONE_FILE)),
        )?;
        return Ok(dir.join(SCRIPT_PLUGIN_AUTO_FILE));
    }
    if mode == ClaudeCodePermissionMode::Auto {
        crate::accounts::write_atomic(
            &dir,
            MCP_CALENDAR_FILE,
            &mcp_config(mcp, &[CALENDAR_MCP_ARG]),
        )?;
        crate::accounts::write_atomic(
            &dir,
            SCRIPT_AUTO_FILE,
            &auto_launch_script(claude, &dir.join(MCP_CALENDAR_FILE)),
        )?;
        return Ok(dir.join(SCRIPT_AUTO_FILE));
    }
    let script = if builtin_tools {
        SCRIPT_WITH_TOOLS_FILE
    } else {
        SCRIPT_FILE
    };
    crate::accounts::write_atomic(&dir, MCP_FILE, &mcp_config(mcp, &[]))?;
    crate::accounts::write_atomic(
        &dir,
        script,
        &launch_script(claude, &dir.join(MCP_FILE), builtin_tools),
    )?;
    Ok(dir.join(script))
}

/// Writes `CLAUDE.md`, `mcp.json`, the launch script (which gives the leader the folder of the owner's plugins, `plugins`, made when it is missing, A-41) and `.claude/settings.json` (the rule that denies editing `plugins` and the CircleCI MCP write tools, #1755) in `formations/{name}/` of `config`, removes the skill `.claude/skills/feature-dev/` that an older version wrote, and answers the script's path. The other files of the folder stay. `mcp.json` names `tsunagiai` (`--formation {name}`, so that the tools of `tsunagiai-mcp` read and write the record of that formation only) and CircleCI's hosted HTTP MCP server (`circleci`, #1755).
/// The orchestrator reads the project settings of its folder (`--setting-sources user,project`: the `.claude/settings.json` of its working folder, which is this folder), and it can write there in auto mode: the settings are made again at each start, so a permission or a hook it added does not stay for the next one. They hold the rule `Edit(//{plugins}/**)` of `permissions.deny` (`plugins::edit_deny_rule`), so that the leader, which loads `plugins` with `--plugin-dir`, cannot put a hook or an MCP server there that every later start would run, together with the CircleCI MCP state-changing tools (`CIRCLECI_DENY_TOOLS`, #1755).
fn write_formation_files(
    config: &Path,
    name: &str,
    claude: &Path,
    mcp: &Path,
    plugins: &Path,
    config_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    crate::formation::check_name(name)?;
    crate::formation::migrate_legacy(config)?;
    crate::plugins::ensure_dir(plugins.to_path_buf())?;
    let dir = crate::formation::dir(config, name);
    let _writing = FILES.lock().unwrap_or_else(|e| e.into_inner());
    crate::accounts::write_atomic(&dir, FORMATION_CLAUDE_MD_FILE, &formation_claude_md(name))?;
    crate::accounts::write_atomic(&dir, MCP_FILE, &formation_mcp_config(mcp, name))?;
    crate::accounts::write_atomic(
        &dir,
        SCRIPT_FILE,
        &formation_script(claude, &dir.join(MCP_FILE), name, plugins, config_dir),
    )?;
    write_leader_settings(&dir.join(".claude"), plugins)?;
    remove_old_leader_skill(&dir.join(".claude"))?;
    Ok(dir.join(SCRIPT_FILE))
}

/// What `tsunagiai-mcp --formation-start {name}` runs in place of itself (A-37): the launch script of the orchestrator under `/bin/sh`, in the folder of its formation.
#[derive(Debug, PartialEq)]
pub struct FormationStart {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

/// The start of the orchestrator on this machine, for `tsunagiai-mcp` at `mcp` (the running one), in a terminal of this machine's Orca (A-37, #1579): the files written (`write_formation_files`), and the command that runs the script. `claude` is found as the panes find it. `projects` are the repositories of its formation, all of this machine (`local`): they are its first instruction, passed as `claude [prompt]`, so nothing has to be typed into the terminal (a typed text would wait behind Claude Code's question whether to trust the folder, which the owner answers on the screen, and which nothing here answers). With no project there is no instruction. A name that `first_prompt` refuses is an error before any file is written.
/// `profile` (A-37) is the Claude Code profile of the formation: its folder is `~/.config/claude/profiles/{profile}` under this machine's home, which must be there (`formation::profile_folder`, checked before any file is written), the launch script exports it as `CLAUDE_CONFIG_DIR`, and this machine's `formation.json` records the profile (none removes it).
/// `add_dirs` (`formation::local_add_dirs`, #1734) are the folders of those repositories and the worktrees that the formation already has on this machine: each is given to Claude Code as `--add-dir {folder}`, so the orchestrator may read and write there. They are arguments of the script like `--plugin-dir`, never words of a shell, and one that `formation::check_add_dir` refuses is an error before any file is written.
pub fn formation_start(
    config: &Path,
    name: &str,
    projects: &[String],
    add_dirs: &[String],
    profile: Option<&str>,
    mcp: &Path,
) -> Result<FormationStart, String> {
    formation_start_with(
        config,
        name,
        projects,
        add_dirs,
        profile,
        &dirs::home_dir().ok_or("ホームフォルダが分かりません")?,
        &claude_path()?,
        mcp,
        &crate::plugins::plugins_dir()?,
    )
}

#[allow(clippy::too_many_arguments)]
fn formation_start_with(
    config: &Path,
    name: &str,
    projects: &[String],
    add_dirs: &[String],
    profile: Option<&str>,
    home: &Path,
    claude: &Path,
    mcp: &Path,
    plugins: &Path,
) -> Result<FormationStart, String> {
    let prompt = crate::formation::local_first_prompt(projects)?;
    add_dirs
        .iter()
        .try_for_each(|dir| crate::formation::check_add_dir(dir))?;
    // A profile whose folder is not on this machine stops the start before any file is written.
    let config_dir = profile
        .map(|profile| crate::formation::profile_folder(home, profile))
        .transpose()?;
    let script = write_formation_files(config, name, claude, mcp, plugins, config_dir.as_deref())?;
    crate::formation::set_profile(config, name, profile)?;
    let mut args = launch_args(&script, None, prompt, true);
    // After the script and before the `--` of the prompt: `--add-dir` takes several values, so each folder has its own flag.
    args.splice(
        1..1,
        add_dirs
            .iter()
            .flat_map(|dir| ["--add-dir".to_owned(), dir.clone()]),
    );
    Ok(FormationStart {
        program: "/bin/sh".to_owned(),
        args,
        cwd: crate::formation::dir(config, name),
    })
}

/// Removes `path` when it is a link, so that a write there does not follow it. The orchestrator can write in its folder, so a link it placed is what this meets.
fn drop_link(path: &Path) -> Result<(), String> {
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        std::fs::remove_file(path).map_err(|e| format!("{} を外せません: {e}", path.display()))?;
    }
    Ok(())
}

/// Writes the leader's `settings.json` in `claude_dir`: the deny rule for editing `plugins` and the CircleCI MCP tools that change state (#1755). The orchestrator can write in its folder, so a link it placed there (the folder, the file or its temporary file) is removed first, and what it leads to is not written.
fn write_leader_settings(claude_dir: &Path, plugins: &Path) -> Result<(), String> {
    let mut deny = Vec::with_capacity(1 + CIRCLECI_DENY_TOOLS.len());
    deny.push(crate::plugins::edit_deny_rule(plugins)?);
    deny.extend(CIRCLECI_DENY_TOOLS.iter().map(|&tool| tool.to_owned()));
    let settings = serde_json::to_string_pretty(&serde_json::json!({
        "permissions": {"deny": deny}
    }))
    .map_err(|e| e.to_string())?;
    drop_link(claude_dir)?;
    std::fs::create_dir_all(claude_dir)
        .map_err(|e| format!("{} を作れません: {e}", claude_dir.display()))?;
    drop_link(&claude_dir.join("settings.json.tmp"))?;
    drop_link(&claude_dir.join("settings.json"))?;
    crate::accounts::write_atomic(claude_dir, "settings.json", &settings)
}

/// Removes `skills/feature-dev/` of `claude_dir`, which an older version wrote as the leader's skill (A-41); the other skills stay, and a link is removed and never followed. A link in the place of `skills/` is removed first, as for the settings, so that what it leads to is not touched.
fn remove_old_leader_skill(claude_dir: &Path) -> Result<(), String> {
    let skills = claude_dir.join("skills");
    drop_link(&skills)?;
    crate::formation_assets::remove_old(&skills.join(LEADER_SKILL_FOLDER))
}

// ---- the pseudo terminal ----

/// What to run in a pseudo terminal, and the size it starts with.
struct Spec {
    program: String,
    args: Vec<String>,
    cwd: PathBuf,
    env: Vec<EnvChange>,
    cols: u16,
    rows: u16,
    agent: ClaudeCodeAgent,
}

type Sink = Box<dyn FnMut(ClaudeCodeEvent) -> bool + Send>;

/// The text of `bytes` after what is held from before: a character cut at the end waits in `pending` for the next read, a byte that is not UTF-8 becomes U+FFFD.
fn take_text(pending: &mut Vec<u8>, bytes: &[u8]) -> String {
    pending.extend_from_slice(bytes);
    let mut text = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(all) => {
                text.push_str(all);
                pending.clear();
                return text;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&pending[..valid]));
                match e.error_len() {
                    Some(bad) => {
                        text.push('\u{FFFD}');
                        pending.drain(..valid + bad);
                    }
                    None => {
                        pending.drain(..valid);
                        return text;
                    }
                }
            }
        }
    }
}

/// The end of the process as the pane gets it: the words, and whether it was an exit with the code 0 (a failed read of the status, an exit code and a signal are not).
fn ended_event(
    status: std::io::Result<portable_pty::ExitStatus>,
    agent: ClaudeCodeAgent,
) -> ClaudeCodeEvent {
    let clean = matches!(&status, Ok(status) if status.success());
    ClaudeCodeEvent::Ended {
        message: ended_text(status, agent),
        clean,
    }
}

/// How the process ended, for the pane.
fn ended_text(status: std::io::Result<portable_pty::ExitStatus>, agent: ClaudeCodeAgent) -> String {
    let name = agent.label();
    match status {
        Ok(status) if status.success() => format!("{name} が終わりました"),
        Ok(status) => match status.signal() {
            Some(signal) => format!("{name} が終わりました（{signal}）"),
            None => format!("{name} が終わりました（終了コード {}）", status.exit_code()),
        },
        Err(e) => format!("{name} の終わり方を読めません: {e}"),
    }
}

#[cfg(unix)]
fn signal_group(pgid: i32, signal: i32) {
    // SAFETY: `kill` with a negative pid only sends a signal to a group; it touches no memory of ours.
    unsafe {
        libc::kill(-pgid, signal);
    }
}

#[cfg(not(unix))]
fn signal_group(_pgid: i32, _signal: i32) {}

#[cfg(unix)]
const TERM: i32 = libc::SIGTERM;
#[cfg(unix)]
const KILL: i32 = libc::SIGKILL;
#[cfg(not(unix))]
const TERM: i32 = 15;
#[cfg(not(unix))]
const KILL: i32 = 9;

/// Ends the process groups: SIGTERM to each, then SIGKILL to each that has not ended after `grace` (a group also holds what the process started, which a process that ended by itself does not take with it).
/// `ended` is set once the leader has been waited for. A pgid is not used again while a process of the group is there, and the signal is sent only after this has sent SIGTERM to the same group.
fn stop_groups(groups: &[(i32, Arc<AtomicBool>)], grace: Duration) {
    let groups: Vec<_> = groups.iter().filter(|(pgid, _)| *pgid > 0).collect();
    for (pgid, _) in &groups {
        signal_group(*pgid, TERM);
    }
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline && !groups.iter().all(|(_, ended)| ended.load(Ordering::SeqCst))
    {
        std::thread::sleep(POLL);
    }
    for (pgid, _) in &groups {
        signal_group(*pgid, KILL);
    }
}

/// `stop_groups` for one group on a thread of its own, so that a close does not wait for the grace.
fn stop_later(pgid: i32, ended: Arc<AtomicBool>) {
    std::thread::spawn(move || stop_groups(&[(pgid, ended)], GRACE));
}

/// A pane's process. Dropping it closes the terminal; the plugin folder of the pane's skill goes with it.
struct Session {
    seq: u64,
    master: Box<dyn MasterPty + Send>,
    input: mpsc::Sender<String>,
    pgid: i32,
    ended: Arc<AtomicBool>,
    _plugin: Option<CallPlugin>,
}

/// What reads the terminal until the process ends.
struct Reader {
    reader: Box<dyn Read + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    sink: Sink,
    pgid: i32,
    ended: Arc<AtomicBool>,
    agent: ClaudeCodeAgent,
}

#[cfg(unix)]
struct DaemonAttach {
    launch: u64,
    attach_seq: u64,
    stream: std::os::unix::net::UnixStream,
}

#[derive(Default)]
struct Inner {
    sessions: Mutex<HashMap<String, Session>>,
    seq: AtomicU64,
    #[cfg(unix)]
    daemon_attaches: Mutex<HashMap<String, DaemonAttach>>,
    #[cfg(unix)]
    daemon_spawn: Mutex<()>,
}

impl Inner {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Forgets the session `seq` of `id` once its process has ended (a newer session of the same id stays).
    fn forget(&self, id: &str, seq: u64) {
        let mut sessions = self.lock();
        if sessions.get(id).is_some_and(|s| s.seq == seq) {
            sessions.remove(id);
        }
    }

    #[cfg(unix)]
    fn lock_attaches(&self) -> std::sync::MutexGuard<'_, HashMap<String, DaemonAttach>> {
        self.daemon_attaches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(unix)]
    fn forget_attach(&self, id: &str, attach_seq: u64) {
        let mut attaches = self.lock_attaches();
        if attaches.get(id).is_some_and(|a| a.attach_seq == attach_seq) {
            attaches.remove(id);
        }
    }
}

impl Reader {
    /// Gives what the terminal prints to the sink until the end of the output, then waits for the process and tells the sink how it ended.
    /// A sink that takes no more (the screen is gone) ends the group.
    fn run(mut self, inner: &Inner, id: &str, seq: u64) {
        let mut buffer = vec![0u8; READ_BUFFER];
        let mut pending = Vec::new();
        let mut taken = true;
        loop {
            match self.reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = take_text(&mut pending, &buffer[..n]);
                    if !data.is_empty() && !(self.sink)(ClaudeCodeEvent::Output { data }) {
                        taken = false;
                        break;
                    }
                }
            }
        }
        if !taken {
            stop_later(self.pgid, self.ended.clone());
        } else if !pending.is_empty() {
            let data = String::from_utf8_lossy(&pending).into_owned();
            taken = (self.sink)(ClaudeCodeEvent::Output { data });
        }
        let status = self.child.wait();
        self.ended.store(true, Ordering::SeqCst);
        if taken {
            (self.sink)(ended_event(status, self.agent));
        }
        inner.forget(id, seq);
    }
}

/// Whether a variable of the environment makes a Claude Code of ours take its pane for Orca's: Orca's own (`ORCA_*`, which its state hooks read) and those of its orchestration (`CLAUDE_CODE_MESSAGING_*`).
/// They are in the environment when `tauri dev` runs in a terminal of Orca.
fn is_orca_env(name: &str) -> bool {
    name.starts_with("ORCA_") || name.starts_with("CLAUDE_CODE_MESSAGING_")
}

/// Takes the variables of Orca out of what `command` inherits.
fn remove_orca_env(command: &mut CommandBuilder) {
    let names: Vec<String> = command
        .iter_full_env_as_str()
        .map(|(name, _)| name)
        .filter(|name| is_orca_env(name))
        .map(str::to_owned)
        .collect();
    for name in names {
        command.env_remove(name);
    }
}

/// The locale a child gets when the app has none (A-36). An app started from Finder or the Dock has no `LANG`, and without one macOS `pbcopy` (which Claude Code runs on a selection) leaves the clipboard empty for text that is not ASCII.
const DEFAULT_LANG: &str = "en_US.UTF-8";

/// `LANG=en_US.UTF-8` when none of `LC_ALL`, `LC_CTYPE` and `LANG` of the app's environment has a value, else nothing, so a locale that is there is never changed. An empty value is no value, and a value that is not UTF-8 is one.
fn default_locale_env(
    lc_all: Option<std::ffi::OsString>,
    lc_ctype: Option<std::ffi::OsString>,
    lang: Option<std::ffi::OsString>,
) -> Option<EnvChange> {
    let has_value =
        |value: &Option<std::ffi::OsString>| value.as_ref().is_some_and(|v| !v.is_empty());
    if has_value(&lc_all) || has_value(&lc_ctype) || has_value(&lang) {
        None
    } else {
        Some(EnvChange::Set("LANG", DEFAULT_LANG.to_owned()))
    }
}

/// `default_locale_env` for the environment of this app.
fn app_default_locale_env() -> Option<EnvChange> {
    default_locale_env(
        std::env::var_os("LC_ALL"),
        std::env::var_os("LC_CTYPE"),
        std::env::var_os("LANG"),
    )
}

/// The command of a local pane's child: `TERM` and `COLORTERM`, then `locale` (the default of `default_locale_env`), then the changes of `spec`, which win over the locale.
fn child_command(spec: &Spec, locale: Option<EnvChange>) -> CommandBuilder {
    let mut command = CommandBuilder::new(&spec.program);
    command.args(&spec.args);
    command.cwd(&spec.cwd);
    remove_orca_env(&mut command);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    for change in locale.iter().chain(&spec.env) {
        match change {
            EnvChange::Set(name, value) => command.env(name, value),
            EnvChange::Remove(name) => command.env_remove(name),
        }
    }
    command
}

/// The request that starts a pane's child in the PTY daemon. The default locale is the first of `env`, and is left out when `spec` takes that variable out, so the changes of `spec` win over it as they do in `child_command`.
fn daemon_start_request(id: &str, spec: &Spec, locale: Option<EnvChange>) -> pty_daemon::Request {
    let mut env = Vec::new();
    let mut remove_env = Vec::new();
    if let Some(EnvChange::Set(name, value)) = locale {
        let removed = spec
            .env
            .iter()
            .any(|change| matches!(change, EnvChange::Remove(removed) if *removed == name));
        if !removed {
            env.push((name.to_owned(), value));
        }
    }
    for change in &spec.env {
        match change {
            EnvChange::Set(name, value) => env.push(((*name).to_owned(), value.clone())),
            EnvChange::Remove(name) => remove_env.push((*name).to_owned()),
        }
    }
    pty_daemon::Request::Start {
        id: id.to_owned(),
        agent: spec.agent.as_str().to_owned(),
        program: spec.program.clone(),
        args: spec.args.clone(),
        cwd: spec.cwd.to_string_lossy().into_owned(),
        env,
        remove_env,
        remove_orca_env: true,
        rows: spec.rows,
        cols: spec.cols,
    }
}

/// Opens the pseudo terminal and starts the process in it.
fn open(
    spec: &Spec,
    seq: u64,
    plugin: Option<CallPlugin>,
    sink: Sink,
) -> Result<(Session, Reader), String> {
    let size = PtySize {
        rows: spec.rows,
        cols: spec.cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| format!("疑似端末を開けません: {e}"))?;
    let command = child_command(spec, app_default_locale_env());
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| format!("{} を起動できません: {e}", spec.agent.label()))?;
    // Only the child holds the slave now, so the end of the child is the end of the output.
    drop(pair.slave);
    let pgid = child
        .process_id()
        .and_then(|pid| i32::try_from(pid).ok())
        .unwrap_or(0);
    let ended = Arc::new(AtomicBool::new(false));
    let opened = pair
        .master
        .try_clone_reader()
        .and_then(|reader| pair.master.take_writer().map(|writer| (reader, writer)));
    let (reader, mut writer) = match opened {
        Ok(opened) => opened,
        Err(e) => {
            stop_later(pgid, ended.clone());
            return Err(format!("疑似端末を読めません: {e}"));
        }
    };
    let (input, typed) = mpsc::channel::<String>();
    // The keys go through a thread of their own, so a full terminal never holds up a command.
    std::thread::spawn(move || {
        for text in typed {
            if writer
                .write_all(text.as_bytes())
                .and_then(|()| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
    let session = Session {
        seq,
        master: pair.master,
        input,
        pgid,
        ended: ended.clone(),
        _plugin: plugin,
    };
    let reader = Reader {
        reader,
        child,
        sink,
        pgid,
        ended,
        agent: spec.agent,
    };
    Ok((session, reader))
}

/// The sessions of the panes, by the id the screen gave each.
#[derive(Default, Clone)]
pub struct ClaudeCode {
    inner: Arc<Inner>,
}

impl ClaudeCode {
    /// Starts the process of `spec` for `id` (one that `id` had is ended first); its output and its end go to `sink`. The answer is the number of this start, which only a close of the same number ends.
    fn start(
        &self,
        id: &str,
        spec: &Spec,
        plugin: Option<CallPlugin>,
        sink: Sink,
    ) -> Result<u64, String> {
        let seq = self.inner.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let (session, reader) = open(spec, seq, plugin, sink)?;
        // The session is held before the reader can see the process end, so its end finds it.
        let old = self.inner.lock().insert(id.to_owned(), session);
        if let Some(old) = old {
            stop_later(old.pgid, old.ended.clone());
        }
        let inner = self.inner.clone();
        let id = id.to_owned();
        std::thread::spawn(move || reader.run(&inner, &id, seq));
        Ok(seq)
    }

    /// Types `text` into the terminal of `id`; nothing happens when it has ended.
    fn input(&self, id: &str, text: String) {
        if let Some(session) = self.inner.lock().get(id) {
            let _ = session.input.send(text);
        }
    }

    /// Gives the terminal of `id` a new size; nothing happens when it has ended.
    fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.inner.lock();
        let Some(session) = sessions.get(id) else {
            return Ok(());
        };
        session
            .master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("疑似端末の大きさを変えられません: {e}"))
    }

    /// Ends the process group of `id` started as `launch` (pane closed). A close that comes late, after the pane started `id` again, finds another number and ends nothing.
    fn close(&self, id: &str, launch: u64) {
        let session = {
            let mut sessions = self.inner.lock();
            if sessions.get(id).is_some_and(|s| s.seq == launch) {
                sessions.remove(id)
            } else {
                None
            }
        };
        if let Some(session) = session {
            stop_later(session.pgid, session.ended.clone());
        }
    }

    /// Ends every local temporary process group and waits for them (the app ends).
    /// Persistent workspace PTYs held by the local PTY daemon are only detached (not closed), so they survive app restarts (#1785).
    pub fn close_all(&self) {
        #[cfg(unix)]
        {
            let attaches: Vec<DaemonAttach> =
                self.inner.lock_attaches().drain().map(|(_, a)| a).collect();
            for attach in attaches {
                let _ = attach.stream.shutdown(std::net::Shutdown::Both);
            }
        }
        let sessions: Vec<Session> = self.inner.lock().drain().map(|(_, s)| s).collect();
        let groups: Vec<_> = sessions.iter().map(|s| (s.pgid, s.ended.clone())).collect();
        stop_groups(&groups, GRACE);
    }
}

// ---- local PTY daemon client (Unix, #1785) ----

#[cfg(unix)]
const DAEMON_CONNECT_POLL: Duration = Duration::from_millis(50);
#[cfg(unix)]
const DAEMON_CONNECT_ATTEMPTS: usize = 100;
#[cfg(unix)]
const DAEMON_RPC_TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(unix)]
fn is_daemon_absent(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
    )
}

#[cfg(unix)]
fn check_daemon_response(resp: &pty_daemon::Response) -> Result<(), String> {
    if resp.version != Some(pty_daemon::PROTOCOL_VERSION) {
        let actual = resp
            .version
            .map_or_else(|| "不明".to_owned(), |v| v.to_string());
        return Err(format!(
            "PTY デーモンのプロトコルバージョンが一致しません（期待: {}, 実際: {actual}）。アプリを再起動してください",
            pty_daemon::PROTOCOL_VERSION
        ));
    }
    if !resp.ok {
        return Err(resp
            .error
            .clone()
            .unwrap_or_else(|| "PTY デーモンでエラーが起きました".to_owned()));
    }
    Ok(())
}

#[cfg(unix)]
fn daemon_write_request(
    stream: &mut std::os::unix::net::UnixStream,
    req: &pty_daemon::Request,
) -> Result<(), String> {
    let mut line = serde_json::to_vec(req).map_err(|e| e.to_string())?;
    line.push(b'\n');
    stream
        .write_all(&line)
        .and_then(|()| stream.flush())
        .map_err(|e| format!("PTY デーモンへ送信できません: {e}"))
}

#[cfg(unix)]
fn daemon_read_response(
    reader: &mut std::io::BufReader<std::os::unix::net::UnixStream>,
) -> Result<pty_daemon::Response, String> {
    use std::io::BufRead;
    let mut line = String::new();
    let n = reader
        .read_line(&mut line)
        .map_err(|e| format!("PTY デーモンからの応答を読めません: {e}"))?;
    if n == 0 {
        return Err("PTY デーモンとの接続が閉じられました".to_owned());
    }
    let resp: pty_daemon::Response = serde_json::from_str(line.trim_end())
        .map_err(|e| format!("PTY デーモンからの応答を解釈できません: {e}"))?;
    check_daemon_response(&resp)?;
    Ok(resp)
}

#[cfg(unix)]
fn daemon_rpc_on(
    mut stream: std::os::unix::net::UnixStream,
    req: &pty_daemon::Request,
) -> Result<pty_daemon::Response, String> {
    let _ = stream.set_read_timeout(Some(DAEMON_RPC_TIMEOUT));
    let _ = stream.set_write_timeout(Some(DAEMON_RPC_TIMEOUT));
    daemon_write_request(&mut stream, req)?;
    let mut reader = std::io::BufReader::new(stream);
    daemon_read_response(&mut reader)
}

#[cfg(unix)]
fn daemon_try_connect(sock: &Path) -> Result<Option<std::os::unix::net::UnixStream>, String> {
    match std::os::unix::net::UnixStream::connect(sock) {
        Ok(stream) => Ok(Some(stream)),
        Err(e) if is_daemon_absent(&e) => Ok(None),
        Err(e) => Err(format!("PTY デーモンに接続できません: {e}")),
    }
}

#[cfg(unix)]
fn is_daemon_session_gone(err: &str) -> bool {
    err == "セッションが見つかりません" || err == "セッションはすでに終了しています"
}

#[cfg(unix)]
fn list_daemon_sessions(sock: &Path) -> Result<Vec<ClaudeCodeSession>, String> {
    let Some(stream) = daemon_try_connect(sock)? else {
        return Ok(Vec::new());
    };
    let resp = daemon_rpc_on(stream, &pty_daemon::Request::List)?;
    let sessions = resp
        .sessions
        .unwrap_or_default()
        .into_iter()
        .filter_map(|info| {
            let is_workspace = workspace_of(&info.id).ok().flatten().is_some();
            if !is_workspace {
                return None;
            }
            let agent = ClaudeCodeAgent::parse(&info.agent)?;
            Some(ClaudeCodeSession {
                id: info.id,
                agent,
                launch: info.launch,
                started_at: info.started_at,
            })
        })
        .collect();
    Ok(sessions)
}

#[cfg(unix)]
impl ClaudeCode {
    fn connect_or_spawn(
        &self,
        sock: &Path,
        spawn: impl FnOnce(&Path) -> Result<(), String>,
        poll: Duration,
        attempts: usize,
    ) -> Result<std::os::unix::net::UnixStream, String> {
        if let Some(stream) = daemon_try_connect(sock)? {
            return Ok(stream);
        }
        let _spawning = self
            .inner
            .daemon_spawn
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(stream) = daemon_try_connect(sock)? {
            return Ok(stream);
        }
        spawn(sock)?;
        for _ in 0..attempts {
            std::thread::sleep(poll);
            if let Some(stream) = daemon_try_connect(sock)? {
                return Ok(stream);
            }
        }
        Err(format!(
            "PTY デーモンに接続できませんでした（{}）",
            sock.display()
        ))
    }

    fn start_daemon(
        &self,
        id: &str,
        spec: &Spec,
        sock: &Path,
        spawn: impl FnOnce(&Path) -> Result<(), String>,
        sink: Sink,
    ) -> Result<u64, String> {
        let stream =
            self.connect_or_spawn(sock, spawn, DAEMON_CONNECT_POLL, DAEMON_CONNECT_ATTEMPTS)?;
        let req = daemon_start_request(id, spec, app_default_locale_env());
        let resp = daemon_rpc_on(stream, &req)?;
        let launch = resp
            .launch
            .ok_or_else(|| "PTY デーモンから起動番号が返りませんでした".to_owned())?;
        self.attach_daemon(id, Some(launch), None, sock, sink)
    }

    fn attach_daemon(
        &self,
        id: &str,
        expected_launch: Option<u64>,
        viewport: Option<(u16, u16)>,
        sock: &Path,
        mut sink: Sink,
    ) -> Result<u64, String> {
        let mut stream =
            daemon_try_connect(sock)?.ok_or_else(|| "PTY デーモンが起動していません".to_owned())?;
        let _ = stream.set_read_timeout(Some(DAEMON_RPC_TIMEOUT));
        let _ = stream.set_write_timeout(Some(DAEMON_RPC_TIMEOUT));
        daemon_write_request(
            &mut stream,
            &pty_daemon::Request::Attach {
                id: id.to_owned(),
                launch: expected_launch,
            },
        )?;
        let mut reader = std::io::BufReader::new(stream);
        let resp = daemon_read_response(&mut reader)?;
        let launch = resp
            .launch
            .ok_or_else(|| "PTY デーモンから起動番号が返りませんでした".to_owned())?;
        let snapshot = resp.snapshot.unwrap_or_default();
        let _ = reader.get_ref().set_read_timeout(None);
        let handle_stream = reader
            .get_ref()
            .try_clone()
            .map_err(|e| format!("ソケットを複製できません: {e}"))?;

        let attach_seq = self.inner.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let old = self.inner.lock_attaches().insert(
            id.to_owned(),
            DaemonAttach {
                launch,
                attach_seq,
                stream: handle_stream,
            },
        );
        if let Some(old) = old {
            let _ = old.stream.shutdown(std::net::Shutdown::Both);
        }

        if !snapshot.is_empty() && !sink(ClaudeCodeEvent::Output { data: snapshot }) {
            let removed = {
                let mut attaches = self.inner.lock_attaches();
                if attaches.get(id).is_some_and(|a| a.attach_seq == attach_seq) {
                    attaches.remove(id)
                } else {
                    None
                }
            };
            if let Some(a) = removed {
                let _ = a.stream.shutdown(std::net::Shutdown::Both);
            }
            return Ok(launch);
        }

        let inner = self.inner.clone();
        let id_owned = id.to_owned();
        std::thread::spawn(move || {
            use std::io::BufRead;
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let Ok(ev) =
                            serde_json::from_str::<pty_daemon::StreamEvent>(line.trim_end())
                        else {
                            continue;
                        };
                        match ev {
                            pty_daemon::StreamEvent::Output { data } => {
                                if !sink(ClaudeCodeEvent::Output { data }) {
                                    break;
                                }
                            }
                            pty_daemon::StreamEvent::Ended { clean, message } => {
                                let _ = sink(ClaudeCodeEvent::Ended { clean, message });
                                break;
                            }
                        }
                    }
                }
            }
            inner.forget_attach(&id_owned, attach_seq);
        });

        if let Some((cols, rows)) = viewport {
            self.resize_daemon(id, cols, rows, sock)?;
        }

        Ok(launch)
    }

    fn input_daemon(&self, id: &str, text: String, sock: &Path) -> Result<(), String> {
        let Some(stream) = daemon_try_connect(sock)? else {
            return Ok(());
        };
        match daemon_rpc_on(
            stream,
            &pty_daemon::Request::Input {
                id: id.to_owned(),
                text,
            },
        ) {
            Ok(_) => Ok(()),
            Err(e) if is_daemon_session_gone(&e) => Ok(()),
            Err(e) => Err(e),
        }
    }

    fn resize_daemon(&self, id: &str, cols: u16, rows: u16, sock: &Path) -> Result<(), String> {
        let Some(stream) = daemon_try_connect(sock)? else {
            return Ok(());
        };
        match daemon_rpc_on(
            stream,
            &pty_daemon::Request::Resize {
                id: id.to_owned(),
                rows,
                cols,
            },
        ) {
            Ok(_) => Ok(()),
            Err(e) if is_daemon_session_gone(&e) => Ok(()),
            Err(e) => Err(e),
        }
    }

    fn close_daemon(&self, id: &str, launch: u64, sock: &Path) -> Result<(), String> {
        let removed = {
            let mut attaches = self.inner.lock_attaches();
            if attaches.get(id).is_some_and(|a| a.launch == launch) {
                attaches.remove(id)
            } else {
                None
            }
        };
        if let Some(attach) = removed {
            let _ = attach.stream.shutdown(std::net::Shutdown::Both);
        }
        let Some(stream) = daemon_try_connect(sock)? else {
            return Ok(());
        };
        let _ = daemon_rpc_on(
            stream,
            &pty_daemon::Request::Close {
                id: id.to_owned(),
                launch: Some(launch),
            },
        )?;
        Ok(())
    }
}

// ---- the commands ----

fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.chars().count() > ID_LIMIT || id.chars().any(char::is_control) {
        return Err("Claude Code のペインの名前が正しくありません".to_owned());
    }
    Ok(())
}

/// The limit counts characters, as Orca's input does, not the bytes of UTF-8.
fn check_input(text: &str) -> Result<(), String> {
    if text.chars().count() > INPUT_LIMIT {
        return Err("一度に送れる文字数を超えています".to_owned());
    }
    Ok(())
}

fn check_size(viewport: OrcaViewport) -> Result<(u16, u16), String> {
    let range = 1..=SIZE_LIMIT;
    if range.contains(&viewport.cols) && range.contains(&viewport.rows) {
        return Ok((viewport.cols, viewport.rows));
    }
    Err("ターミナルの大きさが正しくありません".to_owned())
}

/// The first instruction that a screen gives a pane (A-36, #976): none, or the text as `formation::check_prompt` lets it through (1 to 20,000 characters, hidden and control characters taken out, no NUL), the refusal in Japanese.
fn pane_prompt(prompt: Option<String>) -> Result<Option<String>, String> {
    prompt
        .as_deref()
        .map(crate::formation::check_prompt)
        .transpose()
}

/// What a start needs: the files written, the sign-in read, the skill's plugin folder made. `plugin_dir` is the folder of the plugin whose pane it is (A-51), where the pane runs instead of `claude-code/`.
#[allow(clippy::too_many_arguments)]
fn prepare(
    config: &Path,
    exe: &Path,
    plugin_dir: Option<PathBuf>,
    builtin_tools: bool,
    permission_mode: ClaudeCodePermissionMode,
    agent: ClaudeCodeAgent,
    skill: Option<ClaudeCodeSkill>,
    prompt: Option<String>,
    (cols, rows): (u16, u16),
) -> Result<(Spec, Option<CallPlugin>), String> {
    let is_plugin = plugin_dir.is_some();
    check_agent(agent, is_plugin)?;
    if agent == ClaudeCodeAgent::Agy {
        if skill.is_some() || prompt.is_some() {
            return Err("Antigravity のペインではスキルや初期指示は使えません".to_owned());
        }
        let agy = agy_path()?;
        let cwd = plugin_dir
            .ok_or_else(|| "Antigravity はプラグインのペインでのみ起動できます".to_owned())?;
        return Ok((agy_spec(&agy, cwd, (cols, rows)), None));
    }
    check_permission_mode(builtin_tools, permission_mode, is_plugin)?;
    check_plugin_pane(is_plugin, builtin_tools)?;
    if is_plugin && skill.is_some() {
        return Err("プラグイン・スキルのペインではスキル指定は使えません".to_owned());
    }
    let mcp = checked_mcp_binary(exe)?;
    let claude = claude_path()?;
    let connection = claude_auth::load_connection(config)?;
    let plugin = skill
        .map(|s| skills::plugin_for(config, &s.name, s.screen))
        .transpose()?;
    let script = write_files(config, &claude, &mcp, builtin_tools, permission_mode)?;
    let spec = Spec {
        program: "/bin/sh".to_owned(),
        args: launch_args(
            &script,
            plugin.as_ref().map(CallPlugin::path),
            prompt,
            false,
        ),
        cwd: plugin_dir.unwrap_or_else(|| claude_code_dir(config)),
        env: connection.env(),
        cols,
        rows,
        agent,
    };
    Ok((spec, plugin))
}

/// Checks whether `claude` and `agy` are installed on this Mac (A-51, #1643).
#[tauri::command]
pub async fn plugin_agents_available() -> PluginAgents {
    tokio::task::spawn_blocking(|| PluginAgents {
        claude: claude_path().is_ok(),
        agy: agy_path().is_ok(),
    })
    .await
    .unwrap_or(PluginAgents {
        claude: false,
        agy: false,
    })
}

/// How long `agy --version` may take before giving up and reporting no version (A-53, #1701).
const AGY_VERSION_TIMEOUT: Duration = Duration::from_secs(5);
/// Most bytes read from `agy --version` stdout.
const AGY_VERSION_LIMIT: usize = 4096;

/// First trimmed non-empty line of `agy --version` output.
fn parse_agy_version(out: &str) -> Option<String> {
    out.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned)
}

/// Builds `AntigravityStatus` from an optional resolved path and a version reader.
fn build_antigravity_status(
    path: Option<PathBuf>,
    read_version: impl FnOnce(&Path) -> Option<String>,
) -> AntigravityStatus {
    match path {
        Some(p) => {
            let version = read_version(&p);
            AntigravityStatus {
                installed: true,
                path: Some(p.to_string_lossy().into_owned()),
                version,
            }
        }
        None => AntigravityStatus {
            installed: false,
            path: None,
            version: None,
        },
    }
}

fn read_agy_version(agy: &Path) -> Option<String> {
    let program = agy.to_string_lossy();
    let ran = crate::ssh::run_process(
        &program,
        &["--version".to_owned()],
        Vec::new(),
        AGY_VERSION_LIMIT,
        AGY_VERSION_TIMEOUT,
    )
    .ok()?;
    if ran.code != Some(0) {
        return None;
    }
    parse_agy_version(&String::from_utf8_lossy(&ran.stdout))
}

/// Checks whether `agy` (Antigravity CLI) is installed on this Mac and reads its version (A-53, #1701).
#[tauri::command]
pub async fn antigravity_status() -> AntigravityStatus {
    tokio::task::spawn_blocking(|| build_antigravity_status(agy_path().ok(), read_agy_version))
        .await
        .unwrap_or(AntigravityStatus {
            installed: false,
            path: None,
            version: None,
        })
}

/// Starts Claude Code (or Antigravity on a plugin pane, A-51 #1643) in a pseudo terminal for the pane `id` (the pane `plugin:{folder}/{n}` runs in the folder `folder` of the owner's plugins with Claude Code's own tools, A-51): its output and its end go through `channel`. `builtin_tools` leaves Claude Code's own tools on (the screens give it only the tools of `tsunagiai-mcp` otherwise), `permission_mode` is `manual` or `auto` (#1074: for the calendar pane, with the calendar tools only; or for a plugin pane with built-in tools, #1643); `auto` with `builtin_tools` is refused outside plugin panes,
/// `agent` is `claude` (default) or `agy` (plugin panes only), `skill` is a saved skill that it is given, and `prompt` is its first instruction (A-36, #976, #1293: passed as `--append-system-prompt {prompt}`, so it is not shown in the terminal). A failure is the message the pane shows. An `id` that has a process is ended first. The answer is the number of this start, which `claude_code_close` takes with the id.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn claude_code_start(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    viewport: OrcaViewport,
    builtin_tools: bool,
    permission_mode: ClaudeCodePermissionMode,
    agent: Option<ClaudeCodeAgent>,
    skill: Option<ClaudeCodeSkill>,
    prompt: Option<String>,
    channel: Channel<ClaudeCodeEvent>,
) -> Result<u64, String> {
    let agent = agent.unwrap_or_default();
    check_id(&id)?;
    let workspace = workspace_of(&id)?;
    let is_workspace = workspace.is_some();
    check_agent(agent, is_workspace)?;
    let size = check_size(viewport)?;
    let prompt = pane_prompt(prompt)?;
    let config = crate::auth::config_dir(&app)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let sessions = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        let workspace_dir = workspace
            .map(|target| match target {
                WorkspaceTarget::Plugin(folder) => {
                    crate::plugins::plugin_dir(&crate::plugins::plugins_dir()?, &folder)
                }
                WorkspaceTarget::Skill(folder) => {
                    crate::skills::skill_dir(&crate::skills::skills_dir()?, &folder)
                }
            })
            .transpose()?;
        let (spec, plugin) = prepare(
            &config,
            &exe,
            workspace_dir,
            builtin_tools,
            permission_mode,
            agent,
            skill,
            prompt,
            size,
        )?;
        let sink: Sink = Box::new(move |event| channel.send(event).is_ok());
        #[cfg(unix)]
        if is_workspace {
            let sock = pty_daemon::socket_path(&config);
            return sessions.start_daemon(
                &id,
                &spec,
                &sock,
                |_| {
                    let mcp = checked_mcp_binary(&exe)?;
                    let mut child = pty_daemon::spawn_daemon(&mcp, &config)?;
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                    Ok(())
                },
                sink,
            );
        }
        sessions.start(&id, &spec, plugin, sink)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Lists persistent workspace PTY sessions (`plugin:` / `skill:`) currently running in the local PTY daemon (#1785).
/// Does not spawn the daemon if it is not running (returns an empty list).
#[tauri::command]
pub async fn claude_code_list(app: AppHandle) -> Result<Vec<ClaudeCodeSession>, String> {
    #[cfg(unix)]
    {
        let config = crate::auth::config_dir(&app)?;
        let sock = pty_daemon::socket_path(&config);
        tokio::task::spawn_blocking(move || list_daemon_sessions(&sock))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(unix))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// Attaches to a running persistent workspace PTY session (`plugin:` / `skill:`) in the local PTY daemon (#1785).
/// Sends any buffered scrollback as the first `Output` event, then streams live `Output` / `Ended` events, optionally resizing to `viewport`.
#[tauri::command]
pub async fn claude_code_attach(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    viewport: Option<OrcaViewport>,
    channel: Channel<ClaudeCodeEvent>,
) -> Result<u64, String> {
    check_id(&id)?;
    if workspace_of(&id)?.is_none() {
        return Err("再接続できるのはプラグインまたはスキルのペインのみです".to_owned());
    }
    let size = viewport.map(check_size).transpose()?;
    #[cfg(unix)]
    {
        let config = crate::auth::config_dir(&app)?;
        let sock = pty_daemon::socket_path(&config);
        let sessions = sessions.inner().clone();
        tokio::task::spawn_blocking(move || {
            sessions.attach_daemon(
                &id,
                None,
                size,
                &sock,
                Box::new(move |event| channel.send(event).is_ok()),
            )
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(unix))]
    {
        let _ = (app, sessions, size, channel);
        Err("この OS では PTY の再接続を使えません".to_owned())
    }
}

/// Types `text` into the pane `id`, as it is (no Enter is added).
#[tauri::command]
pub async fn claude_code_input(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    text: String,
) -> Result<(), String> {
    check_id(&id)?;
    check_input(&text)?;
    let is_workspace = workspace_of(&id)?.is_some();
    #[cfg(unix)]
    if is_workspace {
        let config = crate::auth::config_dir(&app)?;
        let sock = pty_daemon::socket_path(&config);
        let sessions = sessions.inner().clone();
        return tokio::task::spawn_blocking(move || sessions.input_daemon(&id, text, &sock))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = (app, is_workspace);
    sessions.input(&id, text);
    Ok(())
}

/// The new size of the pane `id` in cells.
#[tauri::command]
pub async fn claude_code_resize(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    viewport: OrcaViewport,
) -> Result<(), String> {
    check_id(&id)?;
    let (cols, rows) = check_size(viewport)?;
    let is_workspace = workspace_of(&id)?.is_some();
    #[cfg(unix)]
    if is_workspace {
        let config = crate::auth::config_dir(&app)?;
        let sock = pty_daemon::socket_path(&config);
        let sessions = sessions.inner().clone();
        return tokio::task::spawn_blocking(move || sessions.resize_daemon(&id, cols, rows, &sock))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = (app, is_workspace);
    sessions.resize(&id, cols, rows)
}

/// Ends the process of the pane `id` that `launch` (the answer of `claude_code_start`) started (the pane is closed); a process that a later start made stays.
#[tauri::command]
pub async fn claude_code_close(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    launch: u64,
) -> Result<(), String> {
    check_id(&id)?;
    let is_workspace = workspace_of(&id)?.is_some();
    #[cfg(unix)]
    if is_workspace {
        let config = crate::auth::config_dir(&app)?;
        let sock = pty_daemon::socket_path(&config);
        let sessions = sessions.inner().clone();
        return tokio::task::spawn_blocking(move || sessions.close_daemon(&id, launch, &sock))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = (app, is_workspace);
    sessions.close(&id, launch);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-claude-code-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_folder_is_claude_code_in_the_config_directory() {
        assert_eq!(
            claude_code_dir(Path::new("/c/app")),
            PathBuf::from("/c/app/claude-code")
        );
    }

    #[test]
    fn the_mcp_config_names_only_tsunagiai_mcp() {
        let config: serde_json::Value = serde_json::from_str(&mcp_config(
            Path::new("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp"),
            &[],
        ))
        .unwrap();
        assert_eq!(
            config,
            serde_json::json!({"mcpServers": {"tsunagiai": {
                "command": "/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp",
                "args": []
            }}})
        );
    }

    #[test]
    fn the_orchestrators_mcp_config_passes_formation_and_nothing_else_changes() {
        let config: serde_json::Value = serde_json::from_str(&mcp_config(
            Path::new("/app/tsunagiai-mcp"),
            &["--formation", "formation"],
        ))
        .unwrap();
        assert_eq!(
            config,
            serde_json::json!({"mcpServers": {"tsunagiai": {
                "command": "/app/tsunagiai-mcp",
                "args": ["--formation", "formation"]
            }}})
        );
    }

    #[test]
    fn formation_mcp_config_includes_tsunagiai_and_circleci() {
        let config: serde_json::Value = serde_json::from_str(&formation_mcp_config(
            Path::new("/app/tsunagiai-mcp"),
            "formation",
        ))
        .unwrap();
        assert_eq!(
            config,
            serde_json::json!({"mcpServers": {
                "tsunagiai": {
                    "command": "/app/tsunagiai-mcp",
                    "args": ["--formation", "formation"]
                },
                "circleci": {
                    "type": "http",
                    "url": "https://mcp.circleci.com/v1/mcp"
                }
            }})
        );
    }

    #[test]
    fn a_word_in_single_quotes_keeps_a_quote_in_it() {
        assert_eq!(sh_quote("a b"), "'a b'");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_quote(""), "''");
    }

    #[test]
    fn the_script_takes_the_built_in_tools_off_and_reads_only_its_mcp_config() {
        let script = launch_script(
            Path::new("/Users/x/.local/bin/claude"),
            Path::new("/c/app/claude-code/mcp.json"),
            false,
        );
        assert_eq!(
            script,
            "#!/bin/sh\n\
             # Written by tsunagiai (A-36) at each start of a Claude Code pane; a change here is lost.\n\
             PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
             exec '/Users/x/.local/bin/claude' --tools '' --permission-mode manual --setting-sources user --strict-mcp-config --mcp-config '/c/app/claude-code/mcp.json' \"$@\"\n"
        );
    }

    #[test]
    fn the_script_for_the_screens_that_keep_the_tools_has_no_tools_flag() {
        let script = launch_script(Path::new("/bin/claude"), Path::new("/c/mcp.json"), true);
        assert!(!script.contains("--tools"));
        assert!(script.contains(
            "--permission-mode manual --setting-sources user --strict-mcp-config --mcp-config '/c/mcp.json' \"$@\""
        ));
    }

    #[test]
    fn both_scripts_ask_for_the_writing_tools_and_read_only_the_user_settings() {
        for builtin_tools in [false, true] {
            let script = launch_script(
                Path::new("/bin/claude"),
                Path::new("/c/mcp.json"),
                builtin_tools,
            );
            assert!(script.contains(" --permission-mode manual "));
            assert!(script.contains(" --setting-sources user "));
        }
    }

    #[test]
    fn a_path_with_a_quote_stays_one_word_of_the_script() {
        let script = launch_script(
            Path::new("/Users/o'neil/claude"),
            Path::new("/c/mcp.json"),
            false,
        );
        assert!(script.contains(r"exec '/Users/o'\''neil/claude' --tools ''"));
    }

    #[test]
    fn the_auto_script_has_no_built_in_tools_and_reads_only_the_calendar_mcp_config() {
        let script = auto_launch_script(
            Path::new("/Users/x/.local/bin/claude"),
            Path::new("/c/app/claude-code/mcp-calendar.json"),
        );
        assert_eq!(
            script,
            "#!/bin/sh\n\
             # Written by tsunagiai (A-36) at each start of a Claude Code pane; a change here is lost.\n\
             PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
             exec '/Users/x/.local/bin/claude' --tools '' --permission-mode auto --setting-sources user --strict-mcp-config --mcp-config '/c/app/claude-code/mcp-calendar.json' \"$@\"\n"
        );
        let quoted = auto_launch_script(Path::new("/Users/o'neil/claude"), Path::new("/c/m.json"));
        assert!(
            quoted.contains(r"exec '/Users/o'\''neil/claude' --tools '' --permission-mode auto")
        );
    }

    #[test]
    fn the_permission_mode_takes_manual_and_auto_and_nothing_else() {
        let read = |text: &str| serde_json::from_str::<ClaudeCodePermissionMode>(text);
        assert_eq!(
            read("\"manual\"").unwrap(),
            ClaudeCodePermissionMode::Manual
        );
        assert_eq!(read("\"auto\"").unwrap(), ClaudeCodePermissionMode::Auto);
        for bad in [
            "\"Auto\"",
            "\"AUTO\"",
            "\"plan\"",
            "\"bypassPermissions\"",
            "\"\"",
            "\"manual \"",
            "null",
            "true",
            "1",
        ] {
            assert!(read(bad).is_err(), "{bad}");
        }
        assert_eq!(
            ClaudeCodePermissionMode::default(),
            ClaudeCodePermissionMode::Manual
        );
    }

    #[test]
    fn auto_is_refused_with_the_built_in_tools() {
        use ClaudeCodePermissionMode::{Auto, Manual};
        // manual is as it was, whatever the pane is.
        for builtin_tools in [false, true] {
            assert_eq!(check_permission_mode(builtin_tools, Manual, false), Ok(()));
            assert_eq!(check_permission_mode(builtin_tools, Manual, true), Ok(()));
        }
        assert_eq!(check_permission_mode(false, Auto, false), Ok(()));
        // Non-plugin panes are still strictly refused with builtin_tools + Auto.
        assert!(check_permission_mode(true, Auto, false)
            .unwrap_err()
            .contains("ツール"));
        // Plugin panes (`plugin:{folder}/{n}`, A-51 #1643) allow builtin_tools + Auto.
        assert_eq!(check_permission_mode(true, Auto, true), Ok(()));
    }

    #[test]
    fn an_auto_start_writes_the_calendar_config_and_its_own_script_and_leaves_the_others() {
        let config = temp_dir("files-auto");
        let manual = write_files(
            &config,
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            false,
            ClaudeCodePermissionMode::Manual,
        )
        .unwrap();
        let manual_text = std::fs::read_to_string(&manual).unwrap();
        let auto = write_files(
            &config,
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            false,
            ClaudeCodePermissionMode::Auto,
        )
        .unwrap();
        assert_eq!(auto, config.join("claude-code/start-auto.sh"));
        let auto_text = std::fs::read_to_string(&auto).unwrap();
        assert!(auto_text.contains(" --permission-mode auto "));
        assert!(auto_text.contains("--tools ''"));
        assert!(auto_text.contains(&format!(
            "--mcp-config '{}'",
            config.join("claude-code/mcp-calendar.json").display()
        )));
        let calendar: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(config.join("claude-code/mcp-calendar.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            calendar,
            serde_json::json!({"mcpServers": {"tsunagiai": {
                "command": "/app/tsunagiai-mcp",
                "args": ["--calendar"]
            }}})
        );
        // The manual script and `mcp.json` are as they were, and name no calendar flag.
        assert_eq!(std::fs::read_to_string(&manual).unwrap(), manual_text);
        assert!(manual_text.contains(" --permission-mode manual "));
        let mcp = std::fs::read_to_string(config.join("claude-code/mcp.json")).unwrap();
        assert!(!mcp.contains("--calendar"));
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_orchestrators_script_keeps_the_built_in_tools_and_reads_the_project_settings() {
        let script = formation_script(
            Path::new("/Users/x/.local/bin/claude"),
            Path::new("/c/app/formations/formation/mcp.json"),
            "formation",
            Path::new("/c/plugins"),
            None,
        );
        assert_eq!(
            script,
            "#!/bin/sh\n\
             # Written by tsunagiai (A-37) at each start of the orchestrator; a change here is lost.\n\
             PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"\n\
             exec '/Users/x/.local/bin/claude' -n 'formation' --permission-mode auto --effort high --plugin-dir '/c/plugins' --setting-sources user,project --strict-mcp-config --mcp-config '/c/app/formations/formation/mcp.json' \"$@\"\n"
        );
        assert!(!script.contains("--tools"));
        // No hook records the leader's messages: they are read from the Run of Orca (#1238).
        assert!(!script.contains("--settings"));
    }

    #[test]
    fn the_orchestrators_script_exports_the_profile_before_it_runs_claude_and_adds_nothing_without_one(
    ) {
        let script = |config_dir: Option<&Path>| {
            formation_script(
                Path::new("/Users/x/.local/bin/claude"),
                Path::new("/c/mcp.json"),
                "formation",
                Path::new("/c/plugins"),
                config_dir,
            )
        };
        assert!(!script(None).contains("CLAUDE_CONFIG_DIR"));
        let with = script(Some(Path::new(
            "/Users/o'neil/.config/claude/profiles/studio",
        )));
        let lines: Vec<&str> = with.lines().collect();
        assert_eq!(
            lines[3],
            r"export CLAUDE_CONFIG_DIR='/Users/o'\''neil/.config/claude/profiles/studio'"
        );
        assert!(lines[4].starts_with("exec '/Users/x/.local/bin/claude' -n 'formation'"));
        // Only the line is added.
        assert_eq!(with.replace(&format!("{}\n", lines[3]), ""), script(None));
    }

    #[test]
    fn the_start_with_a_profile_exports_it_records_it_and_stops_before_writing_when_its_folder_is_missing(
    ) {
        let config = temp_dir("formation-start-profile");
        let home = temp_dir("formation-start-profile-home");
        let folder = home.join(".config/claude/profiles/studio");
        std::fs::create_dir_all(&folder).unwrap();
        let start = |name: &str, profile: Option<&str>| {
            formation_start_with(
                &config,
                name,
                &[],
                &[],
                profile,
                &home,
                Path::new("/bin/claude"),
                Path::new("/app/tsunagiai-mcp"),
                &config.join("plugins"),
            )
        };
        start("with", Some("studio")).unwrap();
        let script = std::fs::read_to_string(config.join("formations/with/start.sh")).unwrap();
        assert!(script.contains(&format!(
            "export CLAUDE_CONFIG_DIR={}\n",
            sh_quote(&folder.to_string_lossy())
        )));
        let record =
            std::fs::read_to_string(config.join("formations/with/formation.json")).unwrap();
        assert!(record.contains("\"profile\": \"studio\""), "{record}");
        // Started again with none, the script has none and the record loses it.
        start("with", None).unwrap();
        let script = std::fs::read_to_string(config.join("formations/with/start.sh")).unwrap();
        assert!(!script.contains("CLAUDE_CONFIG_DIR"));
        let record =
            std::fs::read_to_string(config.join("formations/with/formation.json")).unwrap();
        assert!(!record.contains("profile"), "{record}");
        // A folder that is not there, and a name that is no name, write nothing.
        for bad in ["gone", "../studio", ""] {
            assert!(start("none", Some(bad)).is_err(), "{bad:?}");
            assert!(!config.join("formations/none").exists(), "{bad:?}");
        }
        std::fs::remove_dir_all(&config).unwrap();
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_path_with_a_quote_stays_one_word_of_the_orchestrators_script() {
        let script = formation_script(
            Path::new("/Users/o'neil/claude"),
            Path::new("/c/o'neil/mcp.json"),
            "formation",
            Path::new("/c/o'neil/plugins"),
            None,
        );
        assert!(script.contains(r"exec '/Users/o'\''neil/claude' -n 'formation'"));
        assert!(script.contains(r"--mcp-config '/c/o'\''neil/mcp.json' "));
        assert!(script.contains(r"--plugin-dir '/c/o'\''neil/plugins' "));
    }

    #[test]
    fn the_script_gets_the_plugin_folder_as_arguments() {
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), None, None, false),
            ["/c/start.sh"]
        );
        assert_eq!(
            launch_args(
                Path::new("/c/start.sh"),
                Some(Path::new("/tmp/tsunagiai-skill-1")),
                None,
                false
            ),
            ["/c/start.sh", "--plugin-dir", "/tmp/tsunagiai-skill-1"]
        );
    }

    #[test]
    fn a_panes_first_instruction_is_the_one_value_of_append_system_prompt_whatever_it_holds() {
        let prompt = "> 環境: local / a'b \"c\" $(x) `y`; -z\n".to_owned();
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), None, Some(prompt.clone()), false),
            [
                "/c/start.sh".to_owned(),
                "--append-system-prompt".to_owned(),
                prompt.clone()
            ]
        );
        assert_eq!(
            launch_args(
                Path::new("/c/start.sh"),
                Some(Path::new("/tmp/p")),
                Some(prompt.clone()),
                false
            ),
            [
                "/c/start.sh".to_owned(),
                "--plugin-dir".to_owned(),
                "/tmp/p".to_owned(),
                "--append-system-prompt".to_owned(),
                prompt
            ]
        );
        // A text that starts with `-` is still the value of the flag, and nothing follows it.
        let dashed = "--bogus -p x".to_owned();
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), None, Some(dashed.clone()), false).last(),
            Some(&dashed)
        );
    }

    #[test]
    fn the_orchestrators_first_instruction_follows_a_double_dash_as_one_element() {
        let prompt = "> 環境: local / a'b \"c\" $(x) `y`; -z\n".to_owned();
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), None, Some(prompt.clone()), true),
            ["/c/start.sh".to_owned(), "--".to_owned(), prompt]
        );
    }

    #[test]
    fn a_pane_without_a_first_instruction_gets_none_and_one_with_it_gets_it_checked() {
        assert_eq!(pane_prompt(None), Ok(None));
        assert_eq!(
            pane_prompt(Some("> 環境: local\n調べてください\n".to_owned())),
            Ok(Some("> 環境: local\n調べてください\n".to_owned()))
        );
        // What hides or controls in a terminal is taken out before it is an argument.
        assert_eq!(
            pane_prompt(Some("a\u{200b}b\u{1b}c\u{85}d".to_owned())),
            Ok(Some("abcd".to_owned()))
        );
    }

    #[test]
    fn a_first_instruction_that_is_empty_too_long_or_holds_nul_is_refused_in_japanese() {
        for bad in [String::new(), " \n".to_owned(), "a\0b".to_owned()] {
            assert!(pane_prompt(Some(bad.clone())).is_err(), "{bad:?}");
        }
        assert!(pane_prompt(Some("あ".repeat(20_000))).is_ok());
        let err = pane_prompt(Some("あ".repeat(20_001))).unwrap_err();
        assert!(err.contains("20000"), "{err}");
    }

    #[test]
    fn a_pane_is_the_pane_of_the_plugin_its_id_names() {
        assert_eq!(plugin_of("plugin:client-a/1"), Ok(Some("client-a")));
        assert_eq!(plugin_of("plugin:My Plugin/12"), Ok(Some("My Plugin")));
        // Any other pane has no plugin.
        for id in [
            "skill-claude",
            "formation:plugin:a/1",
            "x-plugin:a/1",
            "plugins:a/1",
        ] {
            assert_eq!(plugin_of(id), Ok(None), "{id}");
        }
        // A pane that names a plugin without a folder or a number never runs as another pane.
        for id in [
            "plugin:",
            "plugin:a",
            "plugin:/1",
            "plugin:a/",
            "plugin:a/x",
            "plugin:a/1b",
        ] {
            assert!(plugin_of(id).is_err(), "{id}");
        }
        // A folder that is a path stays a text for `plugins::plugin_dir` to refuse.
        assert_eq!(plugin_of("plugin:../x/1"), Ok(Some("../x")));
    }

    #[test]
    fn a_pane_is_the_pane_of_the_skill_or_plugin_its_id_names() {
        assert_eq!(
            workspace_of("plugin:client-a/1"),
            Ok(Some(WorkspaceTarget::Plugin("client-a".to_owned())))
        );
        assert_eq!(
            workspace_of("skill:proofread/1"),
            Ok(Some(WorkspaceTarget::Skill("proofread".to_owned())))
        );
        assert_eq!(
            workspace_of("skill:my-skill/12"),
            Ok(Some(WorkspaceTarget::Skill("my-skill".to_owned())))
        );
        for id in [
            "skill-claude",
            "skills:a/1",
            "x-skill:a/1",
            "calendar-claude",
        ] {
            assert_eq!(workspace_of(id), Ok(None), "{id}");
        }
        for id in [
            "skill:",
            "skill:a",
            "skill:/1",
            "skill:a/",
            "skill:a/x",
            "skill:a/1b",
        ] {
            assert!(workspace_of(id).is_err(), "{id}");
        }
        assert_eq!(
            workspace_of("skill:../x/1"),
            Ok(Some(WorkspaceTarget::Skill("../x".to_owned())))
        );
    }

    #[test]
    fn a_pane_of_a_plugin_needs_the_tools_of_claude_code() {
        assert!(check_plugin_pane(true, true).is_ok());
        assert!(check_plugin_pane(true, false)
            .unwrap_err()
            .contains("自身のツール"));
        // The other panes are as they were.
        assert!(check_plugin_pane(false, false).is_ok());
        assert!(check_plugin_pane(false, true).is_ok());
    }

    #[test]
    fn the_mcp_server_is_next_to_the_executable() {
        assert_eq!(
            mcp_binary(Path::new(
                "/Applications/tsunagiai.app/Contents/MacOS/tsunagiai"
            )),
            PathBuf::from("/Applications/tsunagiai.app/Contents/MacOS/tsunagiai-mcp")
        );
    }

    #[test]
    fn a_missing_mcp_server_is_a_japanese_message_with_the_path() {
        let dir = temp_dir("no-mcp");
        let exe = dir.join("tsunagiai");
        let message = checked_mcp_binary(&exe).unwrap_err();
        assert!(message.contains("tsunagiai-mcp が見つかりません"));
        assert!(message.contains(&dir.join("tsunagiai-mcp").display().to_string()));
        std::fs::write(dir.join("tsunagiai-mcp"), "").unwrap();
        assert_eq!(checked_mcp_binary(&exe).unwrap(), dir.join("tsunagiai-mcp"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn claude_is_the_installers_file_first_then_the_first_folder_of_the_path() {
        let candidates = [
            PathBuf::from("/h/.local/bin/claude"),
            PathBuf::from("claude"),
        ];
        let dirs = [
            PathBuf::from("/usr/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        let both = |p: &Path| {
            p == Path::new("/h/.local/bin/claude") || p == Path::new("/opt/homebrew/bin/claude")
        };
        assert_eq!(
            find_claude(&candidates, &dirs, both),
            Some(PathBuf::from("/h/.local/bin/claude"))
        );
        let only_path = |p: &Path| p == Path::new("/opt/homebrew/bin/claude");
        assert_eq!(
            find_claude(&candidates, &dirs, only_path),
            Some(PathBuf::from("/opt/homebrew/bin/claude"))
        );
        assert_eq!(find_claude(&candidates, &dirs, |_| false), None);
    }

    #[test]
    fn the_files_are_written_in_the_folder_and_the_script_is_for_the_choice_of_tools() {
        let config = temp_dir("files");
        let script = write_files(
            &config,
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            false,
            ClaudeCodePermissionMode::Manual,
        )
        .unwrap();
        assert_eq!(script, config.join("claude-code/start.sh"));
        assert!(std::fs::read_to_string(&script)
            .unwrap()
            .contains("--tools ''"));
        let with_tools = write_files(
            &config,
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            true,
            ClaudeCodePermissionMode::Manual,
        )
        .unwrap();
        assert_eq!(with_tools, config.join("claude-code/start-with-tools.sh"));
        assert!(!std::fs::read_to_string(&with_tools)
            .unwrap()
            .contains("--tools"));
        // The first script stays as it was written.
        assert!(std::fs::read_to_string(&script)
            .unwrap()
            .contains("--tools ''"));
        let mcp = std::fs::read_to_string(config.join("claude-code/mcp.json")).unwrap();
        assert!(mcp.contains("/app/tsunagiai-mcp"));
        assert!(!config.join("claude-code/mcp.json.tmp").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[cfg(unix)]
    /// The settings of a leader whose plugins' folder is `config/plugins`: the plugins edit deny rule and the CircleCI state-changing MCP tools (#1755).
    fn leader_settings_text(config: &Path) -> String {
        serde_json::to_string_pretty(&serde_json::json!({
            "permissions": {"deny": [
                format!("Edit(/{}/**)", config.join("plugins").display()),
                "mcp__circleci__rerun_workflow",
                "mcp__circleci__cancel_workflow",
                "mcp__circleci__rollback_deploy_component",
            ]}
        }))
        .unwrap()
    }

    #[test]
    fn the_orchestrators_settings_are_written_where_a_link_of_its_own_would_not_lead() {
        use std::os::unix::fs::symlink;
        let config = temp_dir("formation-links");
        let dir = config.join("formations/formation");
        let elsewhere = config.join("elsewhere");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("settings.json"), "keep").unwrap();
        let write = || {
            write_formation_files(
                &config,
                "formation",
                Path::new("/bin/claude"),
                Path::new("/app/tsunagiai-mcp"),
                &config.join("plugins"),
                None,
            )
            .unwrap()
        };
        // `.claude` linked to another folder: the link goes, and its target is not written.
        symlink(&elsewhere, dir.join(".claude")).unwrap();
        write();
        assert!(!std::fs::symlink_metadata(dir.join(".claude"))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            std::fs::read_to_string(dir.join(".claude/settings.json")).unwrap(),
            leader_settings_text(&config)
        );
        assert_eq!(
            std::fs::read_to_string(elsewhere.join("settings.json")).unwrap(),
            "keep"
        );
        // The temporary file and the file itself linked to files elsewhere.
        let (tmp_target, target) = (elsewhere.join("tmp-target"), elsewhere.join("target"));
        std::fs::write(&tmp_target, "keep tmp").unwrap();
        std::fs::write(&target, "keep target").unwrap();
        std::fs::remove_file(dir.join(".claude/settings.json")).unwrap();
        symlink(&tmp_target, dir.join(".claude/settings.json.tmp")).unwrap();
        symlink(&target, dir.join(".claude/settings.json")).unwrap();
        write();
        for (file, text) in [(&tmp_target, "keep tmp"), (&target, "keep target")] {
            assert_eq!(std::fs::read_to_string(file).unwrap(), text);
        }
        assert_eq!(
            std::fs::read_to_string(dir.join(".claude/settings.json")).unwrap(),
            leader_settings_text(&config)
        );
        assert!(!dir.join(".claude/settings.json.tmp").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_orchestrators_files_are_written_in_its_folder_and_the_other_files_stay() {
        let config = temp_dir("formation-files");
        let dir = config.join("formations/formation");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("children.json"), "[]").unwrap();
        // What the orchestrator added to its project settings in an earlier run does not stay.
        std::fs::create_dir_all(dir.join(".claude")).unwrap();
        std::fs::write(
            dir.join(".claude/settings.json"),
            r#"{"permissions": {"allow": ["Bash(*)"]}}"#,
        )
        .unwrap();
        let script = write_formation_files(
            &config,
            "formation",
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
            None,
        )
        .unwrap();
        assert_eq!(script, dir.join("start.sh"));
        let script_text = std::fs::read_to_string(&script).unwrap();
        assert!(script_text.contains("-n 'formation' --permission-mode auto --effort high"));
        // The leader is given the folder of the owner's plugins, which the write made.
        assert!(script_text.contains(&format!(
            "--plugin-dir '{}' ",
            config.join("plugins").display()
        )));
        assert!(config.join("plugins").is_dir());
        assert!(script_text.contains(&format!(
            "--mcp-config '{}'",
            dir.join("mcp.json").display()
        )));
        let mcp: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
        assert_eq!(
            mcp,
            serde_json::json!({"mcpServers": {
                "tsunagiai": {
                    "command": "/app/tsunagiai-mcp",
                    "args": ["--formation", "formation"]
                },
                "circleci": {
                    "type": "http",
                    "url": "https://mcp.circleci.com/v1/mcp"
                }
            }})
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap(),
            formation_claude_md("formation")
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(".claude/settings.json")).unwrap(),
            leader_settings_text(&config)
        );
        assert!(!dir.join(".claude/settings.json.tmp").exists());
        assert_eq!(
            std::fs::read_to_string(dir.join("children.json")).unwrap(),
            "[]"
        );
        // The folder of the other panes is not touched.
        assert!(!config.join("claude-code").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_skill_of_an_older_version_is_removed_and_the_other_skills_stay() {
        let config = temp_dir("formation-skill");
        let claude = Path::new("/bin/claude");
        let mcp = Path::new("/app/tsunagiai-mcp");
        let plugins = config.join("plugins");
        let skills = config.join("formations/api-work/.claude/skills");
        // The skill an older version wrote, and a skill the owner put beside it.
        std::fs::create_dir_all(skills.join("feature-dev/references")).unwrap();
        std::fs::write(skills.join("feature-dev/references/old.md"), "old").unwrap();
        std::fs::write(skills.join("feature-dev/SKILL.md"), "old").unwrap();
        std::fs::create_dir_all(skills.join("other")).unwrap();
        std::fs::write(skills.join("other/SKILL.md"), "mine").unwrap();
        for _ in 0..2 {
            write_formation_files(&config, "api-work", claude, mcp, &plugins, None).unwrap();
            assert!(!skills.join("feature-dev").exists());
            assert_eq!(
                std::fs::read_to_string(skills.join("other/SKILL.md")).unwrap(),
                "mine"
            );
            // The leader's skill is not written any more, and the folder of the plugins is made.
            assert!(plugins.is_dir());
        }
        std::fs::remove_dir_all(config).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_place_of_the_old_skill_is_removed_and_not_followed() {
        let config = temp_dir("formation-skill-feature-link");
        let elsewhere = config.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("keep.md"), "keep").unwrap();
        let skills = config.join("formations/api-work/.claude/skills");
        std::fs::create_dir_all(&skills).unwrap();
        std::os::unix::fs::symlink(&elsewhere, skills.join("feature-dev")).unwrap();
        write_formation_files(
            &config,
            "api-work",
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
            None,
        )
        .unwrap();
        assert!(std::fs::symlink_metadata(skills.join("feature-dev")).is_err());
        assert_eq!(
            std::fs::read_to_string(elsewhere.join("keep.md")).unwrap(),
            "keep"
        );
        std::fs::remove_dir_all(config).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_in_the_place_of_the_skills_folder_is_removed_and_not_followed() {
        let config = temp_dir("formation-skill-link");
        let elsewhere = config.join("elsewhere");
        std::fs::create_dir_all(&elsewhere).unwrap();
        let claude_dir = config.join("formations/api-work/.claude");
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::os::unix::fs::symlink(&elsewhere, claude_dir.join("skills")).unwrap();
        write_formation_files(
            &config,
            "api-work",
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
            None,
        )
        .unwrap();
        // The link is gone, nothing is written in its place, and what it led to is not touched.
        assert!(std::fs::symlink_metadata(claude_dir.join("skills")).is_err());
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_files_of_a_formation_are_written_in_its_own_folder_and_name_it_in_mcp_json() {
        let config = temp_dir("formation-named");
        let claude = Path::new("/bin/claude");
        let mcp_binary = Path::new("/app/tsunagiai-mcp");
        let script = write_formation_files(
            &config,
            "api-work",
            claude,
            mcp_binary,
            &config.join("plugins"),
            None,
        )
        .unwrap();
        let dir = config.join("formations/api-work");
        assert_eq!(script, dir.join("start.sh"));
        let mcp: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
        assert_eq!(
            mcp["mcpServers"]["tsunagiai"]["args"],
            serde_json::json!(["--formation", "api-work"])
        );
        assert!(!config.join("formations/formation").exists());
        // The orchestrator is named for its formation in the script and in its `CLAUDE.md`, and the other name is nowhere in them.
        let script_text = std::fs::read_to_string(&script).unwrap();
        assert!(script_text.contains("-n 'api-work' --permission-mode auto --effort high"));
        assert!(!script_text.contains("-n 'formation'"));
        let claude_md = std::fs::read_to_string(dir.join("CLAUDE.md")).unwrap();
        assert!(claude_md.contains("名前は `api-work` です。"));
        assert!(claude_md.contains("orchestration send` で `api-work` に知らせること"));
        assert!(!claude_md.contains("{name}"));
        assert!(!claude_md.contains("`formation` に"));
        // A name that is not a folder name of its own writes nothing, least of all outside `formations/`.
        for bad in ["", "..", "../x", "a/b", "A", ".claude"] {
            assert!(
                write_formation_files(
                    &config,
                    bad,
                    claude,
                    mcp_binary,
                    &config.join("plugins"),
                    None
                )
                .is_err(),
                "{bad:?}"
            );
        }
        assert!(!config.join("x").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_start_on_this_machine_writes_the_files_and_runs_the_script_in_the_folder() {
        let config = temp_dir("formation-start");
        let start = formation_start_with(
            &config,
            "api-work",
            &[],
            &[],
            None,
            Path::new("/home/none"),
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
        )
        .unwrap();
        let dir = config.join("formations/api-work");
        // With no project there is no first instruction.
        assert_eq!(
            start,
            FormationStart {
                program: "/bin/sh".to_owned(),
                args: vec![dir.join("start.sh").to_string_lossy().into_owned()],
                cwd: dir.clone(),
            }
        );
        // `mcp.json` points at the running `tsunagiai-mcp` with the name of the formation and CircleCI's hosted MCP server, and the script is the one the app's own pane runs.
        let mcp: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).unwrap()).unwrap();
        assert_eq!(
            mcp["mcpServers"]["tsunagiai"],
            serde_json::json!({"command": "/app/tsunagiai-mcp", "args": ["--formation", "api-work"]})
        );
        assert_eq!(
            mcp["mcpServers"]["circleci"],
            serde_json::json!({"type": "http", "url": "https://mcp.circleci.com/v1/mcp"})
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("start.sh")).unwrap(),
            formation_script(
                "/bin/claude".as_ref(),
                &dir.join("mcp.json"),
                "api-work",
                &config.join("plugins"),
                None
            )
        );
        for file in ["CLAUDE.md", ".claude/settings.json"] {
            assert!(dir.join(file).is_file(), "{file}");
        }
        // The leader has no hook of its messages any more (#1238).
        assert!(!dir.join("message-hook.json").exists());
        // A name that is not a formation's writes nothing.
        assert!(formation_start_with(
            &config,
            "../x",
            &[],
            &[],
            None,
            Path::new("/home/none"),
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
        )
        .is_err());
        assert!(!config.join("x").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_start_on_this_machine_passes_the_projects_as_the_first_instruction_in_local() {
        let config = temp_dir("formation-start-prompt");
        let start = formation_start_with(
            &config,
            "api-work",
            &["api".to_owned(), "x'; rm -rf $HOME".to_owned()],
            &[],
            None,
            Path::new("/home/none"),
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
        )
        .unwrap();
        let script = config.join("formations/api-work/start.sh");
        // The script, then `--` and the prompt as one element: no shell reads it.
        assert_eq!(start.args.len(), 3);
        assert_eq!(start.args[0], script.to_string_lossy());
        assert_eq!(start.args[1], "--");
        let prompt = &start.args[2];
        assert!(
            prompt.contains("> 環境: local / リポジトリ: api\n"),
            "{prompt}"
        );
        assert!(
            prompt.contains("> 環境: local / リポジトリ: x'; rm -rf $HOME\n"),
            "{prompt}"
        );
        assert_eq!(
            Some(prompt.clone()),
            crate::formation::first_prompt(&[
                crate::formation::FormationProject {
                    environment: "local".into(),
                    repo: "api".into()
                },
                crate::formation::FormationProject {
                    environment: "local".into(),
                    repo: "x'; rm -rf $HOME".into()
                },
            ])
            .unwrap()
        );
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_start_on_this_machine_adds_each_directory_before_the_prompt_and_refuses_a_bad_one_unwritten(
    ) {
        let config = temp_dir("formation-start-add-dirs");
        let dirs = ["/r/api".to_owned(), "/w/with space/x'y".to_owned()];
        let start = formation_start_with(
            &config,
            "api-work",
            &["api".to_owned()],
            &dirs,
            None,
            Path::new("/home/none"),
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
        )
        .unwrap();
        let script = config.join("formations/api-work/start.sh");
        // The script, a flag for each folder as its own element (no shell reads them), then `--` and the prompt.
        assert_eq!(
            start.args[..6],
            [
                script.to_string_lossy().as_ref(),
                "--add-dir",
                "/r/api",
                "--add-dir",
                "/w/with space/x'y",
                "--"
            ]
        );
        assert_eq!(start.args.len(), 7);
        // The script is the same as with no folder: they are not written into it.
        assert!(!std::fs::read_to_string(&script)
            .unwrap()
            .contains("--add-dir"));
        // With no prompt the flags are all that follows the script.
        let none = formation_start_with(
            &config,
            "api-work",
            &[],
            &dirs[..1],
            None,
            Path::new("/home/none"),
            Path::new("/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            &config.join("plugins"),
        )
        .unwrap();
        assert_eq!(none.args[1..], ["--add-dir", "/r/api"]);
        std::fs::remove_dir_all(&config).unwrap();
        for bad in ["", "api", "--plugin-dir", "/w/a\nb"] {
            assert!(
                formation_start_with(
                    &config,
                    "api-work",
                    &[],
                    &["/r/api".to_owned(), bad.to_owned()],
                    None,
                    Path::new("/home/none"),
                    Path::new("/bin/claude"),
                    Path::new("/app/tsunagiai-mcp"),
                    &config.join("plugins"),
                )
                .is_err(),
                "{bad:?}"
            );
            assert!(!config.join("formations/api-work").exists());
        }
    }

    #[test]
    fn a_project_name_that_the_instruction_refuses_stops_the_start_before_any_file_is_written() {
        let config = temp_dir("formation-start-bad-project");
        let many: Vec<String> = (0..51).map(|i| format!("r{i}")).collect();
        for bad in [vec!["a\nb".to_owned()], vec![String::new()], many] {
            assert!(formation_start_with(
                &config,
                "api-work",
                &bad,
                &[],
                None,
                Path::new("/home/none"),
                Path::new("/bin/claude"),
                Path::new("/app/tsunagiai-mcp"),
                &config.join("plugins"),
            )
            .is_err());
            assert!(!config.join("formations/api-work").exists());
        }
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_orchestrators_claude_md_names_the_tools_and_the_rules_of_the_steps() {
        for needle in [
            "formation_launch",
            "formation_plan",
            "formation_close",
            "formation_stop",
            "formation_folder",
            "orca worktree create",
            "formation_environments",
            "formation_worktrees",
            "formation_files",
            "formation_read",
            "formation_git",
            "オーナーに聞きます",
            "formation_ask_owner",
            "orca orchestration send",
            "orca orchestration check",
            "AskUserQuestion",
            "英小文字、数字、ハイフン",
            "プロジェクト",
            "目的、ゴール",
            "`folder`",
            "取り消せない操作",
            "あなたは、環境 `local` の PC で動いています",
            "子は、`local` にも、保存した環境（別の PC）にも起動できます",
            "別の PC の Claude Code の子も、この PC の子と同じ Dispatch です",
            // The owner sees at once that a child started (#1617).
            "`formation_launch` が `ok: true` を返したら、すぐオーナーに一行で伝えます",
        ] {
            assert!(FORMATION_CLAUDE_MD.contains(needle), "{needle}");
        }
        assert!(!FORMATION_CLAUDE_MD.contains("Dispatch ではありません"));
        assert!(!FORMATION_CLAUDE_MD.contains("HELLO"));
        assert!(!FORMATION_CLAUDE_MD.contains("orca orchestration reply"));
        // A finished child stays until the owner closes it (#912).
        assert!(FORMATION_CLAUDE_MD.contains("明示して頼んだときだけ"));
        assert!(!FORMATION_CLAUDE_MD.contains("codex のレビューの子"));
        assert!(!FORMATION_CLAUDE_MD.contains("閉じてかまいません"));
        assert!(!FORMATION_CLAUDE_MD.contains("まだ対応していません"));
        // A child that reported is not stopped; the leader stops the children together as the clean-up, after the owner approved (A-37).
        assert!(FORMATION_CLAUDE_MD.contains("子が報告を終えても、止めません"));
        assert!(FORMATION_CLAUDE_MD.contains("オーナーが承認したら、片付けとして"));
        assert!(!FORMATION_CLAUDE_MD.contains("役割が終わった子に使います"));
    }

    #[test]
    fn the_variables_of_orca_and_its_orchestration_are_the_ones_taken_out() {
        for name in [
            "ORCA_PANE_KEY",
            "ORCA_TERMINAL_HANDLE",
            "ORCA_",
            "CLAUDE_CODE_MESSAGING_SOCKET",
            "CLAUDE_CODE_MESSAGING_",
        ] {
            assert!(is_orca_env(name), "{name}");
        }
        for name in [
            "PATH",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "CLAUDE_CODE_USE_BEDROCK",
            "TSUNAGIAI_ORCA_X",
            "ORCA",
            "orca_pane",
        ] {
            assert!(!is_orca_env(name), "{name}");
        }
    }

    #[test]
    fn a_command_loses_the_variables_of_orca_and_keeps_the_others() {
        let mut command = CommandBuilder::new("/bin/sh");
        command.env("ORCA_PANE_KEY", "tab:1");
        command.env("CLAUDE_CODE_MESSAGING_SOCKET", "/tmp/s");
        command.env("TSUNAGIAI_KEEP", "yes");
        remove_orca_env(&mut command);
        assert_eq!(command.get_env("ORCA_PANE_KEY"), None);
        assert_eq!(command.get_env("CLAUDE_CODE_MESSAGING_SOCKET"), None);
        assert_eq!(
            command.get_env("TSUNAGIAI_KEEP"),
            Some(std::ffi::OsStr::new("yes"))
        );
    }

    #[test]
    fn a_character_cut_between_two_reads_is_held_for_the_next() {
        let bytes = "あい".as_bytes();
        let mut pending = Vec::new();
        assert_eq!(take_text(&mut pending, &bytes[..4]), "あ");
        assert_eq!(pending, &bytes[3..4]);
        assert_eq!(take_text(&mut pending, &bytes[4..]), "い");
        assert!(pending.is_empty());
    }

    #[test]
    fn a_byte_that_is_not_utf8_becomes_the_replacement_character() {
        let mut pending = Vec::new();
        assert_eq!(take_text(&mut pending, b"a\xffb"), "a\u{FFFD}b");
        assert!(pending.is_empty());
        assert_eq!(take_text(&mut pending, b""), "");
    }

    #[test]
    fn the_id_and_the_size_are_checked() {
        assert!(check_id("claude-code-1").is_ok());
        assert!(check_id("").is_err());
        assert!(check_id("a\nb").is_err());
        assert!(check_id(&"a".repeat(201)).is_err());
        let size = |cols, rows| check_size(OrcaViewport { cols, rows });
        assert_eq!(size(80, 24), Ok((80, 24)));
        assert!(size(0, 24).is_err());
        assert!(size(80, 1001).is_err());
    }

    #[test]
    fn how_the_process_ended_is_told_in_japanese() {
        use portable_pty::ExitStatus;
        assert_eq!(
            ended_text(Ok(ExitStatus::with_exit_code(0)), ClaudeCodeAgent::Claude),
            "Claude Code が終わりました"
        );
        assert_eq!(
            ended_text(Ok(ExitStatus::with_exit_code(3)), ClaudeCodeAgent::Claude),
            "Claude Code が終わりました（終了コード 3）"
        );
        assert_eq!(
            ended_text(Ok(ExitStatus::with_exit_code(0)), ClaudeCodeAgent::Agy),
            "Antigravity が終わりました"
        );
        assert_eq!(
            ended_text(Ok(ExitStatus::with_exit_code(2)), ClaudeCodeAgent::Agy),
            "Antigravity が終わりました（終了コード 2）"
        );
    }

    #[test]
    fn only_an_exit_with_the_code_0_is_a_clean_end() {
        use portable_pty::ExitStatus;
        let clean = |status| match ended_event(status, ClaudeCodeAgent::Claude) {
            ClaudeCodeEvent::Ended { clean, .. } => clean,
            other => panic!("{other:?}"),
        };
        assert!(clean(Ok(ExitStatus::with_exit_code(0))));
        assert!(!clean(Ok(ExitStatus::with_exit_code(3))));
        assert!(!clean(Ok(ExitStatus::with_signal("Terminated"))));
        assert!(!clean(Err(std::io::Error::other("no status"))));
    }

    #[test]
    fn plugin_auto_script_keeps_built_in_tools_and_uses_empty_mcp_config() {
        let config = temp_dir("files-plugin-auto");
        let script = write_files(
            &config,
            Path::new("/Users/x/.local/bin/claude"),
            Path::new("/app/tsunagiai-mcp"),
            true,
            ClaudeCodePermissionMode::Auto,
        )
        .unwrap();
        assert_eq!(script, config.join("claude-code/start-plugin-auto.sh"));
        let text = std::fs::read_to_string(&script).unwrap();
        assert!(!text.contains("--tools"));
        assert!(text.contains(" --permission-mode auto "));
        assert!(text.contains(" --setting-sources user "));
        assert!(text.contains(&format!(
            "--strict-mcp-config --mcp-config '{}'",
            config.join("claude-code/mcp-none.json").display()
        )));
        assert!(!text.contains("mcp.json"));
        let mcp_text = std::fs::read_to_string(config.join("claude-code/mcp-none.json")).unwrap();
        assert!(!mcp_text.contains("tsunagiai-mcp"));
        let mcp: serde_json::Value = serde_json::from_str(&mcp_text).unwrap();
        assert_eq!(mcp, serde_json::json!({"mcpServers": {}}));
        assert!(!config.join("claude-code/mcp.json").exists());
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn agy_agent_is_allowed_only_on_plugin_panes_and_launches_with_mode_auto_only() {
        let read = |text: &str| serde_json::from_str::<ClaudeCodeAgent>(text);
        assert_eq!(read("\"claude\"").unwrap(), ClaudeCodeAgent::Claude);
        assert_eq!(read("\"agy\"").unwrap(), ClaudeCodeAgent::Agy);
        for bad in ["\"Agy\"", "\"antigravity\"", "\"\"", "null"] {
            assert!(read(bad).is_err(), "{bad}");
        }
        assert_eq!(ClaudeCodeAgent::default(), ClaudeCodeAgent::Claude);

        assert_eq!(check_agent(ClaudeCodeAgent::Claude, false), Ok(()));
        assert_eq!(check_agent(ClaudeCodeAgent::Claude, true), Ok(()));
        assert_eq!(check_agent(ClaudeCodeAgent::Agy, true), Ok(()));
        assert!(check_agent(ClaudeCodeAgent::Agy, false)
            .unwrap_err()
            .contains("プラグイン"));

        // `agy_locations` checks `~/.local/bin/agy` first, then PATH / homebrew.
        let candidates = agy_locations(Some(PathBuf::from("/h")), false);
        let dirs = [
            PathBuf::from("/usr/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        assert_eq!(
            find_claude(&candidates, &dirs, |p| {
                p == Path::new("/h/.local/bin/agy") || p == Path::new("/opt/homebrew/bin/agy")
            }),
            Some(PathBuf::from("/h/.local/bin/agy"))
        );
        assert_eq!(
            find_claude(&candidates, &dirs, |p| p
                == Path::new("/opt/homebrew/bin/agy")),
            Some(PathBuf::from("/opt/homebrew/bin/agy"))
        );
        assert_eq!(find_claude(&candidates, &dirs, |_| false), None);

        // `agy_spec` runs `agy --mode auto` in the plugin dir with no Claude-only flags and no `claude_auth` env changes.
        let spec = agy_spec(
            Path::new("/h/.local/bin/agy"),
            PathBuf::from("/h/.local/share/tsunagiai/plugins/sample"),
            (100, 30),
        );
        assert_eq!(spec.program, "/h/.local/bin/agy");
        assert_eq!(spec.args, ["--mode", "auto"]);
        assert_eq!(
            spec.cwd,
            PathBuf::from("/h/.local/share/tsunagiai/plugins/sample")
        );
        assert!(spec.env.is_empty());
        assert_eq!(spec.agent, ClaudeCodeAgent::Agy);
        for forbidden in [
            "--mcp-config",
            "--strict-mcp-config",
            "--setting-sources",
            "--permission-mode",
            "--tools",
        ] {
            assert!(
                !spec.args.iter().any(|a| a.contains(forbidden)),
                "{forbidden}"
            );
        }
    }

    // ---- real pseudo terminals, running short commands (never `claude`) ----

    const WAIT: Duration = Duration::from_secs(10);

    fn spec(script: &str) -> Spec {
        Spec {
            program: "/bin/sh".to_owned(),
            args: vec!["-c".to_owned(), script.to_owned()],
            cwd: std::env::temp_dir(),
            env: Vec::new(),
            cols: 80,
            rows: 24,
            agent: ClaudeCodeAgent::Claude,
        }
    }

    fn collecting() -> (Sink, mpsc::Receiver<ClaudeCodeEvent>) {
        let (tx, rx) = mpsc::channel();
        (Box::new(move |event| tx.send(event).is_ok()), rx)
    }

    /// Reads the events until one holds `needle` in the output so far (the text so far), or the end (then the text and the message).
    fn until(rx: &mpsc::Receiver<ClaudeCodeEvent>, needle: &str) -> (String, Option<String>) {
        let deadline = Instant::now() + WAIT;
        let mut text = String::new();
        while Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(ClaudeCodeEvent::Output { data }) => {
                    text.push_str(&data);
                    if text.contains(needle) {
                        return (text, None);
                    }
                }
                Ok(ClaudeCodeEvent::Ended { message, .. }) => return (text, Some(message)),
                Err(_) => {}
            }
        }
        panic!("no {needle:?} in {text:?}");
    }

    fn wait_for(what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + WAIT;
        while Instant::now() < deadline {
            if done() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("{what}");
    }

    fn held(code: &ClaudeCode) -> usize {
        code.inner.lock().len()
    }

    #[test]
    fn a_command_prints_through_the_sink_and_its_end_is_told_with_the_code() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        code.start("a", &spec("printf 'こんにちは\\n'; exit 3"), None, sink)
            .unwrap();
        let (text, ended) = until(&rx, "never");
        assert!(text.contains("こんにちは"), "{text:?}");
        assert_eq!(ended.unwrap(), "Claude Code が終わりました（終了コード 3）");
        wait_for("the session stays after its end", || held(&code) == 0);
    }

    #[test]
    fn the_command_runs_in_the_folder_with_the_terminal_and_the_environment_given() {
        let dir = temp_dir("cwd");
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        let mut run = spec("echo \"$TERM|$TSUNAGIAI_TEST|${HOME-unset}|$(basename \"$PWD\")\"");
        run.cwd = dir.clone();
        run.env = vec![
            EnvChange::Set("TSUNAGIAI_TEST", "set".to_owned()),
            EnvChange::Remove("HOME"),
        ];
        code.start("a", &run, None, sink).unwrap();
        let name = dir.file_name().unwrap().to_string_lossy().into_owned();
        let (text, _) = until(&rx, &format!("xterm-256color|set|unset|{name}"));
        assert!(text.contains("xterm-256color|set|unset|"), "{text:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn os(value: &str) -> Option<std::ffi::OsString> {
        Some(std::ffi::OsString::from(value))
    }

    #[test]
    fn the_default_locale_is_added_only_when_the_app_has_none() {
        let utf8 = Some(EnvChange::Set("LANG", "en_US.UTF-8".to_owned()));
        assert_eq!(default_locale_env(None, None, None), utf8);
        assert_eq!(default_locale_env(os(""), os(""), os("")), utf8);
        assert_eq!(default_locale_env(os("C"), None, None), None);
        assert_eq!(default_locale_env(None, os("ja_JP.UTF-8"), None), None);
        assert_eq!(default_locale_env(None, None, os("ja_JP.UTF-8")), None);
        assert_eq!(default_locale_env(os(""), None, os("C")), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_value_that_is_not_utf8_counts_as_a_locale() {
        use std::os::unix::ffi::OsStringExt;
        let bytes = Some(std::ffi::OsString::from_vec(vec![0x66, 0xff]));
        assert_eq!(default_locale_env(None, None, bytes), None);
    }

    #[test]
    fn the_child_of_a_local_pane_gets_the_default_locale_but_the_spec_wins() {
        let locale = || Some(EnvChange::Set("LANG", "en_US.UTF-8".to_owned()));
        let command = child_command(&spec("true"), locale());
        assert_eq!(
            command.get_env("LANG"),
            Some(std::ffi::OsStr::new("en_US.UTF-8"))
        );
        assert_eq!(
            command.get_env("TERM"),
            Some(std::ffi::OsStr::new("xterm-256color"))
        );
        assert_eq!(
            command.get_env("COLORTERM"),
            Some(std::ffi::OsStr::new("truecolor"))
        );

        let mut set = spec("true");
        set.env = vec![EnvChange::Set("LANG", "ja_JP.UTF-8".to_owned())];
        let command = child_command(&set, locale());
        assert_eq!(
            command.get_env("LANG"),
            Some(std::ffi::OsStr::new("ja_JP.UTF-8"))
        );

        let mut removed = spec("true");
        removed.env = vec![EnvChange::Remove("LANG")];
        assert_eq!(child_command(&removed, locale()).get_env("LANG"), None);
    }

    #[test]
    fn the_request_to_the_daemon_carries_the_default_locale_first_and_the_spec_wins() {
        let locale = || Some(EnvChange::Set("LANG", "en_US.UTF-8".to_owned()));
        let env_of = |request: pty_daemon::Request| match request {
            pty_daemon::Request::Start {
                env, remove_env, ..
            } => (env, remove_env),
            other => panic!("not a start: {other:?}"),
        };
        let lang = ("LANG".to_owned(), "en_US.UTF-8".to_owned());

        let (env, remove_env) = env_of(daemon_start_request("a", &spec("true"), locale()));
        assert_eq!(env, vec![lang.clone()]);
        assert!(remove_env.is_empty());

        let (env, _) = env_of(daemon_start_request("a", &spec("true"), None));
        assert!(env.is_empty());

        let mut set = spec("true");
        set.env = vec![EnvChange::Set("LANG", "ja_JP.UTF-8".to_owned())];
        let (env, _) = env_of(daemon_start_request("a", &set, locale()));
        assert_eq!(
            env,
            vec![lang, ("LANG".to_owned(), "ja_JP.UTF-8".to_owned())]
        );

        let mut removed = spec("true");
        removed.env = vec![EnvChange::Remove("LANG")];
        let (env, remove_env) = env_of(daemon_start_request("a", &removed, locale()));
        assert!(env.is_empty());
        assert_eq!(remove_env, vec!["LANG".to_owned()]);
    }

    #[test]
    fn typed_keys_reach_the_terminal() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        code.start("a", &spec("read line; echo \"got:$line\""), None, sink)
            .unwrap();
        code.input("a", "hello\r".to_owned());
        let (text, _) = until(&rx, "got:hello");
        assert!(text.contains("got:hello"), "{text:?}");
    }

    #[test]
    fn the_size_the_pane_gives_is_the_size_of_the_terminal() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        code.start("a", &spec("stty size; read line; stty size"), None, sink)
            .unwrap();
        until(&rx, "24 80");
        code.resize("a", 100, 30).unwrap();
        code.input("a", "\r".to_owned());
        let (text, _) = until(&rx, "30 100");
        assert!(text.contains("30 100"), "{text:?}");
    }

    #[test]
    fn keys_and_a_resize_for_a_pane_that_is_gone_do_nothing() {
        let code = ClaudeCode::default();
        code.input("none", "x".to_owned());
        assert_eq!(code.resize("none", 80, 24), Ok(()));
        code.close("none", 1);
    }

    #[cfg(unix)]
    fn alive(pid: i32) -> bool {
        // SAFETY: signal 0 only asks whether the process is there.
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_pane_ends_the_processes_it_started_too() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        let launch = code
            .start("a", &spec("sleep 30 & echo \"child:$!\"; wait"), None, sink)
            .unwrap();
        let (text, _) = until(&rx, "child:");
        let pid: i32 = text
            .split("child:")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(alive(pid));
        code.close("a", launch);
        wait_for("the started process is still there", || !alive(pid));
        assert_eq!(held(&code), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_process_that_ignores_sigterm_is_killed_after_the_grace() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        let launch = code
            .start(
                "a",
                &spec("trap '' TERM; echo \"pid:$$\"; while true; do sleep 1; done"),
                None,
                sink,
            )
            .unwrap();
        let (text, _) = until(&rx, "pid:");
        let pid: i32 = text.split("pid:").nth(1).unwrap().trim().parse().unwrap();
        code.close("a", launch);
        std::thread::sleep(Duration::from_millis(500));
        assert!(alive(pid), "SIGTERM alone does not end it");
        wait_for("SIGKILL after the grace did not end it", || !alive(pid));
    }

    #[test]
    fn a_sink_that_takes_no_more_ends_the_process_and_the_session() {
        let code = ClaudeCode::default();
        let (tx, rx) = mpsc::channel::<()>();
        let sink: Sink = Box::new(move |_| {
            let _ = tx.send(());
            false
        });
        code.start(
            "a",
            &spec("while true; do echo x; sleep 0.05; done"),
            None,
            sink,
        )
        .unwrap();
        rx.recv_timeout(WAIT).unwrap();
        wait_for("the session stays after the screen is gone", || {
            held(&code) == 0
        });
    }

    #[test]
    fn starting_an_id_again_ends_the_old_process_and_keeps_the_new_one() {
        let code = ClaudeCode::default();
        let (old_sink, old_rx) = collecting();
        code.start("a", &spec("sleep 30"), None, old_sink).unwrap();
        let (sink, rx) = collecting();
        code.start("a", &spec("echo second; sleep 30"), None, sink)
            .unwrap();
        let (_, ended) = until(&old_rx, "never");
        assert!(ended.is_some());
        until(&rx, "second");
        assert_eq!(held(&code), 1);
        code.close_all();
        assert_eq!(held(&code), 0);
    }

    #[test]
    fn the_input_limit_counts_characters_not_bytes() {
        assert!(check_input(&"あ".repeat(INPUT_LIMIT)).is_ok());
        assert!(check_input(&"a".repeat(INPUT_LIMIT)).is_ok());
        assert!(check_input(&"あ".repeat(INPUT_LIMIT + 1)).is_err());
    }

    #[test]
    fn a_close_of_an_old_start_leaves_the_new_process_of_the_same_id() {
        let code = ClaudeCode::default();
        let (old_sink, _old_rx) = collecting();
        let old = code.start("a", &spec("sleep 30"), None, old_sink).unwrap();
        let (sink, rx) = collecting();
        let new = code
            .start("a", &spec("echo second; sleep 30"), None, sink)
            .unwrap();
        assert_ne!(old, new);
        code.close("a", old);
        until(&rx, "second");
        assert_eq!(held(&code), 1);
        code.close("a", new);
        assert_eq!(held(&code), 0);
    }

    #[test]
    fn a_program_that_is_not_there_is_a_message_for_the_pane() {
        let code = ClaudeCode::default();
        let (sink, _rx) = collecting();
        let mut run = spec("");
        run.program = "/nonexistent/tsunagiai-test".to_owned();
        let message = code.start("a", &run, None, sink).unwrap_err();
        assert!(
            message.starts_with("Claude Code を起動できません"),
            "{message}"
        );
        assert_eq!(held(&code), 0);
    }

    #[test]
    fn parse_agy_version_returns_first_trimmed_non_empty_line() {
        assert_eq!(
            parse_agy_version("agy 1.2.3\n"),
            Some("agy 1.2.3".to_owned())
        );
        assert_eq!(
            parse_agy_version("\n  \n  1.4.0 (build 42)  \nsecond line\n"),
            Some("1.4.0 (build 42)".to_owned())
        );
        assert_eq!(parse_agy_version(""), None);
        assert_eq!(parse_agy_version("   \n\t\n"), None);
    }

    #[test]
    fn build_antigravity_status_handles_installed_version_failure_and_missing() {
        let ok = build_antigravity_status(Some(PathBuf::from("/opt/homebrew/bin/agy")), |p| {
            assert_eq!(p, Path::new("/opt/homebrew/bin/agy"));
            Some("agy 2.0.0".to_owned())
        });
        assert_eq!(
            ok,
            AntigravityStatus {
                installed: true,
                path: Some("/opt/homebrew/bin/agy".to_owned()),
                version: Some("agy 2.0.0".to_owned()),
            }
        );

        let no_ver = build_antigravity_status(Some(PathBuf::from("/usr/local/bin/agy")), |_| None);
        assert_eq!(
            no_ver,
            AntigravityStatus {
                installed: true,
                path: Some("/usr/local/bin/agy".to_owned()),
                version: None,
            }
        );

        let missing = build_antigravity_status(None, |_| {
            panic!("read_version must not run when agy is missing")
        });
        assert_eq!(
            missing,
            AntigravityStatus {
                installed: false,
                path: None,
                version: None,
            }
        );
    }

    // ---- local PTY daemon client tests (Unix, #1785) ----

    #[cfg(unix)]
    fn daemon_sock(tag: &str) -> PathBuf {
        let path = PathBuf::from(format!("/tmp/tsg-cc-{}-{tag}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        path
    }

    #[cfg(unix)]
    fn spawn_in_process_daemon(sock: PathBuf, idle: Duration) -> std::thread::JoinHandle<()> {
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let handle = std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async move {
                match pty_daemon::bind(&sock) {
                    Ok(listener) => {
                        let _ = ready_tx.send(Ok(()));
                        pty_daemon::serve_listener(listener, sock, idle).await;
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                    }
                }
            });
        });
        ready_rx.recv_timeout(WAIT).unwrap().unwrap();
        handle
    }

    #[cfg(unix)]
    #[test]
    fn daemon_workspace_pty_survives_close_all_and_reattaches_with_scrollback_and_new_output() {
        let sock = daemon_sock("persist");
        let daemon = spawn_in_process_daemon(sock.clone(), Duration::from_millis(300));

        let code = ClaudeCode::default();
        // Start a persistent workspace PTY in the daemon.
        let (ws_sink, ws_rx) = collecting();
        let ws_launch = code
            .start_daemon(
                "plugin:demo/1",
                &spec("echo \"ws-pid:$$\"; read line; stty size; echo \"after:$line\""),
                &sock,
                |_| panic!("daemon is already running"),
                ws_sink,
            )
            .unwrap();
        let (ws_out, _) = until(&ws_rx, "ws-pid:");
        let ws_pid: i32 = ws_out
            .split("ws-pid:")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(alive(ws_pid));

        // Start a temporary local PTY alongside it.
        let (tmp_sink, tmp_rx) = collecting();
        code.start(
            "temp-pane",
            &spec("sleep 30 & echo \"tmp-pid:$!\"; wait"),
            None,
            tmp_sink,
        )
        .unwrap();
        let (tmp_out, _) = until(&tmp_rx, "tmp-pid:");
        let tmp_pid: i32 = tmp_out
            .split("tmp-pid:")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(alive(tmp_pid));

        // `list_daemon_sessions` reports the running workspace PTY.
        let listed = list_daemon_sessions(&sock).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "plugin:demo/1");
        assert_eq!(listed[0].agent, ClaudeCodeAgent::Claude);
        assert_eq!(listed[0].launch, ws_launch);
        assert!(listed[0].started_at > 0);

        // Simulate app exit: `close_all` kills temporary local PTYs, but only detaches daemon PTYs.
        code.close_all();
        wait_for("temporary local PTY should end on close_all", || {
            !alive(tmp_pid)
        });
        assert_eq!(held(&code), 0);
        assert!(
            alive(ws_pid),
            "persistent daemon PTY must survive close_all"
        );
        let listed_after = list_daemon_sessions(&sock).unwrap();
        assert_eq!(listed_after.len(), 1);
        assert_eq!(listed_after[0].launch, ws_launch);

        // Simulate restarted app: fresh `ClaudeCode` reattaches with a new viewport.
        let restarted = ClaudeCode::default();
        let (re_sink, re_rx) = collecting();
        let re_launch = restarted
            .attach_daemon("plugin:demo/1", None, Some((100, 30)), &sock, re_sink)
            .unwrap();
        assert_eq!(re_launch, ws_launch);

        // First event(s) include buffered scrollback from before restart.
        let (snap_out, _) = until(&re_rx, &format!("ws-pid:{ws_pid}"));
        assert!(
            snap_out.contains(&format!("ws-pid:{ws_pid}")),
            "{snap_out:?}"
        );

        // Live input and resize work on the reattached session.
        restarted
            .input_daemon("plugin:demo/1", "hello\r".to_owned(), &sock)
            .unwrap();
        let (after_out, _) = until(&re_rx, "after:hello");
        assert!(after_out.contains("30 100"), "{after_out:?}");
        assert!(after_out.contains("after:hello"), "{after_out:?}");

        // Wait for clean exit and verify list becomes empty.
        wait_for("daemon session list should become empty after exit", || {
            list_daemon_sessions(&sock).is_ok_and(|s| s.is_empty())
        });
        let _ = daemon.join();
        let _ = std::fs::remove_file(&sock);
    }

    #[cfg(unix)]
    #[test]
    fn daemon_close_terminates_persistent_session_and_ignores_stale_launch() {
        let sock = daemon_sock("close");
        let daemon = spawn_in_process_daemon(sock.clone(), Duration::from_millis(300));

        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        let launch = code
            .start_daemon(
                "skill:demo/1",
                &spec("echo \"pid:$$\"; sleep 30"),
                &sock,
                |_| panic!("daemon is already running"),
                sink,
            )
            .unwrap();
        let (out, _) = until(&rx, "pid:");
        let pid: i32 = out
            .split("pid:")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(alive(pid));

        // Closing with a mismatched launch leaves the session running.
        code.close_daemon("skill:demo/1", launch + 99, &sock)
            .unwrap();
        assert!(alive(pid));
        assert_eq!(list_daemon_sessions(&sock).unwrap().len(), 1);

        // Closing with the actual launch stops the daemon PTY.
        code.close_daemon("skill:demo/1", launch, &sock).unwrap();
        wait_for("daemon PTY should end on close_daemon", || !alive(pid));
        wait_for("daemon session list should become empty", || {
            list_daemon_sessions(&sock).is_ok_and(|s| s.is_empty())
        });
        let _ = daemon.join();
        let _ = std::fs::remove_file(&sock);
    }

    #[cfg(unix)]
    #[test]
    fn daemon_list_returns_empty_without_spawning_when_socket_is_missing() {
        let sock = daemon_sock("missing");
        assert!(!sock.exists());
        assert_eq!(list_daemon_sessions(&sock), Ok(Vec::new()));
        assert!(!sock.exists());
    }

    #[cfg(unix)]
    #[test]
    fn daemon_protocol_version_mismatch_returns_japanese_error() {
        use std::os::unix::net::UnixListener;
        let sock = daemon_sock("ver-mismatch");
        let listener = UnixListener::bind(&sock).unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
                let mut req = String::new();
                let _ = std::io::BufRead::read_line(&mut reader, &mut req);
                let _ = stream
                    .write_all(b"{\"ok\":true,\"version\":999,\"sessions\":[]}\n")
                    .and_then(|()| stream.flush());
            }
        });

        let err_list = list_daemon_sessions(&sock).unwrap_err();
        assert!(err_list.contains("プロトコルバージョン"), "{err_list}");
        assert!(err_list.contains("999"), "{err_list}");

        let code = ClaudeCode::default();
        let (sink, _rx) = collecting();
        let err_attach = code
            .attach_daemon("plugin:demo/1", None, None, &sock, sink)
            .unwrap_err();
        assert!(err_attach.contains("プロトコルバージョン"), "{err_attach}");

        server.join().unwrap();
        let _ = std::fs::remove_file(&sock);
    }

    #[cfg(unix)]
    #[test]
    fn daemon_list_filters_to_valid_workspace_ids_and_agents() {
        use std::os::unix::net::UnixListener;
        let sock = daemon_sock("filter");
        let listener = UnixListener::bind(&sock).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            let mut req = String::new();
            let _ = std::io::BufRead::read_line(&mut reader, &mut req);
            let resp = serde_json::json!({
                "ok": true,
                "version": pty_daemon::PROTOCOL_VERSION,
                "sessions": [
                    {"id": "plugin:alpha/1", "agent": "claude", "launch": 1, "started_at": 100},
                    {"id": "skill:beta/2", "agent": "agy", "launch": 2, "started_at": 200},
                    {"id": "mail", "agent": "claude", "launch": 3, "started_at": 300},
                    {"id": "plugin:bad", "agent": "claude", "launch": 4, "started_at": 400},
                    {"id": "plugin:gamma/1", "agent": "unknown", "launch": 5, "started_at": 500}
                ]
            });
            let mut line = serde_json::to_vec(&resp).unwrap();
            line.push(b'\n');
            let _ = stream.write_all(&line).and_then(|()| stream.flush());
        });

        let listed = list_daemon_sessions(&sock).unwrap();
        assert_eq!(
            listed,
            vec![
                ClaudeCodeSession {
                    id: "plugin:alpha/1".to_owned(),
                    agent: ClaudeCodeAgent::Claude,
                    launch: 1,
                    started_at: 100,
                },
                ClaudeCodeSession {
                    id: "skill:beta/2".to_owned(),
                    agent: ClaudeCodeAgent::Agy,
                    launch: 2,
                    started_at: 200,
                },
            ]
        );
        server.join().unwrap();
        let _ = std::fs::remove_file(&sock);
    }

    #[cfg(unix)]
    #[test]
    fn daemon_auto_spawn_waits_for_socket_and_handles_errors() {
        let code = ClaudeCode::default();

        // 1. Auto-spawn succeeds after a short delay before socket becomes ready.
        let sock = daemon_sock("autospawn-ok");
        let daemon_handle = Arc::new(Mutex::new(None));
        let daemon_slot = Arc::clone(&daemon_handle);
        let stream = code
            .connect_or_spawn(
                &sock,
                |s| {
                    let s = s.to_path_buf();
                    let h = std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(60));
                        let rt = tokio::runtime::Builder::new_current_thread()
                            .enable_all()
                            .build()
                            .unwrap();
                        rt.block_on(async move {
                            let listener = pty_daemon::bind(&s).unwrap();
                            pty_daemon::serve_listener(listener, s, Duration::from_millis(200))
                                .await;
                        });
                    });
                    *daemon_slot.lock().unwrap() = Some(h);
                    Ok(())
                },
                Duration::from_millis(20),
                50,
            )
            .unwrap();
        let resp = daemon_rpc_on(stream, &pty_daemon::Request::List).unwrap();
        assert_eq!(resp.sessions, Some(Vec::new()));
        if let Some(h) = daemon_handle.lock().unwrap().take() {
            let _ = h.join();
        }
        let _ = std::fs::remove_file(&sock);

        // 2. Spawn failure is propagated immediately.
        let sock_err = daemon_sock("autospawn-err");
        let err = code
            .connect_or_spawn(
                &sock_err,
                |_| Err("デーモン起動失敗".to_owned()),
                Duration::from_millis(10),
                5,
            )
            .unwrap_err();
        assert_eq!(err, "デーモン起動失敗");

        // 3. Timeout when spawn does not create a listening socket.
        let sock_timeout = daemon_sock("autospawn-timeout");
        let err = code
            .connect_or_spawn(&sock_timeout, |_| Ok(()), Duration::from_millis(10), 3)
            .unwrap_err();
        assert!(err.contains("接続できませんでした"), "{err}");
    }
}
