// Where the Orca screen streams (A-12), the clock does not read the tree while its worktree is watched, unless a folder of `node_modules` or `.git` is open (Orca does not watch them); it still asks the marks of the folders that were read (`rereadChanges`), because a commit is no change that Orca tells.
import type { OrcaDeleteEntry } from "./bindings/OrcaDeleteEntry";
import type { OrcaDeleted } from "./bindings/OrcaDeleted";
import type { OrcaDir } from "./bindings/OrcaDir";
import type { OrcaFileEntry } from "./bindings/OrcaFileEntry";
import type { OrcaFilesAll } from "./bindings/OrcaFilesAll";
import type { OrcaGitChange } from "./bindings/OrcaGitChange";
import type { OrcaGitMark } from "./bindings/OrcaGitMark";
import type { OrcaGitWorktree } from "./bindings/OrcaGitWorktree";
import { $, composing, tag } from "./dom.js";
import { confirmDelete, confirmDeleteMany, confirmRevert } from "./hint.js";
import { CHEVRON_SVG, CLOSE_SVG, COPY_PATH_SVG, DELETE_SVG, DIFF_SVG, DOWNLOAD_SVG, FILE_SVG, FOLDER_SVG, MINUS_CIRCLE_SVG, MOVE_SVG, OPEN_SVG, PLUS_SVG, RETURN_SVG, SEARCH_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openMenu } from "./menu.js";
import { isFolderWorktree } from "./orca-folder.js";
import { closeBranchDialog, openBranchDialog } from "./orca-branch.js";
import type { DiffCommit } from "./orca-diff.js";
import { checkHistory, initHistory, refreshHistory, reloadHistory, syncHistory } from "./orca-history.js";
import { syncLsp } from "./orca-lsp.js";
import { syncSessions } from "./orca-sessions.js";
import { type Dropped, fileBase64, listenForDrops } from "./orca-attach.js";
import { initSplit } from "./split.js";
import { toast } from "./toast.js";
import { showFailure } from "./error-card.js";

export interface FilesContext {
  target: string | null;
  path: string;
  label: string;
  project: string;
  branch: string | null;
}

export type ProjectMode = "files" | "history" | "server";

export interface FilesProjectOption {
  id: string;
  name: string;
  context: FilesContext;
  opened: Set<string>;
}

export const projectOptionId = (target: string | null, project: string) => `${target ?? ""}\0${project}`;

interface Listing {
  dir: OrcaDir | null;
  error: string | null;
  busy: boolean;
}

let shown = false;
let mode: FilesMode = "files";
let topMode: FilesMode | null = null;
let bottomMode: FilesMode | null = null;
let context: FilesContext | null = null;
let generation = 0;
const listings = new Map<string, Listing>();
// It outlives the listings, so a read again keeps the marks until the answer replaces them. `asked` counts the questions of each folder, so that only the last answer is taken.
const changes = new Map<string, OrcaGitMark>();
const asked = new Map<string, number>();
const expanded = new Set<string>();
// A row that is not drawn any more (its folder closed, or it is gone) leaves the selection, so what is deleted is what is drawn selected.
const selected = new Map<string, boolean>();
let anchor: string | null = null;
let drawn = "";
let version = 0;
let waiting = false;
interface Creating {
  dir: string;
  folder: boolean;
  text: string;
  busy: boolean;
}
let creating: Creating | null = null;
interface Renaming {
  from: string;
  folder: boolean;
  text: string;
  busy: boolean;
}
let renaming: Renaming | null = null;
let moving = false;
let dropDir: string | null = null;
let dropBusy = false;
let dropping: { dir: string; done: number; total: number } | null = null;
let asking: { skip: () => void } | null = null;
const DRAG_PX = 5;
const DRAG_OPEN_MS = 600;
// Whether the tree is being replaced: the loss of the field that goes with it is not a blur of the owner.
let redrawing = false;
let defaultContext: FilesContext | null = null;
let defaultOpened = new Set<string>();
let groupOptions: FilesProjectOption[] = [];
const modeOverride: Record<ProjectMode, string | null> = { files: null, history: null, server: null };
let openFile: (relative: string, here?: FilesContext) => void = () => {};
let openDiff: (relative: string, here?: FilesContext) => void = () => {};
let openCommitDiff: (relative: string, commit: DiffCommit, here?: FilesContext) => void = () => {};
let branchSwitched: (here: FilesContext, branch: string) => void = () => {};
let worktreePicked: (here: FilesContext, worktree: OrcaGitWorktree) => void = () => {};
let worktreesRead: (here: FilesContext, worktrees: OrcaGitWorktree[]) => void = () => {};
let branchMoved: () => void = () => {};
let modeChanged: () => void = () => {};
let treeAgain = false;
// The branch the app itself just switched the worktree to: the tree and the history were read for it then, so the list that shows it starts no second read.
let switchedTo: string | null = null;
let gone: (here: FilesContext, deleted: OrcaDeleteEntry[]) => void = () => {};
let hold: (here: FilesContext, relative: string) => Promise<(to: string | null) => void> = async () => () => {};
let onModesChange: (modes: Set<FilesMode>) => void = () => {};

// The heading as it is drawn (the label and the branch), so that the branch button stays while the list under it is open.
let drawnTitle = "";
let opened = new Set<string>();
let searchOpen = false;
let searchQuery = "";
let allFilesCache: OrcaFilesAll | null = null;
let allFilesBusy = false;
let allFilesQueued = false;
let allFilesToken = 0;

export type FilesMode = "files" | "history" | "server" | "sessions";

const isProjectMode = (m: FilesMode | null) => m === "files" || m === "history" || m === "server";
const isModeOpen = (m: FilesMode) => topMode === m || bottomMode === m;
const panelIdOf = (m: FilesMode) => (m === "files" ? "orca-files-panel" : `orca-${m}`);

export const filesShown = () => topMode !== null || bottomMode !== null;

export function syncContainerVisibility() {
  const open = filesShown();
  shown = open;
  $("orca-files").hidden = !open;
  $("orca-files-split").hidden = !open;
}

// A-65: while the panel of a bot holds this pane, it is the one file tree of the bot's folder, and the rail does not move it.
let held: { top: FilesMode | null; bottom: FilesMode | null; mode: FilesMode } | null = null;

export function holdFilesOnly(on: boolean) {
  if (on === (held !== null)) return;
  if (held === null) {
    held = { top: topMode, bottom: bottomMode, mode };
    topMode = "files";
    bottomMode = null;
    mode = "files";
  } else {
    ({ top: topMode, bottom: bottomMode, mode } = held);
    held = null;
  }
  syncContainerVisibility();
  syncModes();
}

export function toggleFiles() {
  if (held !== null) return;
  if (filesShown()) {
    topMode = null;
    bottomMode = null;
  } else {
    topMode = mode;
  }
  syncContainerVisibility();
  syncModes();
}

export function toggleRailMode(zone: "top" | "bottom", next: FilesMode) {
  if (held !== null) return;
  if (zone === "top") {
    topMode = topMode === next ? null : next;
    if (topMode !== null && bottomMode === topMode) bottomMode = null;
  } else {
    bottomMode = bottomMode === next ? null : next;
    if (bottomMode !== null && topMode === bottomMode) topMode = null;
  }
  if (topMode !== null) mode = topMode;
  else if (bottomMode !== null) mode = bottomMode;
  syncContainerVisibility();
  syncModes();
  modeChanged();
}

export function moveRailMode(moved: FilesMode, from: "top" | "bottom", to: "top" | "bottom") {
  if (from === to || held !== null) return;
  if (from === "top" && topMode === moved) {
    topMode = null;
    bottomMode = moved;
  } else if (from === "bottom" && bottomMode === moved) {
    bottomMode = null;
    topMode = moved;
  } else {
    return;
  }
  syncContainerVisibility();
  syncModes();
  modeChanged();
}

function syncModes() {
  const pool = $("orca-files-pool");
  const topSlot = $("orca-files-top");
  const bottomSlot = $("orca-files-bottom");
  const vsplit = $("orca-files-vsplit");
  for (const m of ["files", "history", "server", "sessions"] as const) {
    const el = $(panelIdOf(m));
    if (topMode === m) {
      if (el.parentElement !== topSlot) topSlot.append(el);
      el.hidden = false;
    } else if (bottomMode === m) {
      if (el.parentElement !== bottomSlot) bottomSlot.append(el);
      el.hidden = false;
    } else {
      el.hidden = true;
      if (el.parentElement !== pool) pool.append(el);
    }
  }
  topSlot.hidden = topMode === null;
  bottomSlot.hidden = bottomMode === null;
  const split = topMode !== null && bottomMode !== null;
  vsplit.hidden = !split;
  $("orca-files").dataset.split = String(split);
  $("orca-files-head").hidden = !isProjectMode(topMode);
  $("orca-files-bottom-head").hidden = !isProjectMode(bottomMode);
  const active = new Set<FilesMode>();
  if (topMode !== null) active.add(topMode);
  if (bottomMode !== null) active.add(bottomMode);
  onModesChange(active);
  const historyCtx = contextOfMode("history");
  const serverCtx = contextOfMode("server");
  syncHistory(historyCtx === null ? null : { target: historyCtx.target, path: historyCtx.path }, isModeOpen("history"));
  syncLsp(serverCtx === null ? null : { target: serverCtx.target, project: serverCtx.project, path: serverCtx.path }, isModeOpen("server"));
  syncSessions(isModeOpen("sessions"));
  drawDrop();
  drawTitle();
  syncSearchControls();
  if (isModeOpen("files") && context !== null) {
    if (!listings.has("")) void readDir("");
    if (searchOpen && (allFilesCache === null || allFilesQueued) && !allFilesBusy) {
      allFilesQueued = false;
      void fetchAllFiles(false);
    }
  }
}

function syncSearchControls() {
  const hasCtx = context !== null;
  const topBtn = $("orca-files-search-btn");
  const bottomBtn = $("orca-files-bottom-search-btn");
  topBtn.hidden = !(topMode === "files" && hasCtx);
  bottomBtn.hidden = !(bottomMode === "files" && hasCtx);
  topBtn.setAttribute("aria-pressed", String(searchOpen));
  bottomBtn.setAttribute("aria-pressed", String(searchOpen));
  $("orca-files-search-wrap").hidden = !(searchOpen && hasCtx);
  $("orca-files-search-clear").hidden = searchQuery.length === 0;
}

async function fetchAllFiles(quiet: boolean) {
  const here = context;
  if (here === null || allFilesBusy) return;
  const mine = generation;
  const token = allFilesToken;
  allFilesBusy = true;
  allFilesQueued = false;
  version++;
  drawSoon();
  try {
    const result = await invoke("orca_files_all", { path: here.path, environment: here.target });
    if (mine !== generation || token !== allFilesToken) return;
    allFilesCache = result;
  } catch (e) {
    if (mine !== generation || token !== allFilesToken) return;
    if (!quiet) showFailure("orca-files", e);
  } finally {
    if (mine === generation) {
      allFilesBusy = false;
      version++;
      drawSoon();
      if (allFilesQueued && searchOpen && isModeOpen("files")) {
        allFilesQueued = false;
        void fetchAllFiles(true);
      }
    }
  }
}

function invalidateAllFiles(quiet = true) {
  allFilesToken++;
  if (allFilesBusy) {
    if (searchOpen && isModeOpen("files")) {
      allFilesQueued = true;
    } else {
      allFilesCache = null;
      allFilesQueued = false;
    }
    return;
  }
  if (searchOpen && isModeOpen("files") && context !== null) {
    void fetchAllFiles(quiet);
  } else {
    allFilesCache = null;
  }
}

function discardEditing() {
  if (creating !== null && !creating.busy) creating = null;
  if (renaming !== null && !renaming.busy) renaming = null;
}

function openSearch() {
  if (context === null) return;
  searchOpen = true;
  syncSearchControls();
  if (allFilesCache === null && !allFilesBusy) void fetchAllFiles(false);
  version++;
  draw();
  $<HTMLInputElement>("orca-files-search").focus();
}

function closeSearch() {
  if (!searchOpen && searchQuery === "") return;
  discardEditing();
  searchOpen = false;
  searchQuery = "";
  if (allFilesQueued) {
    allFilesCache = null;
    allFilesQueued = false;
  }
  $<HTMLInputElement>("orca-files-search").value = "";
  syncSearchControls();
  version++;
  draw();
}

function toggleSearch() {
  if (searchOpen) closeSearch();
  else openSearch();
}

function contextOfMode(m: ProjectMode): FilesContext | null {
  const overrideId = modeOverride[m];
  if (overrideId !== null) {
    const found = groupOptions.find((opt) => opt.id === overrideId);
    if (found) return found.context;
  }
  return defaultContext;
}

function applyFileContext(next: FilesContext | null) {
  const same = next?.path === context?.path && next?.target === context?.target && next?.project === context?.project;
  const moved = same && next != null && context != null && next.branch !== null && context.branch !== null && next.branch !== context.branch;
  if (!same) {
    switchedTo = null;
    treeAgain = false;
    generation++;
    dropping = null;
    asking?.skip();
    listings.clear();
    expanded.clear();
    changes.clear();
    asked.clear();
    creating = null;
    renaming = null;
    selected.clear();
    anchor = null;
    searchOpen = false;
    searchQuery = "";
    const searchInput = document.getElementById("orca-files-search") as HTMLInputElement | null;
    if (searchInput !== null) searchInput.value = "";
    allFilesCache = null;
    allFilesBusy = false;
    allFilesQueued = false;
    allFilesToken++;
    version++;
    closeBranchDialog();
  }
  context = next;
  return { same, moved };
}

function openedOfFilesMode(): Set<string> {
  const overrideId = modeOverride.files;
  if (overrideId !== null) {
    const found = groupOptions.find((opt) => opt.id === overrideId);
    if (found) return found.opened;
  }
  return defaultOpened;
}

function selectModeProject(m: ProjectMode, id: string) {
  const defId = defaultContext === null ? null : projectOptionId(defaultContext.target, defaultContext.project);
  modeOverride[m] = id === defId ? null : id;
  if (m === "files") {
    opened = openedOfFilesMode();
    const next = contextOfMode("files");
    applyFileContext(next);
    syncModes();
    draw();
    modeChanged();
    return;
  }
  syncModes();
  drawTitle();
}

function ignoredDir(dir: string) {
  const parent = dir.slice(0, Math.max(0, dir.lastIndexOf("/")));
  return listings.get(parent)?.dir?.entries.find((e) => e.path === dir)?.ignored ?? false;
}

function drawSoon() {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => {
    waiting = false;
    draw();
  });
}

async function markIgnored(here: FilesContext, mine: number, dir: string, read: OrcaDir) {
  if (isFolderWorktree(here.path)) return;
  let paths: string[];
  try {
    paths = await invoke("orca_files_ignored", { path: here.path, paths: read.entries.map((e) => e.path), environment: here.target });
  } catch {
    return;
  }
  const listing = listings.get(dir);
  if (mine !== generation || listing?.dir !== read) return;
  const ignored = new Set(paths);
  if (read.entries.every((e) => e.ignored === ignored.has(e.path))) return;
  listings.set(dir, { ...listing, dir: { ...read, entries: read.entries.map((e) => ({ ...e, ignored: ignored.has(e.path) })) } });
  version++;
  drawSoon();
}

// The number of the question is taken when the folder was listed, so that the folder that was listed last is the one that is answered.
interface Listed {
  dir: string;
  read: OrcaDir;
  token: number;
}

// The limit of a list in Rust.
const CHANGES_LIMIT = 5000;

// The folders of one read go in one question (one `git.status` of the worktree, not one for each folder), and in several only when their entries pass CHANGES_LIMIT.
async function markChanges(here: FilesContext, mine: number, listed: Listed[]) {
  const groups: Listed[][] = [];
  let size = 0;
  for (const l of listed) {
    if (groups.length === 0 || size + l.read.entries.length > CHANGES_LIMIT) {
      groups.push([]);
      size = 0;
    }
    groups[groups.length - 1].push(l);
    size += l.read.entries.length;
  }
  await Promise.all(groups.map((group) => markGroup(here, mine, group)));
}

async function markGroup(here: FilesContext, mine: number, group: Listed[]) {
  if (isFolderWorktree(here.path)) return;
  let answer: OrcaGitChange[];
  try {
    answer = await invoke("orca_files_changes", { path: here.path, paths: group.flatMap((l) => l.read.entries.map((e) => e.path)), environment: here.target });
  } catch {
    return;
  }
  if (mine !== generation) return;
  const now = new Map(answer.map((c) => [c.path, c.mark]));
  let moved = false;
  for (const { dir, read, token } of group) {
    if (asked.get(dir) !== token || !listings.has(dir)) continue;
    for (const e of read.entries) {
      const mark = now.get(e.path);
      if (changes.get(e.path) === mark) continue;
      moved = true;
      if (mark === undefined) changes.delete(e.path);
      else changes.set(e.path, mark);
    }
  }
  if (!moved) return;
  version++;
  drawSoon();
}

const listDir = (here: FilesContext, dir: string, ignored: boolean): Promise<OrcaDir> => invoke("orca_files_list", { path: here.path, dir, ignored, environment: here.target });

async function readDir(dir: string, quiet = false, clock = false, pending?: Listed[]) {
  const here = context;
  if (here === null) return;
  const mine = generation;
  const held = listings.get(dir);
  const inherited = ignoredDir(dir);
  listings.set(dir, { dir: held?.dir ?? null, error: null, busy: true });
  let next: Listing;
  try {
    const read = await listDir(here, dir, inherited);
    // The entries that the earlier listing marked as ignored keep the mark until the answer of git replaces it, so that a reload does not blink it away.
    const was = new Set(held?.dir?.entries.filter((e) => e.ignored).map((e) => e.path));
    next = { dir: inherited || was.size === 0 ? read : { ...read, entries: read.entries.map((e) => (was.has(e.path) ? { ...e, ignored: true } : e)) }, error: null, busy: false };
  } catch (e) {
    if (quiet && held !== undefined) {
      if (mine === generation && listings.get(dir)?.busy) listings.set(dir, { ...held, busy: false });
      return;
    }
    next = { dir: held?.dir ?? null, error: String(e), busy: false };
  }
  if (mine !== generation) return;
  if (next.error !== null) showFailure("orca-files", next.error);
  const was = held?.dir;
  const now = next.dir;
  const same = held?.error === null && next.error === null && was != null && now !== null && was.total === now.total && was.entries.length === now.entries.length && was.entries.every((e, i) => e.path === now.entries[i].path && e.isDirectory === now.entries[i].isDirectory);
  if (same) {
    next = { ...next, dir: was };
    listings.set(dir, next);
  } else {
    listings.set(dir, next);
    version++;
    drawSoon();
  }
  if (inherited || next.dir === null || next.error !== null || next.dir.entries.length === 0) return;
  // The differences from HEAD can change with no change of the entries (a file is edited), so the clock asks for them too, for all the folders in one question.
  const token = (asked.get(dir) ?? 0) + 1;
  asked.set(dir, token);
  const listed = { dir, read: next.dir, token };
  if (pending) pending.push(listed);
  else void markChanges(here, mine, [listed]);
  // The clock does not ask git again for the ignore marks of a folder that holds what it held: they are asked for at the next read that is not the clock's.
  if (!(same && clock)) void markIgnored(here, mine, dir, next.dir);
}

// The clock asks nothing more until it is answered (A-18, "Nothing is read twice at once"), so that a slow `git.status` is not asked over again.
let changesBusy = false;

// The clock does it while the watch of the worktree is ready, because a commit made outside the app changes no file that Orca tells and clears the marks.
export function rereadChanges() {
  const here = context;
  if (changesBusy || treeWatch() === null || here === null) return;
  const listed: Listed[] = [];
  for (const [dir, { dir: read, error, busy }] of listings) {
    if (busy || error !== null || read === null || read.entries.length === 0 || ignoredDir(dir)) continue;
    const token = (asked.get(dir) ?? 0) + 1;
    asked.set(dir, token);
    listed.push({ dir, read, token });
  }
  if (listed.length === 0) return;
  changesBusy = true;
  void markChanges(here, generation, listed).finally(() => {
    changesBusy = false;
  });
}

// How many folders a read of the open folders takes at once, as Orca's own window does: 16 on this machine, 8 on a saved environment (its connection is a paired server's).
const reads = (here: FilesContext) => (here.target === null ? 16 : 8);

// The root goes first alone, so that the check of the worktree that its read may start is done once, not once for each folder read at the same time. A folder that was read and is closed is dropped, so that it is read when it is opened next.
async function reload(quiet = false, clock = false, only?: string[]) {
  const here = context;
  if (here === null) return;
  const mine = generation;
  const queue = only === undefined ? [...expanded] : only.filter((dir) => dir !== "");
  for (const dir of [...listings.keys()]) if (dir !== "" && !expanded.has(dir)) listings.delete(dir);
  const pending: Listed[] = [];
  if (only === undefined || only.includes("")) await readDir("", quiet, clock, pending);
  const worker = async () => {
    for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
      if (mine !== generation) return;
      await readDir(dir, quiet, clock, pending);
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, reads(here)) }, worker));
  // The differences from HEAD of every folder that was read are asked once, so that a read of many open folders runs one `git.status`.
  if (mine === generation && pending.length > 0) void markChanges(here, mine, pending);
  if (treeAgain && mine === generation) {
    treeAgain = false;
    void reload(true, true);
  }
}

export function refreshFiles(clock = false) {
  if (!filesShown() || context === null) return;
  if (isModeOpen("history")) {
    if (clock) void checkHistory();
    else refreshHistory();
  }
  if (isModeOpen("files") && ![...listings.values()].some((l) => l.busy)) void reload(clock, clock);
  if (isModeOpen("files") && !clock) invalidateAllFiles(true);
}

export const treeWatch = () => (isModeOpen("files") && context !== null && !isFolderWorktree(context.path) ? { target: context.target, path: context.path } : null);

// Orca's watch tells of what changes there (a build writes there without a pause), and it is not read.
function inIgnored(dir: string) {
  for (let up = dir; up !== ""; up = parentOf(up)) if (ignoredDir(up)) return true;
  return false;
}

// The folders that are open (a folder of `node_modules` or `.git` among them is read by the clock, because Orca does not watch it).
export const openFolders = () => [...expanded];

function readAbove(relative: string) {
  const found: string[] = [];
  const own = parentOf(relative);
  if (inIgnored(own)) return found;
  for (let up = own; ; up = parentOf(up)) {
    if (listings.has(up)) found.push(up);
    if (up === "") return found;
  }
}

// Only the folders that hold a changed path or lie above it are read, so that the mark of a folder row (A-39) follows a file deep in it.
export function rereadTree(relatives: string[] | null) {
  if (treeWatch() === null) return;
  invalidateAllFiles(true);
  const dirs = relatives === null ? null : [...new Set(relatives.flatMap(readAbove))];
  const read = dirs === null ? [...listings.keys()] : dirs;
  if (read.some((dir) => listings.get(dir)?.busy)) treeAgain = true;
  else if (dirs === null) void reload(true, true);
  else if (dirs.length > 0) void reload(true, true, dirs);
}

export function rereadScratchpad(target: string | null, path: string) {
  if (context === null || context.path !== path || context.target !== target) return;
  const mine = generation;
  const here = context;
  void (async () => {
    const pending: Listed[] = [];
    for (const dir of ["", ".orca", ".orca/scratchpad"]) if (listings.has(dir)) await readDir(dir, false, false, pending);
    if (mine === generation && pending.length > 0) void markChanges(here, mine, pending);
  })();
}

function expandDir(path: string) {
  expanded.add(path);
  const held = listings.get(path);
  if (held !== undefined && (held.busy || (held.dir !== null && held.error === null))) {
    version++;
    draw();
  } else {
    void readDir(path);
  }
}

function toggleDir(path: string) {
  if (expanded.has(path)) {
    expanded.delete(path);
    version++;
    draw();
  } else {
    expandDir(path);
  }
}

function startCreate(dir: string, folder: boolean) {
  if (context === null || renaming?.busy) return;
  renaming = null;
  creating = { dir, folder, text: "", busy: false };
  if (dir !== "") expandDir(dir);
  else if (!listings.has("")) void readDir("");
  version++;
  draw();
  focusField(true);
}

function cancelCreate() {
  if (creating === null || creating.busy) return;
  creating = null;
  version++;
  draw();
}

async function submitCreate() {
  const here = context;
  const field = creating;
  if (here === null || field === null || field.busy) return;
  const name = field.text.trim();
  if (name === "") return cancelCreate();
  field.busy = true;
  const mine = generation;
  try {
    const relative = await invoke("orca_file_create", { path: here.path, dir: field.dir, name, folder: field.folder, environment: here.target });
    if (mine !== generation) return;
    if (creating === field) {
      creating = null;
      version++;
    }
    await readDir(field.dir);
    invalidateAllFiles(true);
    draw();
    if (!field.folder && mine === generation) openFile(relative, context ?? undefined);
  } catch (e) {
    if (mine !== generation) return;
    if (creating === field) creating = null;
    version++;
    draw();
    showFailure("orca-files", e);
  }
}

// The loss of the keys that comes with the window going to the back runs nothing, and the field stays.
function fieldRow(depth: number, field: { text: string; folder: boolean }, label: string, current: () => boolean, submit: () => unknown, cancel: () => void) {
  const line = tag("div", "orca-file-new");
  line.style.setProperty("--depth", String(depth));
  const input = tag("input", "orca-file-input");
  input.type = "text";
  input.value = field.text;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  input.oninput = () => {
    field.text = input.value;
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };
  input.onblur = () => {
    if (!redrawing && document.hasFocus() && current()) void submit();
  };
  line.append(tag("span", "orca-file-mark"), icon(field.folder ? FOLDER_SVG : FILE_SVG), input);
  return line;
}

const createRow = (depth: number, field: Creating) => fieldRow(depth, field, field.folder ? "新しいフォルダーの名前" : "新しいファイルの名前", () => creating === field, submitCreate, cancelCreate);

const renameRow = (depth: number, field: Renaming) => fieldRow(depth, field, "移動先のパス", () => renaming === field, submitRename, cancelRename);

function focusField(scroll: boolean, select?: [number, number]) {
  const input = $("orca-files-tree").querySelector<HTMLInputElement>(".orca-file-input");
  if (input === null) return;
  input.focus({ preventScroll: !scroll });
  input.setSelectionRange(select?.[0] ?? input.value.length, select?.[1] ?? input.value.length);
  if (scroll) input.scrollIntoView({ block: "nearest" });
}

const parentOf = (relative: string) => relative.slice(0, Math.max(0, relative.lastIndexOf("/")));

// Orca's `files.rename` overwrites nothing, so a taken place is Rust's error. The editor holds the saves of the open files until the answer comes. Of the target, the nearest folder that was read is read again, so that a folder made on the way shows.
async function move(here: FilesContext, from: string, to: string, folder: boolean) {
  if (moving) return;
  moving = true;
  const mine = generation;
  try {
    const release = await hold(here, from);
    try {
      await invoke("orca_file_move", { path: here.path, from, to, environment: here.target });
    } catch (e) {
      release(null);
      if (mine === generation) showFailure("orca-files", e);
      return;
    }
    release(to);
  } finally {
    moving = false;
  }
  if (mine !== generation) return;
  const under = (path: string) => path === from || path.startsWith(`${from}/`);
  const reopened: string[] = [];
  if (folder) {
    for (const path of [...listings.keys()]) if (under(path)) listings.delete(path);
    for (const path of [...expanded].filter(under)) {
      expanded.delete(path);
      expanded.add(to + path.slice(from.length));
      reopened.push(to + path.slice(from.length));
    }
    if (creating !== null && under(creating.dir)) creating = null;
  }
  let target = parentOf(to);
  while (target !== "" && !listings.has(target)) target = parentOf(target);
  const [first, ...queue] = new Set([parentOf(from), target, ...reopened]);
  const pending: Listed[] = [];
  await readDir(first, false, false, pending);
  const worker = async () => {
    for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
      if (mine !== generation) return;
      await readDir(dir, false, false, pending);
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, reads(here)) }, worker));
  if (mine === generation) {
    invalidateAllFiles(true);
    if (pending.length > 0) void markChanges(here, mine, pending);
  }
}

function startRename(relative: string, folder: boolean) {
  if (context === null || creating?.busy || renaming?.busy) return;
  creating = null;
  renaming = { from: relative, folder, text: relative, busy: false };
  version++;
  draw();
  const start = relative.lastIndexOf("/") + 1;
  const dot = relative.lastIndexOf(".");
  focusField(true, [start, folder || dot <= start ? relative.length : dot]);
}

function cancelRename() {
  if (renaming === null || renaming.busy) return;
  renaming = null;
  version++;
  draw();
}

async function submitRename() {
  const here = context;
  const field = renaming;
  if (here === null || field === null || field.busy) return;
  const to = field.text.trim();
  if (to === "" || to === field.from) return cancelRename();
  if (moving) return;
  field.busy = true;
  await move(here, field.from, to, field.folder);
  if (renaming !== field) return;
  renaming = null;
  version++;
  draw();
}

function dropAt(at: Element | null, from: string) {
  if (at === null || !$("orca-files-tree").contains(at)) return null;
  const over = at.closest<HTMLElement>(".orca-file");
  if (over !== null && over.dataset.kind !== "dir") return null;
  const dir = over?.dataset.path ?? "";
  return dir === parentOf(from) || dir === from || dir.startsWith(`${from}/`) ? null : dir;
}

function showDrop(dir: string | null) {
  if (dir === dropDir) return;
  dropDir = dir;
  const tree = $("orca-files-tree");
  for (const marked of tree.querySelectorAll("[data-drop]")) marked.removeAttribute("data-drop");
  if (dir === "") tree.dataset.drop = "true";
  else delete tree.dataset.drop;
  if (dir) tree.querySelector<HTMLElement>(`.orca-file[data-path="${CSS.escape(dir)}"]`)?.setAttribute("data-drop", "true");
}

function startDrag(down: PointerEvent, entry: OrcaFileEntry) {
  const here = context;
  if (down.button !== 0 || here === null || moving) return;
  const mine = generation;
  let ghost: HTMLElement | null = null;
  let rest: { dir: string; timer: number } | null = null;
  const unrest = () => {
    if (rest !== null) clearTimeout(rest.timer);
    rest = null;
  };
  const end = () => {
    document.removeEventListener("pointermove", moved);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", end);
    document.removeEventListener("keydown", key);
    document.body.classList.remove("orca-dragging");
    unrest();
    ghost?.remove();
    showDrop(null);
  };
  const moved = (e: PointerEvent) => {
    if (mine !== generation) return end();
    if (ghost === null) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      ghost = tag("div", "orca-file-drag", entry.name);
      document.body.append(ghost);
      document.body.classList.add("orca-dragging");
    }
    Object.assign(ghost.style, { left: `${e.clientX + 10}px`, top: `${e.clientY + 8}px` });
    const at = document.elementFromPoint(e.clientX, e.clientY);
    showDrop(dropAt(at, entry.path));
    const over = at?.closest<HTMLElement>('#orca-files-tree .orca-file[data-kind="dir"][aria-expanded="false"]');
    const dir = over?.dataset.path;
    if (dir === undefined || dir === entry.path || dir.startsWith(`${entry.path}/`)) return unrest();
    if (rest?.dir === dir) return;
    unrest();
    rest = {
      dir,
      timer: window.setTimeout(() => {
        rest = null;
        if (mine === generation && !expanded.has(dir)) expandDir(dir);
      }, DRAG_OPEN_MS),
    };
  };
  const up = (e: PointerEvent) => {
    const dragged = ghost !== null;
    end();
    if (!dragged) return;
    // The click that follows the release would open or close the folder under it.
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const dir = mine === generation ? dropAt(document.elementFromPoint(e.clientX, e.clientY), entry.path) : null;
    if (dir !== null) void move(here, entry.path, dir === "" ? entry.name : `${dir}/${entry.name}`, entry.isDirectory);
  };
  const key = (e: KeyboardEvent) => e.key === "Escape" && end();
  document.addEventListener("pointermove", moved);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", end);
  document.addEventListener("keydown", key);
}

function dropDirAt(target: EventTarget | null) {
  const over = (target as Element | null)?.closest<HTMLElement>(".orca-file");
  if (over === null || over === undefined) return "";
  const path = over.dataset.path ?? "";
  return over.dataset.kind === "dir" ? path : parentOf(path);
}

function folderName(dir: string) {
  if (dir !== "") return `${dir}/`;
  const here = context;
  if (here === null) return "";
  const end = ` ・ ${here.branch}`;
  return `${here.branch !== null && here.label.endsWith(end) ? here.label.slice(0, here.label.length - end.length) : here.label}/`;
}

function drawDrop() {
  const now = dropping;
  const live = now !== null && isModeOpen("files");
  $("orca-drop").hidden = !live;
  if (!live) return;
  $("orca-drop-label").textContent = `${folderName(now.dir)} に置いています`;
  $("orca-drop-count").textContent = `${now.done} / ${now.total}`;
  $("orca-drop-fill").style.width = `${now.total === 0 ? 100 : (now.done / now.total) * 100}%`;
}

type Answer = "overwrite" | "copy" | "skip";

// A folder is not replaced by a file, so the question has no 「上書き」 when what is there is a folder.
function askTaken(dir: string, name: string, left: number, folder: boolean): Promise<{ answer: Answer; all: boolean }> {
  return new Promise((resolve) => {
    const where = folderName(dir);
    const is = folder ? "フォルダーとして" : "";
    const pop = tag("div", "pop orca-drop-pop");
    pop.setAttribute("role", "alertdialog");
    pop.setAttribute("aria-label", `${name} は ${where} に${is}もうあります`);
    const text = tag("p");
    text.append(tag("b", "", name), ` は ${where} に${is}もうあります。`);
    pop.append(text);
    const check = tag("input");
    check.type = "checkbox";
    if (left > 0) {
      const label = tag("label", "orca-drop-all");
      label.append(check, `残りの ${left} 件も同じにする`);
      pop.append(label);
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || composing(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      done("skip");
    };
    const done = (answer: Answer) => {
      window.removeEventListener("keydown", key, true);
      pop.remove();
      asking = null;
      resolve({ answer, all: check.checked });
    };
    const actions = tag("div", "popup-actions");
    const choices: [string, Answer, string][] = [["やめる", "skip", ""], ["別名で置く", "copy", ""]];
    if (!folder) choices.push(["上書き", "overwrite", " danger"]);
    const buttons = choices.map(([label, answer, extra]) => {
      const button = tag("button", `text-btn${extra}`, label);
      button.type = "button";
      button.onclick = () => done(answer);
      return button;
    });
    actions.append(...buttons);
    pop.append(actions);
    window.addEventListener("keydown", key, true);
    asking = { skip: () => done("skip") };
    document.body.append(pop);
    const r = $("orca-files-tree").getBoundingClientRect();
    const width = Math.min(320, r.width - 16);
    Object.assign(pop.style, { width: `${width}px`, left: `${r.left + (r.width - width) / 2}px`, top: `${r.top + 24}px` });
    buttons[0].focus();
  });
}

const refused = (names: string[], why: string) => `${names[0]}${names.length > 1 ? ` ほか ${names.length - 1} 件` : ""} ${why}`;

// The same limits as A-10's.
const DROP_FILES = 1000;
const DROP_BYTES = 200 * 1024 * 1024;
const DROP_FILE = 20 * 1024 * 1024;

const joinDir = (dir: string, sub: string) => (dir === "" ? sub : sub === "" ? dir : `${dir}/${sub}`);

// All the questions come before the first folder is made or the first file goes. The folders that are shown are read again while the next file goes (at most one read at a time).
async function putDropped(dir: string, read: Promise<Dropped>) {
  const here = context;
  if (here === null || dropBusy) {
    read.catch(() => {});
    return;
  }
  dropBusy = true;
  const mine = generation;
  // The read of the folders that is on its way while files are put (the closure of `reread` sets it, so the type is stated to keep the checks from taking it for null), and the folders that wait for the next read.
  let reading = null as Promise<void> | null;
  const stale = new Set<string>();
  const reread = (...dirs: string[]) => {
    for (const d of dirs) if (d === dir || listings.has(d)) stale.add(d);
    if (reading !== null) return;
    reading = (async () => {
      while (stale.size > 0 && mine === generation) {
        const next = [...stale];
        stale.clear();
        for (const d of next) await readDir(d, true);
      }
      reading = null;
    })();
  };
  try {
    const dropped = await read;
    const total = dropped.files.reduce((sum, f) => sum + f.file.size, 0);
    if (dropped.over || total > DROP_BYTES) return showFailure("orca-files", "一度に置けるのは 1,000 ファイル、合計 200 MiB までです");
    const big = dropped.files.filter((f) => f.file.size > DROP_FILE);
    if (big.length > 0) showFailure("orca-files", refused(big.map((f) => f.file.name), "は 20 MiB を超えるので置けません"));
    const files = dropped.files.filter((f) => f.file.size <= DROP_FILE).map((f) => ({ file: f.file, dir: joinDir(dir, f.dir), top: f.dir.split("/")[0] }));
    if (files.length === 0 && dropped.folders.length === 0) return;
    // The taken names hold whether what is there is a folder (null when the listing does not show it, as when Orca's page was full). A folder's listing is read once, for all the questions of that folder.
    const taken = new Map<string, boolean | null>();
    const listed = new Map<string, Map<string, boolean>>();
    const ask = async (where: string, names: string[]) => {
      for (let at = 0; at < names.length; at += DROP_FILES) {
        const found = await invoke("orca_drop_taken", { path: here.path, dir: where, names: names.slice(at, at + DROP_FILES), environment: here.target });
        if (found.length === 0) continue;
        let kinds = listed.get(where);
        if (kinds === undefined) {
          kinds = new Map((await listDir(here, where, false)).entries.map((e) => [e.name, e.isDirectory]));
          listed.set(where, kinds);
        }
        for (const name of found) taken.set(`${where}\n${name}`, kinds.get(name) ?? null);
      }
    };
    const own = [...files.filter((f) => f.dir === dir).map((f) => f.file.name), ...dropped.folders.filter((f) => !f.includes("/"))];
    if (own.length > 0) await ask(dir, own);
    if (mine !== generation) return;
    // A name that is a file there holds nothing, so nothing is asked under it (the questions would be answered by an error of Orca, not by a name).
    const there = new Set(own.filter((name) => taken.has(`${dir}\n${name}`) && taken.get(`${dir}\n${name}`) !== false));
    const inside = new Map<string, string[]>();
    const put = (where: string, name: string) => inside.set(where, [...(inside.get(where) ?? []), name]);
    for (const f of files) if (f.dir !== dir && there.has(f.top)) put(f.dir, f.file.name);
    for (const f of dropped.folders) if (f.includes("/") && there.has(f.split("/")[0])) put(joinDir(dir, f.slice(0, f.lastIndexOf("/"))), f.slice(f.lastIndexOf("/") + 1));
    // The folders nearer the folder under the pointer are asked first, so that a folder that is a file there is known before the folders under it are asked about.
    const underFile = (where: string) => {
      const parts = where.slice(dir === "" ? 0 : dir.length + 1).split("/");
      return parts.some((name, i) => taken.get(`${joinDir(dir, parts.slice(0, i).join("/"))}\n${name}`) === false);
    };
    for (const [where, names] of [...inside].sort((a, b) => a[0].split("/").length - b[0].split("/").length)) {
      if (underFile(where)) continue;
      await ask(where, names);
      if (mine !== generation) return;
    }
    // A folder of the drop whose name is a file there is not put, and nothing is, so the drop stops before a question is asked.
    const clash = dropped.folders.filter((f) => taken.get(`${joinDir(dir, f.slice(0, Math.max(f.lastIndexOf("/"), 0)))}\n${f.slice(f.lastIndexOf("/") + 1)}`) === false);
    if (clash.length > 0) return showFailure("orca-files", refused(clash, "と同じ名前のファイルが置き先にあるので、何も置きません"));
    const plan: { file: File; dir: string; onTaken: "overwrite" | "copy" }[] = [];
    let same: Answer | null = null;
    let left = files.filter((f) => taken.has(`${f.dir}\n${f.file.name}`)).length;
    for (const { file, dir: where } of files) {
      if (!taken.has(`${where}\n${file.name}`)) {
        plan.push({ file, dir: where, onTaken: "copy" });
        continue;
      }
      left--;
      // A folder is never replaced by a file, so "replace" answered for the rest does not reach a file whose name is a folder there.
      const folder = taken.get(`${where}\n${file.name}`) === true;
      let answer: Answer | null = same === "overwrite" && folder ? null : same;
      if (answer === null) {
        const reply = await askTaken(where, file.name, left, folder);
        if (mine !== generation) return;
        answer = reply.answer;
        if (reply.all) same = answer;
      }
      if (answer !== "skip") plan.push({ file, dir: where, onTaken: answer });
    }
    if (plan.length === 0 && dropped.folders.length === 0) return;
    const progress = { dir, done: 0, total: plan.length };
    dropping = progress;
    version++;
    if (dir !== "") expandDir(dir);
    draw();
    drawDrop();
    // A folder that holds no other folder of the drop is made with the folders on the way, so each folder of the drop is made by one of these.
    for (const folder of dropped.folders.filter((f) => !dropped.folders.some((g) => g.startsWith(`${f}/`)))) {
      await invoke("orca_drop_dir", { path: here.path, dir: joinDir(dir, folder), environment: here.target });
      if (mine !== generation) return;
    }
    if (dropped.folders.length > 0) reread(dir);
    for (const { file, dir: where, onTaken } of plan) {
      const data = await fileBase64(file);
      await invoke("orca_drop_file", { path: here.path, dir: where, name: file.name, data, onTaken, environment: here.target });
      if (mine !== generation) return;
      progress.done++;
      drawDrop();
      reread(dir, where);
    }
  } catch (e) {
    if (mine === generation) showFailure("orca-files", e);
  } finally {
    await reading;
    dropBusy = false;
    if (mine === generation) {
      dropping = null;
      invalidateAllFiles(true);
      version++;
      draw();
      drawDrop();
    }
  }
}

async function download(here: FilesContext, relative: string) {
  try {
    const name = await invoke("orca_file_download", { path: here.path, relative, environment: here.target });
    if (name !== null) toast(`${name} をダウンロードしました`);
  } catch (e) {
    showFailure("orca-files", e);
  }
}

const openInBrowser = (here: FilesContext, relative: string) => invoke("orca_file_open_in_browser", { path: here.path, relative, environment: here.target }).catch((e) => showFailure("orca-files", e));

// Orca's `files.delete` skips the Trash. Where one entry fails Rust stops there, so what was deleted before it is drawn as gone and the message is shown.
async function remove(here: FilesContext, entries: OrcaDeleteEntry[]) {
  const mine = generation;
  let answer: OrcaDeleted;
  try {
    answer = await invoke("orca_files_delete", { path: here.path, entries, environment: here.target });
  } catch (e) {
    if (mine === generation) showFailure("orca-files", e);
    return;
  }
  // The message comes first: closing a tab may show another worktree's tree, which is a new tree.
  if (mine === generation && answer.error !== null) showFailure("orca-files", answer.error);
  gone(here, answer.deleted);
  if (mine !== generation) return;
  for (const { relative, folder } of answer.deleted) {
    if (!folder) continue;
    const under = (path: string) => path === relative || path.startsWith(`${relative}/`);
    for (const path of [...listings.keys()]) if (under(path)) listings.delete(path);
    for (const path of [...expanded]) if (under(path)) expanded.delete(path);
    if (creating !== null && under(creating.dir)) creating = null;
  }
  const queue = [...new Set(answer.deleted.map((d) => parentOf(d.relative)))].filter((dir) => dir === "" || listings.has(dir));
  const pending: Listed[] = [];
  const worker = async () => {
    for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
      if (mine !== generation) return;
      await readDir(dir, false, false, pending);
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, reads(here)) }, worker));
  if (mine === generation) {
    if (answer.deleted.length > 0) invalidateAllFiles(true);
    if (pending.length > 0) void markChanges(here, mine, pending);
  }
}

// The files are read again whatever the answer was: a call that failed after another went through leaves what the first did, and the marks and the entries of the tree change with the write (a new file that is put back is gone).
async function gitWrite(write: () => Promise<null>) {
  const mine = generation;
  try {
    await write();
  } catch (e) {
    if (mine === generation) showFailure("orca-files", e);
  }
  if (mine === generation) {
    void reload();
    invalidateAllFiles(true);
  }
}

const drawnRows = () => [...$("orca-files-tree").querySelectorAll<HTMLElement>(".orca-file")].map((e) => ({ path: e.dataset.path ?? "", folder: e.dataset.kind === "dir" }));

function paintSelection() {
  for (const node of $("orca-files-tree").querySelectorAll<HTMLElement>(".orca-file")) node.dataset.selected = String(selected.has(node.dataset.path ?? ""));
}

function select(entry: OrcaFileEntry, e: MouseEvent) {
  const rows = drawnRows();
  const from = anchor === null ? -1 : rows.findIndex((r) => r.path === anchor);
  const to = rows.findIndex((r) => r.path === entry.path);
  if (e.shiftKey && from !== -1 && to !== -1) {
    selected.clear();
    for (const r of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) selected.set(r.path, r.folder);
  } else if (e.metaKey || e.ctrlKey) {
    if (!selected.delete(entry.path)) selected.set(entry.path, entry.isDirectory);
    anchor = entry.path;
  } else {
    selected.clear();
    selected.set(entry.path, entry.isDirectory);
    anchor = entry.path;
  }
  paintSelection();
}

function askDelete(anchor: Element) {
  const here = context;
  const entries = [...selected].map(([relative, folder]) => ({ relative, folder }));
  if (here === null || entries.length === 0) return;
  const done = () => void remove(here, entries);
  if (entries.length === 1) confirmDelete(anchor, entries[0].relative.slice(entries[0].relative.lastIndexOf("/") + 1), done);
  else confirmDeleteMany(anchor, entries.length, done);
}

function deleteKey(e: KeyboardEvent) {
  if ((e.key !== "Delete" && e.key !== "Backspace") || e.target instanceof HTMLInputElement || composing(e) || selected.size === 0) return;
  const path = anchor !== null && selected.has(anchor) ? anchor : [...selected.keys()][0];
  const name = $("orca-files-tree").querySelector(`.orca-file[data-path="${CSS.escape(path)}"] .orca-file-name`);
  if (name === null) return;
  e.preventDefault();
  askDelete(name);
}

const menuItem = (label: string, icon: string, pick: () => unknown) => ({ label, color: "var(--accent)", icon, current: false, pick });

const createItems = (dir: string) => [menuItem("新規ファイル", FILE_SVG, () => startCreate(dir, false)), menuItem("新規フォルダー", FOLDER_SVG, () => startCreate(dir, true))];

// Putting back asks first, in the popup under `anchor`, because it cannot be undone and deletes what is new.
function gitItems(here: FilesContext, anchor: Element, relative: string, folder: boolean) {
  const mark = changes.get(relative);
  if (mark === undefined) return [];
  const args = { path: here.path, paths: [relative], environment: here.target };
  const revert = () => confirmRevert(anchor, relative.slice(relative.lastIndexOf("/") + 1), folder, mark === "new", () => void gitWrite(() => invoke("orca_files_revert", args)));
  return [
    { ...menuItem("ステージ", PLUS_SVG, () => void gitWrite(() => invoke("orca_files_stage", args))), divider: true },
    menuItem("ステージ解除", MINUS_CIRCLE_SVG, () => void gitWrite(() => invoke("orca_files_unstage", args))),
    { ...menuItem("変更を元に戻す", RETURN_SVG, revert), danger: true },
  ];
}

async function copyPath(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    showFailure("clipboard", e);
    return;
  }
  toast(done);
}

// The menu sets and removes aria-expanded on its anchor, so the anchor is the row's name, not the row, whose own aria-expanded is the state of its folder.
function openRowMenu(anchor: Element, relative: string, isDirectory: boolean) {
  const here = context;
  if (here === null) return;
  const copy = (label: string, text: string, done: string) => menuItem(label, COPY_PATH_SVG, () => void copyPath(text, done));
  const del = { ...menuItem(selected.size > 1 ? `${selected.size} 件を削除` : "削除", DELETE_SVG, () => askDelete(anchor)), danger: true };
  if (selected.size > 1) return openMenu(anchor, [del]);
  const rename = { ...menuItem("移動・名前の変更", MOVE_SVG, () => startRename(relative, isDirectory)), divider: true };
  // The folder of a bot has no path on this disk and no git: only the relative path, the download and the file operations are offered (A-65).
  const folder = isFolderWorktree(here.path);
  const [path, from] = [folder ? null : copy("パスのコピー", `${here.path.replace(/\/+$/, "")}/${relative}`, "パスをコピーしました"), copy("相対パスをコピー", relative, "相対パスをコピーしました")];
  const git = gitItems(here, anchor, relative, isDirectory);
  if (isDirectory) openMenu(anchor, [...createItems(relative), ...(path === null ? [{ ...from, divider: true }] : [{ ...path, divider: true }, from]), ...git, rename, del]);
  else {
    const view = folder ? [] : [menuItem("差分を表示", DIFF_SVG, () => openDiff(relative, here)), ...(/\.html?$/i.test(relative) ? [menuItem("ブラウザで開く", OPEN_SVG, () => void openInBrowser(here, relative))] : [])];
    openMenu(anchor, [...(path === null ? [] : [path]), from, ...(here.target === null ? [] : [menuItem("ダウンロード", DOWNLOAD_SVG, () => void download(here, relative))]), ...view, ...git, rename, del]);
  }
}

function openRootMenu(e: MouseEvent) {
  if (context === null || (e.target as Element).closest(".orca-file, .orca-file-new") !== null) return;
  e.preventDefault();
  openMenu($("orca-files-tree"), createItems(""), { at: { x: e.clientX, y: e.clientY } });
}

function highlightedName(text: string, lq: string): HTMLElement {
  const span = tag("span", "orca-file-name");
  const lower = text.toLowerCase();
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(lq, pos);
    if (idx === -1) {
      span.append(document.createTextNode(text.slice(pos)));
      break;
    }
    if (idx > pos) span.append(document.createTextNode(text.slice(pos, idx)));
    span.append(tag("mark", "", text.slice(idx, idx + lq.length)));
    pos = idx + lq.length;
  }
  return span;
}

function row(entry: OrcaFileEntry, depth: number, highlight?: string) {
  const button = tag("button", "orca-file");
  button.type = "button";
  button.dataset.path = entry.path;
  button.dataset.kind = entry.isDirectory ? "dir" : "file";
  button.dataset.ignored = String(entry.ignored);
  button.style.setProperty("--depth", String(depth));
  if (entry.isDirectory && dropDir === entry.path) button.dataset.drop = "true";
  button.onpointerdown = (e) => startDrag(e, entry);
  const name = highlight === undefined ? tag("span", "orca-file-name", entry.name) : highlightedName(entry.name, highlight);
  button.dataset.selected = String(selected.has(entry.path));
  button.oncontextmenu = (e) => {
    e.preventDefault();
    if (!selected.has(entry.path)) {
      selected.clear();
      selected.set(entry.path, entry.isDirectory);
      anchor = entry.path;
      paintSelection();
    }
    openRowMenu(name, entry.path, entry.isDirectory);
  };
  // The row takes the keys (WKWebView does not focus a button on a press), so the Delete key reaches the tree.
  button.onclick = (e) => {
    button.focus({ preventScroll: true });
    select(entry, e);
    if (entry.isDirectory && highlight === undefined && !e.metaKey && !e.ctrlKey && !e.shiftKey) toggleDir(entry.path);
  };
  const mark = tag("span", "orca-file-mark");
  if (entry.isDirectory) {
    const open = highlight !== undefined || expanded.has(entry.path);
    button.setAttribute("aria-expanded", String(open));
    mark.innerHTML = CHEVRON_SVG;
    button.append(mark, icon(FOLDER_SVG));
  } else {
    button.dataset.open = String(opened.has(entry.path));
    button.append(mark, entry.icon === null ? icon(FILE_SVG) : kindIcon(entry.icon));
    button.ondblclick = () => openFile(entry.path, context ?? undefined);
    button.onkeydown = (e) => {
      if (e.key === "Enter") openFile(entry.path, context ?? undefined);
    };
  }
  button.append(name);
  if (entry.isDirectory && dropping?.dir === entry.path) button.append(tag("span", "spin orca-file-spin"));
  const change = changes.get(entry.path);
  if (change !== undefined) {
    button.dataset.change = change;
    button.append(tag("span", "orca-file-git", entry.isDirectory ? "" : change === "new" ? "U" : "M"));
  }
  return button;
}

function icon(svg: string) {
  const node = tag("span", "orca-file-ic");
  node.innerHTML = svg;
  return node;
}

// A press and a drag on it are the row's, so it is not an image to drag.
function kindIcon(name: string) {
  const node = tag("span", "orca-file-ic");
  const image = document.createElement("img");
  image.src = `vendor/jetbrains-icons/${name}.svg`;
  image.alt = "";
  image.draggable = false;
  node.append(image);
  return node;
}

function note(text: string, depth: number) {
  const line = tag("p", "orca-file-note", text);
  line.style.setProperty("--depth", String(depth));
  return line;
}

function rows(dir: string, depth: number): HTMLElement[] {
  const listing = listings.get(dir);
  if (!listing) return [];
  const nodes: HTMLElement[] = [];
  if (creating?.dir === dir) nodes.push(createRow(depth, creating));
  if (listing.dir === null) {
    if (listing.busy) {
      const loading = tag("div", "pending");
      loading.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
      nodes.push(loading);
    }
    return nodes;
  }
  for (const entry of listing.dir.entries) {
    nodes.push(renaming?.from === entry.path ? renameRow(depth, renaming) : row(entry, depth));
    if (entry.isDirectory && expanded.has(entry.path)) nodes.push(...rows(entry.path, depth + 1));
  }
  const more = listing.dir.total - listing.dir.entries.length;
  if (more > 0) nodes.push(note(`ほか ${more} 件`, depth));
  return nodes;
}

function filteredRows(lq: string): HTMLElement[] {
  if (allFilesCache === null) {
    if (!allFilesBusy) return [];
    const loading = tag("div", "pending");
    loading.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    return [loading];
  }
  const byPath = new Map<string, OrcaFileEntry>();
  for (const entry of allFilesCache.entries) byPath.set(entry.path, entry);
  const kept = new Set<string>();
  for (const entry of allFilesCache.entries) {
    if (!entry.path.toLowerCase().includes(lq)) continue;
    kept.add(entry.path);
    for (let p = parentOf(entry.path); p !== ""; p = parentOf(p)) {
      if (kept.has(p)) break;
      kept.add(p);
    }
  }
  if (kept.size === 0) {
    const nodes: HTMLElement[] = [];
    if (creating?.dir === "") nodes.push(createRow(0, creating));
    nodes.push(note("一致する項目がありません", 0));
    if (allFilesCache.truncated) nodes.push(note("件数が上限に達したため一部のみ表示しています", 0));
    return nodes;
  }
  const dirsByParent = new Map<string, OrcaFileEntry[]>();
  const filesByParent = new Map<string, OrcaFileEntry[]>();
  const add = (entry: OrcaFileEntry) => {
    const bucket = entry.isDirectory ? dirsByParent : filesByParent;
    const parent = parentOf(entry.path);
    const list = bucket.get(parent);
    if (list) list.push(entry);
    else bucket.set(parent, [entry]);
  };
  for (const entry of allFilesCache.entries) {
    if (kept.has(entry.path)) add(entry);
  }
  for (const path of kept) {
    if (!byPath.has(path)) {
      add({ name: path.slice(path.lastIndexOf("/") + 1), path, isDirectory: true, ignored: false, icon: null });
    }
  }
  const nodes: HTMLElement[] = [];
  const walk = (dir: string, depth: number) => {
    if (creating?.dir === dir) nodes.push(createRow(depth, creating));
    for (const entry of dirsByParent.get(dir) ?? []) {
      nodes.push(renaming?.from === entry.path ? renameRow(depth, renaming) : row(entry, depth, lq));
      walk(entry.path, depth + 1);
    }
    for (const entry of filesByParent.get(dir) ?? []) {
      nodes.push(renaming?.from === entry.path ? renameRow(depth, renaming) : row(entry, depth, lq));
    }
  };
  walk("", 0);
  if (allFilesCache.truncated) nodes.push(note("件数が上限に達したため一部のみ表示しています", 0));
  return nodes;
}

function openBranches(anchor: Element, slotMode: ProjectMode = "files") {
  const here = contextOfMode(slotMode);
  if (here === null || here.branch === null) return;
  openBranchDialog(
    anchor,
    { target: here.target, path: here.path, repo: here.project, branch: here.branch },
    (branch) => {
      switchedTo = branch;
      if (context !== null && context.target === here.target && context.path === here.path) {
        void reload();
        invalidateAllFiles(true);
      }
      const hist = contextOfMode("history");
      if (hist !== null && hist.target === here.target && hist.path === here.path) reloadHistory();
      branchSwitched(here, branch);
    },
    (worktree) => worktreePicked(here, worktree),
    (worktrees) => worktreesRead(here, worktrees),
  );
}

function renderTitleInto(title: HTMLElement, slotMode: ProjectMode) {
  const here = contextOfMode(slotMode);
  if (groupOptions.length >= 2 && here !== null) {
    const select = tag("select", "orca-files-proj");
    select.setAttribute("aria-label", "プロジェクト");
    const currentId = projectOptionId(here.target, here.project);
    for (const opt of groupOptions) {
      const option = document.createElement("option");
      option.value = opt.id;
      option.textContent = opt.name;
      select.append(option);
    }
    select.value = currentId;
    select.onchange = () => selectModeProject(slotMode, select.value);
    if (here.branch === null) {
      title.replaceChildren(select);
      return;
    }
    const button = tag("button", "orca-branch-btn", here.branch);
    button.type = "button";
    button.onclick = () => openBranches(button, slotMode);
    title.replaceChildren(select, tag("span", "orca-files-sep", " ・ "), button);
    return;
  }
  if (here === null || here.branch === null) {
    title.replaceChildren(tag("span", "", here?.label ?? ""));
    return;
  }
  const button = tag("button", "orca-branch-btn", here.branch);
  button.type = "button";
  button.onclick = () => openBranches(button, slotMode);
  const separator = " ・ ";
  const named = here.label.endsWith(separator + here.branch);
  const name = tag("span", "", named ? here.label.slice(0, here.label.length - here.branch.length) : `${here.label}${separator}`);
  title.replaceChildren(name, button);
}

function drawTitle() {
  const topM: ProjectMode = isProjectMode(topMode) ? topMode : isProjectMode(mode) ? mode : "files";
  const botM: ProjectMode | null = isProjectMode(bottomMode) ? bottomMode : null;
  const topCtx = contextOfMode(topM);
  const botCtx = botM === null ? null : contextOfMode(botM);
  const key = JSON.stringify([
    topM,
    topCtx?.label,
    topCtx?.branch,
    topCtx?.project,
    topCtx?.target,
    botM,
    botCtx?.label,
    botCtx?.branch,
    botCtx?.project,
    botCtx?.target,
    groupOptions.map((o) => [o.id, o.name]),
  ]);
  if (key === drawnTitle) return;
  drawnTitle = key;
  renderTitleInto($("orca-files-title"), topM);
  const bottomTitle = document.getElementById("orca-files-bottom-title");
  if (bottomTitle && botM !== null) renderTitleInto(bottomTitle, botM);
}

function draw() {
  const key = JSON.stringify([shown, context, version, [...opened], searchOpen, searchQuery]);
  if (key === drawn) return;
  drawn = key;
  drawTitle();
  syncSearchControls();
  const tree = $("orca-files-tree");
  const top = tree.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.path;
  const field = document.activeElement;
  const typing: [number, number] | null = field instanceof HTMLInputElement && field.classList.contains("orca-file-input") ? [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length] : null;
  const trimmed = searchQuery.trim();
  const nextRows = context === null ? [] : searchOpen && trimmed.length > 0 ? filteredRows(trimmed.toLowerCase()) : rows("", 0);
  redrawing = true;
  tree.replaceChildren(...nextRows);
  redrawing = false;
  tree.scrollTop = top;
  const present = new Set(drawnRows().map((r) => r.path));
  for (const path of [...selected.keys()]) if (!present.has(path)) selected.delete(path);
  if (anchor !== null && !present.has(anchor)) anchor = null;
  if (focused) tree.querySelector<HTMLElement>(`[data-path="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (typing) focusField(false, typing);
}

export function syncFiles(next: FilesContext | null, open: Set<string>, options: FilesProjectOption[] = []) {
  const prevDefault = defaultContext === null ? null : projectOptionId(defaultContext.target, defaultContext.project);
  const nextDefault = next === null ? null : projectOptionId(next.target, next.project);
  defaultContext = next;
  groupOptions = options;
  if (prevDefault !== nextDefault) {
    modeOverride.files = null;
    modeOverride.history = null;
    modeOverride.server = null;
  } else {
    for (const m of ["files", "history", "server"] as const) {
      if (modeOverride[m] !== null && !groupOptions.some((o) => o.id === modeOverride[m])) {
        modeOverride[m] = null;
      }
    }
  }
  defaultOpened = open;
  opened = openedOfFilesMode();
  const effectiveFiles = contextOfMode("files");
  const { moved } = applyFileContext(effectiveFiles);
  syncModes();
  draw();
  drawTitle();
  if (!moved) return;
  const own = effectiveFiles?.branch === switchedTo;
  switchedTo = null;
  if (own || !shown) return;
  if (![...listings.values()].some((l) => l.busy)) void reload(true);
  invalidateAllFiles(true);
  refreshHistory();
  branchMoved();
}

export function initOrcaFileSplits(container: HTMLElement) {
  initSplit(container, $("orca-files-split"), { side: "right", min: 0.15, max: 0.4, initial: 0.25, property: "--files-w" });
  initSplit($("orca-files"), $("orca-files-vsplit"), { side: "left", min: 0.15, max: 0.85, initial: 0.5, property: "--files-top-h", lying: { min: 0.15, max: 0.85, initial: 0.5, property: "--files-top-h" } }).lie(true);
}

export function initOrcaFiles(on: { open: (relative: string, here?: FilesContext) => void; diff: (relative: string, here?: FilesContext) => void; commitDiff: (relative: string, commit: DiffCommit, here?: FilesContext) => void; switched: (here: FilesContext, branch: string) => void; picked: (here: FilesContext, worktree: OrcaGitWorktree) => void; read: (here: FilesContext, worktrees: OrcaGitWorktree[]) => void; moved: () => void; watching: () => void; deleted: (here: FilesContext, deleted: OrcaDeleteEntry[]) => void; moving: (here: FilesContext, relative: string) => Promise<(to: string | null) => void>; onModesChange?: (modes: Set<FilesMode>) => void }) {
  openFile = on.open;
  openDiff = on.diff;
  openCommitDiff = on.commitDiff;
  branchSwitched = on.switched;
  worktreePicked = on.picked;
  worktreesRead = on.read;
  branchMoved = on.moved;
  modeChanged = on.watching;
  gone = on.deleted;
  hold = on.moving;
  onModesChange = on.onModesChange ?? (() => {});
  initHistory({ open: (relative, commit) => openCommitDiff(relative, commit, contextOfMode("history") ?? undefined) });
  $("orca-files-search-btn").innerHTML = SEARCH_SVG;
  $("orca-files-bottom-search-btn").innerHTML = SEARCH_SVG;
  $("orca-files-search-icon").innerHTML = SEARCH_SVG;
  $("orca-files-search-clear").innerHTML = CLOSE_SVG;
  $("orca-files-search-btn").onclick = toggleSearch;
  $("orca-files-bottom-search-btn").onclick = toggleSearch;
  const searchInput = $<HTMLInputElement>("orca-files-search");
  searchInput.oninput = () => {
    discardEditing();
    searchQuery = searchInput.value;
    syncSearchControls();
    version++;
    draw();
  };
  searchInput.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
    }
  };
  $("orca-files-search-clear").onclick = () => {
    discardEditing();
    searchQuery = "";
    searchInput.value = "";
    syncSearchControls();
    version++;
    draw();
    searchInput.focus();
  };
  $("orca-files-tree").oncontextmenu = openRootMenu;
  $("orca-files-tree").onkeydown = deleteKey;
  listenForDrops($("orca-files-tree"), DROP_FILES, {
    over: (target) => {
      const take = context !== null && !dropBusy && !moving;
      showDrop(take ? dropDirAt(target) : null);
      return take;
    },
    leave: () => showDrop(null),
    drop: (target, read) => void putDropped(dropDirAt(target), read),
  });
}
