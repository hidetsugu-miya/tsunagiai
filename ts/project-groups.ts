import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { ProjectGroup } from "./bindings/ProjectGroup";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";
import { onScreenChanged } from "./screen-bridge.js";

// Must match `COLORS` of `project_groups.rs`.
export const GROUP_COLORS = [
  ["blue", "青"],
  ["purple", "紫"],
  ["green", "緑"],
  ["orange", "橙"],
  ["red", "赤"],
  ["teal", "青緑"],
] as const;
export type GroupColor = (typeof GROUP_COLORS)[number][0];

// A file edited by hand may hold another color: it is drawn blue.
export const groupColorOf = (color: string): GroupColor => GROUP_COLORS.find(([name]) => name === color)?.[0] ?? GROUP_COLORS[0][0];

export interface GroupOf {
  name: string;
  color: GroupColor;
  path: string;
}

let groups: ProjectGroup[] = [];
// Raised at each change, so that `groupMap` keeps its last answer for the same worktrees and version, and a read that was on its way before a save does not overwrite the saved groups.
let version = 0;
let memo: { worktrees: readonly OrcaWorktree[]; version: number; map: Map<string, GroupOf> } | null = null;
const listeners: (() => void)[] = [];

export function onProjectGroupsChange(listener: () => void) {
  listeners.push(listener);
}

function applyGroups(next: ProjectGroup[]) {
  if (JSON.stringify(next) === JSON.stringify(groups)) return;
  groups = next;
  version++;
  for (const listener of listeners) listener();
}

// Must match `auto_color` of `project_groups.rs`.
export function nextGroupColor(): GroupColor {
  const free = GROUP_COLORS.find(([c]) => groups.every((g) => g.color !== c));
  return free ? free[0] : GROUP_COLORS[groups.length % GROUP_COLORS.length][0];
}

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

export async function updateProjectGroup(name: string, newName: string, color: string) {
  const saved = await invoke("project_group_update", { name, newName, color });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function deleteProjectGroup(name: string) {
  const saved = await invoke("project_group_delete", { name });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function createProjectGroup(name: string, color: string | null, projects: GroupProject[]) {
  const saved = await invoke("project_group_create", { name, color, projects });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function addProjectToGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_add_project", { name, project });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function removeProjectFromGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_remove_project", { name, project });
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export function initProjectGroups() {
  onScreenChanged("project-groups", () => void loadProjectGroups());
  void loadProjectGroups();
}

export const projectGroups = (): readonly ProjectGroup[] => groups.map((g) => ({ ...g, projects: g.projects.map((p) => ({ ...p })) }));

export const projectGroupNames = () => groups.map((g) => g.name);

export const groupKey = (environment: string | null, project: string) => `${environment ?? ""}\n${project}`;

// A project that two groups reach through two of its worktrees is in the first.
export function groupMap(worktrees: readonly OrcaWorktree[]): Map<string, GroupOf> {
  if (memo !== null && memo.worktrees === worktrees && memo.version === version) return memo.map;
  const map = findGroups(worktrees);
  memo = { worktrees, version, map };
  return map;
}

function findGroups(worktrees: readonly OrcaWorktree[]): Map<string, GroupOf> {
  const byPath = new Map<string, GroupOf>();
  for (const g of groups) {
    const color = groupColorOf(g.color);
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
