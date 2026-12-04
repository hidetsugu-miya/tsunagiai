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
};

/// The folder of Claude Code in the app config directory, which `claude` runs in.
const FOLDER: &str = "claude-code";
const MCP_FILE: &str = "mcp.json";
const SCRIPT_FILE: &str = "start.sh";
const SCRIPT_WITH_TOOLS_FILE: &str = "start-with-tools.sh";
/// #1074: the script and the MCP config of a pane in the `auto` permission mode.
const SCRIPT_AUTO_FILE: &str = "start-auto.sh";
const MCP_CALENDAR_FILE: &str = "mcp-calendar.json";
/// The argument that makes `tsunagiai-mcp` offer the tools of the calendar pane only (`CALENDAR_TOOLS`, C-6).
const CALENDAR_MCP_ARG: &str = "--calendar";
/// The name the MCP server has in Claude Code (`mcp__tsunagiai__...`), as in `.mcp.json` of the repository.
const MCP_NAME: &str = "tsunagiai";
const MCP_BINARY: &str = "tsunagiai-mcp";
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

/// How the pane's Claude Code asks for a tool (#1074): `manual` asks the owner for every tool that writes, `auto` runs the tools with no question (without Claude Code's own tools).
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

/// What a start may ask for: `auto` runs tools with no question, so it is never given Claude Code's own tools (Bash would run unasked).
fn check_permission_mode(
    builtin_tools: bool,
    mode: ClaudeCodePermissionMode,
) -> Result<(), String> {
    if mode == ClaudeCodePermissionMode::Auto && builtin_tools {
        return Err("auto mode のペインでは、Claude Code 自身のツールは使えません".to_owned());
    }
    Ok(())
}

/// The arguments of `/bin/sh`: the script, then the first instruction `prompt`. A pane's is given as `--append-system-prompt {prompt}` (A-36, #1293): it is the system prompt, so it is not shown in the terminal as a first message that Claude answers (measured: a value that starts with `-` stays the one value of the flag, also after `--mcp-config`). The shell is not asked to read the prompt: it is one element of the list, and the script passes it on as `"$@"`.
fn launch_args(script: &Path, prompt: Option<String>) -> Vec<String> {
    let mut args = vec![script.to_string_lossy().into_owned()];
    if let Some(prompt) = prompt {
        args.push("--append-system-prompt".to_owned());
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

/// Two panes may start together and write the same files: one at a time (the files are replaced whole, with the same text for the same choice).
static FILES: Mutex<()> = Mutex::new(());

/// Writes `mcp.json` and the launch script in `claude-code/` of `config` and answers the script's path.
/// In the `auto` mode it writes `mcp-calendar.json` (`--calendar`) and `start-auto.sh`.
fn write_files(
    config: &Path,
    claude: &Path,
    mcp: &Path,
    builtin_tools: bool,
    mode: ClaudeCodePermissionMode,
) -> Result<PathBuf, String> {
    let dir = claude_code_dir(config);
    let _writing = FILES.lock().unwrap_or_else(|e| e.into_inner());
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

// ---- the pseudo terminal ----

/// What to run in a pseudo terminal, and the size it starts with.
struct Spec {
    program: String,
    args: Vec<String>,
    cwd: PathBuf,
    env: Vec<EnvChange>,
    cols: u16,
    rows: u16,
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
fn ended_event(status: std::io::Result<portable_pty::ExitStatus>) -> ClaudeCodeEvent {
    let clean = matches!(&status, Ok(status) if status.success());
    ClaudeCodeEvent::Ended {
        message: ended_text(status),
        clean,
    }
}

/// How the process ended, for the pane.
fn ended_text(status: std::io::Result<portable_pty::ExitStatus>) -> String {
    match status {
        Ok(status) if status.success() => "Claude Code が終わりました".to_owned(),
        Ok(status) => match status.signal() {
            Some(signal) => format!("Claude Code が終わりました（{signal}）"),
            None => format!(
                "Claude Code が終わりました（終了コード {}）",
                status.exit_code()
            ),
        },
        Err(e) => format!("Claude Code の終わり方を読めません: {e}"),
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

/// A pane's process. Dropping it closes the terminal.
struct Session {
    seq: u64,
    master: Box<dyn MasterPty + Send>,
    input: mpsc::Sender<String>,
    pgid: i32,
    ended: Arc<AtomicBool>,
}

/// What reads the terminal until the process ends.
struct Reader {
    reader: Box<dyn Read + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    sink: Sink,
    pgid: i32,
    ended: Arc<AtomicBool>,
}

#[derive(Default)]
struct Inner {
    sessions: Mutex<HashMap<String, Session>>,
    seq: AtomicU64,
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
            (self.sink)(ended_event(status));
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

/// Opens the pseudo terminal and starts the process in it.
fn open(spec: &Spec, seq: u64, sink: Sink) -> Result<(Session, Reader), String> {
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
        .map_err(|e| format!("Claude Code を起動できません: {e}"))?;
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
    };
    let reader = Reader {
        reader,
        child,
        sink,
        pgid,
        ended,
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
    fn start(&self, id: &str, spec: &Spec, sink: Sink) -> Result<u64, String> {
        let seq = self.inner.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let (session, reader) = open(spec, seq, sink)?;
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

    /// Ends every process group and waits for them (the app ends).
    pub fn close_all(&self) {
        let sessions: Vec<Session> = self.inner.lock().drain().map(|(_, s)| s).collect();
        let groups: Vec<_> = sessions.iter().map(|s| (s.pgid, s.ended.clone())).collect();
        stop_groups(&groups, GRACE);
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

/// What a start needs: the files written and the sign-in read.
fn prepare(
    config: &Path,
    exe: &Path,
    builtin_tools: bool,
    permission_mode: ClaudeCodePermissionMode,
    prompt: Option<String>,
    (cols, rows): (u16, u16),
) -> Result<Spec, String> {
    check_permission_mode(builtin_tools, permission_mode)?;
    let mcp = checked_mcp_binary(exe)?;
    let claude = claude_path()?;
    let connection = claude_auth::load_connection(config)?;
    let script = write_files(config, &claude, &mcp, builtin_tools, permission_mode)?;
    Ok(Spec {
        program: "/bin/sh".to_owned(),
        args: launch_args(&script, prompt),
        cwd: claude_code_dir(config),
        env: connection.env(),
        cols,
        rows,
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

/// Starts Claude Code in a pseudo terminal for the pane `id`: its output and its end go through `channel`. `builtin_tools` leaves Claude Code's own tools on (the screens give it only the tools of `tsunagiai-mcp` otherwise), `permission_mode` is `manual` or `auto` (#1074: for the calendar pane, with the calendar tools only); `auto` with `builtin_tools` is refused,
/// and `prompt` is its first instruction (A-36, #976, #1293: passed as `--append-system-prompt {prompt}`, so it is not shown in the terminal). A failure is the message the pane shows. An `id` that has a process is ended first. The answer is the number of this start, which `claude_code_close` takes with the id.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn claude_code_start(
    app: AppHandle,
    sessions: State<'_, ClaudeCode>,
    id: String,
    viewport: OrcaViewport,
    builtin_tools: bool,
    permission_mode: ClaudeCodePermissionMode,
    prompt: Option<String>,
    channel: Channel<ClaudeCodeEvent>,
) -> Result<u64, String> {
    check_id(&id)?;
    let size = check_size(viewport)?;
    let prompt = pane_prompt(prompt)?;
    let config = crate::auth::config_dir(&app)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let sessions = sessions.inner().clone();
    tokio::task::spawn_blocking(move || {
        let spec = prepare(&config, &exe, builtin_tools, permission_mode, prompt, size)?;
        let sink: Sink = Box::new(move |event| channel.send(event).is_ok());
        sessions.start(&id, &spec, sink)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Types `text` into the pane `id`, as it is (no Enter is added).
#[tauri::command]
pub async fn claude_code_input(
    sessions: State<'_, ClaudeCode>,
    id: String,
    text: String,
) -> Result<(), String> {
    check_id(&id)?;
    check_input(&text)?;
    sessions.input(&id, text);
    Ok(())
}

/// The new size of the pane `id` in cells.
#[tauri::command]
pub async fn claude_code_resize(
    sessions: State<'_, ClaudeCode>,
    id: String,
    viewport: OrcaViewport,
) -> Result<(), String> {
    check_id(&id)?;
    let (cols, rows) = check_size(viewport)?;
    sessions.resize(&id, cols, rows)
}

/// Ends the process of the pane `id` that `launch` (the answer of `claude_code_start`) started (the pane is closed); a process that a later start made stays.
#[tauri::command]
pub async fn claude_code_close(
    sessions: State<'_, ClaudeCode>,
    id: String,
    launch: u64,
) -> Result<(), String> {
    check_id(&id)?;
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
    fn the_mcp_config_passes_the_arguments_and_nothing_else_changes() {
        let config: serde_json::Value = serde_json::from_str(&mcp_config(
            Path::new("/app/tsunagiai-mcp"),
            &["--calendar"],
        ))
        .unwrap();
        assert_eq!(
            config,
            serde_json::json!({"mcpServers": {"tsunagiai": {
                "command": "/app/tsunagiai-mcp",
                "args": ["--calendar"]
            }}})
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
        for builtin_tools in [false, true] {
            assert_eq!(check_permission_mode(builtin_tools, Manual), Ok(()));
        }
        assert_eq!(check_permission_mode(false, Auto), Ok(()));
        assert!(check_permission_mode(true, Auto)
            .unwrap_err()
            .contains("ツール"));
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
    fn a_panes_first_instruction_is_the_one_value_of_append_system_prompt_whatever_it_holds() {
        assert_eq!(launch_args(Path::new("/c/start.sh"), None), ["/c/start.sh"]);
        let prompt = "> 環境: local / a'b \"c\" $(x) `y`; -z\n".to_owned();
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), Some(prompt.clone())),
            [
                "/c/start.sh".to_owned(),
                "--append-system-prompt".to_owned(),
                prompt
            ]
        );
        // A text that starts with `-` is still the value of the flag, and nothing follows it.
        let dashed = "--bogus -p x".to_owned();
        assert_eq!(
            launch_args(Path::new("/c/start.sh"), Some(dashed.clone())).last(),
            Some(&dashed)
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
            ended_text(Ok(ExitStatus::with_exit_code(0))),
            "Claude Code が終わりました"
        );
        assert_eq!(
            ended_text(Ok(ExitStatus::with_exit_code(3))),
            "Claude Code が終わりました（終了コード 3）"
        );
    }

    #[test]
    fn only_an_exit_with_the_code_0_is_a_clean_end() {
        use portable_pty::ExitStatus;
        let clean = |status| match ended_event(status) {
            ClaudeCodeEvent::Ended { clean, .. } => clean,
            other => panic!("{other:?}"),
        };
        assert!(clean(Ok(ExitStatus::with_exit_code(0))));
        assert!(!clean(Ok(ExitStatus::with_exit_code(3))));
        assert!(!clean(Ok(ExitStatus::with_signal("Terminated"))));
        assert!(!clean(Err(std::io::Error::other("no status"))));
    }

    #[test]
    fn agy_locations_checks_home_local_bin_first_then_path() {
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
        code.start("a", &spec("printf 'こんにちは\\n'; exit 3"), sink)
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
        code.start("a", &run, sink).unwrap();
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
    fn typed_keys_reach_the_terminal() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        code.start("a", &spec("read line; echo \"got:$line\""), sink)
            .unwrap();
        code.input("a", "hello\r".to_owned());
        let (text, _) = until(&rx, "got:hello");
        assert!(text.contains("got:hello"), "{text:?}");
    }

    #[test]
    fn the_size_the_pane_gives_is_the_size_of_the_terminal() {
        let code = ClaudeCode::default();
        let (sink, rx) = collecting();
        code.start("a", &spec("stty size; read line; stty size"), sink)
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
            .start("a", &spec("sleep 30 & echo \"child:$!\"; wait"), sink)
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
        code.start("a", &spec("while true; do echo x; sleep 0.05; done"), sink)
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
        code.start("a", &spec("sleep 30"), old_sink).unwrap();
        let (sink, rx) = collecting();
        code.start("a", &spec("echo second; sleep 30"), sink)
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
        let old = code.start("a", &spec("sleep 30"), old_sink).unwrap();
        let (sink, rx) = collecting();
        let new = code
            .start("a", &spec("echo second; sleep 30"), sink)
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
        let message = code.start("a", &run, sink).unwrap_err();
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
}
