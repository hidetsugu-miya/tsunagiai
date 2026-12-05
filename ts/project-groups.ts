// The groups of the projects (A-58): projects that work together (a workflow across several repositories), which the development screen shows as one: the group tabs of the upper row (orca-project-tabs.ts), the rows of the list of projects and the cards of the list of the work (orca.ts).
// Both Claude Code (through tsunagiai-mcp) and the screen UI (rename, recolor, create, add/remove projects) change `project-groups.json` (`project_groups.rs`), and Rust tells the screen whenever they change (`screen-bridge-changed`, "project-groups").
// A group names its projects by their place and the path of a worktree or of the repository, and the screen's projects are told by their key: `groupMap` finds the project that has a worktree at each path. A path that no worktree has shows nothing.
import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { ProjectGroup } from "./bindings/ProjectGroup";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";
import { onScreenChanged } from "./screen-bridge.js";

// The six colors that Rust takes (`COLORS` of `project_groups.rs`), with the Japanese label read out for each.
export const GROUP_COLORS = [
  ["blue", "青"],
  ["purple", "紫"],
  ["green", "緑"],
  ["orange", "橙"],
  ["red", "赤"],
  ["teal", "青緑"],
] as const;
export type GroupColor = (typeof GROUP_COLORS)[number][0];

// A color that is not one of the six (a file edited by hand) is drawn blue.
const colorOf = (color: string): GroupColor => GROUP_COLORS.find(([name]) => name === color)?.[0] ?? GROUP_COLORS[0][0];

// What a project of a group shows: the group's name, color, and the registered path that matched a worktree of the project.
export interface GroupOf {
  name: string;
  color: GroupColor;
  path: string;
}

// All the groups, as the last read or save answered, and a change of them is told to `listeners`.
let groups: ProjectGroup[] = [];
// Raised at each change, so that `groupMap` keeps its last answer for the same worktrees and version, and a read that was on its way before a save does not overwrite the saved groups.
let version = 0;
let memo: { worktrees: readonly OrcaWorktree[]; version: number; map: Map<string, GroupOf> } | null = null;
const listeners: (() => void)[] = [];

// Calls `listener` after the groups changed: the first read, a save, and a read that Rust asked for.
export function onProjectGroupsChange(listener: () => void) {
  listeners.push(listener);
}

function applyGroups(next: ProjectGroup[]) {
  if (JSON.stringify(next) === JSON.stringify(groups)) return;
  groups = next;
  version++;
  for (const listener of listeners) listener();
}

// The first color that no group has, else the colors in turn (matching `auto_color` of `project_groups.rs`).
export function nextGroupColor(): GroupColor {
  const free = GROUP_COLORS.find(([c]) => groups.every((g) => g.color !== c));
  return free ? free[0] : GROUP_COLORS[groups.length % GROUP_COLORS.length][0];
}

// Reads the groups. A file that cannot be read is written to the log and the groups stay as they were.
export async function loadProjectGroups() {
  const at = version;
  let read: ProjectGroup[];
  try {
    read = await invoke("project_groups");
  } catch (e) {
    logError("orca", e);
    return;
  }
  if (at !== version) return;
  applyGroups(read);
}

// Renames an existing group and/or updates its color.
export async function updateProjectGroup(name: string, newName: string, color: string) {
  const saved = await invoke("project_group_update", { name, newName, color });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

// Dissolves an existing group (its projects stay open as they are, in no group).
export async function deleteProjectGroup(name: string) {
  const saved = await invoke("project_group_delete", { name });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

// Creates a new persistent group with `projects`.
export async function createProjectGroup(name: string, color: string | null, projects: GroupProject[]) {
  const saved = await invoke("project_group_create", { name, color, projects });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

// Adds a project to an existing group (moving it from any other group).
export async function addProjectToGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_add_project", { name, project });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

// Removes a project from an existing group (dropping the group when empty).
export async function removeProjectFromGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_remove_project", { name, project });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

// Reads the groups once now and again whenever Rust says they changed.
export function initProjectGroups() {
  onScreenChanged("project-groups", () => void loadProjectGroups());
  void loadProjectGroups();
}

// The key of a project in `groupMap`.
export const groupKey = (environment: string | null, project: string) => `${environment ?? ""}\n${project}`;

// The group of each project (by `groupKey`): the project that has a worktree at the path of a project of the group. A project with none is in no group; a project that two groups reach through two of its worktrees is in the first.
export function groupMap(worktrees: readonly OrcaWorktree[]): Map<string, GroupOf> {
  if (memo !== null && memo.worktrees === worktrees && memo.version === version) return memo.map;
  const map = findGroups(worktrees);
  memo = { worktrees, version, map };
  return map;
}

function findGroups(worktrees: readonly OrcaWorktree[]): Map<string, GroupOf> {
  const byPath = new Map<string, GroupOf>();
  for (const g of groups) {
    const color = colorOf(g.color);
    for (const p of g.projects) {
      const key = `${p.environment ?? ""}\n${p.path}`;
      if (!byPath.has(key)) byPath.set(key, { name: g.name, color, path: p.path });
    }
  }
  const found = new Map<string, GroupOf>();
  if (byPath.size === 0) return found;
  for (const w of worktrees) {
    if (w.projectKey === "") continue;
    const key = groupKey(w.environment ?? null, w.projectKey);
    if (found.has(key)) continue;
    const of = byPath.get(`${w.environment ?? ""}\n${w.path}`);
    if (of !== undefined) found.set(key, of);
  }
  return found;
}
