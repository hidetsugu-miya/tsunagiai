import type { OrcaCommit } from "./bindings/OrcaCommit";
import type { OrcaCommitFile } from "./bindings/OrcaCommitFile";
import type { OrcaCommitFiles } from "./bindings/OrcaCommitFiles";
import type { OrcaCommitList } from "./bindings/OrcaCommitList";
import { $, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { formatDate } from "./format.js";
import { invoke } from "./ipc.js";
import type { DiffCommit } from "./orca-diff.js";

export interface HistoryContext {
  target: string | null;
  path: string;
}

const PAGE = 50;
const NEAR_END = 80;
const STATUS_MARKS = { modified: "M", added: "A", deleted: "D", renamed: "R", copied: "C" };

interface Changed {
  id: string;
  read: "loading" | "ready" | "failed";
  data: OrcaCommitFiles | null;
  error: string | null;
}

let context: HistoryContext | null = null;
let active = false;
let generation = 0;
let commits: OrcaCommit[] = [];
// A commit Orca gives twice is drawn once.
let seen = new Set<string>();
// Keeps the next reads on the history the first page began, whatever HEAD does after it.
let historyToken: string | null = null;
let hasMore = false;
let error: string | null = null;
let busy = false;
let checking = false;
let started = false;
let selected: string | null = null;
let changed: Changed | null = null;
let picked: string | null = null;
let status: HTMLElement[] = [];
let openFile: (relative: string, commit: DiffCommit) => void = () => {};

function reset() {
  generation++;
  commits = [];
  seen = new Set();
  historyToken = null;
  hasMore = false;
  error = null;
  busy = false;
  started = false;
  selected = null;
  changed = null;
  picked = null;
}

function note(text: string) {
  return tag("p", "orca-file-note", text);
}

function loading() {
  const line = tag("div", "pending");
  line.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
  return line;
}

function commitRow(commit: OrcaCommit) {
  const button = tag("button", "orca-commit");
  button.type = "button";
  button.dataset.id = commit.id;
  button.title = commit.author;
  button.setAttribute("aria-pressed", String(commit.id === selected));
  const meta = tag("span", "orca-commit-meta");
  meta.append(tag("span", "orca-commit-id", commit.shortId), tag("span", "orca-commit-time", formatDate(commit.timeMs)));
  button.append(tag("span", "orca-commit-subject", commit.subject), meta);
  button.onclick = () => select(commit.id);
  return button;
}

function fileRow(file: OrcaCommitFile, commit: OrcaCommit, parentId: string | null) {
  const button = tag("button", "orca-hfile");
  button.type = "button";
  button.dataset.path = file.path;
  button.dataset.status = file.status;
  button.title = file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`;
  button.setAttribute("aria-pressed", String(file.path === picked));
  const slash = file.path.lastIndexOf("/");
  const mark = tag("span", "orca-hfile-st", STATUS_MARKS[file.status]);
  const count = tag("span", "orca-hfile-n");
  if (file.added !== null) count.append(tag("span", "orca-hfile-add", `+${file.added}`));
  if (file.removed !== null) count.append(tag("span", "orca-hfile-del", `−${file.removed}`));
  button.append(mark, tag("span", "orca-hfile-name", file.path.slice(slash + 1)), tag("span", "orca-hfile-dir", slash < 0 ? "" : file.path.slice(0, slash)), count);
  const open = () => openFile(file.path, { id: commit.id, shortId: commit.shortId, parentId, oldRelative: file.oldPath });
  button.onclick = () => {
    picked = file.path;
    markPicked();
  };
  button.ondblclick = open;
  button.onkeydown = (e) => {
    if (e.key === "Enter") open();
  };
  return button;
}

function draw() {
  $("orca-history-list").replaceChildren();
  status = [];
  renderStatus();
  drawFiles();
}

// The rows are never drawn again, so that the scroll and the focus of the list stay.
function renderStatus() {
  const list = $("orca-history-list");
  for (const node of status) node.remove();
  status = [];
  if (context !== null) {
    if (busy) status.push(loading());
    else if (error === null && started && commits.length === 0) status.push(note("コミットがありません"));
  }
  list.append(...status);
  requestAnimationFrame(readMore);
}

function appendRows(added: OrcaCommit[]) {
  for (const node of status) node.remove();
  status = [];
  $("orca-history-list").append(...added.map(commitRow));
}

function markChosen() {
  const list = $("orca-history-list");
  list.querySelector(".orca-commit[aria-pressed='true']")?.setAttribute("aria-pressed", "false");
  if (selected !== null) list.querySelector(`.orca-commit[data-id="${CSS.escape(selected)}"]`)?.setAttribute("aria-pressed", "true");
}

function markPicked() {
  for (const row of $("orca-history-files").querySelectorAll<HTMLElement>(".orca-hfile")) row.setAttribute("aria-pressed", String(row.dataset.path === picked));
}

function drawFiles() {
  const under = $("orca-history-files");
  const top = under.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("#orca-history-files [data-path]");
  const commit = commits.find((c) => c.id === selected);
  const parts: HTMLElement[] = [];
  if (commit !== undefined && changed !== null && changed.id === commit.id) {
    if (changed.read === "loading") parts.push(loading());
    else if (changed.data !== null) {
      const data = changed.data;
      parts.push(...data.files.map((f) => fileRow(f, commit, data.parentId)));
      if (data.files.length === 0) parts.push(note("変更されたファイルはありません"));
      const more = data.total - data.files.length;
      if (more > 0) parts.push(note(`ほか ${more} 件`));
    }
  }
  under.replaceChildren(...parts);
  under.scrollTop = top;
  if (focused) under.querySelector<HTMLElement>(`[data-path="${CSS.escape(focused.dataset.path ?? "")}"]`)?.focus({ preventScroll: true });
  requestAnimationFrame(readMore);
}

// A read that failed is not started again by scrolling (the next return of the focus does).
function readMore() {
  const list = $("orca-history-list");
  if (!active || context === null || busy || !hasMore || error !== null || list.clientHeight === 0) return;
  if (list.scrollTop + list.clientHeight >= list.scrollHeight - NEAR_END) void readPage();
}

async function readPage() {
  const here = context;
  if (here === null || busy) return;
  const mine = generation;
  busy = true;
  started = true;
  error = null;
  renderStatus();
  try {
    const page = await invoke("orca_git_history", { path: here.path, limit: PAGE, skip: commits.length, historyToken, environment: here.target });
    if (mine !== generation) return;
    // Orca no longer holds the history the list began (it was idle for long, or a commit of it is gone): the list is read again from the start.
    if (page.historyChanged) {
      reloadHistory();
      return;
    }
    historyToken = page.historyToken ?? historyToken;
    const added = page.commits.filter((c) => !seen.has(c.id));
    for (const c of added) seen.add(c.id);
    commits.push(...added);
    appendRows(added);
    // A page with no commit ends the list, whatever it says, so that the list is not read for ever.
    hasMore = page.hasMore && page.commits.length > 0;
  } catch (e) {
    if (mine !== generation) return;
    error = String(e);
    showFailure("orca-history", e);
  }
  busy = false;
  renderStatus();
}

async function select(id: string) {
  const here = context;
  if (here === null) return;
  const mine = generation;
  selected = id;
  picked = null;
  changed = { id, read: "loading", data: null, error: null };
  markChosen();
  drawFiles();
  let next: Changed;
  try {
    next = { id, read: "ready", data: await invoke("orca_commit_files", { path: here.path, commitId: id, environment: here.target }), error: null };
  } catch (e) {
    next = { id, read: "failed", data: null, error: String(e) };
  }
  if (mine !== generation || selected !== id) return;
  changed = next;
  if (next.error !== null) showFailure("orca-history", next.error);
  drawFiles();
}

export function syncHistory(next: HistoryContext | null, show: boolean) {
  const same = next?.path === context?.path && next?.target === context?.target;
  context = next;
  active = show;
  if (!same) {
    reset();
    draw();
  }
  if (active && context !== null && !started) void readPage();
}

export function reloadHistory() {
  reset();
  draw();
  if (active && context !== null) void readPage();
}

export function refreshHistory() {
  if (!busy) reloadHistory();
}

// The same commits draw nothing, so the scroll and the chosen commit stay.
export async function checkHistory() {
  const here = context;
  if (!active || here === null || busy || checking || !started) return;
  const mine = generation;
  checking = true;
  let page: OrcaCommitList;
  try {
    page = await invoke("orca_git_history", { path: here.path, limit: PAGE, skip: 0, historyToken: null, environment: here.target });
  } catch {
    return;
  } finally {
    checking = false;
  }
  if (mine !== generation || page.historyChanged) return;
  const ids = page.commits.map((c) => c.id);
  const same = error === null && ids.length <= commits.length && ids.every((id, i) => commits[i].id === id) && (page.hasMore || ids.length === commits.length);
  if (same) return;
  // The files of a commit that are still being read would never come for the new list.
  const kept = selected !== null && ids.includes(selected) && changed?.read !== "loading" ? { selected, changed, picked } : null;
  reset();
  started = true;
  commits = page.commits.filter((c) => !seen.has(c.id) && seen.add(c.id));
  historyToken = page.historyToken ?? null;
  hasMore = page.hasMore && page.commits.length > 0;
  if (kept !== null) ({ selected, changed, picked } = kept);
  draw();
  appendRows(commits);
  renderStatus();
}

export function initHistory(on: { open: (relative: string, commit: DiffCommit) => void }) {
  openFile = on.open;
  $("orca-history-list").onscroll = readMore;
}
