import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaOverview } from "./bindings/OrcaOverview";
import type { OrcaProject } from "./bindings/OrcaProject";
import type { OrcaProjectRef } from "./bindings/OrcaProjectRef";
import type { OrcaRow } from "./bindings/OrcaRow";
import type { OrcaStatus } from "./bindings/OrcaStatus";
import type { OrcaTerminal } from "./bindings/OrcaTerminal";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import type { PopoutTab } from "./bindings/PopoutTab";
import { $, tag } from "./dom.js";
import { CLOSE_SVG, COLUMNS_SVG, ROWS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";
import { closeDatabaseTab, databaseTabsOf, openQuery, openTable, showDatabaseTabs } from "./orca-database-tabs.js";
import { closeDefinition, type DefinitionOpen, type DefinitionQuery, definitionsOf, openDefinition, showDefinitions } from "./orca-definition.js";
import { closeDiff, type DiffCommit, diffsOf, openDiff, showDiffs } from "./orca-diff.js";
import { closeFile, dirtyIds, discardFiles, filesOf, goTo, nameOf, openFile, saveFile, showEditors } from "./orca-editor.js";
import { type FilesContext, type FilesProjectOption, projectOptionId } from "./orca-files.js";
import { closeJiraTab, jiraTabsOf, jiraTitleOf, openJiraTab, openNewJiraTab, showJiraTabs } from "./orca-jira-tab.js";
import { createPaneTree, type PaneModel, type PaneTreeInstance, type TreeModel } from "./orca-pane-tree.js";
import { applyLocal, findTab, focusedTab, layoutOf, needsSync, type PaneTabs, panesOf, syncPanes } from "./orca-panes.js";
import { openScratchpad } from "./orca-scratchpad.js";
import { initStartMenu, openStartMenu, readAgents, type StartKind, type StartMenuHost } from "./orca-start-menu.js";
import { databaseIcon, definitionIcon, diffIcon, fileIcon, lockIcon, STATUS_LABELS, statusIcon, ticketIcon, todoIcon } from "./orca-status.js";
import { hideTerminals, type Placement, showTerminals } from "./orca-terminal.js";
import { closeTodoTab, openTodoTab, showTodoTabs, todoTabsOf, todoTitleOf } from "./orca-todo.js";

const OWNER = "orca-popout";

export interface GroupWindowHost {
  fail: (e: unknown) => void;
  syncRightPane: () => void;
}

interface WorkTab {
  id: string;
  kind: "claude" | "plain" | "file" | "diff" | "definition" | "database" | "jira" | "todo";
  status: OrcaStatus;
  label: string;
  title: string;
  handle: string | null;
  ended?: boolean;
  path: string;
  where: string;
  environment: string | null;
  projectKey: string;
  projectName: string;
  name?: string;
  outside?: boolean;
}

const isDocument = (t: WorkTab) => t.kind !== "claude" && t.kind !== "plain";
const placeOf = (item: { environment?: string | null }) => item.environment ?? null;
const worktreeLabel = (w: { repo: string; branch: string }) => `${w.repo} ・ ${w.branch}`;

let groupTab: (PopoutTab & { content: { kind: "group" } }) | null = null;
let host: GroupWindowHost = { fail: () => {}, syncRightPane: () => {} };
let tree: PaneTreeInstance | null = null;
let hosts = new Map<string, HTMLElement>();
let rows: OrcaRow[] = [];
let worktrees: OrcaWorktree[] = [];
let projects: OrcaProject[] = [];
let terminals: OrcaTerminal[] = [];
let loadSeq = 0;
let loading = false;
let loaded = false;
let busy = false;
// So that a start whose reply comes after another selection leaves the selection as it is.
let selectSeq = 0;
interface Follow {
  until: number;
  locks: boolean;
  matches: (t: WorkTab) => boolean;
}
let follow: Follow | null = null;
const START_WAIT_MS = 30_000;
// So that the card of a failure is shown once for each place.
const failedPlaces = new Set<string | null>();
const seen = new Map<string, number>();

function ensureTree(): PaneTreeInstance {
  if (tree !== null) return tree;
  tree = createPaneTree($("popout-group-panes"), {
    plus: (anchor, pane) => {
      focusPane(pane);
      void openStartMenu(anchor);
    },
    focus: (pane) => focusPane(pane),
    move: (tab, pane, edge) => runPaneOp({ kind: "move", tab, pane, edge }),
    reorder: (tab, pane, before) => {
      const op: PaneOp = { kind: "reorder", pane, tab, before };
      if (groupTab !== null) applyLocal(groupTab.environment, groupTab.project, op);
      runPaneOp(op);
      draw();
    },
    resize: (before, after, share) => {
      const op: PaneOp = { kind: "resize", before, after, share };
      if (groupTab !== null) applyLocal(groupTab.environment, groupTab.project, op);
      runPaneOp(op);
    },
    menu: (anchor, tab, pane) => {
      focusPane(pane);
      openTabMenu(anchor, tab, pane);
    },
  });
  return tree;
}

function keyOfTab(t: WorkTab): string {
  return t.handle !== null ? `h:${t.environment ?? ""}:${t.handle}` : `id:${t.environment ?? ""}:${t.id}`;
}

function trackSeen(tabs: WorkTab[]) {
  for (const t of tabs) {
    const k = keyOfTab(t);
    if (!seen.has(k)) seen.set(k, seen.size);
  }
}

function projectNameOf(ref: OrcaProjectRef): string {
  return projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment)?.name ?? ref.projectKey;
}

function mainWorktreeOf(ref: OrcaProjectRef): OrcaWorktree | undefined {
  return (
    worktrees.find((w) => w.projectKey === ref.projectKey && placeOf(w) === ref.environment && w.isMain) ??
    worktrees.find((w) => w.projectKey === ref.projectKey && placeOf(w) === ref.environment)
  );
}

function workTabs(): WorkTab[] {
  if (groupTab === null) return [];
  const members = groupTab.content.projects;
  const result: WorkTab[] = [];
  const byId = new Set<string>();
  const usedHandles = new Set<string>();

  for (const ref of members) {
    const pName = projectNameOf(ref);
    const mainWt = mainWorktreeOf(ref);
    const fallbackPath = mainWt?.path ?? groupTab.files?.path ?? "";
    const fallbackWhere = mainWt ? worktreeLabel(mainWt) : (groupTab.files?.label ?? pName);

    for (const r of rows) {
      if (r.projectKey !== ref.projectKey || placeOf(r) !== ref.environment || r.paneKey === null) continue;
      const isClaude = r.agent === "claude" || r.handle === null;
      const id = isClaude ? `claude:${r.paneKey}` : `orca:${r.handle}`;
      if (byId.has(id)) continue;
      byId.add(id);
      if (r.handle !== null) usedHandles.add(`${ref.environment ?? ""}:${r.handle}`);
      result.push({
        id,
        kind: isClaude ? "claude" : "plain",
        status: r.status,
        label: STATUS_LABELS[r.status] ?? "",
        title: r.line || r.repo || pName,
        handle: r.handle,
        path: r.path,
        where: worktreeLabel(r),
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
        name: r.conversation ?? undefined,
      });
    }

    for (const t of terminals) {
      if (t.projectKey !== ref.projectKey || placeOf(t) !== ref.environment) continue;
      if (usedHandles.has(`${ref.environment ?? ""}:${t.handle}`)) continue;
      const id = `orca:${t.handle}`;
      if (byId.has(id)) continue;
      byId.add(id);
      const repo = worktrees.find((w) => w.path === t.path && placeOf(w) === placeOf(t))?.repo ?? pName;
      result.push({
        id,
        kind: "plain",
        status: t.ended ? "interrupted" : "done",
        label: t.ended ? "終了" : "起動中",
        title: t.title || repo,
        handle: t.handle,
        ended: t.ended,
        path: t.path,
        where: worktreeLabel({ repo, branch: t.branch }),
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }

    for (const f of filesOf(ref.environment, ref.projectKey)) {
      if (byId.has(f.id)) continue;
      byId.add(f.id);
      result.push({
        id: f.id,
        kind: "file",
        status: "done",
        label: "",
        title: nameOf(f.relative),
        handle: null,
        path: f.path,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
        outside: f.outside,
      });
    }

    for (const d of diffsOf(ref.environment, ref.projectKey)) {
      if (byId.has(d.id)) continue;
      byId.add(d.id);
      result.push({
        id: d.id,
        kind: "diff",
        status: "done",
        label: "",
        title: nameOf(d.relative),
        handle: null,
        path: d.path,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }

    for (const q of definitionsOf(ref.environment, ref.projectKey)) {
      if (byId.has(q.id)) continue;
      byId.add(q.id);
      result.push({
        id: q.id,
        kind: "definition",
        status: "done",
        label: "",
        title: q.query.word,
        handle: null,
        path: q.query.path,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }

    for (const db of databaseTabsOf(ref.environment, ref.projectKey)) {
      if (byId.has(db.id)) continue;
      byId.add(db.id);
      result.push({
        id: db.id,
        kind: "database",
        status: "done",
        label: "",
        title: db.title,
        handle: null,
        path: fallbackPath,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }

    for (const j of jiraTabsOf(ref.environment, ref.projectKey)) {
      if (byId.has(j.id)) continue;
      byId.add(j.id);
      result.push({
        id: j.id,
        kind: "jira",
        status: "done",
        label: "",
        title: jiraTitleOf(j),
        handle: null,
        path: fallbackPath,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }

    for (const td of todoTabsOf(ref.environment, ref.projectKey)) {
      if (byId.has(td.id)) continue;
      byId.add(td.id);
      result.push({
        id: td.id,
        kind: "todo",
        status: "done",
        label: "",
        title: todoTitleOf(td),
        handle: null,
        path: fallbackPath,
        where: fallbackWhere,
        environment: ref.environment,
        projectKey: ref.projectKey,
        projectName: pName,
      });
    }
  }

  trackSeen(result);
  return result.sort((a, b) => seen.get(keyOfTab(a))! - seen.get(keyOfTab(b))!);
}

function activeTab(tabs: WorkTab[] = workTabs()): WorkTab | undefined {
  if (groupTab === null) return undefined;
  const layout = layoutOf(groupTab.environment, groupTab.project);
  const sel = focusedTab(layout);
  if (sel !== null) {
    const found = findTab(groupTab.environment, groupTab.project, tabs, sel);
    if (found !== undefined) return found;
  }
  return tabs[0];
}

function activeRef(): OrcaProjectRef | null {
  const cur = activeTab();
  if (cur !== undefined) return { environment: cur.environment, projectKey: cur.projectKey };
  return groupTab?.content.projects[0] ?? null;
}

function runPaneOp(op: PaneOp | null) {
  if (groupTab === null) return;
  const env = groupTab.environment;
  const proj = groupTab.project;
  const tabsFn = (): PaneTabs | null => {
    if (groupTab === null || groupTab.environment !== env || groupTab.project !== proj) return null;
    const now = workTabs();
    return {
      ids: now.map((t) => t.id),
      away: [],
      handles: Object.fromEntries(now.flatMap((t) => (t.handle === null ? [] : [[t.id, t.handle]]))),
    };
  };
  syncPanes(env, proj, tabsFn, op, () => draw(), host.fail);
}

function focusPane(pane: string) {
  if (groupTab === null) return;
  const layout = layoutOf(groupTab.environment, groupTab.project);
  if (layout === null || layout.focus === pane || !panesOf(layout.root).some((p) => p.id === pane)) return;
  applyLocal(groupTab.environment, groupTab.project, { kind: "focus", pane });
  runPaneOp({ kind: "focus", pane });
  draw();
}

function selectTab(id: string) {
  if (groupTab === null) return;
  selectSeq++;
  follow = null;
  applyLocal(groupTab.environment, groupTab.project, { kind: "select", tab: id });
  runPaneOp({ kind: "select", tab: id });
  draw();
}

async function closeWorkTab(t: WorkTab) {
  if (t.kind === "file") {
    if (!(await closeFile(t.id))) return;
    draw();
    return;
  }
  if (t.kind === "diff") {
    closeDiff(t.id);
    draw();
    return;
  }
  if (t.kind === "definition") {
    closeDefinition(t.id);
    draw();
    return;
  }
  if (t.kind === "database") {
    closeDatabaseTab(t.id);
    draw();
    return;
  }
  if (t.kind === "jira") {
    closeJiraTab(t.id);
    draw();
    return;
  }
  if (t.kind === "todo") {
    closeTodoTab(t.id);
    draw();
    return;
  }
  if (t.handle === null) return;
  try {
    await invoke("orca_close", { handle: t.handle, environment: t.environment });
    void loadGroup();
  } catch (e) {
    host.fail(e);
  }
}

function openTabMenu(anchor: Element, tabId: string, pane: string) {
  if (groupTab === null) return;
  const layout = layoutOf(groupTab.environment, groupTab.project);
  const p = panesOf(layout?.root ?? null).find((x) => x.id === pane);
  if (p === undefined || p.tabs.length < 2) return;
  const item = (label: string, icon: string, pick: () => unknown): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick });
  openMenu(anchor, [
    item("右に分割", COLUMNS_SVG, () => runPaneOp({ kind: "move", tab: tabId, pane, edge: "right" })),
    item("下に分割", ROWS_SVG, () => runPaneOp({ kind: "move", tab: tabId, pane, edge: "bottom" })),
  ]);
}

const waiting = () => follow?.locks === true;
const plusOff = () => busy || waiting() || !loaded;

const isMember = (key: string, environment: string | null) => groupTab?.content.projects.some((p) => p.projectKey === key && p.environment === environment) ?? false;

// Joins the project of `worktree` to the group of the window, as the Orca screen does for a launch outside its group. A single project's window makes a group named after its project of the two (#2069).
// The window learns the new member only when the Orca screen gives it the tab again.
async function joinGroup(worktree: OrcaWorktree): Promise<boolean> {
  if (groupTab === null) return false;
  const environment = placeOf(worktree);
  if (isMember(worktree.projectKey, environment)) return true;
  const name = groupTab.content.groupName;
  const project: GroupProject = { environment, path: mainWorktreeOf({ environment, projectKey: worktree.projectKey })?.path ?? worktree.path };
  try {
    if (name !== null) {
      await invoke("project_group_add_project", { name, project });
      return true;
    }
    const current = groupTab.content.projects[0];
    const path = current === undefined ? undefined : mainWorktreeOf(current)?.path;
    if (current === undefined || path === undefined) {
      host.fail("プロジェクトのパスが見つかりません");
      return false;
    }
    await invoke("project_group_create", { name: projectNameOf(current), color: null, projects: [{ environment: current.environment, path }, project] });
    return true;
  } catch (e) {
    host.fail(e);
    return false;
  }
}

function setFollow(next: Follow) {
  follow = next;
  // The plus must not stay off when no read comes (the window is hidden): the wait ends by the clock too.
  window.setTimeout(
    () => {
      if (follow !== next) return;
      follow = null;
      draw();
    },
    Math.max(0, next.until - Date.now()),
  );
}

function claimFollow() {
  const wait = follow;
  if (wait === null) return;
  if (Date.now() > wait.until) {
    follow = null;
    draw();
    return;
  }
  const found = workTabs().find(wait.matches);
  if (found === undefined) return;
  follow = null;
  selectTab(found.id);
}

function startMatch(kind: StartKind, started: { paneKey: string | null; handle: string | null }, projectKey: string, environment: string | null) {
  return (t: WorkTab) => {
    if (t.projectKey !== projectKey || t.environment !== environment || isDocument(t)) return false;
    const byPane = started.paneKey !== null && t.id === `claude:${started.paneKey}`;
    const byHandle = started.handle !== null && t.handle === started.handle;
    if (kind === "claude") return t.kind === "claude" && (byPane || byHandle);
    if (kind === "terminal") return t.kind === "plain" && byHandle;
    return byPane || byHandle;
  };
}

async function start(kind: StartKind, worktree: OrcaWorktree, agent?: string) {
  if (groupTab === null || busy || waiting()) return;
  const seq = selectSeq;
  const { path } = worktree;
  const environment = placeOf(worktree);
  busy = true;
  follow = null;
  draw();
  try {
    const started = await (kind === "agent" ? invoke("orca_agent_launch", { path, agent: agent!, environment }) : invoke(kind === "claude" ? "orca_start" : "orca_terminal_create", { path, environment }));
    const shown = await joinGroup(worktree);
    if (shown && seq === selectSeq && (started.paneKey !== null || started.handle !== null)) {
      setFollow({ until: Date.now() + START_WAIT_MS, locks: true, matches: startMatch(kind, started, worktree.projectKey, environment) });
    }
    await loadGroup();
  } catch (e) {
    host.fail(e);
  } finally {
    busy = false;
    draw();
  }
}

// A file of a project that the window cannot show is made and not opened.
function askScratchpad(anchor: Element, worktree: OrcaWorktree, targetKey: string) {
  const environment = placeOf(worktree);
  openScratchpad(anchor, { path: worktree.path, environment }, (file) => {
    void (async () => {
      const shown = await joinGroup(worktree);
      if (!shown || groupTab === null) return;
      const id = openGroupFileAt(worktree.path, file, { environment, project: targetKey });
      if (id !== null && !isMember(targetKey, environment)) setFollow({ until: Date.now() + START_WAIT_MS, locks: false, matches: (t) => t.id === id });
    })();
  });
}

const startMenuHost: StartMenuHost = {
  places: () => (groupTab === null ? [] : [...new Set(groupTab.content.projects.map((p) => p.environment))]),
  listShown: () => groupTab !== null,
  selected: () => (groupTab !== null && loaded ? groupTab.tab : null),
  active: () => {
    const ref = activeRef();
    return ref === null ? null : { key: ref.projectKey, environment: ref.environment };
  },
  projectName: (key, environment) => projectNameOf({ projectKey: key, environment }),
  projects: () => [...projects].sort((a, b) => b.atMs - a.atMs).map((p) => ({ key: p.key, name: p.name, environment: placeOf(p), group: null, label: null })),
  worktrees: (key, environment) => (loaded ? worktrees.filter((w) => w.projectKey === key && placeOf(w) === environment) : null),
  start: (kind, worktree, agent) => void start(kind, worktree, agent),
  scratchpad: (anchor, worktree, targetKey) => askScratchpad(anchor, worktree, targetKey),
  readFailed: (place, error) => {
    if (failedPlaces.has(place)) return;
    failedPlaces.add(place);
    host.fail(error);
  },
};
initStartMenu(startMenuHost);

document.addEventListener("visibilitychange", () => {
  if (document.hidden || groupTab === null) return;
  failedPlaces.clear();
  readAgents(true);
});

function tabIcon(t: WorkTab) {
  if (t.kind === "file") return t.outside ? lockIcon() : fileIcon();
  if (t.kind === "diff") return diffIcon();
  if (t.kind === "definition") return definitionIcon();
  if (t.kind === "database") return databaseIcon();
  if (t.kind === "jira") return ticketIcon();
  if (t.kind === "todo") return todoIcon();
  return statusIcon(t.status, t.label);
}

const titleBelow = (t: WorkTab, showProject: boolean) => showProject && !isDocument(t);

function tabElement(t: WorkTab, selected: boolean, showProject: boolean, dirty: Set<string>): HTMLElement {
  const wrap = tag("div", "orca-tab");
  wrap.dataset.tab = t.id;
  const btn = tag("button", "orca-tab-btn");
  btn.type = "button";
  btn.setAttribute("role", "tab");
  btn.setAttribute("aria-selected", String(selected));
  const parts: (HTMLElement | string)[] = [tabIcon(t)];
  if (titleBelow(t, showProject)) {
    btn.title = t.title;
    if (t.name === undefined) parts.push(tag("span", "orca-tab-proj", t.projectName));
    else {
      wrap.dataset.named = "true";
      const stack = tag("span", "orca-tab-stack");
      stack.append(tag("span", "orca-tab-name", t.name), tag("span", "orca-tab-sub", t.projectName));
      parts.push(stack);
    }
  } else parts.push(tag("span", "orca-tab-title", t.title));
  if (dirty.has(t.id)) {
    const dot = tag("span", "orca-tab-dirty");
    dot.setAttribute("aria-label", "未保存");
    parts.push(dot);
  }
  btn.append(...parts);
  btn.onclick = () => selectTab(t.id);
  wrap.append(btn);
  if (isDocument(t) || t.handle !== null) {
    const close = tag("button", "icon-btn orca-tab-close");
    close.type = "button";
    close.setAttribute("aria-label", `${t.title}を閉じる`);
    close.innerHTML = CLOSE_SVG;
    close.onclick = () => void closeWorkTab(t);
    wrap.append(close);
  }
  return wrap;
}

function treeModelOf(node: PaneNode, tabs: WorkTab[], focus: string | null): TreeModel {
  if (node.kind === "split") {
    return { kind: "split", direction: node.direction, children: node.children.map((c) => treeModelOf(c, tabs, focus)), sizes: node.sizes };
  }
  const env = groupTab!.environment;
  const proj = groupTab!.project;
  const mine = node.tabs.flatMap((id) => {
    const found = findTab(env, proj, tabs, id);
    return found === undefined ? [] : [found];
  });
  const sel = findTab(env, proj, tabs, node.selected) ?? mine[0];
  const dirty = dirtyIds();
  const showProject = groupTab!.content.groupName !== null;
  const focused = node.id === focus;
  const key = JSON.stringify([
    sel?.id ?? null,
    showProject,
    mine.map((t) => [t.id, t.title, t.status, t.label, t.projectName, t.name ?? null, dirty.has(t.id)]),
  ]);
  const pane: PaneModel = {
    id: node.id,
    key,
    tabs: () => mine.map((t) => tabElement(t, t.id === sel?.id, showProject, dirty)),
    title: sel !== undefined && titleBelow(sel, showProject) ? sel.title : "",
    focused,
    empty: sel === undefined ? (loading ? "読み込み中" : "セッションがありません") : null,
    terminal: sel !== undefined && !isDocument(sel) && sel.handle !== null,
    editor: sel !== undefined && isDocument(sel),
    plusDisabled: plusOff(),
  };
  return { kind: "pane", pane };
}

function draw() {
  if (groupTab === null) return;
  const wt = ensureTree();
  const tabs = workTabs();
  const ids = tabs.map((t) => t.id);
  if (needsSync(groupTab.environment, groupTab.project, ids, [])) runPaneOp(null);
  const layout = layoutOf(groupTab.environment, groupTab.project);
  const model: TreeModel = layout?.root
    ? treeModelOf(layout.root, tabs, layout.focus)
    : {
        kind: "pane",
        pane: {
          id: "p1",
          key: JSON.stringify([tabs[0]?.id ?? null, tabs.map((t) => [t.id, t.title, t.status, t.name ?? null])]),
          tabs: () => tabs.map((t, i) => tabElement(t, i === 0, groupTab!.content.groupName !== null, dirtyIds())),
          title: tabs[0] !== undefined && titleBelow(tabs[0], groupTab!.content.groupName !== null) ? tabs[0].title : "",
          focused: true,
          empty: tabs.length === 0 ? (loading ? "読み込み中" : "セッションがありません") : null,
          terminal: tabs[0] !== undefined && !isDocument(tabs[0]) && tabs[0].handle !== null,
          editor: tabs[0] !== undefined && isDocument(tabs[0]),
          plusDisabled: plusOff(),
        },
      };
  hosts = wt.drawTree(model);

  const placements: Placement[] = [];
  const editorPlacements: { id: string; host: HTMLElement }[] = [];
  const diffPlacements: { id: string; host: HTMLElement }[] = [];
  const defPlacements: { id: string; host: HTMLElement }[] = [];
  const dbPlacements: { id: string; host: HTMLElement }[] = [];
  const jiraPlacements: { id: string; host: HTMLElement }[] = [];
  const todoPlacements: { id: string; host: HTMLElement }[] = [];
  const seenHandles = new Set<string>();

  const panes = layout?.root ? panesOf(layout.root) : tabs[0] ? [{ kind: "pane" as const, id: "p1", tabs: tabs.map((t) => t.id), selected: tabs[0].id }] : [];
  for (const p of panes) {
    const t = findTab(groupTab.environment, groupTab.project, tabs, p.selected);
    if (t === undefined) continue;
    if (!isDocument(t) && t.handle !== null) {
      const termHost = hosts.get(p.id);
      if (termHost && !seenHandles.has(t.handle)) {
        seenHandles.add(t.handle);
        placements.push({
          id: t.handle,
          source: { kind: groupTab.content.streamed.includes(t.environment) ? "stream" : "mirror", handle: t.handle, path: t.path, environment: t.environment, ended: t.ended ?? false },
          host: termHost,
        });
      }
    } else if (isDocument(t)) {
      const edHost = wt.editorHostOf(p.id);
      if (edHost) {
        if (t.kind === "file") editorPlacements.push({ id: t.id, host: edHost });
        else if (t.kind === "diff") diffPlacements.push({ id: t.id, host: edHost });
        else if (t.kind === "definition") defPlacements.push({ id: t.id, host: edHost });
        else if (t.kind === "database") dbPlacements.push({ id: t.id, host: edHost });
        else if (t.kind === "jira") jiraPlacements.push({ id: t.id, host: edHost });
        else if (t.kind === "todo") todoPlacements.push({ id: t.id, host: edHost });
      }
    }
  }

  if (placements.length === 0) hideTerminals(OWNER);
  else {
    const focused = activeTab(tabs);
    showTerminals(placements, focused?.handle ?? null, OWNER);
  }
  showEditors(editorPlacements);
  showDiffs(diffPlacements);
  showDefinitions(defPlacements);
  showDatabaseTabs(dbPlacements);
  showJiraTabs(jiraPlacements);
  showTodoTabs(todoPlacements);
  host.syncRightPane();
}

function mergeOverview(ov: OrcaOverview, into: { rows: OrcaRow[]; worktrees: OrcaWorktree[]; projects: OrcaProject[]; terminals: OrcaTerminal[] }) {
  into.rows.push(...ov.rows);
  into.worktrees.push(...ov.worktrees);
  into.projects.push(...ov.projects);
  into.terminals.push(...ov.terminals);
  if (ov.local?.state === "ready") {
    into.rows.push(...ov.local.rows);
    into.worktrees.push(...ov.local.worktrees);
    into.projects.push(...ov.local.projects);
    into.terminals.push(...ov.local.terminals);
  }
}

async function loadGroup() {
  if (groupTab === null) return;
  const seq = ++loadSeq;
  loading = true;
  const envs = [...new Set(groupTab.content.projects.map((p) => p.environment))];
  const remoteEnvs = envs.filter((e): e is string => e !== null);
  const target = remoteEnvs[0] ?? null;
  const next = { rows: [] as OrcaRow[], worktrees: [] as OrcaWorktree[], projects: [] as OrcaProject[], terminals: [] as OrcaTerminal[] };
  try {
    const primary = await invoke("orca_overview", { scope: "screen", target });
    if (seq !== loadSeq || groupTab === null) return;
    mergeOverview(primary, next);
    for (const extraEnv of remoteEnvs.slice(1)) {
      const extra = await invoke("orca_destination", { environment: extraEnv, force: false });
      if (seq !== loadSeq || groupTab === null) return;
      mergeOverview(extra, next);
    }
    rows = next.rows;
    worktrees = next.worktrees;
    projects = next.projects;
    terminals = next.terminals;
    loaded = true;
  } catch (e) {
    if (seq === loadSeq) host.fail(e);
  } finally {
    if (seq === loadSeq) {
      loading = false;
      draw();
      claimFollow();
    }
  }
}

export function showGroup(tab: PopoutTab & { content: { kind: "group" } }, callbacks: GroupWindowHost) {
  const changed = groupTab === null || groupTab.tab !== tab.tab || JSON.stringify(groupTab.content.projects) !== JSON.stringify(tab.content.projects);
  groupTab = tab;
  host = callbacks;
  ensureTree();
  draw();
  claimFollow();
  if (changed) {
    failedPlaces.clear();
    readAgents(true);
    void loadGroup();
  }
}

export function refreshGroup() {
  if (groupTab !== null) void loadGroup();
}

export function redrawGroup() {
  if (groupTab !== null) draw();
}

export function groupFilesContext(): FilesContext | null {
  if (groupTab === null) return null;
  const cur = activeTab();
  if (cur !== undefined && cur.path !== "") {
    const wt = worktrees.find((w) => w.path === cur.path && placeOf(w) === cur.environment);
    return {
      target: cur.environment,
      path: cur.path,
      label: wt ? worktreeLabel(wt) : cur.where,
      project: cur.projectKey,
      branch: wt?.gitBranch || null,
    };
  }
  const ref = activeRef();
  if (ref !== null) {
    const wt = mainWorktreeOf(ref);
    if (wt !== undefined) {
      return { target: ref.environment, path: wt.path, label: worktreeLabel(wt), project: ref.projectKey, branch: wt.gitBranch || null };
    }
  }
  if (groupTab.files === null) return null;
  return {
    target: ref?.environment ?? groupTab.environment,
    path: groupTab.files.path,
    label: groupTab.files.label,
    project: ref?.projectKey ?? groupTab.project,
    branch: groupTab.files.branch,
  };
}

export function groupActiveTabId(): string | null {
  return activeTab()?.id ?? null;
}

export function groupActivePlace(): { environment: string | null; project: string } | null {
  const ref = activeRef();
  if (ref !== null) return { environment: ref.environment, project: ref.projectKey };
  return groupTab === null ? null : { environment: groupTab.environment, project: groupTab.project };
}

function openedIn(target: string | null, project: string, path: string): Set<string> {
  return new Set(filesOf(target, project).filter((f) => !f.outside && f.path === path).map((f) => f.relative));
}

export function groupOpenFiles(): Set<string> {
  const ctx = groupFilesContext();
  if (ctx === null) return new Set();
  return openedIn(ctx.target, ctx.project, ctx.path);
}

export function groupFilesOptions(activeCtx: FilesContext | null, picked?: Map<string, FilesContext>): FilesProjectOption[] {
  if (groupTab === null || groupTab.content.projects.length < 2) return [];
  const options: FilesProjectOption[] = [];
  for (const ref of groupTab.content.projects) {
    const id = projectOptionId(ref.environment, ref.projectKey);
    const baseName = projectNameOf(ref);
    const name = ref.environment !== null ? `${baseName} (${ref.environment})` : baseName;
    const chosen = picked?.get(id);
    if (chosen !== undefined) {
      options.push({ id, name, context: chosen, opened: openedIn(ref.environment, ref.projectKey, chosen.path) });
      continue;
    }
    if (activeCtx !== null && activeCtx.target === ref.environment && activeCtx.project === ref.projectKey) {
      options.push({ id, name, context: activeCtx, opened: openedIn(ref.environment, ref.projectKey, activeCtx.path) });
      continue;
    }
    const wt = mainWorktreeOf(ref);
    if (wt === undefined) continue;
    options.push({
      id,
      name,
      context: { target: ref.environment, path: wt.path, label: worktreeLabel(wt), project: ref.projectKey, branch: wt.gitBranch || null },
      opened: openedIn(ref.environment, ref.projectKey, wt.path),
    });
  }
  return options;
}

export function openGroupFile(path: string, relative: string, here?: FilesContext) {
  openGroupFileAt(path, relative, here ? { environment: here.target, project: here.project } : groupActivePlace());
}

function openGroupFileAt(path: string, relative: string, place: { environment: string | null; project: string } | null): string | null {
  if (place === null) return null;
  const id = openFile(place.environment, place.project, path, relative, null);
  selectTab(id);
  return id;
}

export function openGroupDiff(path: string, relative: string, commit: DiffCommit | null, here?: FilesContext) {
  const place = here ? { environment: here.target, project: here.project } : groupActivePlace();
  if (place === null) return;
  const id = openDiff(place.environment, place.project, path, relative, commit);
  selectTab(id);
}

export function openGroupDatabaseTable(profile: DatabaseProfileView, database: string, table: string) {
  const place = groupActivePlace();
  if (place === null) return;
  const id = openTable(place.environment, place.project, profile, database, table).tab.id;
  selectTab(id);
}

export function openGroupDatabaseQuery(profile: DatabaseProfileView, database: string) {
  const place = groupActivePlace();
  if (place === null) return;
  const id = openQuery(place.environment, place.project, profile, database).id;
  selectTab(id);
}

export function closeGroupDatabaseConnection(connection: string) {
  if (groupTab === null) return;
  let changed = false;
  for (const ref of groupTab.content.projects) {
    for (const tab of databaseTabsOf(ref.environment, ref.projectKey)) {
      if (tab.connection === connection) {
        closeDatabaseTab(tab.id);
        changed = true;
      }
    }
  }
  if (changed) draw();
}

export function openGroupJira(key: string, boardId: number) {
  const place = groupActivePlace();
  if (place === null) return;
  const id = openJiraTab(place.environment, place.project, key, boardId).tab.id;
  selectTab(id);
}

export function openGroupJiraNew(boardId: number, sprintId: number | null) {
  const place = groupActivePlace();
  if (place === null) return;
  const id = openNewJiraTab(place.environment, place.project, boardId, sprintId).id;
  selectTab(id);
}

export function openGroupTodo(taskId: string) {
  const place = groupActivePlace();
  if (place === null) return;
  const id = openTodoTab(place.environment, place.project, taskId).id;
  selectTab(id);
}

export function openGroupDefinition(query: DefinitionQuery) {
  const id = openDefinition(query).tab.id;
  selectTab(id);
}

export function openGroupPlace(place: DefinitionOpen) {
  const { query, path, outside, line, character } = place;
  const id = openFile(query.target, query.project, query.path, path, outside ? query.server : null);
  selectTab(id);
  goTo(id, line, character);
}

export function discardGroupFiles(target: string | null, project: string, path: string, relative: string, folder: boolean) {
  if (discardFiles(target, project, path, relative, folder)) draw();
}

export type GroupEnd = "cancel" | "restore" | "end";

let endDialog: HTMLElement | null = null;

// A-46: asked when the red button is pressed. A second press while it is open does nothing, so one answer acts once.
export function askEndGroup(): Promise<GroupEnd> {
  if (endDialog !== null || groupTab === null) return Promise.resolve("cancel");
  const { groupName, projects: refs } = groupTab.content;
  const name = groupName ?? groupTab.title;
  return new Promise((resolve) => {
    const backdrop = tag("div", "preview-reply-modal");
    const pop = tag("div", "pop pop-confirm preview-reply-dialog");
    pop.setAttribute("role", "alertdialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", "グループの終了の確認");
    const list = tag("ul", "pop-lost");
    for (const ref of refs) list.append(tag("li", "", projectNameOf(ref)));
    const cancel = tag("button", "text-btn group-end-cancel", "キャンセル");
    const back = tag("button", "text-btn group-end-restore", "本体に戻す");
    const end = tag("button", "text-btn danger group-end-confirm", "終了");
    cancel.type = back.type = end.type = "button";
    const actions = tag("div", "popup-actions");
    actions.append(cancel, back, end);
    pop.append(tag("h3", "", `${name} を終了しますか？`), list, actions);
    backdrop.append(pop);
    const finish = (answer: GroupEnd) => {
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      endDialog = null;
      resolve(answer);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish("cancel");
    };
    cancel.onclick = () => finish("cancel");
    back.onclick = () => finish("restore");
    end.onclick = () => finish("end");
    backdrop.onclick = (e) => {
      if (e.target === backdrop) finish("cancel");
    };
    endDialog = backdrop;
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    cancel.focus();
  });
}

export async function cleanupGroup(): Promise<boolean> {
  if (groupTab === null) return true;
  follow = null;
  for (const ref of groupTab.content.projects) {
    for (const f of [...filesOf(ref.environment, ref.projectKey)]) {
      if (!((await saveFile(f.id)) && (await closeFile(f.id)))) return false;
    }
  }
  hideTerminals(OWNER);
  return true;
}
