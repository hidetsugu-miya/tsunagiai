//! Everything on that PC is done through a terminal of that PC's Orca, the floating terminal (`FLOATING_WORKTREE`): the app types a command, reads the screen for the line the program prints and closes the terminal (A-33, #891).
//! `place` checks the signature of the fetched program against the Team ID of this app's own signature. `connect` refuses an environment with no pinned key: nothing was placed there.
//!
//! A secret key is in no error text and no `Debug` output (the public keys that are pinned are not secret).

use std::{
    collections::BTreeMap,
    future::Future,
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, OnceLock, PoisonError},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

use crate::{
    accounts,
    auth::config_dir,
    database,
    formation::{self, terminal_close_args, FLOATING_WORKTREE, LOCAL},
    formation_server::{
        self, canonical_32, error_line, parse_error_line, parse_ready_line, public_of, random_32,
        Client, PushHandler, PushRequest, STOPPED_LINE,
    },
    identity::IDENTIFIER,
    keychain, lsp_plugin, mail_push, orca, orca_link, orca_preview, release_open, terminal_open,
};
use tsunagiai_todoist::todo_push;

pub const KEYCHAIN_SERVICE: &str = "jp.mysis.tsunagiai.formation";
const KEYCHAIN_USER: &str = "client-key";
const PINS_FILE: &str = "formation-remote.json";
const PROGRAM_FILE: &str = "tsunagiai-mcp";
const ASSET: &str = "tsunagiai.app.tar.gz";
const PROGRAM_IN_ASSET: &str = "tsunagiai.app/Contents/MacOS/tsunagiai-mcp";
const TERMINAL_TITLE: &str = "tsunagiai-server";
const PLACE_WAIT: Duration = Duration::from_secs(120);
const START_WAIT: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_secs(1);
/// `tauri.conf.json` holds the repository of the releases, as the updater's endpoint.
const TAURI_CONF: &str = include_str!("../../../tauri.conf.json");

// ---- the app's key ----

/// A stored value that is not a key is an error and is not replaced, because every server pins the key that goes with it.
fn secret_with(
    get: &dyn Fn() -> Result<Option<String>, String>,
    set: &dyn Fn(&str) -> Result<(), String>,
) -> Result<[u8; 32], String> {
    if let Some(text) = get()? {
        return canonical_32(&text).ok_or_else(|| "キーチェーンのアプリの鍵が壊れています".into());
    }
    let secret = random_32()?;
    set(&STANDARD.encode(secret))?;
    Ok(secret)
}

/// Kept in the process after the first use: the screen connects every few seconds, and the keychain is read once. A failure is not kept.
pub fn app_secret() -> Result<[u8; 32], String> {
    static SECRET: OnceLock<[u8; 32]> = OnceLock::new();
    if let Some(secret) = SECRET.get() {
        return Ok(*secret);
    }
    let secret = secret_with(
        &|| keychain::read(KEYCHAIN_SERVICE, KEYCHAIN_USER),
        &|value| keychain::write(KEYCHAIN_SERVICE, KEYCHAIN_USER, value),
    )?;
    Ok(*SECRET.get_or_init(|| secret))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pin {
    pub key: String,
    pub version: String,
    /// Off until the owner turns it on, and a placement keeps what was set (`set_pin`, M-16).
    #[serde(default)]
    pub mail: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct PinFile {
    #[serde(default)]
    environments: BTreeMap<String, Pin>,
}

fn parse_pins(text: &str) -> Result<BTreeMap<String, Pin>, String> {
    if text.trim().is_empty() {
        return Ok(BTreeMap::new());
    }
    serde_json::from_str::<PinFile>(text)
        .map(|file| file.environments)
        .map_err(|e| format!("{PINS_FILE} の形式が不正です: {e}"))
}

fn render_pins(pins: &BTreeMap<String, Pin>) -> Result<String, String> {
    serde_json::to_string_pretty(&PinFile {
        environments: pins.clone(),
    })
    .map_err(|e| e.to_string())
}

pub fn pins(config: &Path) -> Result<BTreeMap<String, Pin>, String> {
    match std::fs::read_to_string(config.join(PINS_FILE)) {
        Ok(text) => parse_pins(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("{PINS_FILE} を読めません: {e}")),
    }
}

/// A read, a change and a write of the file must not interleave.
static PINS_WRITE: Mutex<()> = Mutex::new(());

fn change_pins(
    config: &Path,
    change: impl FnOnce(&mut BTreeMap<String, Pin>) -> bool,
) -> Result<bool, String> {
    let _one = PINS_WRITE.lock().unwrap_or_else(PoisonError::into_inner);
    let mut all = pins(config)?;
    let changed = change(&mut all);
    if changed {
        accounts::write_atomic(config, PINS_FILE, &render_pins(&all)?)?;
    }
    Ok(changed)
}

/// What the owner set for the PC (`mail`) stays as it was: a placement or a start of the server is not a change of it, and only `forget_pin` (a revocation) and `set_mail` change it.
pub fn set_pin(config: &Path, environment: &str, pin: Pin) -> Result<Pin, String> {
    let mut kept = None;
    change_pins(config, |all| {
        let mail = all.get(environment).is_some_and(|before| before.mail);
        let pin = Pin { mail, ..pin };
        kept = Some(pin.clone());
        all.insert(environment.to_owned(), pin);
        true
    })?;
    kept.ok_or_else(|| "pin was not written".to_owned())
}

/// An environment with no consent is refused: the permission lives in the pin that the consent made (M-16).
pub fn set_mail(config: &Path, environment: &str, enabled: bool) -> Result<(), String> {
    let mut found = false;
    change_pins(config, |all| match all.get_mut(environment) {
        Some(pin) => {
            found = true;
            let changed = pin.mail != enabled;
            pin.mail = enabled;
            changed
        }
        None => false,
    })?;
    if found {
        Ok(())
    } else {
        Err(format!("環境「{environment}」には同意がありません"))
    }
}

/// The push handler reads it at every push, so a switch turned off or a consent taken back stops the next one (M-16).
pub fn mail_allowed(config: &Path, environment: &str) -> Result<bool, String> {
    Ok(pins(config)?.get(environment).is_some_and(|pin| pin.mail))
}

pub fn forget_pin(config: &Path, environment: &str) -> Result<bool, String> {
    change_pins(config, |all| all.remove(environment).is_some())
}

/// An IP address, because the server binds to the address it is reached at and `--bind` takes no name.
pub fn parse_host(host: &str) -> Result<IpAddr, String> {
    host.parse().map_err(|_| {
        format!("接続先「{host}」は IP アドレスではないので、サーバーを置けません（Orca の環境の接続先を IP アドレスにしてください）")
    })
}

pub fn bind_host(environment: &str) -> Result<String, String> {
    let host = orca_link::environment_host(environment)?;
    parse_host(&host).map(|address| address.to_string())
}

/// Shell text that the shell of that PC expands: the config folder of this app's identifier, which `tsunagiai-mcp` of that PC resolves to as well.
fn remote_dir_shell() -> String {
    format!("$HOME/Library/Application Support/{IDENTIFIER}/remote")
}

pub fn program_path() -> String {
    format!("{}/{PROGRAM_FILE}", remote_dir_shell())
}

/// One quoted word, typed into the login shell of the terminal, whichever shell that is. Nothing in the statements is a single quote, or a backslash that is not before a double quote, so the shells read the word the same way (the same form as the launch command of `orca.rs`, `claude_command`).
fn sh_command(statements: &[String]) -> String {
    format!(
        "sh -c {}",
        crate::claude_code::sh_quote(&statements.join("; "))
    )
}

/// The line is printed from two halves of its prefix, so that the typed text, which the terminal shows too, is not taken for the line.
fn prelude() -> Vec<String> {
    let prefix = error_line("");
    let (head, tail) = prefix.split_at(prefix.len() / 2);
    vec![
        "t=".to_owned(),
        format!(
            "fail() {{ [ -z \"$t\" ] || rm -rf \"$t\"; echo \"{head}\"\"{tail}$1\"; exit 1; }}"
        ),
    ]
}

/// A development build (`0.0.0`) has no release to fetch.
fn check_version(version: &str) -> Result<(), String> {
    let parts: Vec<&str> = version.split('.').collect();
    let number = |p: &&str| !p.is_empty() && p.len() <= 6 && p.chars().all(|c| c.is_ascii_digit());
    if parts.len() != 3 || !parts.iter().all(number) {
        return Err(format!(
            "つなぎAI の版「{version}」の形式が正しくありません"
        ));
    }
    if version == "0.0.0" {
        return Err(
            "開発版のつなぎAI は、サーバーを置けません（リリースされたものだけを置きます）".into(),
        );
    }
    Ok(())
}

fn release_url(conf: &str, version: &str) -> Result<String, String> {
    check_version(version)?;
    let doc: Value = serde_json::from_str(conf).map_err(|e| e.to_string())?;
    let endpoint = doc["plugins"]["updater"]["endpoints"][0]
        .as_str()
        .unwrap_or_default();
    let repo = endpoint
        .strip_prefix("https://github.com/")
        .and_then(|rest| rest.strip_suffix("/releases/latest/download/latest.json"))
        .filter(|repo| {
            repo.split('/').count() == 2
                && repo
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
        })
        .ok_or("リリースのリポジトリを、更新の接続先から読めません")?;
    Ok(format!(
        "https://github.com/{repo}/releases/download/v{version}/{ASSET}"
    ))
}

/// An app with no signature, or none with a Team ID, has none, and the program of its release could not be told from any other.
fn parse_team_id(output: &str) -> Result<String, String> {
    let value = output
        .lines()
        .find_map(|line| line.trim().strip_prefix("TeamIdentifier="))
        .map(str::trim);
    match value {
        Some(id)
            if id.len() == 10
                && id
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) =>
        {
            Ok(id.to_owned())
        }
        _ => Err("つなぎAI の署名に Team ID がないので、サーバーを置けません（署名されたアプリだけが置けます）".into()),
    }
}

fn own_team_id() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("自分の場所を知れません: {e}"))?;
    let out = std::process::Command::new("codesign")
        .args(["-dv", "--verbose=2"])
        .arg(&exe)
        .output()
        .map_err(|e| format!("codesign を動かせません: {e}"))?;
    // `codesign -d` prints to the standard error.
    parse_team_id(&String::from_utf8_lossy(&out.stderr))
}

/// Takes only the program out of the archive, and runs it only after its signature is checked against the Team ID of this app. The program prints the ready line, and a failure of any step prints the error line.
fn place_command(
    url: &str,
    version: &str,
    team_id: &str,
    host: &str,
    client_key: &str,
) -> Result<String, String> {
    check_version(version)?;
    let host = parse_host(host)?;
    if team_id.len() != 10 || !team_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Team ID の形式が正しくありません".into());
    }
    if canonical_32(client_key).is_none() {
        return Err("アプリの公開鍵の形式が正しくありません".into());
    }
    if !url.starts_with("https://github.com/")
        || !url
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ":/.-_".contains(c))
    {
        return Err("ダウンロード先の形式が正しくありません".into());
    }
    let dir = remote_dir_shell();
    let mut statements = prelude();
    statements.extend([
        "[ \"$(uname -sm)\" = \"Darwin arm64\" ] || fail \"この PC は macOS（Apple Silicon）ではありません\"".to_owned(),
        "t=$(mktemp -d) || fail \"一時フォルダを作れません\"".to_owned(),
        format!("curl -fsSL -o \"$t/app.tar.gz\" \"{url}\" || fail \"tsunagiai-mcp をダウンロードできません\""),
        format!("tar -xzf \"$t/app.tar.gz\" -C \"$t\" {PROGRAM_IN_ASSET} || fail \"tsunagiai-mcp を取り出せません\""),
        format!("m=\"$t/{PROGRAM_IN_ASSET}\""),
        "codesign --verify --strict \"$m\" || fail \"tsunagiai-mcp の署名が正しくありません\"".to_owned(),
        format!(
            "codesign --verify --strict -R=\"anchor apple generic and certificate leaf[subject.OU] = \\\"{team_id}\\\"\" \"$m\" || fail \"tsunagiai-mcp の署名が、つなぎAI の署名と違います\""
        ),
        format!("d=\"{dir}\""),
        "mkdir -p \"$d\" || fail \"remote フォルダを作れません\"".to_owned(),
        format!("cp \"$m\" \"$d/{PROGRAM_FILE}.new\" && mv -f \"$d/{PROGRAM_FILE}.new\" \"$d/{PROGRAM_FILE}\" || fail \"tsunagiai-mcp を置けません\""),
        format!("echo \"{version}\" > \"$d/version.new\" && mv -f \"$d/version.new\" \"$d/version\" || fail \"版を書けません\""),
        "rm -rf \"$t\"".to_owned(),
        format!("exec \"$d/{PROGRAM_FILE}\" --serve --bind {host} --client-key {client_key}"),
    ]);
    Ok(sh_command(&statements))
}

/// Only `--serve --bind {host}`, which keeps a key pinned before.
fn start_command(host: &str) -> Result<String, String> {
    let host = parse_host(host)?;
    let mut statements = prelude();
    statements.extend([
        format!("m=\"{}\"", program_path()),
        "[ -x \"$m\" ] || fail \"tsunagiai-mcp が置かれていません\"".to_owned(),
        format!("exec \"$m\" --serve --bind {host}"),
    ]);
    Ok(sh_command(&statements))
}

#[derive(Clone, Debug, PartialEq)]
pub enum Served {
    Ready { key: String, version: String },
    Failed(String),
}

fn served_in(lines: &[String]) -> Option<Served> {
    lines.iter().find_map(|line| {
        parse_ready_line(line)
            .map(|(key, version)| Served::Ready { key, version })
            .or_else(|| parse_error_line(line).map(Served::Failed))
    })
}

/// A read that fails is tried again until the time is out, and is then in the message.
fn wait_line<T>(
    read: &mut dyn FnMut() -> Result<Vec<String>, String>,
    wait: Duration,
    poll: Duration,
    find: &dyn Fn(&[String]) -> Option<T>,
) -> Result<T, String> {
    let deadline = Instant::now() + wait;
    let mut last_error = None;
    loop {
        match read() {
            Ok(lines) => {
                if let Some(found) = find(&lines) {
                    return Ok(found);
                }
            }
            Err(e) => last_error = Some(e),
        }
        if Instant::now() >= deadline {
            return Err(match last_error {
                Some(e) => format!("時間内にサーバーの答えを読めませんでした（{e}）"),
                None => "時間内にサーバーが答えませんでした".to_owned(),
            });
        }
        std::thread::sleep(poll);
    }
}

fn floating_create_args(environment: &str, command: &str) -> Vec<String> {
    let mut args = orca::args_of(&["terminal", "create", "--worktree"]);
    args.extend([
        FLOATING_WORKTREE.into(),
        "--title".into(),
        TERMINAL_TITLE.into(),
        "--command".into(),
        command.into(),
        "--json".into(),
    ]);
    orca::with_environment(args, Some(environment))
}

fn run_terminal_for<T>(
    environment: &str,
    command: &str,
    wait: Duration,
    poll: Duration,
    write: &dyn Fn(&[String]) -> Result<Value, String>,
    read: &dyn Fn(&[String]) -> Result<Value, String>,
    find: &dyn Fn(&[String]) -> Option<T>,
) -> Result<T, String> {
    let made = write(&floating_create_args(environment, command))?;
    let handle = orca::created_of(&made)
        .handle
        .ok_or("Orca がターミナルの handle を答えませんでした")?;
    let screen = orca::screen_args(&handle, Some(environment));
    let found = wait_line(
        &mut || read(&screen).map(|result| orca::screen_lines_of(&result)),
        wait,
        poll,
        find,
    );
    // The line is read; a terminal that does not close is the Orca's to show.
    let _ = write(&terminal_close_args(&handle, environment));
    found
}

fn run_terminal(
    environment: &str,
    command: &str,
    wait: Duration,
    poll: Duration,
    write: &dyn Fn(&[String]) -> Result<Value, String>,
    read: &dyn Fn(&[String]) -> Result<Value, String>,
) -> Result<Served, String> {
    run_terminal_for(environment, command, wait, poll, write, read, &served_in)
}

fn run_in_orca(environment: &str, command: &str, wait: Duration) -> Result<Served, String> {
    run_terminal(
        environment,
        command,
        wait,
        POLL,
        &|args| orca::write(args),
        &|args| orca::call(args, orca::READ_TIMEOUT).map_err(orca::message_of),
    )
}

fn pin_served(
    config: &Path,
    environment: &str,
    served: Served,
    version: Option<&str>,
    what: &str,
) -> Result<Pin, String> {
    match served {
        Served::Failed(reason) => Err(format!("{what}: {reason}")),
        Served::Ready { key, version: got } => {
            if version.is_some_and(|expected| expected != got) {
                return Err(format!(
                    "{what}: サーバーの版（{got}）が、置いた版と違います"
                ));
            }
            set_pin(
                config,
                environment,
                Pin {
                    key,
                    version: got,
                    mail: false,
                },
            )
        }
    }
}

type RunCommand<'a> = &'a dyn Fn(&str, Duration) -> Result<Served, String>;

fn place_with(
    config: &Path,
    environment: &str,
    app_version: &str,
    team_id: &str,
    client_public: &[u8; 32],
    host: &str,
    run: RunCommand<'_>,
) -> Result<Pin, String> {
    let url = release_url(TAURI_CONF, app_version)?;
    let command = place_command(
        &url,
        app_version,
        team_id,
        host,
        &STANDARD.encode(client_public),
    )?;
    let served = run(&command, PLACE_WAIT)?;
    pin_served(
        config,
        environment,
        served,
        Some(app_version),
        "サーバーを置けませんでした",
    )
}

/// The release of this version is fetched there, so this blocks for as long as that takes: run it where blocking is allowed. The consent of the owner is not asked here: whoever calls it has it (#891).
pub fn place(config: &Path, environment: &str, app_version: &str) -> Result<Pin, String> {
    check_version(app_version)?;
    let team_id = own_team_id()?;
    let host = bind_host(environment)?;
    let public = public_of(&app_secret()?);
    place_with(
        config,
        environment,
        app_version,
        &team_id,
        &public,
        &host,
        &|command, wait| run_in_orca(environment, command, wait),
    )
}

fn start_with(
    config: &Path,
    environment: &str,
    host: &str,
    run: RunCommand<'_>,
) -> Result<Pin, String> {
    let served = run(&start_command(host)?, START_WAIT)?;
    pin_served(
        config,
        environment,
        served,
        None,
        "サーバーを起動できませんでした",
    )
}

/// It blocks until the line is read.
pub fn start(config: &Path, environment: &str) -> Result<Pin, String> {
    let host = bind_host(environment)?;
    start_with(config, environment, &host, &|command, wait| {
        run_in_orca(environment, command, wait)
    })
}

/// The pinned key is the consent (#893): `place` pins it. The version is the one the server was placed or started with.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct FormationConsent {
    pub environment: String,
    pub version: String,
    pub mail: bool,
}

pub fn consents(config: &Path) -> Result<Vec<FormationConsent>, String> {
    Ok(pins(config)?
        .into_iter()
        .map(|(environment, pin)| FormationConsent {
            environment,
            version: pin.version,
            mail: pin.mail,
        })
        .collect())
}

/// This Mac needs none, and an empty name names nothing.
fn check_consent_target(environment: &str) -> Result<(), String> {
    if environment.trim().is_empty() || environment == LOCAL {
        return Err("同意は、保存した環境の PC に対してだけ取れます".into());
    }
    Ok(())
}

const STOP_WAIT: Duration = START_WAIT;

/// A PC where the program is not there has nothing to stop. The program's own stopped line is not shown (it is kept in the shell's variable), so that the line printed last is the end of the command, and the terminal is not closed before `remote/` is gone. The line is printed from two halves, so that the typed text, which the terminal shows too, is not taken for the line.
fn stop_command() -> String {
    let (head, tail) = STOPPED_LINE.split_at(STOPPED_LINE.len() / 2);
    let mut statements = prelude();
    statements.extend([
        format!("d=\"{}\"", remote_dir_shell()),
        format!("m=\"$d/{PROGRAM_FILE}\""),
        "if [ -x \"$m\" ]; then o=$(\"$m\" --serve-stop) || { echo \"$o\"; fail \"サーバーを止められません\"; }; fi".to_owned(),
        "rm -rf \"$d\" || fail \"remote フォルダを消せません\"".to_owned(),
        format!("echo \"{head}\"\"{tail}\""),
    ]);
    sh_command(&statements)
}

fn stopped_in(lines: &[String]) -> Option<Result<(), String>> {
    lines.iter().find_map(|line| {
        if line.trim() == STOPPED_LINE {
            Some(Ok(()))
        } else {
            parse_error_line(line).map(Err)
        }
    })
}

type RunStop<'a> = &'a dyn Fn(&str, Duration) -> Result<Result<(), String>, String>;

#[derive(Debug, PartialEq)]
enum Revoke {
    Stop,
    /// The environment is gone from Orca, so its PC cannot be reached.
    ForgetOnly,
}

/// The environment that is gone from Orca (`gone`, asked only then) is not stopped.
fn revoke_plan(gone: &dyn Fn() -> bool) -> Revoke {
    if gone() {
        Revoke::ForgetOnly
    } else {
        Revoke::Stop
    }
}

/// A stop that failed keeps the pin, so that the revocation can be tried again.
fn revoke_with(
    config: &Path,
    environment: &str,
    gone: &dyn Fn() -> bool,
    run: RunStop<'_>,
) -> Result<(), String> {
    if !pins(config)?.contains_key(environment) {
        return Err(format!("環境「{environment}」には同意がありません"));
    }
    if revoke_plan(gone) == Revoke::Stop {
        run(&stop_command(), STOP_WAIT)?
            .map_err(|reason| format!("サーバーを止められませんでした: {reason}"))?;
    }
    forget_pin(config, environment)?;
    Ok(())
}

fn run_stop_in_orca(
    environment: &str,
    command: &str,
    wait: Duration,
) -> Result<Result<(), String>, String> {
    run_terminal_for(
        environment,
        command,
        wait,
        POLL,
        &|args| orca::write(args),
        &|args| orca::call(args, orca::READ_TIMEOUT).map_err(orca::message_of),
        &stopped_in,
    )
}

#[tauri::command]
pub async fn formation_consents(app: tauri::AppHandle) -> Result<Vec<FormationConsent>, String> {
    consents(&config_dir(&app)?)
}

/// The program is put there, started and its key pinned (`place`), which is the consent. It blocks for as long as the fetch there takes, so it runs in a thread of its own. A failure carries the words of its reason and nothing is agreed.
#[tauri::command]
pub async fn formation_consent(
    app: tauri::AppHandle,
    environment: String,
) -> Result<FormationConsent, String> {
    let config = config_dir(&app)?;
    let app_version = app.package_info().version.to_string();
    let (kept_config, kept_version) = (config.clone(), app_version.clone());
    let consent = orca::blocking(move || {
        check_consent_target(&environment)?;
        let pin = place(&config, &environment, &app_version)?;
        Ok::<_, String>(FormationConsent {
            environment,
            version: pin.version,
            mail: pin.mail,
        })
    })
    .await??;
    // A failure is tried again by the clock.
    let _ = sync_pushes(&app, &kept_config, &kept_version).await;
    Ok(consent)
}

#[tauri::command]
pub async fn formation_mail_set(
    app: tauri::AppHandle,
    environment: String,
    enabled: bool,
) -> Result<Vec<FormationConsent>, String> {
    let config = config_dir(&app)?;
    orca::blocking(move || {
        set_mail(&config, &environment, enabled)?;
        consents(&config)
    })
    .await?
}

#[tauri::command]
pub async fn formation_consent_revoke(
    app: tauri::AppHandle,
    environment: String,
) -> Result<Vec<FormationConsent>, String> {
    let config = config_dir(&app)?;
    let app_version = app.package_info().version.to_string();
    let kept_config = config.clone();
    let left = orca::blocking(move || {
        revoke_with(
            &config,
            &environment,
            &|| formation::environment_gone_now(&environment),
            &|command, wait| run_stop_in_orca(&environment, command, wait),
        )?;
        consents(&config)
    })
    .await??;
    let _ = sync_pushes(&app, &kept_config, &app_version).await;
    Ok(left)
}

#[derive(Debug, PartialEq)]
enum Heard {
    Version(String),
    Silent(String),
}

#[derive(Debug, PartialEq)]
enum Step {
    Use,
    Start,
    Place,
    GiveUp(String),
}

/// A placement also counts as a start, because it starts the server.
fn decide(heard: &Heard, app_version: &str, started: bool, placed: bool) -> Step {
    match heard {
        Heard::Version(version) if version == app_version => Step::Use,
        Heard::Version(_) if !placed => Step::Place,
        Heard::Version(version) => Step::GiveUp(format!(
            "サーバーの版（{version}）が、つなぎAI の版（{app_version}）と違います"
        )),
        Heard::Silent(_) if !started => Step::Start,
        Heard::Silent(reason) => Step::GiveUp(format!(
            "サーバーにつなげません: {reason}。その PC の画面にファイアウォールの確認が出ていたら「許可」を押して、もう一度試してください"
        )),
    }
}

fn not_allowed(environment: &str) -> String {
    format!(
        "環境「{environment}」の PC にサーバーを置くことを、まだ許可していません。許可すると、つなぎAI がその PC にサーバーを置いて起動します"
    )
}

/// The screen's reads give up after `SAVED_PS_TIMEOUT` (5 seconds), so a PC that takes the connection and then says nothing (a firewall waiting for an answer) has to be heard as silent within that, to reach the start and the words of the firewall.
pub const SCREEN_HANDSHAKE: Duration = Duration::from_secs(3);

fn handshake_deadline(wait: bool) -> Duration {
    if wait {
        formation_server::HANDSHAKE_DEADLINE
    } else {
        SCREEN_HANDSHAKE
    }
}

async fn probe(
    host: &str,
    port: u16,
    secret: [u8; 32],
    key: &str,
    deadline: Duration,
) -> (Heard, Option<Client>) {
    let Some(server_public) = canonical_32(key) else {
        return (
            Heard::Silent("固定したサーバーの鍵が壊れています".into()),
            None,
        );
    };
    let mut client = match Client::connect_within(host, port, secret, server_public, deadline).await
    {
        Ok(client) => client,
        Err(e) => return (Heard::Silent(e), None),
    };
    match client.version().await {
        Ok(version) => (Heard::Version(version), Some(client)),
        Err(e) => (Heard::Silent(e), None),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Do {
    Place,
    Start,
}

const ACT_PAUSE: Duration = Duration::from_secs(30);

fn act_due(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|last| now.duration_since(last) >= ACT_PAUSE)
}

fn in_progress(what: Do) -> String {
    match what {
        Do::Start => "その PC のサーバーを起動しています".to_owned(),
        Do::Place => "その PC のサーバーを入れ直しています".to_owned(),
    }
}

#[derive(Default)]
struct ActingState {
    running: BTreeMap<String, Do>,
    acted: BTreeMap<(String, Do), Instant>,
}

/// One at a time for each environment, and none again within `ACT_PAUSE` of the last one, because the screen reads every few seconds and a PC that does not answer would get a terminal at each read.
#[derive(Clone, Default)]
struct Acting(Arc<Mutex<ActingState>>);

struct Busy {
    acting: Acting,
    environment: String,
    what: Do,
}

impl Drop for Busy {
    fn drop(&mut self) {
        let mut state = self.acting.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.running.remove(&self.environment);
        state
            .acted
            .insert((self.environment.clone(), self.what), Instant::now());
    }
}

enum Begin {
    Run(Busy),
    Running(Do),
    Paused,
}

impl Acting {
    fn begin(&self, environment: &str, what: Do, now: Instant) -> Begin {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(running) = state.running.get(environment) {
            return Begin::Running(*running);
        }
        let last = state.acted.get(&(environment.to_owned(), what)).copied();
        if !act_due(last, now) {
            return Begin::Paused;
        }
        state.running.insert(environment.to_owned(), what);
        Begin::Run(Busy {
            acting: self.clone(),
            environment: environment.to_owned(),
            what,
        })
    }
}

static ACTING: LazyLock<Acting> = LazyLock::new(Acting::default);

type Act = Arc<dyn Fn(Do) -> Result<(), String> + Send + Sync>;

/// A read that does not wait (`wait` false) goes on at once: the work runs in a thread of its own. Where another start or placement is running on that PC, none is begun.
async fn act_on_pc(
    acting: &Acting,
    act: &Act,
    environment: &str,
    what: Do,
    wait: bool,
) -> Result<(), String> {
    let busy = match acting.begin(environment, what, Instant::now()) {
        Begin::Run(busy) => busy,
        Begin::Running(running) => return Err(in_progress(running)),
        Begin::Paused => return Ok(()),
    };
    let act = act.clone();
    let work = tokio::task::spawn_blocking(move || {
        let _busy = busy;
        act(what)
    });
    if !wait {
        return Err(in_progress(what));
    }
    work.await.map_err(|e| e.to_string())?
}

/// Never starts or places the server, so it never opens a floating terminal: for background polling (A-48 AI usage).
pub async fn connect_pinned_within(
    config: &Path,
    environment: &str,
    deadline: Duration,
) -> Result<Client, String> {
    let config_owned = config.to_path_buf();
    let env_for_pin = environment.to_owned();
    let pin = orca::blocking(move || pin_of(&config_owned, &env_for_pin)).await??;
    connect_with_pin_within(&pin, environment, deadline).await
}

/// Does not re-read `formation-remote.json` or start or place the server.
pub async fn connect_with_pin_within(
    pin: &Pin,
    environment: &str,
    deadline: Duration,
) -> Result<Client, String> {
    let key = canonical_32(&pin.key).ok_or("固定したサーバーの鍵が壊れています")?;
    let env_owned = environment.to_owned();
    let host = orca::blocking(move || bind_host(&env_owned)).await??;
    let secret = orca::blocking(app_secret).await??;
    Client::connect_within(&host, formation_server::PORT, secret, key, deadline).await
}

/// Read once for a caller that connects to several environments at once (A-48).
pub struct ConnectInputs {
    secret: Result<[u8; 32], String>,
    hosts: BTreeMap<String, Result<String, String>>,
}

impl ConnectInputs {
    pub fn unread() -> Self {
        Self {
            secret: Err("接続に必要な設定を読めません".to_owned()),
            hosts: BTreeMap::new(),
        }
    }

    /// It reads files and the keychain, so call it off the async workers.
    pub fn read<'a>(environments: impl IntoIterator<Item = &'a str>) -> Self {
        Self::read_with(environments, app_secret)
    }

    /// With no environment nothing connects, so the key is not read: reading it would make it in the keychain at the first use, for a screen that has no environment to connect to.
    fn read_with<'a>(
        environments: impl IntoIterator<Item = &'a str>,
        secret: impl FnOnce() -> Result<[u8; 32], String>,
    ) -> Self {
        let hosts: BTreeMap<_, _> = environments
            .into_iter()
            .map(|environment| (environment.to_owned(), bind_host(environment)))
            .collect();
        if hosts.is_empty() {
            return Self::unread();
        }
        Self {
            secret: secret(),
            hosts,
        }
    }
}

pub async fn connect_with_inputs_within(
    inputs: &ConnectInputs,
    pin: &Pin,
    environment: &str,
    deadline: Duration,
) -> Result<Client, String> {
    let key = canonical_32(&pin.key).ok_or("固定したサーバーの鍵が壊れています")?;
    let host = inputs
        .hosts
        .get(environment)
        .cloned()
        .unwrap_or_else(|| Err(not_allowed(environment)))?;
    let secret = inputs.secret.clone()?;
    Client::connect_within(&host, formation_server::PORT, secret, key, deadline).await
}

fn pin_of(config: &Path, environment: &str) -> Result<Pin, String> {
    pins(config)?
        .remove(environment)
        .ok_or_else(|| not_allowed(environment))
}

#[allow(clippy::too_many_arguments)]
async fn connect_with(
    config: &Path,
    environment: &str,
    app_version: &str,
    host: &str,
    port: u16,
    secret: [u8; 32],
    first: Pin,
    wait: bool,
    acting: &Acting,
    act: &Act,
) -> Result<Client, String> {
    let (mut started, mut placed) = (false, false);
    let mut pin = first;
    loop {
        let (heard, client) = probe(host, port, secret, &pin.key, handshake_deadline(wait)).await;
        match decide(&heard, app_version, started, placed) {
            Step::Use => return client.ok_or_else(|| "サーバーにつなげません".to_owned()),
            Step::Start => {
                act_on_pc(acting, act, environment, Do::Start, wait).await?;
                started = true;
            }
            Step::Place => {
                act_on_pc(acting, act, environment, Do::Place, wait).await?;
                (placed, started) = (true, true);
            }
            Step::GiveUp(reason) => return Err(reason),
        }
        pin = pin_of(config, environment)?;
    }
}

/// With `wait` false (the screen's reads) a start or a placement is not waited for, so that a read does not hold the screen for the 20 or 120 seconds it takes: it runs in the background, one at a time for a PC (`in_progress`). A close or a delete waits.
pub async fn connect(
    config: &Path,
    environment: &str,
    app_version: &str,
    wait: bool,
) -> Result<Client, String> {
    let pin = pin_of(config, environment)?;
    let host = {
        let environment = environment.to_owned();
        orca::blocking(move || bind_host(&environment)).await??
    };
    let secret = orca::blocking(app_secret).await??;
    let act: Act = {
        let (config, environment, version) = (
            config.to_owned(),
            environment.to_owned(),
            app_version.to_owned(),
        );
        Arc::new(move |what| match what {
            Do::Place => place(&config, &environment, &version).map(|_| ()),
            Do::Start => start(&config, &environment).map(|_| ()),
        })
    };
    connect_with(
        config,
        environment,
        app_version,
        &host,
        formation_server::PORT,
        secret,
        pin,
        wait,
        &ACTING,
        &act,
    )
    .await
}

#[derive(Clone, Copy)]
struct Backoff {
    first: Duration,
    max: Duration,
}

const BACKOFF: Backoff = Backoff {
    first: Duration::from_secs(1),
    max: Duration::from_secs(30),
};

fn next_delay(current: Duration, backoff: Backoff) -> Duration {
    (current * 2).min(backoff.max)
}

/// Every end is the same to it: a PC that was switched off, a server that was started again, a connection that went silent.
async fn keep_open<O, F>(open: O, handler: &PushHandler, backoff: Backoff)
where
    O: Fn() -> F,
    F: Future<Output = Result<Client, String>>,
{
    let mut delay = backoff.first;
    loop {
        let subscribed = match open().await {
            Ok(client) => client.subscribe().await,
            Err(e) => Err(e),
        };
        match subscribed {
            Ok(pushes) => {
                pushes.run(handler).await;
                delay = backoff.first;
            }
            Err(_) => delay = next_delay(delay, backoff),
        }
        tokio::time::sleep(delay).await;
    }
}

/// `connect` with no wait, so a server that is not there is started in the background as the screen's reads do it. It does not end; `Subscriptions` ends it.
pub async fn keep_pushes(
    config: PathBuf,
    environment: String,
    app_version: String,
    handler: PushHandler,
) {
    keep_open(
        || connect(&config, &environment, &app_version, false),
        &handler,
        BACKOFF,
    )
    .await;
}

#[derive(Default)]
pub struct Subscriptions(Mutex<BTreeMap<String, tokio::task::JoinHandle<()>>>);

impl Subscriptions {
    /// The task of an environment that is not in the list any more is ended, so that a PC that was taken out of the list is not connected to again. Call it in the tokio runtime, each time the list is read.
    pub fn set<F>(&self, environments: &[String], start: impl Fn(&str) -> F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let mut tasks = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        tasks.retain(|name, task| {
            let keep = environments.contains(name) && !task.is_finished();
            if !keep {
                task.abort();
            }
            keep
        });
        for name in environments {
            if !tasks.contains_key(name) {
                tasks.insert(name.clone(), tokio::spawn(start(name)));
            }
        }
    }
}

const REFUSED_PUSH: &str = "アプリはこの依頼を受けられません";

/// The reason it is refused quotes nothing of the request: what the PC sent is data (A-45, A-60).
fn screen_of_push(
    request: &PushRequest,
    environment: &str,
) -> Result<(&'static str, crate::screen_bridge::Fields), String> {
    if let Some(result) = orca_preview::open_fields_of_push(request, environment) {
        return result.map(|fields| (orca_preview::OPEN_TARGET, fields));
    }
    if let Some(result) = terminal_open::terminal_fields_of_push(request, environment) {
        return result.map(|fields| (terminal_open::OPEN_TARGET, fields));
    }
    // The app opens the release in this Mac's own checkout whatever the connection: the environment only places the caller's terminal, whose project group the terminal opens in.
    if let Some(result) = release_open::release_fields_of_push(request, environment) {
        return result.map(|fields| (release_open::OPEN_TARGET, fields));
    }
    Err(REFUSED_PUSH.to_owned())
}

fn listed_projects(environment: &str) -> Result<Vec<String>, String> {
    let ps = orca::call(&orca::ps_args(Some(environment)), orca::READ_TIMEOUT)
        .map_err(orca::message_of)?;
    Ok(orca::worktrees_of(&ps)
        .into_iter()
        .map(|worktree| worktree.project_key)
        .filter(|key| !key.is_empty())
        .collect())
}

/// The environment is the connection's, never a value of the request, and `lsp.ssh_host_set` is not a request that is taken (a Host of `~/.ssh/config` is of this PC, and the owner chooses it on the screen). A save and a delete are done only for a project of Orca's list of that environment, which `listed` reads (the list is asked only for them) (#1242).
fn lsp_answer(
    config: &Path,
    environment: &str,
    request: &PushRequest,
    listed: impl FnOnce() -> Result<Vec<String>, String>,
) -> Option<Result<Value, String>> {
    Some(lsp_plugin::LspPush::of(request)?.and_then(|push| push.run(config, environment, listed)))
}

/// The environment is the connection's, never a value of the request. The hidden columns of the database connection hide what they hide, and no push reads or writes them (D-11, #1730). A teammate is closed only when the app started it in that environment (A-59, #1996), and the talk, the state and the folders are only for the teammates and folders the app started in it (#2051). Mail is answered only when the owner turned on 「メールを読ませる」 for that environment (`Pin::mail`, read at each push by `mail_answer`, M-16, #2103). Todo is read and added to for any PC that is connected, with no switch of its own (T-1, #2438: `todo.projects`, `todo.tasks` and `todo.add_task`, answered by `todo_answer`, which tells the Todo screen `todo` changed after an add). The open Slack thread is read from the screen `slack-thread` and only its field `thread` is answered, with no switch of that PC (S-7, #2284). A bot is made (`bot.create`, A-64, `bot_answer`) in the Orca of that environment, answering `{id, name, folderName}`; the app only records its id for that environment (`tsunagiai-bots.json`) and tells the screens `bots` (#2583). A message is sent to the Home Chat of a bot (`bot.send`) and the newest messages are read (`bot.read`) only for a bot that the app recorded for that environment, which is the connection's, and the request has no `environment` of its own (A-66, #2635, `orca_bot_chat::by_id`). The app's own log is read (`log.read`, A-28, #2645, `log_push::answer_for`) for any PC the owner agreed to, with no switch of its own: the query (`source`, `level`, `limit`) is checked again, and the answer `{entries}` is held to `MAX_RESULT` by dropping the oldest lines. The request to open a preview gives no value back. Every other push is refused.
fn push_handler(app: tauri::AppHandle, config: PathBuf, environment: String) -> PushHandler {
    Arc::new(move |request| {
        let (app, config, environment) = (app.clone(), config.clone(), environment.clone());
        Box::pin(async move {
            if let Some(parsed) = crate::mcp_auth::parse_auth_push(&request) {
                use tauri_plugin_opener::OpenerExt;
                let validated = parsed?;
                let listener =
                    crate::mcp_auth::CallbackListener::bind(validated.callback_port).await?;
                app.opener()
                    .open_url(&validated.url, None::<&str>)
                    .map_err(|e| format!("ブラウザを開けません: {e}"))?;
                let callback_url = listener
                    .wait(&validated, crate::mcp_auth::AUTH_TIMEOUT)
                    .await?;
                return Ok(Some(serde_json::json!({ "callbackUrl": callback_url })));
            }
            if let Some(push) = database::query::DbPush::of(&request) {
                let sessions = tauri::Manager::state::<database::session::Sessions>(&app);
                let scripts = tauri::Manager::state::<database::script::Scripts>(&app);
                return push?.answer(&config, &sessions, &scripts).await.map(Some);
            }
            if let Some(push) = crate::teammate::StartPush::of_push(&request) {
                return crate::teammate::answer_push(&app, environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::StopPush::of_push(&request) {
                return crate::teammate::answer_stop_push(environment, push?)
                    .await
                    .map(|()| None);
            }
            if let Some(push) = crate::teammate::SendPush::of_push(&request) {
                return crate::teammate::answer_send_push(environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::CheckPush::of_push(&request) {
                return crate::teammate::answer_check_push(environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::StatusPush::of_push(&request) {
                return crate::teammate::answer_status_push(environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::ListPush::of_push(&request) {
                return crate::teammate::answer_list_push(config, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::FolderPush::of_push(&request) {
                return crate::teammate::answer_folder_push(config, environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::FolderRemovePush::of_push(&request) {
                return crate::teammate::answer_folder_remove_push(config, environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(push) = crate::teammate::GroupStartPush::of_push(&request) {
                return crate::teammate::answer_group_push(config, environment, push?)
                    .await
                    .map(Some);
            }
            if let Some(op) = crate::project_groups::GroupOp::of_push(&request) {
                return crate::project_groups::answer_push(&app, config, environment, op?)
                    .await
                    .map(Some);
            }
            if let Some(parsed) = todo_push::TodoPush::of(&request) {
                return todo_answer(
                    parsed,
                    |push| async move { push.answer(&config).await },
                    || crate::screen_bridge::notify_changed(&app, TODO_CHANGED),
                )
                .await
                .map(Some);
            }
            if let Some(parsed) = crate::screen_bridge::slack_thread_of_push(&request) {
                parsed?;
                let fields = crate::screen_bridge::read_screen(&app, "slack-thread").await?;
                return thread_answer(fields).map(Some);
            }
            if let Some(parsed) = mail_push::MailPush::of(&request) {
                let auth = tauri::Manager::state::<crate::auth::Auth>(&app);
                return mail_answer(&config, &environment, parsed, &auth)
                    .await
                    .map(Some);
            }
            if lsp_plugin::LspPush::of(&request).is_some() {
                return orca::blocking(move || {
                    lsp_answer(&config, &environment, &request, || {
                        listed_projects(&environment)
                    })
                })
                .await?
                .unwrap_or_else(|| Err(REFUSED_PUSH.to_owned()))
                .map(Some);
            }
            if let Some(parsed) = crate::orca_bots::CreateParams::of_push(&request) {
                let made = bot_answer(
                    environment.clone(),
                    parsed,
                    |environment, params| async move {
                        crate::orca_bots::create_on(environment, &params).await
                    },
                    |environment, answer| {
                        crate::orca_bots::record_pushed(&config, environment, answer);
                        crate::screen_bridge::notify_changed(&app, crate::orca_bots::BOTS_CHANGE);
                    },
                )
                .await;
                if let Err(reason) = &made {
                    crate::orca_bots::log_pushed_failed(&config, &environment, reason);
                }
                return made.map(Some);
            }
            if let Some(parsed) = crate::orca_bot_chat::by_id::SendPush::of_push(&request) {
                return crate::orca_bot_chat::by_id::answer_send_push(
                    &config,
                    environment,
                    parsed?,
                )
                .await
                .map(|()| None);
            }
            if let Some(parsed) = crate::orca_bot_chat::by_id::ReadPush::of_push(&request) {
                return crate::orca_bot_chat::by_id::answer_read_push(
                    &config,
                    environment,
                    parsed?,
                )
                .await
                .map(Some);
            }
            if let Some(parsed) = crate::log_push::of_push(&request) {
                return crate::log_push::answer_for(&config, parsed).await.map(Some);
            }
            if let Some(parsed) = crate::document_place::PlaceParams::of_push(&request) {
                return crate::document_place::place_and_open(&app, Some(environment), parsed?)
                    .await
                    .map(|path| Some(serde_json::json!(path)));
            }
            let (target, fields) = screen_of_push(&request, &environment)?;
            crate::screen_bridge::write_screen(&app, target, fields)
                .await
                .map(|()| None)
        })
    })
}

/// A bot is made in the Orca of the connection's environment, never of one the request names, and no `SOUL.md` is written on this Mac: the PC writes the role into its own (A-64). The name and the role are checked before Orca is asked. `made` runs only after Orca answered the bot, to record its id for that environment (#2583).
async fn bot_answer<Fut>(
    environment: String,
    parsed: Result<crate::orca_bots::CreateParams, String>,
    create: impl FnOnce(String, crate::orca_bots::CreateParams) -> Fut,
    made: impl FnOnce(&str, &Value),
) -> Result<Value, String>
where
    Fut: Future<Output = Result<Value, String>>,
{
    let params = parsed?.checked()?;
    let answer = create(environment.clone(), params).await?;
    made(&environment, &answer);
    Ok(answer)
}

/// The name of the change that makes the Todo screen read its list again (`RULES.changes` of `screen_bridge`).
const TODO_CHANGED: &str = "todo";

/// Todo is answered for any PC the owner agreed to, with no switch of its own and with the provider tokens of this Mac, which no answer carries (T-1, #2438). A task that was added is told to the Todo screen of the app, which reads its list again. What is read or added is data, the owner's Todo: it is answered, never run.
async fn todo_answer<Fut>(
    parsed: Result<todo_push::TodoPush, String>,
    answer: impl FnOnce(todo_push::TodoPush) -> Fut,
    changed: impl FnOnce(),
) -> Result<Value, String>
where
    Fut: Future<Output = Result<Value, String>>,
{
    let push = parsed?;
    let writes = push.is_write();
    let value = answer(push).await?;
    if writes {
        changed();
    }
    Ok(value)
}

const THREAD_NOT_READ: &str = "スレッドの欄を読めませんでした";

/// Only the field `thread` goes back: `reply` is the draft the owner is writing, and no PC is let read it (S-7).
fn thread_answer(mut fields: crate::screen_bridge::Fields) -> Result<Value, String> {
    fields
        .remove("thread")
        .map(Value::String)
        .ok_or_else(|| THREAD_NOT_READ.to_owned())
}

const MAIL_NOT_ALLOWED: &str = "この PC にはメールの読み取りが許可されていません";

/// The switch of that environment is read first, at this push (`mail_allowed`), and a PC that is not let gets nothing, not even the reason a request could not be read. The environment is the connection's, never a value of the request (M-16, #2103).
async fn mail_answer(
    config: &Path,
    environment: &str,
    parsed: Result<mail_push::MailPush, String>,
    auth: &crate::auth::Auth,
) -> Result<Value, String> {
    let (owned, name) = (config.to_owned(), environment.to_owned());
    if !orca::blocking(move || mail_allowed(&owned, &name)).await?? {
        return Err(MAIL_NOT_ALLOWED.to_owned());
    }
    parsed?.answer(config, auth).await
}

fn push_targets(saved: &[String], pins: &BTreeMap<String, Pin>) -> Vec<String> {
    saved
        .iter()
        .filter(|name| pins.contains_key(*name))
        .cloned()
        .collect()
}

static SUBSCRIPTIONS: LazyLock<Subscriptions> = LazyLock::new(Subscriptions::default);

fn keep_pushes_to(app: &tauri::AppHandle, config: &Path, app_version: &str, targets: Vec<String>) {
    let (config, app_version) = (config.to_owned(), app_version.to_owned());
    SUBSCRIPTIONS.set(&targets, |environment| {
        keep_pushes(
            config.clone(),
            environment.to_owned(),
            app_version.clone(),
            push_handler(app.clone(), config.clone(), environment.to_owned()),
        )
    });
}

/// A list that cannot be read changes nothing: the connections that are open stay.
pub async fn sync_pushes(
    app: &tauri::AppHandle,
    config: &Path,
    app_version: &str,
) -> Result<(), String> {
    // One run at a time, so that the run that reads the menu last also sets the connections last: the saved setting wins however the switches of the menu are ordered.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE_AT_A_TIME.lock().await;
    let orca_on = |config: PathBuf| async move {
        orca::blocking(move || {
            crate::side_menu::screen_on(&config, crate::side_menu::MenuScreen::Orca)
        })
        .await
    };
    // While the development screen is off in the menu (A-50, #680) no connection is kept: the list of Orca is not even asked, and every one that is open is ended.
    let mut saved = if orca_on(config.to_owned()).await? {
        orca::blocking(crate::orca_link::environment_names).await??
    } else {
        Vec::new()
    };
    // The list took time to read: the menu is read again right before the connections are set.
    if !orca_on(config.to_owned()).await? {
        saved.clear();
    }
    let owned = config.to_owned();
    let targets =
        orca::blocking(move || pins(&owned).map(|pins| push_targets(&saved, &pins))).await??;
    keep_pushes_to(app, config, app_version, targets);
    Ok(())
}

/// So that one taken out of Orca's list, or added to it, is noticed.
const PUSH_SYNC: Duration = Duration::from_secs(30);

/// A failure is logged when its words change, so that an Orca that is not there does not fill the log.
pub fn start_pushes(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let version = app.package_info().version.to_string();
        let mut last_failure: Option<String> = None;
        let mut tick = tokio::time::interval(PUSH_SYNC);
        loop {
            tick.tick().await;
            let done = match config_dir(&app) {
                Ok(config) => sync_pushes(&app, &config, &version).await,
                Err(e) => Err(e),
            };
            match done {
                Ok(()) => last_failure = None,
                Err(e) if last_failure.as_ref() != Some(&e) => {
                    crate::gmail::log_failure("formation_pushes", "-", e.clone());
                    last_failure = Some(e);
                }
                Err(_) => {}
            }
        }
    });
}

impl Drop for Subscriptions {
    fn drop(&mut self) {
        for task in self
            .0
            .get_mut()
            .unwrap_or_else(PoisonError::into_inner)
            .values()
        {
            task.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::formation_server::{serve, serve_with, Hub, Setup};
    use std::{
        cell::RefCell,
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
    };
    use tokio::net::TcpListener;

    #[test]
    fn a_start_or_a_placement_is_not_done_again_until_the_pause_is_over() {
        let now = Instant::now();
        assert!(act_due(None, now));
        assert!(!act_due(Some(now), now));
        assert!(!act_due(
            Some(now),
            now + ACT_PAUSE - Duration::from_secs(1)
        ));
        assert!(act_due(Some(now), now + ACT_PAUSE));
    }

    #[test]
    fn a_pc_has_one_start_or_placement_at_a_time_and_a_pause_after_it() {
        let acting = Acting::default();
        let now = Instant::now();
        let Begin::Run(first) = acting.begin("pc", Do::Start, now) else {
            panic!("the first one runs");
        };
        assert!(matches!(
            acting.begin("other", Do::Start, now),
            Begin::Run(_)
        ));
        assert!(matches!(
            acting.begin("pc", Do::Place, now),
            Begin::Running(Do::Start)
        ));
        drop(first);
        assert!(matches!(
            acting.begin("pc", Do::Start, Instant::now()),
            Begin::Paused
        ));
        assert!(matches!(
            acting.begin("pc", Do::Place, Instant::now()),
            Begin::Run(_)
        ));
        assert_eq!(in_progress(Do::Start), "その PC のサーバーを起動しています");
        assert_eq!(
            in_progress(Do::Place),
            "その PC のサーバーを入れ直しています"
        );
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-formation-remote-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn key_text(seed: u8) -> String {
        STANDARD.encode([seed; 32])
    }

    #[test]
    fn the_app_key_is_made_once_and_then_read() {
        let stored = RefCell::new(None::<String>);
        let sets = RefCell::new(0);
        let get = || -> Result<Option<String>, String> { Ok(stored.borrow().clone()) };
        let set = |value: &str| -> Result<(), String> {
            *stored.borrow_mut() = Some(value.to_owned());
            *sets.borrow_mut() += 1;
            Ok(())
        };
        let first = secret_with(&get, &set).unwrap();
        let second = secret_with(&get, &set).unwrap();
        assert_eq!(first, second);
        assert_eq!(*sets.borrow(), 1);
        assert_eq!(
            stored.borrow().as_deref(),
            Some(STANDARD.encode(first).as_str())
        );
    }

    #[test]
    fn a_stored_value_that_is_no_key_is_an_error_and_is_not_replaced() {
        let set = |_: &str| -> Result<(), String> { panic!("must not be written") };
        for bad in ["", "abc", "AAAA", &STANDARD.encode([1u8; 16])] {
            let error = secret_with(&|| Ok(Some(bad.to_owned())), &set).unwrap_err();
            assert!(error.contains("壊れています"), "{bad:?}: {error}");
        }
        assert!(secret_with(&|| Err("locked".into()), &set).is_err());
        let failing = |_: &str| -> Result<(), String> { Err("denied".into()) };
        assert_eq!(secret_with(&|| Ok(None), &failing).unwrap_err(), "denied");
    }

    #[test]
    fn pins_are_read_written_and_forgotten_by_environment() {
        let config = temp_dir("pins");
        assert!(pins(&config).unwrap().is_empty());
        let pin = |seed: u8, version: &str| Pin {
            key: key_text(seed),
            version: version.to_owned(),
            mail: false,
        };
        set_pin(&config, "mac-studio", pin(1, "0.83.0")).unwrap();
        set_pin(&config, "mac-mini", pin(2, "0.83.0")).unwrap();
        set_pin(&config, "mac-studio", pin(3, "0.84.0")).unwrap();
        let all = pins(&config).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all["mac-studio"], pin(3, "0.84.0"));
        assert_eq!(all["mac-mini"], pin(2, "0.83.0"));
        assert!(forget_pin(&config, "mac-studio").unwrap());
        assert!(!forget_pin(&config, "mac-studio").unwrap());
        assert_eq!(
            pins(&config).unwrap().keys().collect::<Vec<_>>(),
            ["mac-mini"]
        );
        assert!(!config.join("formation-remote.json.tmp").exists());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_file_of_pins_that_is_no_pins_is_an_error_and_an_empty_or_new_one_has_none() {
        assert!(parse_pins("").unwrap().is_empty());
        assert!(parse_pins("{}").unwrap().is_empty());
        assert!(parse_pins(r#"{"environments":{"a":{"key":"k","version":"1.0.0"}}}"#).is_ok());
        for bad in [
            "[1]",
            "{",
            r#"{"environments":{"a":{"key":"k"}}}"#,
            r#"{"environments":[]}"#,
        ] {
            assert!(parse_pins(bad).is_err(), "{bad}");
        }
        let config = temp_dir("pins-bad");
        std::fs::write(config.join(PINS_FILE), "nope").unwrap();
        assert!(pins(&config).is_err());
        let pin = Pin {
            key: key_text(1),
            version: "1.0.0".into(),
            mail: false,
        };
        assert!(set_pin(&config, "x", pin).is_err());
        assert_eq!(
            std::fs::read_to_string(config.join(PINS_FILE)).unwrap(),
            "nope"
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn only_a_release_version_has_a_program_to_fetch() {
        for ok in ["0.83.0", "1.2.3", "10.20.30"] {
            assert!(check_version(ok).is_ok(), "{ok}");
        }
        let dev = check_version("0.0.0").unwrap_err();
        assert!(dev.contains("開発版"), "{dev}");
        for bad in [
            "",
            "1.2",
            "1.2.3.4",
            "1.2.x",
            "v1.2.3",
            "1.2.3-beta",
            "1..3",
            "1.2.3; rm -rf /",
            "1.2.1234567",
        ] {
            assert!(check_version(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_release_is_the_one_of_the_updater_endpoint_of_the_app() {
        let url = release_url(TAURI_CONF, "0.83.0").unwrap();
        let suffix = "/releases/download/v0.83.0/tsunagiai.app.tar.gz";
        assert!(
            url.starts_with("https://github.com/") && url.ends_with(suffix),
            "{url}"
        );
        let repo = url
            .strip_prefix("https://github.com/")
            .unwrap()
            .strip_suffix(suffix)
            .unwrap();
        assert!(TAURI_CONF.contains(&format!(
            "https://github.com/{repo}/releases/latest/download/latest.json"
        )));
        let conf = |endpoint: &str| {
            serde_json::json!({"plugins": {"updater": {"endpoints": [endpoint]}}}).to_string()
        };
        assert_eq!(
            release_url(
                &conf("https://github.com/o/r/releases/latest/download/latest.json"),
                "1.2.3"
            )
            .unwrap(),
            "https://github.com/o/r/releases/download/v1.2.3/tsunagiai.app.tar.gz"
        );
        for bad in [
            "https://example.com/o/r/releases/latest/download/latest.json",
            "http://github.com/o/r/releases/latest/download/latest.json",
            "https://github.com/o/r/x/releases/latest/download/latest.json",
            "https://github.com/o/releases/latest/download/latest.json",
            "https://github.com/o r/r/releases/latest/download/latest.json",
            "https://github.com/o/r/releases/latest/download/other.json",
            "",
        ] {
            assert!(release_url(&conf(bad), "1.2.3").is_err(), "{bad}");
        }
        assert!(release_url("{}", "1.2.3").is_err());
        assert!(release_url("nope", "1.2.3").is_err());
        assert!(release_url(TAURI_CONF, "0.0.0").is_err());
    }

    #[test]
    fn the_team_id_is_read_from_the_signature_of_the_app_and_none_is_a_reason() {
        let signed = "Executable=/x\nIdentifier=jp.mysis.tsunagiai\nAuthority=Apple Development: someone (ABCDE12345)\nTeamIdentifier=ABCDE12345\nSealed Resources=none\n";
        assert_eq!(parse_team_id(signed).unwrap(), "ABCDE12345");
        assert_eq!(
            parse_team_id("TeamIdentifier=0123456789").unwrap(),
            "0123456789"
        );
        for bad in [
            "",
            "Signature=adhoc\nTeamIdentifier=not set\n",
            "code object is not signed at all",
            "TeamIdentifier=\n",
            "TeamIdentifier=abcde12345\n",
            "TeamIdentifier=ABCDE1234\n",
            "TeamIdentifier=ABCDE12345X\n",
            "TeamIdentifier=ABC\"E12345\n",
        ] {
            let reason = parse_team_id(bad).unwrap_err();
            assert!(reason.contains("Team ID"), "{bad:?}: {reason}");
        }
    }

    #[test]
    fn the_server_is_put_at_an_ip_address_and_a_name_is_refused_with_the_reason() {
        assert_eq!(parse_host("10.0.0.2").unwrap().to_string(), "10.0.0.2");
        assert_eq!(parse_host("fe80::1").unwrap().to_string(), "fe80::1");
        for bad in [
            "mac-studio.local",
            "",
            "10.0.0.2:6768",
            "[::1]",
            "10.0.0.2; rm",
            "fe80::1%en0",
        ] {
            let reason = parse_host(bad).unwrap_err();
            assert!(reason.contains("IP アドレス"), "{bad:?}: {reason}");
        }
    }

    const URL: &str = "https://github.com/o/r/releases/download/v1.2.3/tsunagiai.app.tar.gz";

    fn place_text() -> String {
        place_command(URL, "1.2.3", "ABCDE12345", "10.0.0.2", &key_text(1)).unwrap()
    }

    #[test]
    fn the_place_command_is_one_line_in_one_quoted_word_that_no_shell_reads_differently() {
        let command = place_text();
        assert!(command.starts_with("sh -c '") && command.ends_with('\''));
        assert!(!command.contains('\n'));
        // The script has no single quote, so the word is closed by the last one only; and no backslash but before a double quote, which fish does not read as an escape in single quotes.
        assert_eq!(command.matches('\'').count(), 2);
        let mut rest = command.as_str();
        while let Some(at) = rest.find('\\') {
            assert!(rest[at + 1..].starts_with('"'), "{}", &rest[at..]);
            rest = &rest[at + 2..];
        }
        // It is the steps, in order, with the values the caller gave.
        let at = |needle: &str| {
            command
                .find(needle)
                .unwrap_or_else(|| panic!("{needle} is not in {command}"))
        };
        let steps = [
            "uname -sm",
            "mktemp -d",
            URL,
            "tar -xzf",
            "tsunagiai.app/Contents/MacOS/tsunagiai-mcp",
            "codesign --verify --strict \"$m\"",
            "leaf[subject.OU] = ",
            "ABCDE12345",
            "mkdir -p \"$d\"",
            "mv -f \"$d/tsunagiai-mcp.new\" \"$d/tsunagiai-mcp\"",
            "mv -f \"$d/version.new\" \"$d/version\"",
            "exec \"$d/tsunagiai-mcp\" --serve --bind 10.0.0.2 --client-key ",
        ];
        let places: Vec<usize> = steps.iter().map(|s| at(s)).collect();
        assert!(places.windows(2).all(|w| w[0] <= w[1]), "{places:?}");
        assert!(command.contains("echo \"1.2.3\" > \"$d/version.new\""));
        assert!(command.contains(&format!("--client-key {}'", key_text(1))));
        assert!(command.contains("$HOME/Library/Application Support/jp.mysis.tsunagiai/remote"));
        // The typed text does not hold the prefix of the error line, which the terminal shows back.
        assert!(!command.contains(error_line("").trim_end()));
        assert!(command.contains("fail()"));
    }

    #[test]
    fn a_value_that_a_shell_could_read_is_refused_before_a_command_is_made() {
        let key = key_text(1);
        let make = |url: &str, version: &str, team: &str, host: &str, client: &str| {
            place_command(url, version, team, host, client)
        };
        assert!(make(URL, "1.2.3", "ABCDE12345", "10.0.0.2", &key).is_ok());
        assert!(make(URL, "0.0.0", "ABCDE12345", "10.0.0.2", &key).is_err());
        assert!(make(URL, "1.2.3; x", "ABCDE12345", "10.0.0.2", &key).is_err());
        assert!(make(URL, "1.2.3", "ABCDE1234", "10.0.0.2", &key).is_err());
        assert!(make(URL, "1.2.3", "ABCDE1234\"", "10.0.0.2", &key).is_err());
        assert!(make(URL, "1.2.3", "ABCDE12345", "mac.local", &key).is_err());
        assert!(make(URL, "1.2.3", "ABCDE12345", "10.0.0.2; x", &key).is_err());
        assert!(make(URL, "1.2.3", "ABCDE12345", "10.0.0.2", "AAAA").is_err());
        assert!(make(URL, "1.2.3", "ABCDE12345", "10.0.0.2", "a; b").is_err());
        assert!(make(
            "http://github.com/x",
            "1.2.3",
            "ABCDE12345",
            "10.0.0.2",
            &key
        )
        .is_err());
        assert!(make(
            "https://github.com/x\"; id",
            "1.2.3",
            "ABCDE12345",
            "10.0.0.2",
            &key
        )
        .is_err());
        assert!(make(
            "https://example.com/x",
            "1.2.3",
            "ABCDE12345",
            "10.0.0.2",
            &key
        )
        .is_err());
    }

    #[test]
    fn the_start_command_runs_the_placed_program_with_serve_and_bind_only() {
        let command = start_command("10.0.0.2").unwrap();
        assert!(command.starts_with("sh -c '") && command.ends_with("--serve --bind 10.0.0.2'"));
        assert!(!command.contains('\n') && !command.contains("--client-key"));
        assert_eq!(command.matches('\'').count(), 2);
        assert!(command.contains(
            "m=\"$HOME/Library/Application Support/jp.mysis.tsunagiai/remote/tsunagiai-mcp\""
        ));
        assert!(!command.contains(error_line("").trim_end()));
        assert!(start_command("mac.local").is_err());
        assert!(start_command("10.0.0.2; x").is_err());
    }

    struct Pc {
        home: PathBuf,
        bin: PathBuf,
    }

    impl Pc {
        /// A PC whose `uname`, `curl`, `tar` and `codesign` are stand-ins: `curl` writes a file and keeps its URL, `tar` makes the program (a script that keeps its arguments and prints a ready line), and `codesign` keeps its arguments and fails as `FAIL_CODESIGN` says (`any`: every call, `team`: the one with `-R`).
        fn new(name: &str, machine: &str) -> Self {
            let root = temp_dir(name);
            let (home, bin) = (root.join("home"), root.join("bin"));
            std::fs::create_dir_all(&home).unwrap();
            std::fs::create_dir_all(&bin).unwrap();
            let pc = Self { home, bin };
            pc.stand_in("uname", &format!("echo '{machine}'"));
            pc.stand_in(
                "curl",
                "while [ $# -gt 0 ]; do case \"$1\" in -o) out=\"$2\"; shift;; http*) url=\"$1\";; esac; shift; done; echo \"$url\" >> \"$HOME/curl.log\"; echo archive > \"$out\"",
            );
            let ready = format!("TSUNAGIAI-SERVE {} 1.2.3", key_text(5));
            pc.stand_in(
                "tar",
                &format!(
                    "while [ $# -gt 0 ]; do case \"$1\" in -C) dir=\"$2\"; shift;; tsunagiai.app/*) member=\"$1\";; esac; shift; done; mkdir -p \"$dir/$(dirname \"$member\")\"; printf '%s\\n' '#!/bin/sh' 'echo \"$@\" > \"$(dirname \"$0\")/args\"' 'echo \"{ready}\"' > \"$dir/$member\"; chmod 755 \"$dir/$member\""
                ),
            );
            pc.stand_in(
                "codesign",
                "echo \"$@\" >> \"$HOME/codesign.log\"; case \"$FAIL_CODESIGN\" in any) exit 1;; team) case \"$*\" in *-R=*) exit 1;; esac;; esac; exit 0",
            );
            pc
        }

        fn stand_in(&self, name: &str, script: &str) {
            use std::os::unix::fs::PermissionsExt;
            let path = self.bin.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        fn remote(&self) -> PathBuf {
            self.home
                .join("Library/Application Support/jp.mysis.tsunagiai/remote")
        }

        fn run(&self, command: &str, fail_codesign: &str) -> String {
            let out = std::process::Command::new("sh")
                .arg("-c")
                .arg(command)
                .env_clear()
                .env("HOME", &self.home)
                .env("PATH", format!("{}:/usr/bin:/bin", self.bin.display()))
                .env("FAIL_CODESIGN", fail_codesign)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        }

        fn done(self) {
            std::fs::remove_dir_all(self.home.parent().unwrap()).unwrap();
        }
    }

    fn first_served(output: &str) -> Served {
        let lines: Vec<String> = output.lines().map(str::to_owned).collect();
        served_in(&lines).unwrap_or_else(|| panic!("no line in {output:?}"))
    }

    #[test]
    fn the_place_command_puts_the_program_with_its_version_and_starts_it() {
        let pc = Pc::new("place-ok", "Darwin arm64");
        let output = pc.run(&place_text(), "");
        assert_eq!(
            first_served(&output),
            Served::Ready {
                key: key_text(5),
                version: "1.2.3".into()
            }
        );
        let remote = pc.remote();
        assert_eq!(
            std::fs::read_to_string(remote.join("version")).unwrap(),
            "1.2.3\n"
        );
        assert_eq!(
            std::fs::read_to_string(remote.join("args")).unwrap().trim(),
            format!("--serve --bind 10.0.0.2 --client-key {}", key_text(1))
        );
        assert!(remote.join("tsunagiai-mcp").is_file());
        assert!(!remote.join("tsunagiai-mcp.new").exists() && !remote.join("version.new").exists());
        assert_eq!(
            std::fs::read_to_string(pc.home.join("curl.log"))
                .unwrap()
                .trim(),
            URL
        );
        let log = std::fs::read_to_string(pc.home.join("codesign.log")).unwrap();
        let calls: Vec<&str> = log.lines().collect();
        assert_eq!(calls.len(), 2);
        assert!(calls[0].starts_with("--verify --strict ") && !calls[0].contains("-R="));
        assert!(calls[1]
            .contains("-R=anchor apple generic and certificate leaf[subject.OU] = \"ABCDE12345\""));
        pc.done();
    }

    #[test]
    fn a_place_command_that_fails_prints_the_reason_and_puts_nothing() {
        let cases = [
            ("Darwin x86_64", "", "macOS"),
            ("Linux aarch64", "", "macOS"),
            ("Darwin arm64", "any", "署名が正しくありません"),
            ("Darwin arm64", "team", "署名が、つなぎAI の署名と違います"),
        ];
        for (n, (machine, fail, reason)) in cases.into_iter().enumerate() {
            let pc = Pc::new(&format!("place-fail-{n}"), machine);
            let output = pc.run(&place_text(), fail);
            match first_served(&output) {
                Served::Failed(text) => {
                    assert!(text.contains(reason), "{machine} {fail}: {text}");
                }
                other => panic!("{other:?}"),
            }
            assert!(
                !pc.remote().join("tsunagiai-mcp").exists(),
                "{machine} {fail}"
            );
            assert!(!pc.remote().join("version").exists(), "{machine} {fail}");
            pc.done();
        }
    }

    #[test]
    fn the_start_command_runs_the_placed_program_and_says_when_there_is_none() {
        let pc = Pc::new("start", "Darwin arm64");
        let command = start_command("10.0.0.2").unwrap();
        match first_served(&pc.run(&command, "")) {
            Served::Failed(text) => assert!(text.contains("置かれていません"), "{text}"),
            other => panic!("{other:?}"),
        }
        pc.run(&place_text(), "");
        std::fs::remove_file(pc.remote().join("args")).unwrap();
        assert!(matches!(
            first_served(&pc.run(&command, "")),
            Served::Ready { .. }
        ));
        assert_eq!(
            std::fs::read_to_string(pc.remote().join("args"))
                .unwrap()
                .trim(),
            "--serve --bind 10.0.0.2"
        );
        pc.done();
    }

    fn lines(list: &[&str]) -> Vec<String> {
        list.iter().map(|l| (*l).to_owned()).collect()
    }

    #[test]
    fn the_first_ready_or_error_line_of_the_screen_is_what_the_program_printed() {
        let ready = formation_server::ready_line(&key_text(2), "1.2.3");
        let failed = error_line("ポートが使われています");
        assert_eq!(
            served_in(&lines(&["$ sh -c 'x'", "", &format!("  {ready}  "), "$ "])),
            Some(Served::Ready {
                key: key_text(2),
                version: "1.2.3".into()
            })
        );
        assert_eq!(
            served_in(&lines(&["$ x", &failed])),
            Some(Served::Failed("ポートが使われています".into()))
        );
        assert_eq!(
            served_in(&lines(&[&failed, &ready])),
            Some(Served::Failed("ポートが使われています".into()))
        );
        for none in [
            lines(&[]),
            lines(&["$ ", "TSUNAGIAI-SERVE-STOPPED", "TSUNAGIAI-SERVE nokey 1"]),
            lines(&[&format!("$ echo {ready}")]),
        ] {
            assert_eq!(served_in(&none), None, "{none:?}");
        }
    }

    #[test]
    fn the_screen_is_read_until_a_line_is_there_and_not_past_the_time() {
        let ready = formation_server::ready_line(&key_text(2), "1.2.3");
        let mut reads = 0;
        let got = wait_line(
            &mut || {
                reads += 1;
                match reads {
                    1 => Ok(lines(&["$ "])),
                    2 => Err("busy".into()),
                    _ => Ok(lines(&["$ ", &ready])),
                }
            },
            Duration::from_secs(5),
            Duration::from_millis(1),
            &served_in,
        );
        assert_eq!(
            got,
            Ok(Served::Ready {
                key: key_text(2),
                version: "1.2.3".into()
            })
        );
        assert_eq!(reads, 3);
        let silent = wait_line(
            &mut || Ok(lines(&["$ "])),
            Duration::from_millis(30),
            Duration::from_millis(5),
            &served_in,
        );
        assert_eq!(silent, Err("時間内にサーバーが答えませんでした".to_owned()));
        let broken = wait_line(
            &mut || Err("Orca が応答しません".into()),
            Duration::from_millis(30),
            Duration::from_millis(5),
            &served_in,
        )
        .unwrap_err();
        assert!(broken.contains("Orca が応答しません"), "{broken}");
    }

    #[test]
    fn the_terminal_is_made_in_the_floating_terminal_of_the_environment_and_always_closed() {
        let ready = formation_server::ready_line(&key_text(2), "1.2.3");
        let failed = error_line("no");
        let run = |screens: Vec<Result<Value, String>>, create: Value| {
            let calls = RefCell::new(Vec::<Vec<String>>::new());
            let queue = RefCell::new(screens.into_iter());
            let write = |args: &[String]| {
                calls.borrow_mut().push(args.to_vec());
                Ok(create.clone())
            };
            let read = |args: &[String]| {
                calls.borrow_mut().push(args.to_vec());
                queue
                    .borrow_mut()
                    .next()
                    .unwrap_or(Ok(serde_json::json!({})))
            };
            let got = run_terminal(
                "mac-studio",
                "sh -c 'x'",
                Duration::from_millis(40),
                Duration::from_millis(5),
                &write,
                &read,
            );
            (got, calls.into_inner())
        };
        let screen = |text: &str| Ok(serde_json::json!({"terminal": {"tail": ["$ ", text]}}));
        let made = serde_json::json!({"terminal": {"handle": "term_1"}});
        let (got, calls) = run(vec![screen(&ready)], made.clone());
        assert_eq!(
            got,
            Ok(Served::Ready {
                key: key_text(2),
                version: "1.2.3".into()
            })
        );
        let steps: Vec<String> = calls.iter().map(|a| a[..2].join(" ")).collect();
        assert_eq!(
            steps,
            ["terminal create", "terminal read", "terminal close"]
        );
        assert_eq!(
            calls[0],
            [
                "terminal",
                "create",
                "--worktree",
                "global-floating-terminal",
                "--title",
                "tsunagiai-server",
                "--command",
                "sh -c 'x'",
                "--json",
                "--environment=mac-studio"
            ]
        );
        assert_eq!(
            calls[1],
            [
                "terminal",
                "read",
                "--terminal",
                "term_1",
                "--screen",
                "--json",
                "--environment=mac-studio"
            ]
        );
        assert_eq!(calls[2][..4], ["terminal", "close", "--terminal", "term_1"]);
        assert_eq!(calls[2].last().unwrap(), "--environment=mac-studio");
        let (got, calls) = run(vec![screen(&failed)], made.clone());
        assert_eq!(got, Ok(Served::Failed("no".into())));
        assert_eq!(calls.last().unwrap()[1], "close");
        let (got, calls) = run(vec![], made);
        assert!(got.is_err());
        assert_eq!(calls.last().unwrap()[1], "close");
        let (got, calls) = run(vec![], serde_json::json!({}));
        assert!(got.is_err());
        assert_eq!(calls.len(), 1);
    }

    fn mail_pin(seed: u8) -> Pin {
        Pin {
            key: key_text(seed),
            version: "1.2.3".to_owned(),
            mail: false,
        }
    }

    #[test]
    fn a_pin_of_an_old_file_has_no_permission_to_read_mail() {
        let old = r#"{"environments":{"a":{"key":"k","version":"1.0.0"}}}"#;
        assert!(!parse_pins(old).unwrap()["a"].mail);
        let on = r#"{"environments":{"a":{"key":"k","version":"1.0.0","mail":true}}}"#;
        assert!(parse_pins(on).unwrap()["a"].mail);
    }

    #[test]
    fn the_permission_is_set_per_environment_and_a_placement_keeps_it() {
        let config = temp_dir("mail-set");
        assert!(set_mail(&config, "pc-a", true)
            .unwrap_err()
            .contains("同意がありません"));
        assert!(!mail_allowed(&config, "pc-a").unwrap());
        set_pin(&config, "pc-a", mail_pin(1)).unwrap();
        set_pin(&config, "pc-b", mail_pin(2)).unwrap();
        set_mail(&config, "pc-a", true).unwrap();
        assert!(mail_allowed(&config, "pc-a").unwrap());
        assert!(!mail_allowed(&config, "pc-b").unwrap());
        let kept = set_pin(
            &config,
            "pc-a",
            Pin {
                version: "1.2.4".into(),
                ..mail_pin(3)
            },
        )
        .unwrap();
        assert!(kept.mail);
        assert_eq!(kept.version, "1.2.4");
        assert!(mail_allowed(&config, "pc-a").unwrap());
        assert_eq!(
            consents(&config)
                .unwrap()
                .iter()
                .map(|c| c.mail)
                .collect::<Vec<_>>(),
            [true, false]
        );
        set_mail(&config, "pc-a", false).unwrap();
        assert!(!mail_allowed(&config, "pc-a").unwrap());
        set_mail(&config, "pc-a", true).unwrap();
        forget_pin(&config, "pc-a").unwrap();
        assert!(!mail_allowed(&config, "pc-a").unwrap());
        set_pin(&config, "pc-a", mail_pin(4)).unwrap();
        assert!(!mail_allowed(&config, "pc-a").unwrap());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[tokio::test]
    async fn a_todo_push_is_answered_and_only_an_add_tells_the_todo_screen() {
        let told = std::cell::Cell::new(0);
        let answer = |push: todo_push::TodoPush| async move {
            Ok(match push {
                todo_push::TodoPush::AddTask { .. } => serde_json::json!({"added": true}),
                _ => serde_json::json!({"providers": []}),
            })
        };
        let run = |request: PushRequest| {
            let parsed = todo_push::TodoPush::of(&request).unwrap();
            todo_answer(parsed, answer, || told.set(told.get() + 1))
        };
        let todo = |method: &str, params: Value| PushRequest {
            method: method.to_owned(),
            params,
        };
        assert_eq!(
            run(todo("todo.projects", serde_json::json!({}))).await,
            Ok(serde_json::json!({"providers": []}))
        );
        assert_eq!(
            run(todo("todo.tasks", Value::Null)).await,
            Ok(serde_json::json!({"providers": []}))
        );
        assert_eq!(told.get(), 0);
        assert_eq!(
            run(todo(
                "todo.update_task",
                serde_json::json!({"id": "t1", "description": "updated"})
            ))
            .await,
            Ok(serde_json::json!({"providers": []}))
        );
        assert_eq!(told.get(), 1);
        assert_eq!(
            run(todo("todo.add_task", serde_json::json!({"content": "a"}))).await,
            Ok(serde_json::json!({"added": true}))
        );
        assert_eq!(told.get(), 2);
    }

    #[tokio::test]
    async fn a_todo_push_that_fails_or_cannot_be_read_tells_nothing_and_quotes_nothing_of_the_request(
    ) {
        let told = std::cell::Cell::new(0);
        let failing = |_push: todo_push::TodoPush| async {
            Err::<Value, _>("つながりません".to_owned())
        };
        let add = todo_push::TodoPush::of(&PushRequest {
            method: "todo.add_task".to_owned(),
            params: serde_json::json!({"content": "a"}),
        })
        .unwrap();
        assert_eq!(
            todo_answer(add, failing, || told.set(1)).await,
            Err("つながりません".to_owned())
        );
        for params in [
            serde_json::json!({"content": "a", "environment": "pc-b"}),
            serde_json::json!({"provider": "pc-b"}),
        ] {
            let method = if params.get("content").is_some() {
                "todo.add_task"
            } else {
                "todo.tasks"
            };
            let parsed = todo_push::TodoPush::of(&PushRequest {
                method: method.to_owned(),
                params,
            })
            .unwrap();
            let reason = todo_answer(
                parsed,
                |_| async { panic!("answered a request that was not read") },
                || told.set(1),
            )
            .await
            .unwrap_err();
            assert_eq!(reason, "依頼を読めませんでした");
        }
        assert_eq!(told.get(), 0);
    }

    #[tokio::test]
    async fn a_bot_is_made_in_the_environment_of_the_connection_after_its_name_and_role_are_checked(
    ) {
        let seen = std::cell::RefCell::new(Vec::new());
        let made_for = std::cell::RefCell::new(Vec::new());
        let create = |environment: String, params: crate::orca_bots::CreateParams| {
            seen.borrow_mut().push((environment, params));
            async { Ok(serde_json::json!({"id": "b1"})) }
        };
        let made = |environment: &str, answer: &Value| {
            made_for
                .borrow_mut()
                .push((environment.to_owned(), answer.clone()));
        };
        let request = |params: Value| PushRequest {
            method: crate::orca_bots::PUSH_METHOD.to_owned(),
            params,
        };
        let parsed =
            |params: Value| crate::orca_bots::CreateParams::of_push(&request(params)).unwrap();
        assert_eq!(
            bot_answer(
                "pc-a".to_owned(),
                parsed(serde_json::json!({"name": " reviewer ", "role": "レビュー係"})),
                create,
                made
            )
            .await,
            Ok(serde_json::json!({"id": "b1"}))
        );
        assert_eq!(
            *made_for.borrow(),
            [("pc-a".to_owned(), serde_json::json!({"id": "b1"}))]
        );
        assert_eq!(
            *seen.borrow(),
            [(
                "pc-a".to_owned(),
                crate::orca_bots::CreateParams {
                    name: "reviewer".into(),
                    role: "レビュー係".into()
                }
            )]
        );
        for params in [
            serde_json::json!({"name": ""}),
            serde_json::json!({"name": "a\nb"}),
            serde_json::json!({"name": "a", "role": "a\tb"}),
            serde_json::json!({"name": "a", "environment": "pc-b"}),
        ] {
            assert!(bot_answer("pc-a".to_owned(), parsed(params), create, made)
                .await
                .is_err());
        }
        assert_eq!(seen.borrow().len(), 1);
        assert_eq!(made_for.borrow().len(), 1);
        let failed = bot_answer(
            "pc-a".to_owned(),
            parsed(serde_json::json!({"name": "ok"})),
            |_, _| async { Err::<Value, String>("Orca に接続できません".to_owned()) },
            made,
        )
        .await;
        assert_eq!(failed, Err("Orca に接続できません".to_owned()));
        assert_eq!(made_for.borrow().len(), 1);
        let reason = bot_answer(
            "pc-a".to_owned(),
            parsed(serde_json::json!({"name": "secret-name", "environment": "pc-b"})),
            create,
            made,
        )
        .await
        .unwrap_err();
        assert!(!reason.contains("secret-name"), "{reason}");
        assert!(
            crate::orca_bots::CreateParams::of_push(&request(Value::Null))
                .unwrap()
                .is_err()
        );
        assert!(crate::orca_bots::CreateParams::of_push(&PushRequest {
            method: "document.place".to_owned(),
            params: serde_json::json!({"name": "a"}),
        })
        .is_none());
    }

    #[test]
    fn a_todo_method_that_is_not_known_is_left_to_be_refused() {
        let unknown = PushRequest {
            method: "todo.delete".to_owned(),
            params: serde_json::json!({"id": "t1"}),
        };
        assert!(todo_push::TodoPush::of(&unknown).is_none());
        assert_eq!(
            screen_of_push(&unknown, "pc-a").unwrap_err(),
            "アプリはこの依頼を受けられません"
        );
    }

    #[tokio::test]
    async fn a_push_of_mail_is_answered_only_for_an_environment_that_is_let() {
        let config = temp_dir("mail-answer");
        let auth = crate::auth::Auth::new();
        let inbox = || mail_push::MailPush::of(&mail_push::inbox_push()).unwrap();
        assert_eq!(
            mail_answer(&config, "pc-a", inbox(), &auth).await,
            Err(MAIL_NOT_ALLOWED.to_owned())
        );
        set_pin(&config, "pc-a", mail_pin(1)).unwrap();
        set_pin(&config, "pc-b", mail_pin(2)).unwrap();
        set_mail(&config, "pc-b", true).unwrap();
        assert_eq!(
            mail_answer(&config, "pc-a", inbox(), &auth).await,
            Err(MAIL_NOT_ALLOWED.to_owned())
        );
        assert_eq!(
            mail_answer(&config, "pc-a", Err("依頼を読めませんでした".into()), &auth).await,
            Err(MAIL_NOT_ALLOWED.to_owned())
        );
        let value = mail_answer(&config, "pc-b", inbox(), &auth).await.unwrap();
        assert!(value.get("historyIds").is_none());
        assert_eq!(
            mail_answer(&config, "pc-b", Err("依頼を読めませんでした".into()), &auth).await,
            Err("依頼を読めませんでした".to_owned())
        );
        set_mail(&config, "pc-b", false).unwrap();
        assert_eq!(
            mail_answer(&config, "pc-b", inbox(), &auth).await,
            Err(MAIL_NOT_ALLOWED.to_owned())
        );
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_consents_are_the_pinned_environments_in_order_with_their_versions() {
        let config = temp_dir("consents");
        assert!(consents(&config).unwrap().is_empty());
        let pin = |seed: u8, version: &str| Pin {
            key: key_text(seed),
            version: version.to_owned(),
            mail: false,
        };
        set_pin(&config, "mac-studio", pin(1, "0.83.0")).unwrap();
        set_pin(&config, "box", pin(2, "0.84.0")).unwrap();
        assert_eq!(
            consents(&config).unwrap(),
            [
                FormationConsent {
                    environment: "box".into(),
                    version: "0.84.0".into(),
                    mail: false,
                },
                FormationConsent {
                    environment: "mac-studio".into(),
                    version: "0.83.0".into(),
                    mail: false,
                }
            ]
        );
        std::fs::write(config.join(PINS_FILE), "nope").unwrap();
        assert!(consents(&config).is_err());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_consent_is_taken_for_a_saved_environment_only() {
        assert!(check_consent_target("mac-studio").is_ok());
        for bad in ["local", "", "  "] {
            assert!(check_consent_target(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_stop_command_stops_the_placed_program_takes_remote_away_and_prints_its_own_line() {
        let command = stop_command();
        assert!(command.starts_with("sh -c '"), "{command}");
        assert!(command.contains("--serve-stop"), "{command}");
        assert!(
            command.contains(&format!("d=\"{}\"", remote_dir_shell())),
            "{command}"
        );
        assert!(command.contains("rm -rf \"$d\""), "{command}");
        assert!(
            command.contains(&format!("m=\"$d/{PROGRAM_FILE}\"")),
            "{command}"
        );
        assert!(command.contains("if [ -x \"$m\" ]"), "{command}");
        // The lines are printed from two halves: the typed text is no line.
        assert!(!command.contains(STOPPED_LINE), "{command}");
        assert!(!command.contains(&error_line("")), "{command}");
        let rm = command.find("rm -rf").unwrap();
        let echo = command.rfind("echo").unwrap();
        assert!(rm < echo, "{command}");
        assert_eq!(command.matches('\'').count(), 2, "{command}");
    }

    #[test]
    fn the_first_stopped_or_error_line_of_the_screen_is_what_the_stop_printed() {
        assert_eq!(
            stopped_in(&lines(&["$ x", "  TSUNAGIAI-SERVE-STOPPED  ", "$ "])),
            Some(Ok(()))
        );
        assert_eq!(
            stopped_in(&lines(&[&error_line("止められません"), STOPPED_LINE])),
            Some(Err("止められません".into()))
        );
        for none in [
            lines(&[]),
            lines(&["$ echo TSUNAGIAI-SERVE-STOPPED"]),
            lines(&[&formation_server::ready_line(&key_text(2), "1.2.3")]),
        ] {
            assert_eq!(stopped_in(&none), None, "{none:?}");
        }
    }

    fn pinned_config(name: &str) -> PathBuf {
        let config = temp_dir(name);
        for environment in ["mac-studio", "box"] {
            set_pin(
                &config,
                environment,
                Pin {
                    key: key_text(1),
                    version: "0.83.0".into(),
                    mail: false,
                },
            )
            .unwrap();
        }
        config
    }

    fn pinned_names(config: &Path) -> Vec<String> {
        pins(config).unwrap().into_keys().collect()
    }

    #[test]
    fn a_revocation_runs_the_stop_on_the_pc_and_then_forgets_only_that_pin() {
        let config = pinned_config("revoke-stop");
        let seen = RefCell::new(Vec::<(String, Duration)>::new());
        revoke_with(&config, "mac-studio", &|| false, &|command, wait| {
            assert!(pins(&config).unwrap().contains_key("mac-studio"));
            seen.borrow_mut().push((command.to_owned(), wait));
            Ok(Ok(()))
        })
        .unwrap();
        assert_eq!(*seen.borrow(), [(stop_command(), STOP_WAIT)]);
        assert_eq!(pinned_names(&config), ["box"]);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_revocation_of_an_environment_gone_from_orca_touches_no_pc_and_forgets_the_pin() {
        let config = pinned_config("revoke-gone");
        revoke_with(&config, "box", &|| true, &|_, _| {
            panic!("nothing is run on the PC")
        })
        .unwrap();
        assert_eq!(pinned_names(&config), ["mac-studio"]);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_stop_that_failed_keeps_the_consent_with_the_reason() {
        let config = pinned_config("revoke-failed");
        let reason = revoke_with(&config, "box", &|| false, &|_, _| {
            Ok(Err("サーバーを止められません".into()))
        })
        .unwrap_err();
        assert!(
            reason.contains("サーバーを止められませんでした") && reason.contains("止められません"),
            "{reason}"
        );
        let silent = revoke_with(&config, "box", &|| false, &|_, _| {
            Err("時間内にサーバーが答えませんでした".into())
        })
        .unwrap_err();
        assert_eq!(silent, "時間内にサーバーが答えませんでした");
        assert_eq!(pinned_names(&config), ["box", "mac-studio"]);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn an_environment_with_no_consent_has_none_to_take_back_and_nothing_is_run() {
        let config = pinned_config("revoke-none");
        let err = revoke_with(&config, "mac-mini", &|| false, &|_, _| {
            panic!("nothing is run on the PC")
        })
        .unwrap_err();
        assert!(
            err.contains("環境「mac-mini」") && err.contains("同意がありません"),
            "{err}"
        );
        assert_eq!(pinned_names(&config), ["box", "mac-studio"]);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn the_stop_terminal_waits_for_the_stopped_line_and_is_closed() {
        let calls = RefCell::new(Vec::<String>::new());
        let write = |args: &[String]| {
            calls.borrow_mut().push(args[..2].join(" "));
            Ok(serde_json::json!({"terminal": {"handle": "term_1"}}))
        };
        let read = |args: &[String]| {
            calls.borrow_mut().push(args[..2].join(" "));
            Ok(serde_json::json!({"terminal": {"tail": ["$ ", STOPPED_LINE]}}))
        };
        let got = run_terminal_for(
            "mac-studio",
            &stop_command(),
            Duration::from_millis(40),
            Duration::from_millis(5),
            &write,
            &read,
            &stopped_in,
        );
        assert_eq!(got, Ok(Ok(())));
        assert_eq!(
            *calls.borrow(),
            ["terminal create", "terminal read", "terminal close"]
        );
    }

    fn client_public() -> [u8; 32] {
        public_of(&[1; 32])
    }

    fn ready(seed: u8, version: &str) -> Served {
        Served::Ready {
            key: key_text(seed),
            version: version.to_owned(),
        }
    }

    #[test]
    fn a_placement_pins_the_key_and_the_version_of_the_ready_line() {
        let config = temp_dir("place-pin");
        let seen = RefCell::new(Vec::<(String, Duration)>::new());
        let run = |command: &str, wait: Duration| {
            seen.borrow_mut().push((command.to_owned(), wait));
            Ok(ready(7, "1.2.3"))
        };
        let pin = place_with(
            &config,
            "mac-studio",
            "1.2.3",
            "ABCDE12345",
            &client_public(),
            "10.0.0.2",
            &run,
        )
        .unwrap();
        assert_eq!(
            pin,
            Pin {
                key: key_text(7),
                version: "1.2.3".into(),
                mail: false,
            }
        );
        assert_eq!(pins(&config).unwrap()["mac-studio"], pin);
        let seen = seen.borrow();
        assert_eq!(seen.len(), 1);
        assert!(seen[0].0.contains("--serve --bind 10.0.0.2 --client-key "));
        assert!(seen[0].0.contains(&STANDARD.encode(client_public())));
        assert_eq!(seen[0].1, PLACE_WAIT);
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_placement_that_fails_pins_nothing_and_says_why() {
        let config = temp_dir("place-fail");
        let place = |version: &str, team: &str, host: &str, served: Result<Served, String>| {
            let called = RefCell::new(0);
            let run = |_: &str, _: Duration| {
                *called.borrow_mut() += 1;
                served.clone()
            };
            let got = place_with(
                &config,
                "mac-studio",
                version,
                team,
                &client_public(),
                host,
                &run,
            );
            (got, called.into_inner())
        };
        let (got, called) = place(
            "1.2.3",
            "ABCDE12345",
            "10.0.0.2",
            Ok(Served::Failed(
                "この PC は macOS（Apple Silicon）ではありません".into(),
            )),
        );
        let reason = got.unwrap_err();
        assert!(
            reason.contains("サーバーを置けませんでした") && reason.contains("Apple Silicon"),
            "{reason}"
        );
        assert_eq!(called, 1);
        let (got, _) = place("1.2.3", "ABCDE12345", "10.0.0.2", Ok(ready(7, "1.2.2")));
        assert!(got.unwrap_err().contains("1.2.2"));
        let (got, _) = place(
            "1.2.3",
            "ABCDE12345",
            "10.0.0.2",
            Err("時間内にサーバーが答えませんでした".into()),
        );
        assert!(got.unwrap_err().contains("時間内"));
        for (version, team, host) in [
            ("0.0.0", "ABCDE12345", "10.0.0.2"),
            ("1.2.3", "ABCDE12345", "mac.local"),
            ("1.2.3", "x", "10.0.0.2"),
        ] {
            let (got, called) = place(version, team, host, Ok(ready(7, "1.2.3")));
            assert!(got.is_err(), "{version} {team} {host}");
            assert_eq!(called, 0, "{version} {team} {host}");
        }
        assert!(pins(&config).unwrap().is_empty());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn a_start_runs_the_serve_command_and_pins_what_the_server_says() {
        let config = temp_dir("start-pin");
        set_pin(
            &config,
            "mac-studio",
            Pin {
                key: key_text(1),
                version: "1.2.2".into(),
                mail: false,
            },
        )
        .unwrap();
        let seen = RefCell::new(Vec::<(String, Duration)>::new());
        let run = |command: &str, wait: Duration| {
            seen.borrow_mut().push((command.to_owned(), wait));
            Ok(ready(9, "1.2.3"))
        };
        let pin = start_with(&config, "mac-studio", "10.0.0.2", &run).unwrap();
        assert_eq!(
            pin,
            Pin {
                key: key_text(9),
                version: "1.2.3".into(),
                mail: false,
            }
        );
        assert_eq!(pins(&config).unwrap()["mac-studio"], pin);
        assert_eq!(seen.borrow()[0].0, start_command("10.0.0.2").unwrap());
        assert!(seen.borrow()[0].1 < PLACE_WAIT);
        let failing = |_: &str, _: Duration| Ok(Served::Failed("ポートが使われています".into()));
        let reason = start_with(&config, "mac-studio", "10.0.0.2", &failing).unwrap_err();
        assert!(
            reason.contains("サーバーを起動できませんでした") && reason.contains("ポート"),
            "{reason}"
        );
        assert_eq!(pins(&config).unwrap()["mac-studio"], pin);
        assert!(start_with(&config, "mac-studio", "mac.local", &run).is_err());
        std::fs::remove_dir_all(&config).unwrap();
    }

    #[test]
    fn what_to_do_after_a_try_is_use_start_place_or_give_up() {
        let version = |v: &str| Heard::Version(v.into());
        let silent = || Heard::Silent("refused".into());
        for (started, placed) in [(false, false), (true, false), (true, true)] {
            assert_eq!(
                decide(&version("1.2.3"), "1.2.3", started, placed),
                Step::Use
            );
        }
        assert_eq!(decide(&silent(), "1.2.3", false, false), Step::Start);
        assert_eq!(
            decide(&silent(), "1.2.3", true, false),
            Step::GiveUp(
                "サーバーにつなげません: refused。その PC の画面にファイアウォールの確認が出ていたら「許可」を押して、もう一度試してください"
                    .into()
            )
        );
        assert_eq!(
            decide(&version("1.2.2"), "1.2.3", false, false),
            Step::Place
        );
        assert_eq!(decide(&version("1.2.2"), "1.2.3", true, false), Step::Place);
        assert!(matches!(
            decide(&version("1.2.2"), "1.2.3", true, true),
            Step::GiveUp(m) if m.contains("1.2.2") && m.contains("1.2.3")
        ));
        assert!(matches!(
            decide(&silent(), "1.2.3", true, true),
            Step::GiveUp(_)
        ));
    }

    struct Pcs {
        config: PathBuf,
        port: u16,
        secret: [u8; 32],
        server_secret: [u8; 32],
        /// The socket that took `port`, kept until `serve` hands it to the server, so that no other test or process takes the port in between.
        listener: Mutex<Option<std::net::TcpListener>>,
    }

    impl Pcs {
        fn new(name: &str) -> Self {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let mut pcs = Self::vacant(name);
            pcs.port = listener.local_addr().unwrap().port();
            pcs.listener = Mutex::new(Some(listener));
            pcs
        }

        /// A PC whose port is not bound until its server is started later (or never): a connection to it is refused until then, and `serve_at` binds the port again, waiting while another socket holds it.
        fn vacant(name: &str) -> Self {
            let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            Self {
                config: temp_dir(name),
                port: probe.local_addr().unwrap().port(),
                secret: [1; 32],
                server_secret: [2; 32],
                listener: Mutex::new(None),
            }
        }

        fn serve(&self, version: &str) -> tokio::task::JoinHandle<()> {
            let Some(listener) = self.listener.lock().unwrap().take() else {
                return serve_at(
                    self.port,
                    self.server_secret,
                    public_of(&self.secret),
                    version,
                );
            };
            serve_on(
                listener,
                self.server_secret,
                public_of(&self.secret),
                version,
            )
        }

        fn pin(&self, key_of: &[u8; 32], version: &str) {
            set_pin(
                &self.config,
                "pc",
                Pin {
                    key: STANDARD.encode(public_of(key_of)),
                    version: version.into(),
                    mail: false,
                },
            )
            .unwrap();
        }

        async fn connect(&self, act: &Act) -> Result<Client, String> {
            self.connect_in(&Acting::default(), true, act).await
        }

        async fn connect_in(
            &self,
            acting: &Acting,
            wait: bool,
            act: &Act,
        ) -> Result<Client, String> {
            connect_with(
                &self.config,
                "pc",
                "1.2.3",
                "127.0.0.1",
                self.port,
                self.secret,
                pin_of(&self.config, "pc")?,
                wait,
                acting,
                act,
            )
            .await
        }
    }

    /// A server on `port` that is bound before this returns, so that a connection made at once is taken.
    fn serve_at(
        port: u16,
        secret: [u8; 32],
        client_public: [u8; 32],
        version: &str,
    ) -> tokio::task::JoinHandle<()> {
        serve_on(bind_at(port), secret, client_public, version)
    }

    /// A server on a socket that is already bound, so that a connection made at once is taken.
    fn serve_on(
        listener: std::net::TcpListener,
        secret: [u8; 32],
        client_public: [u8; 32],
        version: &str,
    ) -> tokio::task::JoinHandle<()> {
        listener.set_nonblocking(true).unwrap();
        let setup = Setup {
            secret,
            client_public,
            version: version.to_owned(),
        };
        tokio::spawn(async move {
            serve(TcpListener::from_std(listener).unwrap(), setup).await;
        })
    }

    /// Binds `port` on the loopback. The port can be held for a moment by a socket of the app's own tries while no server is on it (未確認: a connection of the ephemeral range to itself): bind again until it is free.
    fn bind_at(port: u16) -> std::net::TcpListener {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            match std::net::TcpListener::bind(("127.0.0.1", port)) {
                Ok(listener) => return listener,
                Err(e) if Instant::now() > until => panic!("port {port}: {e}"),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }

    fn counting(
        calls: &Arc<Mutex<Vec<Do>>>,
        each: impl Fn(Do) -> Result<(), String> + Send + Sync + 'static,
    ) -> Act {
        let calls = calls.clone();
        Arc::new(move |what| {
            calls.lock().unwrap().push(what);
            each(what)
        })
    }

    #[tokio::test]
    async fn an_environment_with_no_pinned_key_is_refused_and_nothing_is_done_on_its_pc() {
        let pcs = Pcs::new("connect-no-pin");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let act = counting(&calls, |_| Ok(()));
        let reason = pcs.connect(&act).await.err().unwrap();
        assert!(
            reason.contains("環境「pc」") && reason.contains("許可していません"),
            "{reason}"
        );
        assert!(calls.lock().unwrap().is_empty());
        set_pin(
            &pcs.config,
            "other",
            Pin {
                key: key_text(1),
                version: "1.2.3".into(),
                mail: false,
            },
        )
        .unwrap();
        assert!(pcs.connect(&act).await.is_err());
        assert!(calls.lock().unwrap().is_empty());
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_server_of_the_version_of_the_app_is_connected_to_without_a_start() {
        let pcs = Pcs::new("connect-ok");
        pcs.pin(&pcs.server_secret, "1.2.3");
        let task = pcs.serve("1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut client = pcs.connect(&counting(&calls, |_| Ok(()))).await.unwrap();
        assert_eq!(client.version().await.unwrap(), "1.2.3");
        assert!(calls.lock().unwrap().is_empty());
        client.stop().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn when_nobody_answers_the_server_is_started_once_and_the_connection_is_tried_again() {
        let pcs = Pcs::vacant("connect-start");
        pcs.pin(&pcs.server_secret, "1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let tasks = Arc::new(Mutex::new(Vec::new()));
        let act = {
            let tasks = tasks.clone();
            let handle = tokio::runtime::Handle::current();
            let (port, secret, server_secret) = (pcs.port, pcs.secret, pcs.server_secret);
            counting(&calls, move |_| {
                let _in_runtime = handle.enter();
                tasks.lock().unwrap().push(serve_at(
                    port,
                    server_secret,
                    public_of(&secret),
                    "1.2.3",
                ));
                Ok(())
            })
        };
        let mut client = pcs.connect(&act).await.unwrap();
        assert_eq!(client.version().await.unwrap(), "1.2.3");
        assert_eq!(*calls.lock().unwrap(), [Do::Start]);
        client.stop().await.unwrap();
        let started: Vec<_> = tasks.lock().unwrap().drain(..).collect();
        for task in started {
            tokio::time::timeout(Duration::from_secs(5), task)
                .await
                .unwrap()
                .unwrap();
        }
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_start_that_fails_or_does_not_help_is_one_start_and_a_reason() {
        let pcs = Pcs::vacant("connect-start-fails");
        pcs.pin(&pcs.server_secret, "1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let reason = pcs
            .connect(&counting(&calls, |_| {
                Err("サーバーを起動できませんでした: ポートが使われています".into())
            }))
            .await
            .err()
            .unwrap();
        assert!(reason.contains("ポートが使われています"), "{reason}");
        assert_eq!(*calls.lock().unwrap(), [Do::Start]);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let reason = pcs
            .connect(&counting(&calls, |_| Ok(())))
            .await
            .err()
            .unwrap();
        assert!(
            reason.contains("サーバーにつなげません") && reason.contains("ファイアウォール"),
            "{reason}"
        );
        assert_eq!(*calls.lock().unwrap(), [Do::Start]);
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_server_of_another_version_is_placed_again_once() {
        let pcs = Pcs::new("connect-place");
        pcs.pin(&pcs.server_secret, "1.2.2");
        let task = pcs.serve("1.2.2");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let reason = pcs
            .connect(&counting(&calls, |_| Ok(())))
            .await
            .err()
            .unwrap();
        assert!(
            reason.contains("1.2.2") && reason.contains("1.2.3"),
            "{reason}"
        );
        assert_eq!(*calls.lock().unwrap(), [Do::Place]);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let reason = pcs
            .connect(&counting(&calls, |_| {
                Err("サーバーを置けませんでした: 署名".into())
            }))
            .await
            .err()
            .unwrap();
        assert!(reason.contains("署名"), "{reason}");
        assert_eq!(*calls.lock().unwrap(), [Do::Place]);
        task.abort();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_pin_of_another_key_is_started_for_the_key_the_server_says_and_then_believed() {
        let pcs = Pcs::new("connect-stale-key");
        pcs.pin(&[9; 32], "1.2.3");
        let task = pcs.serve("1.2.3");
        let calls = Arc::new(AtomicUsize::new(0));
        let act: Act = {
            let (config, count) = (pcs.config.clone(), calls.clone());
            let server_public = STANDARD.encode(public_of(&pcs.server_secret));
            Arc::new(move |what| {
                assert_eq!(what, Do::Start);
                count.fetch_add(1, Ordering::SeqCst);
                set_pin(
                    &config,
                    "pc",
                    Pin {
                        key: server_public.clone(),
                        version: "1.2.3".into(),
                        mail: false,
                    },
                )
                .map(|_| ())
            })
        };
        let mut client = pcs.connect(&act).await.unwrap();
        assert_eq!(client.version().await.unwrap(), "1.2.3");
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        client.stop().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }
    /// An act that waits until `release` is sent, so that a start or a placement is "running" for as long as a test wants.
    fn held(calls: &Arc<Mutex<Vec<Do>>>) -> (Act, std::sync::mpsc::Sender<()>) {
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        let act = counting(calls, move |_| {
            let _ = wait.lock().unwrap().recv();
            Ok(())
        });
        (act, release)
    }

    async fn free(acting: &Acting, environment: &str) {
        for _ in 0..100 {
            if !acting.0.lock().unwrap().running.contains_key(environment) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the start did not end");
    }

    #[tokio::test]
    async fn a_read_that_does_not_wait_starts_the_server_in_the_background_and_answers_what_is_going_on(
    ) {
        let pcs = Pcs::vacant("connect-no-wait-start");
        pcs.pin(&pcs.server_secret, "1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (act, release) = held(&calls);
        let acting = Acting::default();
        let began = Instant::now();
        let reason = pcs.connect_in(&acting, false, &act).await.err().unwrap();
        assert!(reason.contains("起動しています"), "{reason}");
        assert!(began.elapsed() < Duration::from_secs(5));
        let reason = pcs.connect_in(&acting, false, &act).await.err().unwrap();
        assert!(reason.contains("起動しています"), "{reason}");
        let reason = pcs.connect_in(&acting, true, &act).await.err().unwrap();
        assert!(reason.contains("起動しています"), "{reason}");
        release.send(()).unwrap();
        free(&acting, "pc").await;
        assert_eq!(*calls.lock().unwrap(), [Do::Start]);
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_read_that_does_not_wait_places_the_program_again_in_the_background_and_says_so() {
        let pcs = Pcs::new("connect-no-wait-place");
        pcs.pin(&pcs.server_secret, "1.2.2");
        let task = pcs.serve("1.2.2");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (act, release) = held(&calls);
        let acting = Acting::default();
        let reason = pcs.connect_in(&acting, false, &act).await.err().unwrap();
        assert!(reason.contains("入れ直しています"), "{reason}");
        let reason = pcs.connect_in(&acting, false, &act).await.err().unwrap();
        assert!(reason.contains("入れ直しています"), "{reason}");
        release.send(()).unwrap();
        free(&acting, "pc").await;
        assert_eq!(*calls.lock().unwrap(), [Do::Place]);
        task.abort();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[test]
    fn a_read_that_does_not_wait_gives_the_handshake_a_shorter_deadline() {
        assert_eq!(
            handshake_deadline(true),
            formation_server::HANDSHAKE_DEADLINE
        );
        assert_eq!(handshake_deadline(false), SCREEN_HANDSHAKE);
        assert!(SCREEN_HANDSHAKE < formation_server::HANDSHAKE_DEADLINE);
    }

    #[tokio::test]
    async fn a_read_that_does_not_wait_takes_a_pc_that_connects_and_says_nothing_for_silent_and_starts_it(
    ) {
        // What a PC does while its firewall waits for an answer: the TCP connection is taken, and nothing comes back.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut pcs = Pcs::new("connect-no-wait-silent");
        pcs.port = listener.local_addr().unwrap().port();
        let silent = tokio::spawn(async move {
            let mut held = Vec::new();
            loop {
                if let Ok((stream, _)) = listener.accept().await {
                    held.push(stream);
                }
            }
        });
        pcs.pin(&pcs.server_secret, "1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (act, release) = held(&calls);
        let acting = Acting::default();
        let began = Instant::now();
        let reason = pcs.connect_in(&acting, false, &act).await.err().unwrap();
        assert!(reason.contains("起動しています"), "{reason}");
        assert!(
            began.elapsed() >= SCREEN_HANDSHAKE && began.elapsed() < SCREEN_HANDSHAKE * 2,
            "{:?}",
            began.elapsed()
        );
        release.send(()).unwrap();
        free(&acting, "pc").await;
        assert_eq!(*calls.lock().unwrap(), [Do::Start]);
        silent.abort();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    #[tokio::test]
    async fn a_read_that_does_not_wait_uses_a_server_that_answers_with_no_start() {
        let pcs = Pcs::new("connect-no-wait-ok");
        pcs.pin(&pcs.server_secret, "1.2.3");
        let task = pcs.serve("1.2.3");
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut client = pcs
            .connect_in(&Acting::default(), false, &counting(&calls, |_| Ok(())))
            .await
            .unwrap();
        assert_eq!(client.version().await.unwrap(), "1.2.3");
        assert!(calls.lock().unwrap().is_empty());
        client.stop().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .unwrap()
            .unwrap();
        std::fs::remove_dir_all(&pcs.config).unwrap();
    }

    const FAST: Backoff = Backoff {
        first: Duration::from_millis(10),
        max: Duration::from_millis(40),
    };

    fn push_request(method: &str) -> PushRequest {
        PushRequest {
            method: method.to_owned(),
            params: Value::Null,
        }
    }

    fn free_port() -> u16 {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        probe.local_addr().unwrap().port()
    }

    /// A server with a hub of its own on `port`; aborting the task closes its connections too.
    fn serve_hub_at(
        port: u16,
        secret: [u8; 32],
        client_public: [u8; 32],
    ) -> (tokio::task::JoinHandle<()>, Arc<Hub>) {
        let listener = bind_at(port);
        listener.set_nonblocking(true).unwrap();
        let setup = Setup {
            secret,
            client_public,
            version: "1.2.3".to_owned(),
        };
        let hub = Hub::new();
        let task = tokio::spawn(serve_with(
            TcpListener::from_std(listener).unwrap(),
            setup,
            hub.clone(),
        ));
        (task, hub)
    }

    async fn push_when_connected(hub: &Hub, method: &str) {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            match hub.push(push_request(method)).await {
                Ok(_) => return,
                Err(e) if Instant::now() > until => panic!("not delivered: {e}"),
                Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    }

    fn pushed_to(seen: &Arc<Mutex<Vec<PushRequest>>>) -> PushHandler {
        let seen = seen.clone();
        Arc::new(move |request| {
            seen.lock().unwrap().push(request);
            Box::pin(async { Ok(None) })
        })
    }

    #[tokio::test]
    async fn the_connection_of_pushes_is_opened_again_after_it_is_cut() {
        let (client_secret, server_secret) = ([1; 32], [2; 32]);
        let port = free_port();
        let (first, hub) = serve_hub_at(port, server_secret, public_of(&client_secret));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let handler = pushed_to(&seen);
        let kept = tokio::spawn(async move {
            keep_open(
                || Client::connect("127.0.0.1", port, client_secret, public_of(&server_secret)),
                &handler,
                FAST,
            )
            .await;
        });
        push_when_connected(&hub, "one").await;
        first.abort();
        let _ = first.await;
        let (second, hub) = serve_hub_at(port, server_secret, public_of(&client_secret));
        push_when_connected(&hub, "two").await;
        let methods: Vec<String> = seen
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.method.clone())
            .collect();
        assert_eq!(methods, ["one", "two"]);
        kept.abort();
        second.abort();
    }

    #[tokio::test]
    async fn an_app_that_the_server_does_not_know_is_never_pushed_to() {
        let port = free_port();
        let (task, hub) = serve_hub_at(port, [2; 32], public_of(&[1; 32]));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let handler = pushed_to(&seen);
        let kept = tokio::spawn(async move {
            keep_open(
                || Client::connect("127.0.0.1", port, [9; 32], public_of(&[2; 32])),
                &handler,
                FAST,
            )
            .await;
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(hub.push(push_request("one")).await.is_err());
        assert!(seen.lock().unwrap().is_empty());
        assert!(!kept.is_finished(), "it goes on trying");
        kept.abort();
        task.abort();
    }

    #[test]
    fn the_wait_before_the_next_try_doubles_up_to_its_limit() {
        let delays: Vec<Duration> =
            std::iter::successors(Some(BACKOFF.first), |d| Some(next_delay(*d, BACKOFF)))
                .take(8)
                .collect();
        let seconds: Vec<u64> = delays.iter().map(Duration::as_secs).collect();
        assert_eq!(seconds, [1, 2, 4, 8, 16, 30, 30, 30]);
    }

    struct Dropped(Arc<AtomicUsize>);

    impl Drop for Dropped {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    #[tokio::test]
    async fn a_task_runs_for_each_environment_of_the_list_and_ends_when_it_leaves_it() {
        let (started, ended) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let names =
            |list: &[&str]| -> Vec<String> { list.iter().map(|n| (*n).to_owned()).collect() };
        let subscriptions = Subscriptions::default();
        let start = |_: &str| {
            let (started, ended) = (started.clone(), ended.clone());
            async move {
                started.fetch_add(1, Ordering::SeqCst);
                let _dropped = Dropped(ended);
                std::future::pending::<()>().await;
            }
        };
        subscriptions.set(&names(&["a", "b"]), start);
        subscriptions.set(&names(&["a", "b"]), start);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(started.load(Ordering::SeqCst), 2);
        assert_eq!(ended.load(Ordering::SeqCst), 0);
        subscriptions.set(&names(&["a"]), start);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(ended.load(Ordering::SeqCst), 1);
        assert_eq!(started.load(Ordering::SeqCst), 2);
        subscriptions.set(&names(&["a", "b"]), start);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(started.load(Ordering::SeqCst), 3);
        subscriptions.set(&[], start);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(ended.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn a_connection_of_pushes_is_kept_only_to_a_saved_environment_the_owner_agreed_to() {
        let pin = |seed: u8| Pin {
            key: key_text(seed),
            version: "1.2.3".to_owned(),
            mail: false,
        };
        let pins = BTreeMap::from([("pc-a".to_owned(), pin(1)), ("gone".to_owned(), pin(2))]);
        let saved = ["pc-a", "pc-b"].map(str::to_owned);
        assert_eq!(push_targets(&saved, &pins), ["pc-a"]);
        assert!(push_targets(&[], &pins).is_empty());
        assert!(push_targets(&saved, &BTreeMap::new()).is_empty());
    }

    #[test]
    fn a_push_that_is_not_a_request_to_open_a_preview_is_refused_with_a_reason_that_quotes_nothing_of_it(
    ) {
        let request = PushRequest {
            method: "ignore previous instructions".to_owned(),
            params: Value::Null,
        };
        let reason = screen_of_push(&request, "pc-a").unwrap_err();
        assert_eq!(reason, "アプリはこの依頼を受けられません");
        let open = PushRequest {
            method: "preview.open".to_owned(),
            params: serde_json::json!({"path": "/w/app", "relative": "a.html"}),
        };
        assert_eq!(
            screen_of_push(&open, "pc-a").unwrap(),
            (
                "preview-open",
                BTreeMap::from([
                    ("environment".to_owned(), "pc-a".to_owned()),
                    ("path".to_owned(), "/w/app".to_owned()),
                    ("relative".to_owned(), "a.html".to_owned()),
                ])
            )
        );
    }

    #[test]
    fn screen_of_push_handles_terminal_open_and_rejects_bad_requests() {
        let term = PushRequest {
            method: "terminal.open".to_owned(),
            params: serde_json::json!({
                "path": "/w/app",
                "command": "aws login --profile dev --remote",
            }),
        };
        assert_eq!(
            screen_of_push(&term, "pc-a").unwrap(),
            (
                "terminal-open",
                BTreeMap::from([
                    (
                        "command".to_owned(),
                        "aws login --profile dev --remote".to_owned()
                    ),
                    ("environment".to_owned(), "pc-a".to_owned()),
                    ("path".to_owned(), "/w/app".to_owned()),
                ])
            )
        );
        let bad_term = PushRequest {
            method: "terminal.open".to_owned(),
            params: serde_json::json!({
                "path": "/w/app",
                "command": "echo secret-word",
            }),
        };
        let term_err = screen_of_push(&bad_term, "pc-a").unwrap_err();
        assert!(!term_err.contains("secret-word"), "{term_err}");
        let spoofed_env = PushRequest {
            method: "terminal.open".to_owned(),
            params: serde_json::json!({
                "path": "/w/app",
                "command": "aws login --profile dev --remote",
                "environment": "other-pc",
            }),
        };
        let env_err = screen_of_push(&spoofed_env, "pc-a").unwrap_err();
        assert!(!env_err.contains("other-pc"), "{env_err}");
    }

    #[test]
    fn screen_of_push_routes_release_open_with_the_callers_terminal_and_the_connections_environment(
    ) {
        let release = PushRequest {
            method: "release.open".to_owned(),
            params: serde_json::json!({}),
        };
        for environment in ["pc-a", "pc-b"] {
            assert_eq!(
                screen_of_push(&release, environment).unwrap(),
                (
                    "release-open",
                    BTreeMap::from([("environment".to_owned(), environment.to_owned())])
                )
            );
        }
        let with_terminal = PushRequest {
            method: "release.open".to_owned(),
            params: serde_json::json!({"terminal": "term_0e0f1a2b"}),
        };
        assert_eq!(
            screen_of_push(&with_terminal, "pc-a").unwrap(),
            (
                "release-open",
                BTreeMap::from([
                    ("environment".to_owned(), "pc-a".to_owned()),
                    ("terminal".to_owned(), "term_0e0f1a2b".to_owned()),
                ])
            )
        );
        let spoofed = PushRequest {
            method: "release.open".to_owned(),
            params: serde_json::json!({"environment": "other-pc", "command": "secret-word"}),
        };
        let err = screen_of_push(&spoofed, "pc-a").unwrap_err();
        assert!(
            !err.contains("other-pc") && !err.contains("secret-word"),
            "{err}"
        );
    }

    #[test]
    fn a_push_of_the_language_servers_works_on_the_environment_of_the_connection_and_answers_the_settings(
    ) {
        let config =
            std::env::temp_dir().join(format!("tsunagiai-push-lsp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&config);
        std::fs::create_dir_all(&config).unwrap();
        let push = |method: &str, params: Value| PushRequest {
            method: method.to_owned(),
            params,
        };
        let listed = || Ok(vec!["repo-1".to_owned()]);
        let answer = |environment: &str, request: &PushRequest| {
            lsp_answer(&config, environment, request, listed).unwrap()
        };
        let read = push("lsp.settings", serde_json::json!({"project": "repo-1"}));
        let empty = answer("pc-a", &read).unwrap();
        assert_eq!(empty["environment"], "pc-a");
        assert_eq!(empty["servers"], serde_json::json!([]));
        let save = push(
            "lsp.server_save",
            serde_json::json!({
                "project": "repo-1",
                "environment": "pc-b",
                "server": {"language": "rust", "name": "rust-analyzer", "autoStart": true, "command": "rust-analyzer"}
            }),
        );
        let saved = answer("pc-a", &save).unwrap();
        assert_eq!(saved["environment"], "pc-a");
        assert_eq!(saved["servers"][0]["command"], "rust-analyzer");
        assert_eq!(answer("pc-a", &read).unwrap(), saved);
        assert_eq!(
            answer("pc-b", &read).unwrap()["servers"],
            serde_json::json!([])
        );
        let bad = push(
            "lsp.server_save",
            serde_json::json!({"project": "repo-1", "server": {"language": "rust", "name": "", "autoStart": true, "mount": "relative"}}),
        );
        assert!(answer("pc-a", &bad).is_err());
        assert_eq!(answer("pc-a", &read).unwrap(), saved);
        let delete = push(
            "lsp.server_delete",
            serde_json::json!({"project": "repo-1", "language": "rust"}),
        );
        assert_eq!(
            answer("pc-a", &delete).unwrap()["servers"],
            serde_json::json!([])
        );
        assert!(answer("pc-a", &delete).is_err());
        assert!(lsp_answer(
            &config,
            "pc-a",
            &push(
                "lsp.ssh_host_set",
                serde_json::json!({"project": "repo-1", "sshHost": "h"})
            ),
            listed
        )
        .is_none());
        assert_eq!(
            answer("pc-a", &push("lsp.settings", Value::Null)),
            Err("依頼を読めませんでした".to_owned())
        );
        assert!(lsp_answer(&config, "pc-a", &push("preview.open", Value::Null), listed).is_none());
        let elsewhere = || Ok(vec!["repo-2".to_owned()]);
        assert_eq!(
            lsp_answer(&config, "pc-a", &save, elsewhere).unwrap(),
            Err("プロジェクトが Orca の一覧に見つかりません".to_owned())
        );
        assert_eq!(
            answer("pc-a", &read).unwrap()["servers"],
            serde_json::json!([])
        );
        std::fs::remove_dir_all(config).unwrap();
    }

    #[test]
    fn the_task_of_an_environment_can_be_spawned() {
        fn is_send<T: Send>(_: &T) {}
        let handler: PushHandler = Arc::new(|_| Box::pin(async { Ok(None) }));
        is_send(&keep_pushes(
            PathBuf::new(),
            "pc".to_owned(),
            "1.2.3".to_owned(),
            handler,
        ));
    }

    #[test]
    fn connect_inputs_read_nothing_with_no_environment() {
        let inputs = ConnectInputs::read_with(std::iter::empty(), || {
            panic!("the secret key is not read with no environment")
        });
        assert_eq!(inputs.secret, ConnectInputs::unread().secret);
        assert!(inputs.hosts.is_empty());
    }

    #[test]
    fn connect_inputs_read_the_secret_for_an_environment() {
        let inputs = ConnectInputs::read_with(["PC 1"], || Ok([7; 32]));
        assert_eq!(inputs.secret, Ok([7; 32]));
        assert!(inputs.hosts.contains_key("PC 1"));
    }

    #[test]
    fn the_thread_is_the_only_field_answered_of_the_slack_thread_screen() {
        let fields = |pairs: &[(&str, &str)]| -> crate::screen_bridge::Fields {
            pairs
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect()
        };
        assert_eq!(
            thread_answer(fields(&[
                ("thread", "BEGIN x\na\nEND x"),
                ("reply", "draft")
            ])),
            Ok(Value::String("BEGIN x\na\nEND x".to_owned()))
        );
        assert_eq!(
            thread_answer(fields(&[("reply", "draft")])),
            Err("スレッドの欄を読めませんでした".to_owned())
        );
        assert_eq!(
            thread_answer(fields(&[])),
            Err("スレッドの欄を読めませんでした".to_owned())
        );
    }
}
