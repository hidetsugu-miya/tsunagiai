import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaBot } from "./bindings/OrcaBot";
import type { OrcaOverview } from "./bindings/OrcaOverview";
import type { OrcaProject } from "./bindings/OrcaProject";
import type { OrcaProjectRef } from "./bindings/OrcaProjectRef";
import type { OrcaRow } from "./bindings/OrcaRow";
import type { OrcaTerminal } from "./bindings/OrcaTerminal";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import type { PopoutTab } from "./bindings/PopoutTab";
import { $, tag } from "./dom.js";
import { invoke } from "./ipc.js";
import { closeDefinition, type DefinitionOpen, type DefinitionQuery, definitionsOf, openDefinition, showDefinitions } from "./orca-definition.js";
import { closeDiff, type DiffCommit, diffsOf, openDiff, showDiffs } from "./orca-diff.js";
import { closeFile, dirtyIds, discardFiles, filesOf, goTo, nameOf, openFile, reloadPreview, saveFile, setPreviewReplyTarget, showEditors } from "./orca-editor.js";
import { type FilesContext, type FilesProjectOption, projectOptionId } from "./orca-files.js";
import { createPaneTree, type PaneModel, type PaneTreeInstance, type TreeModel } from "./orca-pane-tree.js";
import { applyLocal, findTab, focusedTab, layoutOf, needsSync, type PaneTabs, panesOf, syncPanes } from "./orca-panes.js";
import { isBotHome } from "./orca-bot-panel.js";
import { openScratchpad } from "./orca-scratchpad.js";
import { initStartMenu, openStartMenu, readAgents, type StartKind, type StartMenuHost } from "./orca-start-menu.js";
import { STATUS_LABELS } from "./orca-status.js";
import { hideTerminals, type Placement, showTerminals } from "./orca-terminal.js";
import { isWorkDocument, loadRecentProjects, openWorkTabMenu, recentPickerRows, recordRecentProject, startWorkSession, type WorkTabItem, workTabNode, workTabTitleBelow } from "./orca-work-tab.js";
import { openConfirmModal } from "./pane.js";

const OWNER = "orca-popout";

export interface GroupWindowHost {
  fail: (e: unknown) => void;
  syncRightPane: () => void;
}

interface WorkTab extends WorkTabItem {
  ended?: boolean;
  path: string;
  where: string;
  environment: string | null;
  projectKey: string;
}

const isDocument = isWorkDocument;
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
    const fallbackWhere = mainWt ? worktreeLabel(mainWt) : (groupTab.files?.label ?? pName);

    for (const r of rows) {
      if (r.projectKey !== ref.projectKey || placeOf(r) !== ref.environment || r.paneKey === null) continue;
      const isClaude = r.agent === "claude";
      if (!isClaude && r.handle === null) continue;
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
        gem: f.outside && f.language === "ruby",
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
  openWorkTabMenu(anchor, {
    root: layout?.root ?? null,
    tab: tabId,
    pane,
    onSplit: runPaneOp,
  });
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

function start(kind: StartKind, worktree: OrcaWorktree, agent?: string) {
  return startWorkSession(kind, worktree, agent, {
    canStart: () => groupTab !== null && !busy && !waiting(),
    seq: () => selectSeq,
    setBusy: (v) => {
      busy = v;
    },
    clearFollow: () => {
      follow = null;
    },
    draw,
    afterLaunch: async (launched, k, wt, stillSelected) => {
      const shown = await joinGroup(wt);
      if (shown && stillSelected() && (launched.paneKey !== null || launched.handle !== null)) {
        setFollow({ until: Date.now() + START_WAIT_MS, locks: true, matches: startMatch(k, launched, wt.projectKey, placeOf(wt)) });
      }
      await loadGroup();
    },
    onError: (e) => host.fail(e),
  });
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
  projects: () => [...projects].sort((a, b) => b.atMs - a.atMs).map((p) => ({ key: p.key, name: p.name, path: mainWorktreeOf({ projectKey: p.key, environment: placeOf(p) })?.path ?? null, environment: placeOf(p), group: null, label: null })),
  recent: recentPickerRows,
  recordRecent: (env, key) => recordRecentProject(env, key, "orca-popout"),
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
  loadRecentProjects("orca-popout", true);
});

function tabElement(t: WorkTab, selected: boolean, showProject: boolean, dirty: Set<string>): HTMLElement {
  return workTabNode(t, {
    selected,
    showProject,
    dirty: dirty.has(t.id),
    onSelect: () => selectTab(t.id),
    onClose: () => void closeWorkTab(t),
  });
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
    mine.map((t) => [t.id, t.title, t.status, t.label, t.projectName, t.name ?? null, t.handle !== null, t.outside ?? false, t.gem ?? false, dirty.has(t.id)]),
  ]);
  const pane: PaneModel = {
    id: node.id,
    key,
    tabs: () => mine.map((t) => tabElement(t, t.id === sel?.id, showProject, dirty)),
    title: sel !== undefined && workTabTitleBelow(sel, showProject) ? sel.title : "",
    focused,
    empty: sel === undefined ? (loading ? "読み込み中" : "セッションがありません") : null,
    terminal: sel !== undefined && !isDocument(sel) && sel.handle !== null,
    editor: sel !== undefined && isDocument(sel),
    plusDisabled: plusOff(),
    sessionHandle: sel !== undefined && !isDocument(sel) ? sel.handle : null,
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
          key: JSON.stringify([tabs[0]?.id ?? null, groupTab.content.groupName !== null, tabs.map((t) => [t.id, t.title, t.status, t.name ?? null, t.handle !== null, t.outside ?? false, t.gem ?? false])]),
          tabs: () => tabs.map((t, i) => tabElement(t, i === 0, groupTab!.content.groupName !== null, dirtyIds())),
          title: tabs[0] !== undefined && workTabTitleBelow(tabs[0], groupTab!.content.groupName !== null) ? tabs[0].title : "",
          focused: true,
          empty: tabs.length === 0 ? (loading ? "読み込み中" : "セッションがありません") : null,
          terminal: tabs[0] !== undefined && !isDocument(tabs[0]) && tabs[0].handle !== null,
          editor: tabs[0] !== undefined && isDocument(tabs[0]),
          plusDisabled: plusOff(),
          sessionHandle: tabs[0] !== undefined && !isDocument(tabs[0]) ? tabs[0].handle : null,
        },
      };
  hosts = wt.drawTree(model);

  const placements: Placement[] = [];
  const editorPlacements: { id: string; host: HTMLElement }[] = [];
  const diffPlacements: { id: string; host: HTMLElement }[] = [];
  const defPlacements: { id: string; host: HTMLElement }[] = [];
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
    loadRecentProjects("orca-popout", true);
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

// A-65: the project of a bot's home, which the window closes with when the bot is deleted.
export function groupHomeProject(bot: OrcaBot): string | undefined {
  return worktrees.find((w) => placeOf(w) === bot.environment && isBotHome(bot, w.path, w.projectKey))?.projectKey;
}

// A-65: the context of the tab that the layout of the window selects, and none before the layout is known: `activeTab` falls back to the first tab, which nobody chose, and a bot read for it would be the wrong one.
export function groupSelectedContext(): FilesContext | null {
  if (groupTab === null) return null;
  const selected = focusedTab(layoutOf(groupTab.environment, groupTab.project));
  if (selected === null || findTab(groupTab.environment, groupTab.project, workTabs(), selected) === undefined) return null;
  return groupFilesContext();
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

export function groupOpenFilesIn(ctx: FilesContext | null): Set<string> {
  return ctx === null ? new Set() : openedIn(ctx.target, ctx.project, ctx.path);
}

export function groupOpenFiles(): Set<string> {
  return groupOpenFilesIn(groupFilesContext());
}

// A-65: the projects of a place that the settings of a bot's panel offer to bind the bot to.
export function groupProjects(environment: string | null): { key: string; name: string }[] {
  return projects.filter((p) => placeOf(p) === environment).map((p) => ({ key: p.key, name: p.name }));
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

export function openGroupPreview(environment: string | null, project: string, path: string, relative: string, replyTerminal: string | null) {
  if (groupTab === null || !isMember(project, environment)) return;
  const alreadyOpen = filesOf(environment, project).some((f) => !f.outside && f.path === path && f.relative === relative);
  const id = openFile(environment, project, path, relative, null);
  setPreviewReplyTarget(id, replyTerminal);
  if (alreadyOpen) reloadPreview(id);
  selectTab(id);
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

let endOpen = false;

// A-46: asked when the red button is pressed. A second press while it is open does nothing, so one answer acts once.
export function askEndGroup(): Promise<GroupEnd> {
  if (endOpen || groupTab === null) return Promise.resolve("cancel");
  const { groupName, projects: refs } = groupTab.content;
  const name = groupName ?? groupTab.title;
  const list = tag("ul", "pop-lost");
  for (const ref of refs) list.append(tag("li", "", projectNameOf(ref)));
  endOpen = true;
  return openConfirmModal<GroupEnd>({
    ariaLabel: "グループの終了の確認",
    title: `${name} を終了しますか？`,
    body: [list],
    buttons: [
      { label: "キャンセル", className: "text-btn group-end-cancel", value: "cancel", focus: true },
      { label: "本体に戻す", className: "text-btn group-end-restore", value: "restore" },
      { label: "終了", className: "text-btn danger group-end-confirm", value: "end" },
    ],
    cancelValue: "cancel",
    onClose: () => {
      endOpen = false;
    },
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
