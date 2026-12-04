// The groups of the projects (A-58): projects that work together (a workflow across several repositories), which the development screen shows as one: the tabs of the upper row (orca-project-tabs.ts), the rows of the list of projects and the cards of the list of the work (orca.ts).
// Claude Code makes the groups through tsunagiai-mcp (`project_group_set` and the others) and `project-groups.json` keeps them (`project_groups.rs`); this module only reads them, at the start of the screen and whenever Rust tells that they changed (`screen-bridge-changed`, "project-groups"). Nothing here edits a group.
// A group names its projects by their place and the path of a worktree or of the repository, and the screen's projects are told by their key: `groupMap` finds the project that has a worktree at each path. A path that no worktree has shows nothing.
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { ProjectGroup } from "./bindings/ProjectGroup";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";
import { onScreenChanged } from "./screen-bridge.js";

// The six colors that Rust takes (`COLORS` of `project_groups.rs`). A color that is none of them (a file edited by hand) is drawn blue.
const COLORS = ["blue", "purple", "green", "orange", "red", "teal"];
const colorOf = (color: string) => (COLORS.includes(color) ? color : COLORS[0]);

// What a project of a group shows: the group's name and color.
export interface GroupOf {
  name: string;
  color: string;
}

// All the groups, as the last read answered, and a change of them is told to `listeners`.
let groups: ProjectGroup[] = [];
// Raised at each change, and `groupMap` keeps its last answer for the same worktrees and version, as the list draws it often.
let version = 0;
let memo: { worktrees: readonly OrcaWorktree[]; version: number; map: Map<string, GroupOf> } | null = null;
const listeners: (() => void)[] = [];

// Calls `listener` after the groups changed: the first read, and a read that Rust asked for.
export function onProjectGroupsChange(listener: () => void) {
  listeners.push(listener);
}

// Reads the groups. A file that cannot be read is written to the log and the groups stay as they were.
export async function loadProjectGroups() {
  let read: ProjectGroup[];
  try {
    read = await invoke("project_groups");
  } catch (e) {
    logError("orca", e);
    return;
  }
  if (JSON.stringify(read) === JSON.stringify(groups)) return;
  groups = read;
  version++;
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
    const of: GroupOf = { name: g.name, color: colorOf(g.color) };
    for (const p of g.projects) {
      const key = `${p.environment ?? ""}\n${p.path}`;
      if (!byPath.has(key)) byPath.set(key, of);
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
