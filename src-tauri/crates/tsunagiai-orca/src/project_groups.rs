//! Both the app and `tsunagiai-mcp` change `project-groups.json`, so the read, the change and the write are under one lock of the process and one `flock` on `project-groups.json.lock` (A-58, #1928).
//! A file that cannot be read is an error and is never replaced, so a change does not wipe it.
//! A path that no project has stays in the file.
//! A call from the PC of a saved environment (`Caller::Pc`) takes its place from the connection and never from the request, and it changes and reads only the projects of that PC.
//! It takes as the same name only a group it sees (a name that only a group of the others has is refused), and it never dissolves a group of the others.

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
const MAX_GROUPS: usize = 32;
const MAX_PROJECTS: usize = 64;
const MAX_NAME: usize = 64;
const MAX_PATH: usize = 4096;
pub const COLORS: [&str; 6] = ["blue", "purple", "green", "orange", "red", "teal"];
pub const CHANGED: &str = "project-groups";
pub const PUSH_METHOD: &str = "project_groups.apply";
/// This process's own commands and pushes may overlap; `FileLock` holds the other processes apart.
static LOCK: Mutex<()> = Mutex::new(());

/// Closing the file frees the lock, so a process that dies frees it too. `LOCK` does not reach between the app and `tsunagiai-mcp`, which are separate processes.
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

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct GroupProject {
    pub environment: Option<String>,
    pub path: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct ProjectGroup {
    pub name: String,
    pub color: String,
    pub projects: Vec<GroupProject>,
}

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

fn check_text(what: &str, text: &str, max: usize) -> Result<(), String> {
    if text.is_empty() || text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(format!("{what}が正しくありません"));
    }
    Ok(())
}

pub fn clean_name(name: &str) -> Result<String, String> {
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

pub fn clean_path(path: &str) -> Result<String, String> {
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

    pub fn writes(&self) -> bool {
        !matches!(self, GroupOp::List)
    }

    pub fn to_push(&self) -> PushRequest {
        PushRequest {
            method: PUSH_METHOD.to_owned(),
            params: serde_json::to_value(self).unwrap_or(Value::Null),
        }
    }

    /// The error quotes nothing of the request: what the PC sent is data.
    pub fn of_push(request: &PushRequest) -> Option<Result<GroupOp, String>> {
        (request.method == PUSH_METHOD).then(|| {
            serde_json::from_value::<GroupOp>(request.params.clone())
                .map_err(|_| "グループの依頼の形式が正しくありません".to_owned())
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Caller<'a> {
    This { environment: Option<&'a str> },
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

fn auto_color(groups: &[ProjectGroup]) -> &'static str {
    COLORS
        .iter()
        .find(|c| groups.iter().all(|g| g.color != **c))
        .copied()
        .unwrap_or(COLORS[groups.len() % COLORS.len()])
}

fn take_out(groups: &mut Vec<ProjectGroup>, project: &GroupProject, except: &str) {
    groups.retain_mut(|g| {
        if g.name == except {
            return true;
        }
        let before = g.projects.len();
        g.projects.retain(|p| p != project);
        g.projects.len() == before || !g.projects.is_empty()
    });
}

fn missing(name: &str) -> String {
    format!("グループ「{name}」はありません")
}

/// A caller takes as the same name only a group it sees: a name that only a group it does not see has is refused, so a PC can neither join nor learn of the groups of the others.
fn find(groups: &[ProjectGroup], caller: Caller, name: &str) -> Result<Option<usize>, String> {
    match groups.iter().position(|g| g.name == name) {
        None => Ok(None),
        Some(at) if caller.sees(&groups[at]) => Ok(Some(at)),
        Some(_) => Err(format!("グループ名「{name}」は使えません")),
    }
}

fn check_size(group: &ProjectGroup) -> Result<(), String> {
    if group.projects.len() > MAX_PROJECTS {
        return Err(format!("プロジェクトは {MAX_PROJECTS} 件までです"));
    }
    Ok(())
}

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
            if next[at].projects.is_empty() {
                next.remove(at);
            }
        }
    }
    if next == *groups {
        return Ok(false);
    }
    *groups = next;
    Ok(true)
}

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

pub fn projects_in(groups: &[ProjectGroup], name: &str) -> Result<Vec<GroupProject>, String> {
    let name = clean_name(name)?;
    groups
        .iter()
        .find(|g| g.name == name)
        .map(|g| g.projects.clone())
        .ok_or_else(|| missing(&name))
}

pub fn group_projects(dir: &Path, caller: Caller, name: &str) -> Result<Vec<GroupProject>, String> {
    projects_in(&run(dir, caller, &GroupOp::List)?, name)
}

/// A worktree as Orca lists it, with its project (A-59, #2441, #2461): `worktree` is the path that was asked for (the worktree of a terminal, or the project path a start names) and `paths` are the paths of all the worktrees of its project, the main one first.
#[derive(Debug, Clone, PartialEq)]
pub struct Located {
    pub environment: Option<String>,
    pub name: String,
    pub paths: Vec<String>,
    pub worktree: String,
}

impl Located {
    /// The path through which the groups hold this worktree (A-58, #2461, as `worktreeGroup` of `ts/project-groups.ts`): its own path when a group names it, else the main worktree's.
    fn place(&self, groups: &[ProjectGroup]) -> &str {
        let named = groups.iter().any(|g| {
            g.projects
                .iter()
                .any(|p| p.environment == self.environment && p.path == self.worktree)
        });
        if named {
            &self.worktree
        } else {
            &self.paths[0]
        }
    }

    fn member(&self, groups: &[ProjectGroup]) -> GroupProject {
        GroupProject {
            environment: self.environment.clone(),
            path: self.place(groups).to_owned(),
        }
    }

    fn group<'a>(&self, groups: &'a [ProjectGroup]) -> Option<&'a ProjectGroup> {
        let member = self.member(groups);
        groups.iter().find(|g| g.projects.contains(&member))
    }

    pub fn group_name<'a>(&self, groups: &'a [ProjectGroup]) -> Option<&'a str> {
        self.group(groups).map(|g| g.name.as_str())
    }
}

pub fn group_of_path<'a>(
    groups: &'a [ProjectGroup],
    environment: Option<&str>,
    path: &str,
) -> Option<&'a str> {
    groups
        .iter()
        .find(|g| {
            g.projects
                .iter()
                .any(|p| p.environment.as_deref() == environment && p.path == path)
        })
        .map(|g| g.name.as_str())
}

/// The name of a group made for a project, that no group has: the project's name, then `{name} 2`, `{name} 3` and so on.
fn free_name(groups: &[ProjectGroup], project: &str) -> Result<String, String> {
    let base: String = project
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME - 4)
        .collect();
    (1..=groups.len() + 1)
        .map(|n| {
            if n == 1 {
                base.clone()
            } else {
                format!("{base} {n}")
            }
        })
        .find(|name| groups.iter().all(|g| g.name != *name))
        .ok_or_else(|| "グループ名を決められません".to_owned())
        .and_then(|name| clean_name(&name))
}

/// Puts the worktree `target` in the group `name` (made when it is not there) and takes it out of every other group; a group that is left empty is dissolved. Only the path that holds the worktree moves (`Located::place`): a worktree that another group names stays in that group.
fn put_in(next: &mut Vec<ProjectGroup>, name: &str, target: &Located) -> Result<(), String> {
    let member = target.member(next);
    let at = match next.iter().position(|g| g.name == name) {
        Some(at) => at,
        None => {
            if next.len() >= MAX_GROUPS {
                return Err(format!("グループは {MAX_GROUPS} 個までです"));
            }
            next.push(ProjectGroup {
                name: name.to_owned(),
                color: auto_color(next).to_owned(),
                projects: Vec::new(),
            });
            next.len() - 1
        }
    };
    if !next[at].projects.contains(&member) {
        next[at].projects.push(member.clone());
    }
    check_size(&next[at])?;
    next.retain_mut(|g| {
        if g.name == name {
            return true;
        }
        let before = g.projects.len();
        g.projects.retain(|p| *p != member);
        g.projects.len() == before || !g.projects.is_empty()
    });
    Ok(())
}

/// What `teammate_start` asks of the groups (A-59, #2441, #2461). With `group`, `target` goes into it. Without, it goes into the group of `leader` (the worktree of the terminal that asked): a leader that is in no group first gets one named after it. A leader that is not known, or that is in the place of the target already (the same worktree, or two worktrees that no group names), changes nothing. Answers the group `target` is in.
fn join_in(
    groups: &mut Vec<ProjectGroup>,
    caller: Caller,
    leader: Option<&Located>,
    target: &Located,
    group: Option<&str>,
) -> Result<Option<String>, String> {
    if let Caller::Pc(pc) = caller {
        if target.environment.as_deref() != Some(pc) {
            return Err("接続先が正しくありません".to_owned());
        }
    }
    let mut next = groups.clone();
    let name = match group {
        Some(group) => {
            let name = clean_name(group)?;
            find(&next, caller, &name)?;
            name
        }
        None => {
            let Some(leader) = leader.filter(|l| l.member(&next) != target.member(&next)) else {
                return Ok(None);
            };
            match leader.group(&next) {
                Some(held) => held.name.clone(),
                None => {
                    let name = free_name(&next, &leader.name)?;
                    put_in(&mut next, &name, leader)?;
                    name
                }
            }
        }
    };
    put_in(&mut next, &name, target)?;
    *groups = next;
    Ok(Some(name))
}

/// `group` is checked before a teammate is started, so that a name that cannot be used stops the start (a name only the groups of the others have is refused for a PC).
pub fn usable_name(dir: &Path, caller: Caller, group: &str) -> Result<String, String> {
    let name = clean_name(group)?;
    find(&groups_of(dir)?, caller, &name)?;
    Ok(name)
}

/// Changes `project-groups.json` for `teammate_start`: the group `target` is in, and whether a group changed.
pub fn join(
    dir: &Path,
    caller: Caller,
    leader: Option<&Located>,
    target: &Located,
    group: Option<&str>,
) -> Result<(Option<String>, bool), String> {
    let mut joined = None;
    let (_, changed) = mutate(dir, |groups| {
        let mut next = groups.clone();
        joined = join_in(&mut next, caller, leader, target, group)?;
        if next == *groups {
            return Ok(false);
        }
        *groups = next;
        Ok(true)
    })?;
    Ok((joined, changed))
}

pub fn read_groups(dir: &Path) -> Result<Vec<ProjectGroup>, String> {
    groups_of(dir)
}

fn groups_of(dir: &Path) -> Result<Vec<ProjectGroup>, String> {
    Ok(load(dir)?.groups)
}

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
        if next[at].projects.is_empty() {
            next.remove(at);
        }
        *groups = next;
        Ok(true)
    })
}

#[tauri::command]
pub async fn project_groups(app: AppHandle) -> Result<Vec<ProjectGroup>, String> {
    let dir = config_dir(&app)?;
    tokio::task::spawn_blocking(move || groups_of(&dir))
        .await
        .map_err(|e| e.to_string())?
}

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
        run(&dir, named("pc"), &add("g", "/w/mac")).unwrap();
        assert_eq!(list(&dir, HERE)[0].projects.len(), 4);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_project_is_in_one_group_and_a_group_left_with_none_is_gone() {
        let dir = temp_dir("move");
        run(&dir, HERE, &set("one", &["/w/a", "/w/b"], None)).unwrap();
        run(&dir, HERE, &set("two", &["/w/c"], None)).unwrap();
        let answer = run(&dir, HERE, &set("two", &["/w/b"], None)).unwrap();
        assert_eq!(answer[0].projects, vec![project(None, "/w/a")]);
        assert_eq!(answer[1].projects, vec![project(None, "/w/b")]);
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
        let seen = list(&dir, Caller::Pc("pc"));
        assert_eq!(
            seen,
            vec![group("g", "blue", vec![project(Some("pc"), "/w/pc")])]
        );
        assert_eq!(
            run(&dir, Caller::Pc("pc"), &remove("secret", None)).unwrap_err(),
            "グループ「secret」はありません"
        );
        assert_eq!(
            run(&dir, Caller::Pc("pc"), &remove("g", Some("/w/mac"))).unwrap_err(),
            "グループ「g」にそのプロジェクトは入っていません"
        );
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
        run(&dir, HERE, &add("g", &paths[0])).unwrap();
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

        let (groups, changed) = update_group(&dir, "alpha", " alpha ", "green").unwrap();
        assert!(changed);
        assert_eq!(groups[0].name, "alpha");
        assert_eq!(groups[0].color, "green");

        let (_, changed) = update_group(&dir, "alpha", "alpha", "green").unwrap();
        assert!(!changed);

        let (groups, changed) = update_group(&dir, "alpha", "gamma", "orange").unwrap();
        assert!(changed);
        assert_eq!(groups[0].name, "gamma");
        assert_eq!(groups[0].color, "orange");
        assert_eq!(groups_of(&dir).unwrap(), groups);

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

        assert_eq!(
            create_group(&dir, "second", None, vec![project(None, "/w/c")]).unwrap_err(),
            "グループ名「second」はすでに使われています"
        );
        assert!(create_group(&dir, " ", None, vec![]).is_err());
        assert!(create_group(&dir, "bad", None, vec![project(None, "rel")]).is_err());
        assert!(create_group(&dir, "bad", Some("pink"), vec![project(None, "/w/c")]).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ui_empty_group_lifecycle_and_isolation_from_other_ops_and_pc() {
        let dir = temp_dir("ui-empty-group");

        // Create empty groups with auto and explicit colors.
        let (groups, changed) = create_group(&dir, " backlog ", None, vec![]).unwrap();
        assert!(changed);
        assert_eq!(groups, vec![group("backlog", "blue", vec![])]);

        let (groups, changed) = create_group(&dir, "ideas", Some("teal"), vec![]).unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![
                group("backlog", "blue", vec![]),
                group("ideas", "teal", vec![]),
            ]
        );

        // Rename and recolor an empty group.
        let (groups, changed) = update_group(&dir, "backlog", "planned", "orange").unwrap();
        assert!(changed);
        assert_eq!(groups[0], group("planned", "orange", vec![]));

        // A saved environment's PC does not see empty groups and cannot take their names.
        assert_eq!(list(&dir, Caller::Pc("pc")), vec![]);
        assert_eq!(
            run(&dir, Caller::Pc("pc"), &add("planned", "/srv/x")).unwrap_err(),
            "グループ名「planned」は使えません"
        );

        // Operations on other groups must not drop existing empty groups.
        create_group(&dir, "one", Some("green"), vec![project(None, "/w/a")]).unwrap();
        create_group(&dir, "two", Some("red"), vec![project(None, "/w/a")]).unwrap();
        fn names(gs: &[ProjectGroup]) -> Vec<&str> {
            gs.iter().map(|g| g.name.as_str()).collect()
        }
        assert_eq!(
            names(&groups_of(&dir).unwrap()),
            ["planned", "ideas", "two"]
        );

        run(&dir, HERE, &set("three", &["/w/a"], Some("purple"))).unwrap();
        assert_eq!(
            names(&groups_of(&dir).unwrap()),
            ["planned", "ideas", "three"]
        );

        run(&dir, HERE, &add("four", "/w/a")).unwrap();
        assert_eq!(
            names(&groups_of(&dir).unwrap()),
            ["planned", "ideas", "four"]
        );

        remove_project_from_group(&dir, "four", project(None, "/w/a")).unwrap();
        assert_eq!(names(&groups_of(&dir).unwrap()), ["planned", "ideas"]);

        run(&dir, HERE, &add("temp", "/w/b")).unwrap();
        run(&dir, HERE, &remove("temp", Some("/w/b"))).unwrap();
        assert_eq!(names(&groups_of(&dir).unwrap()), ["planned", "ideas"]);

        // Add a project to an empty group.
        let (groups, changed) =
            add_project_to_group(&dir, "planned", project(None, "/w/p")).unwrap();
        assert!(changed);
        assert_eq!(
            groups,
            vec![
                group("planned", "orange", vec![project(None, "/w/p")]),
                group("ideas", "teal", vec![]),
            ]
        );

        // Delete an empty group while keeping other groups.
        let left = delete_group(&dir, "ideas").unwrap();
        assert_eq!(
            left,
            vec![group("planned", "orange", vec![project(None, "/w/p")])]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ui_add_and_remove_project_move_and_prune_empty_groups() {
        let dir = temp_dir("ui-add-remove");
        create_group(&dir, "one", Some("blue"), vec![project(None, "/w/a")]).unwrap();
        create_group(&dir, "two", Some("purple"), vec![project(None, "/w/b")]).unwrap();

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

        let (_, changed) = add_project_to_group(&dir, "one", project(None, "/w/b")).unwrap();
        assert!(!changed);

        assert_eq!(
            add_project_to_group(&dir, "none", project(None, "/w/c")).unwrap_err(),
            "グループ「none」はありません"
        );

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

    fn located(environment: Option<&str>, name: &str, paths: &[&str]) -> Located {
        located_in(environment, name, paths[0], paths)
    }

    fn located_in(
        environment: Option<&str>,
        name: &str,
        worktree: &str,
        paths: &[&str],
    ) -> Located {
        Located {
            environment: environment.map(str::to_owned),
            name: name.to_owned(),
            paths: paths.iter().map(|p| (*p).to_owned()).collect(),
            worktree: worktree.to_owned(),
        }
    }

    fn app() -> Located {
        located(None, "app", &["/w/app", "/w/app-feat"])
    }

    fn lib() -> Located {
        located(None, "lib", &["/w/lib"])
    }

    fn joined(
        groups: &mut Vec<ProjectGroup>,
        leader: Option<&Located>,
        target: &Located,
        name: Option<&str>,
    ) -> Result<Option<String>, String> {
        join_in(groups, HERE, leader, target, name)
    }

    #[test]
    fn a_project_started_without_a_group_joins_the_group_of_the_leader() {
        let mut groups = vec![group("dev", "blue", vec![project(None, "/w/app")])];
        assert_eq!(
            joined(&mut groups, Some(&app()), &lib(), None),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            groups,
            vec![group(
                "dev",
                "blue",
                vec![project(None, "/w/app"), project(None, "/w/lib")]
            )]
        );
    }

    #[test]
    fn a_project_of_another_group_moves_to_the_leaders_and_the_group_it_leaves_empty_is_dissolved_but_a_worktree_another_group_names_stays(
    ) {
        let mut groups = vec![
            group("dev", "blue", vec![project(None, "/w/app")]),
            group("solo", "green", vec![project(None, "/w/lib")]),
            group(
                "many",
                "red",
                vec![project(None, "/w/web"), project(None, "/w/lib-x")],
            ),
        ];
        let target = located(None, "lib", &["/w/lib", "/w/lib-x"]);
        assert_eq!(
            joined(&mut groups, Some(&app()), &target, None),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            groups,
            vec![
                group(
                    "dev",
                    "blue",
                    vec![project(None, "/w/app"), project(None, "/w/lib")]
                ),
                group(
                    "many",
                    "red",
                    vec![project(None, "/w/web"), project(None, "/w/lib-x")]
                ),
            ]
        );
    }

    #[test]
    fn a_leader_in_no_group_gets_one_named_after_it_with_a_number_when_the_name_is_taken() {
        let mut groups = vec![group("app", "blue", vec![project(None, "/w/other")])];
        assert_eq!(
            joined(&mut groups, Some(&app()), &lib(), None),
            Ok(Some("app 2".to_owned()))
        );
        assert_eq!(
            groups[1],
            group(
                "app 2",
                "purple",
                vec![project(None, "/w/app"), project(None, "/w/lib")]
            )
        );
        assert_eq!(groups.len(), 2);
    }

    #[test]
    fn nothing_changes_for_the_leader_itself_for_a_leader_that_is_not_known_or_for_a_project_already_in_the_group(
    ) {
        let mut groups = vec![group("dev", "blue", vec![project(None, "/w/app")])];
        let before = groups.clone();
        assert_eq!(joined(&mut groups, Some(&app()), &app(), None), Ok(None));
        // Two worktrees that no group names are in the place of the main one, so the leader is the target.
        assert_eq!(
            joined(
                &mut groups,
                Some(&located_in(
                    None,
                    "app",
                    "/w/app-feat",
                    &["/w/app", "/w/app-feat"]
                )),
                &app(),
                None
            ),
            Ok(None)
        );
        assert_eq!(joined(&mut groups, None, &lib(), None), Ok(None));
        assert_eq!(groups, before);
        groups[0].projects.push(project(None, "/w/lib"));
        let before = groups.clone();
        assert_eq!(
            joined(&mut groups, Some(&app()), &lib(), None),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(groups, before);
    }

    #[test]
    fn only_the_path_that_holds_the_target_leaves_the_other_groups_and_the_group_is_joined_once() {
        let mut groups = vec![
            group(
                "dev",
                "blue",
                vec![project(None, "/w/app"), project(None, "/w/lib-x")],
            ),
            group(
                "old",
                "red",
                vec![project(None, "/w/lib"), project(None, "/w/z")],
            ),
        ];
        let target = located(None, "lib", &["/w/lib", "/w/lib-x"]);
        assert_eq!(
            joined(&mut groups, None, &target, Some(" dev ")),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            groups,
            vec![
                group(
                    "dev",
                    "blue",
                    vec![
                        project(None, "/w/app"),
                        project(None, "/w/lib-x"),
                        project(None, "/w/lib")
                    ]
                ),
                group("old", "red", vec![project(None, "/w/z")]),
            ]
        );
        let before = groups.clone();
        assert_eq!(
            joined(&mut groups, None, &target, Some("dev")),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(groups, before);
    }

    fn app_feat_leader() -> Located {
        located_in(None, "app", "/w/app-feat", &["/w/app", "/w/app-feat"])
    }

    #[test]
    fn the_leader_in_a_worktree_a_group_names_brings_the_target_to_that_group_and_not_to_the_main_ones(
    ) {
        // The group of the main worktree is written first in the file.
        let mut groups = vec![
            group("main", "blue", vec![project(None, "/w/app")]),
            group("feat", "green", vec![project(None, "/w/app-feat")]),
        ];
        assert_eq!(
            joined(&mut groups, Some(&app_feat_leader()), &lib(), None),
            Ok(Some("feat".to_owned()))
        );
        assert_eq!(
            groups,
            vec![
                group("main", "blue", vec![project(None, "/w/app")]),
                group(
                    "feat",
                    "green",
                    vec![project(None, "/w/app-feat"), project(None, "/w/lib")]
                ),
            ]
        );
        // A worktree that no group names is in the group of the main worktree.
        let mut groups = vec![
            group("other", "red", vec![project(None, "/w/z")]),
            group("main", "blue", vec![project(None, "/w/app")]),
        ];
        assert_eq!(
            joined(&mut groups, Some(&app_feat_leader()), &lib(), None),
            Ok(Some("main".to_owned()))
        );
        // A leader in a worktree of its own that no group holds and with no group on the main one gets a group named after the project.
        let mut groups = vec![group("other", "red", vec![project(None, "/w/z")])];
        assert_eq!(
            joined(&mut groups, Some(&app_feat_leader()), &lib(), None),
            Ok(Some("app".to_owned()))
        );
        assert_eq!(
            groups[1].projects,
            vec![project(None, "/w/app"), project(None, "/w/lib")]
        );
    }

    #[test]
    fn a_target_with_a_group_of_its_own_worktree_keeps_it_unless_that_worktree_is_the_target() {
        let groups = vec![
            group("dev", "blue", vec![project(None, "/w/app")]),
            group("libx", "green", vec![project(None, "/w/lib-x")]),
        ];
        // The main worktree of the target moves, and the group of another worktree stays as it is.
        let mut now = groups.clone();
        assert_eq!(
            joined(&mut now, Some(&app()), &lib(), None),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            now,
            vec![
                group(
                    "dev",
                    "blue",
                    vec![project(None, "/w/app"), project(None, "/w/lib")]
                ),
                group("libx", "green", vec![project(None, "/w/lib-x")]),
            ]
        );
        // A worktree that a group names moves alone, and the group it leaves empty is dissolved.
        let mut now = groups.clone();
        let lib_x = located_in(None, "lib", "/w/lib-x", &["/w/lib", "/w/lib-x"]);
        assert_eq!(
            joined(&mut now, Some(&app()), &lib_x, None),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            now,
            vec![group(
                "dev",
                "blue",
                vec![project(None, "/w/app"), project(None, "/w/lib-x")]
            )]
        );
        // A worktree that no group names takes the main path, which a group of the main worktree leaves.
        let mut now = vec![
            group(
                "old",
                "red",
                vec![project(None, "/w/lib"), project(None, "/w/z")],
            ),
            group("dev", "blue", vec![project(None, "/w/app")]),
        ];
        let unnamed = located_in(None, "lib", "/w/lib-y", &["/w/lib", "/w/lib-x", "/w/lib-y"]);
        assert_eq!(
            joined(&mut now, None, &unnamed, Some("dev")),
            Ok(Some("dev".to_owned()))
        );
        assert_eq!(
            now,
            vec![
                group("old", "red", vec![project(None, "/w/z")]),
                group(
                    "dev",
                    "blue",
                    vec![project(None, "/w/app"), project(None, "/w/lib")]
                ),
            ]
        );
    }

    #[test]
    fn a_named_group_that_is_not_there_is_made_with_the_main_path_and_a_bad_name_is_refused() {
        let mut groups = vec![group("dev", "blue", vec![project(None, "/w/other")])];
        assert_eq!(
            joined(&mut groups, None, &app(), Some("new")),
            Ok(Some("new".to_owned()))
        );
        assert_eq!(
            groups[1],
            group("new", "purple", vec![project(None, "/w/app")])
        );
        let before = groups.clone();
        for bad in ["", "  ", "a\nb"] {
            assert!(
                joined(&mut groups, None, &app(), Some(bad)).is_err(),
                "{bad:?}"
            );
        }
        assert_eq!(groups, before);
    }

    #[test]
    fn a_full_list_or_a_full_group_refuses_and_changes_nothing() {
        let mut full: Vec<ProjectGroup> = (0..MAX_GROUPS)
            .map(|n| {
                group(
                    &format!("g{n}"),
                    "blue",
                    vec![project(None, &format!("/w/p{n}"))],
                )
            })
            .collect();
        let before = full.clone();
        assert!(joined(&mut full, None, &app(), Some("new")).is_err());
        assert!(joined(&mut full, Some(&app()), &lib(), None).is_err());
        assert_eq!(full, before);
        let crowd = (0..MAX_PROJECTS)
            .map(|n| project(None, &format!("/w/c{n}")))
            .collect();
        let mut groups = vec![group("crowd", "red", crowd)];
        let before = groups.clone();
        assert!(joined(&mut groups, None, &app(), Some("crowd")).is_err());
        assert_eq!(groups, before);
    }

    #[test]
    fn a_pc_joins_only_a_group_it_sees_and_only_with_a_project_of_its_own_place() {
        let theirs = group("secret", "red", vec![project(Some("other"), "/srv/x")]);
        let mine = group("mine", "blue", vec![project(Some("pc"), "/srv/a")]);
        let mut groups = vec![theirs.clone(), mine];
        let target = located(Some("pc"), "b", &["/srv/b"]);
        assert_eq!(
            join_in(&mut groups, Caller::Pc("pc"), None, &target, Some("secret")),
            Err("グループ名「secret」は使えません".to_owned())
        );
        assert_eq!(groups[0], theirs);
        assert_eq!(
            join_in(&mut groups, Caller::Pc("pc"), None, &target, Some("mine")),
            Ok(Some("mine".to_owned()))
        );
        assert_eq!(
            groups[1].projects,
            vec![project(Some("pc"), "/srv/a"), project(Some("pc"), "/srv/b")]
        );
        let elsewhere = located(Some("other"), "c", &["/srv/c"]);
        assert!(join_in(
            &mut groups,
            Caller::Pc("pc"),
            None,
            &elsewhere,
            Some("mine")
        )
        .is_err());
        assert!(join_in(&mut groups, Caller::Pc("pc"), None, &app(), Some("mine")).is_err());
    }

    #[test]
    fn join_writes_the_file_once_and_tells_whether_a_group_changed() {
        let dir = temp_dir("join");
        create_group(&dir, "dev", Some("blue"), vec![project(None, "/w/app")]).unwrap();
        let (name, changed) = join(&dir, HERE, Some(&app()), &lib(), None).unwrap();
        assert_eq!((name.as_deref(), changed), (Some("dev"), true));
        let (name, changed) = join(&dir, HERE, Some(&app()), &lib(), None).unwrap();
        assert_eq!((name.as_deref(), changed), (Some("dev"), false));
        assert_eq!(
            list(&dir, HERE),
            vec![group(
                "dev",
                "blue",
                vec![project(None, "/w/app"), project(None, "/w/lib")]
            )]
        );
        assert_eq!(usable_name(&dir, HERE, " dev "), Ok("dev".to_owned()));
        assert!(usable_name(&dir, HERE, "").is_err());
        assert!(usable_name(&dir, Caller::Pc("pc"), "dev").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
