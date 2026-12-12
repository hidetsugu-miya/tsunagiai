// A saved environment streams the list (`orca_stream_open`), so nothing here reads it by the clock. This machine's Orca streams it too once the owner has paired the app with it (A-12, `pairingChanged`), also while a saved environment is the target: each place has its stream (A-33).
// Without a pairing, or while its stream cannot connect, this machine's list is read by the clock and its terminals are mirrors, and no more once the `orca` command was found missing (showing the screen reads again).
// The files and the tree of a worktree whose disk is watched and ready (`orca-watch.ts`, A-18) are read when the watch tells a change, not by the clock, which asks only the marks of the tree (A-39).
// A read in the background swaps the rows in place: the selection and the scroll position stay, and `show()` is never called by it.
import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaBotOpened } from "./bindings/OrcaBotOpened";
import type { OrcaDeleteEntry } from "./bindings/OrcaDeleteEntry";
import type { OrcaLocal } from "./bindings/OrcaLocal";
import type { OrcaOverview } from "./bindings/OrcaOverview";
import type { OrcaProject } from "./bindings/OrcaProject";
import type { OrcaProjectRef } from "./bindings/OrcaProjectRef";
import type { OrcaRow } from "./bindings/OrcaRow";
import type { OrcaSelection } from "./bindings/OrcaSelection";
import type { OrcaStarted } from "./bindings/OrcaStarted";
import type { OrcaStatus } from "./bindings/OrcaStatus";
import type { OrcaStreamEvent } from "./bindings/OrcaStreamEvent";
import type { OrcaTerminal } from "./bindings/OrcaTerminal";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import type { PopoutFeatureKind } from "./bindings/PopoutFeatureKind";
import type { PopoutFiles } from "./bindings/PopoutFiles";
import type { PopoutPosition } from "./bindings/PopoutPosition";
import type { PopoutTab } from "./bindings/PopoutTab";
import type { TeammateStarted } from "./bindings/TeammateStarted";
import { closeUsagePopup } from "./ai-usage-tiles.js";
import { $, composing, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { AGENT_SVG, BOT_SVG, CHEVRON_SVG, CLAUDE_SVG, CLOSE_SVG, COLUMNS_SVG, DELETE_SVG, EDIT_SVG, FOLDER_SVG, MONITOR_SVG, OUTDENT_SVG, PLUS_SVG, POPOUT_SVG, TERMINAL_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { drawListToggle, listToggle } from "./list-toggle.js";
import { type MenuItem, openMenu } from "./menu.js";
import { screenOn, whileOn } from "./menu-state.js";
import { cleanupFeature, confirmCloseDatabase, currentScreen, focusScreen, restoreFeatureView, setScreen } from "./nav.js";
import { botChatsOf, closeBotChat, closeBotChatsOf, focusBotChat, openBotChatTab, showBotChats } from "./orca-bot-chat.js";
import { closeDefinition, type DefinitionOpen, type DefinitionQuery, definitionsOf, hasDefinitionIn, initDefinition, openDefinition, showDefinitions } from "./orca-definition.js";
import { openAddProject } from "./orca-add.js";
import { agentsOfPlace, initStartMenu, openStartMenu, readAgents, type StartKind, worktreeLabel } from "./orca-start-menu.js";
import { AGENT_KIND, groupDot, openProjectPicker, type PickedProject } from "./orca-project-picker.js";
import { labelKeyOf, labelNode, loadProjectLabels, onProjectLabelsChange } from "./project-labels.js";
import { addProjectToGroup, createProjectGroup, deleteProjectGroup, groupColorOf, type GroupColor, type GroupOf, groupKey, groupsOfProject, initProjectGroups, onProjectGroupsChange, projectGroupNames, projectGroups, projectGroupsLoaded, removeProjectFromGroup, updateProjectGroup, worktreeGroup } from "./project-groups.js";
import { closeDiff, type DiffCommit, diffsOf, hasDiffIn, openDiff as openDiffTab, refreshDiffs, showDiffs } from "./orca-diff.js";
import { closeFile, dirtyIds, discardFiles, filesOf, goTo, hasFileIn, holdFiles, initOrcaEditor, nameOf, openedIn, openFile as openFileHere, previewReplyTarget, refreshEditors, reloadPreview, resolveServers, saveFile, setPreviewReplyTarget, showEditors } from "./orca-editor.js";
import { ensureServer, initLsp, mayAsk, pauseLsp, syncServers } from "./orca-lsp.js";
import { type FilesContext, type FilesMode, type FilesProjectOption, filesShown, initOrcaFiles, initOrcaFileSplits, moveRailMode, openFolders, projectOptionId, refreshFiles, rereadChanges, rereadScratchpad, syncContainerVisibility, syncFiles, toggleRailMode, treeWatch } from "./orca-files.js";
import { focusRail, initOrcaRail, isDefaultRail, isRailModeActive, type RailZone, railLayout, setRailLayout, syncRailPressed } from "./orca-rail.js";
import { syncFileWatches, unwatched, watchReady } from "./orca-watch.js";
import type { OrcaBot } from "./bindings/OrcaBot";
import { botColorOf, listedBots, openBotChat as openBotFromList, openBotCreateModal } from "./orca-bots.js";
import { botOfHome, botTabOfHome, initBotPanel, isBotHome, syncBotPanel } from "./orca-bot-panel.js";
import { folderWorktree } from "./orca-folder.js";
import { drawGroupTree, groupBars, type GroupPaneId, type GroupPaneSlice, initGroupTree, placeFilesPaneIn, syncAuxRails } from "./orca-group-tree.js";
import { closeGroupEdit, FEATURE_TAB_NAMES, type FeatureTabKind, featureTabId, type GroupEditTab, type GroupTab, type GroupTabProject, isPopoutFeature, openGroupCreate, openGroupEdit, syncGroupEdit } from "./orca-project-tabs.js";
import { createPaneTree, type GroupBarDrop, type PaneModel, type PaneTreeInstance, type TreeModel } from "./orca-pane-tree.js";
import { applyLocal, findTab, focusedTab, layoutOf, needsSync, type PaneTabs, panesOf, syncPanes } from "./orca-panes.js";
import { closePeek, drawPeek, initPeek, openPeek, peeking } from "./orca-peek.js";
import { awayFile, awayFileIn, awayGroupForProject, awayGroupIds, awayIn, focusPopout, initPopout, isAway, isGroupAway, movePopoutFiles, popOut, reloadPopoutPreview, retitleGroupPopout, syncPopouts } from "./orca-popout.js";
import { STATUS_LABELS, statusIcon } from "./orca-status.js";
import { openScratchpad } from "./orca-scratchpad.js";
import { hideTerminals, initOrcaTerminal, type Placement, pruneTerminals, showTerminals, type TermSource } from "./orca-terminal.js";
import { isWorkDocument, launchWorktree, loadRecentProjects, openTerminalLink, openTerminalPath, openWorkTabMenu, recentPickerRows, recordRecentProject, startWorkSession, workTabNode, workTabTitleBelow } from "./orca-work-tab.js";
import { type Fields, registerDraftTarget } from "./screen-bridge.js";
import { initSplit } from "./split.js";
import { hideStay, showStay } from "./toast.js";
import { logError, setNotice, showFailure } from "./error-card.js";
import { initSessions, syncSessionPolling } from "./orca-sessions.js";
import { copyText, restoreSlackSubView, setNavCount, setVisibleFeatures, show } from "./view.js";
import { syncMailSide } from "./thread.js";

export const THIS_MACHINE = "このマシン";
const SHOWN_MS = 10_000;
// A spec that shortens `SHOWN_MS` (`periodMs`) shortens the tick in the same proportion.
export const shownMs = () => periodMs("orcaClock", SHOWN_MS);
const HIDDEN_MS = 60_000;

let view: OrcaOverview | null = null;
let here: OrcaLocal | null = null;
let hereTry = 0;
let hereLoading = false;
let hereSeq = 0;
interface Lists {
  rows: OrcaRow[];
  worktrees: OrcaWorktree[];
  projects: OrcaProject[];
  terminals: OrcaTerminal[];
}
let mix: Lists = { rows: [], worktrees: [], projects: [], terminals: [] };
type Scope = "full" | "screen" | "badge";
let waitingCount = 0;
// A failed read cannot say that any does, so it clears them.
let workingCount = 0;
let hereWorking = 0;
const isWorking = (r: OrcaRow) => r.group === "working" && (r.status === "working" || r.status === "monitoring");
const workingOf = (read: OrcaLocal | null | undefined) => (read?.state === "ready" ? read.rows.filter(isWorking).length : 0);
const notified = new Set<string>();
// A pane that left the list stays here, so one that comes back stopped with the same time is not noticed again.
let wasStopped = new Map<string, number>();
let baselined = false;
let loadSeq = 0;
let loading = false;
let lastTry = 0;
let filesAt = Date.now();
// In memory only, so the pane is open again when the app starts (A-23).
let listOpen = true;
let editing: { id: string; value: string } | null = null;
// A draw of the list moves this very element into the new row, so that the caret, the selection and the focus stay. `redrawing` is true while the list is being drawn: a blur then is the move and no cancel.
let titleField: HTMLInputElement | null = null;
let redrawing = false;
let projectKey: string | null = null;
// Incremented on explicit user navigation, so a launch in flight knows whether the user navigated away.
let selectionSeq = 0;
// A project that the list does not hold yet shows no tab, and is dropped once a list read well lacks it (`forgetProjectTabs`).
let openProjects: OrcaProjectRef[] = [];
const lastProjectInGroup = new Map<string, OrcaProjectRef>();
// A project that has been given a group is not asked for one again while the answer is awaited, after it failed, or when the answer holds no group for it: a draw would otherwise ask at every turn. The mark goes once the project is in a group, so that a group dissolved later is made again (`ensureGroup`).
const askedGroups = new Map<string, OrcaProjectRef>();
// Taken before the answer, so that two projects of one name do not ask for one group name.
const makingGroupNames = new Set<string>();
// A reference whose list is not read cannot tell its group, so it is dropped once the list is read and the group is known (`forgetProjectTabs`); a selection of a project of the group, or the end of the group (`onProjectGroupsChange`), ends it.
const closedGroupTabs = new Set<string>();
let savedSelection: Promise<OrcaSelection | null> | null = null;
let selectionApplied = false;
let railApplied = false;
let openProjectsApplied = false;
// A read does not reorder them (the project list of the read is newest first by activity, which moves with the work); one that starts to work is put first, one that stops leaves the group.
let workingOrder: string[] = [];
let workingTarget: string | null = null;
const workTrees = new Map<string, PaneTreeInstance>();
const groupPaneHosts = new Map<string, Map<string, HTMLElement>>();
let visibleGroupPanes: { gpaneId: string; groupTab: GroupTab | null; focused: boolean }[] = [];
// A read that reorders the sessions does not move the tabs. A tab with a terminal is known by its handle, so a terminal that changes kind (a plain one where Claude starts, or the other way round) keeps its place.
const seen = new Map<string, number>();
const closing = new Set<string>();
let busy = false;
// The tab is selected as soon as the list holds it, and no other start is made till then.
let started: { kind: StartKind; paneKey: string | null; handle: string | null; target: string | null; until: number } | null = null;
const START_WAIT_MS = 30_000;
// `channel` is the stream's own: an event of another channel is not taken. `down`: it could not connect or lost its connection, so its list is read by the clock and its terminals are mirrors until it sends a list again (a saved environment's is never down: it says so as a failed read). `ready`: `orca_stream_open` has resolved and registered the stream in Rust, so terminals and file watches can subscribe on it.
interface Stream {
  channel: { onmessage: (event: OrcaStreamEvent) => void };
  down: boolean;
  ready: boolean;
  listed: boolean;
}
const streams = new Map<string | null, Stream>();
let paired: boolean | null = null;
let pairingSeq = 0;
let feedKey = "";

const feed = () => $("orca-feed");
const devPaneVisible = () => !$("orca").hidden && $("orca").dataset.devVisible === "true";
export const isDevPaneVisible = devPaneVisible;
const listShown = () => currentScreen() === "orca" || devPaneVisible();
const shown = () => listShown();
const pickedProject = () => projectKey;

export { worktreeLabel };

export const listedProjectName = (environment: string | null, key: string) => mix.projects.find((p) => p.key === key && placeOf(p) === environment)?.name;

export const listedProjects = (): OrcaProject[] => mix.projects;

export const activeOrcaProject = (): { environment: string | null; project: string } | null =>
  projectKey === null ? null : { environment: projectPlace(projectKey), project: projectKey };

export function elapsed(ms: number, now: number, done: boolean) {
  if (!ms) return "";
  const min = Math.max(0, Math.floor((now - ms) / 60_000));
  if (min < 1) return done ? "たった今" : "1 分未満";
  const text = min < 60 ? `${min} 分` : min < 1440 ? `${Math.floor(min / 60)} 時間` : `${Math.floor(min / 1440)} 日`;
  return done ? `${text}前` : text;
}

// Orca says an interrupted one as `done` with `interrupted` true.
const isStopped = (r: OrcaRow) => r.group === "done" || r.status === "failed" || r.status === "interrupted";

const viewedPanes = () => {
  const shownIds = new Set<string>();
  if (shown() && !document.hidden) {
    const focused = selectedTab();
    if (focused !== null && focused !== undefined) shownIds.add(focused);
    for (const vp of visibleGroupPanes) {
      if (vp.groupTab === null) continue;
      const lk = layoutKeyOfGroupTab(vp.groupTab);
      const sel = focusedTab(layoutOf(lk.environment, lk.project));
      if (sel !== null) shownIds.add(sel);
    }
  }
  return mix.rows.flatMap((r) => {
    const id = rowTabId(r);
    const viewed = (id !== null && (shownIds.has(id) || isAway(id))) || awayGroupForProject(placeOf(r), r.projectKey) !== null;
    return r.paneKey !== null && viewed ? [r.paneKey] : [];
  });
};

// `atMs` (the time it stopped) tells new work: work that began and ended between two reads is stopped in both, and a pane seen stopped before with the same time is never new, even after it left the list and came back. The first read of a target is only the base. A row with no pane cannot be opened, so it has no notice.
function track(rows: OrcaRow[]) {
  waitingCount = rows.filter((r) => r.group === "waiting").length;
  workingCount = rows.filter(isWorking).length;
  const live = new Set<string>();
  for (const r of rows) {
    if (r.paneKey === null) continue;
    live.add(r.paneKey);
    if (!isStopped(r)) {
      notified.delete(r.paneKey);
      wasStopped.delete(r.paneKey);
    } else {
      const seen = wasStopped.get(r.paneKey);
      if (baselined && (seen === undefined || r.atMs > seen)) notified.add(r.paneKey);
      wasStopped.set(r.paneKey, Math.max(seen ?? 0, r.atMs));
    }
  }
  for (const key of notified) if (!live.has(key)) notified.delete(key);
  baselined = true;
}

function forgetNotices() {
  waitingCount = 0;
  workingCount = 0;
  notified.clear();
  wasStopped = new Map();
  baselined = false;
}

interface Tab {
  id: string;
  kind: "claude" | "plain" | "file" | "diff" | "definition" | "botChat";
  status: OrcaStatus;
  label: string;
  title: string;
  latest: string | null;
  // A Claude session may have none: it shows no terminal and cannot be closed.
  handle: string | null;
  ended?: boolean;
  path: string;
  where: string;
  titleKey?: string;
  fixed?: boolean;
  environment: string | null;
  projectKey: string;
  projectName: string;
  name?: string;
  // `gem` marks one that is a Ruby file.
  outside?: boolean;
  gem?: boolean;
}

const isDocument = isWorkDocument;

const placeOf = (item: { environment?: string | null }) => item.environment ?? null;

// A key the list does not hold (a project that left) has no place of its own: the screen's target.
function projectPlace(key: string): string | null {
  const project = mix.projects.find((p) => p.key === key);
  return project === undefined ? (view?.target ?? null) : placeOf(project);
}

let titles: Record<string, Record<string, string>> = {};
const titleTarget = (environment: string | null) => environment ?? THIS_MACHINE;
const fixedTitle = (environment: string | null, key: string): string | undefined => titles[titleTarget(environment)]?.[key];

const claudeTabId = (paneKey: string) => `claude:${paneKey}`;
const plainTabId = (handle: string) => `orca:${handle}`;

// Another AI's row, and one of no known type, is a terminal tab, never a Claude one.
const isClaudeRow = (r: OrcaRow) => r.agent === "claude";

const rowTabId = (r: OrcaRow) => (isClaudeRow(r) ? claudeTabId(r.paneKey!) : r.handle === null ? null : plainTabId(r.handle));

// The handles of the terminals that a stream's end or a refusal of keys (`terminal_not_writable`) found ended, which the list may not say yet: a terminal of them is an ended one until it leaves the list (`forgetGone`).
const endedHandles = new Set<string>();

const isEnded = (t: Tab) => t.ended === true || (t.handle !== null && endedHandles.has(t.handle));

function endHandle(handle: string) {
  if (endedHandles.has(handle)) return;
  endedHandles.add(handle);
  draw();
}

const sourceOf = (t: Tab & { handle: string }): TermSource => ({ kind: streamsEnvironment(t.environment) ? "stream" : "mirror", handle: t.handle, path: t.path, environment: t.environment, ended: isEnded(t), onGone: () => endHandle(t.handle) });

// The id changes with the kind of the terminal; the handle does not.
const keyOfTab = (t: Tab) => t.handle ?? t.id;

const liveHandles = () => new Set<string>([...mix.rows.flatMap((r) => (r.paneKey === null || r.handle === null ? [] : [r.handle])), ...mix.terminals.map((t) => t.handle)]);

const ownTabs = (key: string, environment = projectPlace(key)) => tabsOf(key, environment).filter((t) => !isDocument(t));

function tabsOf(key: string, environment = projectPlace(key)): Tab[] {
  const tabs: Tab[] = [];
  const projectName = mix.projects.find((p) => p.key === key && placeOf(p) === environment)?.name ?? mix.projects.find((p) => p.key === key)?.name ?? "";
  for (const r of mix.rows) {
    if (r.projectKey !== key || placeOf(r) !== environment || r.paneKey === null) continue;
    if (!isClaudeRow(r)) {
      if (r.handle === null) continue;
      const fixed = fixedTitle(placeOf(r), r.handle);
      const ended = endedHandles.has(r.handle);
      tabs.push({ id: plainTabId(r.handle), kind: "plain", status: ended ? "interrupted" : r.status, label: ended ? "終了" : STATUS_LABELS[r.status], ended, title: fixed ?? (r.line || "ターミナル"), titleKey: r.handle, fixed: fixed !== undefined, latest: null, handle: r.handle, path: r.path, where: worktreeLabel(r), environment: placeOf(r), projectKey: key, projectName, name: r.conversation ?? undefined });
      continue;
    }
    const fixed = fixedTitle(placeOf(r), r.paneKey);
    tabs.push({ id: claudeTabId(r.paneKey), kind: "claude", status: r.status, label: STATUS_LABELS[r.status], title: fixed ?? (r.line || "（題名なし）"), titleKey: r.paneKey, fixed: fixed !== undefined, latest: r.latest, handle: r.handle, path: r.path, where: worktreeLabel(r), environment: placeOf(r), projectKey: key, projectName, name: r.conversation ?? undefined });
  }
  for (const t of mix.terminals) {
    if (t.projectKey !== key || placeOf(t) !== environment) continue;
    const repo = mix.worktrees.find((w) => w.path === t.path && placeOf(w) === placeOf(t))?.repo ?? projectName;
    const ended = t.ended || endedHandles.has(t.handle);
    const fixed = fixedTitle(placeOf(t), t.handle);
    tabs.push({ id: plainTabId(t.handle), kind: "plain", status: ended ? "interrupted" : "done", label: ended ? "終了" : "起動中", ended, title: fixed ?? (t.title || "ターミナル"), titleKey: t.handle, fixed: fixed !== undefined, latest: null, handle: t.handle, path: t.path, where: worktreeLabel({ repo, branch: t.branch }), environment: placeOf(t), projectKey: key, projectName });
  }
  for (const f of filesOf(environment, key)) {
    const where = tabs.find((t) => t.path === f.path)?.where ?? mix.worktrees.find((w) => w.path === f.path && placeOf(w) === f.target) ?? gitWorktrees.get(gitKey(f.target, f.path))?.label;
    tabs.push({ id: f.id, kind: "file", status: "done", label: "", title: nameOf(f.relative), latest: null, handle: null, path: f.path, where: where === undefined ? "" : typeof where === "string" ? where : worktreeLabel(where), environment: f.target, projectKey: key, projectName, outside: f.outside, gem: f.outside && f.language === "ruby" });
  }
  for (const d of diffsOf(environment, key)) {
    const where = tabs.find((t) => t.path === d.path)?.where ?? mix.worktrees.find((w) => w.path === d.path && placeOf(w) === d.target) ?? gitWorktrees.get(gitKey(d.target, d.path))?.label;
    tabs.push({ id: d.id, kind: "diff", status: "done", label: "", title: d.commit === null ? nameOf(d.relative) : `${nameOf(d.relative)} ${d.commit.shortId}`, latest: null, handle: null, path: d.path, where: where === undefined ? "" : typeof where === "string" ? where : worktreeLabel(where), environment: d.target, projectKey: key, projectName });
  }
  for (const d of definitionsOf(environment, key)) {
    const where = tabs.find((t) => t.path === d.query.path)?.where ?? mix.worktrees.find((w) => w.path === d.query.path && placeOf(w) === d.target) ?? gitWorktrees.get(gitKey(d.target, d.query.path))?.label;
    tabs.push({ id: d.id, kind: "definition", status: "done", label: "", title: `定義 ・ ${d.query.word}`, latest: null, handle: null, path: d.query.path, where: where === undefined ? "" : typeof where === "string" ? where : worktreeLabel(where), environment: d.target, projectKey: key, projectName });
  }
  for (const c of botChatsOf(environment, key)) {
    const where = tabs.find((t) => t.path === c.path)?.where ?? mix.worktrees.find((w) => w.path === c.path && placeOf(w) === c.target);
    tabs.push({ id: c.id, kind: "botChat", status: "done", label: "", title: c.title, latest: null, handle: null, path: c.path, where: where === undefined ? "" : typeof where === "string" ? where : worktreeLabel(where), environment: c.target, projectKey: key, projectName });
  }
  // A Claude row that got its handle after it was first seen keeps the place it had under its id.
  for (const t of tabs) if (!seen.has(keyOfTab(t))) seen.set(keyOfTab(t), seen.get(t.id) ?? seen.size);
  return tabs.sort((a, b) => seen.get(keyOfTab(a))! - seen.get(keyOfTab(b))!);
}

function layoutKeyOfGroupTab(gt: GroupTab): { environment: string | null; project: string } {
  if (gt.bot !== undefined) return { environment: null, project: gt.id };
  return gt.groupName !== null ? { environment: null, project: `group:${gt.groupName}` } : { environment: gt.projects[0].environment, project: gt.projects[0].key };
}

function projectsOfGroupTab(gt: GroupTab): { key: string; environment: string | null }[] {
  if (gt.groupName === null) return gt.projects.map((p) => ({ key: p.key, environment: p.environment }));
  const found: { key: string; environment: string | null }[] = [];
  const seenKey = new Set<string>();
  for (const p of mix.projects) {
    const env = placeOf(p);
    if (!inGroupNamed(env, p.key, gt.groupName)) continue;
    const gk = groupKey(env, p.key);
    if (seenKey.has(gk)) continue;
    seenKey.add(gk);
    found.push({ key: p.key, environment: env });
  }
  for (const p of gt.projects) {
    const gk = groupKey(p.environment, p.key);
    if (seenKey.has(gk)) continue;
    seenKey.add(gk);
    found.push({ key: p.key, environment: p.environment });
  }
  return found;
}

function awayOfGroupTab(gt: GroupTab, ids: string[]): string[] {
  const members = projectsOfGroupTab(gt);
  if (members.length === 0) return [];
  if (members.length === 1) return awayIn(members[0].key, ids);
  return [...new Set(members.flatMap((m) => awayIn(m.key, ids)))];
}

function tabsOfGroupTab(gt: GroupTab): Tab[] {
  return tabsOfMembers(projectsOfGroupTab(gt), gt.id);
}

// A project that two group tabs share through two of its worktrees shows in each tab the sessions of the worktrees that are in that tab's group (A-58).
function tabsOfMembers(members: { key: string; environment: string | null }[], groupTabId: string): Tab[] {
  const byId = new Set<string>();
  const tabs: Tab[] = [];
  for (const m of members) {
    for (const t of tabsOf(m.key, m.environment)) {
      if (byId.has(t.id) || tabGroupId(t) !== groupTabId) continue;
      byId.add(t.id);
      tabs.push(t);
    }
  }
  return tabs.sort((a, b) => seen.get(keyOfTab(a))! - seen.get(keyOfTab(b))!);
}

function tabOfIdIn(lk: { environment: string | null; project: string }, tabs: Tab[], id: string): Tab | undefined {
  if (isAway(id)) return undefined;
  return findTab(lk.environment, lk.project, tabs, id);
}

// The tab the selected project is shown in: the selected tab of the focused pane when it is one of the project's, else the tab of its main worktree.
function activeGroupTabId(): string | null {
  if (projectKey === null) return null;
  const own = groupTabIdsOfProject(projectPlace(projectKey), projectKey);
  const selected = focusedGroupPane === "p2" && rightTabIds.length > 0 ? [rightSelectedId, leftSelectedId] : [leftSelectedId, rightSelectedId];
  return selected.find((id): id is string => id !== null && own.includes(id)) ?? own[0];
}

function groupTabIdsOfProject(environment: string | null, key: string): string[] {
  const ids = [groupTabIdOf(groupOfProject(environment, key)?.name ?? null, environment, key)];
  for (const g of groupsOfProject(mix.worktrees, environment, key)) if (!ids.includes(groupTabIdOf(g.name, environment, key))) ids.push(groupTabIdOf(g.name, environment, key));
  for (const ref of openProjects) {
    if (!sameProject(ref, key, environment)) continue;
    const bot = refBot(ref.environment, ref.projectKey, ref.worktree ?? null);
    if (bot !== null) {
      const id = botTabIdOf(bot);
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function activeGroup(): GroupOf | null {
  if (projectKey === null) return null;
  const key = projectKey;
  const place = projectPlace(key);
  const id = activeGroupTabId();
  return groupsOfProject(mix.worktrees, place, key).find((g) => groupTabIdOf(g.name, place, key) === id) ?? null;
}

// An ungrouped single project is `(environment, projectKey)`, preserving saved layouts; a persisted group is `(null, "group:" + groupName)`, and a bot tab is `(null, "bot:...")`.
function activeLayoutKey(): { environment: string | null; project: string } | null {
  if (projectKey === null) return null;
  const id = activeGroupTabId();
  if (id?.startsWith("bot:")) return { environment: null, project: id };
  const group = activeGroup();
  return group !== null ? { environment: null, project: `group:${group.name}` } : { environment: projectPlace(projectKey), project: projectKey };
}

function activeGroupProjects(): { key: string; environment: string | null }[] {
  if (projectKey === null) return [];
  const place = projectPlace(projectKey);
  const group = activeGroup();
  if (group === null) return [{ key: projectKey, environment: place }];
  const found: { key: string; environment: string | null }[] = [];
  const seenKey = new Set<string>();
  for (const p of mix.projects) {
    const env = placeOf(p);
    if (!inGroupNamed(env, p.key, group.name)) continue;
    const gk = groupKey(env, p.key);
    if (seenKey.has(gk)) continue;
    seenKey.add(gk);
    found.push({ key: p.key, environment: env });
  }
  if (!seenKey.has(groupKey(place, projectKey))) found.push({ key: projectKey, environment: place });
  return found;
}

const inActiveGroup = (key: string, environment: string | null) => activeGroupProjects().some((m) => m.key === key && m.environment === environment);

// Not only the selected project's group: a group tab in the other pane (p2) shows its terminals too, and a terminal is shown in one place at a time.
const inShownGroup = (key: string, environment: string | null) =>
  inActiveGroup(key, environment) || visibleGroupPanes.some((vp) => vp.groupTab !== null && projectsOfGroupTab(vp.groupTab).some((m) => m.key === key && m.environment === environment));

function activeAway(ids: string[]): string[] {
  const members = activeGroupProjects();
  if (members.length === 0) return [];
  if (members.length === 1) return awayIn(members[0].key, ids);
  return [...new Set(members.flatMap((m) => awayIn(m.key, ids)))];
}

function activeTabs(): Tab[] {
  const id = activeGroupTabId();
  return id === null ? [] : tabsOfMembers(activeGroupProjects(), id);
}

function activeProject(tabs: Tab[]): { key: string; environment: string | null } | null {
  const tab = tabOfId(tabs, selectedTab() ?? "");
  if (tab !== undefined) return { key: tab.projectKey, environment: tab.environment };
  if (projectKey === null) return null;
  return { key: projectKey, environment: projectPlace(projectKey) };
}

const currentLayout = () => {
  const lk = activeLayoutKey();
  return lk === null ? null : layoutOf(lk.environment, lk.project);
};

// A tab in a window of its own (A-46) is in no pane, whatever the layout held before Rust's answer.
const tabOfId = (tabs: Tab[], id: string) => {
  if (isAway(id)) return undefined;
  const lk = activeLayoutKey();
  return lk === null ? undefined : findTab(lk.environment, lk.project, tabs, id);
};

const selectedTab = () => focusedTab(currentLayout());

export function drawBadge() {
  for (const viewed of viewedPanes()) notified.delete(viewed);
  const waiting = waitingCount + notified.size;
  setNavCount("nav-orca", waiting, "開発", "確認待ち");
  // The number that work is not drawn: the button's icon is yellow and fades, and the label says it (read aloud, and in the tooltip on hover).
  const nav = $("nav-orca");
  const working = workingCount + hereWorking;
  nav.classList.toggle("working", working > 0);
  const parts = [...(waiting > 0 ? [`確認待ち ${waiting} 件`] : []), ...(working > 0 ? [`作業中 ${working} 件`] : [])];
  nav.setAttribute("aria-label", parts.length === 0 ? "開発" : `開発（${parts.join("、")}）`);
}

const MISSING_NOTICE = "orca コマンドが見つかりません。Orca を入れると、動いているエージェントを見て、指示を送れます";

export function noticeOf(v: OrcaOverview | null) {
  return v?.state === "missing" ? MISSING_NOTICE : v?.state === "failed" ? `読み込めませんでした: ${v.message}` : null;
}

const NOTICE_COMMAND = "orca:command";
const NOTICE_MACHINE = "orca:machine";
const NOTICE_ENVIRONMENT = "orca:environment";

function noticeTexts(): Record<string, { text: string; warn: boolean } | null> {
  const texts: Record<string, { text: string; warn: boolean } | null> = { [NOTICE_COMMAND]: null, [NOTICE_MACHINE]: null, [NOTICE_ENVIRONMENT]: null };
  if (view === null) return texts;
  if (view.target === null || view.state === "missing") {
    const text = noticeOf(view);
    if (text !== null) texts[view.state === "missing" ? NOTICE_COMMAND : NOTICE_MACHINE] = { text, warn: view.state === "missing" };
    return texts;
  }
  const failed = (place: string, message: string) => ({ text: `${place} を読み込めませんでした: ${message}`, warn: false });
  if (here?.state === "failed") texts[NOTICE_MACHINE] = failed(THIS_MACHINE, here.message);
  if (view.state === "failed") texts[NOTICE_ENVIRONMENT] = failed(view.target, view.message);
  return texts;
}

function drawNotice(on: boolean) {
  const texts = on ? noticeTexts() : {};
  for (const key of [NOTICE_COMMAND, NOTICE_MACHINE, NOTICE_ENVIRONMENT]) setNotice(key, texts[key] ?? null);
}

function readFailed(place: string | null) {
  if (view === null) return false;
  if (view.target === place) return view.state === "failed";
  return place === null && here?.state === "failed";
}

// `agent` comes from Orca (its `agentType`), so it is only ever an attribute.
function agentIcon(agent: string | null | undefined) {
  const claude = agent === "claude";
  const icon = tag("span", claude ? "orca-worktree-agent claude" : "orca-worktree-agent");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", claude ? "Claude" : (agent ?? "AI"));
  icon.innerHTML = claude ? CLAUDE_SVG : AGENT_SVG;
  return icon;
}

function terminalIcon() {
  const icon = tag("span", "orca-worktree-agent");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", "ターミナル");
  icon.innerHTML = TERMINAL_SVG;
  return icon;
}

// The pencil of a row (A-8): it turns the title into a field. It is in the row's button, so its press does not reach the row.
function startTitleEdit(t: Tab) {
  editing = { id: t.id, value: t.title };
  draw();
  const input = $("orca-list").querySelector<HTMLInputElement>(`[data-key="${CSS.escape(`title:${t.id}`)}"]`);
  input?.focus();
  input?.select();
}

function editButton(t: Tab) {
  const edit = tag("button", "orca-active-edit", "✎");
  edit.type = "button";
  edit.dataset.key = `title-edit:${t.id}`;
  edit.setAttribute("aria-label", "題名を変える");
  edit.onclick = (e) => {
    e.stopPropagation();
    startTitleEdit(t);
  };
  return edit;
}

function closeCardButton(t: Tab) {
  const close = tag("button", "orca-active-close");
  close.type = "button";
  close.setAttribute("aria-label", "セッションを閉じる");
  close.innerHTML = CLOSE_SVG;
  close.disabled = closing.has(t.id);
  close.onclick = (e) => {
    e.stopPropagation();
    void closeTab(t);
  };
  return close;
}

// Its keys and presses do not reach the row (the selection, the menu of the peek).
function titleInput(id: string, key: string, environment: string | null, value: string) {
  if (titleField?.dataset.key === `title:${id}`) return titleField;
  const input = tag("input", "orca-active-title-input");
  titleField = input;
  input.type = "text";
  input.value = value;
  input.dataset.key = `title:${id}`;
  input.setAttribute("aria-label", "題名");
  let done = false;
  input.oninput = () => {
    if (editing?.id === id) editing.value = input.value;
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (composing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      done = true;
      void saveTitle(environment, key, input.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      done = true;
      stopEditing();
    }
  };
  for (const type of ["keyup", "keypress", "click", "dblclick", "mousedown", "contextmenu"]) input.addEventListener(type, (e) => e.stopPropagation());
  // The move of the field by a draw of the list is not a cancel: the same element is put in the new row.
  input.onblur = () => {
    if (!done && !redrawing && input.isConnected) stopEditing();
  };
  return input;
}

function stopEditing() {
  editing = null;
  titleField = null;
  draw();
}

async function setTitle(environment: string | null, key: string, title: string) {
  titles = await invoke("orca_title_set", { target: titleTarget(environment), key, title });
}

async function saveTitle(environment: string | null, key: string, title: string) {
  try {
    await setTitle(environment, key, title);
  } catch (e) {
    showFailure("orca", e);
  }
  stopEditing();
}

interface Active {
  row: OrcaRow | null;
  tab: Tab;
  project: string;
  branch: string;
}

const activeAt = (a: Active) => a.row?.atMs ?? 0;
const activeStopped = (a: Active) => a.row !== null && isStopped(a.row);

// A session whose time is unknown, and every terminal, goes last.
function activeSessions(): Active[] {
  const tabs = new Map<string, Tab[]>();
  const ownOf = (key: string, environment: string | null) => {
    const id = `${environment ?? ""}\0${key}`;
    if (!tabs.has(id)) tabs.set(id, ownTabs(key, environment));
    return tabs.get(id)!;
  };
  const found: Active[] = [];
  for (const row of mix.rows) {
    const id = row.paneKey === null ? null : rowTabId(row);
    if (id === null) continue;
    const tab = ownOf(row.projectKey, projectPlace(row.projectKey)).find((t) => t.id === id);
    if (tab !== undefined) found.push({ row, tab, project: projectNameOf(row), branch: branchOf(row) });
  }
  const taken = new Set(found.map((a) => a.tab.id));
  for (const t of mix.terminals) {
    if (t.projectKey === "") continue;
    const tab = ownOf(t.projectKey, placeOf(t)).find((x) => x.id === plainTabId(t.handle));
    if (tab === undefined || taken.has(tab.id)) continue;
    taken.add(tab.id);
    found.push({ row: null, tab, project: tab.projectName, branch: mix.worktrees.find((w) => w.path === t.path && placeOf(w) === placeOf(t))?.gitBranch || t.branch });
  }
  return found.sort((a, b) => activeAt(b) - activeAt(a));
}

const projectNameOf = (r: OrcaRow) => mix.projects.find((p) => p.key === r.projectKey)?.name ?? r.repo;
const branchOf = (r: OrcaRow) => mix.worktrees.find((w) => w.path === r.path && placeOf(w) === placeOf(r))?.gitBranch || r.branch;

const activeTime = (a: Active, now: number) => elapsed(activeAt(a), now, activeStopped(a));

const foldedBoxes = new Set<string>();
const foldedCards = new Set<string>();

function foldCardButton(t: Tab, folded: boolean) {
  const btn = tag("button", "orca-active-fold");
  btn.type = "button";
  btn.dataset.key = `fold:${t.id}`;
  btn.setAttribute("aria-expanded", String(!folded));
  btn.setAttribute("aria-label", folded ? `${t.title} を開く` : `${t.title} を折りたたむ`);
  btn.innerHTML = CHEVRON_SVG;
  btn.onclick = (e) => {
    e.stopPropagation();
    if (!foldedCards.delete(t.id)) foldedCards.add(t.id);
    drawFeed();
  };
  return btn;
}

const isSelectedActive = ({ tab: t }: Active) => inActiveGroup(t.projectKey, t.environment) && t.id === selectedTab();

// Everything that comes from outside is text.
function activeNode(item: Active, now: number, foldable = false) {
  const { row: r, tab: t } = item;
  const key = t.projectKey;
  const folded = foldable && foldedCards.has(t.id);
  const row = tag("button", folded ? "orca-active folded" : "orca-active");
  row.type = "button";
  row.dataset.key = `tab:${t.id}`;
  // Not `data-tab`: that names a tab of the work pane, which the pane tree looks for with `closest`.
  row.dataset.session = t.id;
  row.setAttribute("aria-pressed", String(isSelectedActive(item)));
  const head = tag("span", "orca-active-head");
  if (foldable) head.append(foldCardButton(t, folded));
  head.append(statusIcon(t.status, t.label));
  if (editing?.id === t.id && t.titleKey !== undefined) head.append(titleInput(t.id, t.titleKey, t.environment, editing.value));
  else {
    head.append(tag("span", "orca-active-title", t.title));
    if (r === null) head.append(tag("span", "orca-active-badge", "ターミナル"));
    if (t.fixed) {
      const pin = tag("span", "orca-active-pin", "📌");
      pin.setAttribute("role", "img");
      pin.setAttribute("aria-label", "固定");
      head.append(pin);
    }
    if (t.titleKey !== undefined) head.append(editButton(t));
  }
  const time = tag("span", "orca-active-time", activeTime(item, now));
  // What the clock needs to move the text by itself (`tickTimes`), with no key and no redraw.
  time.dataset.at = String(activeAt(item));
  time.dataset.done = activeStopped(item) ? "1" : "";
  head.append(time);
  if (t.handle !== null) head.append(closeCardButton(t));
  row.append(head);
  if (!folded) {
    if (r?.latest) row.append(tag("span", "orca-active-latest", r.latest));
    const foot = tag("span", "orca-active-foot");
    foot.append(r === null ? terminalIcon() : agentIcon(r.agent), tag("span", "orca-active-project", item.project));
    // The label of the project (A-56): after its name, a sibling of it, so that the name's own text stays the name.
    const mark = labelNode(t.environment, key);
    if (mark !== null) foot.append(mark);
    foot.append(tag("span", "orca-active-branch", item.branch));
    row.append(foot);
  }
  row.onpointerdown = (down) => startCardDrag(down, item);
  row.onclick = () => selectSession(key, t.id, worktreeOfTab(t));
  row.oncontextmenu = (e) => {
    e.preventDefault();
    openActiveCardMenu(item, row, { x: e.clientX, y: e.clientY });
  };
  return row;
}

const CARD_DRAG_PX = 5;

function cardSource({ tab: t }: Active) {
  const group = groupOfTab(t);
  const path = group?.path ?? projectPathOf(t.environment, t.projectKey) ?? (t.path !== "" ? t.path : null);
  return { group, path, boxId: groupTabIdOf(group?.name ?? null, t.environment, t.projectKey) };
}

interface CardDrop {
  box: HTMLElement;
  groupName: string | null;
  tab: GroupTab | undefined;
}

// The own box and a single tab with no path to name a group from are no target: a drop there does nothing.
function cardDropAt(x: number, y: number, ownBoxId: string): CardDrop | null {
  for (const box of feed().querySelectorAll<HTMLElement>("[data-group-box]")) {
    const r = box.getBoundingClientRect();
    if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
    const id = box.dataset.groupBox!;
    if (id === ownBoxId) return null;
    const tab = groupTabs().find((g) => g.id === id);
    const groupName = box.dataset.group ?? null;
    if (groupName === null && (tab?.projects[0]?.path ?? null) === null) return null;
    return { box, groupName, tab };
  }
  return null;
}

async function moveCardToBox(item: Active, { groupName, tab }: CardDrop) {
  const { tab: t } = item;
  const { group, path } = cardSource(item);
  if (path === null) return;
  const open = openProjects.some((o) => sameProject(o, t.projectKey, t.environment));
  const srcRefs = refsOfTab(t.environment, t.projectKey, group?.name ?? null);
  if (tab !== undefined) {
    await moveProjectToGroupTab(t.environment, t.projectKey, path, group?.name ?? null, tab, t.id, open);
    return;
  }
  if (groupName === null) return;
  try {
    await addProjectToGroup(groupName, { environment: t.environment, path });
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  if (!open) return;
  const before = openProjects;
  preserveGroupSlot(group?.name ?? null, srcRefs);
  if (openProjects !== before) persistSelection();
  draw();
}

// Not the tab drag of orca-pane-tree.ts: that one drags a tab of a pane, and this one a card of the list, whose targets are the boxes of the list.
function startCardDrag(down: PointerEvent, item: Active) {
  if (down.button !== 0 || (down.target as Element).closest(".orca-active-fold, .orca-active-close, .orca-active-edit, .orca-active-title-input")) return;
  let dragging = false;
  let ghost: HTMLElement | null = null;
  let hint: HTMLElement | null = null;
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", release);
    document.removeEventListener("pointercancel", end);
    document.removeEventListener("keydown", key);
    window.removeEventListener("blur", end);
    document.body.classList.remove("orca-dragging");
    ghost?.remove();
    hint?.remove();
  };
  const dropAt = (e: PointerEvent) => {
    const src = cardSource(item);
    return src.path === null ? null : cardDropAt(e.clientX, e.clientY, src.boxId);
  };
  const showGhost = (e: PointerEvent) => {
    if (ghost === null) {
      ghost = tag("div", "orca-tab-ghost");
      ghost.append(tag("span", "orca-tab-ghost-icon"), tag("span", "orca-tab-ghost-title", item.project));
      document.body.append(ghost);
    }
    const { width, height } = ghost.getBoundingClientRect();
    Object.assign(ghost.style, { left: `${Math.min(Math.max(e.clientX + 8, 0), Math.max(0, window.innerWidth - width))}px`, top: `${Math.min(Math.max(e.clientY + 8, 0), Math.max(0, window.innerHeight - height))}px` });
  };
  const showHint = (box: HTMLElement | null) => {
    if (box === null) {
      hint?.remove();
      hint = null;
      return;
    }
    if (hint === null) {
      hint = tag("div", "orca-drop");
      document.body.append(hint);
    }
    const r = box.getBoundingClientRect();
    Object.assign(hint.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  const move = (e: PointerEvent) => {
    // The same as the tab drag (#2363): a move with no button held after the drag began is the release that arrives late, and `isTrusted` is left out so that E2E can drive it.
    if ((e.buttons & 1) === 0) {
      if (dragging) return release(e);
      if (e.isTrusted) return end();
    }
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < CARD_DRAG_PX) return;
      dragging = true;
      document.body.classList.add("orca-dragging");
    }
    showGhost(e);
    showHint(dropAt(e)?.box ?? null);
  };
  const release = (e: PointerEvent) => {
    end();
    if (!dragging) return;
    // The click that follows the release would select the card.
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const drop = dropAt(e);
    if (drop !== null) void moveCardToBox(item, drop);
  };
  const key = (e: KeyboardEvent) => e.key === "Escape" && end();
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", end);
  document.addEventListener("keydown", key);
  window.addEventListener("blur", end);
}

function openActiveCardMenu(item: Active, anchor: HTMLElement, at: { x: number; y: number }) {
  const { tab: t } = item;
  const key = t.projectKey;
  const items: MenuItem[] = [];
  // A terminal is shown in one place at a time: the one of a project in a pane of the work area is there, and a session with no terminal has none to show.
  const canPeek = !inShownGroup(key, t.environment) && (tabsOf(key, t.environment).find((x) => x.id === t.id)?.handle ?? null) !== null;
  if (canPeek) {
    items.push({
      label: "プレビューで覗く",
      color: "var(--accent)",
      icon: MONITOR_SVG,
      current: false,
      pick: () => {
        openPeek(key, t.id, `tab:${t.id}`);
        syncPeek();
      },
    });
  }
  const entry = popoutTab(t, key);
  if (entry !== null) {
    items.push({ label: "別ウィンドウで開く", color: "var(--accent)", icon: POPOUT_SVG, current: false, pick: () => void popOutTab(entry) });
  }
  if (t.titleKey !== undefined) {
    items.push({ label: "タイトルを編集", color: "var(--accent)", icon: EDIT_SVG, current: false, pick: () => startTitleEdit(t) });
  }
  const grp = groupOfTab(t);
  const groupMembers = grp === null ? [] : mix.projects.filter((p) => inGroupNamed(placeOf(p), p.key, grp.name));
  const srcPath = grp?.path ?? projectPathOf(t.environment, key);
  const canDetach = grp !== null && groupMembers.length >= 2 && srcPath !== null;
  if (canDetach) {
    items.push({
      label: "グループから外す",
      color: "var(--accent)",
      icon: OUTDENT_SVG,
      current: false,
      divider: items.length > 0,
      pick: () => void detachProjectFromGroup(grp.name, t.environment, key, srcPath, t.id),
    });
  }
  if (t.handle !== null) {
    items.push({
      label: "セッションを閉じる",
      color: "var(--accent)",
      icon: CLOSE_SVG,
      current: false,
      danger: true,
      divider: !canDetach && items.length > 0,
      pick: () => void closeTab(t),
    });
  }
  if (items.length > 0) openMenu(anchor, items, { at });
}

function openAddToGroupPicker(anchor: HTMLElement, group: GroupOf | null, tab: GroupTab | undefined) {
  const already = new Set<string>();
  if (group !== null) {
    for (const p of mix.projects) {
      if (inGroupNamed(placeOf(p), p.key, group.name)) already.add(groupKey(placeOf(p), p.key));
    }
  } else if (tab !== undefined) {
    for (const p of tab.projects) already.add(groupKey(p.environment, p.key));
  }
  const rows = projectRows();
  const candidates = [...rows.filter((p) => !isNotRunning(p)), ...rows.filter(isNotRunning)]
    .filter((p) => !already.has(groupKey(placeOf(p), p.key)))
    .map((p) => ({ key: p.key, name: p.name, path: projectPathOf(placeOf(p), p.key), environment: placeOf(p), group: groupOfProject(placeOf(p), p.key), label: labelNode(placeOf(p), p.key) }));
  openProjectPicker(
    anchor,
    candidates,
    ([picked]) => {
      if (picked !== undefined) void addPickedProjectToGroup(group, tab, picked);
    },
    { multiple: false, editableLabels: true, recent: recentPickerRows(candidates) },
  );
}

async function addPickedProjectToGroup(group: GroupOf | null, tab: GroupTab | undefined, picked: PickedProject) {
  const path = projectPathOf(picked.environment, picked.key);
  if (path === null) {
    showFailure("orca", "プロジェクトのパスが見つかりません");
    return;
  }
  try {
    if (group !== null) {
      await addProjectToGroup(group.name, { environment: picked.environment, path });
    } else {
      const base = tab?.projects[0];
      const basePath = base ? projectPathOf(base.environment, base.key) : null;
      const members: GroupProject[] = base && basePath ? [{ environment: base.environment, path: basePath }, { environment: picked.environment, path }] : [{ environment: picked.environment, path }];
      await createProjectGroup(freeGroupName(tab?.name ?? picked.name), null, members);
    }
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  recordRecentProject(picked.environment, picked.key);
  if (!openProjects.some((o) => sameProject(o, picked.key, picked.environment))) {
    openProjects = [...openProjects, { environment: picked.environment, projectKey: picked.key }];
  }
  selectProject(picked.key);
}

function editBoxGroup(anchor: HTMLElement, id: string, group: GroupOf | null, tab: GroupTab | undefined, name: string) {
  const target: GroupEditTab & Pick<GroupTab, "groupName" | "projects"> = tab ?? { id, groupName: group?.name ?? null, name, color: group?.color ?? null, projects: [] };
  openGroupEdit(target, anchor, async (t, nextName, nextColor) => {
    await saveGroupEdit(t, nextName, nextColor);
    if (isGroupAway(id)) {
      retitleGroupPopout(id, nextName.trim(), nextColor);
      syncPopouts(lookPopout);
    }
  });
}

function activeNodes(sessions: Active[], now: number): HTMLElement[] {
  const emptyGroups = projectGroups().filter((g) => g.projects.length === 0);
  if (sessions.length === 0 && emptyGroups.length === 0) return [emptyNode("作業中のセッションがありません")];
  const list = tag("div", "orca-actives");
  const sorted = [...sessions].sort((a, b) => activeAt(b) - activeAt(a));
  const tabs = groupTabs();
  const order = new Map(tabs.map((t, i) => [t.id, i]));
  const boxes = new Map<string, { id: string; group: GroupOf | null; tab: GroupTab | undefined; name: string; items: Active[]; empty: boolean }>();
  const solo: Active[] = [];
  for (const item of sorted) {
    const { environment, projectKey } = item.tab;
    const group = groupOfTab(item.tab);
    const id = groupTabIdOf(group?.name ?? null, environment, projectKey);
    if (group === null && !order.has(id)) {
      solo.push(item);
      continue;
    }
    const tab = tabs.find((t) => t.id === id);
    (boxes.get(id) ?? boxes.set(id, { id, group, tab, name: group?.name ?? tab!.name, items: [], empty: false }).get(id)!).items.push(item);
  }
  for (const g of emptyGroups) {
    const id = `group:${g.name}`;
    if (boxes.has(id)) continue;
    const group: GroupOf = { name: g.name, color: groupColorOf(g.color), path: "" };
    boxes.set(id, { id, group, tab: undefined, name: g.name, items: [], empty: true });
  }
  if (boxes.size === 0) {
    list.append(...solo.map((item) => activeNode(item, now)));
    return [list];
  }
  const place = (id: string) => order.get(id) ?? tabs.length;
  for (const { id, group, tab, name, items, empty } of [...boxes.values()].sort((a, b) => place(a.id) - place(b.id) || a.name.localeCompare(b.name))) {
    const box = tag("div", group === null ? "orca-active-tab" : "orca-active-group");
    box.dataset.groupBox = id;
    const folded = foldedBoxes.has(id);
    box.classList.toggle("folded", folded);
    box.classList.toggle("has-selected", folded && items.some(isSelectedActive));
    const head = tag("button", "orca-active-group-head");
    head.type = "button";
    head.dataset.key = `box:${id}`;
    head.setAttribute("aria-expanded", String(!folded));
    const chevron = tag("span", "orca-active-group-chevron");
    chevron.innerHTML = CHEVRON_SVG;
    head.append(chevron);
    head.onclick = () => {
      if (!foldedBoxes.delete(id)) foldedBoxes.add(id);
      drawFeed();
    };
    if (group === null) {
      box.dataset.project = tab!.projects[0].key;
      head.append(tag("span", "orca-group-dot"));
    } else {
      box.dataset.group = group.name;
      box.dataset.groupColor = group.color;
      head.append(groupDot(group));
    }
    head.append(tag("span", "orca-active-group-name", name));
    if (isGroupAway(id)) {
      const away = tag("span", "orca-active-group-away");
      away.setAttribute("role", "img");
      away.setAttribute("aria-label", "別ウィンドウ");
      away.innerHTML = POPOUT_SVG;
      head.append(away);
    }
    if (folded) {
      const working = items.filter((item) => item.tab.status === "working").length;
      const count = tag("span", "orca-active-group-count");
      for (const [kind, n, icon] of [["working", working, statusIcon("working")], ["other", items.length - working, statusIcon("done", "ほか")]] as const) {
        const part = tag("span", "orca-active-count", String(n));
        part.dataset.kind = kind;
        part.prepend(icon);
        count.append(part);
      }
      head.append(count);
    }
    if (tab !== undefined) {
      head.oncontextmenu = (e) => {
        e.preventDefault();
        openGroupTabMenu(tab, head, rightTabIds.includes(tab.id) ? "p2" : "p1");
      };
    } else if (group !== null) {
      head.oncontextmenu = (e) => {
        e.preventDefault();
        const menuItems: MenuItem[] = [{ label: "グループを編集", color: "var(--accent)", icon: EDIT_SVG, current: false, pick: () => editBoxGroup(head, id, group, tab, name) }];
        if (empty) {
          menuItems.push({
            label: "グループを削除",
            color: "",
            icon: DELETE_SVG,
            current: false,
            danger: true,
            divider: true,
            pick: () => {
              deleteProjectGroup(group.name).catch((err) => showFailure("orca", err));
            },
          });
        }
        openMenu(head, menuItems);
      };
    }
    const headRow = tag("div", "orca-active-group-row");
    const editBtn = tag("button", "icon-btn orca-active-group-edit");
    editBtn.type = "button";
    editBtn.setAttribute("aria-label", `${name} を編集`);
    editBtn.innerHTML = EDIT_SVG;
    editBtn.onclick = () => editBoxGroup(editBtn, id, group, tab, name);
    const addBtn = tag("button", "icon-btn orca-active-group-add");
    addBtn.type = "button";
    addBtn.setAttribute("aria-label", `${name} にプロジェクトを追加`);
    addBtn.setAttribute("aria-haspopup", "menu");
    addBtn.innerHTML = PLUS_SVG;
    addBtn.onclick = () => openAddToGroupPicker(addBtn, group, tab);
    headRow.append(head, editBtn, addBtn);
    box.append(headRow, ...(folded ? [] : items.map((item) => activeNode(item, now, true))));
    list.append(box);
  }
  if (solo.length > 0) list.append(tag("div", "orca-active-solo-head", "グループなし"), ...solo.map((item) => activeNode(item, now)));
  return [list];
}

let forgettingTitles = false;
// The titles (target and key) whose taking out failed: they are not sent again until the screen is shown again (`showOrca`), so a write that keeps failing is not made at every read of the list.
const forgetFailed = new Set<string>();

// A list that failed or is not on the screen says nothing, so no title goes for it.
async function forgetTitles() {
  if (forgettingTitles) return;
  const gone = new Map<string | null, string[]>();
  for (const [target, keyed] of Object.entries(titles)) {
    const environment = target === THIS_MACHINE ? null : target;
    if (!listRead(environment)) continue;
    const live = new Set<string | null>([...mix.rows.filter((r) => placeOf(r) === environment).map((r) => (isClaudeRow(r) ? r.paneKey : r.handle)), ...mix.terminals.filter((t) => placeOf(t) === environment).map((t) => t.handle)]);
    const keys = Object.keys(keyed).filter((key) => !live.has(key) && !forgetFailed.has(`${target}\0${key}`));
    if (keys.length > 0) gone.set(environment, keys);
  }
  if (gone.size === 0) return;
  forgettingTitles = true;
  // One call for each place, which reads and writes the file once for all its keys.
  for (const [environment, keys] of gone) {
    try {
      titles = await invoke("orca_titles_forget", { target: titleTarget(environment), keys });
    } catch (e) {
      logError("orca", e);
      for (const key of keys) forgetFailed.add(`${titleTarget(environment)}\0${key}`);
    }
  }
  forgettingTitles = false;
  draw();
}

async function loadTitles() {
  try {
    titles = await invoke("orca_titles");
  } catch (e) {
    logError("orca", e);
    return;
  }
  void forgetTitles();
  draw();
}

function emptyNode(text: string) {
  if (view === null) {
    const loadingRow = tag("div", "pending");
    loadingRow.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    return loadingRow;
  }
  return view.state === "ready" ? tag("div", "feed-empty", text) : tag("div");
}

// A project is in the working group when a session of it works (its own status may be a question, which outranks working), or when its icon works with no working Claude row (another agent, or a worktree's status). One that works and was not in the group enters it at the front (the newest first among those that enter together, as the read lists them). A read that failed, or the first one of a new target, says nothing.
function trackWorking() {
  if (view === null || (view.state !== "ready" && here?.state !== "ready")) return;
  if (view.target !== workingTarget) {
    workingTarget = view.target;
    workingOrder = [];
  }
  const working = new Set(mix.rows.filter((r) => r.status === "working").map((r) => r.projectKey));
  for (const p of mix.projects) if (p.status === "working") working.add(p.key);
  const keys = mix.projects.map((p) => p.key).filter((k) => working.has(k));
  const kept = workingOrder.filter((k) => keys.includes(k));
  workingOrder = [...keys.filter((k) => !kept.includes(k)), ...kept];
}

function projectRows(): OrcaProject[] {
  const all = mix.projects;
  const rest = all.filter((p) => !workingOrder.includes(p.key));
  const pick = (keys: string[]) => keys.flatMap((k) => all.filter((p) => p.key === k));
  return [...pick(workingOrder), ...rest.filter((p) => p.sessions > 0), ...rest.filter((p) => p.sessions === 0)];
}

// The selected project is never one, so the row the work pane shows stays out of the stopped list.
const isNotRunning = (p: OrcaProject) => p.status === "idle" && p.sessions === 0 && p.key !== pickedProject();

// The rows are not made again and nothing is compared (a streamed list is read by no clock).
function tickTimes(now = Date.now()) {
  for (const time of feed().querySelectorAll<HTMLElement>(".orca-active-time")) {
    const text = elapsed(Number(time.dataset.at), now, time.dataset.done === "1");
    if (time.textContent !== text) time.textContent = text;
  }
}

function drawTimes(sessions: Active[], now: number) {
  const items = new Map(sessions.map((a) => [a.tab.id, a]));
  for (const node of feed().querySelectorAll<HTMLElement>(".orca-active")) {
    const item = items.get(node.dataset.session ?? "");
    const time = node.querySelector<HTMLElement>(".orca-active-time");
    if (item === undefined || time === null) continue;
    time.dataset.at = String(activeAt(item));
    time.dataset.done = activeStopped(item) ? "1" : "";
  }
  tickTimes(now);
}

function drawFeed() {
  trackWorking();
  // Only what is drawn: a project's time of activity moves with the work and would redraw the list (and restart the working mark) for nothing.
  const rowOf = (p: OrcaProject) => [p.key, p.name, p.status, p.sessions, placeOf(p), labelKeyOf(placeOf(p), p.key), groupOfProject(placeOf(p), p.key)];
  // The time is not part of the key: it moves by the minute and is set in place (`drawTimes`).
  const now = Date.now();
  const sessions = activeSessions();
  if (listShown()) ensureGroups(sessions);
  const sessionOf = ({ row: r, tab: t, project, branch }: Active) => [t.id, t.status, t.label, t.title, t.fixed ?? false, r?.latest ?? null, r?.agent ?? null, project, branch, t.projectKey, labelKeyOf(t.environment, t.projectKey), groupOfTab(t), r === null];
  const emptyGroups = projectGroups()
    .filter((g) => g.projects.length === 0)
    .map((g) => [g.name, g.color]);
  const key = JSON.stringify([view?.state ?? null, mix.projects.map(rowOf), pickedProject(), sessions.map(sessionOf), groupTabs().map((t) => t.id), emptyGroups, awayGroupIds().sort(), selectedTab(), editing?.id ?? null, [...foldedBoxes].sort(), [...foldedCards].sort()]);
  if (key === feedKey) return drawTimes(sessions, now);
  feedKey = key;
  const box = feed();
  const top = box.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
  // The field of a title being typed is moved to its new row as it is (`titleInput`); what it selects is put back after the move.
  const field = titleField?.isConnected ? titleField : null;
  const selected = field === null ? null : { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  redrawing = true;
  try {
    box.replaceChildren(...activeNodes(sessions, now));
    box.scrollTop = top;
  } finally {
    redrawing = false;
  }
  if (focused) $("orca-list").querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (selected !== null && field?.isConnected) field.setSelectionRange(selected.start, selected.end, selected.direction ?? undefined);
  syncGroupEdit();
}

const titleBelow = (t: Tab) => workTabTitleBelow(t);

function tabNode(t: Tab, selected: boolean) {
  return workTabNode(t, {
    selected,
    dirty: dirtyIds().has(t.id),
    closing: closing.has(t.id),
    onSelect: () => selectTab(t.id),
    onClose: () => void closeTab(t),
  });
}

function emptyText(tabs: Tab[], tab: Tab | undefined, hasProject = projectKey !== null) {
  if (started !== null) return null;
  if (!hasProject) return "プロジェクトを選んでください";
  if (tabs.length === 0) return "セッションはありません";
  return tab !== undefined && !isDocument(tab) && tab.handle === null ? "このセッションのターミナルはありません" : null;
}

// A tab id the layout holds from before a terminal changed kind is taken as the tab with the same handle (`find`) until Rust's answer.
function treeOf(node: PaneNode, tabs: Tab[], focus: string | null, plusDisabled: boolean, find: (id: string) => Tab | undefined, hasProject: boolean): TreeModel {
  if (node.kind === "split") return { kind: "split", direction: node.direction, children: node.children.map((c) => treeOf(c, tabs, focus, plusDisabled, find, hasProject)), sizes: node.sizes };
  const mine = [...new Set(node.tabs.flatMap((id) => find(id) ?? []))];
  const dirty = dirtyIds();
  const selected = find(node.selected);
  const tab = mine.find((t) => t.id === selected?.id);
  const pane: PaneModel = {
    id: node.id,
    key: JSON.stringify([mine.map(({ latest, ...t }) => t), node.selected, [...closing], mine.filter((t) => dirty.has(t.id)).map((t) => t.id)]),
    tabs: () => mine.map((t) => tabNode(t, t.id === tab?.id)),
    title: tab !== undefined && titleBelow(tab) ? tab.title : "",
    focused: node.id === focus,
    empty: emptyText(tabs, tab, hasProject),
    terminal: !!tab?.handle,
    editor: tab !== undefined && isDocument(tab),
    plusDisabled,
    sessionHandle: tab !== undefined && !isDocument(tab) ? (tab.handle ?? null) : null,
  };
  return { kind: "pane", pane };
}

function groupTabOfPane(gpaneId: string): GroupTab | null {
  return visibleGroupPanes.find((vp) => vp.gpaneId === gpaneId)?.groupTab ?? null;
}

function workHandlersFor(gpaneId: string) {
  return {
    plus: (anchor: Element, pane: string) => {
      focusPane(pane);
      void openStartMenu(anchor);
    },
    focus: (pane: string) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt !== null && gt.feature === undefined) {
        focusedGroupPane = gpaneId as GroupPaneId;
        const nextKey = pickProjectOfGroupTab(gt);
        if (projectKey !== nextKey) setProject(nextKey, true, pickWorktreeOfGroupTab(gt));
      }
      focusPane(pane);
    },
    move: (tab: string, pane: string, edge: import("./bindings/Edge").Edge) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt !== null) runPaneOpFor(gt, { kind: "move", tab, pane, edge });
    },
    reorder: (tab: string, pane: string, before: string | null) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt === null) return;
      const op: PaneOp = { kind: "reorder", pane, tab, before };
      const lk = layoutKeyOfGroupTab(gt);
      if (view !== null) applyLocal(lk.environment, lk.project, op);
      runPaneOpFor(gt, op);
      draw();
    },
    dropToGroupBar: (tab: string, x: number, y: number) => dropTabToGroupBar(gpaneId, tab, x, y),
    canPopout: (tab: string) => {
      const gt = groupTabOfPane(gpaneId);
      const found = (gt !== null ? tabsOfGroupTab(gt) : activeTabs()).find((t) => t.id === tab);
      return found !== undefined && popoutTab(found, found.projectKey) !== null;
    },
    popoutAt: (tab: string, at: import("./bindings/PopoutPosition").PopoutPosition) => {
      const gt = groupTabOfPane(gpaneId);
      const found = (gt !== null ? tabsOfGroupTab(gt) : activeTabs()).find((t) => t.id === tab);
      if (!found) return;
      const entry = popoutTab(found, found.projectKey);
      if (entry) void popOutTab(entry, at);
    },
    resize: (before: string, after: string, share: number) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt === null) return;
      const op: PaneOp = { kind: "resize", before, after, share };
      const lk = layoutKeyOfGroupTab(gt);
      if (view !== null) applyLocal(lk.environment, lk.project, op);
      runPaneOpFor(gt, op);
    },
    menu: (anchor: Element, tab: string, pane: string) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt !== null && gt.feature === undefined) {
        focusedGroupPane = gpaneId as GroupPaneId;
        const nextKey = pickProjectOfGroupTab(gt);
        if (projectKey !== nextKey) setProject(nextKey, true, pickWorktreeOfGroupTab(gt));
      }
      openTabMenu(anchor, tab, pane);
    },
  };
}

const FEATURE_ROOT_ID: Record<FeatureTabKind, string> = {
  mail: "mail-screen",
  calendar: "calendar",
  todo: "todo",
  slack: "slack-screen",
  database: "database",
  jira: "jira",
};

let openFeatureTabs: FeatureTabKind[] = [];
let leftSelectedId: string | null = null;
let unifiedTabOrder: string[] = [];
let rightTabIds: string[] = [];
let rightSelectedId: string | null = null;
let focusedGroupPane: GroupPaneId = "p1";
let groupTreeReady = false;

function featureTabOf(kind: FeatureTabKind): GroupTab {
  const id = featureTabId(kind);
  return {
    id,
    groupName: null,
    name: FEATURE_TAB_NAMES[kind],
    color: null,
    status: "idle",
    selected: leftSelectedId === id || rightSelectedId === id,
    projects: [],
    feature: kind,
  };
}

function allUnifiedTabs(): GroupTab[] {
  const devTabs = groupTabs();
  const featTabs = openFeatureTabs.filter((k) => !isAway(featureTabId(k))).map(featureTabOf);
  const byId = new Map<string, GroupTab>();
  for (const t of devTabs) byId.set(t.id, t);
  for (const t of featTabs) byId.set(t.id, t);
  const order: string[] = [];
  for (const id of unifiedTabOrder) {
    if (byId.has(id)) order.push(id);
  }
  const devIds = devTabs.map((t) => t.id);
  for (let i = 0; i < devIds.length; i++) {
    const id = devIds[i];
    if (order.includes(id)) continue;
    let insertAt = order.length;
    for (let j = i + 1; j < devIds.length; j++) {
      const idx = order.indexOf(devIds[j]);
      if (idx !== -1) {
        insertAt = idx;
        break;
      }
    }
    order.splice(insertAt, 0, id);
  }
  for (const t of featTabs) {
    if (!order.includes(t.id)) order.push(t.id);
  }
  unifiedTabOrder = order;
  return order.map((id) => byId.get(id)!);
}

function mountFeatureElements(mounted: Map<FeatureTabKind, HTMLElement>) {
  const content = $("content");
  for (const [kind, rootId] of Object.entries(FEATURE_ROOT_ID) as [FeatureTabKind, string][]) {
    const el = $(rootId);
    const wasHidden = el.hidden;
    const host = mounted.get(kind);
    if (host) {
      if (el.parentElement !== host) host.append(el);
      el.hidden = false;
      if (kind === "mail") {
        $("main").hidden = false;
        const mode = !$("new-mail").hidden ? "new-mail" : !$("threads").hidden ? "list" : "other";
        syncMailSide(mode);
      } else if (kind === "slack") {
        restoreSlackSubView();
      }
      if (wasHidden) {
        if ($("orca").hidden) {
          if (!pendingFeatureRestores.includes(kind)) pendingFeatureRestores.push(kind);
        } else {
          restoreFeatureView(kind);
        }
      }
    } else {
      if (el.parentElement !== content) content.append(el);
      el.hidden = true;
      if (!wasHidden) cleanupFeature(kind);
    }
  }
  setVisibleFeatures(mounted.keys());
}

function dbPaneOf(): GroupPaneId | null {
  if (!groupTreeReady || $("database").hidden) return null;
  const dbId = featureTabId("database");
  if (rightTabIds.includes(dbId)) return rightSelectedId === dbId ? "p2" : null;
  return leftSelectedId === dbId ? "p1" : null;
}

export function isDatabaseMounted(nextScreen: import("./nav.js").Screen): boolean {
  if (!groupTreeReady || rightTabIds.length === 0) return false;
  const dbPane = dbPaneOf();
  if (dbPane === null) return false;
  const nextId = nextScreen === "orca" ? null : featureTabId(nextScreen as FeatureTabKind);
  const hasRightDev = rightTabIds.some((id) => !id.startsWith("feat:"));
  if (dbPane === "p2") {
    if (nextId === null) return !hasRightDev;
    return !rightTabIds.includes(nextId);
  }
  if (nextId === null) return hasRightDev;
  return rightTabIds.includes(nextId);
}

let pendingDevRedrawAfterShow = false;
let pendingFeatureRestores: FeatureTabKind[] = [];

export function afterScreenShown() {
  if (pendingFeatureRestores.length > 0) {
    const kinds = pendingFeatureRestores;
    pendingFeatureRestores = [];
    for (const kind of kinds) restoreFeatureView(kind);
  }
  if (!pendingDevRedrawAfterShow) return;
  pendingDevRedrawAfterShow = false;
  if (devPaneVisible()) {
    draw();
    watchFiles();
  }
}

export function syncWorkspaceScreen(screen: import("./nav.js").Screen | "new-mail", skipAutoSelect = false) {
  if (!groupTreeReady) return;
  const wasSettings = $("orca").hidden;
  if (screen === "settings") {
    $("orca").dataset.devVisible = "false";
    syncSessionPolling(false);
    mountFeatureElements(new Map());
    return;
  }
  if (screen === "orca") {
    if (skipAutoSelect) {
      if (wasSettings) {
        drawGroupPanes(allUnifiedTabs());
        pendingDevRedrawAfterShow = true;
      }
      return;
    }
    const all = allUnifiedTabs();
    const rightSet = new Set(rightTabIds);
    const curDev = activeGroupTabId();
    const rightDevs = all.filter((t) => t.feature === undefined && rightSet.has(t.id));
    const leftDevs = all.filter((t) => t.feature === undefined && !rightSet.has(t.id));
    const leftIsFeature = leftSelectedId !== null && all.some((t) => t.id === leftSelectedId && t.feature !== undefined);
    if (curDev !== null && rightSet.has(curDev)) {
      rightSelectedId = curDev;
      focusedGroupPane = "p2";
    } else if (rightDevs.length > 0 && (focusedGroupPane === "p2" || leftIsFeature)) {
      const target = rightDevs.find((t) => t.id === rightSelectedId) ?? rightDevs[0];
      rightSelectedId = target.id;
      focusedGroupPane = "p2";
      const nextKey = pickProjectOfGroupTab(target);
      if (projectKey !== nextKey) {
        projectKey = nextKey;
        persistSelection();
      }
    } else {
      focusedGroupPane = "p1";
      const target = curDev !== null && leftDevs.some((t) => t.id === curDev) ? leftDevs.find((t) => t.id === curDev)! : (leftDevs[0] ?? null);
      leftSelectedId = target?.id ?? null;
      if (target !== null) {
        const nextKey = pickProjectOfGroupTab(target);
        if (projectKey !== nextKey) {
          projectKey = nextKey;
          persistSelection();
        }
      }
    }
    drawGroupPanes(all);
    if (wasSettings || visibleGroupPanes.some((vp) => vp.groupTab !== null)) pendingDevRedrawAfterShow = true;
    return;
  }
  const kind: FeatureTabKind = screen === "new-mail" ? "mail" : screen;
  const id = featureTabId(kind);
  if (isAway(id)) {
    focusPopout(id);
    return;
  }
  if (!openFeatureTabs.includes(kind)) openFeatureTabs.push(kind);
  if (!unifiedTabOrder.includes(id)) unifiedTabOrder.push(id);
  if (rightTabIds.includes(id)) {
    rightSelectedId = id;
    focusedGroupPane = "p2";
  } else {
    leftSelectedId = id;
    focusedGroupPane = "p1";
  }
  drawGroupPanes(allUnifiedTabs());
  if (wasSettings && visibleGroupPanes.some((vp) => vp.groupTab !== null)) pendingDevRedrawAfterShow = true;
}

function drawGroupPanes(allTabs: GroupTab[]) {
  const byId = new Map(allTabs.map((t) => [t.id, t]));
  rightTabIds = rightTabIds.filter((id) => byId.has(id));
  const rightSet = new Set(rightTabIds);
  let leftTabs = allTabs.filter((t) => !rightSet.has(t.id));
  let rightTabs = rightTabIds.map((id) => byId.get(id)!);
  // Collapse back to single pane when either side becomes empty while the other has tabs.
  if (leftTabs.length === 0 && rightTabs.length > 0) {
    leftTabs = rightTabs;
    rightTabs = [];
    rightTabIds = [];
    if (leftSelectedId === null || !leftTabs.some((t) => t.id === leftSelectedId)) {
      leftSelectedId = rightSelectedId ?? leftTabs[0]?.id ?? null;
    }
    rightSelectedId = null;
    focusedGroupPane = "p1";
  }
  if (rightTabs.length === 0) {
    if (workTrees.has("p2")) {
      workTrees.get("p2")?.destroy();
      workTrees.delete("p2");
      groupPaneHosts.delete("p2");
    }
    rightSelectedId = null;
    focusedGroupPane = "p1";
  } else if (rightSelectedId === null || !rightSet.has(rightSelectedId)) {
    rightSelectedId = rightTabs[0].id;
  }

  // Keep p1 selection independent of p2: when leftSelectedId is null (empty development workspace), stay null without falling back to a feature tab.
  if (leftSelectedId !== null && !leftTabs.some((t) => t.id === leftSelectedId)) {
    const curDev = activeGroupTabId();
    if (curDev !== null && leftTabs.some((t) => t.id === curDev)) leftSelectedId = curDev;
    else leftSelectedId = leftTabs.find((t) => t.feature === undefined)?.id ?? null;
  } else if (leftSelectedId === null && focusedGroupPane === "p1" && currentScreen() === "orca") {
    const curDev = activeGroupTabId();
    if (curDev !== null && leftTabs.some((t) => t.id === curDev)) leftSelectedId = curDev;
  }

  const panes: GroupPaneSlice[] = [
    { id: "p1", tabs: leftTabs, selected: leftSelectedId, focused: focusedGroupPane === "p1" },
  ];
  if (rightTabs.length > 0) {
    panes.push({ id: "p2", tabs: rightTabs, selected: rightSelectedId, focused: focusedGroupPane === "p2" });
  }

  const handles = drawGroupTree({ panes, listOpen });
  const mounted = new Map<FeatureTabKind, HTMLElement>();
  const nextVisible: { gpaneId: string; groupTab: GroupTab | null; focused: boolean }[] = [];
  let devPaneForFiles: GroupPaneId | null = null;
  const devPanes = new Set<GroupPaneId>();
  let anyDevVisible = false;

  for (const slice of panes) {
    const handle = handles.get(slice.id);
    if (!handle) continue;
    const selectedTab = slice.selected === null ? null : (byId.get(slice.selected) ?? null);
    if (selectedTab?.feature !== undefined) {
      handle.work.hidden = true;
      mounted.set(selectedTab.feature, handle.body);
      nextVisible.push({ gpaneId: slice.id, groupTab: null, focused: slice.focused });
      continue;
    }
    anyDevVisible = true;
    devPanes.add(slice.id);
    if (devPaneForFiles === null || slice.focused) devPaneForFiles = slice.id;
    handle.work.hidden = false;
    const devGt = selectedTab;
    nextVisible.push({ gpaneId: slice.id, groupTab: devGt, focused: slice.focused });
    let workTree = workTrees.get(slice.id);
    if (!workTree) {
      workTree = createPaneTree(handle.panesHost, workHandlersFor(slice.id));
      workTrees.set(slice.id, workTree);
    }
    const plusDisabled = busy || startWaits() || devGt === null || view === null || view.state === "missing";
    if (devGt === null) {
      const empty: TreeModel = {
        kind: "pane",
        pane: { id: "", key: "", tabs: () => [], title: "", focused: false, empty: emptyText([], undefined, false), terminal: false, editor: false, plusDisabled, sessionHandle: null },
      };
      groupPaneHosts.set(slice.id, workTree.drawTree(empty));
      continue;
    }
    const gtTabs = tabsOfGroupTab(devGt);
    syncLayoutFor(devGt, gtTabs);
    const lk = layoutKeyOfGroupTab(devGt);
    const layout = layoutOf(lk.environment, lk.project);
    const empty: TreeModel = {
      kind: "pane",
      pane: { id: "", key: "", tabs: () => [], title: "", focused: false, empty: emptyText(gtTabs, undefined, true), terminal: false, editor: false, plusDisabled, sessionHandle: null },
    };
    const model = layout?.root ? treeOf(layout.root, gtTabs, layout.focus, plusDisabled, (id) => tabOfIdIn(lk, gtTabs, id), true) : empty;
    groupPaneHosts.set(slice.id, workTree.drawTree(model));
  }

  visibleGroupPanes = nextVisible;
  mountFeatureElements(mounted);
  if (devPaneForFiles !== null) {
    placeFilesPaneIn(devPaneForFiles);
    // A-65: a draw of the panes that no draw of the files follows must not bring the rail back beside the panel of a bot.
    $("orca-rail").hidden = $("orca-files").parentElement === $("orca-bot-files");
    syncContainerVisibility();
  } else {
    $("orca-files-split").hidden = true;
    $("orca-files").hidden = true;
    $("orca-bot-panel").hidden = true;
    $("orca-rail").hidden = true;
  }
  syncAuxRails(devPanes, devPaneForFiles, pressAuxRailTool);
  const devShowing = anyDevVisible && currentScreen() !== "settings";
  $("orca").dataset.devVisible = devShowing ? "true" : "false";
  syncSessionPolling(devShowing);
}

type WorkPane = { gpaneId: string; focused: boolean; tab: Tab; termHost: HTMLElement | undefined; editorHost: HTMLElement | null };
function visibleWorkPanes() {
  const items: WorkPane[] = [];
  if (!shown()) return items;
  for (const vp of visibleGroupPanes) {
    if (vp.groupTab === null) continue;
    const lk = layoutKeyOfGroupTab(vp.groupTab);
    const layout = layoutOf(lk.environment, lk.project);
    const gtTabs = tabsOfGroupTab(vp.groupTab);
    const hosts = groupPaneHosts.get(vp.gpaneId);
    const wt = workTrees.get(vp.gpaneId);
    for (const pane of panesOf(layout?.root ?? null)) {
      const tab = tabOfIdIn(lk, gtTabs, pane.selected);
      if (tab === undefined) continue;
      items.push({ gpaneId: vp.gpaneId, focused: vp.focused, tab, termHost: hosts?.get(pane.id), editorHost: wt?.editorHostOf(pane.id) ?? null });
    }
  }
  return items;
}

function syncTerminal(tabs: Tab[] = activeTabs(), items: WorkPane[] = visibleWorkPanes()) {
  const placements: Placement[] = [];
  const seenHandles = new Set<string>();
  for (const item of items) {
    if (item.tab.handle && item.termHost && !seenHandles.has(item.tab.handle)) {
      seenHandles.add(item.tab.handle);
      placements.push({ id: item.tab.handle, source: sourceOf({ ...item.tab, handle: item.tab.handle }), host: item.termHost });
    }
  }
  if (placements.length === 0) return hideTerminals();
  const focusHandle = currentScreen() === "orca" ? (tabOfId(tabs, selectedTab() ?? "")?.handle ?? null) : null;
  showTerminals(placements, focusHandle);
}

function syncEditor(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "file" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  // A file that comes back into a pane is read again, whether the file pane is shown or not (A-18).
  showEditors(placements);
}

function syncDiff(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "diff" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showDiffs(placements);
}

function syncBotChat(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "botChat" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showBotChats(placements);
}

function syncDefinition(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "definition" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showDefinitions(placements);
}

const gitWorktrees = new Map<string, { project: string; target: string | null; path: string; label: string; gitBranch: string }>();
const gitKey = (target: string | null, path: string) => `${target ?? ""}\n${path}`;
const pickedWorktrees = new Map<string, { tab: string; path: string; label: string }>();

function pickedWorktreeOf(environment: string | null, project: string, currentTab: string) {
  const id = projectOptionId(environment, project);
  const picked = pickedWorktrees.get(id);
  if (picked === undefined) return null;
  if (picked.tab !== currentTab) {
    pickedWorktrees.delete(id);
    return null;
  }
  return picked;
}

function filesWorktree(tabs: Tab[]): { path: string; label: string; environment: string | null; project: string } | null {
  const active = activeProject(tabs);
  const currentTab = selectedTab() ?? "";
  if (active !== null) {
    const picked = pickedWorktreeOf(active.environment, active.key, currentTab);
    if (picked !== null) return { path: picked.path, label: picked.label, environment: active.environment, project: active.key };
  }
  const tab = tabOfId(tabs, currentTab);
  if (tab !== undefined && tab.path !== "") return { path: tab.path, label: tab.where, environment: tab.environment, project: tab.projectKey };
  if (tab !== undefined || active === null) return null;
  const main = mix.worktrees.find((w) => w.projectKey === active.key && placeOf(w) === active.environment && w.isMain);
  // A project with tabs whose layout is not answered yet has no selected tab for a moment: nothing is read for it,
  // except when the only tabs are files of the main worktree (the first file opened in a project with no tab), whose tree stays.
  if (tabs.some((t) => !isDocument(t) || t.path !== main?.path)) return null;
  return main === undefined ? null : { path: main.path, label: worktreeLabel(main), environment: placeOf(main), project: active.key };
}

function branchOfWorktree(target: string | null, path: string, label: string): string | null {
  const listed = mix.worktrees.find((w) => w.path === path && placeOf(w) === target);
  const git = listed !== undefined ? undefined : gitWorktrees.get(gitKey(target, path));
  return listed !== undefined ? (listed.gitBranch !== "" && label === worktreeLabel(listed) ? listed.gitBranch : null) : git !== undefined && git.gitBranch !== "" && label === git.label ? git.gitBranch : null;
}

function filesGroupOptions(activeCtx: FilesContext | null): FilesProjectOption[] {
  const members = activeGroupProjects();
  if (members.length < 2) return [];
  const currentTab = selectedTab() ?? "";
  const options: FilesProjectOption[] = [];
  for (const m of members) {
    const id = projectOptionId(m.environment, m.key);
    const proj = mix.projects.find((p) => p.key === m.key && placeOf(p) === m.environment);
    const baseName = proj?.name ?? m.key;
    const name = m.environment !== null ? `${baseName} (${m.environment})` : baseName;
    const picked = pickedWorktreeOf(m.environment, m.key, currentTab);
    if (picked !== null) {
      const branch = branchOfWorktree(m.environment, picked.path, picked.label);
      options.push({
        id,
        name,
        context: { target: m.environment, path: picked.path, label: picked.label, project: m.key, branch },
        opened: openedIn(m.environment, m.key, picked.path),
      });
      continue;
    }
    if (activeCtx !== null && activeCtx.target === m.environment && activeCtx.project === m.key) {
      options.push({ id, name, context: activeCtx, opened: openedIn(m.environment, m.key, activeCtx.path) });
      continue;
    }
    const wt =
      mix.worktrees.find((w) => w.projectKey === m.key && placeOf(w) === m.environment && w.isMain) ??
      mix.worktrees.find((w) => w.projectKey === m.key && placeOf(w) === m.environment);
    if (wt === undefined) continue;
    const label = worktreeLabel(wt);
    options.push({
      id,
      name,
      context: { target: m.environment, path: wt.path, label, project: m.key, branch: branchOfWorktree(m.environment, wt.path, label) },
      opened: openedIn(m.environment, m.key, wt.path),
    });
  }
  return options;
}

function drawFiles(tabs: Tab[]) {
  const active = activeProject(tabs);
  const worktree = filesWorktree(tabs);
  const target = worktree?.environment ?? null;
  const project = worktree?.project ?? active?.key ?? "";
  // It is the git branch, not Orca's name of the worktree.
  const branch = worktree === null ? null : branchOfWorktree(target, worktree.path, worktree.label);
  // A-65: the home of a bot has its panel in the place of the file pane, and the file pane in it reads the bot's folder workspace, which is no path of this disk.
  // The bot is the one whose home is the worktree of the tab: every bot's home is in the same project.
  const bot = worktree === null || project === "" || $("orca").dataset.devVisible !== "true" ? null : botOfHome(target, worktree.path, project);
  const folder = bot?.folderWorkspaceId ?? null;
  syncBotPanel(folder === null ? null : bot);
  // The panes were drawn while the panel could still hold the file pane, which keeps the rail hidden; when no bot's home is shown the rail comes back.
  if (folder === null && $("orca").dataset.devVisible === "true") $("orca-rail").hidden = false;
  const ctx: FilesContext | null = folder !== null && bot !== null ? { target, path: folderWorktree(folder), label: bot.name, project, branch: null } : worktree === null ? null : { target, path: worktree.path, label: worktree.label, project, branch };
  syncFiles(ctx, ctx === null || project === "" ? new Set() : openedIn(target, project, ctx.path), filesGroupOptions(ctx));
}

function openFile(relative: string, here?: FilesContext) {
  const worktree = here !== undefined ? { environment: here.target, project: here.project, path: here.path } : projectKey === null ? null : filesWorktree(activeTabs());
  if (worktree === null || view === null) return;
  started = null;
  const id = openEditorFile(worktree.environment, worktree.project, worktree.path, relative);
  // The select asks Rust for the layout with the new tab in it (`runPaneOp` reads the tabs when it asks).
  chooseTab(id);
  draw();
}

// A-65: a file of the bot's folder, by the folder workspace's selector (the panel's file pane reads the same one).
function openBotFile(bot: OrcaBot, relative: string) {
  // The project of the bot's home, not the selected one: a window of another project may be open when the panel of a pop-out asks.
  const project = homeOf(bot)?.projectKey ?? projectKey;
  if (bot.folderWorkspaceId === null || project === null) return;
  openFile(relative, { target: bot.environment, path: folderWorktree(bot.folderWorkspaceId), label: bot.name, project, branch: null });
}

const homeOf = (bot: OrcaBot) => mix.worktrees.find((w) => placeOf(w) === bot.environment && isBotHome(bot, w.path, w.projectKey));

// A-65 / #2658: each bot has its own upper-row tab (`bot:{env}/{id}`), so deleting the bot closes its own tab and its chat streams without touching other bots.
function closeBotHome(bot: OrcaBot, _others: OrcaBot[]) {
  const tab = groupTabs().find((t) => t.id === botTabIdOf(bot));
  if (tab !== undefined) closeGroupTab(tab);
}

function askDefinition(query: DefinitionQuery) {
  if (projectKey === null || view === null) return;
  started = null;
  const { tab, created } = openDefinition(query);
  const pane = panesOf(currentLayout()?.root ?? null).find((p) => p.tabs.includes(query.tab));
  // The move adds the new tab to the layout before it moves it (Rust mends the layout against the tabs the screen shows first).
  if (created && pane !== undefined) runPaneOp({ kind: "move", tab: tab.id, pane: pane.id, edge: "bottom" });
  else chooseTab(tab.id);
  draw();
}

function openPlace(place: DefinitionOpen) {
  const { query, path, outside, line, character } = place;
  if (projectKey === null || view === null) return;
  started = null;
  const id = openEditorFile(query.target, query.project, query.path, path, outside ? query.server : null);
  if (focusPopout(id)) return;
  const panes = panesOf(currentLayout()?.root ?? null);
  const near = panes.find((p) => p.tabs.includes(query.tab)) ?? panes.find((p) => !p.tabs.includes(place.definition));
  if (near !== undefined && !panes.some((p) => p.tabs.includes(id))) runPaneOp({ kind: "move", tab: id, pane: near.id, edge: "center" });
  else chooseTab(id);
  draw();
  goTo(id, line, character);
}

// The request is data from outside, so Rust checks it again (`orca_preview_check`), and the list held here must have the worktree (it is read again once when it lacks it). The screen is not switched and no other project is selected for it (A-45).
async function openPreview(fields: Fields) {
  const [path, relative, environment, terminal] = [fields.path ?? "", fields.relative ?? "", fields.environment || null, fields.terminal || null];
  if (!screenOn("orca")) throw new Error("開発の画面がメニューで OFF になっています");
  if (view === null) throw new Error("開発の画面の一覧をまだ読めていません");
  await invoke("orca_preview_check", { path, relative, environment });
  void openCheckedPreview(path, relative, environment, false, terminal).catch((e) => showFailure("orca", e instanceof Error ? e.message : e));
}

async function openCheckedPreview(path: string, relative: string, environment: string | null, popout = false, terminal?: string | null) {
  const find = () => mix.worktrees.find((w) => w.path === path && placeOf(w) === environment);
  let worktree = find();
  if (worktree === undefined) {
    await refreshOrca(true);
    worktree = find();
  }
  if (worktree === undefined) throw new Error("そのフォルダは、一覧のプロジェクトにありません");
  const { projectKey: key } = worktree;
  const awayId = awayFile(environment, key, path, relative, false);
  if (awayId !== undefined) {
    // A way of opening that names no terminal (a link or a path in a terminal) leaves the reply terminal of the window as it is, and only brings the window to the front.
    if (terminal !== undefined) reloadPopoutPreview(awayId, terminal);
    else focusPopout(awayId);
    return;
  }
  const groupId = !popout ? awayGroupId(environment, key, path) : null;
  if (groupId !== null) {
    await invoke("orca_popout_open_preview", {
      tab: groupId,
      environment,
      project: key,
      path,
      relative,
      replyTerminal: terminal ?? null,
    });
    focusPopout(groupId);
    return;
  }
  const alreadyOpen = filesOf(environment, key).some((f) => !f.outside && f.path === path && f.relative === relative);
  const id = openEditorFile(environment, key, path, relative);
  if (terminal !== undefined) setPreviewReplyTarget(id, terminal);
  if (alreadyOpen && !popout) reloadPreview(id);
  const tab = popout ? tabsOf(key, environment).find((t) => t.id === id) : undefined;
  const entry = tab === undefined ? null : popoutTab(tab, key);
  if (tab !== undefined && entry !== null) await popOutTab(entry);
  else if (inActiveGroup(key, environment)) chooseTab(id);
  draw();
}

const terminalOpenHandlers = {
  openFile: (path: string, relative: string, environment: string | null) => openCheckedPreview(path, relative, environment, false),
  openPreview: (path: string, relative: string, environment: string | null) => openCheckedPreview(path, relative, environment, true),
};

const ACCOUNT_ADD_COMMAND = "orca account add --agent claude";
const TERMINAL_COMMAND = new RegExp(`^(?:aws login --profile [A-Za-z0-9_][A-Za-z0-9_-]* --remote|${ACCOUNT_ADD_COMMAND})$`);
const TERMINAL_PATH_MAX = 4096;
const TERMINAL_WAIT_MS = 10_000;
const TERMINAL_POLL_MS = 200;

const hasControlChar = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
};

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

// The request is data from outside, so path and command are checked again here before creating a terminal or sending keys (A-60).
function openTerminal(fields: Fields) {
  const [path, command, environment] = [fields.path ?? "", fields.command ?? "", fields.environment || null];
  if (!screenOn("orca")) throw new Error("開発の画面がメニューで OFF になっています");
  if (view === null) throw new Error("開発の画面の一覧をまだ読めていません");
  if (!path.startsWith("/") || path.length > TERMINAL_PATH_MAX || hasControlChar(path)) {
    throw new Error("フォルダのパスが正しくありません");
  }
  if (!TERMINAL_COMMAND.test(command)) {
    throw new Error("このコマンドは実行できません");
  }
  if (environment !== null && hasControlChar(environment)) {
    throw new Error("環境名が正しくありません");
  }
  void openCheckedTerminal(path, command, environment).catch((e) => showFailure("orca", e instanceof Error ? e.message : e));
}

const RELEASE_COMMAND = "git fetch origin main && git merge --ff-only origin/main && mise exec -- scripts/release-local.sh";

// The request names only the terminal of the session that asks and the place of that terminal (the environment is the app's: the connection of a PC's push names it, and the screen bridge refuses it from a client): the checkout and the command are chosen here, and Rust checks the terminal again (A-60, #2550).
function openRelease(fields: Fields) {
  const [terminal, environment] = [fields.terminal || null, fields.environment || null];
  if (!screenOn("orca")) throw new Error("開発の画面がメニューで OFF になっています");
  if (view === null) throw new Error("開発の画面の一覧をまだ読めていません");
  const paths = mix.worktrees.filter((w) => placeOf(w) === null && w.isMain && !w.archived).map((w) => w.path);
  void openReleaseTerminal(paths, terminal, environment).catch((e) => showFailure("orca", e instanceof Error ? e.message : e));
}

// The checkout the release terminal needed in the caller's group leaves it again once the terminal is gone from the list, and goes back to `restore`, the group it was in before, when it was in one (that group is made again if it was dissolved by the move, with the color it had, `restoreColor`). The runs are only in memory, so an app that ends first leaves the checkout in the group.
interface ReleaseRun {
  handle: string | null;
  projectKey: string;
  path: string;
  group: string;
  restore: string | null;
  restoreColor: GroupColor;
}
const releaseRuns: ReleaseRun[] = [];

async function openReleaseTerminal(paths: string[], terminal: string | null, environment: string | null) {
  const path = paths.length === 0 ? null : await invoke("orca_release_checkout", { paths });
  if (path === null) throw new Error("リリースするチェックアウトが一覧にありません");
  const group = terminal === null ? null : await invoke("orca_release_group", { terminal, environment });
  // A caller with no group (or a group that is gone) gets a window of its own; no group is made for it.
  if (group === null || !projectGroups().some((g) => g.name === group)) return openCheckedTerminal(path, RELEASE_COMMAND, null);
  const { projectKey } = await listedWorktree(path, null);
  const held = groupOfProject(null, projectKey);
  const run: ReleaseRun | null = held?.name === group ? null : { handle: null, projectKey, path, group, restore: held?.name ?? null, restoreColor: held?.color ?? "blue" };
  if (run !== null) await addProjectToGroup(group, { environment: null, path });
  try {
    // The shell ends only when the release did, so a failure stays on the screen.
    await openCheckedTerminal(path, `${RELEASE_COMMAND} && exit`, null, inGroup(run));
  } catch (e) {
    if (run !== null && run.handle === null) void leaveGroup(run);
    throw e;
  }
}

function endReleaseRuns() {
  if (releaseRuns.length === 0 || !listRead(null)) return;
  const held = liveHandles();
  for (const run of releaseRuns.filter((r) => r.handle !== null && !held.has(r.handle))) void leaveGroup(run);
}

async function leaveGroup(run: ReleaseRun) {
  const at = releaseRuns.indexOf(run);
  if (at !== -1) releaseRuns.splice(at, 1);
  // Another tab of the checkout, or a checkout the owner moved to another group meanwhile, is left as it is.
  if (groupOfProject(null, run.projectKey)?.name !== run.group || tabsOf(run.projectKey, null).some((t) => t.path === run.path)) return;
  const project = { environment: null, path: run.path };
  try {
    if (run.restore !== null) {
      await addProjectToGroup(run.restore, project);
      // Not `auto_color`'s color, which a group made again by the add takes.
      const back = projectGroups().find((g) => g.name === run.restore);
      if (back !== undefined && groupColorOf(back.color) !== run.restoreColor) await updateProjectGroup(run.restore, run.restore, run.restoreColor);
    } else await removeProjectFromGroup(run.group, project);
  } catch (e) {
    logError("orca", e);
  }
}

async function refreshPlace(environment: string | null, ignoreStream = false) {
  if ((streaming() || (ignoreStream && localStreaming())) && environment === null && view?.target !== null) {
    await loadHere(true, ignoreStream);
    return;
  }
  if (ignoreStream && streaming() && view !== null && view.target === environment) {
    const read = await readDestination(environment, false);
    if (read.state === "ready" && view?.target === environment) {
      adopt({ ...view, state: "ready", message: "", rows: read.rows, worktrees: read.worktrees, projects: read.projects, terminals: read.terminals, known: false, local: null }, true);
      draw();
    }
    return;
  }
  await refreshOrca(true);
}

// The login of a Claude account runs on the machine whose Orca takes it, in a terminal of the first project of that machine's list (A-63).
export async function openAccountAddTerminal(environment: string | null) {
  if (!screenOn("orca")) throw new Error("開発の画面がメニューで OFF になっています");
  if (!listRead(environment)) await refreshPlace(environment);
  const project = mix.projects.find((p) => placeOf(p) === environment);
  const path = project === undefined ? null : projectPathOf(environment, project.key);
  if (path === null) throw new Error("Orca の一覧にプロジェクトがありません");
  await openCheckedTerminal(path, ACCOUNT_ADD_COMMAND, environment);
}

async function listedWorktree(path: string, environment: string | null): Promise<OrcaWorktree> {
  const find = () => mix.worktrees.find((w) => w.path === path && placeOf(w) === environment);
  let worktree = find();
  if (worktree === undefined) {
    await refreshPlace(environment);
    worktree = find();
  }
  if (worktree === undefined) throw new Error("そのフォルダは、一覧のプロジェクトにありません");
  return worktree;
}

// Where the new terminal is shown, and whether it is still there to send its command to.
interface TerminalPlace {
  show(tab: Tab): void | Promise<void>;
  alive(tab: Tab): boolean;
}

const inWindow: TerminalPlace = {
  show: async (tab) => {
    const entry = popoutTab(tab, tab.projectKey);
    if (entry === null) throw new Error("開いたターミナルを別ウィンドウにできませんでした");
    await popOutTab(entry);
  },
  alive: (tab) => isAway(tab.id),
};

// The tab of the caller's group: that tab is selected, or the window of the group comes to the front when the group is in one (A-58).
const inGroup = (run: ReleaseRun | null): TerminalPlace => ({
  show: (tab) => {
    if (run !== null) {
      run.handle = tab.handle;
      releaseRuns.push(run);
    }
    selectSession(tab.projectKey, tab.id, worktreeOfTab(tab));
  },
  alive: (tab) => tab.handle !== null && liveHandles().has(tab.handle),
});

function logTerminalOpen(level: "info" | "error", message: string) {
  invoke("log_write", { level, source: "orca-terminal-open", message }).catch(() => {});
}

async function openCheckedTerminal(path: string, command: string, environment: string | null, place: TerminalPlace = inWindow) {
  const worktree = await listedWorktree(path, environment);
  const envName = environment ?? "local";
  logTerminalOpen(
    "info",
    `step=start env=${envName} project=${worktree.projectKey} streaming=${streaming() ? 1 : 0} localStreaming=${localStreaming() ? 1 : 0} target=${view?.target ?? "-"}`,
  );
  const launched = await invoke("orca_terminal_create", { path, environment });
  const handle = launched.handle?.trim() ?? "";
  if (handle === "") {
    logTerminalOpen("error", `step=no-handle env=${envName} project=${worktree.projectKey}`);
    throw new Error("開いたターミナルのハンドルを取得できませんでした");
  }
  logTerminalOpen("info", `step=created env=${envName} handle=${handle} project=${worktree.projectKey}`);
  const findTab = () => tabsOf(worktree.projectKey, environment).find((t) => t.handle === handle);
  let tab = findTab();
  let polls = 0;
  const waitMs = periodMs("orcaClock", TERMINAL_WAIT_MS);
  const pollMs = Math.min(TERMINAL_POLL_MS, waitMs);
  const tabDeadline = Date.now() + waitMs;
  while (tab === undefined && Date.now() < tabDeadline) {
    polls++;
    await refreshPlace(environment, true);
    tab = findTab();
    if (tab !== undefined) break;
    await sleep(pollMs);
  }
  if (tab === undefined) {
    const matchedTerminal = mix.terminals.find((t) => t.handle === handle);
    const matchedRow = mix.rows.find((r) => r.handle === handle);
    const terminalMatch =
      matchedTerminal === undefined
        ? "-"
        : `${placeOf(matchedTerminal) ?? "local"}/${matchedTerminal.projectKey || "-"}/${matchedTerminal.path !== "" ? "hasPath" : "noPath"}`;
    const rowMatch =
      matchedRow === undefined
        ? "-"
        : `${placeOf(matchedRow) ?? "local"}/${matchedRow.projectKey || "-"}/${matchedRow.path !== "" ? "hasPath" : "noPath"}`;
    logTerminalOpen(
      "error",
      `step=timeout env=${envName} handle=${handle} project=${worktree.projectKey} streaming=${streaming() ? 1 : 0} localStreaming=${localStreaming() ? 1 : 0} target=${view?.target ?? "-"} polls=${polls} sameProjectTabs=${tabsOf(worktree.projectKey, environment).length} inTerminals=${mix.terminals.filter((t) => placeOf(t) === environment).length} inRows=${mix.rows.filter((r) => placeOf(r) === environment).length} terminalMatch=${terminalMatch} rowMatch=${rowMatch}`,
    );
    await invoke("orca_close", { handle, environment }).catch(() => {
      logTerminalOpen("error", `step=cleanup-failed env=${envName} handle=${handle} project=${worktree.projectKey}`);
    });
    throw new Error("開いたターミナルが一覧に現れませんでした");
  }
  logTerminalOpen("info", `step=shown env=${envName} handle=${handle} project=${worktree.projectKey} polls=${polls}`);
  await place.show(tab);
  if (!place.alive(tab)) return;
  const inputArgs = environment === null ? { handle, text: `${command}\r` } : { handle, text: `${command}\r`, environment };
  const inputDeadline = Date.now() + waitMs;
  while (true) {
    try {
      await invoke("orca_terminal_input", inputArgs);
      return;
    } catch (e) {
      if (!place.alive(tab)) return;
      if (Date.now() >= inputDeadline) {
        logTerminalOpen("error", `step=input-failed env=${envName} handle=${handle} project=${worktree.projectKey}`);
        throw e;
      }
      await sleep(pollMs);
    }
  }
}

function openDiff(relative: string, commit: DiffCommit | null = null, here?: FilesContext) {
  const worktree = here !== undefined ? { environment: here.target, project: here.project, path: here.path } : projectKey === null ? null : filesWorktree(activeTabs());
  if (worktree === null || view === null) return;
  started = null;
  const id = openDiffTab(worktree.environment, worktree.project, worktree.path, relative, commit);
  chooseTab(id);
  draw();
}

// `draw` shows it on every screen, so that it goes with the wait whichever screen is shown.
function drawStarted() {
  if (started === null) hideStay();
  else if (startWaits()) showStay("セッションを始めました。一覧に現れるのを待っています…");
  else showStay("セッションを始めました。Orca の画面で開けます。", false);
}

// Takes a read as the one shown. A read that did not learn the target and the environments (a poll, or a failed `environment list`) leaves the ones held;
// while the target's stream has delivered its list, a CLI read for the same target (except `missing`) updates only `environments` and `known` so the streamed state and lists are not overwritten;
// a failed read keeps the rows, worktrees, projects and terminals held while the target is the same; a missing command empties them.
function adopt(read: OrcaOverview, fromStream = false) {
  const next = !read.known && view !== null ? { ...read, target: view.target, environments: view.environments } : read;
  const keepStream = !fromStream && streaming() && view !== null && streams.get(view.target)?.listed === true && next.target === view.target && next.state !== "missing";
  const keep = !keepStream && next.state === "failed" && view !== null && view.state !== "missing" && view.target === next.target;
  if (view !== null && next.target !== view.target) forgetNotices();
  view = keepStream
    ? { ...view!, environments: next.environments, known: view!.known || next.known }
    : keep
      ? { ...next, rows: view!.rows, worktrees: view!.worktrees, projects: view!.projects, terminals: view!.terminals }
      : next;
  // The count of the waiting ones and the notices are the target's alone (A-6): `view` holds the target's lists, and this machine's, beside them, are not tracked (only its working rows mark the icon, `hereWorking`).
  if (view.state === "ready") track(view.rows);
  else if (view.state === "missing") forgetNotices();
  else workingCount = 0;
  // This machine's stream gives its list: a read of the CLI that comes meanwhile is not taken over it.
  adoptHere(localStreaming() ? undefined : next.local);
  settle();
  readAgents(false);
}

// A read that did not come with one (a poll that failed before it, an event of the stream) leaves what is held, and one that failed keeps the lists of the last good read, so that this machine's rows stay while it cannot be read.
function adoptHere(read: OrcaLocal | null | undefined) {
  if (view === null || view.target === null || view.state === "missing") here = null;
  else if (read) {
    here = read.state === "ready" ? read : { ...read, rows: here?.rows ?? [], worktrees: here?.worktrees ?? [], projects: here?.projects ?? [], terminals: here?.terminals ?? [] };
    hereTry = Date.now();
  }
  hereWorking = workingOf(here);
  remix();
}

// A stable sort keeps this machine's first on a tie. The sidebar's count and the side pane of A-9 read `view`, not this.
function remix() {
  if (view === null || view.target === null || here === null) {
    mix = { rows: view?.rows ?? [], worktrees: view?.worktrees ?? [], projects: view?.projects ?? [], terminals: view?.terminals ?? [] };
    return;
  }
  mix = {
    rows: [...here.rows, ...view.rows],
    worktrees: [...here.worktrees, ...view.worktrees],
    projects: [...here.projects, ...view.projects].sort((a, b) => b.atMs - a.atMs),
    terminals: [...here.terminals, ...view.terminals],
  };
}

function settle() {
  if (view === null) return;
  const read = [...(view.state === "ready" ? [view.target] : []), ...(here?.state === "ready" ? [null] : [])];
  if (read.length > 0) {
    const held = liveHandles();
    pruneTerminals((handle, source) => !read.includes(source.environment) || held.has(handle));
    forgetGone();
  }
  void forgetTitles();
  endReleaseRuns();
  claimStarted();
  forgetProjectTabs();
  void maybeRestoreSelection();
}

// An AI CLI's start is matched by both, because it is a plain terminal, or a Claude row when it is Claude that runs in it.
const startWaits = () => started !== null && (started.paneKey !== null || started.handle !== null);

function claimStarted() {
  if (!startWaits()) return;
  const wait = started!;
  if (Date.now() > wait.until) {
    started = null;
    return;
  }
  if (view === null) return;
  // Another target, or no read of this machine yet, ends the wait; a list that failed (or is not read yet) keeps it till its 30 seconds are over.
  const place = wait.target === view.target ? view : wait.target === null ? here : null;
  if (place === null) {
    started = null;
    return;
  }
  if (place.state !== "ready") return;
  // Only an item of the place the start was made in: the list holds this machine's items beside the target's, and a pane key or a handle of another place is another session.
  const row = wait.kind !== "terminal" ? mix.rows.find((r) => placeOf(r) === wait.target && ((wait.paneKey !== null && r.paneKey === wait.paneKey) || (wait.handle !== null && r.handle === wait.handle))) : undefined;
  const terminal = wait.kind !== "claude" && wait.handle !== null ? mix.terminals.find((t) => placeOf(t) === wait.target && t.handle === wait.handle) : undefined;
  if (row?.paneKey) pickRow(row);
  if (terminal) pickTerminal(terminal);
  if (row || terminal) started = null;
}

function forgetGone() {
  const docs = activeGroupProjects().flatMap((m) => [
    ...filesOf(m.environment, m.key).map((f) => f.id),
    ...awayIn(m.key, []),
    ...diffsOf(m.environment, m.key).map((d) => d.id),
    ...definitionsOf(m.environment, m.key).map((d) => d.id),
    ...botChatsOf(m.environment, m.key).map((c) => c.id),
  ]);
  const live = new Set<string>([...mix.rows.flatMap((r) => (r.paneKey === null ? [] : [r.handle ?? claudeTabId(r.paneKey)])), ...mix.terminals.map((t) => t.handle), ...docs]);
  for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);
  for (const handle of endedHandles) if (!live.has(handle)) endedHandles.delete(handle);
}

// A place that the screen does not list now (another saved environment than the one it shows) has no session or terminal tab open, so it needs no list: its server stops when no file or difference of the worktree is open.
function serverGone(environment: string | null, path: string) {
  const listed = environment === view?.target || (environment === null && here !== null);
  const kept = () => hasFileIn(environment, path) || awayFileIn(environment, path) || hasDiffIn(environment, path) || hasDefinitionIn(environment, path);
  if (!listed) return !kept();
  if (!listRead(environment)) return false;
  if (worktreeGone(environment, path)) return true;
  const open = mix.rows.some((r) => r.paneKey !== null && r.path === path && placeOf(r) === environment) || mix.terminals.some((t) => t.path === path && placeOf(t) === environment);
  return !open && !kept();
}

const listRead = (environment: string | null) => (environment === view?.target ? view?.state === "ready" : environment === null && here?.state === "ready");

// A list that is not on the screen or not read well does not say it.
function worktreeGone(environment: string | null, path: string) {
  return listRead(environment) && !mix.worktrees.some((w) => w.path === path && placeOf(w) === environment);
}

function syncPeek() {
  const at = peeking();
  if (at === null) return;
  const place = projectPlace(at.project);
  const t = listOpen && !inShownGroup(at.project, place) ? tabsOf(at.project, place).find((x) => x.id === at.tab) : undefined;
  // A session in a window of its own (A-46) has its terminal there, and a terminal is shown in one place at a time.
  if (t === undefined || t.handle === null || isAway(t.id)) return closePeek();
  const name = mix.projects.find((p) => p.key === at.project)?.name ?? "";
  drawPeek({ status: t.status, label: t.label, project: name, title: t.latest ?? t.title, environment: t.environment, source: sourceOf({ ...t, handle: t.handle }) });
}

function draw() {
  drawScreen();
  watchFiles();
  syncPopouts(lookPopout);
}

export function watchFiles() {
  drawNotice(listShown());
  syncFileWatches(shown() && !document.hidden, streamsEnvironment);
}

function drawScreen() {
  syncServers(serverGone);
  drawBadge();
  drawStarted();
  // Before the terminals of the screen are shown, so that a terminal the project selected now owns is not held by the modal.
  syncPeek();
  drawNotice(listShown());
  drawFeed();
  if (!listShown()) {
    closeGroupEdit(true);
    if (groupTreeReady && currentScreen() !== "settings") drawGroupPanes(allUnifiedTabs());
    return pauseLsp();
  }
  drawGroupPanes(allUnifiedTabs());
  const focusedDev = visibleGroupPanes.find((vp) => vp.focused && vp.groupTab !== null)?.groupTab ?? visibleGroupPanes.find((vp) => vp.groupTab !== null)?.groupTab ?? null;
  if (focusedDev !== null) {
    const curKey = pickProjectOfGroupTab(focusedDev);
    if (projectKey !== curKey) projectKey = curKey;
  }
  const tabs = focusedDev !== null ? tabsOfGroupTab(focusedDev) : activeTabs();
  drawFiles(tabs);
  // Found once: the four syncs read the same panes.
  const panes = visibleWorkPanes();
  syncTerminal(tabs, panes);
  syncEditor(panes);
  syncDiff(panes);
  syncDefinition(panes);
  syncBotChat(panes);
}

const localStreaming = () => {
  const stream = streams.get(null);
  return stream?.ready === true && !stream.down;
};

const streaming = () => {
  if (view === null) return false;
  if (view.target === null) return localStreaming();
  return streams.get(view.target)?.ready === true;
};

async function readPairing() {
  const seq = ++pairingSeq;
  let next = false;
  try {
    next = (await invoke("orca_pairing_status")).paired;
  } catch (e) {
    logError("orca", e);
  }
  if (seq !== pairingSeq) return;
  paired = next;
  // A pairing saved again: the stream of this machine connects anew, with the pairing now kept (the open ends the old one).
  if (next) streams.delete(null);
  syncStream();
  draw();
}

export function pairingChanged() {
  if (!screenOn("orca")) return;
  void readPairing();
}

// The stream tries a lost connection again by itself.
function syncStream() {
  const want = new Set<string | null>();
  if (view !== null && view.state !== "missing" && screenOn("orca")) {
    if (paired === null && pairingSeq === 0) void readPairing();
    if (view.target !== null && view.environments.includes(view.target)) want.add(view.target);
    if (paired) want.add(null);
  }
  // A new stream of a saved environment ends the old one by itself: a close is a call of its own, which could reach Rust after the open and end the new stream.
  const savedWanted = [...want].some((place) => place !== null);
  for (const place of [...streams.keys()]) {
    if (want.has(place)) continue;
    streams.delete(place);
    if (place === null || !savedWanted) invoke("orca_stream_close", { environment: place }).catch(() => {});
  }
  for (const place of want) if (!streams.has(place)) openStream(place);
}

function openStream(place: string | null) {
  const channel = new window.__TAURI__.core.Channel<OrcaStreamEvent>();
  const stream: Stream = { channel, down: false, ready: false, listed: false };
  streams.set(place, stream);
  const current = () => streams.get(place) === stream && view !== null && (place === null || view.target === place);
  channel.onmessage = (event) => {
    if (current()) onStream(place, event);
  };
  invoke("orca_stream_open", { environment: place, channel }).then(
    () => {
      if (streams.get(place)?.channel !== channel) return;
      stream.ready = true;
      draw();
    },
    (e) => {
      if (current()) onStream(place, { kind: "status", live: false, message: String(e) });
    },
  );
}

// This machine's stream that is lost is no failure of the list: the list is read by the clock and the terminals are mirrors until it connects again, which its next list tells, and the loss goes to the log (A-28).
// Beside a saved environment that is the target, this machine's list is the one of `here`.
function onStream(place: string | null, event: OrcaStreamEvent) {
  const stream = streams.get(place);
  if (view === null || stream === undefined) return;
  if (event.kind === "status") {
    if (event.live) return;
    if (place !== null) adopt({ ...view, state: "failed", message: event.message, known: false, local: null }, true);
    else if (!stream.down) {
      stream.down = true;
      logError("orca", `このマシンの Orca のストリームが落ちました: ${event.message}`);
      if (view.target === null) void load(clockScope(), true);
      else void loadHere(true);
    }
  } else if (place === null && view.target !== null) {
    stream.down = false;
    stream.listed = true;
    adoptHere({ state: "ready", message: "", rows: event.rows, worktrees: event.worktrees, projects: event.projects, terminals: event.terminals });
    settle();
  } else {
    stream.down = false;
    stream.listed = true;
    adopt({ ...view, state: "ready", message: "", rows: event.rows, worktrees: event.worktrees, projects: event.projects, terminals: event.terminals, known: false, local: null }, true);
  }
  draw();
}

const clockScope = (): Scope => (view?.state !== "ready" ? "full" : listShown() ? "screen" : "badge");

async function load(scope: Scope, force = false) {
  if (loading && !force) return;
  const seq = ++loadSeq;
  loading = true;
  lastTry = Date.now();
  // A read of the lists reads this machine's beside a saved environment's, so the clock's read of it (`loadHere`) waits one period.
  if (scope !== "badge" && view?.target != null) hereTry = Date.now();
  let next: OrcaOverview;
  try {
    next = await invoke("orca_overview", { scope, target: view?.target ?? null });
  } catch (e) {
    next = { state: "failed", message: String(e), target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false };
  }
  if (seq !== loadSeq) return;
  loading = false;
  lastTry = Date.now();
  // A read for the count alone has no terminals: it only moves the count, and a failure of it is left to the next read.
  if (scope === "badge" && next.state !== "missing") {
    if (next.state === "ready") track(next.rows);
    else workingCount = 0;
    // The read for the count carries this machine's rows beside a saved environment's; one that has none (the stream of this machine gives them, or this machine is the target) leaves what is held.
    if (next.local && !localStreaming()) hereWorking = workingOf(next.local);
    drawBadge();
    return;
  }
  adopt(next);
  syncStream();
  draw();
}

// The stream gives the target's list, so `orca_overview` is not read by the clock then. It is the read of `orca_destination` for this machine, which changes nothing else of the screen.
async function loadHere(force = false, ignoreStream = false) {
  const target = view?.target ?? null;
  if ((hereLoading && !force) || target === null || (!ignoreStream && (!streaming() || localStreaming()))) return;
  const seq = ++hereSeq;
  hereLoading = true;
  hereTry = Date.now();
  const read = await readDestination(null, false);
  if (seq !== hereSeq) return;
  hereLoading = false;
  hereTry = Date.now();
  if (view?.target !== target || (!ignoreStream && (!streaming() || localStreaming()))) return;
  adoptHere(read);
  settle();
  draw();
}

// `orca_overview` reads both places, and a streamed place says its own change by itself, so only this machine's is read then, and not while its stream runs.
function reread(place: string | null) {
  if (!streaming()) load(clockScope(), true);
  else if (place === null) void loadHere(true);
}

function rereadTabs() {
  refreshEditors();
  refreshDiffs();
}

// The files and the tree of a worktree whose disk is watched and ready are read when the watch tells a change, so the clock leaves them; the differences, the history and the marks of the tree (A-39: `rereadChanges`, with no read of the folders) stay (a commit is no change that Orca tells). Orca does not watch `.git` and `node_modules`, so the clock reads a file in them, and the tree while one of their folders is open.
function rereadFiles() {
  const tree = treeWatch();
  if (filesShown()) {
    if (tree !== null && watchReady(tree.target, tree.path) && !openFolders().some(unwatched)) rereadChanges();
    else refreshFiles(true);
  }
  refreshEditors((target, path, relative) => watchReady(target, path) && !unwatched(relative));
  refreshDiffs();
}

function refresh() {
  if (!shown()) syncTerminal();
  syncPeek();
  if (listShown() && !document.hidden) tickTimes();
  if (!shown() || document.hidden) filesAt = Date.now();
  else if (Date.now() - filesAt >= shownMs()) {
    filesAt = Date.now();
    rereadFiles();
  }
  // The wait for a new tab ends after its 30 seconds, also while a streamed list is not read by the clock.
  if (startWaits() && Date.now() > started!.until) {
    started = null;
    draw();
  }
  // A streamed list is not read by the clock, but this machine's beside it is, every period while the screen is shown (A-33).
  if (streaming() && listShown() && !document.hidden && Date.now() - hereTry >= shownMs()) void loadHere();
  if (document.hidden || loading || streaming()) return;
  // A missing command is not looked for again by the clock.
  if (view?.state === "missing") return;
  if (Date.now() - lastTry >= (listShown() ? shownMs() : HIDDEN_MS)) load(clockScope());
}

export const heldOrca = () => view;

// Only then can a pane of A-9 or a tab stream the terminal of a session in it (A-12).
export const streamsEnvironment = (environment: string | null) => (environment === null ? view !== null && localStreaming() : streaming() && view?.target === environment);

export async function refreshOrca(force: boolean) {
  // A streamed list is what Orca holds now.
  if (!streaming()) await load(view?.state === "ready" ? "screen" : "full", force);
  return view;
}

// A `force` false (the poll of a shown session) does not ask for the saved environments again. A read that threw is a failed one.
export async function readDestination(environment: string | null, force: boolean): Promise<OrcaOverview> {
  try {
    return await invoke("orca_destination", { environment, force });
  } catch (e) {
    return { state: "failed", message: String(e), target: environment, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false };
  }
}

// `environment` is where the session runs, and only a row of that place is the session: the list holds the rows of this machine beside the target's (A-33), and the same pane key in another place is another session.
export function openInOrca(paneKey: string | null, environment: string | null, follow?: { handle: string | null }) {
  const row = paneKey === null ? null : (mix.rows.find((r) => r.paneKey === paneKey && placeOf(r) === environment) ?? null);
  const willFollow = !row && follow !== undefined && (paneKey !== null || follow.handle !== null);
  if (row) {
    if (guardDbForProject(row.projectKey, () => openInOrca(paneKey, environment, follow))) return;
  } else if (willFollow && dbPaneOf() !== null) {
    if (confirmCloseDatabase($("nav-orca"), () => openInOrca(paneKey, environment, follow))) return;
  }
  if (!row && !willFollow) {
    if (currentScreen() !== "orca") setScreen("orca");
    else draw();
    return;
  }
  const apply = () => {
    if (row) {
      selectionSeq++;
      setProject(row.projectKey, true, scopeWorktree(placeOf(row), row.projectKey, row.path !== "" ? row.path : null));
      chooseTab(rowTabId(row) ?? claudeTabId(row.paneKey!));
    } else {
      syncWorkspaceScreen("orca");
      pendingDevRedrawAfterShow = false;
      started = { kind: "claude", paneKey, handle: follow!.handle, target: environment, until: Date.now() + START_WAIT_MS };
      claimStarted();
    }
    draw();
  };
  if (currentScreen() !== "orca") setScreen("orca", undefined, apply);
  else apply();
}

// A-66: the home of a bot is listed as a project like any other (A-65, A-58), and a bot's chat opens as a tab of that project's worktree. The list is read again, because the home of a bot just made may not be in it yet.
export function openBotChat(opened: OrcaBotOpened, bot: OrcaBot, chatId: string | null, title?: string) {
  if (focusAwayGroup(opened.projectKey, opened.path)) return;
  if (guardDbForProject(opened.projectKey, () => openBotChat(opened, bot, chatId, title), opened.path)) return;
  const apply = () => {
    selectionSeq++;
    setProject(opened.projectKey, true, opened.path);
    started = null;
    const { tab } = openBotChatTab(bot.environment, opened.projectKey, opened.path, bot, chatId, title);
    chooseTab(tab.id);
    draw();
    focusBotChat(tab.id);
    reread(bot.environment);
  };
  if (currentScreen() !== "orca") setScreen("orca", undefined, apply);
  else apply();
}

export function showOrca() {
  show("orca");
  readAgents(true);
  forgetFailed.clear();
  askedGroups.clear();
  feedKey = "";
  draw();
  void maybeRestoreSelection();
  load("full", true);
}

function saveSelection(selection: OrcaSelection | null) {
  void invoke("orca_selection_set", { selection }).catch((e) => logError("orca", e));
}

function persistSelectionNow() {
  const customRail = !isDefaultRail();
  if (projectKey === null && openProjects.length === 0 && !customRail) {
    saveSelection(null);
    return;
  }
  const rail = railLayout();
  saveSelection({
    kind: "project",
    environment: projectKey === null ? null : projectPlace(projectKey),
    projectKey,
    openProjects,
    ...(customRail ? { railTop: rail.top, railBottom: rail.bottom } : {}),
  });
}

function persistRailOnly() {
  if (selectionApplied) {
    persistSelection();
    return;
  }
  void readSavedSelection().then((saved) => {
    if (selectionApplied) {
      persistSelection();
      return;
    }
    const customRail = !isDefaultRail();
    const env = saved?.environment ?? null;
    const key = saved?.projectKey ?? null;
    const opens = saved?.openProjects ?? [];
    if (key === null && opens.length === 0 && !customRail) {
      saveSelection(null);
      return;
    }
    const rail = railLayout();
    saveSelection({
      kind: "project",
      environment: env,
      projectKey: key,
      openProjects: opens,
      ...(customRail ? { railTop: rail.top, railBottom: rail.bottom } : {}),
    });
  });
}

function applySavedRail(saved: OrcaSelection | null) {
  if (railApplied) return;
  railApplied = true;
  if (saved !== null && ((saved.railTop?.length ?? 0) > 0 || (saved.railBottom?.length ?? 0) > 0)) {
    setRailLayout(saved.railTop, saved.railBottom);
  }
}

function applySavedOpenProjects(saved: OrcaSelection | null): boolean {
  if (openProjectsApplied) return false;
  openProjectsApplied = true;
  const savedOpen = saved?.openProjects ?? [];
  if (savedOpen.length === 0) return false;
  const extra = openProjects.filter((cur) => !savedOpen.some((s) => sameProject(s, cur.projectKey, cur.environment) && (s.worktree ?? null) === (cur.worktree ?? null)));
  openProjects = [...savedOpen, ...extra];
  return true;
}

function persistSelection() {
  if (!railApplied || !openProjectsApplied) {
    void readSavedSelection().then((saved) => {
      applySavedRail(saved);
      const merged = applySavedOpenProjects(saved);
      if (merged) draw();
      persistSelectionNow();
    });
    return;
  }
  persistSelectionNow();
}

const sameProject = (a: OrcaProjectRef, key: string, environment: string | null) => a.projectKey === key && a.environment === environment;

function readSavedSelection(): Promise<OrcaSelection | null> {
  loadRecentProjects("orca");
  if (savedSelection === null) {
    savedSelection = invoke("orca_selection_get").catch((e) => {
      logError("orca", e);
      return null;
    });
  }
  return savedSelection;
}

async function maybeRestoreSelection() {
  if (selectionApplied && railApplied && openProjectsApplied) return;
  const saved = await readSavedSelection();
  applySavedRail(saved);
  const mergedOpen = applySavedOpenProjects(saved);
  if (selectionApplied || projectKey !== null) {
    selectionApplied = true;
    if (mergedOpen) draw();
    return;
  }
  if (saved === null) {
    selectionApplied = true;
    return;
  }
  if (saved.projectKey === null) {
    selectionApplied = true;
    draw();
    return;
  }
  const found = mix.projects.some((p) => p.key === saved.projectKey && placeOf(p) === saved.environment);
  if (found) {
    selectionApplied = true;
    setProject(saved.projectKey, false, openProjects.find((o) => sameProject(o, saved.projectKey!, saved.environment))?.worktree ?? null);
    draw();
    return;
  }
  if (view?.state === "missing" || (listRead(saved.environment) && mix.projects.length > 0)) {
    selectionApplied = true;
  }
  if (mergedOpen) draw();
}

function setProject(key: string | null, persist = true, worktree: string | null = null) {
  projectKey = key;
  if (key !== null) {
    selectionApplied = true;
    const place = projectPlace(key);
    const scoped = scopeWorktree(place, key, worktree);
    const ref: OrcaProjectRef = scoped === null ? { environment: place, projectKey: key } : { environment: place, projectKey: key, worktree: scoped };
    const bot = refBot(place, key, scoped);
    const group = bot !== null ? null : groupOfProject(place, key, scoped);
    const gtId = bot !== null ? botTabIdOf(bot) : groupTabIdOf(group?.name ?? null, place, key);
    if (!openProjects.some((p) => sameProject(p, key, place) && tabIdOfRef(p) === gtId)) openProjects = [...openProjects, ref];
    if (group === null && bot === null) ensureGroup(place, key);
    closedGroupTabs.delete(gtId);
    if (group !== null) lastProjectInGroup.set(gtId, ref);
    if (currentScreen() === "orca") {
      if (rightTabIds.includes(gtId)) {
        rightSelectedId = gtId;
        focusedGroupPane = "p2";
      } else {
        leftSelectedId = gtId;
        focusedGroupPane = "p1";
      }
    }
    if (persist) persistSelection();
  }
}

// `worktree` null is the project's main worktree.
const groupOfProject = (environment: string | null, key: string, worktree: string | null = null): GroupOf | null => worktreeGroup(mix.worktrees, environment, key, worktree);

const inGroupNamed = (environment: string | null, key: string, name: string) => groupsOfProject(mix.worktrees, environment, key).some((g) => g.name === name);

const groupOfTab = (t: Tab) => groupOfProject(t.environment, t.projectKey, t.path !== "" ? t.path : null);

const botTabIdOf = (bot: Pick<OrcaBot, "id" | "environment">) => `bot:${bot.environment ?? ""}/${bot.id}`;

const refBot = (environment: string | null, key: string, worktree: string | null): OrcaBot | null => (worktree !== null ? botTabOfHome(environment, worktree, key) : null);

const tabGroupId = (t: Tab) => {
  const bot = refBot(t.environment, t.projectKey, t.path !== "" ? t.path : null);
  return bot !== null ? botTabIdOf(bot) : groupTabIdOf(groupOfTab(t)?.name ?? null, t.environment, t.projectKey);
};

const tabIdOfRef = (ref: OrcaProjectRef) => {
  const bot = refBot(ref.environment, ref.projectKey, ref.worktree ?? null);
  return bot !== null ? botTabIdOf(bot) : groupTabIdOf(groupOfProject(ref.environment, ref.projectKey, ref.worktree ?? null)?.name ?? null, ref.environment, ref.projectKey);
};

// A worktree is kept apart from its project only when it is a bot's home or in another group tab than the project's main worktree: every other tab is the project's.
function scopeWorktree(environment: string | null, key: string, worktree: string | null): string | null {
  if (worktree === null) return null;
  if (botTabOfHome(environment, worktree, key) !== null) return worktree;
  return groupTabIdOf(groupOfProject(environment, key, worktree)?.name ?? null, environment, key) === groupTabIdOf(groupOfProject(environment, key)?.name ?? null, environment, key) ? null : worktree;
}

const worktreeOfTab = (t: Tab) => scopeWorktree(t.environment, t.projectKey, t.path !== "" ? t.path : null);

const STATUS_PRIORITY: readonly OrcaStatus[] = ["question", "failed", "working", "monitoring", "interrupted", "done", "idle"];
function aggregateStatus(statuses: readonly OrcaStatus[]): OrcaStatus {
  let best = STATUS_PRIORITY.length - 1;
  for (const s of statuses) {
    const idx = STATUS_PRIORITY.indexOf(s);
    if (idx !== -1 && idx < best) best = idx;
  }
  return STATUS_PRIORITY[best];
}

function projectPathOf(environment: string | null, key: string): string | null {
  const main = mix.worktrees.find((w) => w.projectKey === key && placeOf(w) === environment && w.isMain);
  return main?.path ?? mix.worktrees.find((w) => w.projectKey === key && placeOf(w) === environment)?.path ?? null;
}

// No control characters, unlike `groupKey`, which joins with `\n`; it names a group tab and its popout window.
function groupTabIdOf(groupName: string | null, environment: string | null, key: string): string {
  return groupName !== null ? `group:${groupName}` : `solo:${environment ?? ""}/${key}`;
}

function groupTabs(): GroupTab[] {
  const selected = projectKey === null ? null : projectPlace(projectKey);
  const tabs: GroupTab[] = [];
  const byId = new Map<string, GroupTab>();
  const activeId = activeGroupTabId();
  for (const ref of openProjects) {
    const project = mix.projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment);
    const bot = refBot(ref.environment, ref.projectKey, ref.worktree ?? null);
    const group = bot !== null ? null : groupOfProject(ref.environment, ref.projectKey, ref.worktree ?? null);
    const id = bot !== null ? botTabIdOf(bot) : groupTabIdOf(group?.name ?? null, ref.environment, ref.projectKey);
    const on = projectKey !== null && sameProject(ref, projectKey, selected) && id === activeId;
    if (project === undefined && bot === null && !on) continue;
    const member: GroupTabProject = {
      key: ref.projectKey,
      environment: ref.environment,
      path: ref.worktree ?? group?.path ?? projectPathOf(ref.environment, ref.projectKey),
      worktree: ref.worktree ?? null,
      name: project?.name ?? ref.projectKey,
      status: project?.status ?? "idle",
    };
    const existing = byId.get(id);
    if (existing !== undefined) {
      if (!existing.projects.some((m) => m.key === member.key && m.environment === member.environment)) existing.projects.push(member);
      if (on) existing.selected = true;
      continue;
    }
    const status =
      group !== null
        ? aggregateStatus([member.status, ...mix.projects.filter((p) => inGroupNamed(placeOf(p), p.key, group.name)).map((p) => p.status)])
        : member.status;
    const tab: GroupTab =
      bot !== null
        ? {
            id,
            groupName: null,
            name: bot.name,
            color: null,
            bot: { id: bot.id, environment: bot.environment, color: botColorOf(bot), avatar: bot.avatar },
            status: member.status,
            selected: on,
            projects: [member],
          }
        : {
            id,
            groupName: group?.name ?? null,
            name: group?.name ?? member.name,
            color: group?.color ?? null,
            status,
            selected: on,
            projects: [member],
          };
    byId.set(id, tab);
    tabs.push(tab);
  }
  return tabs.filter((t) => !isGroupAway(t.id));
}

function forgetProjectTabs() {
  const selected = projectKey === null ? null : projectPlace(projectKey);
  const isSelected = (ref: OrcaProjectRef) => projectKey !== null && sameProject(ref, projectKey, selected);
  const inClosedGroup = (ref: OrcaProjectRef) => closedGroupTabs.has(tabIdOfRef(ref));
  const hasProjectsIn = (env: string | null) => mix.projects.some((p) => placeOf(p) === env);
  const kept = openProjects.filter(
    (ref) =>
      isSelected(ref) ||
      (!inClosedGroup(ref) && (!listRead(ref.environment) || !hasProjectsIn(ref.environment) || mix.projects.some((p) => p.key === ref.projectKey && placeOf(p) === ref.environment))),
  );
  if (kept.length === openProjects.length) return;
  openProjects = kept;
  persistSelection();
}

function pickProjectOfGroupTab(tab: GroupTab): string {
  if (tab.groupName !== null) {
    const last = lastProjectInGroup.get(tab.id);
    if (
      last !== undefined &&
      (tab.projects.some((p) => p.key === last.projectKey && p.environment === last.environment) ||
        mix.projects.some((p) => p.key === last.projectKey && placeOf(p) === last.environment && inGroupNamed(placeOf(p), p.key, tab.groupName!)))
    ) {
      return last.projectKey;
    }
  }
  return tab.projects[0].key;
}

// The worktree a tab selects its project with: the one the tab's own reference names.
const pickWorktreeOfGroupTab = (tab: GroupTab): string | null => tab.projects.find((p) => p.key === pickProjectOfGroupTab(tab))?.worktree ?? null;

function visibleFeatureSnapshot(): Set<FeatureTabKind> {
  const out = new Set<FeatureTabKind>();
  for (const [kind, rootId] of Object.entries(FEATURE_ROOT_ID) as [FeatureTabKind, string][]) {
    if (!$(rootId).hidden) out.add(kind);
  }
  return out;
}

function syncFocusedScreen(wasVisible?: Set<FeatureTabKind>) {
  const all = allUnifiedTabs();
  const activeId = focusedGroupPane === "p2" && rightTabIds.length > 0 ? rightSelectedId : leftSelectedId;
  const activeTab = activeId === null ? null : (all.find((t) => t.id === activeId) ?? null);
  if (activeTab?.feature !== undefined) {
    const alreadyShown = wasVisible !== undefined ? wasVisible.has(activeTab.feature) : !$(FEATURE_ROOT_ID[activeTab.feature]).hidden;
    if (alreadyShown) {
      focusScreen(activeTab.feature);
    } else if (currentScreen() !== activeTab.feature) {
      setScreen(activeTab.feature, undefined, undefined, true);
    }
  } else {
    if (activeTab !== null) {
      const k = pickProjectOfGroupTab(activeTab);
      if (projectKey !== k) {
        projectKey = k;
        persistSelection();
      }
    }
    if (currentScreen() !== "orca") focusScreen("orca");
  }
}

function selectGroupTab(tab: GroupTab, paneId: GroupPaneId = "p1") {
  const dbPane = dbPaneOf();
  if (dbPane !== null && paneId === dbPane && tab.id !== featureTabId("database")) {
    const anchor = document.querySelector<HTMLElement>(`.orca-ptab[data-group-tab="${CSS.escape(tab.id)}"]`) ?? $("nav-database");
    if (confirmCloseDatabase(anchor, () => selectGroupTab(tab, paneId))) return;
  }
  if (tab.feature !== undefined) {
    // If the feature is already mounted and visible in a split pane, focus it without resetting sub-views (#new-mail, #slack-thread).
    if (!$(FEATURE_ROOT_ID[tab.feature]).hidden) {
      focusedGroupPane = paneId;
      if (paneId === "p2") rightSelectedId = tab.id;
      else leftSelectedId = tab.id;
      drawGroupPanes(allUnifiedTabs());
      focusScreen(tab.feature);
      return;
    }
    // Let setScreen() run DB discard confirmation before updating selected tab state in syncWorkspaceScreen().
    setScreen(tab.feature, undefined, undefined, true);
    return;
  }
  const apply = () => {
    focusedGroupPane = paneId;
    if (paneId === "p2") rightSelectedId = tab.id;
    else leftSelectedId = tab.id;
    const key = pickProjectOfGroupTab(tab);
    selectProject(key, pickWorktreeOfGroupTab(tab));
    if (tab.bot !== undefined && focusedTab(layoutOf(null, tab.id)) === null) {
      const chat = botChatsOf(tab.bot.environment, key).find((c) => c.bot.id === tab.bot!.id);
      if (chat !== undefined) {
        chooseTab(chat.id);
        draw();
      }
    }
  };
  if (currentScreen() !== "orca") {
    setScreen("orca", undefined, apply);
  } else apply();
}

function splitRightGroupTab(tabId: string) {
  const all = allUnifiedTabs();
  if (all.length < 2 || !all.some((t) => t.id === tabId)) return;
  if (dbPaneOf() === "p2" && tabId !== featureTabId("database")) {
    const anchor = document.querySelector<HTMLElement>(`.orca-ptab[data-group-tab="${CSS.escape(tabId)}"]`) ?? $("nav-database");
    if (confirmCloseDatabase(anchor, () => splitRightGroupTab(tabId))) return;
  }
  const wasVisible = visibleFeatureSnapshot();
  if (!rightTabIds.includes(tabId)) rightTabIds.push(tabId);
  rightSelectedId = tabId;
  focusedGroupPane = "p2";
  if (leftSelectedId === tabId) {
    const remainingLeft = all.find((t) => !rightTabIds.includes(t.id));
    leftSelectedId = remainingLeft?.id ?? null;
  }
  drawGroupPanes(allUnifiedTabs());
  syncFocusedScreen(wasVisible);
  draw();
}

function closeGroupTab(tab: GroupTab, _paneId: GroupPaneId = "p1") {
  if (tab.feature === "database") {
    const anchor = document.querySelector<HTMLElement>(`.orca-ptab[data-group-tab="${CSS.escape(tab.id)}"]`) ?? $("nav-database");
    if (confirmCloseDatabase(anchor, () => closeGroupTab(tab, _paneId))) return;
  }
  const wasVisible = visibleFeatureSnapshot();
  const shown = allUnifiedTabs();
  const wasInRight = rightTabIds.includes(tab.id);
  const paneList = wasInRight ? rightTabIds : shown.filter((t) => !rightTabIds.includes(t.id)).map((t) => t.id);
  const atInPane = paneList.indexOf(tab.id);
  const wasSelectedInPane = wasInRight ? rightSelectedId === tab.id : leftSelectedId === tab.id;

  if (wasInRight) {
    rightTabIds = rightTabIds.filter((id) => id !== tab.id);
  }
  if (tab.feature !== undefined) {
    openFeatureTabs = openFeatureTabs.filter((k) => k !== tab.feature);
    unifiedTabOrder = unifiedTabOrder.filter((id) => id !== tab.id);
  } else {
    // The streams of a project's bot chats end with its tab (A-66).
    for (const m of projectsOfGroupTab(tab)) closeBotChatsOf(m.environment, m.key, tab.bot?.id);
    // Not only the references the tab drew: a reference whose list is not read yet draws no tab, and would come back with the tab when the list is read.
    openProjects = openProjects.filter((p) => tabIdOfRef(p) !== tab.id);
    unifiedTabOrder = unifiedTabOrder.filter((id) => id !== tab.id);
    lastProjectInGroup.delete(tab.id);
    if (tab.groupName !== null) closedGroupTabs.add(tab.id);
  }

  const remainingAll = allUnifiedTabs();
  const remainingDev = groupTabs();
  const nextInPaneId = paneList[atInPane + 1] ?? paneList[atInPane - 1] ?? null;
  const remainingInPane = wasInRight ? rightTabIds : remainingAll.filter((t) => !rightTabIds.includes(t.id)).map((t) => t.id);
  const resolvedNext = nextInPaneId !== null && remainingInPane.includes(nextInPaneId) ? nextInPaneId : (remainingInPane[0] ?? null);

  if (wasInRight) {
    if (rightTabIds.length === 0) {
      rightSelectedId = null;
      focusedGroupPane = "p1";
    } else if (wasSelectedInPane) {
      rightSelectedId = resolvedNext;
    }
    if (tab.feature === undefined) {
      const nextRightDev = rightSelectedId !== null ? remainingAll.find((t) => t.id === rightSelectedId && t.feature === undefined) : undefined;
      const nextAnyDev = nextRightDev ?? remainingDev[0];
      projectKey = nextAnyDev !== undefined ? pickProjectOfGroupTab(nextAnyDev) : null;
      persistSelection();
    }
  } else if (wasSelectedInPane) {
    selectionSeq++;
    started = null;
    if (tab.feature === undefined) {
      // Prefer another development tab in this pane when closing a development tab, else keep empty dev workspace if no other dev tab exists.
      const nextDev = remainingAll.find((t) => t.id === resolvedNext && t.feature === undefined) ?? remainingAll.find((t) => !rightTabIds.includes(t.id) && t.feature === undefined);
      if (nextDev !== undefined) {
        leftSelectedId = nextDev.id;
        setProject(pickProjectOfGroupTab(nextDev), true, pickWorktreeOfGroupTab(nextDev));
      } else {
        leftSelectedId = null;
        projectKey = remainingDev[0] ? pickProjectOfGroupTab(remainingDev[0]) : null;
        persistSelection();
      }
    } else {
      leftSelectedId = resolvedNext;
    }
  } else if (tab.feature === undefined) {
    persistSelection();
  }

  // Collapse panes first so syncFocusedScreen reads the post-collapse active tab.
  drawGroupPanes(allUnifiedTabs());
  syncFocusedScreen(wasVisible);
  draw();
  if (tab.feature === undefined && tab.groupName !== null) deleteProjectGroup(tab.groupName).catch((e) => showFailure("orca", e));
}

// A-46: the red button of a group's window, once the owner agreed in the window, ends the group as the × of its tab does. The window is away already, so no pane holds the tab and no selection has to move off it.
function endGroupWindow(entry: PopoutTab) {
  if (entry.content.kind !== "group") return;
  const { groupName, projects } = entry.content;
  const id = entry.tab;
  openProjects = openProjects.filter((p) => tabIdOfRef(p) !== id);
  unifiedTabOrder = unifiedTabOrder.filter((x) => x !== id);
  lastProjectInGroup.delete(id);
  if (groupName !== null) closedGroupTabs.add(id);
  const selected = projectKey;
  if (selected !== null) {
    const place = projectPlace(selected);
    if (projects.some((ref) => sameProject(ref, selected, place))) {
      const next = groupTabs()[0];
      projectKey = next !== undefined ? pickProjectOfGroupTab(next) : null;
    }
  }
  persistSelection();
  if (currentScreen() !== "settings") drawGroupPanes(allUnifiedTabs());
  draw();
  if (groupName !== null) deleteProjectGroup(groupName).catch((e) => showFailure("orca", e));
}

function renameGroupTabId(oldId: string, newId: string) {
  if (oldId === newId) return;
  rightTabIds = rightTabIds.map((id) => (id === oldId ? newId : id));
  unifiedTabOrder = unifiedTabOrder.map((id) => (id === oldId ? newId : id));
  if (rightSelectedId === oldId) rightSelectedId = newId;
  if (leftSelectedId === oldId) leftSelectedId = newId;
  if (foldedBoxes.delete(oldId)) foldedBoxes.add(newId);
}

async function saveGroupEdit(tab: Pick<GroupTab, "groupName" | "projects">, name: string, color: string) {
  const trimmed = name.trim();
  if (tab.groupName !== null) {
    await updateProjectGroup(tab.groupName, name, color);
    if (trimmed !== "" && trimmed !== tab.groupName) {
      const oldId = `group:${tab.groupName}`;
      const newId = `group:${trimmed}`;
      renameGroupTabId(oldId, newId);
      const remembered = lastProjectInGroup.get(oldId);
      if (remembered !== undefined) {
        lastProjectInGroup.delete(oldId);
        lastProjectInGroup.set(newId, remembered);
      }
    }
    return;
  }
  const projects: GroupProject[] = tab.projects.flatMap((p) => (p.path === null ? [] : [{ environment: p.environment, path: p.path }]));
  if (projects.length === 0) throw "プロジェクトのパスが見つかりません";
  await createProjectGroup(name, color, projects);
  if (trimmed !== "") {
    const oldId = groupTabIdOf(null, tab.projects[0].environment, tab.projects[0].key);
    renameGroupTabId(oldId, `group:${trimmed}`);
    lastProjectInGroup.set(`group:${trimmed}`, { environment: tab.projects[0].environment, projectKey: tab.projects[0].key });
  }
}

// The window of a group cannot read or write the groups (A-58), so its title edit comes here: the screen saves it as the edit of the tab does, and gives the window the tab of the new name and color (A-46, #2159).
// A single project's window that was made a group becomes the group's window by `lookPopout` (#2069), whose draw the save has run when the Orca screen is shown, and is run here again.
async function editPopoutGroup(entry: PopoutTab, name: string, color: string) {
  if (entry.content.kind !== "group") return;
  const { groupName, projects } = entry.content;
  const members: GroupTabProject[] = projects.map((ref) => {
    const found = mix.projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment);
    return { key: ref.projectKey, environment: ref.environment, path: projectPathOf(ref.environment, ref.projectKey), worktree: ref.worktree ?? null, name: found?.name ?? ref.projectKey, status: found?.status ?? "idle" };
  });
  try {
    await saveGroupEdit({ groupName, projects: members }, name, color);
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  retitleGroupPopout(entry.tab, name, color);
  syncPopouts(lookPopout);
}

function reorderGroupTab(fromGroupId: string, targetPaneId: GroupPaneId, before: string | null) {
  const dbPane = dbPaneOf();
  if (dbPane !== null && dbPane === targetPaneId && fromGroupId !== featureTabId("database")) {
    const movedAcross = (targetPaneId === "p2") !== rightTabIds.includes(fromGroupId);
    if (movedAcross || targetPaneId === "p2") {
      const anchor = document.querySelector<HTMLElement>(`.orca-ptab[data-group-tab="${CSS.escape(fromGroupId)}"]`) ?? $("nav-database");
      if (confirmCloseDatabase(anchor, () => reorderGroupTab(fromGroupId, targetPaneId, before))) return;
    }
  }
  const wasVisible = visibleFeatureSnapshot();
  if (targetPaneId === "p2") {
    rightTabIds = rightTabIds.filter((id) => id !== fromGroupId);
    const idx = before === null ? rightTabIds.length : rightTabIds.indexOf(before);
    rightTabIds.splice(idx < 0 ? rightTabIds.length : idx, 0, fromGroupId);
    unifiedTabOrder = [...unifiedTabOrder.filter((id) => !rightTabIds.includes(id)), ...rightTabIds];
    rightSelectedId = fromGroupId;
    focusedGroupPane = "p2";
    if (leftSelectedId === fromGroupId) {
      const remLeft = allUnifiedTabs().find((t) => !rightTabIds.includes(t.id));
      leftSelectedId = remLeft?.id ?? null;
    }
    drawGroupPanes(allUnifiedTabs());
    syncFocusedScreen(wasVisible);
    draw();
    return;
  }
  const movedFromRight = rightTabIds.includes(fromGroupId);
  if (movedFromRight) {
    rightTabIds = rightTabIds.filter((id) => id !== fromGroupId);
    leftSelectedId = fromGroupId;
    focusedGroupPane = "p1";
  }
  const shown = allUnifiedTabs();
  const fromIdx = shown.findIndex((t) => t.id === fromGroupId);
  if (fromIdx >= 0) {
    const nextOrder = [...shown];
    const [moved] = nextOrder.splice(fromIdx, 1);
    const targetIdx = before === null ? nextOrder.length : nextOrder.findIndex((t) => t.id === before);
    nextOrder.splice(targetIdx < 0 ? nextOrder.length : targetIdx, 0, moved);
    unifiedTabOrder = nextOrder.map((t) => t.id);
    const placed = new Set<OrcaProjectRef>();
    const reordered: OrcaProjectRef[] = [];
    for (const g of nextOrder) {
      if (g.feature !== undefined) continue;
      for (const ref of openProjects) {
        if (!placed.has(ref) && tabIdOfRef(ref) === g.id) {
          placed.add(ref);
          reordered.push(ref);
        }
      }
    }
    for (const ref of openProjects) if (!placed.has(ref)) reordered.push(ref);
    openProjects = reordered;
    persistSelection();
  }
  drawGroupPanes(allUnifiedTabs());
  syncFocusedScreen(wasVisible);
  draw();
}

function openGroupTabMenu(tab: GroupTab, anchor: HTMLElement, paneId: GroupPaneId = "p1") {
  const item = (label: string, icon: string, pick: () => unknown, divider = false): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick, ...(divider ? { divider } : {}) });
  const leftCount = allUnifiedTabs().filter((t) => !rightTabIds.includes(t.id)).length;
  const canSplitRight = paneId === "p1" && leftCount >= 2;
  if (tab.feature !== undefined) {
    const items: MenuItem[] = [];
    if (canSplitRight) items.push(item("右に分割", COLUMNS_SVG, () => splitRightGroupTab(tab.id)));
    const feature = tab.feature;
    if (isPopoutFeature(feature)) items.push(item("別ウィンドウで開く", POPOUT_SVG, () => void popOutFeatureTab(feature)));
    items.push(item("閉じる", CLOSE_SVG, () => closeGroupTab(tab, paneId)));
    openMenu(anchor, items);
    return;
  }
  if (tab.bot !== undefined) {
    const items: MenuItem[] = [];
    if (canSplitRight) items.push(item("右に分割", COLUMNS_SVG, () => splitRightGroupTab(tab.id)));
    items.push(item("閉じる", CLOSE_SVG, () => closeGroupTab(tab, paneId)));
    openMenu(anchor, items);
    return;
  }
  const items: MenuItem[] = [];
  if (canSplitRight) items.push(item("右に分割", COLUMNS_SVG, () => splitRightGroupTab(tab.id)));
  items.push(
    item("別ウィンドウで開く", POPOUT_SVG, () => void popOutGroupTab(tab)),
    item("グループを編集", EDIT_SVG, () => openGroupEdit(tab, anchor, saveGroupEdit), true),
    item("閉じる", CLOSE_SVG, () => closeGroupTab(tab, paneId)),
  );
  openMenu(anchor, items);
}

// The refs of one project that make one tab of the upper row, taken before a move changes which tab each is in: a project with two worktrees in two groups has two refs, and a move takes only the one of the dragged tab.
function refsOfTab(srcEnv: string | null, srcKey: string, groupName: string | null): OrcaProjectRef[] {
  const id = groupTabIdOf(groupName, srcEnv, srcKey);
  return openProjects.filter((ref) => sameProject(ref, srcKey, srcEnv) && tabIdOfRef(ref) === id);
}

// The ref keeps its worktree only when that worktree is in another tab than the project's main worktree.
function movedRef(srcEnv: string | null, srcKey: string, srcPath: string): OrcaProjectRef {
  const worktree = scopeWorktree(srcEnv, srcKey, srcPath);
  return worktree === null ? { environment: srcEnv, projectKey: srcKey } : { environment: srcEnv, projectKey: srcKey, worktree };
}

function withMoved(rest: OrcaProjectRef[], moved: OrcaProjectRef, at: number): OrcaProjectRef[] {
  if (rest.some((ref) => sameProject(ref, moved.projectKey, moved.environment) && tabIdOfRef(ref) === tabIdOfRef(moved))) return rest;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

function preserveGroupSlot(oldGroupName: string | null, srcRefs: readonly OrcaProjectRef[]) {
  if (oldGroupName === null) return;
  const remaining = mix.projects.find((p) => groupOfProject(placeOf(p), p.key)?.name === oldGroupName);
  if (remaining === undefined) return;
  const hasOpen = openProjects.some((ref) => !srcRefs.includes(ref) && groupOfProject(ref.environment, ref.projectKey)?.name === oldGroupName);
  if (hasOpen) return;
  const idx = openProjects.findIndex((ref) => srcRefs.includes(ref));
  const keep: OrcaProjectRef = { environment: placeOf(remaining), projectKey: remaining.key };
  if (idx >= 0) openProjects = [...openProjects.slice(0, idx), keep, ...openProjects.slice(idx)];
  else openProjects = [...openProjects, keep];
}

// `keepSlot` is false for a project that is not a tab of the upper row (a card of the list): it leaves no slot of its old group behind, which `preserveGroupSlot` would open as a tab.
async function moveProjectToGroupTab(srcEnv: string | null, srcKey: string, srcPath: string, oldGroupName: string | null, target: GroupTab, tabId: string, keepSlot = true) {
  const srcRefs = refsOfTab(srcEnv, srcKey, oldGroupName);
  try {
    if (target.groupName !== null) {
      await addProjectToGroup(target.groupName, { environment: srcEnv, path: srcPath });
    } else {
      const dst = target.projects[0];
      if (dst === undefined || dst.path === null) return;
      await createProjectGroup(target.name, null, [
        { environment: dst.environment, path: dst.path },
        { environment: srcEnv, path: srcPath },
      ]);
    }
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  if (keepSlot) preserveGroupSlot(oldGroupName, srcRefs);
  const withoutSrc = openProjects.filter((ref) => !srcRefs.includes(ref));
  const moved = movedRef(srcEnv, srcKey, srcPath);
  const targetKeys = new Set(target.projects.map((p) => groupKey(p.environment, p.key)));
  let insertAt = withoutSrc.length;
  for (let i = withoutSrc.length - 1; i >= 0; i--) {
    if (targetKeys.has(groupKey(withoutSrc[i].environment, withoutSrc[i].projectKey))) {
      insertAt = i + 1;
      break;
    }
  }
  openProjects = withMoved(withoutSrc, moved, insertAt);
  selectionSeq++;
  started = null;
  setProject(srcKey, true, moved.worktree ?? null);
  chooseTab(tabId);
  draw();
}

async function detachProjectFromGroup(groupName: string, srcEnv: string | null, srcKey: string, srcPath: string, tabId: string) {
  const srcRefs = refsOfTab(srcEnv, srcKey, groupName);
  try {
    await removeProjectFromGroup(groupName, { environment: srcEnv, path: srcPath });
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  preserveGroupSlot(groupName, srcRefs);
  const rest = openProjects.filter((ref) => !srcRefs.includes(ref));
  const moved = movedRef(srcEnv, srcKey, srcPath);
  openProjects = withMoved(rest, moved, rest.length);
  selectionSeq++;
  started = null;
  setProject(srcKey, true, moved.worktree ?? null);
  chooseTab(tabId);
  draw();
}

function dropTabToGroupBar(gpaneId: string, tabId: string, x: number, y: number): GroupBarDrop | null {
  const hitBar = groupBars().find(({ bar }) => {
    const r = bar.getBoundingClientRect();
    return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  });
  if (hitBar === undefined) return null;
  const barRect = hitBar.bar.getBoundingClientRect();
  const sourceGt = groupTabOfPane(gpaneId);
  const dragged = (sourceGt !== null ? tabsOfGroupTab(sourceGt) : activeTabs()).find((t) => t.id === tabId);
  if (dragged === undefined) return null;
  const srcKey = dragged.projectKey;
  const srcEnv = dragged.environment;
  const srcGroup = groupOfTab(dragged);
  const srcPath = srcGroup?.path ?? projectPathOf(srcEnv, srcKey) ?? (dragged.path !== "" ? dragged.path : null);
  if (srcPath === null) return null;
  const srcTabId = groupTabIdOf(srcGroup?.name ?? null, srcEnv, srcKey);
  const shownTabs = groupTabs();
  const tabEls = [...hitBar.strip.querySelectorAll<HTMLElement>(".orca-ptab")];
  for (const el of tabEls) {
    const r = el.getBoundingClientRect();
    if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) continue;
    const targetId = el.dataset.groupTab;
    if (targetId === undefined || targetId === srcTabId) return null;
    const target = shownTabs.find((t) => t.id === targetId);
    if (target === undefined) return null;
    if (target.groupName === null && (target.projects[0]?.path ?? null) === null) return null;
    return {
      rect: r,
      run: () => void moveProjectToGroupTab(srcEnv, srcKey, srcPath, srcGroup?.name ?? null, target, tabId),
    };
  }
  if (srcGroup === null) return null;
  const last = tabEls[tabEls.length - 1]?.getBoundingClientRect();
  const rect = last !== undefined ? new DOMRect(last.right + 1, last.top + 2, 2, Math.max(4, last.height - 4)) : new DOMRect(barRect.left + 6, barRect.top + 6, 2, Math.max(4, barRect.height - 10));
  return {
    rect,
    line: true,
    run: () => void detachProjectFromGroup(srcGroup.name, srcEnv, srcKey, srcPath, tabId),
  };
}

function openProjectMenu(anchor: Element) {
  const rows = projectRows();
  const projects = [...rows.filter((p) => !isNotRunning(p)), ...rows.filter(isNotRunning)].map((p) => ({
    key: p.key,
    name: p.name,
    path: projectPathOf(placeOf(p), p.key),
    environment: placeOf(p),
    group: groupOfProject(placeOf(p), p.key),
    label: labelNode(placeOf(p), p.key),
    open: openProjects.some((o) => sameProject(o, p.key, placeOf(p))),
  }));
  const addEnvs = view !== null && view.target !== null && view.environments.includes(view.target) ? [view.target] : [];
  const bots = listedBots().map((b) => ({
    id: b.id,
    name: b.name,
    avatar: b.avatar,
    environment: b.environment,
    color: botColorOf(b),
  }));
  openProjectPicker(anchor, projects, (picked, groupName, popout) => void openPickedProjects(picked, groupName, anchor, popout), {
    multiple: true,
    editableLabels: true,
    recent: recentPickerRows(projects),
    groupName: freeGroupName,
    bots,
    pickBot: (picked) => {
      const target = listedBots().find((b) => b.id === picked.id && b.environment === picked.environment);
      if (target !== undefined) void openBotFromList(target, null);
    },
    addBot: () => openBotCreateModal(anchor instanceof HTMLElement ? anchor : $("orca-group-add")),
    worktreesOf: (p) => mix.worktrees.filter((w) => w.projectKey === p.key && placeOf(w) === p.environment).map((w) => ({ path: w.path, label: worktreeLabel(w) })),
    agentsOf: (p) => agentsOfPlace(p.environment),
    addProject: () => openAddProject(anchor, addEnvs, () => void load("full", true)),
  });
}

function freeGroupName(name: string) {
  const used = new Set([...projectGroupNames(), ...makingGroupNames]);
  let free = name;
  for (let n = 2; used.has(free); n++) free = `${name} ${n}`;
  return free;
}

// A project that shows on the screen is in a group at once, so that no list draws a project as "グループなし" (A-58). While the answer is awaited, and after a failure, the project is drawn as before.
function ensureGroup(environment: string | null, key: string, worktree: string | null = null) {
  if (!projectGroupsLoaded()) return;
  if (worktree !== null && botTabOfHome(environment, worktree, key) !== null) return;
  const id = groupKey(environment, key);
  if (groupOfProject(environment, key, worktree) !== null) {
    askedGroups.delete(id);
    return;
  }
  if (askedGroups.has(id) || !listRead(environment)) return;
  const project = mix.projects.find((p) => p.key === key && placeOf(p) === environment);
  const path = projectPathOf(environment, key);
  if (project === undefined || path === null) return;
  const name = freeGroupName(project.name);
  askedGroups.set(id, { environment, projectKey: key });
  makingGroupNames.add(name);
  createProjectGroup(name, null, [{ environment, path }])
    .catch((e) => showFailure("orca", e))
    .finally(() => makingGroupNames.delete(name));
}

// A session whose tab is gone (closed, or in a window of its own) is in a group too, because a closed tab dissolves its group while the session goes on.
function ensureGroups(sessions: Active[]) {
  for (const [id, ref] of askedGroups) if (groupOfProject(ref.environment, ref.projectKey) !== null) askedGroups.delete(id);
  for (const { tab } of sessions) if (tab.projectKey !== "") ensureGroup(tab.environment, tab.projectKey, tab.path !== "" ? tab.path : null);
}

async function openPickedProjects(picked: PickedProject[], groupName: string, anchor: Element, popout: boolean) {
  if (picked.length === 0) return;
  if (guardDbForProject(picked[0].key, () => void openPickedProjects(picked, groupName, anchor, popout))) return;
  const makes = picked.some((p) => p.fresh !== null);
  if (picked.length === 1 && !makes) {
    recordRecentProject(picked[0].environment, picked[0].key);
    selectProject(picked[0].key, picked[0].worktree);
    await launchPicked(picked, anchor);
    if (popout) await popOutPicked(picked[0]);
    return;
  }
  // The worktrees come first, and any failure opens nothing (a worktree already made stays).
  const made = await makeWorktrees(picked);
  if (made === null) return;
  const placed = picked.map((p, i) => ({ ...p, worktree: made[i] ?? p.worktree }));
  const members: GroupProject[] = [];
  for (const [i, p] of placed.entries()) {
    const path = made[i] ?? projectPathOf(p.environment, p.key);
    if (path === null) {
      showFailure("orca", "プロジェクトのパスが見つかりません");
      return;
    }
    members.push({ environment: p.environment, path });
  }
  try {
    await createProjectGroup(groupName, null, members);
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  for (const p of placed) recordRecentProject(p.environment, p.key);
  const refs = placed.map((p, i): OrcaProjectRef => {
    const scoped = made[i] === null ? null : scopeWorktree(p.environment, p.key, made[i]);
    return scoped === null ? { environment: p.environment, projectKey: p.key } : { environment: p.environment, projectKey: p.key, worktree: scoped };
  });
  openProjects = [...openProjects, ...refs.filter((r) => !openProjects.some((o) => sameProject(o, r.projectKey, r.environment) && tabIdOfRef(o) === tabIdOfRef(r)))];
  selectProject(placed[0].key, placed[0].worktree);
  await launchPicked(placed, anchor);
  if (popout) await popOutPicked(placed[0], groupTabIdOf(groupName, placed[0].environment, placed[0].key));
}

// The worktree of a row that asks for one is made with the project's main worktree as the repository, and the list is read again until it holds the new one, because the lists name the worktrees that a launch and a group start from. `null` is a failure, shown as a card; an entry is null for a row that makes none.
async function makeWorktrees(picked: PickedProject[]): Promise<(string | null)[] | null> {
  const made: (string | null)[] = [];
  for (const p of picked) {
    if (p.fresh === null) {
      made.push(null);
      continue;
    }
    const project = projectPathOf(p.environment, p.key);
    if (project === null) {
      showFailure("orca", "プロジェクトのパスが見つかりません");
      return null;
    }
    let path: string;
    try {
      path = await invoke("orca_worktree_create", { project, branch: p.fresh.branch, base: p.fresh.base, environment: p.environment });
    } catch (e) {
      showFailure("orca", e);
      return null;
    }
    made.push(path);
    if (!(await listsWorktree(p.environment, p.key, path))) {
      showFailure("orca", `${p.name} の新しいワークツリーが一覧に見つかりません`);
      return null;
    }
  }
  return made;
}

// What `reread` asks for, awaited. A streamed saved environment says its change by itself, so it is only waited for.
async function listsWorktree(environment: string | null, key: string, path: string): Promise<boolean> {
  const listed = () => mix.worktrees.some((w) => w.path === path && w.projectKey === key && placeOf(w) === environment);
  for (let n = 0; n < 10 && !listed(); n++) {
    if (n > 0) await sleep(300);
    if (!streaming()) await load("full", true);
    else if (environment === null) await loadHere(true);
  }
  return listed();
}

async function popOutPicked(first: PickedProject, tabId: string | null = null) {
  const tabs = groupTabs();
  const tab = tabs.find((t) => t.id === tabId) ?? tabs.find((t) => t.projects.some((p) => sameProject({ environment: p.environment, projectKey: p.key }, first.key, first.environment)));
  if (tab !== undefined) await popOutGroupTab(tab);
}

async function launchPicked(picked: PickedProject[], anchor: Element) {
  const steps = picked.flatMap((p) => p.kinds.map((kind) => ({ p, kind })));
  if (steps.length === 0 || busy || startWaits() || view === null) return;
  const seq = selectionSeq;
  busy = true;
  started = null;
  draw();
  let last: { launched: OrcaStarted; kind: StartKind; target: string | null } | null = null;
  try {
    for (const { p, kind } of steps) {
      const worktree = mix.worktrees.find((w) => w.path === p.worktree && w.projectKey === p.key && placeOf(w) === p.environment);
      if (worktree === undefined) {
        showFailure("orca", `${p.name} のワークツリーが見つかりません`);
        continue;
      }
      if (kind === "scratchpad") {
        // The plus of the upper row may have been drawn again since the modal was opened from it.
        if (await askScratchpad(anchor.isConnected ? anchor : (document.querySelector(".orca-pplus") ?? anchor), worktree.path, placeOf(worktree), worktree.projectKey)) last = null;
        continue;
      }
      const startKind: StartKind = kind === "claude" ? "claude" : kind === "terminal" ? "terminal" : "agent";
      const target = placeOf(worktree);
      try {
        last = { launched: await launchWorktree(startKind, worktree, kind.startsWith(AGENT_KIND) ? kind.slice(AGENT_KIND.length) : undefined), kind: startKind, target };
        reread(target);
      } catch (e) {
        showFailure("orca", e);
      }
    }
    // A selection made meanwhile is not left for the new tab.
    if (last !== null && selectionSeq === seq) {
      started = { kind: last.kind, paneKey: last.launched.paneKey, handle: last.launched.handle, target: last.target, until: Date.now() + START_WAIT_MS };
      claimStarted();
    }
  } finally {
    busy = false;
    draw();
  }
}

// A worktree that is in a tab of its own is that tab's, so the window that holds the project's main worktree is not its window.
function awayGroupId(place: string | null, key: string, worktree: string | null = null): string | null {
  const scoped = scopeWorktree(place, key, worktree);
  const grp = groupOfProject(place, key, scoped);
  const id = groupTabIdOf(grp?.name ?? null, place, key);
  if (isGroupAway(id)) return id;
  return scoped === null ? awayGroupForProject(place, key) : null;
}

function focusAwayGroup(key: string, worktree: string | null = null): boolean {
  const id = awayGroupId(projectPlace(key), key, worktree);
  return id !== null && focusPopout(id);
}

function guardDbForProject(key: string, run: () => void, worktree: string | null = null): boolean {
  const dbPane = dbPaneOf();
  if (dbPane === null) return false;
  const place = projectPlace(key);
  const gtId = groupTabIdOf(groupOfProject(place, key, scopeWorktree(place, key, worktree))?.name ?? null, place, key);
  const targetPane: GroupPaneId = rightTabIds.includes(gtId) ? "p2" : "p1";
  if (targetPane !== dbPane) return false;
  return confirmCloseDatabase($("nav-orca"), run);
}

function selectProject(key: string, worktree: string | null = null) {
  if (focusAwayGroup(key, worktree)) return;
  if (guardDbForProject(key, () => selectProject(key, worktree), worktree)) return;
  const apply = () => {
    selectionSeq++;
    started = null;
    setProject(key, true, worktree);
    draw();
  };
  if (currentScreen() !== "orca") {
    setScreen("orca", undefined, apply);
    return;
  }
  apply();
}

function selectSession(key: string, id: string, worktree: string | null = null) {
  if (focusAwayGroup(key, worktree)) return;
  if (guardDbForProject(key, () => selectSession(key, id, worktree), worktree)) return;
  const apply = () => {
    selectionSeq++;
    started = null;
    setProject(key, true, worktree);
    chooseTab(id);
    draw();
  };
  if (currentScreen() !== "orca") {
    setScreen("orca", undefined, apply);
    return;
  }
  apply();
}

function selectTab(id: string) {
  selectionSeq++;
  started = null;
  chooseTab(id);
  const tab = activeTabs().find((t) => t.id === id);
  if (tab !== undefined && tab.projectKey !== projectKey) setProject(tab.projectKey, true, worktreeOfTab(tab));
  draw();
}

function runPaneOpFor(gt: GroupTab, op: PaneOp | null) {
  if (view === null) return;
  const target = view.target;
  const { environment: place, project: layoutProject } = layoutKeyOfGroupTab(gt);
  const gtId = gt.id;
  const tabs = (): PaneTabs | null => {
    if (view === null || view.target !== target || view.state === "missing") return null;
    const current = groupTabs().find((t) => t.id === gtId);
    if (current === undefined) return null;
    const now = tabsOfGroupTab(current);
    const ids = now.map((t) => t.id);
    return { ids, away: awayOfGroupTab(current, ids), handles: Object.fromEntries(now.flatMap((t) => (t.handle === null ? [] : [[t.id, t.handle]]))) };
  };
  syncPanes(place, layoutProject, tabs, op, () => draw(), (e) => showFailure("orca", e));
}

function syncLayoutFor(gt: GroupTab, tabs: Tab[]) {
  if (view === null || view.state === "missing") return;
  const lk = layoutKeyOfGroupTab(gt);
  const members = projectsOfGroupTab(gt);
  if (!members.some((m) => listRead(m.environment) || mix.projects.some((p) => p.key === m.key && placeOf(p) === m.environment))) return;
  const ids = tabs.map((t) => t.id);
  if (needsSync(lk.environment, lk.project, ids, awayOfGroupTab(gt, ids))) runPaneOpFor(gt, null);
}

function runPaneOp(op: PaneOp | null) {
  const lk = activeLayoutKey();
  if (lk === null || view === null) return;
  const target = view.target;
  const { environment: place, project: layoutProject } = lk;
  const tabs = (): PaneTabs | null => {
    if (view === null || view.target !== target || view.state === "missing") return null;
    const cur = activeLayoutKey();
    if (cur === null || cur.environment !== place || cur.project !== layoutProject) return null;
    const now = activeTabs();
    const ids = now.map((t) => t.id);
    return { ids, away: activeAway(ids), handles: Object.fromEntries(now.flatMap((t) => (t.handle === null ? [] : [[t.id, t.handle]]))) };
  };
  syncPanes(place, layoutProject, tabs, op, () => draw(), (e) => showFailure("orca", e));
}

function chooseTab(id: string) {
  // A tab in a window of its own (A-46) is not in a pane: the window comes to the front.
  if (focusPopout(id)) return;
  const lk = activeLayoutKey();
  if (lk === null || view === null || selectedTab() === id) return;
  const op: PaneOp = { kind: "select", tab: id };
  applyLocal(lk.environment, lk.project, op);
  runPaneOp(op);
}

function focusPane(pane: string) {
  const lk = activeLayoutKey();
  const layout = currentLayout();
  if (lk === null || view === null || layout === null || layout.focus === pane || !panesOf(layout.root).some((p) => p.id === pane)) return;
  const op: PaneOp = { kind: "focus", pane };
  applyLocal(lk.environment, lk.project, op);
  runPaneOp(op);
  const tabId = selectedTab();
  const tab = tabId === null ? undefined : activeTabs().find((t) => t.id === tabId);
  if (tab !== undefined && tab.projectKey !== projectKey) setProject(tab.projectKey, true, worktreeOfTab(tab));
  draw();
}

function pickRow(r: OrcaRow) {
  setProject(r.projectKey, true, scopeWorktree(placeOf(r), r.projectKey, r.path !== "" ? r.path : null));
  chooseTab(rowTabId(r) ?? claudeTabId(r.paneKey!));
}

function pickTerminal(t: OrcaTerminal) {
  setProject(t.projectKey, true, scopeWorktree(placeOf(t), t.projectKey, t.path !== "" ? t.path : null));
  chooseTab(plainTabId(t.handle));
}

// A file in a window is closed by the page of its window, so it says no. A diff and a definition tab are closed here, whether a window shows them or not.
async function closeTab(tab: Tab): Promise<boolean> {
  if (closing.has(tab.id)) return false;
  closing.add(tab.id);
  draw();
  if (tab.kind === "file") {
    // A file is closed here once its typing is saved (a save that cannot be made keeps the tab, and its message was shown).
    await closeFile(tab.id);
    closing.delete(tab.id);
    draw();
    return false;
  }
  if (tab.kind === "botChat") {
    closeBotChat(tab.id);
    closing.delete(tab.id);
    draw();
    return true;
  }
  if (tab.kind === "diff" || tab.kind === "definition") {
    (tab.kind === "diff" ? closeDiff : closeDefinition)(tab.id);
    closing.delete(tab.id);
    draw();
    return true;
  }
  try {
    await invoke("orca_close", { handle: tab.handle!, environment: tab.environment });
  } catch (e) {
    showFailure("orca", e);
    closing.delete(tab.id);
    draw();
    // The terminal may be gone from Orca already: the list is read again, and the tab leaves only if the read no longer holds it.
    reread(tab.environment);
    return false;
  }
  closing.delete(tab.id);
  draw();
  // A streamed list says the close by itself.
  reread(tab.environment);
  return true;
}

function openTabMenu(anchor: Element, tab: string, pane: string) {
  const found = activeTabs().find((t) => t.id === tab);
  const file = found === undefined ? undefined : filesOf(found.environment, found.projectKey).find((f) => f.id === tab);
  const entry = found === undefined ? null : popoutTab(found, found.projectKey);
  openWorkTabMenu(anchor, {
    root: currentLayout()?.root ?? null,
    tab,
    pane,
    onSplit: runPaneOp,
    onPopout: entry !== null && found !== undefined ? () => void popOutTab(entry) : undefined,
    file,
    onCopyPath: (text, done) => void copyText(text, done),
  });
}

function popoutFilesOf(target: string | null, path: string, fallbackLabel: string): PopoutFiles | null {
  if (path === "") return null;
  const listed = mix.worktrees.find((w) => w.path === path && placeOf(w) === target);
  const git = listed !== undefined ? undefined : gitWorktrees.get(gitKey(target, path));
  const label = listed !== undefined ? worktreeLabel(listed) : git !== undefined ? git.label : fallbackLabel;
  const branch = listed !== undefined ? (listed.gitBranch !== "" && label === worktreeLabel(listed) ? listed.gitBranch : null) : git !== undefined && git.gitBranch !== "" && label === git.label ? git.gitBranch : null;
  return { path, label, branch };
}

function popoutTab(t: Tab, project: string): PopoutTab | null {
  const place = t.environment;
  const files = popoutFilesOf(t.environment, t.path, t.where);
  const doc = { tab: t.id, project, title: t.title, status: "done" as const, label: "", environment: t.environment, files };
  if (t.kind === "diff") {
    const d = diffsOf(place, project).find((x) => x.id === t.id);
    return d === undefined ? null : { ...doc, content: { kind: "diff", path: d.path, relative: d.relative, commit: d.commit } };
  }
  if (t.kind === "definition") {
    const d = definitionsOf(place, project).find((x) => x.id === t.id);
    if (d === undefined) return null;
    const { tab: _asked, ...query } = d.query;
    return { ...doc, content: { kind: "definition", ...query } };
  }
  if (t.kind === "file") {
    const f = filesOf(projectPlace(project), project).find((x) => x.id === t.id);
    if (f === undefined || (f.outside && f.server === null)) return null;
    const replyTerminal = previewReplyTarget(t.id);
    return { tab: t.id, project, title: t.title, status: "done", label: "", environment: t.environment, files, content: { kind: "file", path: f.path, relative: f.relative, server: f.outside ? f.server : null, ...(replyTerminal !== null ? { replyTerminal } : {}) } };
  }
  if ((t.kind !== "claude" && t.kind !== "plain") || t.handle === null) return null;
  const terminal = { handle: t.handle, path: t.path, stream: streamsEnvironment(t.environment), ended: isEnded(t) };
  return { tab: t.id, project, title: t.title, status: t.status, label: t.label, environment: t.environment, files, content: t.kind === "claude" ? { kind: "claude", ...terminal } : { kind: "terminal", ...terminal } };
}

// The tab of a window as the list has it now: its terminal is the one that stays when its id changes (a plain terminal where Claude starts). null when the list no longer has it; undefined when the list of its place cannot say.
function lookPopout(entry: PopoutTab): PopoutTab | null | undefined {
  if (entry.content.kind === "feature") return entry;
  if (entry.content.kind === "group") {
    const { groupId, groupName, projects, color: wasColor } = entry.content;
    const envs = new Set(projects.map((p) => p.environment));
    if ([...envs].some((env) => !listRead(env))) return undefined;
    let nextProjects = projects;
    let status: OrcaStatus = entry.status;
    if (groupName !== null) {
      const members = mix.projects.filter((p) => inGroupNamed(placeOf(p), p.key, groupName));
      if (members.length > 0) {
        nextProjects = members.map((p) => ({ environment: placeOf(p), projectKey: p.key }));
        status = aggregateStatus(members.map((p) => p.status));
      } else {
        const alive = projects.filter((ref) => mix.projects.some((p) => p.key === ref.projectKey && placeOf(p) === ref.environment));
        if (alive.length === 0) return null;
        nextProjects = alive;
        status = aggregateStatus(alive.map((ref) => mix.projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment)?.status ?? "idle"));
      }
    } else {
      const ref = projects[0];
      const found = ref ? mix.projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment) : undefined;
      if (found === undefined) return null;
      // The project of a single project's window joined a group (a start of another project in the window, A-46, #2069): the window becomes the window of that group, and it stays away from the main window's strip.
      // When a window holds that group's tab already, this one stays a single project's window until that one is closed: two windows never share a tab id.
      const joined = groupOfProject(ref.environment, ref.projectKey) ?? undefined;
      const id = joined === undefined ? null : groupTabIdOf(joined.name, ref.environment, ref.projectKey);
      if (joined !== undefined && id !== null && !isGroupAway(id)) {
        const group = lookPopout({ ...entry, tab: id, project: id, title: joined.name, environment: null, content: { kind: "group", groupId: id, groupName: joined.name, color: null, projects, streamed: entry.content.streamed } });
        // The tab of that group that the main window had selected leaves the strip, so the selection moves to the tab beside it, as a pop out does.
        if (group !== null && group !== undefined) {
          const wasVisible = visibleFeatureSnapshot();
          const shown = allUnifiedTabs();
          const gt = shown.find((t) => t.id === id);
          const inRight = rightTabIds.includes(id);
          const wasSelected = inRight ? rightSelectedId === id : leftSelectedId === id;
          if (inRight) rightTabIds = rightTabIds.filter((x) => x !== id);
          if (gt && wasSelected) {
            selectBesideGroupTab(gt, shown, inRight);
            drawGroupPanes(allUnifiedTabs());
            syncFocusedScreen(wasVisible);
          }
        }
        return group;
      }
      status = found.status;
    }
    const first = nextProjects[0];
    const firstPath = first ? projectPathOf(first.environment, first.projectKey) : null;
    const files = firstPath ? popoutFilesOf(first.environment, firstPath, entry.title) : entry.files;
    // A list that misses the group for a moment keeps the color the window had.
    const color = groupName === null ? null : (nextProjects.flatMap((ref) => groupsOfProject(mix.worktrees, ref.environment, ref.projectKey)).find((g) => g.name === groupName)?.color ?? wasColor);
    return {
      ...entry,
      status,
      label: STATUS_LABELS[status] ?? "",
      files,
      content: { kind: "group", groupId, groupName, color, projects: nextProjects, streamed: streamedOf(nextProjects) },
    };
  }
  // A file is no row of the list: its window holds it until it is closed.
  if (entry.content.kind === "file") {
    if (entry.files === null) return entry;
    const files = popoutFilesOf(entry.environment, entry.files.path, entry.files.label);
    return files !== null && files.label === entry.files.label && files.branch === entry.files.branch ? entry : { ...entry, files };
  }
  const documents = entry.content.kind === "diff" || entry.content.kind === "definition";
  // The list that can say is the one of the window's own place (`entry.environment`), not of the place of its project: a project that its list does not hold yet (the first read of this machine failed beside a saved environment's) is taken for the screen's target by `projectPlace`, and that list would end a window of the other place.
  // A diff and a definition tab are kept by this screen (not read from the list): the window follows the tab, which a new question of the definition tab changes; it is found by the place of its project, so it waits too while neither its place's list nor its project is read.
  if (documents ? !listRead(entry.environment) && !mix.projects.some((p) => p.key === entry.project) : !listRead(entry.environment)) return undefined;
  const tabs = tabsOf(entry.project, entry.environment);
  const handle = entry.content.kind === "claude" || entry.content.kind === "terminal" ? entry.content.handle : null;
  const found = tabs.find((t) => t.id === entry.tab) ?? (handle === null ? undefined : tabs.find((t) => t.handle === handle));
  return found === undefined ? null : popoutTab(found, entry.project);
}

const streamedOf = (refs: OrcaProjectRef[]) => [...new Set(refs.map((p) => p.environment))].filter(streamsEnvironment);

function groupPopoutTab(gt: GroupTab): PopoutTab | null {
  const members = projectsOfGroupTab(gt);
  const refs: OrcaProjectRef[] = (members.length > 0 ? members : gt.projects).map((p) => ({
    environment: p.environment,
    projectKey: p.key,
  }));
  if (refs.length === 0) return null;
  const groupId = gt.id;
  const first = refs[0];
  const environment = gt.groupName !== null ? null : first.environment;
  const project = gt.groupName !== null ? `group:${gt.groupName}` : first.projectKey;
  const firstPath = projectPathOf(first.environment, first.projectKey);
  const files = firstPath ? popoutFilesOf(first.environment, firstPath, gt.name) : null;
  return {
    tab: groupId,
    project,
    title: gt.name,
    status: gt.status,
    label: STATUS_LABELS[gt.status] ?? "",
    environment,
    files,
    content: {
      kind: "group",
      groupId,
      groupName: gt.groupName,
      color: gt.color,
      projects: refs,
      streamed: streamedOf(refs),
    },
  };
}

async function popOutGroupTab(gt: GroupTab, at: PopoutPosition | null = null) {
  const entry = groupPopoutTab(gt);
  if (entry === null) return;
  if (focusPopout(entry.tab)) return;
  const wasVisible = visibleFeatureSnapshot();
  const wasInRight = rightTabIds.includes(gt.id);
  const wasSelectedInPane = wasInRight ? rightSelectedId === gt.id : leftSelectedId === gt.id;
  if (wasInRight) rightTabIds = rightTabIds.filter((id) => id !== gt.id);
  if (wasSelectedInPane) selectBesideGroupTab(gt, allUnifiedTabs(), wasInRight);
  await popOut(entry, at);
  drawGroupPanes(allUnifiedTabs());
  syncFocusedScreen(wasVisible);
  draw();
}

function featurePopoutTab(kind: PopoutFeatureKind): PopoutTab {
  return {
    tab: featureTabId(kind),
    project: "__feature__",
    title: FEATURE_TAB_NAMES[kind],
    status: "done",
    label: "",
    environment: null,
    files: null,
    content: { kind: "feature", feature: kind },
  };
}

export async function popOutFeatureTab(kind: PopoutFeatureKind, at: PopoutPosition | null = null) {
  const entry = featurePopoutTab(kind);
  if (focusPopout(entry.tab)) return;
  // The changes gathered in a records tab live in this window's database.ts and are lost when the window is made (D-10).
  if (kind === "database" && confirmCloseDatabase($("nav-orca"), () => void popOutFeatureTab(kind, at))) return;
  const id = entry.tab;
  const wasVisible = visibleFeatureSnapshot();
  const shown = allUnifiedTabs();
  const gt = shown.find((t) => t.id === id);
  const wasInRight = rightTabIds.includes(id);
  const wasSelectedInPane = wasInRight ? rightSelectedId === id : leftSelectedId === id;
  openFeatureTabs = openFeatureTabs.filter((k) => k !== kind);
  if (wasInRight) rightTabIds = rightTabIds.filter((x) => x !== id);
  if (gt !== undefined && wasSelectedInPane) selectBesideGroupTab(gt, shown, wasInRight);
  const onSettings = currentScreen() === "settings";
  await popOut(entry, at);
  if (onSettings) return;
  drawGroupPanes(allUnifiedTabs());
  syncFocusedScreen(wasVisible);
  draw();
}

function returnFeatureTab(entry: PopoutTab) {
  if (entry.content.kind !== "feature") return;
  setScreen(entry.content.feature);
}

function selectBesideGroupTab(gt: GroupTab, shown: GroupTab[], inRight = false) {
  const paneTabs = shown.filter((t) => (inRight ? rightTabIds.includes(t.id) || t.id === gt.id : !rightTabIds.includes(t.id)));
  const remaining = paneTabs.filter((t) => t.id !== gt.id);
  selectionSeq++;
  started = null;
  const at = paneTabs.findIndex((t) => t.id === gt.id);
  const candidate = paneTabs[at + 1] ?? paneTabs[at - 1];
  const nextTab = candidate === undefined ? remaining[0] : (remaining.find((t) => t.id === candidate.id) ?? remaining[0]);
  if (inRight) {
    rightSelectedId = nextTab?.id ?? null;
    if (rightTabIds.length === 0) focusedGroupPane = "p1";
  } else {
    leftSelectedId = nextTab?.id ?? null;
  }
  if (nextTab === undefined) {
    const anyDev = shown.find((t) => t.id !== gt.id && t.feature === undefined);
    projectKey = anyDev ? pickProjectOfGroupTab(anyDev) : null;
  } else if (nextTab.feature === undefined) {
    projectKey = pickProjectOfGroupTab(nextTab);
  }
}

function returnGroupTab(entry: PopoutTab, select: boolean) {
  if (entry.content.kind !== "group") return;
  const restored = entry.content.projects;
  const isRestored = (p: OrcaProjectRef) => restored.some((r) => sameProject(p, r.projectKey, r.environment));
  const kept = openProjects.filter((p) => !isRestored(p));
  for (const ref of restored) {
    const existing = openProjects.find((p) => sameProject(p, ref.projectKey, ref.environment));
    kept.push(existing ?? { environment: ref.environment, projectKey: ref.projectKey });
  }
  openProjects = kept;
  const gtId = entry.content.groupId;
  unifiedTabOrder = [...unifiedTabOrder.filter((id) => id !== gtId), gtId];
  const groupName = entry.content.groupName;
  const first = entry.content.projects[0];
  if (!select) {
    if (projectKey === null && first !== undefined) projectKey = first.projectKey;
    persistSelection();
    if (currentScreen() !== "settings") drawGroupPanes(allUnifiedTabs());
    return;
  }
  if (select && first !== undefined && guardDbForProject(first.projectKey, () => returnGroupTab(entry, select))) return;
  const apply = () => {
    if (first !== undefined) {
      setProject(first.projectKey);
      const gtId = groupTabIdOf(groupName, first.environment, first.projectKey);
      if (rightTabIds.includes(gtId)) {
        rightSelectedId = gtId;
        focusedGroupPane = "p2";
      } else {
        leftSelectedId = gtId;
        focusedGroupPane = "p1";
      }
    }
    draw();
  };
  if (currentScreen() !== "orca") setScreen("orca", undefined, apply);
  else apply();
}

// A file is saved first, as a close saves it, and leaves the editor of this page (the page of the window opens it again, A-46): a save that failed or was refused keeps the tab in its pane.
async function popOutTab(entry: PopoutTab, at: import("./bindings/PopoutPosition").PopoutPosition | null = null) {
  if (entry.content.kind === "file" && !((await saveFile(entry.tab)) && (await closeFile(entry.tab)))) return;
  await popOut(entry, at);
}

// A file that a window holds is not opened a second time: the id of its tab is given, and `chooseTab` brings the window to the front.
function openEditorFile(target: string | null, project: string, path: string, relative: string, outside: string | null = null, id?: string) {
  return awayFile(target, project, path, relative, outside !== null) ?? openFileHere(target, project, path, relative, outside, id);
}

function askPopoutDefinition(query: DefinitionQuery) {
  if (view === null) return;
  if (inActiveGroup(query.project, query.target)) askDefinition(query);
  else {
    openDefinition(query);
    draw();
  }
}

function openPopoutPlace(place: DefinitionOpen) {
  if (view === null) return;
  if (inActiveGroup(place.query.project, place.query.target)) return openPlace(place);
  const { query, path, outside, line, character } = place;
  const id = openEditorFile(query.target, query.project, query.path, path, outside ? query.server : null);
  if (focusPopout(id)) return;
  draw();
  goTo(id, line, character);
}

function openPopoutFile(entry: PopoutTab, path: string, relative: string) {
  if (view === null) return;
  const id = openEditorFile(entry.environment, entry.project, path, relative);
  if (focusPopout(id)) return;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function openPopoutDiff(entry: PopoutTab, path: string, relative: string, commit: DiffCommit | null) {
  if (view === null) return;
  const id = openDiffTab(entry.environment, entry.project, path, relative, commit);
  if (focusPopout(id)) return;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function popoutBranchSwitched(entry: PopoutTab, path: string, branch: string) {
  const git = gitWorktrees.get(gitKey(entry.environment, path));
  if (git !== undefined) git.gitBranch = branch;
  rereadTabs();
  void refreshOrca(true);
}

function popoutWorktreePicked(entry: PopoutTab, path: string, name: string, gitBranch: string) {
  const listed = mix.worktrees.find((w) => w.path === path && placeOf(w) === entry.environment);
  if (listed === undefined) {
    const projectName = mix.projects.find((p) => p.key === entry.project)?.name ?? "";
    const label = worktreeLabel({ repo: projectName, branch: name });
    gitWorktrees.set(gitKey(entry.environment, path), { project: entry.project, target: entry.environment, path, label, gitBranch });
  }
}

function popoutFilesDeleted(entry: PopoutTab, path: string, deleted: OrcaDeleteEntry[]) {
  let closed = false;
  for (const { relative, folder } of deleted) closed = discardFiles(entry.environment, entry.project, path, relative, folder) || closed;
  if (closed) draw();
}

function popoutFileMoved(entry: PopoutTab, path: string, from: string, to: string) {
  void holdFiles(entry.environment, entry.project, path, from).then((release) => {
    if (release(to)) draw();
  });
}

function reopenFile(entry: PopoutTab) {
  if (entry.content.kind === "file") {
    const id = openEditorFile(entry.environment, entry.project, entry.content.path, entry.content.relative, entry.content.server, entry.tab);
    setPreviewReplyTarget(id, entry.content.replyTerminal ?? null);
  }
}

async function closeWindowTab(project: string, id: string) {
  const tab = tabsOf(project).find((t) => t.id === id);
  return tab === undefined || closeTab(tab);
}

async function ensureInGroup(fromKey: string, fromEnv: string | null, targetKey: string | null, targetEnv: string | null, fallbackPath: string) {
  if (targetKey !== null && fromKey === targetKey && fromEnv === targetEnv) return;
  const fromGroup = groupOfProject(fromEnv, fromKey);
  const targetGroup = targetKey !== null ? groupOfProject(targetEnv, targetKey) : null;
  const targetPath = targetGroup?.path ?? (targetKey !== null ? projectPathOf(targetEnv, targetKey) : null) ?? fallbackPath;
  if (fromGroup !== null) {
    if (targetGroup?.name === fromGroup.name) return;
    await addProjectToGroup(fromGroup.name, { environment: targetEnv, path: targetPath });
    return;
  }
  const fromPath = projectPathOf(fromEnv, fromKey);
  if (fromPath === null) return;
  const fromName = mix.projects.find((p) => p.key === fromKey && placeOf(p) === fromEnv)?.name ?? fromKey;
  await createProjectGroup(fromName, null, [
    { environment: fromEnv, path: fromPath },
    { environment: targetEnv, path: targetPath },
  ]);
}

async function ensureInCurrentGroup(targetKey: string, targetEnv: string | null, fallbackPath: string) {
  if (projectKey === null) return;
  await ensureInGroup(projectKey, projectPlace(projectKey), targetKey, targetEnv, fallbackPath);
}

// The group of the project is changed by Rust before this event (A-59, #2441): the tab opens, and the selection stays.
function handleTeammateStarted(payload: TeammateStarted) {
  if (!payload.callerTerminal) return;
  const targetEnv = payload.environment ?? null;
  const cleanPath = payload.project.replace(/\/+$/, "") || "/";
  const targetWorktree = mix.worktrees.find((w) => placeOf(w) === targetEnv && (w.path.replace(/\/+$/, "") || "/") === cleanPath && w.projectKey !== "");
  const targetKey = targetWorktree?.projectKey ?? null;
  if (targetKey === null || openProjects.some((p) => sameProject(p, targetKey, targetEnv))) return;
  openProjects = [...openProjects, { environment: targetEnv, projectKey: targetKey }];
  persistSelection();
  draw();
}

// A selection made meanwhile leaves the file made and not opened. It answers when the popover is gone: true when the file was opened and selected, false when the popover was dismissed (a press elsewhere, Escape, 「やめる」) or the file was not opened.
function askScratchpad(anchor: Element, path: string, environment: string | null, targetKey: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (view === null || projectKey === null) {
      resolve(false);
      return;
    }
    const seq = selectionSeq;
    // The popover handed a file over: its closing is then not a dismissal.
    let made = false;
    const gone = new MutationObserver(() => {
      if (made || anchor.hasAttribute("aria-expanded")) return;
      gone.disconnect();
      resolve(false);
    });
    openScratchpad(anchor, { path, environment }, (file) => {
      made = true;
      void (async () => {
        let opened = false;
        try {
          if (selectionSeq !== seq) return;
          try {
            await ensureInCurrentGroup(targetKey, environment, path);
          } catch (e) {
            showFailure("orca", e);
          }
          if (selectionSeq !== seq) return;
          started = null;
          const id = openEditorFile(environment, targetKey, path, file);
          chooseTab(id);
          draw();
          rereadScratchpad(environment, path);
          opened = true;
        } finally {
          gone.disconnect();
          resolve(opened);
        }
      })();
    });
    // The menu sets `aria-expanded` on its anchor and takes it off when it closes (menu.ts).
    gone.observe(anchor, { attributes: true, attributeFilter: ["aria-expanded"] });
  });
}

// Claude starts with no first prompt: the user types it in the terminal.
function start(kind: StartKind, worktree: OrcaWorktree, agent?: string) {
  return startWorkSession(kind, worktree, agent, {
    canStart: () => !busy && !startWaits() && view !== null,
    seq: () => selectionSeq,
    setBusy: (v) => {
      busy = v;
    },
    clearFollow: () => {
      started = null;
    },
    draw,
    afterLaunch: async (launched, k, wt, stillSelected) => {
      const target = placeOf(wt);
      if (stillSelected()) {
        try {
          await ensureInCurrentGroup(wt.projectKey, target, wt.path);
        } catch (e) {
          showFailure("orca", e);
        }
      }
      // A selection made while the start was on its way is not left for the new tab.
      if (stillSelected()) {
        started = { kind: k, paneKey: launched.paneKey, handle: launched.handle, target, until: Date.now() + START_WAIT_MS };
        // A streamed list that held the new tab before this reply came is matched now; no event is to come for it.
        claimStarted();
      }
      reread(target);
    },
    onError: (e) => showFailure("orca", e),
  });
}

// A-34: the Claude tab that the language server part started in the worktree of `target` (or found again, which Rust answers when the tab of that worktree and language is still listed). The list is read at once, so a new tab appears and an old one is selected again.
function followLsp(launched: OrcaStarted, target: string | null) {
  started = { kind: "claude", paneKey: launched.paneKey, handle: launched.handle, target, until: Date.now() + START_WAIT_MS };
  claimStarted();
  reread(target);
}

function pressRailTool(zone: "top" | "bottom", next: FilesMode) {
  toggleRailMode(zone, next);
  draw();
  focusRail(next);
}

function pressAuxRailTool(paneId: GroupPaneId, zone: RailZone, next: FilesMode) {
  if (focusedGroupPane !== paneId) {
    focusedGroupPane = paneId;
    drawGroupPanes(allUnifiedTabs());
    syncFocusedScreen();
  }
  if (!isRailModeActive(next)) toggleRailMode(zone, next);
  draw();
  focusRail(next);
}

export function syncAppListToggle() {
  const button = $("app-list-toggle");
  button.hidden = listOpen || currentScreen() !== "settings";
  drawListToggle(button, listOpen);
}

// The divider's ratio is kept, so the list opens at the width it had. The pressed button is hidden by it, so the focus goes on to the button that is shown now.
function toggleList() {
  const focused = document.activeElement?.classList.contains("list-toggle") ?? false;
  listOpen = !listOpen;
  if (!listOpen) {
    closeUsagePopup();
    closeGroupEdit();
  }
  $("orca-list").hidden = !listOpen;
  $("orca-split").hidden = !listOpen;
  document.body.classList.toggle("list-closed", !listOpen);
  // The event notices of C-8 are drawn in the left pane while it is open and at the bottom right while it is closed (`ts/calendar-notice.ts`).
  document.dispatchEvent(new Event("list-toggle"));
  drawListToggle($("orca-list-toggle"), listOpen);
  syncAppListToggle();
  draw();
  if (focused) {
    const next = listOpen ? "orca-list-toggle" : currentScreen() === "settings" ? "app-list-toggle" : "orca-ptab-list-toggle";
    $(next).focus({ preventScroll: true });
  }
}

export function initOrca() {
  // Not at the top of the module: a popout window imports this module too, and a window that holds a target answers every request first, here with 「一覧をまだ読めていません」 (#2510).
  registerDraftTarget("preview-open", {
    names: ["path", "relative", "terminal", "environment"],
    isOpen: () => true,
    // The target only takes a request: a read holds nothing.
    read: () => ({ path: "", relative: "", terminal: "", environment: "" }),
    write: openPreview,
  });
  registerDraftTarget("terminal-open", {
    names: ["path", "command", "environment"],
    isOpen: () => true,
    read: () => ({ path: "", command: "", environment: "" }),
    write: openTerminal,
  });
  registerDraftTarget("release-open", {
    names: ["terminal", "environment"],
    isOpen: () => true,
    read: () => ({ terminal: "", environment: "" }),
    write: openRelease,
  });
  initStartMenu({
    places: () => (view === null || view.state === "missing" ? [] : [null, ...(view.target !== null && view.environments.includes(view.target) ? [view.target] : [])]),
    listShown,
    selected: () => (view === null ? null : projectKey),
    active: () => activeProject(activeTabs()),
    projectName: (key, environment) => mix.projects.find((p) => p.key === key && placeOf(p) === environment)?.name ?? key,
    projects: () =>
      [...projectRows().filter((p) => !isNotRunning(p)), ...projectRows().filter(isNotRunning)].map((p) => ({
        key: p.key,
        name: p.name,
        path: projectPathOf(placeOf(p), p.key),
        environment: placeOf(p),
        group: groupOfProject(placeOf(p), p.key),
        label: labelNode(placeOf(p), p.key),
      })),
    recent: recentPickerRows,
    recordRecent: recordRecentProject,
    worktrees: (key, environment) => (view === null ? null : mix.worktrees.filter((w) => w.projectKey === key && placeOf(w) === environment)),
    start: (kind, worktree, agent) => void start(kind, worktree, agent),
    scratchpad: (anchor, w, targetKey) => void askScratchpad(anchor, w.path, placeOf(w), targetKey),
    readFailed: (place, error) => (readFailed(place) ? logError("orca", error) : showFailure("orca", error)),
  });
  initOrcaTerminal(
    (e) => showFailure("orca", e),
    (source, uri) => void openTerminalLink(source, uri, terminalOpenHandlers).catch((e) => showFailure("orca", e)),
    (source, target, action) => void openTerminalPath(source, target, action, terminalOpenHandlers).catch((e) => showFailure("orca", e)),
  );
  initPeek(statusIcon, selectSession);
  initPopout({
    changed: draw,
    close: closeWindowTab,
    reopen: reopenFile,
    returnGroup: returnGroupTab,
    endGroup: endGroupWindow,
    returnFeature: returnFeatureTab,
    definition: askPopoutDefinition,
    place: openPopoutPlace,
    openFile: openPopoutFile,
    openDiff: openPopoutDiff,
    branchSwitched: popoutBranchSwitched,
    worktreePicked: popoutWorktreePicked,
    filesDeleted: popoutFilesDeleted,
    fileMoved: popoutFileMoved,
    groupEdit: (entry, name, color) => void editPopoutGroup(entry, name, color),
    railSet: (top, bottom) => {
      const prev = railLayout();
      railApplied = true;
      setRailLayout(top, bottom);
      const next = railLayout();
      let moved = false;
      for (const mode of prev.top) {
        if (next.bottom.includes(mode)) {
          moveRailMode(mode, "top", "bottom");
          moved = true;
        }
      }
      for (const mode of prev.bottom) {
        if (next.top.includes(mode)) {
          moveRailMode(mode, "bottom", "top");
          moved = true;
        }
      }
      if (moved) draw();
      persistRailOnly();
    },
    lspChanged: ({ target, project }) => resolveServers(target, project),
    lspStarted: followLsp,
    failed: (e) => showFailure("orca", e),
  });
  initSplit($("app-body"), $("orca-split"), { side: "left", min: 0.15, max: 0.5, initial: 0.19, property: "--list-w" });
  initOrcaFileSplits($("orca-session"));
  initBotPanel({
    redraw: draw,
    pathOf: (bot) => homeOf(bot)?.path ?? null,
    openFile: openBotFile,
    closeHome: closeBotHome,
    projects: (environment) => mix.projects.filter((p) => placeOf(p) === environment).map((p) => ({ key: p.key, name: p.name })),
  });
  initOrcaEditor({
    changed: draw,
    error: (e) => showFailure("orca", e),
    definition: askDefinition,
    serve: (target, project, path, server) => void ensureServer({ target, project, path }, server),
    mayAsk,
    closePreviewTab: (id) => {
      void closeFile(id).then(() => draw());
    },
  });
  initLsp({ changed: ({ target, project }) => resolveServers(target, project), started: followLsp });
  initDefinition({ open: openPlace });
  initSessions();
  initOrcaFiles({ open: (relative, here) => openFile(relative, here), diff: (relative, here) => openDiff(relative, null, here), commitDiff: (relative, commit, here) => openDiff(relative, commit, here),
    // A-25: after the app's own switch the tabs shown are read again with the tree, and the list (a streamed one is read again by Rust, which the switch told).
    // A git worktree that Orca's list lacks is on the branch the switch made, which the list cannot say.
    switched: (here, branch) => {
      const git = gitWorktrees.get(gitKey(here.target, here.path));
      if (git !== undefined) git.gitBranch = branch;
      rereadTabs();
      void refreshOrca(true);
    },
    // One that Orca's list lacks is named after the project and its folder.
    picked: (here, worktree) => {
      if (projectKey === null) return;
      const listed = mix.worktrees.find((w) => w.path === worktree.path && placeOf(w) === here.target);
      const name = mix.projects.find((p) => p.key === here.project && placeOf(p) === here.target)?.name ?? "";
      const label = listed !== undefined ? worktreeLabel(listed) : worktreeLabel({ repo: name, branch: worktree.name });
      if (listed === undefined) gitWorktrees.set(gitKey(here.target, worktree.path), { project: here.project, target: here.target, path: worktree.path, label, gitBranch: worktree.gitBranch });
      pickedWorktrees.set(projectOptionId(here.target, here.project), { tab: selectedTab() ?? "", path: worktree.path, label });
      draw();
    },
    read: (here, read) => {
      for (const [key, git] of gitWorktrees) {
        if (git.project === here.project && git.target === here.target && !read.some((w) => w.path === git.path)) gitWorktrees.delete(key);
      }
    },
    moved: rereadTabs,
    watching: () => {
      watchFiles();
    },
    // One draw for the whole delete, not one for each entry whose tabs closed.
    deleted: (here, deleted) => {
      let closed = false;
      for (const { relative, folder } of deleted) closed = discardFiles(here.target, here.project, here.path, relative, folder) || closed;
      if (closed) draw();
    },
    // A-18: the tabs of the files that a move takes along wait with their saves, and take the new path (and the new name of the tab) when it is done.
    moving: async (here, relative) => {
      const release = await holdFiles(here.target, here.project, here.path, relative);
      return (to) => {
        if (to !== null) movePopoutFiles(here.target, here.project, here.path, relative, to);
        if (release(to)) draw();
      };
    },
    onModesChange: syncRailPressed,
  });
  initOrcaRail({
    press: (zone, mode) => pressRailTool(zone, mode),
    reorder: (_layout, moved) => {
      railApplied = true;
      if (moved) {
        moveRailMode(moved.mode, moved.from, moved.to);
        draw();
      }
      persistSelection();
    },
  });
  let clock: number | null = null;
  const onVisible = () => {
    drawBadge();
    // The clock does not draw the list (`tickTimes`), so it is drawn once here, as the window comes back.
    if (listOpen) drawFeed();
    refresh();
    watchFiles();
  };
  whileOn(
    "orca",
    () => {
      clock = window.setInterval(refresh, (1000 * shownMs()) / SHOWN_MS);
      document.addEventListener("visibilitychange", onVisible);
      drawBadge();
      if (currentScreen() === "orca") {
        readAgents(true);
        void maybeRestoreSelection();
      }
      void load("full");
    },
    () => {
      if (clock !== null) window.clearInterval(clock);
      clock = null;
      document.removeEventListener("visibilitychange", onVisible);
      loadSeq++;
      loading = false;
      syncStream();
      workingCount = 0;
      hereWorking = 0;
      waitingCount = 0;
      notified.clear();
      drawBadge();
    },
  );
  // The files and the history of the file pane are read again when the app is activated (A-18, A-27), and by the clock (`refresh`), as nothing watches the disk.
  window.addEventListener("focus", () => shown() && refreshFiles());
  const toggle = listToggle("プロジェクト一覧", toggleList);
  toggle.id = "orca-list-toggle";
  drawListToggle(toggle, listOpen);
  $("orca-header").prepend(toggle);
  $("app-list-toggle").onclick = toggleList;
  const groupAdd = $("orca-group-add");
  groupAdd.onclick = () => {
    openMenu(groupAdd, [
      {
        label: "グループを追加",
        color: "var(--accent)",
        icon: FOLDER_SVG,
        current: false,
        pick: () => {
          openGroupCreate(groupAdd, async (name, color) => {
            await createProjectGroup(name, color, []);
          });
        },
      },
      {
        label: "ボットを作る",
        color: "var(--accent)",
        icon: BOT_SVG,
        current: false,
        pick: () => openBotCreateModal(groupAdd),
      },
    ]);
  };
  syncAppListToggle();
  initGroupTree($("orca-gpanes"), {
    select: selectGroupTab,
    close: closeGroupTab,
    focusPane: (paneId) => {
      if (focusedGroupPane === paneId) return;
      focusedGroupPane = paneId;
      drawGroupPanes(allUnifiedTabs());
      syncFocusedScreen();
      draw();
    },
    plus: (anchor) => openProjectMenu(anchor),
    list: toggleList,
    edit: (tab, anchor) => openGroupEdit(tab, anchor, saveGroupEdit),
    menu: openGroupTabMenu,
    reorder: reorderGroupTab,
    splitRight: splitRightGroupTab,
    popoutAt: (id, at) => {
      const gt = allUnifiedTabs().find((t) => t.id === id);
      if (gt === undefined) return;
      if (gt.feature !== undefined) {
        if (isPopoutFeature(gt.feature)) void popOutFeatureTab(gt.feature, at);
        return;
      }
      void popOutGroupTab(gt, at);
    },
  });
  groupTreeReady = true;
  syncWorkspaceScreen(currentScreen());
  onProjectLabelsChange(() => {
    if (listOpen) drawFeed();
  });
  onProjectGroupsChange(() => {
    // A closed tab ends with its group. While a list of an open project is not read, the groups of its projects cannot be told, so none ends.
    if (openProjects.every((ref) => listRead(ref.environment))) {
      const names = new Set(mix.projects.flatMap((p) => groupsOfProject(mix.worktrees, placeOf(p), p.key).map((g) => `group:${g.name}`)));
      for (const id of closedGroupTabs) if (!names.has(id)) closedGroupTabs.delete(id);
    }
    if (!listShown() && !listOpen) return;
    draw();
  });
  initProjectGroups();
  window.__TAURI__.event
    .listen<TeammateStarted>("teammate-started", ({ payload }) => {
      handleTeammateStarted(payload);
    })
    .catch((e) => logError("orca", e));
  void loadProjectLabels();
  void loadTitles();
  void maybeRestoreSelection();
}
