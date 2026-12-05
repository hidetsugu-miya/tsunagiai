//! One read of the worktree answers all of it, by a script of `sh` run in the worktree on the route of the project. When a service of compose mounts the worktree, it is run again by `docker compose exec -T` in the service, where the server would run (the container that does not run is told as `containerDown`). The start of a server of a language whose settings hold no `command` uses the same table and script (`auto_command`), without the marks.

use std::collections::HashMap;

use serde::Serialize;
use tauri::AppHandle;
#[cfg(test)]
use ts_rs::TS;

use super::{
    candidates, check_worktree, choose, collect, has_ruby_lsp, route_of, run_on, settings_of,
    shell_quote, Launch, LspCandidate, LspServerSettings, Route, READ_MAX, RUBY,
};
use crate::{
    auth::config_dir,
    orca_files::check_worktree_of_project,
    orca_icon::language_icon,
    ssh::{failure, Ran},
};

const NOT_PROBED: &str = "言語サーバーを調べられません";
const TOO_LARGE: &str = "言語サーバーの調べが大きすぎます";
const NOT_UTF8: &str = "言語サーバーの調べが UTF-8 ではありません";

/// `probe` is none when the command is not tested (ruby-lsp: the `Gemfile.lock` says it).
pub struct Tool {
    pub name: &'static str,
    pub probe: Option<&'static str>,
    pub command: &'static str,
}

pub struct Known {
    pub language: &'static str,
    pub title: &'static str,
    pub marks: &'static [&'static str],
    pub tools: &'static [Tool],
}

const TYPESCRIPT_SERVERS: &[Tool] = &[
    Tool {
        name: "typescript-language-server",
        probe: Some("[ -x node_modules/.bin/typescript-language-server ]"),
        command: "node_modules/.bin/typescript-language-server --stdio",
    },
    Tool {
        name: "typescript-language-server",
        probe: Some("command -v typescript-language-server"),
        command: "typescript-language-server --stdio",
    },
];

pub const TABLE: &[Known] = &[
    Known {
        language: RUBY,
        title: "Ruby",
        marks: &["Gemfile.lock"],
        tools: &[Tool {
            name: "ruby-lsp",
            probe: None,
            command: "bundle exec ruby-lsp",
        }],
    },
    Known {
        language: "rust",
        title: "Rust",
        marks: &["Cargo.toml"],
        tools: &[Tool {
            name: "rust-analyzer",
            probe: Some("command -v rust-analyzer"),
            command: "rust-analyzer",
        }],
    },
    Known {
        language: "typescript",
        title: "TypeScript",
        marks: &["package.json", "tsconfig.json"],
        tools: TYPESCRIPT_SERVERS,
    },
    Known {
        language: "javascript",
        title: "JavaScript",
        marks: &["package.json", "tsconfig.json"],
        tools: TYPESCRIPT_SERVERS,
    },
    Known {
        language: "go",
        title: "Go",
        marks: &["go.mod"],
        tools: &[Tool {
            name: "gopls",
            probe: Some("command -v gopls"),
            command: "gopls",
        }],
    },
    Known {
        language: "python",
        title: "Python",
        marks: &["pyproject.toml", "requirements.txt"],
        tools: &[
            Tool {
                name: "pyright",
                probe: Some("command -v pyright-langserver"),
                command: "pyright-langserver --stdio",
            },
            Tool {
                name: "pylsp",
                probe: Some("command -v pylsp"),
                command: "pylsp",
            },
        ],
    },
];

pub fn known(language: &str) -> Option<&'static Known> {
    TABLE.iter().find(|known| known.language == language)
}

fn title_of(language: &str) -> &str {
    known(language).map_or(language, |known| known.title)
}

impl Known {
    pub fn default_name(&self) -> &'static str {
        self.tools[0].name
    }

    fn needs_probe(&self) -> bool {
        self.tools.iter().any(|tool| tool.probe.is_some())
    }

    /// In a container that does not run nothing can be asked, so the first one is taken, and the start says that the container is down.
    fn pick(&self, reach: &Reach) -> Option<&'static Tool> {
        match reach {
            Reach::Down => self.tools.first(),
            Reach::Up(probe) => self.tools.iter().find(|tool| {
                tool.probe.is_none() || probe.have.iter().any(|have| have == tool.command)
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Place {
    Host,
    Compose { service: String, mount: String },
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Probe {
    marks: Vec<String>,
    have: Vec<String>,
    lock: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Reach {
    Down,
    Up(Probe),
}

/// Only text of the table is in it.
fn probe_script(marks: bool) -> String {
    let mut parts: Vec<String> = Vec::new();
    if marks {
        let mut seen: Vec<&str> = Vec::new();
        for mark in TABLE.iter().flat_map(|known| known.marks) {
            if !seen.contains(mark) {
                seen.push(mark);
                parts.push(format!(
                    "if [ -f {mark} ]; then printf '%s\\n' 'mark {mark}'; fi"
                ));
            }
        }
        parts.push(
            "if [ -f Gemfile.lock ]; then grep ruby-lsp Gemfile.lock | sed 's/^/lock /'; fi"
                .to_owned(),
        );
    }
    let mut seen: Vec<&str> = Vec::new();
    for tool in TABLE.iter().flat_map(|known| known.tools) {
        if let Some(probe) = tool.probe {
            if !seen.contains(&tool.command) {
                seen.push(tool.command);
                parts.push(format!(
                    "if {probe} >/dev/null 2>&1; then printf '%s\\n' 'have {}'; fi",
                    tool.command
                ));
            }
        }
    }
    format!("{{ {}; true; }}", parts.join("; "))
}

fn parse_probe(text: &str) -> Probe {
    let mut probe = Probe::default();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(mark) = line.strip_prefix("mark ") {
            probe.marks.push(mark.to_owned());
        } else if let Some(command) = line.strip_prefix("have ") {
            probe.have.push(command.to_owned());
        } else if let Some(rest) = line.strip_prefix("lock ") {
            probe.lock.push_str(rest);
            probe.lock.push('\n');
        }
    }
    probe
}

/// Matches `Cannot connect to the Docker daemon` and `Is the docker daemon running?`: nothing runs then, as with a container that is down. Only the last line is read, as `container_down` does.
fn docker_unreachable(stderr: &str) -> bool {
    let last = stderr
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default()
        .to_lowercase();
    last.contains("cannot connect to the docker daemon") || last.contains("docker daemon running")
}

pub fn probe(
    run: &mut impl FnMut(&str, usize) -> Result<Ran, String>,
    place: &Place,
    marks: bool,
) -> Result<Reach, String> {
    let script = probe_script(marks);
    let command = match place {
        Place::Host => script,
        Place::Compose { service, mount } => format!(
            "docker compose exec -T -w {} {} sh -c {}",
            shell_quote(mount),
            shell_quote(service),
            shell_quote(&script)
        ),
    };
    let ran = run(&command, READ_MAX + 1)?;
    if ran.code != Some(0) {
        if matches!(place, Place::Compose { .. })
            && (super::server::container_down(&ran.stderr) || docker_unreachable(&ran.stderr))
        {
            return Ok(Reach::Down);
        }
        return Err(failure(&ran, NOT_PROBED));
    }
    if ran.stdout.len() > READ_MAX {
        return Err(TOO_LARGE.into());
    }
    let text = String::from_utf8(ran.stdout).map_err(|_| NOT_UTF8)?;
    Ok(Reach::Up(parse_probe(&text)))
}

/// The command has no `docker compose exec` in front: `resolve` puts it on. `cache` keeps what each place answered, so that servers of one worktree ask it once.
pub fn auto_command(
    run: &mut impl FnMut(&str, usize) -> Result<Ran, String>,
    launch: &Launch,
    settings: &LspServerSettings,
    cache: &mut HashMap<Place, Reach>,
) -> Result<Option<String>, String> {
    if settings.command.is_some() {
        return Ok(None);
    }
    let Some(known) = known(&settings.language) else {
        return Ok(None);
    };
    let place = match launch {
        Launch::Compose(found) => match choose(found, settings) {
            Some(chosen) => Place::Compose {
                service: chosen.service.clone(),
                mount: chosen.mount.clone(),
            },
            None => return Ok(None),
        },
        Launch::Host => Place::Host,
        Launch::Unavailable => return Ok(None),
    };
    if !known.needs_probe() {
        return Ok(known.tools.first().map(|tool| tool.command.to_owned()));
    }
    if !cache.contains_key(&place) {
        let reach = probe(run, &place, false)?;
        cache.insert(place.clone(), reach);
    }
    Ok(known
        .pick(&cache[&place])
        .map(|tool| tool.command.to_owned()))
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LspFoundPlace {
    Host,
    Compose { service: String },
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum LspFoundState {
    Found,
    Missing,
    ContainerDown,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct LspFound {
    pub language: String,
    pub name: String,
    #[cfg_attr(test, ts(optional = nullable))]
    pub command: Option<String>,
    pub place: LspFoundPlace,
    pub mount: String,
    pub state: LspFoundState,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct LspLanguageLook {
    pub language: String,
    pub title: String,
    #[cfg_attr(test, ts(optional = nullable))]
    pub icon: Option<String>,
}

fn looks_of(languages: Vec<String>) -> Vec<LspLanguageLook> {
    languages
        .into_iter()
        .map(|language| LspLanguageLook {
            title: title_of(&language).to_owned(),
            icon: language_icon(&language).map(str::to_owned),
            language,
        })
        .collect()
}

#[tauri::command]
pub fn lsp_language_looks() -> Vec<LspLanguageLook> {
    looks_of(crate::orca_language::languages())
}

fn marked(known: &Known, host: &Probe) -> bool {
    if known.language == RUBY {
        has_ruby_lsp(&host.lock)
    } else {
        known
            .marks
            .iter()
            .any(|mark| host.marks.iter().any(|seen| seen == mark))
    }
}

/// The servers run in the first service of `compose` when there is one, else on the host. The marks are the files of the worktree, which the service mounts, so they are read once, on the host.
pub fn found_from(
    worktree: &str,
    compose: &[LspCandidate],
    host: &Probe,
    container: Option<&Reach>,
) -> Vec<LspFound> {
    let service = compose.first();
    TABLE
        .iter()
        .filter(|known| marked(known, host))
        .map(|known| {
            let (place, mount, reach) = match (service, container) {
                (Some(candidate), Some(reach)) => (
                    LspFoundPlace::Compose {
                        service: candidate.service.clone(),
                    },
                    candidate.mount.clone(),
                    reach.clone(),
                ),
                _ => (
                    LspFoundPlace::Host,
                    worktree.to_owned(),
                    Reach::Up(host.clone()),
                ),
            };
            let tool = known.pick(&reach);
            let (name, command, state) = match (&reach, tool) {
                (Reach::Down, _) => (known.default_name(), None, LspFoundState::ContainerDown),
                (Reach::Up(_), Some(tool)) => (
                    tool.name,
                    Some(match &place {
                        LspFoundPlace::Host => tool.command.to_owned(),
                        LspFoundPlace::Compose { service } => format!(
                            "docker compose exec -T -w {} {} {}",
                            shell_quote(&mount),
                            shell_quote(service),
                            tool.command
                        ),
                    }),
                    LspFoundState::Found,
                ),
                (Reach::Up(_), None) => (known.default_name(), None, LspFoundState::Missing),
            };
            LspFound {
                language: known.language.to_owned(),
                name: name.to_owned(),
                command,
                place,
                mount,
                state,
            }
        })
        .collect()
}

pub fn detect_with(
    dir: &std::path::Path,
    environment: Option<&str>,
    project: &str,
    worktree: &str,
    mut run: impl FnMut(&Route, &str, &str, usize) -> Result<Ran, String>,
) -> Result<Vec<LspFound>, String> {
    check_worktree(worktree)?;
    let settings = settings_of(dir, environment, project)?;
    let route = route_of(environment, project, &settings)?;
    let mut here = |command: &str, limit: usize| run(&route, worktree, command, limit);
    let inputs = collect(&mut here, worktree, false)?;
    let services = match &inputs.compose {
        Some(config) => candidates(worktree, config)?,
        None => Vec::new(),
    };
    let host = match probe(&mut here, &Place::Host, true)? {
        Reach::Up(host) => host,
        Reach::Down => Probe::default(),
    };
    // The service is asked only when a language of the worktree has a command to look for (ruby's is not looked for): the others take the host's answer, which `found_from` does not read for them.
    let needed = TABLE
        .iter()
        .any(|known| marked(known, &host) && known.needs_probe());
    let container = match services.first() {
        Some(first) if needed => Some(probe(
            &mut here,
            &Place::Compose {
                service: first.service.clone(),
                mount: first.mount.clone(),
            },
            false,
        )?),
        Some(_) => Some(Reach::Up(Probe::default())),
        None => None,
    };
    Ok(found_from(worktree, &services, &host, container.as_ref()))
}

/// Read from the worktree just now, on this machine or through the ssh host of the project's settings.
#[tauri::command]
pub async fn lsp_detect(
    app: AppHandle,
    environment: Option<String>,
    project: String,
    worktree: String,
) -> Result<Vec<LspFound>, String> {
    check_worktree(&worktree)?;
    check_worktree_of_project(&worktree, environment.as_deref(), &project).await?;
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        detect_with(&dir, environment.as_deref(), &project, &worktree, run_on)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::{set_settings, LspRepoSettings};
    use serde_json::json;
    use std::path::PathBuf;

    const WT: &str = "/Users/x/orca/workspaces/app/feature";
    const LOCK: &str = "    ruby-lsp (0.26.9)\n    ruby-lsp-rails (0.4.0)\n";

    fn ran(code: i32, stdout: &str, stderr: &str) -> Ran {
        Ran {
            code: Some(code),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.into(),
        }
    }

    fn cand(service: &str, mount: &str) -> LspCandidate {
        LspCandidate {
            service: service.into(),
            mount: mount.into(),
        }
    }

    fn probe_of(marks: &[&str], have: &[&str], lock: &str) -> Probe {
        Probe {
            marks: marks.iter().map(|m| (*m).to_owned()).collect(),
            have: have.iter().map(|m| (*m).to_owned()).collect(),
            lock: lock.to_owned(),
        }
    }

    fn language_of<'a>(found: &'a [LspFound], language: &str) -> &'a LspFound {
        found.iter().find(|f| f.language == language).unwrap()
    }

    #[test]
    fn every_language_of_the_table_is_a_language_of_a21_with_a_name_and_a_mark() {
        for known in TABLE {
            assert!(
                crate::orca_language::is_language(known.language),
                "{}",
                known.language
            );
            assert!(!known.marks.is_empty(), "{}", known.language);
            assert!(!known.tools.is_empty(), "{}", known.language);
            assert_eq!(known.default_name(), known.tools[0].name);
            assert!(!known.title.is_empty(), "{}", known.language);
        }
        assert_eq!(known("ruby").unwrap().default_name(), "ruby-lsp");
        assert_eq!(known("rust").unwrap().default_name(), "rust-analyzer");
        assert!(known("cobol-2000").is_none());
    }

    #[test]
    fn what_the_table_puts_in_the_script_has_no_quote_and_ruby_is_not_looked_for() {
        for known in TABLE {
            for text in known.marks.iter().copied().chain(
                known
                    .tools
                    .iter()
                    .flat_map(|t| [t.command].into_iter().chain(t.probe)),
            ) {
                assert!(!text.contains('\''), "{text}");
                assert!(!text.contains('\n'), "{text}");
            }
        }
        assert!(!known("ruby").unwrap().needs_probe());
        assert!(known("rust").unwrap().needs_probe());
    }

    #[test]
    fn the_script_tells_the_marks_the_lock_and_the_commands_and_ends_well() {
        let script = probe_script(true);
        for mark in [
            "Cargo.toml",
            "package.json",
            "tsconfig.json",
            "go.mod",
            "pyproject.toml",
            "requirements.txt",
            "Gemfile.lock",
        ] {
            assert!(
                script.contains(&format!(
                    "if [ -f {mark} ]; then printf '%s\\n' 'mark {mark}'; fi"
                )),
                "{mark}"
            );
        }
        assert!(script.contains("grep ruby-lsp Gemfile.lock | sed 's/^/lock /'"));
        for command in [
            "rust-analyzer",
            "node_modules/.bin/typescript-language-server --stdio",
            "typescript-language-server --stdio",
            "gopls",
            "pyright-langserver --stdio",
            "pylsp",
        ] {
            assert!(script.contains(&format!("'have {command}'")), "{command}");
        }
        assert_eq!(
            script
                .matches("'have typescript-language-server --stdio'")
                .count(),
            1
        );
        assert!(script.starts_with("{ ") && script.ends_with("; true; }"));
        let tools = probe_script(false);
        assert!(!tools.contains("mark ") && !tools.contains("Gemfile.lock"));
        assert!(tools.contains("'have gopls'"));
    }

    #[test]
    fn the_lines_of_the_script_are_read_and_the_others_are_left_out() {
        let probe = parse_probe(
            "mark Cargo.toml\r\nmark package.json\nhave rust-analyzer\nlock     ruby-lsp (0.26.9)\nlock     rack (3.1.0)\nnoise\n mark x\n",
        );
        assert_eq!(
            probe,
            probe_of(
                &["Cargo.toml", "package.json"],
                &["rust-analyzer"],
                "    ruby-lsp (0.26.9)\n    rack (3.1.0)\n"
            )
        );
        assert_eq!(parse_probe(""), Probe::default());
    }

    #[test]
    fn a_language_is_found_by_its_mark_and_the_first_command_of_the_table_that_the_host_has() {
        let host = probe_of(
            &["Cargo.toml", "package.json", "go.mod"],
            &["rust-analyzer", "typescript-language-server --stdio"],
            "",
        );
        let found = found_from(WT, &[], &host, None);
        let languages: Vec<&str> = found.iter().map(|f| f.language.as_str()).collect();
        assert_eq!(languages, ["rust", "typescript", "javascript", "go"]);
        assert_eq!(
            *language_of(&found, "rust"),
            LspFound {
                language: "rust".into(),
                name: "rust-analyzer".into(),
                command: Some("rust-analyzer".into()),
                place: LspFoundPlace::Host,
                mount: WT.into(),
                state: LspFoundState::Found,
            }
        );
        assert_eq!(
            language_of(&found, "javascript").command.as_deref(),
            Some("typescript-language-server --stdio")
        );
        let host = probe_of(
            &["package.json", "requirements.txt"],
            &[
                "typescript-language-server --stdio",
                "node_modules/.bin/typescript-language-server --stdio",
                "pylsp",
            ],
            "",
        );
        let found = found_from(WT, &[], &host, None);
        assert_eq!(
            language_of(&found, "typescript").command.as_deref(),
            Some("node_modules/.bin/typescript-language-server --stdio")
        );
        let python = language_of(&found, "python");
        assert_eq!(
            (python.name.as_str(), python.command.as_deref()),
            ("pylsp", Some("pylsp"))
        );
    }

    #[test]
    fn a_language_with_no_server_is_missing_and_one_with_no_mark_is_not_answered() {
        let host = probe_of(&["go.mod"], &[], "");
        let found = found_from(WT, &[], &host, None);
        assert_eq!(
            found,
            vec![LspFound {
                language: "go".into(),
                name: "gopls".into(),
                command: None,
                place: LspFoundPlace::Host,
                mount: WT.into(),
                state: LspFoundState::Missing,
            }]
        );
        assert_eq!(found_from(WT, &[], &Probe::default(), None), vec![]);
    }

    #[test]
    fn ruby_is_found_only_when_the_gemfile_lock_lists_ruby_lsp() {
        let with = probe_of(&["Gemfile.lock"], &[], LOCK);
        let found = found_from(WT, &[], &with, None);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].language, "ruby");
        assert_eq!(found[0].name, "ruby-lsp");
        assert_eq!(found[0].command.as_deref(), Some("bundle exec ruby-lsp"));
        let without = probe_of(&["Gemfile.lock"], &[], "    ruby-lsp-rails (0.4.0)\n");
        assert_eq!(found_from(WT, &[], &without, None), vec![]);
    }

    #[test]
    fn in_a_service_of_compose_the_command_runs_there_with_the_mount_of_the_service() {
        let host = probe_of(&["Cargo.toml", "Gemfile.lock"], &[], LOCK);
        let services = [cand("app", "/app"), cand("worker", "/srv")];
        let up = Reach::Up(probe_of(&[], &["rust-analyzer"], ""));
        let found = found_from(WT, &services, &host, Some(&up));
        assert_eq!(
            *language_of(&found, "rust"),
            LspFound {
                language: "rust".into(),
                name: "rust-analyzer".into(),
                command: Some("docker compose exec -T -w /app app rust-analyzer".into()),
                place: LspFoundPlace::Compose {
                    service: "app".into()
                },
                mount: "/app".into(),
                state: LspFoundState::Found,
            }
        );
        assert_eq!(
            language_of(&found, "ruby").command.as_deref(),
            Some("docker compose exec -T -w /app app bundle exec ruby-lsp")
        );
        let host_has = probe_of(&["Cargo.toml"], &["rust-analyzer"], "");
        let none = Reach::Up(Probe::default());
        let found = found_from(WT, &services, &host_has, Some(&none));
        assert_eq!(language_of(&found, "rust").state, LspFoundState::Missing);
        assert_eq!(language_of(&found, "rust").command, None);
        assert_eq!(
            language_of(&found, "rust").place,
            LspFoundPlace::Compose {
                service: "app".into()
            }
        );
    }

    #[test]
    fn a_container_that_does_not_run_is_told_for_every_language() {
        let host = probe_of(&["Cargo.toml", "go.mod"], &[], "");
        let found = found_from(WT, &[cand("app", "/app")], &host, Some(&Reach::Down));
        assert_eq!(found.len(), 2);
        for each in &found {
            assert_eq!(each.state, LspFoundState::ContainerDown);
            assert_eq!(each.command, None);
            assert_eq!(each.mount, "/app");
        }
        assert_eq!(found[0].name, "rust-analyzer");
    }

    #[test]
    fn what_the_screen_gets_has_the_shape_of_the_bindings() {
        let found = LspFound {
            language: "rust".into(),
            name: "rust-analyzer".into(),
            command: None,
            place: LspFoundPlace::Compose {
                service: "app".into(),
            },
            mount: "/app".into(),
            state: LspFoundState::ContainerDown,
        };
        assert_eq!(
            serde_json::to_value(&found).unwrap(),
            json!({"language": "rust", "name": "rust-analyzer", "command": null, "place": {"kind": "compose", "service": "app"}, "mount": "/app", "state": "containerDown"})
        );
        assert_eq!(
            serde_json::to_value(LspFoundPlace::Host).unwrap(),
            json!({"kind": "host"})
        );
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-detect-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn compose_config() -> String {
        json!({"services": {"app": {"volumes": [{"type": "bind", "source": WT, "target": "/app"}]}}}).to_string()
    }

    #[test]
    fn the_host_is_asked_once_with_the_marks_and_a_service_that_mounts_the_worktree_once_more() {
        let dir = temp_dir("both");
        let config = compose_config();
        let mut commands = Vec::new();
        let found = detect_with(
            &dir,
            None,
            "repo-1",
            WT,
            |route, worktree, command, limit| {
                assert_eq!((route, worktree), (&Route::Local, WT));
                assert_eq!(limit, READ_MAX + 1);
                commands.push(command.to_owned());
                Ok(if command.contains("docker compose config") {
                    ran(0, &config, "")
                } else if command.starts_with("docker compose exec") {
                    ran(0, "have gopls\n", "")
                } else {
                    ran(0, "mark go.mod\nmark Cargo.toml\n", "")
                })
            },
        )
        .unwrap();
        assert_eq!(commands.len(), 3);
        assert!(commands[1].contains("mark go.mod"));
        assert!(commands[2].starts_with("docker compose exec -T -w /app app sh -c '"));
        // The container's script has no mark: the files are the worktree's, which the host read.
        assert!(!commands[2].contains("Gemfile.lock"));
        assert_eq!(found.len(), 2);
        assert_eq!(
            language_of(&found, "go").command.as_deref(),
            Some("docker compose exec -T -w /app app gopls")
        );
        assert_eq!(language_of(&found, "rust").state, LspFoundState::Missing);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_service_is_not_asked_when_no_language_of_the_worktree_has_a_command_to_look_for() {
        let dir = temp_dir("ruby-only");
        let config = compose_config();
        let mut commands = Vec::new();
        let found = detect_with(&dir, None, "repo-1", WT, |_, _, command, _| {
            commands.push(command.to_owned());
            Ok(if command.contains("docker compose config") {
                ran(0, &config, "")
            } else {
                ran(0, "lock     ruby-lsp (0.26.9)\n", "")
            })
        })
        .unwrap();
        assert_eq!(commands.len(), 2);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].state, LspFoundState::Found);
        assert_eq!(
            found[0].command.as_deref(),
            Some("docker compose exec -T -w /app app bundle exec ruby-lsp")
        );
    }

    #[test]
    fn a_daemon_that_cannot_be_reached_is_told_from_the_last_line() {
        assert!(docker_unreachable(
            "Cannot connect to the Docker daemon at unix:///x.sock. Is the docker daemon running?\n"
        ));
        assert!(docker_unreachable("Is the docker daemon running?\n\n"));
        assert!(!docker_unreachable(""));
        assert!(!docker_unreachable("OCI runtime exec failed\n"));
        assert!(!docker_unreachable(
            "Is the docker daemon running?\nOCI runtime exec failed\n"
        ));
    }

    #[test]
    fn with_no_compose_service_only_the_host_is_asked() {
        let dir = temp_dir("host");
        let mut commands = Vec::new();
        let found = detect_with(&dir, None, "repo-1", WT, |_, _, command, _| {
            commands.push(command.to_owned());
            Ok(if command.contains("docker compose config") {
                ran(0, "", "")
            } else {
                ran(0, "mark Cargo.toml\nhave rust-analyzer\n", "")
            })
        })
        .unwrap();
        assert_eq!(commands.len(), 2);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].place, LspFoundPlace::Host);
        let none = detect_with(&dir, None, "repo-1", WT, |_, _, _, _| Ok(ran(0, "", ""))).unwrap();
        assert_eq!(none, vec![]);
    }

    #[test]
    fn a_container_that_is_down_is_told_and_any_other_failure_is_an_error() {
        let dir = temp_dir("down");
        let config = compose_config();
        let found = detect_with(&dir, None, "repo-1", WT, |_, _, command, _| {
            Ok(if command.contains("docker compose config") {
                ran(0, &config, "")
            } else if command.starts_with("docker compose exec") {
                ran(1, "", "service \"app\" is not running\n")
            } else {
                ran(0, "mark go.mod\n", "")
            })
        })
        .unwrap();
        assert_eq!(found[0].state, LspFoundState::ContainerDown);
        let err = detect_with(&dir, None, "repo-1", WT, |_, _, command, _| {
            Ok(if command.contains("docker compose config") {
                ran(0, &config, "")
            } else if command.starts_with("docker compose exec") {
                ran(2, "", "OCI runtime exec failed\n")
            } else {
                ran(0, "mark go.mod\n", "")
            })
        })
        .unwrap_err();
        assert!(err.contains("OCI runtime exec failed"), "{err}");
        let found = detect_with(&dir, None, "repo-1", WT, |_, _, command, _| {
            Ok(if command.contains("docker compose config") {
                ran(0, &config, "")
            } else if command.starts_with("docker compose exec") {
                ran(
                    1,
                    "",
                    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n",
                )
            } else {
                ran(0, "mark go.mod\n", "")
            })
        })
        .unwrap();
        assert_eq!(found[0].state, LspFoundState::ContainerDown);
        let err = detect_with(&dir, None, "repo-1", WT, |_, _, _, _| {
            Ok(ran(1, "", "service \"app\" is not running\n"))
        })
        .unwrap_err();
        assert!(err.contains("not running"), "{err}");
    }

    #[test]
    fn a_saved_environment_goes_through_its_host_and_a_bad_worktree_runs_nothing() {
        let dir = temp_dir("ssh");
        set_settings(
            &dir,
            LspRepoSettings {
                ssh_host: Some("dev".into()),
                ..LspRepoSettings::unset(Some("srv"), "repo-1")
            },
        )
        .unwrap();
        let mut routes = Vec::new();
        detect_with(&dir, Some("srv"), "repo-1", WT, |route, _, _, _| {
            routes.push(route.clone());
            Ok(ran(0, "", ""))
        })
        .unwrap();
        assert_eq!(routes, vec![Route::Ssh { host: "dev".into() }; 2]);
        let mut runs = 0;
        let err = detect_with(&dir, Some("srv"), "repo-1", "rel", |_, _, _, _| {
            runs += 1;
            Ok(ran(0, "", ""))
        })
        .unwrap_err();
        assert_eq!(err, "worktree のパスが正しくありません");
        let err = detect_with(&dir, Some("other"), "repo-1", WT, |_, _, _, _| {
            runs += 1;
            Ok(ran(0, "", ""))
        })
        .unwrap_err();
        assert_eq!(err, "ssh の接続先が設定されていません");
        assert_eq!(runs, 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn settings_of_language(language: &str) -> LspServerSettings {
        LspServerSettings {
            language: language.into(),
            name: language.into(),
            auto_start: true,
            command: None,
            mount: None,
            service: None,
        }
    }

    #[test]
    fn the_command_of_the_settings_a_language_not_in_the_table_and_no_way_ask_nothing() {
        let mut runs = 0;
        let mut run = |_: &str, _: usize| {
            runs += 1;
            Ok(ran(0, "", ""))
        };
        let mut cache = HashMap::new();
        let own = LspServerSettings {
            command: Some("x".into()),
            ..settings_of_language("rust")
        };
        assert_eq!(
            auto_command(&mut run, &Launch::Host, &own, &mut cache),
            Ok(None)
        );
        let plain = settings_of_language("plaintext");
        assert_eq!(
            auto_command(&mut run, &Launch::Host, &plain, &mut cache),
            Ok(None)
        );
        let rust = settings_of_language("rust");
        assert_eq!(
            auto_command(&mut run, &Launch::Unavailable, &rust, &mut cache),
            Ok(None)
        );
        let ruby = settings_of_language("ruby");
        assert_eq!(
            auto_command(&mut run, &Launch::Host, &ruby, &mut cache),
            Ok(Some("bundle exec ruby-lsp".into()))
        );
        assert_eq!(runs, 0);
    }

    #[test]
    fn a_place_is_asked_once_for_all_the_servers_of_a_worktree() {
        let commands = std::cell::RefCell::new(Vec::<String>::new());
        let mut run = |command: &str, _: usize| {
            commands.borrow_mut().push(command.to_owned());
            Ok(ran(0, "have gopls\nhave pylsp\n", ""))
        };
        let mut cache = HashMap::new();
        let go = auto_command(
            &mut run,
            &Launch::Host,
            &settings_of_language("go"),
            &mut cache,
        );
        let python = auto_command(
            &mut run,
            &Launch::Host,
            &settings_of_language("python"),
            &mut cache,
        );
        assert_eq!(go, Ok(Some("gopls".into())));
        assert_eq!(python, Ok(Some("pylsp".into())));
        assert_eq!(commands.borrow().len(), 1);
        let services = Launch::Compose(vec![cand("app", "/app"), cand("worker", "/srv")]);
        let worker = LspServerSettings {
            service: Some("worker".into()),
            ..settings_of_language("go")
        };
        let got = auto_command(&mut run, &services, &worker, &mut cache);
        assert_eq!(got, Ok(Some("gopls".into())));
        assert_eq!(commands.borrow().len(), 2);
        assert!(commands.borrow()[1].starts_with("docker compose exec -T -w /srv worker sh -c '"));
    }

    #[test]
    fn the_languages_of_the_table_have_their_titles_and_any_other_keeps_its_name() {
        let titles: Vec<(&str, &str)> = [
            "ruby",
            "rust",
            "typescript",
            "javascript",
            "go",
            "python",
            "java",
            "plaintext",
        ]
        .iter()
        .map(|language| (*language, title_of(language)))
        .collect();
        assert_eq!(
            titles,
            [
                ("ruby", "Ruby"),
                ("rust", "Rust"),
                ("typescript", "TypeScript"),
                ("javascript", "JavaScript"),
                ("go", "Go"),
                ("python", "Python"),
                ("java", "java"),
                ("plaintext", "plaintext"),
            ]
        );
    }

    #[test]
    fn the_look_of_a_language_has_its_title_and_the_icon_of_the_language_or_none() {
        let got = looks_of(
            ["ruby", "typescript", "javascript", "plaintext", "liquid"]
                .iter()
                .map(|s| (*s).to_owned())
                .collect(),
        );
        let look = |language: &str, title: &str, icon: Option<&str>| LspLanguageLook {
            language: language.into(),
            title: title.into(),
            icon: icon.map(str::to_owned),
        };
        assert_eq!(
            got,
            [
                look("ruby", "Ruby", Some("ruby")),
                look("typescript", "TypeScript", Some("typeScript")),
                look("javascript", "JavaScript", Some("javaScript")),
                look("plaintext", "plaintext", None),
                look("liquid", "liquid", None),
            ]
        );
    }

    #[test]
    fn every_language_of_the_table_has_an_icon_and_the_command_answers_every_language_of_a21() {
        for known in TABLE {
            assert!(
                language_icon(known.language).is_some(),
                "{}",
                known.language
            );
        }
        let all = lsp_language_looks();
        assert_eq!(
            all.iter()
                .map(|look| look.language.as_str())
                .collect::<Vec<_>>(),
            crate::orca_language::languages()
        );
    }
}
