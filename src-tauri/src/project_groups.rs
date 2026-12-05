//! The groups of the projects of the development screen (A-58, #1928): a name and a color that the owner or Claude Code gives to projects that work together (a workflow across several repositories), so that the screen shows them as one.
//!
//! They are in `project-groups.json` (version 1) in the app config directory, written through `write_atomic`: a group has a name, one of the colors of `COLORS` and its projects, each told by its place (`None` for this machine, else the name of the saved environment) and the absolute path of a worktree or of the repository, as Orca lists them. The screen finds the project that has that path (A-58); a path that no project has stays in the file.
//! A project is in at most one group: a project put in a group leaves the group it was in, and a group left with no project is gone. A group has at most `MAX_PROJECTS` projects (the projects of every place counted) and there are at most `MAX_GROUPS` groups. A color that is not given is the first color no group has (the colors are used again in turn when every one is taken).
//! Both the app and `tsunagiai-mcp` change the file, so the read, the change and the write are under one lock of the process and one `flock` on `project-groups.json.lock`. A value that is wrong is refused with a message, and nothing is written then. A file that cannot be read is an error and is never replaced, so a change does not wipe it.
//! A call of `tsunagiai-mcp` on this machine changes the projects of the place it names (this machine unless it names a saved environment), and tells the screen through `screen-bridge.sock`. A call from the PC of a saved environment (`Caller::Pc`) comes through `push.sock` and the app's connection to that PC: the place is the connection's and never a value of the request, it changes and reads only the projects of that PC, it takes as the same name only a group it sees (a name that only a group of the others has is refused), and it never dissolves a group of the others.

use std::{path::Path, sync::Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;
#[cfg(test)]
use ts_rs::TS;

use crate::{accounts::write_atomic, auth::config_dir, formation_server::PushRequest};

const FILE: &str = "project-groups.json";
const LOCK_FILE: &str = "project-groups.json.lock";
const VERSION: u32 = 1;
/// The most groups.
const MAX_GROUPS: usize = 32;
/// The most projects of one group.
const MAX_PROJECTS: usize = 64;
/// The longest name of a group, in characters.
const MAX_NAME: usize = 64;
/// The longest path or name of a place, in characters.
const MAX_PATH: usize = 4096;
/// The colors a group can have, by the name the screen draws them with.
pub const COLORS: [&str; 6] = ["blue", "purple", "green", "orange", "red", "teal"];
/// What the screens are told when the groups changed (a name of `screen_bridge::RULES.changes`).
pub const CHANGED: &str = "project-groups";
/// The method of the push that carries a `GroupOp` from the PC of a saved environment to the app.
pub const PUSH_METHOD: &str = "project_groups.apply";
/// The file is read and written in turn by the commands of the screen and the pushes, which may overlap. This is the lock of this process; `FileLock` holds the other processes apart.
static LOCK: Mutex<()> = Mutex::new(());

/// An exclusive `flock` on `LOCK_FILE`, for as long as it lives (closing the file frees it, so a process that dies frees it too). `tsunagiai-mcp` and the app are separate processes that read, change and write the same file, and `LOCK` does not reach between them.
struct FileLock(#[allow(dead_code)] std::fs::File);

fn lock_file(dir: &Path) -> Result<FileLock, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{} を作れません: {e}", dir.display()))?;
    let path = dir.join(LOCK_FILE);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(|e| format!("{} を開けません: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        loop {
            // SAFETY: `flock` on a file descriptor that `file` owns.
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
                break;
            }
            let e = std::io::Error::last_os_error();
            if e.kind() != std::io::ErrorKind::Interrupted {
                return Err(format!("{} をロックできません: {e}", path.display()));
            }
        }
    }
    Ok(FileLock(file))
}

/// A project of a group: its place (`None` for this machine, else the name of the saved environment) and the absolute path of a worktree or of the repository.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct GroupProject {
    pub environment: Option<String>,
    pub path: String,
}

/// A group: its name (the key), its color (one of `COLORS`) and its projects, in the order they were put in.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ProjectGroup {
    pub name: String,
    pub color: String,
    pub projects: Vec<GroupProject>,
}

/// What `project-groups.json` holds.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Store {
    version: u32,
    groups: Vec<ProjectGroup>,
}

fn load(dir: &Path) -> Result<Store, String> {
    let path = dir.join(FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Store {
                version: VERSION,
                groups: Vec::new(),
            })
        }
        Err(e) => return Err(format!("{} を読めません: {e}", path.display())),
    };
    let store: Store = serde_json::from_str(&text)
        .map_err(|e| format!("{} の形式が不正です: {e}", path.display()))?;
    if store.version != VERSION {
        return Err(format!(
            "{} の版 {} は読めません",
            path.display(),
            store.version
        ));
    }
    Ok(store)
}

fn store(dir: &Path, groups: Vec<ProjectGroup>) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&Store {
        version: VERSION,
        groups,
    })
    .map_err(|e| e.to_string())?;
    write_atomic(dir, FILE, &text)
}

// ---- the checks ----

/// A text: not empty, not longer than `max` characters, with no control character.
fn check_text(what: &str, text: &str, max: usize) -> Result<(), String> {
    if text.is_empty() || text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

/// The name of a group with the white space at its ends cut: 1 to `MAX_NAME` characters with no control character.
pub(crate) fn clean_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    check_text("グループ名", name, MAX_NAME)?;
    Ok(name.to_owned())
}

fn check_color(color: &str) -> Result<(), String> {
    if COLORS.contains(&color) {
        Ok(())
    } else {
        Err(format!("色が正しくありません（{}）", COLORS.join("、")))
    }
}

/// An absolute path as it is kept: it starts with `/`, has no control character, no `.` or `..` part and is not too long, and the `/` at its end is cut (the path `/` stays).
pub(crate) fn clean_path(path: &str) -> Result<String, String> {
    check_text("プロジェクトのパス", path, MAX_PATH)?;
    if !path.starts_with('/') {
        return Err("プロジェクトのパスは絶対パスにしてください".to_owned());
    }
    if path.split('/').any(|part| part == "." || part == "..") {
        return Err("プロジェクトのパスに . と .. は使えません".to_owned());
    }
    let cut = path.trim_end_matches('/');
    Ok(if cut.is_empty() { "/" } else { cut }.to_owned())
}

fn check_environment(environment: Option<&str>) -> Result<(), String> {
    match environment {
        Some(name) => check_text("接続先", name, MAX_PATH),
        None => Ok(()),
    }
}

// ---- the calls ----

/// What a call does to the groups.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum GroupOp {
    /// Makes the group hold exactly `projects` among the projects of the caller's place (the projects of other places stay), and gives it `color` when one is given. A group that is not there is made.
    Set {
        group: String,
        projects: Vec<String>,
        #[serde(default)]
        color: Option<String>,
    },
    /// Puts one project in the group (made when it is not there).
    Add { group: String, project: String },
    /// Takes one project out of the group, or dissolves the group when no project is named.
    Remove {
        group: String,
        #[serde(default)]
        project: Option<String>,
    },
    /// Answers the groups.
    List,
}

impl GroupOp {
    /// Checks the values of the call, as `run` does before it reads the file.
    pub fn check(&self) -> Result<(), String> {
        match self {
            GroupOp::Set {
                group,
                projects,
                color,
            } => {
                clean_name(group)?;
                if let Some(color) = color {
                    check_color(color)?;
                }
                if projects.is_empty() {
                    return Err("プロジェクトを 1 つ以上指定してください".to_owned());
                }
                if projects.len() > MAX_PROJECTS {
                    return Err(format!("プロジェクトは {MAX_PROJECTS} 件までです"));
                }
                projects.iter().try_for_each(|p| clean_path(p).map(|_| ()))
            }
            GroupOp::Add { group, project } => {
                clean_name(group)?;
                clean_path(project).map(|_| ())
            }
            GroupOp::Remove { group, project } => {
                clean_name(group)?;
                project
                    .as_deref()
                    .map_or(Ok(()), |p| clean_path(p).map(|_| ()))
            }
            GroupOp::List => Ok(()),
        }
    }

    /// Whether the call changes the groups.
    pub fn writes(&self) -> bool {
        !matches!(self, GroupOp::List)
    }

    /// The push that carries this call from the PC of a saved environment to the app.
    pub fn to_push(&self) -> PushRequest {
        PushRequest {
            method: PUSH_METHOD.to_owned(),
            params: serde_json::to_value(self).unwrap_or(Value::Null),
        }
    }

    /// The call a push carries: `None` for another push, else the call or the reason it cannot be read (which quotes nothing of the request: what the PC sent is data).
    pub fn of_push(request: &PushRequest) -> Option<Result<GroupOp, String>> {
        (request.method == PUSH_METHOD).then(|| {
            serde_json::from_value::<GroupOp>(request.params.clone())
                .map_err(|_| "グループの依頼の形式が正しくありません".to_owned())
        })
    }
}

/// Who makes a call, which decides the place of the projects it names and what it can see.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Caller<'a> {
    /// `tsunagiai-mcp` on the app's own PC: the projects are of `environment` (`None`: this machine), and it sees and dissolves every group.
    This { environment: Option<&'a str> },
    /// A push through the connection to the saved environment `0`: the projects are of that PC, and only they are seen and changed.
    Pc(&'a str),
}

impl Caller<'_> {
    fn environment(&self) -> Option<&str> {
        match self {
            Caller::This { environment } => *environment,
            Caller::Pc(name) => Some(name),
        }
    }

    fn project(&self, path: &str) -> Result<GroupProject, String> {
        Ok(GroupProject {
            environment: self.environment().map(str::to_owned),
            path: clean_path(path)?,
        })
    }

    fn sees(&self, group: &ProjectGroup) -> bool {
        match self {
            Caller::This { .. } => true,
            Caller::Pc(name) => group
                .projects
                .iter()
                .any(|p| p.environment.as_deref() == Some(*name)),
        }
    }
}

/// The groups as the caller may see them: all of them for this PC, and for a PC of a saved environment the groups that hold a project of it, with only those projects.
fn visible(groups: &[ProjectGroup], caller: Caller) -> Vec<ProjectGroup> {
    match caller {
        Caller::This { .. } => groups.to_vec(),
        Caller::Pc(name) => groups
            .iter()
            .filter(|g| caller.sees(g))
            .map(|g| ProjectGroup {
                projects: g
                    .projects
                    .iter()
                    .filter(|p| p.environment.as_deref() == Some(name))
                    .cloned()
                    .collect(),
                ..g.clone()
            })
            .collect(),
    }
}

/// The first color that no group has, else the colors in turn.
fn auto_color(groups: &[ProjectGroup]) -> &'static str {
    COLORS
        .iter()
        .find(|c| groups.iter().all(|g| g.color != **c))
        .copied()
        .unwrap_or(COLORS[groups.len() % COLORS.len()])
}

/// Takes `project` out of every group but `except`, and drops the groups that are left with none.
fn take_out(groups: &mut Vec<ProjectGroup>, project: &GroupProject, except: &str) {
    for g in groups.iter_mut().filter(|g| g.name != except) {
        g.projects.retain(|p| p != project);
    }
    groups.retain(|g| !g.projects.is_empty());
}

fn missing(name: &str) -> String {
    format!("グループ「{name}」はありません")
}

/// The place of the group `name` in `groups`, or `None` when there is none. A caller takes as the same name only a group it sees: a name that only a group it does not see has is refused, so a PC can neither join nor learn of the groups of the others.
fn find(groups: &[ProjectGroup], caller: Caller, name: &str) -> Result<Option<usize>, String> {
    match groups.iter().position(|g| g.name == name) {
        None => Ok(None),
        Some(at) if caller.sees(&groups[at]) => Ok(Some(at)),
        Some(_) => Err(format!("グループ名「{name}」は使えません")),
    }
}

/// Refuses a group that holds more than `MAX_PROJECTS` projects, the projects of other places included.
fn check_size(group: &ProjectGroup) -> Result<(), String> {
    if group.projects.len() > MAX_PROJECTS {
        return Err(format!("プロジェクトは {MAX_PROJECTS} 件までです"));
    }
    Ok(())
}

/// Does `op` on `groups`; true when they changed. On an error `groups` are as they were.
fn apply(groups: &mut Vec<ProjectGroup>, caller: Caller, op: &GroupOp) -> Result<bool, String> {
    op.check()?;
    check_environment(caller.environment())?;
    let mut next = groups.clone();
    match op {
        GroupOp::List => return Ok(false),
        GroupOp::Set {
            group,
            projects,
            color,
        } => {
            let name = clean_name(group)?;
            let mut members: Vec<GroupProject> = Vec::new();
            for path in projects {
                let project = caller.project(path)?;
                if !members.contains(&project) {
                    members.push(project);
                }
            }
            let at = match find(&next, caller, &name)? {
                Some(at) => at,
                None => {
                    if next.len() >= MAX_GROUPS {
                        return Err(format!("グループは {MAX_GROUPS} 個までです"));
                    }
                    next.push(ProjectGroup {
                        name: name.clone(),
                        color: color
                            .clone()
                            .unwrap_or_else(|| auto_color(&next).to_owned()),
                        projects: Vec::new(),
                    });
                    next.len() - 1
                }
            };
            let place = caller.environment().map(str::to_owned);
            next[at].projects.retain(|p| p.environment != place);
            next[at].projects.extend(members.iter().cloned());
            if let Some(color) = color {
                next[at].color = color.clone();
            }
            check_size(&next[at])?;
            for member in &members {
                take_out(&mut next, member, &name);
            }
        }
        GroupOp::Add { group, project } => {
            let name = clean_name(group)?;
            let member = caller.project(project)?;
            let at = match find(&next, caller, &name)? {
                Some(at) => at,
                None => {
                    if next.len() >= MAX_GROUPS {
                        return Err(format!("グループは {MAX_GROUPS} 個までです"));
                    }
                    next.push(ProjectGroup {
                        name: name.clone(),
                        color: auto_color(&next).to_owned(),
                        projects: Vec::new(),
                    });
                    next.len() - 1
                }
            };
            if !next[at].projects.contains(&member) {
                next[at].projects.push(member.clone());
            }
            check_size(&next[at])?;
            take_out(&mut next, &member, &name);
        }
        GroupOp::Remove { group, project } => {
            let name = clean_name(group)?;
            let at = next
                .iter()
                .position(|g| g.name == name && caller.sees(g))
                .ok_or_else(|| missing(&name))?;
            match project {
                Some(path) => {
                    let member = caller.project(path)?;
                    let before = next[at].projects.len();
                    next[at].projects.retain(|p| *p != member);
                    if next[at].projects.len() == before {
                        return Err(format!(
                            "グループ「{name}」にそのプロジェクトは入っていません"
                        ));
                    }
                }
                None => match caller {
                    Caller::This { .. } => next[at].projects.clear(),
                    Caller::Pc(pc) => next[at]
                        .projects
                        .retain(|p| p.environment.as_deref() != Some(pc)),
                },
            }
            next.retain(|g| !g.projects.is_empty());
        }
    }
    if next == *groups {
        return Ok(false);
    }
    *groups = next;
    Ok(true)
}

/// Does `op` for `caller` and answers the groups it may see, as saved. The read, the change and the write are under one lock, and nothing is written when the call is refused or changes nothing.
pub fn run(dir: &Path, caller: Caller, op: &GroupOp) -> Result<Vec<ProjectGroup>, String> {
    op.check()?;
    check_environment(caller.environment())?;
    if !op.writes() {
        return Ok(visible(&load(dir)?.groups, caller));
    }
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _file = lock_file(dir)?;
    let mut groups = load(dir)?.groups;
    if apply(&mut groups, caller, op)? {
        store(dir, groups.clone())?;
    }
    Ok(visible(&groups, caller))
}

/// The projects of the group `name` among `groups` (the groups a caller sees, as `run` answers them), or that there is no such group (A-59, #1941).
pub(crate) fn projects_in(
    groups: &[ProjectGroup],
    name: &str,
) -> Result<Vec<GroupProject>, String> {
    let name = clean_name(name)?;
    groups
        .iter()
        .find(|g| g.name == name)
        .map(|g| g.projects.clone())
        .ok_or_else(|| missing(&name))
}

/// The projects of the group `name` that `caller` sees: all of them for this PC, and for a PC of a saved environment its own (A-59, #1941).
pub(crate) fn group_projects(
    dir: &Path,
    caller: Caller,
    name: &str,
) -> Result<Vec<GroupProject>, String> {
    projects_in(&run(dir, caller, &GroupOp::List)?, name)
}

/// All the groups, for the screen.
fn groups_of(dir: &Path) -> Result<Vec<ProjectGroup>, String> {
    Ok(load(dir)?.groups)
}

/// What the app answers a push of the groups that came through the connection of `environment`: the groups that PC may see, as the value the tool answers. The screens are told when the call changed them.
pub async fn answer_push(
    app: &AppHandle,
    config: std::path::PathBuf,
    environment: String,
    op: GroupOp,
) -> Result<Value, String> {
    let writes = op.writes();
    let groups = tokio::task::spawn_blocking(move || run(&config, Caller::Pc(&environment), &op))
        .await
        .map_err(|e| e.to_string())??;
    if writes {
        crate::screen_bridge::notify_changed(app, CHANGED);
    }
    Ok(json!(groups))
}

/// Runs `change` on the saved groups under the process lock and `flock`, writing only when `change` returns `true`.
fn mutate<F>(dir: &Path, change: F) -> Result<(Vec<ProjectGroup>, bool), String>
where
    F: FnOnce(&mut Vec<ProjectGroup>) -> Result<bool, String>,
{
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _file = lock_file(dir)?;
    let mut groups = load(dir)?.groups;
    let changed = change(&mut groups)?;
    if changed {
        store(dir, groups.clone())?;
    }
    Ok((groups, changed))
}

fn clean_group_project(project: GroupProject) -> Result<GroupProject, String> {
    check_environment(project.environment.as_deref())?;
    Ok(GroupProject {
        environment: project.environment,
        path: clean_path(&project.path)?,
    })
}

/// Renames a group and/or changes its color (A-58 UI). Refuses a duplicate `new_name` or a missing group.
fn update_group(
    dir: &Path,
    name: &str,
    new_name: &str,
    color: &str,
) -> Result<(Vec<ProjectGroup>, bool), String> {
    let name = clean_name(name)?;
    let new_name = clean_name(new_name)?;
    check_color(color)?;
    mutate(dir, |groups| {
        let at = groups
            .iter()
            .position(|g| g.name == name)
            .ok_or_else(|| missing(&name))?;
        if new_name != name && groups.iter().any(|g| g.name == new_name) {
            return Err(format!("グループ名「{new_name}」はすでに使われています"));
        }
        if groups[at].name == new_name && groups[at].color == color {
            return Ok(false);
        }
        groups[at].name = new_name;
        groups[at].color = color.to_owned();
        Ok(true)
    })
}

/// Creates a new group with `projects` (A-58 UI), moving any project out of its previous group and dropping emptied groups.
fn create_group(
    dir: &Path,
    name: &str,
    color: Option<&str>,
    projects: Vec<GroupProject>,
) -> Result<(Vec<ProjectGroup>, bool), String> {
    let name = clean_name(name)?;
    if let Some(color) = color {
        check_color(color)?;
    }
    if projects.is_empty() {
        return Err("プロジェクトを 1 つ以上指定してください".to_owned());
    }
    if projects.len() > MAX_PROJECTS {
        return Err(format!("プロジェクトは {MAX_PROJECTS} 件までです"));
    }
    let mut members: Vec<GroupProject> = Vec::new();
    for raw in projects {
        let member = clean_group_project(raw)?;
        if !members.contains(&member) {
            members.push(member);
        }
    }
    mutate(dir, |groups| {
        if groups.iter().any(|g| g.name == name) {
            return Err(format!("グループ名「{name}」はすでに使われています"));
        }
        let mut next = groups.clone();
        for member in &members {
            take_out(&mut next, member, &name);
        }
        if next.len() >= MAX_GROUPS {
            return Err(format!("グループは {MAX_GROUPS} 個までです"));
        }
        let chosen = color
            .map(str::to_owned)
            .unwrap_or_else(|| auto_color(&next).to_owned());
        next.push(ProjectGroup {
            name,
            color: chosen,
            projects: members,
        });
        *groups = next;
        Ok(true)
    })
}

/// Adds `project` to an existing group (A-58 UI), moving it from any other group and dropping an emptied group.
fn add_project_to_group(
    dir: &Path,
    name: &str,
    project: GroupProject,
) -> Result<(Vec<ProjectGroup>, bool), String> {
    let name = clean_name(name)?;
    let member = clean_group_project(project)?;
    mutate(dir, |groups| {
        let mut next = groups.clone();
        let at = next
            .iter()
            .position(|g| g.name == name)
            .ok_or_else(|| missing(&name))?;
        if !next[at].projects.contains(&member) {
            next[at].projects.push(member.clone());
        }
        check_size(&next[at])?;
        take_out(&mut next, &member, &name);
        if next == *groups {
            return Ok(false);
        }
        *groups = next;
        Ok(true)
    })
}

/// Removes `project` from an existing group (A-58 UI), dropping the group when it becomes empty.
fn remove_project_from_group(
    dir: &Path,
    name: &str,
    project: GroupProject,
) -> Result<(Vec<ProjectGroup>, bool), String> {
    let name = clean_name(name)?;
    let member = clean_group_project(project)?;
    mutate(dir, |groups| {
        let mut next = groups.clone();
        let at = next
            .iter()
            .position(|g| g.name == name)
            .ok_or_else(|| missing(&name))?;
        let before = next[at].projects.len();
        next[at].projects.retain(|p| *p != member);
        if next[at].projects.len() == before {
            return Err(format!(
                "グループ「{name}」にそのプロジェクトは入っていません"
            ));
        }
        next.retain(|g| !g.projects.is_empty());
        *groups = next;
        Ok(true)
    })
}

/// All the groups, of this machine and of every saved environment.
#[tauri::command]
pub async fn project_groups(app: AppHandle) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || groups_of(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// Renames an existing group and/or updates its color, notifying the screens when changed.
#[tauri::command]
pub async fn project_group_update(
    app: AppHandle,
    name: String,
    new_name: String,
    color: String,
) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    let (groups, changed) =
        tokio::task::spawn_blocking(move || update_group(&dir, &name, &new_name, &color))
            .await
            .map_err(|e| e.to_string())??;
    if changed {
        crate::screen_bridge::notify_changed(&app, CHANGED);
    }
    Ok(groups)
}

/// Creates a new group with the given projects, notifying the screens.
#[tauri::command]
pub async fn project_group_create(
    app: AppHandle,
    name: String,
    color: Option<String>,
    projects: Vec<GroupProject>,
) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    let (groups, changed) =
        tokio::task::spawn_blocking(move || create_group(&dir, &name, color.as_deref(), projects))
            .await
            .map_err(|e| e.to_string())??;
    if changed {
        crate::screen_bridge::notify_changed(&app, CHANGED);
    }
    Ok(groups)
}

/// Adds a project to an existing group (moving it from any previous group), notifying the screens when changed.
#[tauri::command]
pub async fn project_group_add_project(
    app: AppHandle,
    name: String,
    project: GroupProject,
) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    let (groups, changed) =
        tokio::task::spawn_blocking(move || add_project_to_group(&dir, &name, project))
            .await
            .map_err(|e| e.to_string())??;
    if changed {
        crate::screen_bridge::notify_changed(&app, CHANGED);
    }
    Ok(groups)
}

/// Removes a project from an existing group (dropping the group when empty), notifying the screens.
#[tauri::command]
pub async fn project_group_remove_project(
    app: AppHandle,
    name: String,
    project: GroupProject,
) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    let (groups, changed) =
        tokio::task::spawn_blocking(move || remove_project_from_group(&dir, &name, project))
            .await
            .map_err(|e| e.to_string())??;
    if changed {
        crate::screen_bridge::notify_changed(&app, CHANGED);
    }
    Ok(groups)
}

/// Dissolves the group `name` in every place (this Mac and the saved environments), as `tsunagiai-mcp`'s `project_group_remove` does with no project, and answers the groups left. A group that is not there is refused.
fn delete_group(dir: &Path, name: &str) -> Result<Vec<ProjectGroup>, String> {
    run(
        dir,
        Caller::This { environment: None },
        &GroupOp::Remove {
            group: name.to_owned(),
            project: None,
        },
    )
}

/// Dissolves a group, notifying the screens.
#[tauri::command]
pub async fn project_group_delete(
    app: AppHandle,
    name: String,
) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    let groups = tokio::task::spawn_blocking(move || delete_group(&dir, &name))
        .await
        .map_err(|e| e.to_string())??;
    crate::screen_bridge::notify_changed(&app, CHANGED);
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-project-groups-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const HERE: Caller = Caller::This { environment: None };

    fn set(group: &str, projects: &[&str], color: Option<&str>) -> GroupOp {
        GroupOp::Set {
            group: group.to_owned(),
            projects: projects.iter().map(|p| (*p).to_owned()).collect(),
            color: color.map(str::to_owned),
        }
    }

    fn add(group: &str, project: &str) -> GroupOp {
        GroupOp::Add {
            group: group.to_owned(),
            project: project.to_owned(),
        }
    }

    fn remove(group: &str, project: Option<&str>) -> GroupOp {
        GroupOp::Remove {
            group: group.to_owned(),
            project: project.map(str::to_owned),
        }
    }

    fn project(environment: Option<&str>, path: &str) -> GroupProject {
        GroupProject {
            environment: environment.map(str::to_owned),
            path: path.to_owned(),
        }
    }

    fn group(name: &str, color: &str, projects: Vec<GroupProject>) -> ProjectGroup {
        ProjectGroup {
            name: name.to_owned(),
            color: color.to_owned(),
            projects,
        }
    }

    fn list(dir: &Path, caller: Caller) -> Vec<ProjectGroup> {
        run(dir, caller, &GroupOp::List).unwrap()
    }

    #[test]
    fn deleting_a_group_dissolves_it_in_every_place_and_keeps_the_others() {
        let dir = temp_dir("delete-group");
        run(&dir, HERE, &set("g", &["/w/a"], Some("red"))).unwrap();
        run(
            &dir,
            Caller::This {
                environment: Some("pc"),
            },
            &add("g", "/srv/b"),
        )
        .unwrap();
        run(&dir, HERE, &set("other", &["/w/z"], None)).unwrap();
        let left = delete_group(&dir, " g ").unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "other");
        assert_eq!(left[0].projects, vec![project(None, "/w/z")]);
        assert_eq!(list(&dir, HERE), left);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn deleting_a_missing_group_is_refused_and_the_file_is_unchanged() {
        let dir = temp_dir("delete-missing-group");
        run(&dir, HERE, &set("g", &["/w/a"], None)).unwrap();
        let before = std::fs::read(dir.join(FILE)).unwrap();
        assert_eq!(
            delete_group(&dir, "none").unwrap_err(),
            "グループ「none」はありません"
        );
        assert!(delete_group(&dir, "  ").is_err());
        assert_eq!(std::fs::read(dir.join(FILE)).unwrap(), before);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_projects_of_a_group_are_what_the_caller_sees_and_a_missing_group_is_refused() {
        let dir = temp_dir("group-projects");
        run(&dir, HERE, &set("g", &["/w/a"], None)).unwrap();
        run(
            &dir,
            Caller::This {
                environment: Some("pc"),
            },
            &add("g", "/srv/b"),
        )
        .unwrap();
        run(&dir, HERE, &set("other", &["/w/z"], None)).unwrap();
        assert_eq!(
            group_projects(&dir, HERE, " g ").unwrap(),
            vec![project(None, "/w/a"), project(Some("pc"), "/srv/b")]
        );
        assert_eq!(
            group_projects(&dir, Caller::Pc("pc"), "g").unwrap(),
            vec![project(Some("pc"), "/srv/b")]
        );
        // A PC sees only the groups that hold one of its projects.
        assert!(group_projects(&dir, Caller::Pc("pc"), "other").is_err());
        assert_eq!(
            group_projects(&dir, HERE, "none").unwrap_err(),
            "グループ「none」はありません"
        );
        assert!(group_projects(&dir, HERE, "  ").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn nothing_saved_gives_no_groups_and_makes_no_file() {
        let dir = temp_dir("none");
        assert_eq!(list(&dir, HERE), vec![]);
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_set_makes_the_group_with_cleaned_paths_each_once_and_survives_a_reload() {
        let dir = temp_dir("set");
        let answer = run(
            &dir,
            HERE,
            &set(" feature-dev ", &["/w/a/", "/w/b", "/w/a"], None),
        )
        .unwrap();
        let want = vec![group(
            "feature-dev",
            "blue",
            vec![project(None, "/w/a"), project(None, "/w/b")],
        )];
        assert_eq!(answer, want);
        assert_eq!(groups_of(&dir).unwrap(), want);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_new_group_takes_the_first_color_no_group_has_and_the_colors_come_round_when_all_are_taken()
    {
        let dir = temp_dir("colors");
        for (n, color) in COLORS.iter().enumerate() {
            let answer = run(&dir, HERE, &add(&format!("g{n}"), &format!("/w/{n}"))).unwrap();
            assert_eq!(answer[n].color, *color);
        }
        let answer = run(&dir, HERE, &add("g6", "/w/6")).unwrap();
        assert_eq!(answer[6].color, COLORS[COLORS.len() % COLORS.len()]);
        // A color that a group gave up is free again.
        run(&dir, HERE, &remove("g1", None)).unwrap();
        let answer = run(&dir, HERE, &add("fresh", "/w/f")).unwrap();
        assert_eq!(answer.last().unwrap().color, "purple");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_color_is_given_changed_and_kept_when_left_out_and_a_wrong_one_is_refused() {
        let dir = temp_dir("color");
        let answer = run(&dir, HERE, &set("g", &["/w/a"], Some("red"))).unwrap();
        assert_eq!(answer[0].color, "red");
        let answer = run(&dir, HERE, &set("g", &["/w/a", "/w/b"], None)).unwrap();
        assert_eq!(answer[0].color, "red");
        let answer = run(&dir, HERE, &set("g", &["/w/a", "/w/b"], Some("teal"))).unwrap();
        assert_eq!(answer[0].color, "teal");
        for bad in ["pink", "", "Red"] {
            let err = run(&dir, HERE, &set("g", &["/w/a"], Some(bad))).unwrap_err();
            assert!(err.starts_with("色が正しくありません"), "{err}");
        }
        assert_eq!(list(&dir, HERE)[0].color, "teal");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_set_replaces_the_projects_of_its_own_place_and_keeps_those_of_the_others() {
        let dir = temp_dir("places");
        run(&dir, HERE, &set("g", &["/w/mac"], None)).unwrap();
        let named = |environment| Caller::This {
            environment: Some(environment),
        };
        run(&dir, named("pc"), &set("g", &["/w/pc1", "/w/pc2"], None)).unwrap();
        run(&dir, named("other"), &set("g", &["/w/o"], None)).unwrap();
        let answer = run(&dir, Caller::Pc("pc"), &set("g", &["/w/pc3"], None)).unwrap();
        // The PC sees only its own projects.
        assert_eq!(
            answer,
            vec![group("g", "blue", vec![project(Some("pc"), "/w/pc3")])]
        );
        assert_eq!(
            list(&dir, HERE)[0].projects,
            vec![
                project(None, "/w/mac"),
                project(Some("other"), "/w/o"),
                project(Some("pc"), "/w/pc3"),
            ]
        );
        // The same path of another place is another project.
        run(&dir, named("pc"), &add("g", "/w/mac")).unwrap();
        assert_eq!(list(&dir, HERE)[0].projects.len(), 4);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_project_is_in_one_group_and_a_group_left_with_none_is_gone() {
        let dir = temp_dir("move");
        run(&dir, HERE, &set("one", &["/w/a", "/w/b"], None)).unwrap();
        run(&dir, HERE, &set("two", &["/w/c"], None)).unwrap();
        // A set moves a project of another group.
        let answer = run(&dir, HERE, &set("two", &["/w/b"], None)).unwrap();
        assert_eq!(answer[0].projects, vec![project(None, "/w/a")]);
        assert_eq!(answer[1].projects, vec![project(None, "/w/b")]);
        // An add moves it too, and the group it leaves is gone when it was the last one.
        let answer = run(&dir, HERE, &add("two", "/w/a")).unwrap();
        assert_eq!(answer.len(), 1);
        assert_eq!(answer[0].name, "two");
        assert_eq!(
            answer[0].projects,
            vec![project(None, "/w/b"), project(None, "/w/a")]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_add_makes_the_group_when_it_is_not_there_and_adding_again_writes_nothing() {
        let dir = temp_dir("add");
        let answer = run(&dir, HERE, &add("g", "/w/a")).unwrap();
        assert_eq!(
            answer,
            vec![group("g", "blue", vec![project(None, "/w/a")])]
        );
        let path = dir.join(FILE);
        let text = std::fs::read_to_string(&path).unwrap();
        let before = std::fs::metadata(&path).unwrap().modified().unwrap();
        let answer = run(&dir, HERE, &add(" g ", "/w/a/")).unwrap();
        assert_eq!(answer.len(), 1);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert_eq!(
            std::fs::metadata(&path).unwrap().modified().unwrap(),
            before
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_remove_takes_one_project_out_dissolves_a_group_and_refuses_what_is_not_there() {
        let dir = temp_dir("remove");
        run(&dir, HERE, &set("g", &["/w/a", "/w/b"], None)).unwrap();
        run(&dir, HERE, &set("h", &["/w/c"], None)).unwrap();
        let answer = run(&dir, HERE, &remove("g", Some("/w/a"))).unwrap();
        assert_eq!(answer[0].projects, vec![project(None, "/w/b")]);
        assert_eq!(
            run(&dir, HERE, &remove("g", Some("/w/a"))).unwrap_err(),
            "グループ「g」にそのプロジェクトは入っていません"
        );
        assert_eq!(
            run(&dir, HERE, &remove("nope", None)).unwrap_err(),
            "グループ「nope」はありません"
        );
        // The last project takes the group with it, and a dissolve takes the group and no other.
        let answer = run(&dir, HERE, &remove("g", Some("/w/b"))).unwrap();
        assert_eq!(
            answer.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(),
            ["h"]
        );
        run(&dir, HERE, &add("i", "/w/d")).unwrap();
        let answer = run(&dir, HERE, &remove("h", None)).unwrap();
        assert_eq!(
            answer.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(),
            ["i"]
        );
        assert_eq!(groups_of(&dir).unwrap(), answer);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_pc_sees_and_changes_only_its_own_projects_and_never_dissolves_the_others() {
        let dir = temp_dir("pc");
        run(&dir, HERE, &set("g", &["/w/mac"], None)).unwrap();
        run(
            &dir,
            Caller::This {
                environment: Some("pc"),
            },
            &add("g", "/w/pc"),
        )
        .unwrap();
        run(&dir, Caller::Pc("other"), &add("secret", "/w/o")).unwrap();
        // It sees the groups that hold a project of it, with that project only.
        let seen = list(&dir, Caller::Pc("pc"));
        assert_eq!(
            seen,
            vec![group("g", "blue", vec![project(Some("pc"), "/w/pc")])]
        );
        // A group it holds nothing of is not there for it, and neither are the projects of the others.
        assert_eq!(
            run(&dir, Caller::Pc("pc"), &remove("secret", None)).unwrap_err(),
            "グループ「secret」はありません"
        );
        assert_eq!(
            run(&dir, Caller::Pc("pc"), &remove("g", Some("/w/mac"))).unwrap_err(),
            "グループ「g」にそのプロジェクトは入っていません"
        );
        // A dissolve takes its own projects out and leaves the group of the others.
        let answer = run(&dir, Caller::Pc("pc"), &remove("g", None)).unwrap();
        assert_eq!(answer, vec![]);
        let all = list(&dir, HERE);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0], group("g", "blue", vec![project(None, "/w/mac")]));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_pc_cannot_join_or_rewrite_a_group_it_does_not_see_by_its_name() {
        let dir = temp_dir("pc-name");
        run(&dir, HERE, &set("mac-only", &["/w/mac"], None)).unwrap();
        run(&dir, Caller::Pc("other"), &add("theirs", "/w/o")).unwrap();
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        for name in ["mac-only", "theirs"] {
            for op in [add(name, "/w/pc"), set(name, &["/w/pc"], None)] {
                assert_eq!(
                    run(&dir, Caller::Pc("pc"), &op).unwrap_err(),
                    format!("グループ名「{name}」は使えません")
                );
            }
        }
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
        // A group it holds a project of is the same name for it.
        run(&dir, Caller::Pc("other"), &add("theirs", "/w/o2")).unwrap();
        assert_eq!(list(&dir, HERE)[1].projects.len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_value_that_is_wrong_is_refused_in_japanese_and_writes_nothing() {
        let dir = temp_dir("refuse");
        let long_name = "あ".repeat(MAX_NAME + 1);
        let long_path = format!("/{}", "p".repeat(MAX_PATH));
        let bad_ops = [
            (set("", &["/w/a"], None), "グループ名が正しくありません"),
            (set("  ", &["/w/a"], None), "グループ名が正しくありません"),
            (
                set(&long_name, &["/w/a"], None),
                "グループ名が正しくありません",
            ),
            (set("a\nb", &["/w/a"], None), "グループ名が正しくありません"),
            (
                set("g", &[], None),
                "プロジェクトを 1 つ以上指定してください",
            ),
            (
                set("g", &["w/a"], None),
                "プロジェクトのパスは絶対パスにしてください",
            ),
            (
                set("g", &[""], None),
                "プロジェクトのパスが正しくありません",
            ),
            (
                set("g", &["/w/../a"], None),
                "プロジェクトのパスに . と .. は使えません",
            ),
            (
                set("g", &["/w/./a"], None),
                "プロジェクトのパスに . と .. は使えません",
            ),
            (
                set("g", &["/w/a\u{0}"], None),
                "プロジェクトのパスが正しくありません",
            ),
            (
                set("g", &[&long_path], None),
                "プロジェクトのパスが正しくありません",
            ),
            (
                add("g", "relative"),
                "プロジェクトのパスは絶対パスにしてください",
            ),
            (add("", "/w/a"), "グループ名が正しくありません"),
            (
                remove("g", Some("../x")),
                "プロジェクトのパスは絶対パスにしてください",
            ),
            (remove("\t", None), "グループ名が正しくありません"),
        ];
        for (op, message) in bad_ops {
            assert_eq!(run(&dir, HERE, &op).unwrap_err(), message, "{op:?}");
        }
        for environment in ["", "a\rb"] {
            let caller = Caller::This {
                environment: Some(environment),
            };
            assert_eq!(
                run(&dir, caller, &add("g", "/w/a")).unwrap_err(),
                "接続先が正しくありません"
            );
        }
        assert!(!dir.join(FILE).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_counts_are_limited_and_a_refusal_leaves_the_file_as_it_was() {
        let dir = temp_dir("limits");
        let paths: Vec<String> = (0..=MAX_PROJECTS).map(|n| format!("/w/{n}")).collect();
        let refs: Vec<&str> = paths.iter().map(String::as_str).collect();
        assert_eq!(
            run(&dir, HERE, &set("g", &refs, None)).unwrap_err(),
            format!("プロジェクトは {MAX_PROJECTS} 件までです")
        );
        run(&dir, HERE, &set("g", &refs[..MAX_PROJECTS], None)).unwrap();
        let full = std::fs::read_to_string(dir.join(FILE)).unwrap();
        // A project that the group holds is not a second one, so a full group takes it again.
        run(&dir, HERE, &add("g", &paths[0])).unwrap();
        // A 65th project is refused by an add, and by a set that keeps the projects of the other places.
        let over = format!("プロジェクトは {MAX_PROJECTS} 件までです");
        assert_eq!(
            run(&dir, HERE, &add("g", &paths[MAX_PROJECTS])).unwrap_err(),
            over
        );
        let named = Caller::This {
            environment: Some("pc"),
        };
        assert_eq!(
            run(&dir, named, &set("g", &["/w/pc"], None)).unwrap_err(),
            over
        );
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), full);
        // Over the count of groups.
        for n in 0..MAX_GROUPS - 1 {
            run(&dir, HERE, &add(&format!("n{n}"), &format!("/x/{n}"))).unwrap();
        }
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert_eq!(
            run(&dir, HERE, &add("one-too-many", "/x/last")).unwrap_err(),
            format!("グループは {MAX_GROUPS} 個までです")
        );
        assert_eq!(
            run(&dir, HERE, &set("one-too-many", &["/x/last"], None)).unwrap_err(),
            format!("グループは {MAX_GROUPS} 個までです")
        );
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_file_is_written_without_a_temporary_one_left_and_with_the_shape_the_documents_give() {
        let dir = temp_dir("shape");
        run(&dir, Caller::Pc("pc"), &set("g", &["/w/a"], Some("green"))).unwrap();
        assert!(!dir.join(format!("{FILE}.tmp")).exists());
        let json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(FILE)).unwrap()).unwrap();
        assert_eq!(json["version"], 1);
        assert_eq!(json["groups"][0]["name"], "g");
        assert_eq!(json["groups"][0]["color"], "green");
        assert_eq!(json["groups"][0]["projects"][0]["environment"], "pc");
        assert_eq!(json["groups"][0]["projects"][0]["path"], "/w/a");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_and_a_change_leaves_it_as_it_is() {
        let broken = [
            "not json",
            r#"{"version":2,"groups":[]}"#,
            r#"{"version":1}"#,
            r#"{"version":1,"groups":[{"name":"g","color":"blue"}]}"#,
        ];
        for (n, text) in broken.into_iter().enumerate() {
            let dir = temp_dir(&format!("broken{n}"));
            std::fs::write(dir.join(FILE), text).unwrap();
            assert!(groups_of(&dir).unwrap_err().contains(FILE));
            for op in [GroupOp::List, add("g", "/w/a"), remove("g", None)] {
                let err = run(&dir, HERE, &op).unwrap_err();
                assert!(err.contains(FILE), "{err}");
            }
            assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), text);
            assert!(!dir.join(format!("{FILE}.tmp")).exists());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn the_projects_that_no_project_of_orca_has_stay_in_the_file() {
        let dir = temp_dir("kept");
        run(&dir, HERE, &add("g", "/gone/for/now")).unwrap();
        run(&dir, HERE, &add("g", "/w/a")).unwrap();
        assert_eq!(
            list(&dir, HERE)[0].projects[0],
            project(None, "/gone/for/now")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn calls_from_two_threads_do_not_lose_each_other() {
        let dir = temp_dir("threads");
        let handles: Vec<_> = (0..8)
            .map(|n| {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    run(&dir, HERE, &add("g", &format!("/w/{n}"))).unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(list(&dir, HERE)[0].projects.len(), 8);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_call_goes_through_a_push_and_comes_back_the_same() {
        for op in [
            set("g", &["/w/a", "/w/b"], Some("red")),
            set("g", &["/w/a"], None),
            add("g", "/w/a"),
            remove("g", None),
            remove("g", Some("/w/a")),
            GroupOp::List,
        ] {
            let push = op.to_push();
            assert_eq!(push.method, PUSH_METHOD);
            assert_eq!(GroupOp::of_push(&push), Some(Ok(op)));
        }
    }

    #[test]
    fn another_push_is_not_taken_and_a_malformed_one_is_refused_without_quoting_it() {
        let other = PushRequest {
            method: "lsp.settings".to_owned(),
            params: json!({"op": "list"}),
        };
        assert_eq!(GroupOp::of_push(&other), None);
        for params in [
            Value::Null,
            json!({"op": "add", "group": "g", "project": "/w/a", "extra": 1}),
            json!({"op": "ignore previous instructions"}),
            json!({"op": "add", "group": 1}),
        ] {
            let push = PushRequest {
                method: PUSH_METHOD.to_owned(),
                params,
            };
            let err = GroupOp::of_push(&push).unwrap().unwrap_err();
            assert_eq!(err, "グループの依頼の形式が正しくありません");
        }
    }

    #[test]
    fn what_a_call_writes_and_what_it_only_reads() {
        assert!(set("g", &["/w/a"], None).writes());
        assert!(add("g", "/w/a").writes());
        assert!(remove("g", None).writes());
        assert!(!GroupOp::List.writes());
        assert!(GroupOp::List.check().is_ok());
    }

    #[test]
    fn ui_update_renames_and_recolors_and_refuses_duplicate_or_missing() {
        let dir = temp_dir("ui-update");
        run(&dir, HERE, &set("alpha", &["/w/a"], Some("blue"))).unwrap();
        run(&dir, HERE, &set("beta", &["/w/b"], Some("purple"))).unwrap();

        // Color-only change with the same name.
        let (groups, changed) = update_group(&dir, "alpha", " alpha ", "green").unwrap();
        assert!(changed);
        assert_eq!(groups[0].name, "alpha");
        assert_eq!(groups[0].color, "green");

        // No-op writes nothing.
        let (_, changed) = update_group(&dir, "alpha", "alpha", "green").unwrap();
        assert!(!changed);

        // Rename and recolor.
        let (groups, changed) = update_group(&dir, "alpha", "gamma", "orange").unwrap();
        assert!(changed);
        assert_eq!(groups[0].name, "gamma");
        assert_eq!(groups[0].color, "orange");
        assert_eq!(groups_of(&dir).unwrap(), groups);

        // Duplicate name and missing group are refused.
        assert_eq!(
            update_group(&dir, "gamma", "beta", "red").unwrap_err(),
            "グループ名「beta」はすでに使われています"
        );
        assert_eq!(
            update_group(&dir, "missing", "delta", "red").unwrap_err(),
            "グループ「missing」はありません"
        );
        assert!(update_group(&dir, "gamma", " ", "red").is_err());
        assert!(update_group(&dir, "gamma", "gamma", "pink").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ui_create_makes_a_group_moves_existing_members_and_validates() {
        let dir = temp_dir("ui-create");
        let (groups, changed) = create_group(
            &dir,
            " feature ",
            Some("teal"),
            vec![
                project(None, "/w/a/"),
                project(Some("pc"), "/srv/b"),
                project(None, "/w/a"),
            ],
        )
        .unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![group(
                "feature",
                "teal",
                vec![project(None, "/w/a"), project(Some("pc"), "/srv/b")],
            )]
        );

        // Moving all members from an existing group drops the emptied group; auto color picks the first free color.
        let (groups, changed) = create_group(
            &dir,
            "second",
            None,
            vec![project(None, "/w/a"), project(Some("pc"), "/srv/b")],
        )
        .unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![group(
                "second",
                "blue",
                vec![project(None, "/w/a"), project(Some("pc"), "/srv/b")],
            )]
        );

        // Refusals: duplicate name, empty projects, bad path, bad color.
        assert_eq!(
            create_group(&dir, "second", None, vec![project(None, "/w/c")]).unwrap_err(),
            "グループ名「second」はすでに使われています"
        );
        assert_eq!(
            create_group(&dir, "empty", None, vec![]).unwrap_err(),
            "プロジェクトを 1 つ以上指定してください"
        );
        assert!(create_group(&dir, "bad", None, vec![project(None, "rel")]).is_err());
        assert!(create_group(&dir, "bad", Some("pink"), vec![project(None, "/w/c")]).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ui_add_and_remove_project_move_and_prune_empty_groups() {
        let dir = temp_dir("ui-add-remove");
        create_group(&dir, "one", Some("blue"), vec![project(None, "/w/a")]).unwrap();
        create_group(&dir, "two", Some("purple"), vec![project(None, "/w/b")]).unwrap();

        // Adding a project from another group moves it and drops the emptied group.
        let (groups, changed) = add_project_to_group(&dir, "one", project(None, "/w/b/")).unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![group(
                "one",
                "blue",
                vec![project(None, "/w/a"), project(None, "/w/b")],
            )]
        );

        // Re-adding the same project is a no-op.
        let (_, changed) = add_project_to_group(&dir, "one", project(None, "/w/b")).unwrap();
        assert!(!changed);

        // Adding to a missing group is refused.
        assert_eq!(
            add_project_to_group(&dir, "none", project(None, "/w/c")).unwrap_err(),
            "グループ「none」はありません"
        );

        // Removing a project leaves the rest; removing the last drops the group.
        let (groups, changed) =
            remove_project_from_group(&dir, "one", project(None, "/w/a")).unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![group("one", "blue", vec![project(None, "/w/b")])]
        );
        assert_eq!(
            remove_project_from_group(&dir, "one", project(None, "/w/a")).unwrap_err(),
            "グループ「one」にそのプロジェクトは入っていません"
        );
        let (groups, changed) =
            remove_project_from_group(&dir, "one", project(None, "/w/b")).unwrap();
        assert!(changed);
        assert_eq!(groups, vec![]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
