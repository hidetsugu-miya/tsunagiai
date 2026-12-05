// The Orca screen (A-6, A-8, A-12, A-16, A-17, A-18, A-27, A-57, A-58): two panes, and the file pane on the right (orca-files.ts, with the history of A-27 in orca-history.ts) when it is shown. The list pane shows the working sessions grouped by project group (A-8, A-58), newest change first, with stopped projects collapsed at the bottom;
// the right side has a row of tabs of the open groups / projects over the work pane and the file pane (A-57, A-58, orca-project-tabs.ts; the `+` opens the project picker), and the work pane has the sessions of the selected group/project as tabs, and each tab is a terminal (orca-terminal.ts). The work pane is split into panes (A-17), each with its tabs and its terminal; Rust holds how it is split for each project or group (orca-panes.ts), and the selected tab is the one shown in the pane that has the focus.
// A file opened from the file pane is a tab of the strip too, with its editor (orca-editor.ts) in the pane where a terminal would be, and so is the difference of a file from HEAD (A-24, orca-diff.ts), from the menu of the file's row, or of a file of a commit (A-27), from the history, and the definition of a name of the editor (A-34, orca-definition.ts), one tab for a project, that opens in a pane under the pane of the editor, and so are a table and the SQL of a database from the database part of the file pane (A-43, orca-database-tabs.ts).
// The plus right after the tabs of a pane's strip starts Claude or another AI CLI of the place (A-16), or opens a terminal, in a worktree of the selected project, and the new tab is selected once it is listed. Nothing about a session is kept here.
// A saved environment streams the list (`orca_stream_open`: Orca sends each change, and Rust reads the worktrees again every 10 seconds and after a switch of the branch) and nothing here reads it by the clock. This machine's Orca streams it too once the owner has paired the app with it (the card 「このマシンの Orca」 of the settings, `ts/orca-pairing-settings.ts`, which calls `pairingChanged`), also while a saved environment is the target: each place has its stream (A-33);
// without a pairing, or while its stream cannot connect, this machine's list is read every 10 seconds while the screen is shown and every 60 seconds otherwise, one read at a time, and its terminals are mirrors,
// and no more once the `orca` command was found missing (showing the screen reads again). Only the first read, the screen being shown, a change of the target and a read after a failure ask for the environments.
// The sidebar button's count is the agents that wait for the user plus the notices: the agents that stopped (done, failed, interrupted) while the app ran, until their session is shown on this screen, they run again or they leave the list (the first read of a target only sets the base).
// While an agent works, the button's icon is yellow and fades slowly; the number that work is only in the button's label.
// While the screen is shown and the window is not hidden, the clock also reads again, every 10 seconds, the files and differences that the panes show, and, while the file pane is shown, what the file pane shows (`rereadFiles`; A-18, A-24, A-27), without a word; the files and the tree of a worktree whose disk is watched and ready (`orca-watch.ts`, A-18) are read when the watch tells a change, not by the clock, which asks only the marks of the tree (A-39).
// A read in the background swaps the rows in place: the selection and the scroll position stay, and `show()` is never called by it.
import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import type { GroupProject } from "./bindings/GroupProject";
import type { OrcaAgent } from "./bindings/OrcaAgent";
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
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import type { PopoutFiles } from "./bindings/PopoutFiles";
import type { PopoutTab } from "./bindings/PopoutTab";
import type { TeammateStarted } from "./bindings/TeammateStarted";
import { closeUsagePopup } from "./ai-usage-tiles.js";
import { $, composing, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { AGENT_SVG, CHEVRON_SVG, CLAUDE_SVG, CLOSE_SVG, COLUMNS_SVG, COPY_PATH_SVG, EDIT_SVG, POPOUT_SVG, ROWS_SVG, SCRATCHPAD_SVG, TERMINAL_SVG, withClass } from "./icons.js";
import { invoke } from "./ipc.js";
import { drawListToggle, listToggle } from "./list-toggle.js";
import { closeMenu, type MenuItem, openMenu, showMenu } from "./menu.js";
import { screenOn, whileOn } from "./menu-state.js";
import { confirmCloseDraft } from "./hint.js";
import { currentScreen, setScreen } from "./nav.js";
import { closeDefinition, type DefinitionOpen, type DefinitionQuery, definitionsOf, hasDefinitionIn, initDefinition, openDefinition, showDefinitions } from "./orca-definition.js";
import { openAddProject } from "./orca-add.js";
import { AGENT_KIND, groupDot, type PickedProject, openProjectPicker, projectButton } from "./orca-project-picker.js";
import { labelEditButton, labelKeyOf, labelNode, loadProjectLabels, onProjectLabelsChange, syncLabelEdit } from "./project-labels.js";
import { addProjectToGroup, createProjectGroup, type GroupColor, type GroupOf, groupKey, groupMap, initProjectGroups, onProjectGroupsChange, removeProjectFromGroup, updateProjectGroup } from "./project-groups.js";
import { closeTodoTab, initOrcaTodo, openTodoTab as openTaskTab, showTodoTabs, syncOrcaTodo, todoTabsOf, todoTitleOf } from "./orca-todo.js";
import { todoState } from "./todo-data.js";
import { loadTodo } from "./todo.js";
import { closeJiraTab, hasJiraDraft, initJiraTab, jiraTabsOf, jiraTitleOf, openJiraTab, openNewJiraTab, showJiraTabs } from "./orca-jira-tab.js";
import { closeConnectionTabs, closeDatabaseTab, conditionOf, databaseTabsOf, initDatabaseTabs, openQuery, openTable, showDatabaseTabs } from "./orca-database-tabs.js";
import { initOrcaDatabase, lostConnection, syncOrcaDatabase, syncOrcaDatabasePlace } from "./orca-database.js";
import { closeDiff, type DiffCommit, diffsOf, hasDiffIn, openDiff as openDiffTab, refreshDiffs, showDiffs } from "./orca-diff.js";
import { closeFile, dirtyIds, discardFiles, filesOf, goTo, hasFileIn, holdFiles, initOrcaEditor, nameOf, openedIn, openFile as openFileHere, previewReplyTarget, refreshEditors, reloadPreview, resolveServers, saveFile, setPreviewReplyTarget, showEditors } from "./orca-editor.js";
import { ensureServer, initLsp, mayAsk, pauseLsp, syncServers } from "./orca-lsp.js";
import { type FilesMode, filesMode, filesShown, initOrcaFiles, openFilesAs, openFolders, refreshFiles, rereadChanges, rereadScratchpad, syncFiles, toggleFiles, treeWatch } from "./orca-files.js";
import { syncFileWatches, unwatched, watchReady } from "./orca-watch.js";
import { drawGroupTree, groupBar, initGroupTree, syncGroupTools } from "./orca-group-tree.js";
import { closeGroupEdit, type GroupTab, type GroupTabProject, openGroupEdit } from "./orca-project-tabs.js";
import { createPaneTree, type GroupBarDrop, type PaneModel, type PaneTreeInstance, type TreeModel } from "./orca-pane-tree.js";
import { applyLocal, findTab, focusedTab, layoutOf, needsSync, type PaneTabs, panesOf, syncPanes } from "./orca-panes.js";
import { closePeek, drawPeek, initPeek, openPeek, peeking } from "./orca-peek.js";
import { awayFile, awayFileIn, awayGroupForProject, awayIn, focusPopout, initPopout, initWorkTodoPopout, isAway, isGroupAway, movePopoutFiles, popOut, reloadPopoutPreview, syncPopouts } from "./orca-popout.js";
import { databaseIcon, definitionIcon, diffIcon, fileIcon, lockIcon, STATUS_LABELS, statusIcon, ticketIcon, todoIcon } from "./orca-status.js";
import { openScratchpad } from "./orca-scratchpad.js";
import { fileUriToHtmlPath, hideTerminals, initOrcaTerminal, pathToFileUri, type Placement, pruneTerminals, showTerminals, type TermPathAction, type TermSource } from "./orca-terminal.js";
import { type Fields, registerDraftTarget } from "./screen-bridge.js";
import { initSplit } from "./split.js";
import { hideStay, showStay } from "./toast.js";
import { logError, setNotice, showFailure } from "./error-card.js";
import { drawNotices as drawJiraNotices, initOrcaJira, refreshOrcaJira, syncOrcaJira } from "./orca-jira.js";
import { copyText, setNavCount, show } from "./view.js";

export const THIS_MACHINE = "このマシン";
const SHOWN_MS = 10_000;
// The clock ticks once a second, and a spec that shortens `SHOWN_MS` (`periodMs`) shortens the tick in the same proportion.
export const shownMs = () => periodMs("orcaClock", SHOWN_MS);
const HIDDEN_MS = 60_000;

// The last read, or null before the first. A failed read keeps the rows and worktrees of the one before it while the target is the same.
let view: OrcaOverview | null = null;
// This machine's lists beside a saved environment's (A-33), null while this machine is the target (its lists are `view`'s own) or before a read of it. A read that failed keeps the lists of the last good one and says its state.
let here: OrcaLocal | null = null;
// When this machine's lists were last read by the clock while the target is streamed (`loadHere`); the read of `orca_overview` sets it too, as the first read of a target does.
let hereTry = 0;
let hereLoading = false;
// The latest read of this machine's lists is the one used (as `loadSeq` is for `load`).
let hereSeq = 0;
// The lists the screen draws: the target's (`view`) and this machine's (`here`) in one (A-33). Every item says where it is (`environment`), so a row of a saved environment is the one with a name.
interface Lists {
  rows: OrcaRow[];
  worktrees: OrcaWorktree[];
  projects: OrcaProject[];
  terminals: OrcaTerminal[];
}
let mix: Lists = { rows: [], worktrees: [], projects: [], terminals: [] };
// How much a read asks for (see `orca_overview`).
type Scope = "full" | "screen" | "badge";
// The sidebar button's count: the agents that wait for the user, and the notices (see `track`). The rows held, or what a read for the count alone found.
let waitingCount = 0;
// The rows of the target that work now (group `working`, with a status that says so). A failed read cannot say that any does, so it clears them: the sidebar icon turns yellow and fades while there is one (see `track`).
let workingCount = 0;
// The rows of this machine that work now while a saved environment is the target (A-33): they mark the icon and are in its label, and are not in the count of the waiting ones or in the notices. A read of this machine that failed has none.
let hereWorking = 0;
const isWorking = (r: OrcaRow) => r.group === "working" && (r.status === "working" || r.status === "monitoring");
const workingOf = (read: OrcaLocal | null | undefined) => (read?.state === "ready" ? read.rows.filter(isWorking).length : 0);
// The notices: the panes of the stopped agents (done, failed or interrupted) that changed while the app ran and have not been shown on this screen yet.
const notified = new Set<string>();
// The panes that were stopped when last seen, each with the newest `atMs` seen while stopped (a pane that left the list stays here, so one that comes back stopped with the same time is not noticed again), and whether a read of the target was taken as the base (its rows are never noticed).
let wasStopped = new Map<string, number>();
let baselined = false;
// Reads: the latest request is the one used; one is on its way; when the last one started.
let loadSeq = 0;
let loading = false;
let lastTry = 0;
// When the clock last read the files again (`rereadFiles`), or last found the screen or the window hidden: the next read is one period after it.
let filesAt = Date.now();
// Whether the list pane is open (A-23): held in memory only, so the screen is open again when the app starts.
let listOpen = true;
// Whether the projects that are not running are listed under the link at the bottom of the list (A-8); in memory only.
let stoppedOpen = false;
// The session whose title is being typed in its row (A-8) and the text typed so far: a redraw of the list keeps the field.
let editing: { id: string; value: string } | null = null;
// The field of `editing`: a draw of the list moves this very element into the new row, so that the caret, the selection and the focus stay. `redrawing` is true while the list is being drawn: a blur then is the move and no cancel.
let titleField: HTMLInputElement | null = null;
let redrawing = false;
// The project selected (its key; null: none). Its tab selected is the one shown in the pane of its layout that has the focus (`selectedTab`).
let projectKey: string | null = null;
// Incremented on explicit user navigation (project, group tab, or tab switch) so a launch in flight knows whether the user navigated away.
let selectionSeq = 0;
// The projects open as tabs of the upper row (A-57), in the order they were opened. The project selected is one of them (a selection adds it); one that the list does not hold yet shows no tab, and is dropped once a list read well lacks it (`forgetProjectTabs`).
let openProjects: OrcaProjectRef[] = [];
// The last selected project in each persisted group (`group:{name}`), so clicking a group tab returns to it (A-58).
const lastProjectInGroup = new Map<string, OrcaProjectRef>();
// The persisted group tabs closed in this run. A reference whose list is not read cannot tell its group, so it is dropped once the list is read and the group is known (`forgetProjectTabs`); a selection of a project of the group, or the end of the group (`onProjectGroupsChange`), ends it.
const closedGroupTabs = new Set<string>();
// The last selected project saved on disk (`orca-selection.json`, A-8, #1786, with the open projects, A-57).
let savedSelection: Promise<OrcaSelection | null> | null = null;
let selectionApplied = false;
// The projects with a working session, in the order they entered that group. A read does not reorder them (the project list of the read is newest first by activity, which moves with the work); one that starts to work is put first, one that stops leaves the group.
let workingOrder: string[] = [];
// The target `workingOrder` was made for: the keys of another target are not these.
let workingTarget: string | null = null;
// The work-pane tree renderer and terminal host map of each visible group pane, keyed by group pane id.
const workTrees = new Map<string, PaneTreeInstance>();
const groupPaneHosts = new Map<string, Map<string, HTMLElement>>();
// Snapshot of the visible group panes built on the last `drawScreen()`.
let visibleGroupPanes: { gpaneId: string; groupTab: GroupTab | null; focused: boolean }[] = [];
// The order tabs were first seen in, so that a read that reorders the sessions does not move the tabs. A tab with a terminal is known by its handle, so a terminal that changes kind (a plain one where Claude starts, or the other way round) keeps its place.
const seen = new Map<string, number>();
// The tabs of Orca whose close was asked for and is not answered.
const closing = new Set<string>();
// A launch or a new terminal (the plus) on its way.
let busy = false;
// The launch or the terminal that was answered: what it started, its pane key and handle (null when Orca's reply gave none), the target and when to stop waiting for its tab. The tab is selected as soon as the list holds it, and no other start is made till then.
let started: { kind: StartKind; paneKey: string | null; handle: string | null; target: string | null; until: number } | null = null;
type StartKind = "claude" | "terminal" | "agent";
const START_WAIT_MS = 30_000;
// The AI CLIs that each place can start (A-16), by place (null: this machine, else the name of a saved environment): the list, or null when it could not be read. Held only for the places of the screen's lists, and read when the screen is shown (a list read less than a minute ago is trusted), not by the clock.
const agentLists = new Map<string | null, OrcaAgent[] | null>();
// When each list of `agentLists` was read, and how long a list that was read is trusted when the screen is shown again.
const agentReadAt = new Map<string | null, number>();
const AGENTS_TRUST_MS = 60_000;
// The reads on their way, by place: the plus waits for the one of its place when that place was never read, and a read that is not in this map any more (its place left the lists, or a newer read took its turn) is dropped when it ends.
const agentReads = new Map<string | null, Promise<void>>();
// The streams of the lists, by place: the name of the saved environment that is the target, and null for this machine's Orca (once it is paired, whatever the target is). A place with none has its list read by the clock.
// `channel` is the stream's own: an event of another channel is not taken. `down`: it could not connect or lost its connection, so its list is read by the clock and its terminals are mirrors until it sends a list again (a saved environment's is never down: it says so as a failed read). `ready`: `orca_stream_open` has resolved and registered the stream in Rust, so terminals and file watches can subscribe on it.
interface Stream {
  channel: { onmessage: (event: OrcaStreamEvent) => void };
  down: boolean;
  ready: boolean;
  listed: boolean;
}
const streams = new Map<string | null, Stream>();
// Whether this machine's Orca is paired with the app (A-12), null before it was read; `pairingSeq` is the number of the latest read (0: none was asked for).
let paired: boolean | null = null;
let pairingSeq = 0;
// What the feed and the tabs show now; they are drawn again only when this changes.
let feedKey = "";

const feed = () => $("orca-feed");
// The development screen is shown: the list is.
const listShown = () => currentScreen() === "orca";
// The work pane of Orca is shown: the screen is.
const shown = () => listShown();
// The project the list marks as selected.
const pickedProject = () => projectKey;

export const worktreeLabel = (w: { repo: string; branch: string }) => `${w.repo} ・ ${w.branch}`;

// The name that the list shows for the project `key` of `environment` (null: this machine), or undefined when the list holds none (the Jira part of the file pane names the projects that hold a connection, J-1).
export const listedProjectName = (environment: string | null, key: string) => mix.projects.find((p) => p.key === key && placeOf(p) === environment)?.name;

// How long ago `ms` was: running and waiting agents show the time since their state began ("2 分"), a done one how long ago it ended ("18 分前").
export function elapsed(ms: number, now: number, done: boolean) {
  if (!ms) return "";
  const min = Math.max(0, Math.floor((now - ms) / 60_000));
  if (min < 1) return done ? "たった今" : "1 分未満";
  const text = min < 60 ? `${min} 分` : min < 1440 ? `${Math.floor(min / 60)} 時間` : `${Math.floor(min / 1440)} 日`;
  return done ? `${text}前` : text;
}

// An agent that stopped: finished, failed or interrupted (Orca says an interrupted one as `done` with `interrupted` true).
const isStopped = (r: OrcaRow) => r.group === "done" || r.status === "failed" || r.status === "interrupted";

// The panes of the sessions that are shown now: the sessions selected in visible group panes while the screen is shown and the window is not hidden (the side pane of A-9 does not count), and every session whose tab is in a window of its own (A-46).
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
  // The tab of another AI's row is its handle's (`rowTabId`): the pane is the one of the row that has that tab.
  return mix.rows.flatMap((r) => {
    const id = rowTabId(r);
    const viewed = (id !== null && (shownIds.has(id) || isAway(id))) || awayGroupForProject(placeOf(r), r.projectKey) !== null;
    return r.paneKey !== null && viewed ? [r.paneKey] : [];
  });
};

// Takes the rows of a read as the one the count follows (the rows of one read, whatever its scope). The first read of a target is only the base: a notice is made for a row that went from not stopped to stopped,
// or that first appeared in a later read already stopped, or that is stopped again with a newer `atMs` (the time it stopped: work that began and ended between two reads is stopped in both, and only its time tells; a pane seen stopped before with the same time is never new, even after it left the list and came back). A notice goes when the agent runs again, leaves the list, or its session is shown. A row with no pane cannot be opened, so it has no notice.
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

// Forgets the notices, the stopped panes seen and the base: the command is gone, or the target changed.
function forgetNotices() {
  waitingCount = 0;
  workingCount = 0;
  notified.clear();
  wasStopped = new Map();
  baselined = false;
}

// ---- tabs ----

// A tab of the work pane: a Claude session, or a plain terminal of Orca (both are terminals), or a file open in the editor (A-18), or the difference of a file from HEAD (A-24), or the definition of a name of the editor (A-34), or a table or the SQL of a database (A-43), or a ticket of Jira or the form of a new one (J-2), or a task of Todoist (A-49).
interface Tab {
  id: string;
  kind: "claude" | "plain" | "file" | "diff" | "definition" | "database" | "jira" | "todo";
  status: OrcaStatus;
  label: string;
  title: string;
  // The first line of the newer of a Claude session's prompt and last answer, which the modal of A-40 shows in place of the title (the tab shows the title); null for the rest, and for a session whose newer message has no text.
  latest: string | null;
  // The Orca terminal's handle (a Claude session may have none: it shows no terminal and cannot be closed).
  handle: string | null;
  // A plain terminal that ended (A-8): the list says so, or its stream ended, or Orca refused its keys as not writable. It is drawn with a mark that is not green and the label 「終了」, and takes no key.
  ended?: boolean;
  // The worktree it runs in (a file's: where the file is).
  path: string;
  // The worktree's name, "{repo} ・ {branch}", which the heading of the file pane shows.
  where: string;
  // The key a session's title is kept under (A-8): a Claude session's pane key, a plain terminal's handle. Only a Claude session and a plain terminal have one.
  titleKey?: string;
  // Whether `title` is one the owner fixed (A-8): the row draws a pin.
  fixed?: boolean;
  // Where the tab is: null for this machine, else the name of the saved environment. A terminal's comes from its row, a file's and a diff's from the project they were opened in.
  environment: string | null;
  // The project this tab belongs to (its key and display name), so a persisted group tab can mix tabs of several projects in the lower row (A-58).
  projectKey: string;
  projectName: string;
  // A file outside the worktree that a definition named (A-34): the tab has a lock, and the file is read only. `gem` marks one that is a Ruby file.
  outside?: boolean;
  gem?: boolean;
}

// A tab with no terminal, whose page is a document of the worktree: a file in the editor, the difference of a file, or the definition of a name; or the page of a database, of a Jira ticket or of a task of Todoist (they have the main worktree of their project, so the file pane keeps its worktree).
const isDocument = (t: Tab) => t.kind === "file" || t.kind === "diff" || t.kind === "definition" || t.kind === "database" || t.kind === "jira" || t.kind === "todo";

// Where an item of a list is (A-6): the saved environment's name, null for this machine (an item with no `environment` is this machine's).
const placeOf = (item: { environment?: string | null }) => item.environment ?? null;

// Where the project `key` of the list is, which the layout of its panes, its files and its diffs are kept under. A key the list does not hold (a project that left) has no place of its own: the screen's target.
function projectPlace(key: string): string | null {
  const project = mix.projects.find((p) => p.key === key);
  return project === undefined ? (view?.target ?? null) : placeOf(project);
}

// The titles the owner fixed for sessions (A-8), by target (`titleTarget`: the saved environment's name, or this machine's) and by `titleKey`: read once at the start of the screen, and held as Rust answers each save.
let titles: Record<string, Record<string, string>> = {};
const titleTarget = (environment: string | null) => environment ?? THIS_MACHINE;
const fixedTitle = (environment: string | null, key: string): string | undefined => titles[titleTarget(environment)]?.[key];

const claudeTabId = (paneKey: string) => `claude:${paneKey}`;
const plainTabId = (handle: string) => `orca:${handle}`;

// Whether a row is a Claude session (A-8): another AI's row, and one of no known type, is a terminal tab, never a Claude one.
const isClaudeRow = (r: OrcaRow) => r.agent === "claude";

// The id of the tab of a row that has a pane key: a Claude session's, else the plain terminal's of its handle (a row of another AI with no handle has no tab: null).
const rowTabId = (r: OrcaRow) => (isClaudeRow(r) ? claudeTabId(r.paneKey!) : r.handle === null ? null : plainTabId(r.handle));

// The handles of the terminals that a stream's end or a refusal of keys (`terminal_not_writable`) found ended, which the list may not say yet: a terminal of them is an ended one until it leaves the list (`forgetGone`).
const endedHandles = new Set<string>();

// Whether the terminal of a tab ended, by the list or by what a stream or a send found.
const isEnded = (t: Tab) => t.ended === true || (t.handle !== null && endedHandles.has(t.handle));

// The terminal `handle` ended, as a stream or a send found: its tab is drawn as ended at once.
function endHandle(handle: string) {
  if (endedHandles.has(handle)) return;
  endedHandles.add(handle);
  draw();
}

// What the terminal of a tab with a handle is shown from: streamed or mirrored by where it is, and whether it ended. What finds its end tells the screen (`endHandle`).
const sourceOf = (t: Tab & { handle: string }): TermSource => ({ kind: streamsEnvironment(t.environment) ? "stream" : "mirror", handle: t.handle, path: t.path, environment: t.environment, ended: isEnded(t), onGone: () => endHandle(t.handle) });

// What a tab is known by in `seen`: its handle, else its id. The id changes with the kind of the terminal; the handle does not.
const keyOfTab = (t: Tab) => t.handle ?? t.id;

// The handles of the terminals of the tabs the read holds: the terminals on the screen are known by them.
const liveHandles = () => new Set<string>([...mix.rows.flatMap((r) => (r.paneKey === null || r.handle === null ? [] : [r.handle])), ...mix.terminals.map((t) => t.handle)]);

// The sessions of the project `key` that the list shows: its tabs other than files and diffs.
const ownTabs = (key: string, environment = projectPlace(key)) => tabsOf(key, environment).filter((t) => !isDocument(t));

// The tabs of the project `key` in `environment`: its Claude sessions, plain terminals, and document tabs, in the order they were first seen.
function tabsOf(key: string, environment = projectPlace(key)): Tab[] {
  const tabs: Tab[] = [];
  const projectName = mix.projects.find((p) => p.key === key && placeOf(p) === environment)?.name ?? mix.projects.find((p) => p.key === key)?.name ?? "";
  for (const r of mix.rows) {
    if (r.projectKey !== key || placeOf(r) !== environment || r.paneKey === null) continue;
    if (!isClaudeRow(r)) {
      if (r.handle === null) continue;
      const fixed = fixedTitle(placeOf(r), r.handle);
      const ended = endedHandles.has(r.handle);
      tabs.push({ id: plainTabId(r.handle), kind: "plain", status: ended ? "interrupted" : r.status, label: ended ? "終了" : STATUS_LABELS[r.status], ended, title: fixed ?? (r.line || "ターミナル"), titleKey: r.handle, fixed: fixed !== undefined, latest: null, handle: r.handle, path: r.path, where: worktreeLabel(r), environment: placeOf(r), projectKey: key, projectName });
      continue;
    }
    const fixed = fixedTitle(placeOf(r), r.paneKey);
    tabs.push({ id: claudeTabId(r.paneKey), kind: "claude", status: r.status, label: STATUS_LABELS[r.status], title: fixed ?? (r.line || "（題名なし）"), titleKey: r.paneKey, fixed: fixed !== undefined, latest: r.latest, handle: r.handle, path: r.path, where: worktreeLabel(r), environment: placeOf(r), projectKey: key, projectName });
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
  const main = mix.worktrees.find((w) => w.projectKey === key && placeOf(w) === environment && w.isMain);
  for (const d of databaseTabsOf(environment, key)) {
    tabs.push({ id: d.id, kind: "database", status: "done", label: "", title: d.title, latest: null, handle: null, path: main?.path ?? "", where: main === undefined ? "" : worktreeLabel(main), environment: d.target, projectKey: key, projectName });
  }
  for (const j of jiraTabsOf(environment, key)) {
    tabs.push({ id: j.id, kind: "jira", status: "done", label: "", title: jiraTitleOf(j), latest: null, handle: null, path: main?.path ?? "", where: main === undefined ? "" : worktreeLabel(main), environment: j.target, projectKey: key, projectName });
  }
  for (const k of todoTabsOf(environment, key)) {
    tabs.push({ id: k.id, kind: "todo", status: "done", label: "", title: todoTitleOf(k), latest: null, handle: null, path: main?.path ?? "", where: main === undefined ? "" : worktreeLabel(main), environment: k.target, projectKey: key, projectName });
  }
  // A Claude row that got its handle after it was first seen keeps the place it had under its id.
  for (const t of tabs) if (!seen.has(keyOfTab(t))) seen.set(keyOfTab(t), seen.get(t.id) ?? seen.size);
  return tabs.sort((a, b) => seen.get(keyOfTab(a))! - seen.get(keyOfTab(b))!);
}

// The `orca_panes` layout key for any group tab: `(environment, projectKey)` for a solo project, or `(null, "group:" + groupName)` for a persisted group.
function layoutKeyOfGroupTab(gt: GroupTab): { environment: string | null; project: string } {
  return gt.groupName !== null ? { environment: null, project: `group:${gt.groupName}` } : { environment: gt.projects[0].environment, project: gt.projects[0].key };
}

// All projects belonging to `gt` (across local and saved environments).
function projectsOfGroupTab(gt: GroupTab): { key: string; environment: string | null }[] {
  if (gt.groupName === null) return gt.projects.map((p) => ({ key: p.key, environment: p.environment }));
  const map = groupMap(mix.worktrees);
  const found: { key: string; environment: string | null }[] = [];
  const seenKey = new Set<string>();
  for (const p of mix.projects) {
    const env = placeOf(p);
    if (map.get(groupKey(env, p.key))?.name !== gt.groupName) continue;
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
  const members = projectsOfGroupTab(gt);
  if (members.length === 0) return [];
  if (members.length === 1) return tabsOf(members[0].key, members[0].environment);
  const byId = new Set<string>();
  const tabs: Tab[] = [];
  for (const m of members) {
    for (const t of tabsOf(m.key, m.environment)) {
      if (byId.has(t.id)) continue;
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

// The `GroupTab.id` for the currently selected `projectKey`, or null when nothing is selected.
function activeGroupTabId(): string | null {
  if (projectKey === null) return null;
  const place = projectPlace(projectKey);
  const group = groupOfProject(place, projectKey);
  return groupTabIdOf(group?.name ?? null, place, projectKey);
}

// The persisted group of the selected project, or null when ungrouped or nothing is selected.
function activeGroup(): GroupOf | null {
  return projectKey === null ? null : groupOfProject(projectPlace(projectKey), projectKey);
}

// The `orca_panes` layout key: `(environment, projectKey)` for an ungrouped single project (preserving saved layouts), or `(null, "group:" + groupName)` for a persisted group (holding the multi-project pane tree).
function activeLayoutKey(): { environment: string | null; project: string } | null {
  if (projectKey === null) return null;
  const group = activeGroup();
  return group !== null ? { environment: null, project: `group:${group.name}` } : { environment: projectPlace(projectKey), project: projectKey };
}

// All projects belonging to the currently selected group tab (across local and saved environments).
function activeGroupProjects(): { key: string; environment: string | null }[] {
  if (projectKey === null) return [];
  const place = projectPlace(projectKey);
  const group = groupOfProject(place, projectKey);
  if (group === null) return [{ key: projectKey, environment: place }];
  const map = groupMap(mix.worktrees);
  const found: { key: string; environment: string | null }[] = [];
  const seenKey = new Set<string>();
  for (const p of mix.projects) {
    const env = placeOf(p);
    if (map.get(groupKey(env, p.key))?.name !== group.name) continue;
    const gk = groupKey(env, p.key);
    if (seenKey.has(gk)) continue;
    seenKey.add(gk);
    found.push({ key: p.key, environment: env });
  }
  if (!seenKey.has(groupKey(place, projectKey))) found.push({ key: projectKey, environment: place });
  return found;
}

const inActiveGroup = (key: string, environment: string | null) => activeGroupProjects().some((m) => m.key === key && m.environment === environment);

function activeAway(ids: string[]): string[] {
  const members = activeGroupProjects();
  if (members.length === 0) return [];
  if (members.length === 1) return awayIn(members[0].key, ids);
  return [...new Set(members.flatMap((m) => awayIn(m.key, ids)))];
}

// All tabs shown in the lower row for the currently selected group tab, merged across its member projects in first-seen order.
function activeTabs(): Tab[] {
  const members = activeGroupProjects();
  if (members.length === 0) return [];
  if (members.length === 1) return tabsOf(members[0].key, members[0].environment);
  const byId = new Set<string>();
  const tabs: Tab[] = [];
  for (const m of members) {
    for (const t of tabsOf(m.key, m.environment)) {
      if (byId.has(t.id)) continue;
      byId.add(t.id);
      tabs.push(t);
    }
  }
  return tabs.sort((a, b) => seen.get(keyOfTab(a))! - seen.get(keyOfTab(b))!);
}

// The active project: the selected tab's project when a tab is selected, else the selected project of the group.
function activeProject(tabs: Tab[]): { key: string; environment: string | null } | null {
  const tab = tabOfId(tabs, selectedTab() ?? "");
  if (tab !== undefined) return { key: tab.projectKey, environment: tab.environment };
  if (projectKey === null) return null;
  return { key: projectKey, environment: projectPlace(projectKey) };
}

// The layout of the selected group tab's work pane, as Rust answered it (null: no project, or no answer yet).
const currentLayout = () => {
  const lk = activeLayoutKey();
  return lk === null ? null : layoutOf(lk.environment, lk.project);
};

// The tab of the active group that a tab id of its layout means (`findTab`). A tab in a window of its own (A-46) is in no pane, whatever the layout held before Rust's answer.
const tabOfId = (tabs: Tab[], id: string) => {
  if (isAway(id)) return undefined;
  const lk = activeLayoutKey();
  return lk === null ? undefined : findTab(lk.environment, lk.project, tabs, id);
};

// The tab selected: the one shown in the pane that has the focus (null: no project, no answer yet, or no tab).
const selectedTab = () => focusedTab(currentLayout());

// ---- drawing ----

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

// What a read that did not work says (the side pane of A-9 shows it alike), else null.
export function noticeOf(v: OrcaOverview | null) {
  return v?.state === "missing" ? MISSING_NOTICE : v?.state === "failed" ? `読み込めませんでした: ${v.message}` : null;
}

// The cards of what a read says (A-6, A-33), one card for each key: the command that is missing (one for both places), this machine's read and the saved environment's.
const NOTICE_COMMAND = "orca:command";
const NOTICE_MACHINE = "orca:machine";
const NOTICE_ENVIRONMENT = "orca:environment";

// What each card says now. While this machine is the target, or the command is missing, it is the one text of `noticeOf` (a missing command is a warning). While a saved environment is the target, this machine and the saved environment are read apart,
// so each read that failed has a card of its own that names its place; the other place's rows stay drawn.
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

// Sets the cards while the screen is shown, and takes them off when it is not (the card belongs to the screen, and the × is forgotten with it).
function drawNotice(on: boolean) {
  const texts = on ? noticeTexts() : {};
  for (const key of [NOTICE_COMMAND, NOTICE_MACHINE, NOTICE_ENVIRONMENT]) setNotice(key, texts[key] ?? null);
}

// Whether the read of `place` (null: this machine) failed, which its card says already.
function readFailed(place: string | null) {
  if (view === null) return false;
  if (view.target === place) return view.state === "failed";
  return place === null && here?.state === "failed";
}

// The worktrees of the project `key` that the list draws a row for (A-8): the ones that are not archived, the repository's own folder first and then in the order Orca lists them.
function worktreesOf(key: string, environment: string | null) {
  const own = mix.worktrees.filter((w) => w.projectKey === key && placeOf(w) === environment && !w.archived);
  return [...own.filter((w) => w.isMain), ...own.filter((w) => !w.isMain)];
}

// The newest session of a worktree that has a tab (A-8): the rows are newest first, and a row with no tab is left out.
const newestRow = (w: OrcaWorktree) => mix.rows.find((r) => r.path === w.path && placeOf(r) === placeOf(w) && r.paneKey !== null && rowTabId(r) !== null);

// The newest session of each worktree, found once for the drawing that is under way (null: none is: `newestRow` answers).
let newestDrawn = null as Map<OrcaWorktree, OrcaRow | undefined> | null;
const newestOf = (w: OrcaWorktree) => {
  const drawn = newestDrawn;
  return drawn?.has(w) ? drawn.get(w) : newestRow(w);
};

// The worktree the selected tab is in (null: no project is selected, or the selected tab is a file, a diff, a definition or a database, whose worktree is not marked). Found once for each drawing.
let pickedAt: { path: string; environment: string | null } | null = null;
function findPickedAt() {
  const id = selectedTab();
  const tab = id === null || projectKey === null || pickedProject() === null ? undefined : activeTabs().find((x) => x.id === id);
  pickedAt = tab === undefined || isDocument(tab) ? null : { path: tab.path, environment: tab.environment };
}

// The icon of the AI of a session: Claude's own mark in its color, the general mark for every other AI. `agent` comes from Orca (its `agentType`), so it is only ever an attribute.
function agentIcon(agent: string | null | undefined) {
  const claude = agent === "claude";
  const icon = tag("span", claude ? "orca-worktree-agent claude" : "orca-worktree-agent");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", claude ? "Claude" : (agent ?? "AI"));
  icon.innerHTML = claude ? CLAUDE_SVG : AGENT_SVG;
  return icon;
}

// The icon of a plain terminal in the list of the work: the general terminal mark, which no AI has.
function terminalIcon() {
  const icon = tag("span", "orca-worktree-agent");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", "ターミナル");
  icon.innerHTML = TERMINAL_SVG;
  return icon;
}

// A worktree's row under its project (A-8): its status icon, the name of its git branch (the worktree's name when it is on none) and, at the right end, the icon of the AI of its newest session (none when it has no session). Pressing it selects the project and the tab of that session, or the project alone when there is none.
function worktreeNode(key: string, w: OrcaWorktree) {
  const row = tag("button", "orca-worktree");
  row.type = "button";
  const rowKey = `worktree:${placeOf(w) ?? ""}:${w.path}`;
  row.dataset.key = rowKey;
  row.dataset.worktree = w.path;
  row.setAttribute("aria-pressed", String(pickedAt !== null && pickedAt.path === w.path && pickedAt.environment === placeOf(w)));
  const session = newestOf(w);
  row.append(statusIcon(w.status), tag("span", "orca-worktree-branch", w.gitBranch || w.branch));
  if (session !== undefined) row.append(agentIcon(session.agent));
  row.onclick = () => (session === undefined ? selectProject(key) : selectSession(key, rowTabId(session)!));
  row.oncontextmenu = (e) => {
    e.preventDefault();
    // The newest session of the worktree (A-40), read at the press. A selected project's terminal is in the work pane, and a session with no terminal has none to show.
    const now = newestRow(w);
    const tab = now === undefined ? undefined : tabsOf(key, placeOf(w)).find((x) => x.id === rowTabId(now));
    if (inActiveGroup(key, placeOf(w)) || tab === undefined || tab.handle === null) return;
    openPeek(key, tab.id, rowKey);
    syncPeek();
  };
  return row;
}

// The pencil of a row (A-8): it turns the title into a field. It is in the row's button, so its press does not reach the row.
function editButton(t: Tab) {
  const edit = tag("button", "orca-active-edit", "✎");
  edit.type = "button";
  edit.dataset.key = `title-edit:${t.id}`;
  edit.setAttribute("aria-label", "題名を変える");
  edit.onclick = (e) => {
    e.stopPropagation();
    editing = { id: t.id, value: t.title };
    draw();
    const input = $("orca-list").querySelector<HTMLInputElement>(`[data-key="${CSS.escape(`title:${t.id}`)}"]`);
    input?.focus();
    input?.select();
  };
  return edit;
}

// The field that the title of a row is typed in (A-8): Enter saves it (an empty text gives the automatic title back), Escape and the focus leaving cancel it. Its keys and presses do not reach the row (the selection, the menu of the peek).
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

// Saves the title of a session (an empty one takes it out) and holds the titles Rust answers.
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

// A session of the work and the tab it is (A-8): an agent's row, or a plain terminal of Orca that has no row (`row` is null). `project` is the name of its project and `branch` the branch of its worktree.
interface Active {
  row: OrcaRow | null;
  tab: Tab;
  project: string;
  branch: string;
}

// When the state of a session began (0 when unknown: a terminal has no time), and whether it stopped.
const activeAt = (a: Active) => a.row?.atMs ?? 0;
const activeStopped = (a: Active) => a.row !== null && isStopped(a.row);

// The sessions of the work (A-8): every session of the list that has a tab, whatever its state (working, waiting, done or failed), and the plain terminals that run no agent, the newest change first and across the projects. A session whose time is unknown, and every terminal, goes last.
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

// The name of the project of a row, and the branch of its worktree (the worktree's name when it is on none).
const projectNameOf = (r: OrcaRow) => mix.projects.find((p) => p.key === r.projectKey)?.name ?? r.repo;
const branchOf = (r: OrcaRow) => mix.worktrees.find((w) => w.path === r.path && placeOf(w) === placeOf(r))?.gitBranch || r.branch;

// The time a session's row shows: since its state began, and for a stopped one how long ago it ended.
const activeTime = (a: Active, now: number) => elapsed(activeAt(a), now, activeStopped(a));

// A session of the work, in three lines (A-8): its status icon, its title (with the pin when the owner fixed it, and the pencil that types a new one) and its time; its latest message; then the icon of its AI, its project and its branch. It is selected when it is the tab selected. Everything that comes from outside is text.
function activeNode(item: Active, now: number) {
  const { row: r, tab: t } = item;
  const key = t.projectKey;
  const row = tag("button", "orca-active");
  row.type = "button";
  row.dataset.key = `tab:${t.id}`;
  // Not `data-tab`: that names a tab of the work pane, which the pane tree looks for with `closest`.
  row.dataset.session = t.id;
  row.setAttribute("aria-pressed", String(inActiveGroup(key, t.environment) && t.id === selectedTab()));
  const head = tag("span", "orca-active-head");
  head.append(statusIcon(t.status, t.label));
  if (editing?.id === t.id && t.titleKey !== undefined) head.append(titleInput(t.id, t.titleKey, t.environment, editing.value));
  else {
    head.append(tag("span", "orca-active-title", t.title));
    // A plain terminal with no agent is told from the sessions by this mark.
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
  row.append(head);
  if (r?.latest) row.append(tag("span", "orca-active-latest", r.latest));
  const foot = tag("span", "orca-active-foot");
  foot.append(r === null ? terminalIcon() : agentIcon(r.agent), tag("span", "orca-active-project", item.project));
  // The label of the project (A-56): after its name, a sibling of it, so that the name's own text stays the name.
  const mark = labelNode(t.environment, key);
  if (mark !== null) foot.append(mark);
  foot.append(tag("span", "orca-active-branch", item.branch));
  row.append(foot);
  row.onclick = () => selectSession(key, t.id);
  row.oncontextmenu = (e) => {
    e.preventDefault();
    // A terminal is shown in one place at a time: the selected project's is in the work pane, and a session with no terminal has none to show.
    if (inActiveGroup(key, t.environment) || (tabsOf(key, t.environment).find((x) => x.id === t.id)?.handle ?? null) === null) return;
    openPeek(key, t.id, `tab:${t.id}`);
    syncPeek();
  };
  return row;
}

// The list of the work (A-8): the rows one step in from the heading, or the line that says there are none.
function activeNodes(sessions: Active[], now: number): HTMLElement[] {
  if (sessions.length === 0) return [emptyNode("作業中のセッションがありません")];
  const list = tag("div", "orca-actives");
  const sorted = [...sessions].sort((a, b) => activeAt(b) - activeAt(a));
  // The sessions are in a box for each tab of the upper row (A-57, A-58), the boxes in the order of the tabs: a persisted group's in a box of its color, a single tab's in a gray one. The sessions of a group whose tab is not open keep the group's box, after the boxes of the tabs and by the group's name; the others follow under 「グループなし」, which is not drawn while no session is in a box.
  const tabs = groupTabs();
  const order = new Map(tabs.map((t, i) => [t.id, i]));
  const boxes = new Map<string, { id: string; group: GroupOf | null; tab: GroupTab | undefined; name: string; items: Active[] }>();
  const solo: Active[] = [];
  for (const item of sorted) {
    const { environment, projectKey } = item.tab;
    const group = groupOfProject(environment, projectKey);
    const id = groupTabIdOf(group?.name ?? null, environment, projectKey);
    if (group === null && !order.has(id)) {
      solo.push(item);
      continue;
    }
    const tab = tabs.find((t) => t.id === id);
    (boxes.get(id) ?? boxes.set(id, { id, group, tab, name: group?.name ?? tab!.name, items: [] }).get(id)!).items.push(item);
  }
  if (boxes.size === 0) {
    list.append(...solo.map((item) => activeNode(item, now)));
    return [list];
  }
  const place = (id: string) => order.get(id) ?? tabs.length;
  for (const { group, tab, name, items } of [...boxes.values()].sort((a, b) => place(a.id) - place(b.id) || a.name.localeCompare(b.name))) {
    const box = tag("div", group === null ? "orca-active-tab" : "orca-active-group");
    const head = tag("div", "orca-active-group-head");
    if (group === null) {
      box.dataset.project = tab!.projects[0].key;
      head.append(tag("span", "orca-group-dot"));
    } else {
      box.dataset.group = group.name;
      box.dataset.groupColor = group.color;
      head.append(groupDot(group));
    }
    head.append(tag("span", "orca-active-group-name", name));
    box.append(head, ...items.map((item) => activeNode(item, now)));
    list.append(box);
  }
  if (solo.length > 0) list.append(tag("div", "orca-active-solo-head", "グループなし"), ...solo.map((item) => activeNode(item, now)));
  return [list];
}

// Whether the titles of sessions that a list read well no longer holds are being taken out.
let forgettingTitles = false;
// The titles (target and key) whose taking out failed: they are not sent again until the screen is shown again (`showOrca`), so a write that keeps failing is not made at every read of the list.
const forgetFailed = new Set<string>();

// A title of a session that the list of its place, read well, no longer holds is taken out (A-8). A list that failed or is not on the screen says nothing, so no title goes for it.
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

// Reads the titles the owner fixed, once, at the start of the screen.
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

// A project in `#orca-stopped-feed`: its name as a heading, and at the right end the chip of its saved environment (it shows no status: the rows of its worktrees do). Under it are the rows of its worktrees (A-8).
function projectNode(key: string, name: string, environment: string | null) {
  const wrap = tag("div", "orca-proj");
  // The label of the project (A-56) and the group of the project (A-58) are drawn by the row itself (orca-project-picker.ts, which the popup of the plus draws too).
  const row = projectButton({ key, name, environment, group: groupOfProject(environment, key), label: labelNode(environment, key) }, null);
  row.setAttribute("aria-pressed", String(key === pickedProject()));
  row.onclick = () => selectProject(key);
  row.oncontextmenu = (e) => {
    e.preventDefault();
    // The first session of the project (A-40). A selected project's terminal is in the work pane, and a project with no session, or a session with no terminal, has none to show.
    // Read at the press: the row is not drawn again when its first session changes.
    const first = ownTabs(key, environment)[0];
    if (inActiveGroup(key, environment) || first === undefined || first.handle === null) return;
    openPeek(key, first.id, key);
    syncPeek();
  };
  // The button of the label (A-56) is beside the row, not in it: a press on it selects nothing.
  wrap.append(row, labelEditButton(environment, key), ...worktreesOf(key, environment).map((w) => worktreeNode(key, w)));
  return wrap;
}

function emptyNode(text: string) {
  if (view === null) {
    const loadingRow = tag("div", "pending");
    loadingRow.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    return loadingRow;
  }
  return view.state === "ready" ? tag("div", "feed-empty", text) : tag("div");
}

// Keeps `workingOrder` in step with the sessions of a read that worked. A project is in the working group when a session of it works (its own status may be a question, which outranks working), or when its icon works with no working Claude row (another agent, or a worktree's status). One that works and was not in the group enters it at the front (the newest first among those that enter together, as the read lists them); one that does not work leaves it. A read that failed, or the first one of a new target, says nothing.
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

// The rows of the list: the projects of the target (the working ones first, in the order they began to work, then the stopped ones, which have a session and do not work, then those with no session, both as the read lists them).
function projectRows(): OrcaProject[] {
  const all = mix.projects;
  const rest = all.filter((p) => !workingOrder.includes(p.key));
  const pick = (keys: string[]) => keys.flatMap((k) => all.filter((p) => p.key === k));
  return [...pick(workingOrder), ...rest.filter((p) => p.sessions > 0), ...rest.filter((p) => p.sessions === 0)];
}

// A project that is not running (A-8): the gray dot (nothing works, waits or has stopped there), and no session and no terminal. The selected project is never one, so the row the work pane shows stays out of the stopped list.
const isNotRunning = (p: OrcaProject) => p.status === "idle" && p.sessions === 0 && p.key !== pickedProject();

// The rows of the region at the bottom of the list: the projects that are not running, while the link is open.
const stoppedRows = () => (stoppedOpen ? projectRows().filter(isNotRunning) : []);

// How many projects are not running, which the link counts.
const stoppedCount = () => mix.projects.filter(isNotRunning).length;

// The link at the bottom of the list (A-8): "› 起動していない N 件" while the others are closed, "起動していないものを隠す" while they are listed under it.
function stoppedToggle(count: number) {
  const button = tag("button", "orca-stopped-toggle");
  button.type = "button";
  button.dataset.key = "stopped-toggle";
  button.setAttribute("aria-expanded", String(stoppedOpen));
  button.innerHTML = CHEVRON_SVG;
  button.append(stoppedOpen ? "起動していないものを隠す" : `起動していない ${count} 件`);
  button.onclick = () => {
    stoppedOpen = !stoppedOpen;
    drawFeed();
  };
  return button;
}

// The region at the bottom of the list (A-8): the link, and under it the projects that are not running while it is open. Its scroll position stays.
function drawStopped() {
  const count = stoppedCount();
  const box = $("orca-stopped");
  box.hidden = count === 0;
  const list = $("orca-stopped-feed");
  const rows = stoppedRows();
  list.hidden = rows.length === 0;
  const top = list.scrollTop;
  $("orca-stopped-bar").replaceChildren(...(count === 0 ? [] : [stoppedToggle(count)]));
  list.replaceChildren(...rows.map((r) => projectNode(r.key, r.name, placeOf(r))));
  list.scrollTop = top;
}

// The time of the rows moves by the minute: the text of the rows drawn is set in place, the rows are not made again, and nothing is compared (a streamed list is read by no clock).
function tickTimes(now = Date.now()) {
  for (const time of feed().querySelectorAll<HTMLElement>(".orca-active-time")) {
    const text = elapsed(Number(time.dataset.at), now, time.dataset.done === "1");
    if (time.textContent !== text) time.textContent = text;
  }
}

// The rows drawn keep what the clock needs (`tickTimes`) in step with their sessions, as a read that changed no drawn text but the time says.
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

// Draws the list where it is: the scroll position and the focused row stay, and nothing is drawn when nothing changed.
function drawFeed() {
  newestDrawn = stoppedOpen ? new Map(mix.worktrees.map((w) => [w, newestRow(w)])) : null;
  try {
    drawFeedNow();
  } finally {
    newestDrawn = null;
  }
}

function drawFeedNow() {
  trackWorking();
  findPickedAt();
  // Only what is drawn: a project's time of activity moves with the work and would redraw the list (and restart the working mark) for nothing.
  const rowOf = (p: OrcaProject) => [p.key, p.name, p.status, p.sessions, placeOf(p), labelKeyOf(placeOf(p), p.key), groupOfProject(placeOf(p), p.key)];
  // The rows of the worktrees: their status, their branch and the AI of their newest session.
  const worktreeOf = (w: OrcaWorktree) => [w.path, w.projectKey, placeOf(w), w.branch, w.gitBranch, w.status, w.archived, w.isMain, newestOf(w)?.agent ?? null, newestOf(w) !== undefined];
  // The sessions of the work, with what is drawn of each (the time is not part of the key: it moves by the minute and is set in place, `drawTimes`).
  const now = Date.now();
  const sessions = activeSessions();
  const sessionOf = ({ row: r, tab: t, project, branch }: Active) => [t.id, t.status, t.label, t.title, t.fixed ?? false, r?.latest ?? null, r?.agent ?? null, project, branch, t.projectKey, labelKeyOf(t.environment, t.projectKey), groupOfProject(t.environment, t.projectKey), r === null];
  const key = JSON.stringify([view?.state ?? null, mix.projects.map(rowOf), stoppedOpen ? mix.worktrees.map(worktreeOf) : null, pickedProject(), pickedAt, stoppedOpen, sessions.map(sessionOf), groupTabs().map((t) => t.id), selectedTab(), editing?.id ?? null]);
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
    drawStopped();
  } finally {
    redrawing = false;
  }
  if (focused) $("orca-list").querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (selected !== null && field?.isConnected) field.setSelectionRange(selected.start, selected.end, selected.direction ?? undefined);
  // The popup of a label stays under its project's new button, and goes with its row (A-56).
  syncLabelEdit();
}

// A session tab with a project badge shows the badge in place of its message, which is drawn in the row under the strip.
const titleBelow = (t: Tab) => !isDocument(t) && t.projectName !== "";

function tabNode(t: Tab, selected: boolean) {
  const wrap = tag("div", "orca-tab");
  wrap.dataset.tab = t.id;
  wrap.setAttribute("role", "presentation");
  const select = tag("button", "orca-tab-btn");
  select.type = "button";
  select.setAttribute("role", "tab");
  select.setAttribute("aria-selected", String(selected));
  const icon = t.outside ? lockIcon() : t.kind === "file" ? fileIcon() : t.kind === "diff" ? diffIcon() : t.kind === "definition" ? definitionIcon() : t.kind === "database" ? databaseIcon() : t.kind === "jira" ? ticketIcon() : t.kind === "todo" ? todoIcon() : statusIcon(t.status, t.label);
  select.append(icon);
  if (titleBelow(t)) {
    // The tab names the project only: the session's message is its tooltip and shows in the row under the strip (A-57, #2005).
    select.title = t.title;
    select.append(tag("span", "orca-tab-proj", t.projectName));
  } else select.append(tag("span", "orca-tab-title", t.title));
  if (t.kind === "definition") wrap.dataset.definition = "true";
  if (t.kind === "database") wrap.dataset.database = "true";
  if (t.kind === "jira") wrap.dataset.jira = "true";
  if (t.kind === "file") {
    wrap.dataset.file = "true";
    if (t.outside) {
      wrap.dataset.outside = "true";
      if (t.gem) select.append(tag("span", "orca-tab-gem", "gem"));
    }
    if (dirtyIds().has(t.id)) {
      const unsaved = tag("span", "orca-tab-dirty");
      unsaved.setAttribute("role", "img");
      unsaved.setAttribute("aria-label", "未保存");
      select.append(unsaved);
    }
  }
  select.onclick = () => selectTab(t.id);
  // The close button is beside the tab, not in it, so that pressing it never selects the tab.
  const close = tag("button", "icon-btn orca-tab-close");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.disabled = (t.kind === "claude" && t.handle === null) || closing.has(t.id);
  // A Jira tab with a description or a comment typed and not saved asks first (J-2, "Closing"); every other tab closes at once.
  close.onclick = () => (t.kind === "jira" && hasJiraDraft(t.id) ? confirmCloseDraft(close, () => void closeTab(t)) : closeTab(t));
  wrap.append(select, close);
  return wrap;
}

// The line under a pane's strip that says why it shows no terminal, else null.
function emptyText(tabs: Tab[], tab: Tab | undefined, hasProject = projectKey !== null) {
  if (started !== null) return null;
  if (!hasProject) return "プロジェクトを選んでください";
  if (tabs.length === 0) return "セッションはありません";
  return tab !== undefined && !isDocument(tab) && tab.handle === null ? "このセッションのターミナルはありません" : null;
}

// The tree of the layout for drawing: each pane with the tabs it holds that the list still has (a tab that left shows no more before Rust's next answer), and the one it shows.
// A tab id the layout holds from before a terminal changed kind is taken as the tab with the same handle (`find`) until Rust's answer.
function treeOf(node: PaneNode, tabs: Tab[], focus: string | null, plusDisabled: boolean, find: (id: string) => Tab | undefined, activeMode: FilesMode | null, hideListToggle: boolean, hasProject: boolean): TreeModel {
  if (node.kind === "split") return { kind: "split", direction: node.direction, children: node.children.map((c) => treeOf(c, tabs, focus, plusDisabled, find, activeMode, hideListToggle, hasProject)), sizes: node.sizes };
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
    activeMode,
    listOpen: hideListToggle,
  };
  return { kind: "pane", pane };
}

// Returns the `GroupTab` currently selected in group pane `gpaneId`, or null.
function groupTabOfPane(gpaneId: string): GroupTab | null {
  return visibleGroupPanes.find((vp) => vp.gpaneId === gpaneId)?.groupTab ?? null;
}

// Builds `TreeHandlers` of the work-pane tree of the group pane `gpaneId`, so actions in it operate on that pane's group.
function workHandlersFor(gpaneId: string) {
  return {
    plus: (anchor: Element, pane: string) => {
      focusPane(pane);
      void openStartMenu(anchor);
    },
    paneTool: (pane: string, mode: FilesMode) => pressPaneTool(pane, mode),
    list: toggleList,
    focus: (pane: string) => focusPane(pane),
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
    resize: (before: string, after: string, share: number) => {
      const gt = groupTabOfPane(gpaneId);
      if (gt === null) return;
      const op: PaneOp = { kind: "resize", before, after, share };
      const lk = layoutKeyOfGroupTab(gt);
      if (view !== null) applyLocal(lk.environment, lk.project, op);
      runPaneOpFor(gt, op);
    },
    menu: (anchor: Element, tab: string, pane: string) => openTabMenu(anchor, tab, pane),
  };
}

// Draws the group pane (its tabs are the open `groupTabs()`, the selected one is the group of the selected project) and its work-pane tree.
function drawGroupPanes(allTabs: GroupTab[]) {
  const byId = new Map(allTabs.map((t) => [t.id, t]));
  const activeMode = filesShown() ? filesMode() : null;
  const sel = activeGroupTabId() ?? allTabs[0]?.id ?? null;
  const gt = sel === null ? null : (byId.get(sel) ?? null);
  const gpaneId = "p1";
  visibleGroupPanes = [{ gpaneId, groupTab: gt, focused: true }];
  const panesHost = drawGroupTree({ tabs: allTabs, selected: sel, activeMode });
  let workTree = workTrees.get(gpaneId);
  if (!workTree) {
    workTree = createPaneTree(panesHost, workHandlersFor(gpaneId));
    workTrees.set(gpaneId, workTree);
  }
  const plusDisabled = busy || startWaits() || gt === null || view === null || view.state === "missing";
  if (gt === null) {
    const empty: TreeModel = {
      kind: "pane",
      pane: { id: "", key: "", tabs: () => [], title: "", focused: false, empty: emptyText([], undefined, false), terminal: false, editor: false, plusDisabled, activeMode, listOpen },
    };
    groupPaneHosts.set(gpaneId, workTree.drawTree(empty));
    return;
  }
  const gtTabs = tabsOfGroupTab(gt);
  syncLayoutFor(gt, gtTabs);
  const lk = layoutKeyOfGroupTab(gt);
  const layout = layoutOf(lk.environment, lk.project);
  const empty: TreeModel = {
    kind: "pane",
    pane: { id: "", key: "", tabs: () => [], title: "", focused: false, empty: emptyText(gtTabs, undefined, true), terminal: false, editor: false, plusDisabled, activeMode, listOpen },
  };
  const model = layout?.root ? treeOf(layout.root, gtTabs, layout.focus, plusDisabled, (id) => tabOfIdIn(lk, gtTabs, id), activeMode, listOpen, true) : empty;
  groupPaneHosts.set(gpaneId, workTree.drawTree(model));
}

// Yields every visible work pane across all visible group panes (for simultaneous terminal / editor / diff / definition / database / Jira / Todo rendering).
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

// Shows the terminal of the tab selected in each visible work pane across all group panes while the screen is shown.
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
  showTerminals(placements, tabOfId(tabs, selectedTab() ?? "")?.handle ?? null);
}

// Shows the editor of the file tab selected in each visible work pane while the screen is shown.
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

// Shows the difference of the diff tab selected in each visible work pane while the screen is shown.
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

// Shows the definition of the definition tab selected in each visible work pane while the screen is shown.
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

// Shows the page of the database tab selected in each visible work pane while the screen is shown.
function syncDatabase(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "database" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showDatabaseTabs(placements);
}

// Shows the detail of the task of the Todo tab selected in each visible work pane while the screen is shown (A-49).
function syncTodo(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "todo" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showTodoTabs(placements);
}

// Shows the ticket of the Jira tab selected in each visible work pane while the screen is shown.
function syncJira(items: WorkPane[] = visibleWorkPanes()) {
  const placements: { id: string; host: HTMLElement }[] = [];
  const seenIds = new Set<string>();
  for (const item of items) {
    if (item.tab.kind === "jira" && item.editorHost && !seenIds.has(item.tab.id)) {
      seenIds.add(item.tab.id);
      placements.push({ id: item.tab.id, host: item.editorHost });
    }
  }
  showJiraTabs(placements);
}

// The git worktrees that the list of branches of the file pane showed and Orca's list lacks (A-25), by target and path: the label of their heading and of the tabs of their files, and the git branch they are on.
const gitWorktrees = new Map<string, { project: string; target: string | null; path: string; label: string; gitBranch: string }>();
const gitKey = (target: string | null, path: string) => `${target ?? ""}\n${path}`;
// The worktree picked in the list of branches (A-25): the file pane shows it instead of the selected tab's worktree, for the tab that was selected then of the project then. Another tab, or another project, ends it.
let pickedWorktree: { project: string; tab: string; target: string | null; path: string; label: string } | null = null;

// The worktree the file pane shows: the one picked in the list of branches while the tab stays selected, else the selected tab's, else (no tab) the main worktree of the active project.
function filesWorktree(tabs: Tab[]): { path: string; label: string; environment: string | null; project: string } | null {
  const active = activeProject(tabs);
  if (pickedWorktree !== null) {
    if (active !== null && pickedWorktree.project === active.key && pickedWorktree.target === active.environment && pickedWorktree.tab === (selectedTab() ?? "")) {
      return { path: pickedWorktree.path, label: pickedWorktree.label, environment: pickedWorktree.target, project: pickedWorktree.project };
    }
    pickedWorktree = null;
  }
  const tab = tabOfId(tabs, selectedTab() ?? "");
  if (tab !== undefined && tab.path !== "") return { path: tab.path, label: tab.where, environment: tab.environment, project: tab.projectKey };
  if (tab !== undefined || active === null) return null;
  const main = mix.worktrees.find((w) => w.projectKey === active.key && placeOf(w) === active.environment && w.isMain);
  // A project with tabs whose layout is not answered yet has no selected tab for a moment: nothing is read for it,
  // except when the only tabs are files of the main worktree (the first file opened in a project with no tab), whose tree stays.
  if (tabs.some((t) => !isDocument(t) || t.path !== main?.path)) return null;
  return main === undefined ? null : { path: main.path, label: worktreeLabel(main), environment: placeOf(main), project: active.key };
}

// The file pane follows its worktree and the files open in it.
function drawFiles(tabs: Tab[]) {
  const active = activeProject(tabs);
  // The favorite tables of the database part follow the active project (A-52).
  syncOrcaDatabasePlace(active === null ? null : { environment: active.environment, project: active.key });
  const worktree = filesWorktree(tabs);
  const target = worktree?.environment ?? null;
  const project = worktree?.project ?? active?.key ?? "";
  // The branch of the heading is a button (A-25) for a worktree of the list that is on a git branch. It is the git branch, not Orca's name of the worktree.
  const listed = worktree === null ? undefined : mix.worktrees.find((w) => w.path === worktree.path && placeOf(w) === target);
  // A git worktree that Orca's list lacks has its branch from the list of branches.
  const git = worktree === null || listed !== undefined ? undefined : gitWorktrees.get(gitKey(target, worktree.path));
  const branch = listed !== undefined ? (listed.gitBranch !== "" && worktree?.label === worktreeLabel(listed) ? listed.gitBranch : null) : git !== undefined && git.gitBranch !== "" && worktree?.label === git.label ? git.gitBranch : null;
  syncFiles(worktree === null ? null : { target, path: worktree.path, label: worktree.label, project, branch }, worktree === null || project === "" ? new Set() : openedIn(target, project, worktree.path));
}

// A file of the file pane was pressed twice: it opens as a tab in the focused pane and is selected, and the editor takes the typing.
function openFile(relative: string) {
  const worktree = projectKey === null ? null : filesWorktree(activeTabs());
  if (worktree === null || view === null) return;
  started = null;
  const id = openEditorFile(worktree.environment, worktree.project, worktree.path, relative);
  // The select asks Rust for the layout with the new tab in it (`runPaneOp` reads the tabs when it asks).
  chooseTab(id);
  draw();
}

// A name of the editor was pressed with the Command key and the right button (A-34): the definition tab of the project (made when there is none) asks for the definition of the name. A new tab is split off below the pane of the editor that asked (A-17); the tab that is open already, wherever it is, is selected, and the layout stays.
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

// A place of a definition was opened (A-34): its file is a tab of the editor, in the pane of the editor that asked (the first pane that is not the definition's when that tab is gone), and the caret goes to the place when the text is shown. A file that is open already is selected where it is.
function openPlace(place: DefinitionOpen) {
  const { query, path, outside, line, character } = place;
  if (projectKey === null || view === null) return;
  started = null;
  const id = openEditorFile(query.target, query.project, query.path, path, outside ? query.server : null);
  // The file is in a window of its own (A-46): the window comes to the front.
  if (focusPopout(id)) return;
  const panes = panesOf(currentLayout()?.root ?? null);
  const near = panes.find((p) => p.tabs.includes(query.tab)) ?? panes.find((p) => !p.tabs.includes(place.definition));
  if (near !== undefined && !panes.some((p) => p.tabs.includes(id))) runPaneOp({ kind: "move", tab: id, pane: near.id, edge: "center" });
  else chooseTab(id);
  draw();
  goTo(id, line, character);
}

// A request to open an HTML preview tab (A-45, #985, #1868), from a Claude Code session through the app (a push of a saved environment's PC, or the screen bridge of this PC): the file is opened in the preview (A-42) as a tab in the project's work pane, optionally linked to the calling terminal handle (`ORCA_TERMINAL_HANDLE`). The request is data from outside, so Rust checks it again (`orca_preview_check`), and the list held here must have the worktree (it is read again once when it lacks it). The screen is not switched and no other project is selected for it.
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
  const alreadyOpen = filesOf(environment, key).some((f) => !f.outside && f.path === path && f.relative === relative);
  const id = openEditorFile(environment, key, path, relative);
  if (isAway(id)) {
    reloadPopoutPreview(id, terminal ?? null);
    return;
  }
  if (terminal !== undefined) setPreviewReplyTarget(id, terminal);
  if (alreadyOpen && !popout) reloadPreview(id);
  const tab = popout ? tabsOf(key, environment).find((t) => t.id === id) : undefined;
  const entry = tab === undefined ? null : popoutTab(tab, key);
  if (tab !== undefined && entry !== null) await popOutTab(entry, tab);
  else if (inActiveGroup(key, environment)) chooseTab(id);
  draw();
}

// A `file:` link ⌘+clicked in a terminal (A-8, #1304, #1350, #1796): Rust gives its path inside the worktree of the terminal; outside the worktree, this machine opens via `orca_link_open`, and a saved environment opens HTML links via `orca_remote_html_open` (local-first, then remote) while refusing non-HTML links. Inside the worktree, an HTML file (`.html` or `.htm`) opens in the default browser (A-31), and any other file is a tab of the project in the editor (A-18).
async function openTerminalLink(source: TermSource, uri: string) {
  const { path, environment } = source;
  let relative: string;
  try {
    relative = await invoke("orca_link_relative", { uri, path });
  } catch (e) {
    if (environment !== null) {
      const htmlPath = fileUriToHtmlPath(uri);
      if (htmlPath === null) throw e;
      await invoke("orca_remote_html_open", { path: htmlPath, environment });
      return;
    }
    await invoke("orca_link_open", { uri });
    return;
  }
  if (/\.html?$/i.test(relative)) await invoke("orca_file_open_in_browser", { path, relative, environment });
  else await openCheckedPreview(path, relative, environment);
}

// A plain-text file path in a terminal (A-8, #1759, #1796): ⌘+clicking an HTML path opens it in the browser (`orca_file_open_in_browser` inside the worktree, `orca_remote_html_open` outside); right-clicking opens a preview window (A-45) or editor tab (A-18) inside the worktree, and `orca_remote_html_open` (HTML) or `orca_link_open` (non-HTML, this machine only) outside the worktree.
async function openTerminalPath(source: TermSource, target: OrcaTermPath, action: TermPathAction) {
  if (target.kind === "outside") {
    if (target.html) await invoke("orca_remote_html_open", { path: target.path, environment: source.environment });
    else await invoke("orca_link_open", { uri: pathToFileUri(target.path) });
    return;
  }
  if (action === "browser") {
    await invoke("orca_file_open_in_browser", { path: source.path, relative: target.path, environment: source.environment });
    return;
  }
  await openCheckedPreview(source.path, target.path, source.environment, action === "preview");
}

registerDraftTarget("preview-open", {
  names: ["path", "relative", "terminal", "environment"],
  isOpen: () => true,
  // The target only takes a request: a read holds nothing.
  read: () => ({ path: "", relative: "", terminal: "", environment: "" }),
  write: openPreview,
});

// A table of the database part of the file pane was pressed (A-43): it opens as a tab in the focused pane and is selected, with the first page of its records; one that is open already is selected and read again.
function openDatabaseTable(profile: DatabaseProfileView, database: string, table: string) {
  const active = activeProject(activeTabs());
  if (active === null || view === null) return;
  started = null;
  chooseTab(openTable(active.environment, active.key, profile, database, table).tab.id);
  draw();
}

// 「新規クエリ」 of a database of the database part was pressed (A-43): the SQL of the database opens as a new tab in the focused pane, and takes the typing.
function openDatabaseQuery(profile: DatabaseProfileView, database: string) {
  const active = activeProject(activeTabs());
  if (active === null || view === null) return;
  started = null;
  chooseTab(openQuery(active.environment, active.key, profile, database).id);
  draw();
}

// A ticket of the Jira part of the file pane was pressed (J-2): it opens as a tab in the focused pane and is selected, and is read; one that is open already is selected and read again.
function openJiraIssue(key: string, boardId: number) {
  const active = activeProject(activeTabs());
  if (active === null || view === null) return;
  started = null;
  chooseTab(openJiraTab(active.environment, active.key, key, boardId).tab.id);
  draw();
}

// A task of the Todo part of the file pane was pressed, or a subtask or the parent of a task's detail (A-49): it opens as a tab in the focused pane and is selected; one that is open already is selected. A task that has a window of its own (T-11) brings the window to the front instead.
function openTodoTask(id: string) {
  if (focusPopout(`todo:${id}`)) return;
  const active = activeProject(activeTabs());
  if (active === null || view === null) return;
  started = null;
  chooseTab(openTaskTab(active.environment, active.key, id).id);
  draw();
}

// 「＋」 of the Jira part was pressed (J-2, #874): the tab of a new ticket opens as a tab in the focused pane and is selected; one that is open already is selected and read again.
function openNewJiraTicket(boardId: number, sprintId: number | null) {
  const active = activeProject(activeTabs());
  if (active === null || view === null) return;
  started = null;
  chooseTab(openNewJiraTab(active.environment, active.key, boardId, sprintId).id);
  draw();
}

// The difference of a file of the file pane from HEAD (its menu), or, with `commit`, of a file of a commit of the history (A-27): it opens as a tab in the focused pane and is selected; one that is open already is selected and read again.
function openDiff(relative: string, commit: DiffCommit | null = null) {
  const worktree = projectKey === null ? null : filesWorktree(activeTabs());
  if (worktree === null || view === null) return;
  started = null;
  const id = openDiffTab(worktree.environment, worktree.project, worktree.path, relative, commit);
  chooseTab(id);
  draw();
}

// The note of a start that was answered, at the bottom right (toast.ts): it waits for the tab of the session, or (Orca named neither its pane nor its terminal) says it was started. `draw` shows it on every screen, so that it goes with the wait whichever screen is shown.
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
  // A target that changed (the saved one is gone, or the file was changed): the notices and the base of the old one are not the new one's.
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

// Takes this machine's read beside a saved environment's (A-33): while this machine is the target, or the command is missing, there is none. A read that did not come with one (a poll that failed before it, an event of the stream) leaves what is held,
// and one that failed keeps the lists of the last good read and says its state, so that this machine's rows stay while it cannot be read.
function adoptHere(read: OrcaLocal | null | undefined) {
  if (view === null || view.target === null || view.state === "missing") here = null;
  else if (read) {
    here = read.state === "ready" ? read : { ...read, rows: here?.rows ?? [], worktrees: here?.worktrees ?? [], projects: here?.projects ?? [], terminals: here?.terminals ?? [] };
    hereTry = Date.now();
  }
  hereWorking = workingOf(here);
  remix();
}

// Puts the lists of the target and of this machine in one (A-33): this machine's first, and the projects newest first as each list is (a stable sort keeps this machine's first on a tie). The sidebar's count and the side pane of A-9 read `view`, not this.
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

// What a read of the lists leaves to do: a terminal that left Orca's list leaves the tabs with its screen (in each place that was read well), the order of tabs gone is dropped, and a start that waits is looked for.
function settle() {
  if (view === null) return;
  const read = [...(view.state === "ready" ? [view.target] : []), ...(here?.state === "ready" ? [null] : [])];
  if (read.length > 0) {
    const held = liveHandles();
    pruneTerminals((handle, source) => !read.includes(source.environment) || held.has(handle));
    forgetGone();
  }
  void forgetTitles();
  claimStarted();
  forgetProjectTabs();
  void maybeRestoreSelection();
}

// A start that gave a pane key or a handle waits for its tab: a Claude session's row is matched by either (as the side pane of A-9 does), a terminal by its handle, and an AI CLI's start by both (it is a plain terminal, or a Claude row when it is Claude that runs in it).
const startWaits = () => started !== null && (started.paneKey !== null || started.handle !== null);

// A start whose tab the read holds now is selected (its project and its tab, so its terminal shows); one that waited too long, even if the read failed, or one for another target, is dropped.
function claimStarted() {
  if (!startWaits()) return;
  const wait = started!;
  if (Date.now() > wait.until) {
    started = null;
    return;
  }
  if (view === null) return;
  // The list of the place the start was made in: the target's, or this machine's beside it (A-33). Another target, or no read of this machine yet, ends the wait; a list that failed (or is not read yet) keeps it till its 30 seconds are over.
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

// The order of tabs that are no longer anywhere is dropped, so it does not pile up.
function forgetGone() {
  const docs = activeGroupProjects().flatMap((m) => [
    ...filesOf(m.environment, m.key).map((f) => f.id),
    ...awayIn(m.key, []),
    ...diffsOf(m.environment, m.key).map((d) => d.id),
    ...definitionsOf(m.environment, m.key).map((d) => d.id),
    ...databaseTabsOf(m.environment, m.key).map((d) => d.id),
    ...jiraTabsOf(m.environment, m.key).map((j) => j.id),
    ...todoTabsOf(m.environment, m.key).map((k) => k.id),
  ]);
  const live = new Set<string>([...mix.rows.flatMap((r) => (r.paneKey === null ? [] : [r.handle ?? claudeTabId(r.paneKey)])), ...mix.terminals.map((t) => t.handle), ...docs]);
  for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);
  for (const handle of endedHandles) if (!live.has(handle)) endedHandles.delete(handle);
}

// Whether the language server of the worktree at `path` of `environment` is to stop (A-34): no tab of the worktree is open (a session, a terminal, a file, a difference or a definition of any project), or it has not the worktree any more in a list that was read well. A place that the screen does not list now (another saved environment than the one it shows) has no session or terminal tab open, so it needs no list: its server stops when no file or difference of the worktree is open.
function serverGone(environment: string | null, path: string) {
  const listed = environment === view?.target || (environment === null && here !== null);
  const kept = () => hasFileIn(environment, path) || awayFileIn(environment, path) || hasDiffIn(environment, path) || hasDefinitionIn(environment, path);
  if (!listed) return !kept();
  if (!listRead(environment)) return false;
  if (worktreeGone(environment, path)) return true;
  const open = mix.rows.some((r) => r.paneKey !== null && r.path === path && placeOf(r) === environment) || mix.terminals.some((t) => t.path === path && placeOf(t) === environment);
  return !open && !kept();
}

// Whether the list of `environment` is on the screen and was read well.
const listRead = (environment: string | null) => (environment === view?.target ? view?.state === "ready" : environment === null && here?.state === "ready");

// Whether Orca's list, read well, has not the worktree at `path` of `environment` any more (A-34). A list that is not on the screen or not read well does not say it.
function worktreeGone(environment: string | null, path: string) {
  return listRead(environment) && !mix.worktrees.some((w) => w.path === path && placeOf(w) === environment);
}

// The modal of A-40 shows the session it was opened for as the list has it now, and closes when the list no longer has it, when its project was selected, or when the screen is not shown.
function syncPeek() {
  const at = peeking();
  if (at === null) return;
  const place = projectPlace(at.project);
  const t = listShown() && !inActiveGroup(at.project, place) ? tabsOf(at.project, place).find((x) => x.id === at.tab) : undefined;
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

// Watches the disk of the worktrees whose files the screen shows, where the list streams (A-12, A-18). The screen calls it when another screen is shown, which lets them go, and takes the cards of the reads off (A-28).
export function watchFiles() {
  drawNotice(listShown());
  drawJiraNotices();
  syncFileWatches(shown() && !document.hidden, streamsEnvironment);
}

function drawScreen() {
  syncServers(serverGone);
  drawBadge();
  drawStarted();
  // Before the terminals of the screen are shown, so that a terminal the project selected now owns is not held by the modal.
  syncPeek();
  drawNotice(listShown());
  if (!listShown()) {
    closeGroupEdit();
    return pauseLsp();
  }
  drawFeed();
  drawGroupPanes(groupTabs());
  const tabs = activeTabs();
  drawFiles(tabs);
  // Found once: the seven syncs read the same panes.
  const panes = visibleWorkPanes();
  syncTerminal(tabs, panes);
  syncEditor(panes);
  syncDiff(panes);
  syncDefinition(panes);
  syncDatabase(panes);
  syncJira(panes);
  syncTodo(panes);
}

// ---- the stream of the list ----

// Whether this machine's Orca has a stream that is open and not down: its list and its terminals come by it, wherever the target is.
const localStreaming = () => {
  const stream = streams.get(null);
  return stream?.ready === true && !stream.down;
};

// Whether the list of the target held is streamed (and open in Rust; this machine's, only while its stream is connected).
const streaming = () => {
  if (view === null) return false;
  if (view.target === null) return localStreaming();
  return streams.get(view.target)?.ready === true;
};

// Reads whether this machine's Orca is paired, and streams or stops streaming its list by it. The first read of the list asks for it, and the settings do after a pairing is saved or revoked (A-12).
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

// The pairing of this machine's Orca was saved or revoked in the settings.
export function pairingChanged() {
  if (!screenOn("orca")) return;
  void readPairing();
}

// Streams the list of each place that has one: the target while it is a saved environment that is listed, and this machine while its Orca is paired (and the command is there), whatever the target is. It ends the stream of a place that has none any more.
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

// Opens the stream of `place`: the name of a saved environment, null for this machine's Orca.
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

// A list of the stream of the target is taken as a read that worked; a lost connection as one that failed (the rows stay, and the status says so until the list comes again).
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

// What a read after a failure, the first one and one with the command missing ask for: everything. A working list is read for its agents (the screen shown) or their count.
const clockScope = (): Scope => (view?.state !== "ready" ? "full" : listShown() ? "screen" : "badge");

// Reads the list. Only the latest request is used; `force` starts one although another is on its way (after a launch, a close or a change of the target).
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

// Reads this machine's lists while a saved environment is the target and streamed, and this machine's stream is not (A-33): the stream gives the target's, and `orca_overview` is not read by the clock then. `force` starts a read although another is on its way (after a start or a close), and the return of the older one is dropped. It is the read of the pane of A-9 for this machine (`orca_destination`),
// which changes nothing else of the screen. A read of a target that changed meanwhile is dropped, and one that failed keeps the lists of the last good one (`adoptHere`).
async function loadHere(force = false) {
  const target = view?.target ?? null;
  if ((hereLoading && !force) || target === null || !streaming() || localStreaming()) return;
  const seq = ++hereSeq;
  hereLoading = true;
  hereTry = Date.now();
  const read = await readDestination(null, false);
  if (seq !== hereSeq) return;
  hereLoading = false;
  hereTry = Date.now();
  if (view?.target !== target || !streaming() || localStreaming()) return;
  adoptHere(read);
  settle();
  draw();
}

// Reads the list again after an operation in `place` (a start, a close): `orca_overview` reads both places, and a streamed place says its own change by itself, so only this machine's is read then, and not while its stream runs.
function reread(place: string | null) {
  if (!streaming()) load(clockScope(), true);
  else if (place === null) void loadHere(true);
}

// Reads again, without a word, the files and the differences that the panes show now (the clock, and a branch of the worktree that changed).
function rereadTabs() {
  refreshEditors();
  refreshDiffs();
}

// The clock's read of the files (A-18, A-24, A-27): the tabs of files and differences that the panes show, and, while the file pane is shown, what it shows (the tree, or the history). Each skips what is still being read.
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
  // The terminals are shown only while the screen is shown.
  if (!shown()) syncTerminal();
  syncPeek();
  // The time of the rows of the work moves by the minute, with no read of the list (a streamed list is read by no clock) and no redraw of it.
  if (listShown() && !document.hidden) tickTimes();
  // The files are read again every period while the screen and the window are shown, whatever the file pane and the list do (streamed or being read).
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

// ---- the side pane's share (A-9) ----

// The last read, for a side pane to draw at once while it reads again.
export const heldOrca = () => view;

// Whether the list of `environment` is streamed (null: this machine's, while its stream is connected, whatever the target is): only then can a pane of A-9 or a tab stream the terminal of a session in it (A-12).
export const streamsEnvironment = (environment: string | null) => (environment === null ? view !== null && localStreaming() : streaming() && view?.target === environment);

// Reads the list for a side pane (the agents with their terminals, and the worktrees), whatever screen is shown, and gives what is held after it. `force` starts the read although another is on its way (the first read of a pane and the read after a send); the poll of a shown session does not. The first read of the app asks for the target too.
export async function refreshOrca(force: boolean) {
  // A streamed list is what Orca holds now.
  if (!streaming()) await load(view?.state === "ready" ? "screen" : "full", force);
  return view;
}

// Reads the lists of one destination for the side pane (A-9), whatever target the Orca screen holds, and changes nothing of the screen. A `force` false (the poll of a shown session) does not ask for the saved environments again. A read that threw is a failed one.
export async function readDestination(environment: string | null, force: boolean): Promise<OrcaOverview> {
  try {
    return await invoke("orca_destination", { environment, force });
  } catch (e) {
    return { state: "failed", message: String(e), target: environment, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false };
  }
}

// Selects the session of the pane `paneKey` on the Orca screen and shows the screen ("開発画面で開く"). A session the list does not hold yet leaves the project and the tab as they are, and the work pane is shown all the same.
// `environment` is where the session runs (null: this machine, else the name of the saved environment), and only a row of that place is the session: the list holds the rows of this machine beside the target's (A-33), and the same pane key in another place is another session.
// `follow` is given by a hand-over (A-9) with the handle its launch answered: a session that the list does not hold yet is followed as the plus follows its start, so once the list holds it, its project and tab are selected.
// A place that is neither the target nor this machine is not in the list, so the screen is shown with the selection as it is.
export function openInOrca(paneKey: string | null, environment: string | null, follow?: { handle: string | null }) {
  const row = paneKey === null ? null : (mix.rows.find((r) => r.paneKey === paneKey && placeOf(r) === environment) ?? null);
  if (row) {
    selectionSeq++;
    setProject(row.projectKey);
    chooseTab(rowTabId(row) ?? claudeTabId(row.paneKey!));
  } else if (follow !== undefined && (paneKey !== null || follow.handle !== null)) {
    started = { kind: "claude", paneKey, handle: follow.handle, target: environment, until: Date.now() + START_WAIT_MS };
    claimStarted();
  }
  setScreen("orca");
}

// The Orca screen is shown: what was read stays on screen while a new read is on its way.
export function showOrca() {
  show("orca");
  readAgents(true);
  forgetFailed.clear();
  feedKey = "";
  draw();
  void maybeRestoreSelection();
  // The environments are read when the screen is shown, whatever read is on its way.
  load("full", true);
}

// The dialog of the worktrees, narrowed by a filter on `{repo} ・ {branch}`, under the plus of the work pane and under the chip of the side pane of A-9. A pick closes it.
export function openWorktreeDialog(anchor: Element, worktrees: OrcaWorktree[], chosen: string | null, pick: (worktree: OrcaWorktree) => void) {
  const pop = tag("div", "menu orca-dest-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "起動先の worktree");
  const filter = tag("input");
  filter.setAttribute("aria-label", "worktree を絞り込む");
  filter.placeholder = "worktree を絞り込む";
  filter.autocomplete = "off";
  const rows = tag("div", "orca-dest-list");
  const drawRows = () => {
    const q = filter.value.trim().toLowerCase();
    const hits = worktrees.filter((w) => worktreeLabel(w).toLowerCase().includes(q));
    rows.replaceChildren(
      ...(hits.length
        ? hits.map((w) => {
            const b = tag("button");
            b.type = "button";
            b.dataset.path = w.path;
            b.setAttribute("aria-current", String(w.path === chosen));
            b.append(tag("b", "", w.repo), tag("span", "", w.branch));
            b.onclick = () => {
              closeMenu();
              pick(w);
            };
            return b;
          })
        : [tag("p", "empty", "該当する worktree がありません")]),
    );
  };
  filter.oninput = drawRows;
  drawRows();
  pop.append(filter, rows);
  showMenu(anchor, pop);
  filter.focus();
}

// ---- selecting and closing ----

function saveSelection(selection: OrcaSelection | null) {
  void invoke("orca_selection_set", { selection }).catch((e) => logError("orca", e));
}

// Saves the project selected with the projects open (A-57): the tabs are kept with none selected, and with neither the file goes.
function persistSelection() {
  if (projectKey === null && openProjects.length === 0) saveSelection(null);
  else saveSelection({ kind: "project", environment: projectKey === null ? null : projectPlace(projectKey), projectKey, openProjects });
}

const sameProject = (a: OrcaProjectRef, key: string, environment: string | null) => a.projectKey === key && a.environment === environment;

function readSavedSelection(): Promise<OrcaSelection | null> {
  if (savedSelection === null) {
    savedSelection = invoke("orca_selection_get").catch((e) => {
      logError("orca", e);
      return null;
    });
  }
  return savedSelection;
}

async function maybeRestoreSelection() {
  if (selectionApplied || projectKey !== null) {
    selectionApplied = true;
    return;
  }
  const saved = await readSavedSelection();
  if (selectionApplied || projectKey !== null) {
    selectionApplied = true;
    return;
  }
  if (saved === null) {
    selectionApplied = true;
    return;
  }
  // The tabs were open with none selected.
  if (saved.projectKey === null) {
    selectionApplied = true;
    openProjects = saved.openProjects ?? [];
    draw();
    return;
  }
  const found = mix.projects.some((p) => p.key === saved.projectKey && placeOf(p) === saved.environment);
  if (found) {
    selectionApplied = true;
    openProjects = saved.openProjects ?? [];
    setProject(saved.projectKey, false);
    draw();
    return;
  }
  if (view?.state === "missing" || (listRead(saved.environment) && mix.projects.length > 0)) {
    selectionApplied = true;
    openProjects = saved.openProjects ?? [];
  }
}

// Makes `key` the selected project, and opens its group tab in the upper row when it has none (A-57, A-58): a press on a project of the list, on a session of the work, and the pick of the plus all come here.
function setProject(key: string | null, persist = true) {
  projectKey = key;
  if (key !== null) {
    selectionApplied = true;
    const place = projectPlace(key);
    if (!openProjects.some((p) => sameProject(p, key, place))) openProjects = [...openProjects, { environment: place, projectKey: key }];
    const group = groupOfProject(place, key);
    const gtId = groupTabIdOf(group?.name ?? null, place, key);
    closedGroupTabs.delete(gtId);
    if (group !== null) lastProjectInGroup.set(gtId, { environment: place, projectKey: key });
    if (persist) persistSelection();
  }
}

// The group of a project (A-58), or null: the group that has a worktree of the project at one of its paths.
const groupOfProject = (environment: string | null, key: string): GroupOf | null => groupMap(mix.worktrees).get(groupKey(environment, key)) ?? null;

// Status priority for aggregating the status of projects in a group tab (highest attention first).
const STATUS_PRIORITY: readonly OrcaStatus[] = ["question", "failed", "working", "monitoring", "interrupted", "done", "idle"];
function aggregateStatus(statuses: readonly OrcaStatus[]): OrcaStatus {
  let best = STATUS_PRIORITY.length - 1;
  for (const s of statuses) {
    const idx = STATUS_PRIORITY.indexOf(s);
    if (idx !== -1 && idx < best) best = idx;
  }
  return STATUS_PRIORITY[best];
}

// The path of a project's main worktree (else its first worktree), used when turning an ungrouped solo tab into a persistent group.
function projectPathOf(environment: string | null, key: string): string | null {
  const main = mix.worktrees.find((w) => w.projectKey === key && placeOf(w) === environment && w.isMain);
  return main?.path ?? mix.worktrees.find((w) => w.projectKey === key && placeOf(w) === environment)?.path ?? null;
}

// Canonical id for a group tab and its popout window (no control chars, unlike `groupKey` which joins with `\n`).
function groupTabIdOf(groupName: string | null, environment: string | null, key: string): string {
  return groupName !== null ? `group:${groupName}` : `solo:${environment ?? ""}/${key}`;
}

// The group tabs of the upper row (A-57, A-58): persisted groups merge their open projects into one tab at the place of the first open project of the group, and each ungrouped open project is a single-project group tab of its own.
function groupTabs(): GroupTab[] {
  const selected = projectKey === null ? null : projectPlace(projectKey);
  const tabs: GroupTab[] = [];
  const byId = new Map<string, GroupTab>();
  const map = groupMap(mix.worktrees);
  for (const ref of openProjects) {
    const project = mix.projects.find((p) => p.key === ref.projectKey && placeOf(p) === ref.environment);
    const on = projectKey !== null && sameProject(ref, projectKey, selected);
    if (project === undefined && !on) continue;
    const group = map.get(groupKey(ref.environment, ref.projectKey)) ?? null;
    const id = groupTabIdOf(group?.name ?? null, ref.environment, ref.projectKey);
    const member: GroupTabProject = {
      key: ref.projectKey,
      environment: ref.environment,
      path: group?.path ?? projectPathOf(ref.environment, ref.projectKey),
      name: project?.name ?? ref.projectKey,
      status: project?.status ?? "idle",
    };
    const existing = byId.get(id);
    if (existing !== undefined) {
      existing.projects.push(member);
      if (on) existing.selected = true;
      continue;
    }
    const status =
      group !== null
        ? aggregateStatus([member.status, ...mix.projects.filter((p) => map.get(groupKey(placeOf(p), p.key))?.name === group.name).map((p) => p.status)])
        : member.status;
    const tab: GroupTab = {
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

// Drops the tabs of projects that a list read well no longer holds (not the one selected), and saves the change.
function forgetProjectTabs() {
  const selected = projectKey === null ? null : projectPlace(projectKey);
  const isSelected = (ref: OrcaProjectRef) => projectKey !== null && sameProject(ref, projectKey, selected);
  const inClosedGroup = (ref: OrcaProjectRef) => closedGroupTabs.has(groupTabIdOf(groupOfProject(ref.environment, ref.projectKey)?.name ?? null, ref.environment, ref.projectKey));
  const kept = openProjects.filter((ref) => isSelected(ref) || (!inClosedGroup(ref) && (!listRead(ref.environment) || mix.projects.some((p) => p.key === ref.projectKey && placeOf(p) === ref.environment))));
  if (kept.length === openProjects.length) return;
  openProjects = kept;
  persistSelection();
}

// Selects the last chosen project in `tab` (or its first open project).
function pickProjectOfGroupTab(tab: GroupTab): string {
  if (tab.groupName !== null) {
    const last = lastProjectInGroup.get(tab.id);
    if (
      last !== undefined &&
      (tab.projects.some((p) => p.key === last.projectKey && p.environment === last.environment) ||
        mix.projects.some((p) => p.key === last.projectKey && placeOf(p) === last.environment && groupOfProject(placeOf(p), p.key)?.name === tab.groupName))
    ) {
      return last.projectKey;
    }
  }
  return tab.projects[0].key;
}

function selectGroupTab(tab: GroupTab) {
  selectProject(pickProjectOfGroupTab(tab));
}

// Closes a group tab (A-57, A-58): drops all open project references belonging to it, also those that the tab did not draw because their list is not read yet (the ones it cannot tell are dropped when the list is read). Its sessions go on in Orca.
function closeGroupTab(tab: GroupTab) {
  const shown = groupTabs();
  const wasFocused = tab.selected;
  // Not only the references the tab drew: a reference whose list is not read yet draws no tab, and would come back with the tab when the list is read.
  openProjects = openProjects.filter((p) => groupTabIdOf(groupOfProject(p.environment, p.projectKey)?.name ?? null, p.environment, p.projectKey) !== tab.id);
  lastProjectInGroup.delete(tab.id);
  if (tab.groupName !== null) closedGroupTabs.add(tab.id);
  const remaining = groupTabs();
  if (wasFocused) {
    selectionSeq++;
    started = null;
    const at = shown.findIndex((t) => t.id === tab.id);
    const candidate = shown[at + 1] ?? shown[at - 1];
    const nextTab = candidate === undefined ? remaining[0] : remaining.find((t) => t.id === candidate.id) ?? remaining[0];
    if (nextTab === undefined) {
      projectKey = null;
      persistSelection();
    } else setProject(pickProjectOfGroupTab(nextTab));
  } else persistSelection();
  draw();
}

// Saves a group tab's edited name and color: updates an existing group or creates a persistent group for an ungrouped solo tab.
async function saveGroupEdit(tab: GroupTab, name: string, color: GroupColor) {
  const trimmed = name.trim();
  if (tab.groupName !== null) {
    await updateProjectGroup(tab.groupName, name, color);
    if (trimmed !== "" && trimmed !== tab.groupName) {
      const remembered = lastProjectInGroup.get(`group:${tab.groupName}`);
      if (remembered !== undefined) {
        lastProjectInGroup.delete(`group:${tab.groupName}`);
        lastProjectInGroup.set(`group:${trimmed}`, remembered);
      }
    }
    return;
  }
  const projects: GroupProject[] = tab.projects.flatMap((p) => (p.path === null ? [] : [{ environment: p.environment, path: p.path }]));
  if (projects.length === 0) throw "プロジェクトのパスが見つかりません";
  await createProjectGroup(name, color, projects);
  if (trimmed !== "") lastProjectInGroup.set(`group:${trimmed}`, { environment: tab.projects[0].environment, projectKey: tab.projects[0].key });
}

// Reorders a group tab in the upper row by reordering `openProjects`, which is saved with the selection.
function reorderGroupTab(fromGroupId: string, before: string | null) {
  const shown = groupTabs();
  const fromIdx = shown.findIndex((t) => t.id === fromGroupId);
  if (fromIdx >= 0) {
    const nextOrder = [...shown];
    const [moved] = nextOrder.splice(fromIdx, 1);
    const targetIdx = before === null ? nextOrder.length : nextOrder.findIndex((t) => t.id === before);
    nextOrder.splice(targetIdx < 0 ? nextOrder.length : targetIdx, 0, moved);
    const placed = new Set<string>();
    const reordered: OrcaProjectRef[] = [];
    for (const g of nextOrder) {
      const memberKeys = new Set(g.projects.map((p) => groupKey(p.environment, p.key)));
      for (const ref of openProjects) {
        const k = groupKey(ref.environment, ref.projectKey);
        if (memberKeys.has(k) && !placed.has(k)) {
          placed.add(k);
          reordered.push(ref);
        }
      }
    }
    for (const ref of openProjects) {
      const k = groupKey(ref.environment, ref.projectKey);
      if (!placed.has(k)) reordered.push(ref);
    }
    openProjects = reordered;
    persistSelection();
  }
  draw();
}

function openGroupTabMenu(tab: GroupTab, anchor: HTMLElement) {
  const item = (label: string, icon: string, pick: () => unknown, divider = false): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick, ...(divider ? { divider } : {}) });
  const items: MenuItem[] = [
    item("別ウィンドウで開く", POPOUT_SVG, () => void popOutGroupTab(tab)),
    item("グループを編集", EDIT_SVG, () => openGroupEdit(tab, anchor, saveGroupEdit), true),
    item("閉じる", CLOSE_SVG, () => closeGroupTab(tab)),
  ];
  openMenu(anchor, items);
}

// Keeps `oldGroupName` open at `src`'s old position in `openProjects` when `src` left it and another project remains in that group.
function preserveGroupSlot(oldGroupName: string | null, srcEnv: string | null, srcKey: string) {
  if (oldGroupName === null) return;
  const remaining = mix.projects.find((p) => groupOfProject(placeOf(p), p.key)?.name === oldGroupName);
  if (remaining === undefined) return;
  const hasOpen = openProjects.some((ref) => !sameProject(ref, srcKey, srcEnv) && groupOfProject(ref.environment, ref.projectKey)?.name === oldGroupName);
  if (hasOpen) return;
  const idx = openProjects.findIndex((ref) => sameProject(ref, srcKey, srcEnv));
  const keep: OrcaProjectRef = { environment: placeOf(remaining), projectKey: remaining.key };
  if (idx >= 0) openProjects = [...openProjects.slice(0, idx), keep, ...openProjects.slice(idx)];
  else openProjects = [...openProjects, keep];
}

// Moves a dragged lower-row tab's project into another group tab in the upper row (joining a persisted group or creating one from a solo tab).
async function moveProjectToGroupTab(srcEnv: string | null, srcKey: string, srcPath: string, oldGroupName: string | null, target: GroupTab, tabId: string) {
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
  preserveGroupSlot(oldGroupName, srcEnv, srcKey);
  const withoutSrc = openProjects.filter((ref) => !sameProject(ref, srcKey, srcEnv));
  const targetKeys = new Set(target.projects.map((p) => groupKey(p.environment, p.key)));
  let insertAt = withoutSrc.length;
  for (let i = withoutSrc.length - 1; i >= 0; i--) {
    if (targetKeys.has(groupKey(withoutSrc[i].environment, withoutSrc[i].projectKey))) {
      insertAt = i + 1;
      break;
    }
  }
  openProjects = [...withoutSrc.slice(0, insertAt), { environment: srcEnv, projectKey: srcKey }, ...withoutSrc.slice(insertAt)];
  selectionSeq++;
  started = null;
  setProject(srcKey);
  chooseTab(tabId);
  draw();
}

// Removes a dragged lower-row tab's project from its persisted group and places it at the end of the upper row as a solo group tab.
async function detachProjectFromGroup(groupName: string, srcEnv: string | null, srcKey: string, srcPath: string, tabId: string) {
  try {
    await removeProjectFromGroup(groupName, { environment: srcEnv, path: srcPath });
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  preserveGroupSlot(groupName, srcEnv, srcKey);
  openProjects = [...openProjects.filter((ref) => !sameProject(ref, srcKey, srcEnv)), { environment: srcEnv, projectKey: srcKey }];
  selectionSeq++;
  started = null;
  setProject(srcKey);
  chooseTab(tabId);
  draw();
}

// Evaluates dropping a dragged lower-row tab onto any visible `.orca-gpane-bar`: onto another group tab (move into group) or onto empty space (extract from persisted group to solo tab at end).
function dropTabToGroupBar(gpaneId: string, tabId: string, x: number, y: number): GroupBarDrop | null {
  const hitBar = groupBar();
  const hit = hitBar.bar.getBoundingClientRect();
  if (x < hit.left || x >= hit.right || y < hit.top || y >= hit.bottom) return null;
  const barRect = hitBar.bar.getBoundingClientRect();
  const sourceGt = groupTabOfPane(gpaneId);
  const dragged = (sourceGt !== null ? tabsOfGroupTab(sourceGt) : activeTabs()).find((t) => t.id === tabId);
  if (dragged === undefined) return null;
  const srcKey = dragged.projectKey;
  const srcEnv = dragged.environment;
  const srcGroup = groupOfProject(srcEnv, srcKey);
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

// The plus of the upper row: a modal (A-57) of the projects that are not open, in the order of the list pane's search (the running ones first), drawn as the list pane draws them with its search field, with a footer button to add a new project (A-38). One project opens its group tab and selects it; two or more open in one group tab, made after the first (A-57, A-58).
function openProjectMenu(anchor: Element) {
  const open = new Set(openProjects.map((p) => groupKey(p.environment, p.projectKey)));
  const rows = projectRows();
  const projects = [...rows.filter((p) => !isNotRunning(p)), ...rows.filter(isNotRunning)]
    .filter((p) => !open.has(groupKey(placeOf(p), p.key)))
    .map((p) => ({ key: p.key, name: p.name, environment: placeOf(p), group: groupOfProject(placeOf(p), p.key), label: labelNode(placeOf(p), p.key) }));
  const addEnvs = view !== null && view.target !== null && view.environments.includes(view.target) ? [view.target] : [];
  openProjectPicker(anchor, projects, (picked, groupName) => void openPickedProjects(picked, groupName, anchor), {
    multiple: true,
    groupName: freeGroupName,
    worktreesOf: (p) => mix.worktrees.filter((w) => w.projectKey === p.key && placeOf(w) === p.environment).map((w) => ({ path: w.path, label: worktreeLabel(w) })),
    agentsOf: (p) => agentsOfPlace(p.environment),
    addProject: () => openAddProject(anchor, addEnvs, () => void load("full", true)),
  });
}

// The name of the group that two or more projects picked go in, made after `name` (the first of them): `name` itself, else `name 2`, `name 3` and so on, the first that no group has.
function freeGroupName(name: string) {
  const used = new Set([...groupMap(mix.worktrees).values()].map((g) => g.name));
  let free = name;
  for (let n = 2; used.has(free); n++) free = `${name} ${n}`;
  return free;
}

// The AI CLIs a place can start (A-16): the list read for it, which is waited for when its read is on its way or was never made; none when it failed.
async function agentsOfPlace(place: string | null): Promise<OrcaAgent[]> {
  if (!agentLists.has(place) && !agentReads.has(place)) readAgentsOf(place);
  await agentReads.get(place);
  return agentLists.get(place) ?? [];
}

// Opens what the modal of the plus picked: one project as its own tab, two or more as the members of a new group named `groupName`, in one group tab, which is selected on the first project. Then what each project picked is to start is started (`launchPicked`).
async function openPickedProjects(picked: PickedProject[], groupName: string, anchor: Element) {
  if (picked.length === 1) {
    selectProject(picked[0].key);
    await launchPicked(picked, anchor);
    return;
  }
  const members: GroupProject[] = [];
  for (const p of picked) {
    const path = projectPathOf(p.environment, p.key);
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
  openProjects = [...openProjects, ...picked.filter((p) => !openProjects.some((o) => sameProject(o, p.key, p.environment))).map((p) => ({ environment: p.environment, projectKey: p.key }))];
  selectProject(picked[0].key);
  await launchPicked(picked, anchor);
}

// Starts what each project picked asks for, one at a time: in the order of the rows and then of the kinds (Claude, the other AI CLIs, the terminal, the scratchpad), each in the worktree its row chose. A start that fails shows its card and the rest go on. The tab of the last session started is followed as the plus follows its start (`started`); a scratchpad asks for its file name when its turn comes, and its file is the last tab when it is the last thing that was made.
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
        last = { launched: await launchIn(startKind, worktree, kind.startsWith(AGENT_KIND) ? kind.slice(AGENT_KIND.length) : undefined), kind: startKind, target };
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

// Brings an open group popout window to the front if `key` belongs to it; returns true when focused.
function focusAwayGroup(key: string): boolean {
  const place = projectPlace(key);
  const grp = groupOfProject(place, key);
  const id = groupTabIdOf(grp?.name ?? null, place, key);
  if (focusPopout(id)) return true;
  const byProj = awayGroupForProject(place, key);
  return byProj !== null && focusPopout(byProj);
}

// Selects the project and, in it, the tab last selected there, else the first.
function selectProject(key: string) {
  if (focusAwayGroup(key)) return;
  selectionSeq++;
  started = null;
  setProject(key);
  draw();
}

// A session: selects its project and its tab.
function selectSession(key: string, id: string) {
  if (focusAwayGroup(key)) return;
  selectionSeq++;
  started = null;
  setProject(key);
  chooseTab(id);
  draw();
}

function selectTab(id: string) {
  selectionSeq++;
  started = null;
  chooseTab(id);
  const tab = activeTabs().find((t) => t.id === id);
  if (tab !== undefined && tab.projectKey !== projectKey) setProject(tab.projectKey);
  draw();
}

// Asks Rust for the layout of a specific group tab `gt`, with `op` when the user did something to it.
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

// Asks for the layout of `gt` when its tabs differ from what was last asked.
function syncLayoutFor(gt: GroupTab, tabs: Tab[]) {
  if (view === null || view.state === "missing") return;
  const lk = layoutKeyOfGroupTab(gt);
  const members = projectsOfGroupTab(gt);
  if (!members.some((m) => listRead(m.environment) || mix.projects.some((p) => p.key === m.key && placeOf(p) === m.environment))) return;
  const ids = tabs.map((t) => t.id);
  if (needsSync(lk.environment, lk.project, ids, awayOfGroupTab(gt, ids))) runPaneOpFor(gt, null);
}

// Asks Rust for the layout of the active group tab, with `op` when the user did something to it; the screen is drawn again once it answers. A failure shows its message.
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

// Selects the tab in its pane and gives the pane the focus, at once and then in Rust (nothing is asked when it is the selected tab already).
function chooseTab(id: string) {
  // A tab in a window of its own (A-46) is not in a pane: the window comes to the front.
  if (focusPopout(id)) return;
  const lk = activeLayoutKey();
  if (lk === null || view === null || selectedTab() === id) return;
  const op: PaneOp = { kind: "select", tab: id };
  applyLocal(lk.environment, lk.project, op);
  runPaneOp(op);
}

// The pane was pressed: it takes the focus.
function focusPane(pane: string) {
  const lk = activeLayoutKey();
  const layout = currentLayout();
  if (lk === null || view === null || layout === null || layout.focus === pane || !panesOf(layout.root).some((p) => p.id === pane)) return;
  const op: PaneOp = { kind: "focus", pane };
  applyLocal(lk.environment, lk.project, op);
  runPaneOp(op);
  const tabId = selectedTab();
  const tab = tabId === null ? undefined : activeTabs().find((t) => t.id === tabId);
  if (tab !== undefined && tab.projectKey !== projectKey) setProject(tab.projectKey);
  draw();
}

// Makes the row's project and tab the selection (the row has a pane key).
function pickRow(r: OrcaRow) {
  setProject(r.projectKey);
  chooseTab(rowTabId(r) ?? claudeTabId(r.paneKey!));
}

// Makes the plain terminal's project and tab the selection.
function pickTerminal(t: OrcaTerminal) {
  setProject(t.projectKey);
  chooseTab(plainTabId(t.handle));
}

// Closes a tab. An Orca terminal is closed in Orca, and the list is read at once: it leaves the tabs then, and a failure keeps the tab, shows the message and reads the list again.
// It says whether the tab was closed (the window of A-46 is ended by it); a file says no: a file in a window is closed by the page of its window. A diff, a definition and a database tab are closed here, whether a window shows them or not.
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
  if (tab.kind === "diff" || tab.kind === "definition" || tab.kind === "database" || tab.kind === "jira" || tab.kind === "todo") {
    (tab.kind === "diff" ? closeDiff : tab.kind === "definition" ? closeDefinition : tab.kind === "jira" ? closeJiraTab : tab.kind === "todo" ? closeTodoTab : closeDatabaseTab)(tab.id);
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

// The menu of a tab (the right button): it splits its pane, which takes the tab to a new pane at its right or below it (a pane with one tab cannot be split, so it has no split); on a Claude session, a terminal, a file, a diff, a definition and a database tab it opens the tab in a window of its own, also when it is alone in its pane (A-46); and on a file of a worktree it copies the file's path and its path from the worktree, as the menu of the file pane does (A-18), after a line when the split is there. A tab with neither has no menu.
function openTabMenu(anchor: Element, tab: string, pane: string) {
  const item = (label: string, icon: string, pick: () => unknown): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick });
  const split = (panesOf(currentLayout()?.root ?? null).find((p) => p.id === pane)?.tabs.length ?? 0) >= 2;
  const found = activeTabs().find((t) => t.id === tab);
  const file = found === undefined ? undefined : filesOf(found.environment, found.projectKey).find((f) => f.id === tab);
  const items: MenuItem[] = split ? [item("右に分割", COLUMNS_SVG, () => runPaneOp({ kind: "move", tab, pane, edge: "right" })), item("下に分割", ROWS_SVG, () => runPaneOp({ kind: "move", tab, pane, edge: "bottom" }))] : [];
  const entry = found === undefined ? null : popoutTab(found, found.projectKey);
  if (entry !== null && found !== undefined) items.push(item("別ウィンドウで開く", POPOUT_SVG, () => void popOutTab(entry, found)));
  if (file !== undefined && !file.outside) {
    const [path, from] = [`${file.path.replace(/\/+$/, "")}/${file.relative}`, file.relative];
    items.push({ ...item("パスのコピー", COPY_PATH_SVG, () => void copyText(path, "パスをコピーしました")), divider: items.length > 0 }, item("相対パスをコピー", COPY_PATH_SVG, () => void copyText(from, "相対パスをコピーしました")));
  }
  if (items.length > 0) openMenu(anchor, items);
}

// ---- the windows of the tabs (A-46) ----

// The worktree context for the right pane of a popout window (A-46): null when the tab has no worktree.
function popoutFilesOf(target: string | null, path: string, fallbackLabel: string): PopoutFiles | null {
  if (path === "") return null;
  const listed = mix.worktrees.find((w) => w.path === path && placeOf(w) === target);
  const git = listed !== undefined ? undefined : gitWorktrees.get(gitKey(target, path));
  const label = listed !== undefined ? worktreeLabel(listed) : git !== undefined ? git.label : fallbackLabel;
  const branch = listed !== undefined ? (listed.gitBranch !== "" && label === worktreeLabel(listed) ? listed.gitBranch : null) : git !== undefined && git.gitBranch !== "" && label === git.label ? git.gitBranch : null;
  return { path, label, branch };
}

// What the window of the tab `t` of the project `project` shows, null for a tab that has no window to show (a Claude session and a terminal that have a terminal do, a file: the scratchpad's too, and one outside the worktree that has its server, and a diff, a definition and a database tab, which the window reads again from their conditions).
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
  // A task's tab is the Todo screen's kind of window (T-11): its id, its project `todo` and its place are fixed, and it shows the task as Todoist has it.
  if (t.kind === "todo") {
    const k = todoTabsOf(place, project).find((x) => x.id === t.id);
    return k === undefined ? null : { tab: `todo:${k.taskId}`, project: "todo", title: t.title, status: "done", label: "", environment: null, files: null, content: { kind: "todo", id: k.taskId } };
  }
  if (t.kind === "database") {
    const d = databaseTabsOf(place, project).find((x) => x.id === t.id);
    return d === undefined ? null : { ...doc, content: { kind: "database", ...conditionOf(d) } };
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
  if (entry.content.kind === "group") {
    const { groupId, groupName, projects } = entry.content;
    const envs = new Set(projects.map((p) => p.environment));
    if ([...envs].some((env) => !listRead(env))) return undefined;
    const map = groupMap(mix.worktrees);
    let nextProjects = projects;
    let status: OrcaStatus = entry.status;
    if (groupName !== null) {
      const members = mix.projects.filter((p) => map.get(groupKey(placeOf(p), p.key))?.name === groupName);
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
      status = found.status;
    }
    const first = nextProjects[0];
    const firstPath = first ? projectPathOf(first.environment, first.projectKey) : null;
    const files = firstPath ? popoutFilesOf(first.environment, firstPath, entry.title) : entry.files;
    return {
      ...entry,
      status,
      label: STATUS_LABELS[status] ?? "",
      files,
      content: { kind: "group", groupId, groupName, projects: nextProjects, streamed: streamedOf(nextProjects) },
    };
  }
  // A file is no row of the list: its window holds it until it is closed.
  if (entry.content.kind === "file") {
    if (entry.files === null) return entry;
    const files = popoutFilesOf(entry.environment, entry.files.path, entry.files.label);
    return files !== null && files.label === entry.files.label && files.branch === entry.files.branch ? entry : { ...entry, files };
  }
  const documents = entry.content.kind === "diff" || entry.content.kind === "definition" || entry.content.kind === "database";
  // The list that can say is the one of the window's own place (`entry.environment`), not of the place of its project: a project that its list does not hold yet (the first read of this machine failed beside a saved environment's) is taken for the screen's target by `projectPlace`, and that list would end a window of the other place.
  // A diff, a definition and a database tab are kept by this screen (not read from the list): the window follows the tab, which a new question of the definition tab changes; it is found by the place of its project, so it waits too while neither its place's list nor its project is read.
  if (documents ? !listRead(entry.environment) && !mix.projects.some((p) => p.key === entry.project) : !listRead(entry.environment)) return undefined;
  const tabs = tabsOf(entry.project, entry.environment);
  const handle = entry.content.kind === "claude" || entry.content.kind === "terminal" ? entry.content.handle : null;
  const found = tabs.find((t) => t.id === entry.tab) ?? (handle === null ? undefined : tabs.find((t) => t.handle === handle));
  return found === undefined ? null : popoutTab(found, entry.project);
}

// The places of a group's projects whose terminals stream now, which the group window reads to stream a terminal or mirror it as the work pane does (A-46, #2004).
const streamedOf = (refs: OrcaProjectRef[]) => [...new Set(refs.map((p) => p.environment))].filter(streamsEnvironment);

// Builds the `PopoutTab` payload for popping out a group tab (A-46, A-57, A-58).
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
      projects: refs,
      streamed: streamedOf(refs),
    },
  };
}

// Opens a group tab in a window of its own (or focuses its existing window), removing it from the main window's group panes while keeping its projects in `openProjects` for return.
async function popOutGroupTab(gt: GroupTab) {
  const entry = groupPopoutTab(gt);
  if (entry === null) return;
  if (focusPopout(entry.tab)) return;
  const shown = groupTabs();
  const remaining = shown.filter((t) => t.id !== gt.id);
  if (gt.selected) {
    selectionSeq++;
    started = null;
    const at = shown.findIndex((t) => t.id === gt.id);
    const candidate = shown[at + 1] ?? shown[at - 1];
    const nextTab = candidate === undefined ? remaining[0] : remaining.find((t) => t.id === candidate.id) ?? remaining[0];
    if (nextTab === undefined) projectKey = null;
    else setProject(pickProjectOfGroupTab(nextTab), false);
  }
  await popOut(entry);
}

// Returns a popped-out group tab to the main window (ensuring its projects are in `openProjects`, and selecting it when restored).
function returnGroupTab(entry: PopoutTab, select: boolean) {
  if (entry.content.kind !== "group") return;
  for (const ref of entry.content.projects) {
    if (!openProjects.some((p) => sameProject(p, ref.projectKey, ref.environment))) {
      openProjects.push({ environment: ref.environment, projectKey: ref.projectKey });
    }
  }
  if (select || projectKey === null) {
    const first = entry.content.projects[0];
    if (first !== undefined) setProject(first.projectKey);
  } else {
    persistSelection();
  }
}

// Puts the tab in a window. A file is saved first, as a close saves it, and leaves the editor of this page (the page of the window opens it again, A-46): a save that failed or was refused keeps the tab in its pane.
async function popOutTab(entry: PopoutTab, tab: Tab) {
  // A task that has a window already, from either screen, brings it to the front and keeps the tab; else the tab leaves the pane and the window shows the task (A-49).
  if (entry.content.kind === "todo") {
    if (focusPopout(entry.tab)) return;
    await closeTab(tab);
    return popOut(entry, true);
  }
  if (entry.content.kind === "file" && !((await saveFile(entry.tab)) && (await closeFile(entry.tab)))) return;
  await popOut(entry);
}

// Opens a file in the editor, with the id its tab already has when a window gives it back; a file that a window holds is not opened a second time: the id of its tab is given, and `chooseTab` brings the window to the front.
function openEditorFile(target: string | null, project: string, path: string, relative: string, outside: string | null = null, id?: string) {
  return awayFile(target, project, path, relative, outside !== null) ?? openFileHere(target, project, path, relative, outside, id);
}

// The editor of a file window asked for the definition of a name (A-34): the definition tab is made in the project of the file, in its pane when that project is selected.
function askPopoutDefinition(query: DefinitionQuery) {
  if (view === null) return;
  if (inActiveGroup(query.project, query.target)) askDefinition(query);
  else {
    openDefinition(query);
    draw();
  }
}

// The definition tab of a window asked to open a place (A-46): it opens in the pane of the project of the question when that project is selected, and otherwise as a tab of that project, which its pane shows when it is selected.
function openPopoutPlace(place: DefinitionOpen) {
  if (view === null) return;
  if (inActiveGroup(place.query.project, place.query.target)) return openPlace(place);
  const { query, path, outside, line, character } = place;
  const id = openEditorFile(query.target, query.project, query.path, path, outside ? query.server : null);
  if (focusPopout(id)) return;
  draw();
  goTo(id, line, character);
}

// The right pane of a popout window asked to open a file (A-46, A-18): it opens in the work pane of the main window.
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

// The right pane of a popout window asked to open a working-tree diff or a commit diff (A-46, A-24, A-27): it opens in the work pane of the main window.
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

function openPopoutDatabaseTable(entry: PopoutTab, connection: string, name: string, database: string, table: string) {
  if (view === null) return;
  const id = openTable(entry.environment, entry.project, { id: connection, name }, database, table).tab.id;
  if (focusPopout(id)) return;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function openPopoutDatabaseQuery(entry: PopoutTab, connection: string, name: string, database: string) {
  if (view === null) return;
  const id = openQuery(entry.environment, entry.project, { id: connection, name }, database).id;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function popoutDatabaseGone(connection: string) {
  if (closeConnectionTabs(connection)) draw();
}

function openPopoutJira(entry: PopoutTab, key: string, boardId: number) {
  if (view === null) return;
  const id = openJiraTab(entry.environment, entry.project, key, boardId).tab.id;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function openPopoutJiraNew(entry: PopoutTab, boardId: number, sprintId: number | null) {
  if (view === null) return;
  const id = openNewJiraTab(entry.environment, entry.project, boardId, sprintId).id;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  draw();
}

function openPopoutTodo(entry: PopoutTab, taskId: string) {
  if (focusPopout(`todo:${taskId}`)) return;
  if (view === null) return;
  const id = openTaskTab(entry.environment, entry.project, taskId).id;
  if (inActiveGroup(entry.project, entry.environment)) {
    started = null;
    chooseTab(id);
  }
  if (!todoState.taskById.has(taskId)) void loadTodo(false, todoState.todo === null || todoState.kept);
  draw();
}

// A file whose window was put back, or could not be made, is opened again in its pane with the id it had, so the layout gives it its place.
function reopenFile(entry: PopoutTab) {
  if (entry.content.kind === "file") {
    const id = openEditorFile(entry.environment, entry.project, entry.content.path, entry.content.relative, entry.content.server, entry.tab);
    setPreviewReplyTarget(id, entry.content.replyTerminal ?? null);
  }
}

// The red button of a window closes its tab as the × of its pane does; a tab that the list no longer has is closed already.
async function closeWindowTab(project: string, id: string) {
  const tab = tabsOf(project).find((t) => t.id === id);
  return tab === undefined || closeTab(tab);
}

// Reads the AI CLIs of the places of the lists (A-16): this machine, and the target when it is a saved environment that is listed. A place that left the lists is forgotten and its read is dropped; nothing is read while another screen is shown, or the command is missing.
// A place that was read (well or not) is read again only by `force` (the screen being shown), never by the clock, and then only when its list could not be read or was read a minute ago or more.
function readAgents(force: boolean) {
  const want = view === null || view.state === "missing" ? [] : [null, ...(view.target !== null && view.environments.includes(view.target) ? [view.target] : [])];
  for (const place of [...agentLists.keys(), ...agentReads.keys()]) {
    if (want.includes(place)) continue;
    agentLists.delete(place);
    agentReadAt.delete(place);
    agentReads.delete(place);
  }
  if (!listShown()) return;
  const stale = (place: string | null) => agentLists.get(place) === null || Date.now() - agentReadAt.get(place)! >= AGENTS_TRUST_MS;
  for (const place of want) if (!agentReads.has(place) && (!agentLists.has(place) || (force && stale(place)))) readAgentsOf(place);
}

function readAgentsOf(place: string | null) {
  const take = (agents: OrcaAgent[] | null, error?: unknown) => {
    // Dropped: the place left the lists, or a newer read of it took its turn.
    if (agentReads.get(place) !== read) return;
    agentReads.delete(place);
    // The screen was left meanwhile: nothing is kept or shown.
    if (!listShown()) return;
    agentLists.set(place, agents);
    agentReadAt.set(place, Date.now());
    // A place whose read of the list failed says so on its card already.
    if (agents === null) readFailed(place) ? logError("orca", error) : showFailure("orca", error);
  };
  const read: Promise<void> = invoke("orca_agents_installed", { environment: place }).then(
    (agents) => take(agents),
    (e) => take(null, e),
  );
  agentReads.set(place, read);
}

// The plus (A-16, A-29): at the top a project switcher row (`.orca-start-project`) that defaults to the active tab's project (or the group's representative project), then a separator, then the row of the icons of "ターミナルを開く" and "スクラッチパッド" above a line and the rows of the AI CLIs that the target project's place can start ("Claude を起動" first, when it is listed).
// A place whose list was never read is waited for first.
async function openStartMenu(anchor: Element, chosen?: { key: string; environment: string | null }) {
  if (view === null || projectKey === null) return;
  const from = projectKey;
  const target = chosen ?? activeProject(activeTabs());
  if (target === null) return;
  const place = target.environment;
  if (!agentLists.has(place) && !agentReads.has(place)) {
    readAgents(false);
    if (!agentLists.has(place) && !agentReads.has(place)) readAgentsOf(place);
  }
  await agentReads.get(place);
  if (view === null || projectKey !== from || !listShown()) return;
  const list = agentLists.get(place);
  if (list === undefined) return;
  const targetName = mix.projects.find((p) => p.key === target.key && placeOf(p) === place)?.name ?? target.key;
  const header = tag("button", "orca-start-project");
  header.type = "button";
  header.setAttribute("role", "menuitem");
  header.dataset.project = target.key;
  header.append(tag("span", "orca-start-project-name", targetName));
  if (place !== null) {
    const env = tag("span", "orca-env", place);
    env.title = place;
    header.append(env);
  }
  const chevron = tag("span", "orca-start-project-chevron");
  chevron.setAttribute("aria-hidden", "true");
  chevron.innerHTML = CHEVRON_SVG;
  header.append(chevron);
  header.onclick = () => {
    const rows = projectRows();
    const projects = [...rows.filter((p) => !isNotRunning(p)), ...rows.filter(isNotRunning)].map((p) => ({
      key: p.key,
      name: p.name,
      environment: placeOf(p),
      group: groupOfProject(placeOf(p), p.key),
      label: labelNode(placeOf(p), p.key),
    }));
    openProjectPicker(anchor, projects, ([picked]) => void openStartMenu(anchor, { key: picked.key, environment: picked.environment }));
  };
  const row = (label: string, icon: string, pick: (worktree: OrcaWorktree) => unknown): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick: () => void chooseWorktree(anchor, target.key, place, pick) });
  const rows: MenuItem[] = [
    ...(list?.some((a) => a.id === "claude") ? [row("Claude を起動", withClass(CLAUDE_SVG, "orca-start-claude"), (w) => start("claude", w))] : []),
    ...(list ?? []).filter((a) => a.id !== "claude").map((a) => row(`${a.name} を起動`, AGENT_SVG, (w) => start("agent", w, a.id))),
  ];
  openMenu(anchor, rows, {
    header,
    icons: [
      { label: "ターミナルを開く", icon: TERMINAL_SVG, pick: () => void chooseWorktree(anchor, target.key, place, (w) => start("terminal", w)) },
      { label: "スクラッチパッド", icon: SCRATCHPAD_SVG, pick: () => void chooseWorktree(anchor, target.key, place, (w) => void askScratchpad(anchor, w.path, placeOf(w), target.key)) },
    ],
  });
}

// A project with one worktree acts in it at once; with none or more than one, the dialog of the worktrees narrowed to the project's asks (a project with none says so there).
function chooseWorktree(anchor: Element, key: string, environment: string | null, act: (worktree: OrcaWorktree) => void) {
  if (view === null) return;
  const mine = mix.worktrees.filter((w) => w.projectKey === key && placeOf(w) === environment);
  if (mine.length === 1) act(mine[0]);
  else openWorktreeDialog(anchor, mine, null, act);
}

// Adds `target` to `from`'s group: appends to a persisted group or creates a persistent group named after `from` when solo.
async function ensureInGroup(fromKey: string, fromEnv: string | null, targetKey: string | null, targetEnv: string | null, fallbackPath: string, fallbackFromPath?: string) {
  if (targetKey !== null && fromKey === targetKey && fromEnv === targetEnv) return;
  const fromGroup = groupOfProject(fromEnv, fromKey);
  const targetGroup = targetKey !== null ? groupOfProject(targetEnv, targetKey) : null;
  const targetPath = targetGroup?.path ?? (targetKey !== null ? projectPathOf(targetEnv, targetKey) : null) ?? fallbackPath;
  if (fromGroup !== null) {
    if (targetGroup?.name === fromGroup.name) return;
    await addProjectToGroup(fromGroup.name, { environment: targetEnv, path: targetPath });
    return;
  }
  const fromPath = projectPathOf(fromEnv, fromKey) ?? fallbackFromPath ?? null;
  if (fromPath === null) return;
  const fromName = mix.projects.find((p) => p.key === fromKey && placeOf(p) === fromEnv)?.name ?? fromKey;
  await createProjectGroup(fromName, null, [
    { environment: fromEnv, path: fromPath },
    { environment: targetEnv, path: targetPath },
  ]);
}

// Adds `target` to the currently selected group when launching from `+` in another project outside it: appends to a persisted group or creates a persistent group named after the current solo project.
async function ensureInCurrentGroup(targetKey: string, targetEnv: string | null, fallbackPath: string) {
  if (projectKey === null) return;
  await ensureInGroup(projectKey, projectPlace(projectKey), targetKey, targetEnv, fallbackPath);
}

// Puts a teammate started via MCP (`teammate_start`, A-59, #1979) into the calling session's group without changing the currently selected tab.
async function handleTeammateStarted(payload: TeammateStarted) {
  if (!payload.callerTerminal) return;
  const caller =
    mix.rows.find((r) => r.handle === payload.callerTerminal && r.projectKey !== "") ??
    mix.terminals.find((t) => t.handle === payload.callerTerminal && t.projectKey !== "");
  if (caller === undefined) return;
  const fromKey = caller.projectKey;
  const fromEnv = placeOf(caller);
  const targetEnv = payload.environment ?? null;
  const cleanPath = payload.project.replace(/\/+$/, "") || "/";
  const targetWorktree = mix.worktrees.find((w) => placeOf(w) === targetEnv && (w.path.replace(/\/+$/, "") || "/") === cleanPath && w.projectKey !== "");
  const targetKey = targetWorktree?.projectKey ?? null;
  if (targetKey === fromKey && targetEnv === fromEnv) return;
  if (targetKey === null && fromEnv === targetEnv && (caller.path.replace(/\/+$/, "") || "/") === cleanPath) return;
  try {
    await ensureInGroup(fromKey, fromEnv, targetKey, targetEnv, cleanPath, caller.path);
  } catch (e) {
    showFailure("orca", e);
    return;
  }
  if (targetKey !== null && !openProjects.some((p) => sameProject(p, targetKey, targetEnv))) {
    openProjects = [...openProjects, { environment: targetEnv, projectKey: targetKey }];
    persistSelection();
    draw();
  }
}

// Asks for the name of the scratchpad file in the worktree at `path` (A-29). The file opens in the target project (joining the current group if outside it); a selection made meanwhile leaves it made and not opened. It answers when the popover is gone: true when the file was opened and selected, false when the popover was dismissed (a press elsewhere, Escape, 「やめる」) or the file was not opened.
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

// One call that starts Claude, another AI CLI (`agent`) or a plain terminal in the worktree (A-16), with the answer of Orca (the pane and the terminal it made).
function launchIn(kind: StartKind, worktree: OrcaWorktree, agent?: string): Promise<OrcaStarted> {
  const { path } = worktree;
  const environment = placeOf(worktree);
  return kind === "agent" ? invoke("orca_agent_launch", { path, agent: agent!, environment }) : invoke(kind === "claude" ? "orca_start" : "orca_terminal_create", { path, environment });
}

// Starts Claude (with no first prompt: the user types it in the terminal), another AI CLI (`agent`, A-16) or a plain terminal in the worktree, once; a failure shows its message. The project and its tab stay selected, and the new tab is followed: once the list holds it, it is selected.
async function start(kind: StartKind, worktree: OrcaWorktree, agent?: string) {
  if (busy || startWaits() || view === null) return;
  const { path } = worktree;
  const target = placeOf(worktree);
  const seq = selectionSeq;
  busy = true;
  started = null;
  draw();
  try {
    const launched = await launchIn(kind, worktree, agent);
    if (selectionSeq === seq) {
      try {
        await ensureInCurrentGroup(worktree.projectKey, target, path);
      } catch (e) {
        showFailure("orca", e);
      }
    }
    // A selection made while the start was on its way is not left for the new tab.
    if (selectionSeq === seq) {
      started = { kind, paneKey: launched.paneKey, handle: launched.handle, target, until: Date.now() + START_WAIT_MS };
      // A streamed list that held the new tab before this reply came is matched now; no event is to come for it.
      claimStarted();
    }
    reread(target);
  } catch (e) {
    showFailure("orca", e);
  } finally {
    busy = false;
    draw();
  }
}

// A-34: the Claude tab that the language server part started in the worktree of `target` (or found again, which Rust answers when the tab of that worktree and language is still listed) is followed as the plus follows its start: once the list holds it, it is selected. The list is read at once, so a new tab appears and an old one is selected again.
function followLsp(launched: OrcaStarted, target: string | null) {
  started = { kind: "claude", paneKey: launched.paneKey, handle: launched.handle, target, until: Date.now() + START_WAIT_MS };
  claimStarted();
  reread(target);
}

const GROUP_MODES = new Set<FilesMode>(["database", "jira", "todo"]);

function drawGroupTools() {
  syncGroupTools(filesShown() ? filesMode() : null);
}

// Opens the file pane on `next` (or switches to it if already open) and moves focus to the matching mode icon in `#orca-files-bar`.
function openFilesAndDraw(next: FilesMode) {
  openFilesAs(next);
  draw();
  document.getElementById(`orca-files-mode-${next}`)?.focus({ preventScroll: true });
}

// Pressing a group tool button at the right end of the group pane's bar toggles or switches `#orca-files` to that mode.
function pressGroupTool(next: FilesMode) {
  if (filesShown() && filesMode() === next) {
    closeFilesAndDraw(next);
    return;
  }
  openFilesAndDraw(next);
}

// Pressing a project-specific tool button under a pane's tab strip focuses that pane first, then toggles or switches `#orca-files` to that mode.
function pressPaneTool(pane: string, next: FilesMode) {
  const focused = currentLayout()?.focus ?? null;
  const samePane = pane === "" || focused === null || focused === pane;
  if (!samePane) focusPane(pane);
  if (samePane && filesShown() && filesMode() === next) {
    closeFilesAndDraw(next);
    return;
  }
  openFilesAndDraw(next);
}

// Pressing the active mode icon closes the file pane (A-18) and returns focus to its trigger button in `#orca-ptabbar` or the focused pane's `.orca-pane-tools`.
function closeFilesAndDraw(from: FilesMode) {
  if (!filesShown()) return;
  toggleFiles();
  draw();
  if (GROUP_MODES.has(from)) {
    document.querySelector<HTMLElement>(`#orca-group-tools .orca-group-tool[data-mode="${from}"]`)?.focus({ preventScroll: true });
    return;
  }
  const target =
    document.querySelector<HTMLElement>(`#orca-panes .orca-pane[data-focused="true"] .orca-pane-tool[data-mode="${from}"]`) ??
    document.querySelector<HTMLElement>(`#orca-panes .orca-pane .orca-pane-tool[data-mode="${from}"]`);
  target?.focus({ preventScroll: true });
}

// Closes the list of projects with its divider, or opens it again (A-23). The divider's ratio is kept, so the list opens at the width it had.
// The pressed button is hidden by it, so the focus goes on to the button that is shown now.
function toggleList() {
  const focused = document.activeElement?.classList.contains("list-toggle") ?? false;
  listOpen = !listOpen;
  if (!listOpen) closeUsagePopup();
  $("orca-list").hidden = !listOpen;
  $("orca-split").hidden = !listOpen;
  drawListToggle($("orca-list-toggle"), listOpen);
  draw();
  if (focused) {
    const shown = [...document.querySelectorAll<HTMLElement>(".list-toggle")].find((b) => b.offsetParent !== null);
    shown?.focus({ preventScroll: true });
  }
}

export function initOrca() {
  initOrcaTerminal(
    (e) => showFailure("orca", e),
    (source, uri) => void openTerminalLink(source, uri).catch((e) => showFailure("orca", e)),
    (source, target, action) => void openTerminalPath(source, target, action).catch((e) => showFailure("orca", e)),
  );
  initPeek(statusIcon, selectSession);
  initWorkTodoPopout((id) => {
    if (todoState.taskById.has(id)) openTodoTask(id);
  });
  initOrcaTodo({
    open: openTodoTask,
    changed: draw,
    active: () => currentScreen() === "orca",
    load: (withDone) => void loadTodo(false, withDone),
  });
  initPopout({
    changed: draw,
    close: closeWindowTab,
    reopen: reopenFile,
    returnGroup: returnGroupTab,
    definition: askPopoutDefinition,
    place: openPopoutPlace,
    lost: (id, error) => void lostConnection(id, error),
    openFile: openPopoutFile,
    openDiff: openPopoutDiff,
    branchSwitched: popoutBranchSwitched,
    worktreePicked: popoutWorktreePicked,
    filesDeleted: popoutFilesDeleted,
    fileMoved: popoutFileMoved,
    openDatabaseTable: openPopoutDatabaseTable,
    openDatabaseQuery: openPopoutDatabaseQuery,
    databaseGone: popoutDatabaseGone,
    openJira: openPopoutJira,
    openJiraNew: openPopoutJiraNew,
    openTodo: openPopoutTodo,
    lspChanged: ({ target, project }) => resolveServers(target, project),
    lspStarted: followLsp,
    failed: (e) => showFailure("orca", e),
  });
  initSplit($("orca"), $("orca-split"), { side: "left", min: 0.15, max: 0.5, initial: 0.19, property: "--list-w" });
  initSplit($("orca-session"), $("orca-files-split"), { side: "right", min: 0.15, max: 0.4, initial: 0.25, property: "--files-w" });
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
  initDatabaseTabs({ lost: (id, error) => void lostConnection(id, error) });
  initOrcaDatabase({ table: openDatabaseTable, query: openDatabaseQuery, gone: (id) => {
      if (closeConnectionTabs(id)) draw();
    } });
  // A new ticket was made in its tab (J-2, #874): the tab is selected, with the key as its title.
  initJiraTab({
    created: (t) => {
      if (inActiveGroup(t.project, t.target)) chooseTab(t.id);
      draw();
    },
  });
  initOrcaJira({
    open: openJiraIssue,
    create: openNewJiraTicket,
    active: () => currentScreen() === "orca",
    projectName: listedProjectName,
  });
  initOrcaFiles({ open: (relative) => openFile(relative), diff: (relative) => openDiff(relative), commitDiff: openDiff, close: closeFilesAndDraw, syncDatabase: syncOrcaDatabase, syncJira: syncOrcaJira, refreshJira: refreshOrcaJira, syncTodo: syncOrcaTodo,
    // A-25: after the app's own switch the tabs shown are read again with the tree, and the list (a streamed one is read again by Rust, which the switch told).
    // A git worktree that Orca's list lacks is on the branch the switch made, which the list cannot say.
    switched: (here, branch) => {
      const git = gitWorktrees.get(gitKey(here.target, here.path));
      if (git !== undefined) git.gitBranch = branch;
      rereadTabs();
      void refreshOrca(true);
    },
    // A-25: a worktree picked in the list of branches is shown in the file pane, for as long as the tab selected now stays selected. One that Orca's list lacks is named after the project and its folder.
    picked: (here, worktree) => {
      if (projectKey === null) return;
      const listed = mix.worktrees.find((w) => w.path === worktree.path && placeOf(w) === here.target);
      const name = mix.projects.find((p) => p.key === here.project && placeOf(p) === here.target)?.name ?? "";
      const label = listed !== undefined ? worktreeLabel(listed) : worktreeLabel({ repo: name, branch: worktree.name });
      if (listed === undefined) gitWorktrees.set(gitKey(here.target, worktree.path), { project: here.project, target: here.target, path: worktree.path, label, gitBranch: worktree.gitBranch });
      pickedWorktree = { project: here.project, tab: selectedTab() ?? "", target: here.target, path: worktree.path, label };
      draw();
    },
    // A-25: a git worktree that the answer of the list of branches does not hold any more is forgotten.
    read: (here, read) => {
      for (const [key, git] of gitWorktrees) {
        if (git.project === here.project && git.target === here.target && !read.some((w) => w.path === git.path)) gitWorktrees.delete(key);
      }
    },
    moved: rereadTabs,
    watching: () => {
      watchFiles();
      drawGroupTools();
      const mode = filesShown() ? filesMode() : null;
      const focusId = visibleGroupPanes[0]?.gpaneId ?? null;
      for (const [id, wt] of workTrees) wt.syncPaneTools(mode, id === focusId);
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
  });
  // The clock and the first read of the list run while the development screen is on in the menu (A-50). Turning it off stops them and ends the streams; turning it on reads the list again.
  let clock: number | null = null;
  const onVisible = () => {
    // A session shown again after the window was hidden is seen.
    drawBadge();
    // The clock does not draw the list (`tickTimes`), so it is drawn once here, as the window comes back.
    if (listShown()) drawFeed();
    refresh();
    watchFiles();
  };
  whileOn(
    "orca",
    () => {
      clock = window.setInterval(refresh, (1000 * shownMs()) / SHOWN_MS);
      document.addEventListener("visibilitychange", onVisible);
      drawBadge();
      void load("full");
    },
    () => {
      if (clock !== null) window.clearInterval(clock);
      clock = null;
      document.removeEventListener("visibilitychange", onVisible);
      // The read on its way is dropped, the connections of the streams are closed, and the count goes.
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
  const add = $("orca-add");
  // The places are this Mac and the target when it is a saved environment: those are the lists the screen reads again after the add (A-33).
  add.onclick = () => openAddProject(add, view !== null && view.target !== null && view.environments.includes(view.target) ? [view.target] : [], () => void load("full", true));
  initGroupTree($("orca-gpanes"), {
    select: selectGroupTab,
    close: closeGroupTab,
    plus: openProjectMenu,
    edit: (tab, anchor) => openGroupEdit(tab, anchor, saveGroupEdit),
    menu: openGroupTabMenu,
    popout: () => {
      const gt = groupTabOfPane("p1");
      if (gt !== null) void popOutGroupTab(gt);
    },
    groupTool: pressGroupTool,
    reorder: reorderGroupTab,
  });
  onProjectLabelsChange(() => {
    if (listShown()) drawFeed();
  });
  // The groups (A-58) change the list, the upper row tabs, the lower row multi-project tabs and the file pane: draw the whole screen again.
  onProjectGroupsChange(() => {
    // A closed tab ends with its group. While a list of an open project is not read, the groups of its projects cannot be told, so none ends.
    if (openProjects.every((ref) => listRead(ref.environment))) {
      const names = new Set([...groupMap(mix.worktrees).values()].map((g) => `group:${g.name}`));
      for (const id of closedGroupTabs) if (!names.has(id)) closedGroupTabs.delete(id);
    }
    if (!listShown()) return;
    draw();
  });
  initProjectGroups();
  window.__TAURI__.event
    .listen<TeammateStarted>("teammate-started", ({ payload }) => {
      void handleTeammateStarted(payload);
    })
    .catch((e) => logError("orca", e));
  void loadProjectLabels();
  void loadTitles();
  void maybeRestoreSelection();
}
