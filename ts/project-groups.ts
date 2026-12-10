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
let groupsLoaded = false;
// Raised at each change, so that `indexOf` keeps its last answer for the same worktrees and version, and a read that was on its way before a save does not overwrite the saved groups.
let version = 0;
let memo: { worktrees: readonly OrcaWorktree[]; version: number; index: GroupIndex } | null = null;
const listeners: (() => void)[] = [];

export function onProjectGroupsChange(listener: () => void) {
  listeners.push(listener);
}

function applyGroups(next: ProjectGroup[]): boolean {
  if (JSON.stringify(next) === JSON.stringify(groups)) return false;
  groups = next;
  version++;
  for (const listener of listeners) listener();
  return true;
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
  const firstLoad = !groupsLoaded;
  groupsLoaded = true;
  if (!applyGroups(read) && firstLoad) {
    for (const listener of listeners) listener();
  }
}

export async function updateProjectGroup(name: string, newName: string, color: string) {
  const saved = await invoke("project_group_update", { name, newName, color });
  groupsLoaded = true;
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function deleteProjectGroup(name: string) {
  const saved = await invoke("project_group_delete", { name });
  groupsLoaded = true;
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function createProjectGroup(name: string, color: string | null, projects: GroupProject[]) {
  const saved = await invoke("project_group_create", { name, color, projects });
  groupsLoaded = true;
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function addProjectToGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_add_project", { name, project });
  groupsLoaded = true;
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export async function removeProjectFromGroup(name: string, project: GroupProject) {
  const saved = await invoke("project_group_remove_project", { name, project });
  groupsLoaded = true;
  version++;
  groups = saved;
  for (const listener of listeners) listener();
}

export function initProjectGroups() {
  onScreenChanged("project-groups", () => void loadProjectGroups());
  void loadProjectGroups();
}

export const projectGroupsLoaded = () => groupsLoaded;

export const projectGroups = (): readonly ProjectGroup[] => groups.map((g) => ({ ...g, projects: g.projects.map((p) => ({ ...p })) }));

export const projectGroupNames = () => groups.map((g) => g.name);

export const groupKey = (environment: string | null, project: string) => `${environment ?? ""}\n${project}`;

interface GroupIndex {
  byPath: Map<string, GroupOf>;
  mainOf: Map<string, string>;
  byProject: Map<string, GroupOf[]>;
}

const pathKey = (environment: string | null, path: string) => `${environment ?? ""}\n${path}`;

function indexOf(worktrees: readonly OrcaWorktree[]): GroupIndex {
  if (memo !== null && memo.worktrees === worktrees && memo.version === version) return memo.index;
  const byPath = new Map<string, GroupOf>();
  for (const g of groups) {
    const color = groupColorOf(g.color);
    for (const p of g.projects) {
      const key = pathKey(p.environment, p.path);
      if (!byPath.has(key)) byPath.set(key, { name: g.name, color, path: p.path });
    }
  }
  // A project with no main worktree in the list takes its first one for the main.
  const mainOf = new Map<string, string>();
  for (const w of worktrees) if (w.projectKey !== "" && w.isMain && !mainOf.has(groupKey(w.environment ?? null, w.projectKey))) mainOf.set(groupKey(w.environment ?? null, w.projectKey), w.path);
  for (const w of worktrees) if (w.projectKey !== "" && !mainOf.has(groupKey(w.environment ?? null, w.projectKey))) mainOf.set(groupKey(w.environment ?? null, w.projectKey), w.path);
  const index: GroupIndex = { byPath, mainOf, byProject: new Map() };
  // The main worktree's group comes first.
  const ordered = [...worktrees.filter((w) => w.isMain), ...worktrees.filter((w) => !w.isMain)];
  for (const w of ordered) {
    if (w.projectKey === "") continue;
    const of = groupAt(index, w.environment ?? null, w.projectKey, w.path);
    if (of === null) continue;
    const key = groupKey(w.environment ?? null, w.projectKey);
    const list = index.byProject.get(key) ?? index.byProject.set(key, []).get(key)!;
    if (!list.some((g) => g.name === of.name)) list.push(of);
  }
  memo = { worktrees, version, index };
  return index;
}

function groupAt(index: GroupIndex, environment: string | null, project: string, path: string | null): GroupOf | null {
  const named = path === null ? undefined : index.byPath.get(pathKey(environment, path));
  if (named !== undefined) return named;
  const main = index.mainOf.get(groupKey(environment, project));
  return main === undefined ? null : (index.byPath.get(pathKey(environment, main)) ?? null);
}

// A worktree is in the group that names its path, else in the group of its project's main worktree, else in none (A-58). `path` null is the main worktree.
export const worktreeGroup = (worktrees: readonly OrcaWorktree[], environment: string | null, project: string, path: string | null): GroupOf | null => groupAt(indexOf(worktrees), environment, project, path);

// Every group that a worktree of a project is in, the main worktree's first.
export const groupsOfProject = (worktrees: readonly OrcaWorktree[], environment: string | null, project: string): readonly GroupOf[] => indexOf(worktrees).byProject.get(groupKey(environment, project)) ?? [];
