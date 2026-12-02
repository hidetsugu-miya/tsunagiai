//! The check of the MCP servers of a Claude Code child of this PC (A-37): before the child's terminal is made, `claude mcp list` is run in the child's folder the way the child starts (the owner's login shell, `direnv` when the folder has it, the same `--plugin-dir` and `--settings`), and the servers of the owner's plugins are looked up in what it prints.
//! The check never stops a launch: whatever goes wrong is an answer (`checked: false` with the reason), and a server that is not connected is a warning for the leader, which tells the owner to sign in from the child's terminal with `/mcp`.
//! What `claude mcp list` prints is data: only the names and statuses it holds are quoted, each as one line with no control character.

use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use crate::plugins::{normalize_url, PluginServer};

/// How long `claude mcp list` may run before its whole process group is killed.
const LIMIT: Duration = Duration::from_secs(30);
/// How much of its output is read.
const OUTPUT_CAP: u64 = 256 * 1024;
/// How many characters of a status are quoted.
const STATUS_LIMIT: usize = 200;
/// The shell that runs it when `SHELL` is not set.
const DEFAULT_SHELL: &str = "/bin/zsh";
/// What the shell runs: through `direnv exec .` when the folder has a `direnv` that accepts it, else the command itself. The command (`claude`, with `env CLAUDE_CONFIG_DIR=…` in front of it for a formation with a profile, so that the value is set after `direnv`) is the positional parameters, so no text of ours is read by the shell.
const SCRIPT: &str = r#"if command -v direnv >/dev/null 2>&1 && direnv exec . true >/dev/null 2>&1; then direnv exec . "$@"; else "$@"; fi"#;
/// `$0` of the script.
const SCRIPT_NAME: &str = "tsunagiai-mcp-check";

/// The command that lists the servers the way a child starts: `claude` (`env CLAUDE_CONFIG_DIR={config_dir} claude` for a formation with a profile, A-37) with the plugins' folder and the child's settings.
pub fn claude_command(plugins: &Path, settings: &Path, config_dir: Option<&Path>) -> Vec<String> {
    let prefix = config_dir.map(|dir| {
        [
            "env".to_owned(),
            format!("CLAUDE_CONFIG_DIR={}", dir.to_string_lossy()),
        ]
    });
    prefix
        .into_iter()
        .flatten()
        .chain(["claude".to_owned()])
        .chain([
            "--plugin-dir".to_owned(),
            plugins.to_string_lossy().into_owned(),
            "--settings".to_owned(),
            settings.to_string_lossy().into_owned(),
            "mcp".to_owned(),
            "list".to_owned(),
        ])
        .collect()
}

/// The arguments of the shell: a login, interactive shell (so that the owner's profile and `direnv` hook are read) that runs `SCRIPT` with `command` (`claude_command`) as its positional parameters.
pub fn shell_args(command: &[String]) -> Vec<String> {
    ["-l", "-i", "-c", SCRIPT, SCRIPT_NAME]
        .iter()
        .map(|a| (*a).to_owned())
        .chain(command.iter().cloned())
        .collect()
}

/// The shell that runs the check: `SHELL` when it is an absolute path, else `/bin/zsh`.
pub fn shell_of(shell: Option<&str>) -> String {
    shell
        .filter(|shell| shell.starts_with('/'))
        .unwrap_or(DEFAULT_SHELL)
        .to_owned()
}

/// Whether an environment variable of the leader's session is taken out of the check's: what Claude Code, `direnv` and Orca add for the leader's own terminal, and a child does not have (a child's `CLAUDE_CONFIG_DIR` is the formation's profile, which `claude_command` sets itself).
pub fn is_leader_variable(name: &str) -> bool {
    name == "CLAUDECODE"
        || name.starts_with("CLAUDE_CODE_")
        || name == "CLAUDE_CONFIG_DIR"
        || name.starts_with("DIRENV_")
        || name == "ORCA_TERMINAL_HANDLE"
}

/// A server that `claude mcp list` printed.
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    pub name: String,
    /// The address or the command, as printed.
    pub target: String,
    pub status: String,
}

/// The servers of the output of `claude mcp list`: a line `{name}: {address or command} (HTTP) - {status}`. The name is what stands before the first `: `, and holds no blank (a header and any other line are left out); the status follows the first ` - ` after `(HTTP)` or `(SSE)`, or else the last one.
pub fn parse_list(output: &str) -> Vec<Listed> {
    output
        .lines()
        .filter_map(|line| {
            let (name, rest) = line.split_once(": ")?;
            let name = name.trim();
            if name.is_empty() || name.chars().any(char::is_whitespace) {
                return None;
            }
            let split = ["(HTTP) - ", "(SSE) - "]
                .iter()
                .find_map(|kind| rest.find(kind).map(|at| (at, at + kind.len())))
                .or_else(|| rest.rfind(" - ").map(|at| (at, at + 3)))?;
            Some(Listed {
                name: name.to_owned(),
                target: rest[..split.0].trim().to_owned(),
                status: rest[split.1..].trim().to_owned(),
            })
        })
        .collect()
}

/// Whether a printed status says the server is connected (`✔ Connected`, `✓ Connected`); `Failed to connect` and `Needs authentication` are not.
fn is_connected(status: &str) -> bool {
    status.trim().ends_with("Connected")
}

/// A status as it is quoted: one line, with each control, hidden or line-separator character a space, at most 200 characters.
pub fn clean_status(status: &str) -> String {
    let line: String = status
        .chars()
        .map(|c| {
            if crate::formation::hidden_char(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    line.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(STATUS_LIMIT)
        .collect()
}

/// What the check says of the servers of the plugins: `servers` (each `{name, connected, status}`), and `warnings`, one sentence for each server that is not connected.
#[derive(Debug, PartialEq)]
pub struct Judged {
    pub servers: Vec<Value>,
    pub warnings: Vec<String>,
}

/// Each server of `expected` against what `listed`: it is connected when its own line (the line of its name) says so, or, when it has no line of its own, when another line with the same address does (a project's server that the plugin's replaces). The status is the one of its own line, else of the line with the same address that is connected, else of the one with the same address, else it says that no line was printed.
pub fn judge(expected: &[PluginServer], listed: &[Listed]) -> Judged {
    let mut servers = Vec::new();
    let mut warnings = Vec::new();
    for server in expected {
        let own = listed.iter().find(|l| l.name == server.name);
        let same_url = |l: &&Listed| {
            server
                .url
                .as_deref()
                .is_some_and(|url| normalize_url(&l.target) == normalize_url(url))
        };
        let found = own.or_else(|| {
            listed
                .iter()
                .filter(same_url)
                .find(|l| is_connected(&l.status))
        });
        let found = found.or_else(|| listed.iter().find(|l| same_url(l)));
        let (connected, status) = match found {
            Some(l) => (is_connected(&l.status), clean_status(&l.status)),
            None => (false, "一覧にありません".to_owned()),
        };
        servers.push(json!({"name": server.name, "connected": connected, "status": status}));
        if !connected {
            warnings.push(format!(
                "{} がつながっていません。オーナーが子の端末の /mcp からサインインしてください",
                clean_status(&server.name)
            ));
        }
    }
    Judged { servers, warnings }
}

/// The answer of a check that was not made: `{checked: false, reason}`.
pub fn unchecked(reason: &str) -> Value {
    json!({"checked": false, "reason": reason})
}

/// The answer of a check that was made: `{checked: true, servers, warnings}`.
pub fn report(judged: Judged) -> Value {
    json!({"checked": true, "servers": judged.servers, "warnings": judged.warnings})
}

/// What `launch` answers for the MCP servers of a child of this PC, from the output of `claude mcp list` (or why there is none): a plugin with no server gives nothing to check, and an output with no server line is no answer.
pub fn answer(expected: &[PluginServer], output: Result<String, String>) -> Value {
    if expected.is_empty() {
        return report(Judged {
            servers: Vec::new(),
            warnings: Vec::new(),
        });
    }
    match output {
        Err(reason) => unchecked(&reason),
        Ok(text) => {
            let listed = parse_list(&text);
            if listed.is_empty() {
                unchecked("claude mcp list の出力にサーバーの行がありませんでした")
            } else {
                report(judge(expected, &listed))
            }
        }
    }
}

/// Runs `claude mcp list` in `folder` through the owner's login shell and answers what it printed. The environment is the app's without what the leader's session adds (`is_leader_variable`), stdin is closed, and the shell is the leader of a session of its own (so a process group of its own, and no controlling terminal), whose group is killed as a whole when the shell ends or after `LIMIT`. Blocks, for `LIMIT` at most.
pub fn run(
    folder: &Path,
    plugins: &Path,
    settings: &Path,
    config_dir: Option<&Path>,
) -> Result<String, String> {
    let shell = shell_of(std::env::var("SHELL").ok().as_deref());
    let mut command = Command::new(&shell);
    command
        .args(shell_args(&claude_command(plugins, settings, config_dir)))
        .current_dir(folder);
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(is_leader_variable) {
            command.env_remove(&name);
        }
    }
    run_command(command, LIMIT)
}

/// Runs `command` with stdin closed and its output read, as the leader of a session of its own (`setsid`), and answers what it printed when it succeeded. `process_group(0)` alone is not enough: the shell would keep the controlling terminal of `tsunagiai-mcp`, which the leader's session holds, and an interactive shell in a group that is not the terminal's foreground group is stopped by SIGTTIN or SIGTTOU until the limit. A session leader is a group leader too, so the group of `pid` stays what is killed: as a whole when the command has ended (a process that it started in the background and left running would hold the pipe open, and the read would not end), and after `limit` when it has not ended; the whole wait, the read included, is bound by `limit`.
fn run_command(mut command: Command, limit: Duration) -> Result<String, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `setsid` is async-signal-safe and touches no memory of ours; it runs in the child between `fork` and `exec`, where it cannot fail with EPERM because the child is not a group leader yet.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let program = command.get_program().to_string_lossy().into_owned();
    let mut child = command
        .spawn()
        .map_err(|e| format!("{program} を起動できませんでした: {e}"))?;
    let pid = child.id();
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Err("出力を読めませんでした".to_owned());
    };
    // The output is read on a thread, so that a full pipe never stops the process before the limit. The text is handed over a channel and the thread is never joined: a process that left its group still holds the pipe, and the wait for the text ends at the limit all the same.
    let (sender, received) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = (&mut stdout).take(OUTPUT_CAP).read_to_end(&mut text);
        let _ = sender.send(String::from_utf8_lossy(&text).into_owned());
        let _ = std::io::copy(&mut stdout, &mut std::io::sink());
    });
    let begun = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if begun.elapsed() >= limit => break None,
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => {
                kill_group(pid, &mut child);
                return Err(format!("待てませんでした: {e}"));
            }
        }
    };
    kill_group(pid, &mut child);
    let timed_out = || {
        format!(
            "{} 秒たっても終わらなかったので、確かめていません",
            limit.as_secs()
        )
    };
    let Some(status) = status else {
        return Err(timed_out());
    };
    let text = received
        .recv_timeout(limit.saturating_sub(begun.elapsed()))
        .map_err(|_| timed_out())?;
    if status.success() {
        Ok(text)
    } else {
        Err(format!(
            "claude mcp list が失敗しました（終了コード {}）",
            status
                .code()
                .map_or_else(|| "なし".to_owned(), |c| c.to_string())
        ))
    }
}

/// Kills the process group that `pid` leads, and the child itself, then waits for it.
fn kill_group(pid: u32, child: &mut std::process::Child) {
    #[cfg(unix)]
    if let Ok(pgid) = i32::try_from(pid) {
        // SAFETY: `kill` with a negative pid only sends a signal to a group; it touches no memory of ours.
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
    }
    #[cfg(not(unix))]
    let _ = pid;
    let _ = child.kill();
    let _ = child.wait();
}

/// `run` and `answer` for the child at `folder`: the answer `launch` gives as `mcp`. A plugin folder with no server is not run.
pub fn check(folder: &Path, plugins: &Path, settings: &Path, config_dir: Option<&Path>) -> Value {
    let expected = crate::plugins::plugin_servers(plugins);
    if expected.is_empty() {
        return answer(&expected, Ok(String::new()));
    }
    answer(&expected, run(folder, plugins, settings, config_dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "Checking MCP server health...\n\nplugin:wonder-tech:figma: https://mcp.figma.com/mcp (HTTP) - ! Needs authentication\natlassian: https://mcp.atlassian.com/v2/mcp (HTTP) - ✔ Connected\nplugin:wonder-tech:atlassian: https://mcp.atlassian.com/v2/mcp/ (HTTP) - ⏸ Pending approval (run `claude` to approve)\nlocal: npx -y some-server - ✓ Connected\nbroken: https://b.test/mcp (SSE) - ✗ Failed to connect\n";

    fn server(name: &str, url: Option<&str>) -> PluginServer {
        PluginServer {
            name: name.to_owned(),
            url: url.map(str::to_owned),
        }
    }

    #[test]
    fn the_lines_of_mcp_list_are_read_by_name_address_and_status() {
        let listed = parse_list(SAMPLE);
        let names: Vec<&str> = listed.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "plugin:wonder-tech:figma",
                "atlassian",
                "plugin:wonder-tech:atlassian",
                "local",
                "broken"
            ]
        );
        assert_eq!(
            listed[0],
            Listed {
                name: "plugin:wonder-tech:figma".to_owned(),
                target: "https://mcp.figma.com/mcp".to_owned(),
                status: "! Needs authentication".to_owned(),
            }
        );
        assert_eq!(listed[1].status, "✔ Connected");
        assert_eq!(
            listed[2].status,
            "⏸ Pending approval (run `claude` to approve)"
        );
        // A server started by a command has no kind in brackets: the last ` - ` splits it.
        assert_eq!(listed[3].target, "npx -y some-server");
        assert_eq!(listed[3].status, "✓ Connected");
        assert_eq!(listed[4].target, "https://b.test/mcp");
        for none in [
            "",
            "Checking MCP server health...",
            "a b: c (HTTP) - d",
            ": x - y",
            "name: no status",
        ] {
            assert!(parse_list(none).is_empty(), "{none:?}");
        }
    }

    #[test]
    fn a_status_is_connected_only_when_it_says_connected() {
        for yes in ["✔ Connected", "✓ Connected", "Connected"] {
            assert!(is_connected(yes), "{yes}");
        }
        for no in [
            "! Needs authentication",
            "✗ Failed to connect",
            "⏸ Pending approval (run `claude` to approve)",
            "",
        ] {
            assert!(!is_connected(no), "{no}");
        }
    }

    #[test]
    fn a_server_is_connected_by_its_own_line_or_by_a_connected_line_with_its_address() {
        let listed = parse_list(SAMPLE);
        let expected = [
            // Its own line says that it needs a sign in.
            server(
                "plugin:wonder-tech:figma",
                Some("https://mcp.figma.com/mcp"),
            ),
            // Its own line is pending, but that is the one that counts.
            server(
                "plugin:wonder-tech:atlassian",
                Some("https://mcp.atlassian.com/v2/mcp"),
            ),
            // No line of its own: the project's server of the same address is connected.
            server(
                "plugin:other:atlassian",
                Some("https://mcp.atlassian.com/v2/mcp/"),
            ),
            // No line and no address that matches.
            server("plugin:other:gone", Some("https://gone.test/mcp")),
            server("plugin:other:cmd", None),
        ];
        let judged = judge(&expected, &listed);
        let states: Vec<(&str, bool, &str)> = judged
            .servers
            .iter()
            .map(|s| {
                (
                    s["name"].as_str().unwrap(),
                    s["connected"].as_bool().unwrap(),
                    s["status"].as_str().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            states,
            [
                ("plugin:wonder-tech:figma", false, "! Needs authentication"),
                (
                    "plugin:wonder-tech:atlassian",
                    false,
                    "⏸ Pending approval (run `claude` to approve)"
                ),
                ("plugin:other:atlassian", true, "✔ Connected"),
                ("plugin:other:gone", false, "一覧にありません"),
                ("plugin:other:cmd", false, "一覧にありません"),
            ]
        );
        assert_eq!(judged.warnings.len(), 4);
        assert!(judged.warnings[0].starts_with("plugin:wonder-tech:figma がつながっていません"));
        assert!(judged.warnings[0].contains("/mcp"));
    }

    #[test]
    fn a_status_is_one_line_without_control_characters_and_at_most_200_characters() {
        assert_eq!(
            clean_status("a\n\tb\u{1b}[31m  c\u{200b}d\u{2028}e"),
            "a b [31m c d e"
        );
        assert_eq!(clean_status("あ".repeat(500).as_str()).chars().count(), 200);
        assert_eq!(clean_status(" \n "), "");
    }

    #[test]
    fn the_answer_says_why_a_check_was_not_made_and_makes_none_for_a_plugin_with_no_server() {
        let expected = [server("plugin:p:figma", Some("https://mcp.figma.com/mcp"))];
        assert_eq!(
            answer(&expected, Err("時間切れ".to_owned())),
            json!({"checked": false, "reason": "時間切れ"})
        );
        let empty = answer(&expected, Ok("Checking...\n".to_owned()));
        assert_eq!(empty["checked"], false);
        assert!(empty["reason"].as_str().unwrap().contains("出力"));
        let ok = answer(
            &expected,
            Ok("plugin:p:figma: https://mcp.figma.com/mcp (HTTP) - ✔ Connected\n".to_owned()),
        );
        assert_eq!(
            ok,
            json!({
                "checked": true,
                "servers": [{"name": "plugin:p:figma", "connected": true, "status": "✔ Connected"}],
                "warnings": []
            })
        );
        // Nothing is run for it, and nothing is wrong.
        assert_eq!(
            answer(&[], Err("not read".to_owned())),
            json!({"checked": true, "servers": [], "warnings": []})
        );
    }

    #[test]
    fn the_shell_runs_a_fixed_script_and_gets_the_command_as_its_own_arguments() {
        let args = claude_command(
            Path::new("/p/it's here"),
            Path::new("/c/settings x.json"),
            None,
        );
        assert_eq!(
            args,
            [
                "claude",
                "--plugin-dir",
                "/p/it's here",
                "--settings",
                "/c/settings x.json",
                "mcp",
                "list"
            ]
        );
        let shell = shell_args(&args);
        assert_eq!(&shell[..3], ["-l", "-i", "-c"]);
        assert_eq!(shell[3], SCRIPT);
        assert_eq!(shell[4], SCRIPT_NAME);
        assert_eq!(&shell[5..], &args[..]);
        // The script holds no path of ours: they are read as `"$@"`.
        assert!(!SCRIPT.contains("/p/") && SCRIPT.matches("\"$@\"").count() == 2);
        assert!(SCRIPT.contains("direnv exec . true") && SCRIPT.contains("direnv exec . \"$@\""));
    }

    #[test]
    fn a_profile_is_set_by_env_after_direnv_and_the_script_stays_the_same() {
        let with = claude_command(
            Path::new("/p"),
            Path::new("/c/s.json"),
            Some(Path::new("/h/it's here/.config/claude/profiles/gamma")),
        );
        assert_eq!(
            with,
            [
                "env",
                "CLAUDE_CONFIG_DIR=/h/it's here/.config/claude/profiles/gamma",
                "claude",
                "--plugin-dir",
                "/p",
                "--settings",
                "/c/s.json",
                "mcp",
                "list"
            ]
        );
        // The value is a positional parameter, never part of the script.
        let shell = shell_args(&with);
        assert_eq!(shell[3], SCRIPT);
        assert_eq!(&shell[5..], &with[..]);
        assert!(!SCRIPT.contains("CLAUDE_CONFIG_DIR"));
        // With no profile nothing of it is passed.
        let none = claude_command(Path::new("/p"), Path::new("/c/s.json"), None);
        assert!(none.iter().all(|a| !a.contains("CLAUDE_CONFIG_DIR")));
    }

    #[test]
    fn the_shell_is_the_owners_when_it_is_an_absolute_path() {
        assert_eq!(
            shell_of(Some("/opt/homebrew/bin/fish")),
            "/opt/homebrew/bin/fish"
        );
        for bad in [None, Some(""), Some("zsh"), Some("-c")] {
            assert_eq!(shell_of(bad), "/bin/zsh", "{bad:?}");
        }
    }

    #[test]
    fn what_the_leaders_session_adds_is_taken_out_of_the_environment() {
        for out in [
            "CLAUDECODE",
            "CLAUDE_CODE_ENTRYPOINT",
            "CLAUDE_CODE_SSE_PORT",
            "CLAUDE_CONFIG_DIR",
            "DIRENV_DIR",
            "DIRENV_DIFF",
            "ORCA_TERMINAL_HANDLE",
        ] {
            assert!(is_leader_variable(out), "{out}");
        }
        for kept in [
            "HOME",
            "PATH",
            "SHELL",
            "CLAUDE",
            "CLAUDECODEX",
            "ORCA_HOME",
            "MY_DIRENV_X",
        ] {
            assert!(!is_leader_variable(kept), "{kept}");
        }
    }

    /// A command of `/bin/sh` alone: no HOME, no `claude`.
    #[cfg(unix)]
    fn sh(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    #[cfg(unix)]
    #[test]
    fn a_process_the_shell_left_in_the_background_does_not_hold_the_read_past_the_end_of_the_shell()
    {
        let begun = Instant::now();
        let got = run_command(sh("sleep 30 & echo listed"), Duration::from_secs(20));
        assert_eq!(got.as_deref(), Ok("listed\n"));
        assert!(
            begun.elapsed() < Duration::from_secs(10),
            "{:?}",
            begun.elapsed()
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_that_does_not_end_is_stopped_at_the_limit_with_its_group() {
        let begun = Instant::now();
        let err = run_command(sh("sleep 30; echo late"), Duration::from_secs(1)).unwrap_err();
        assert!(err.contains("1 秒たっても終わらなかった"), "{err}");
        assert!(
            begun.elapsed() < Duration::from_secs(10),
            "{:?}",
            begun.elapsed()
        );
    }

    /// Whether the shell of `run_command` can open `/dev/tty`, which only a process with a controlling terminal can.
    #[cfg(unix)]
    const TTY_PROBE: &str = "if (exec 3</dev/tty) 2>/dev/null; then echo tty; else echo notty; fi";

    #[cfg(unix)]
    #[test]
    fn the_shell_is_the_leader_of_its_process_group() {
        // The shell is the leader of its process group, so that `kill_group` reaches what it started.
        let got = run_command(sh("echo $$; ps -o pgid= -p $$"), Duration::from_secs(10)).unwrap();
        let mut lines = got.lines().map(str::trim);
        let pid = lines.next().unwrap();
        assert_eq!(lines.next(), Some(pid), "{got}");
    }

    #[cfg(unix)]
    #[test]
    fn the_shell_has_no_controlling_terminal_when_the_caller_has_one() {
        use portable_pty::{native_pty_system, CommandBuilder, PtySize};
        const MARK: &str = "TSUNAGIAI_TEST_CTTY_CHILD";
        let test =
            "formation_mcp::tests::the_shell_has_no_controlling_terminal_when_the_caller_has_one";
        if std::env::var_os(MARK).is_some() {
            // The copy of this test that runs with a pseudo terminal as its controlling terminal.
            let got = run_command(sh(TTY_PROBE), Duration::from_secs(20));
            println!("PROBE:{}", got.unwrap_or_else(|e| e).trim());
            return;
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut builder = CommandBuilder::new(std::env::current_exe().unwrap());
        builder.args([test, "--exact", "--nocapture", "--test-threads=1"]);
        builder.env(MARK, "1");
        let mut child = pair.slave.spawn_command(builder).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut out = Vec::new();
        let mut buf = [0_u8; 4096];
        // The read ends with an error or 0 when the copy has ended and the slave side is closed.
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
        }
        child.wait().unwrap();
        let out = String::from_utf8_lossy(&out);
        assert!(out.contains("PROBE:notty"), "{out}");
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_that_fails_is_an_answer_with_its_exit_code() {
        let err = run_command(sh("echo x; exit 3"), Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("終了コード 3"), "{err}");
    }

    #[test]
    fn a_shell_that_cannot_be_started_is_an_answer_and_not_a_panic() {
        let dir = std::env::temp_dir();
        let err = {
            // `run` reads `SHELL`; a folder that is not there fails the start the same way.
            run(
                &dir.join("tsunagiai-mcp-check-missing-folder"),
                &dir,
                &dir,
                None,
            )
            .unwrap_err()
        };
        assert!(err.contains("起動できませんでした"), "{err}");
    }
}
