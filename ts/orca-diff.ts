// Colors with highlight.js, which the editor no longer uses (CodeMirror, A-18).
import type { OrcaDiffRow } from "./bindings/OrcaDiffRow";
import type { OrcaFileDiff } from "./bindings/OrcaFileDiff";
import { tag } from "./dom.js";
import { setNotice } from "./error-card.js";
import { COLUMNS_SVG, DOWN_SVG, LINES_SVG, UP_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { orcaDocHead } from "./orca-doc-head.js";
import { highlightReady, loadHighlight } from "./vendor-load.js";

export interface DiffCommit {
  id: string;
  shortId: string;
  parentId: string | null;
  oldRelative: string | null;
}

interface DiffTab {
  id: string;
  target: string | null;
  project: string;
  path: string;
  relative: string;
  commit: DiffCommit | null;
  read: "loading" | "ready" | "failed";
  diff: OrcaFileDiff | null;
  oldHtml: string[];
  newHtml: string[];
  current: number;
  scroll: number;
  stale: boolean;
  pending: boolean;
  seq: number;
  rereading: boolean;
  again: boolean;
  placed: boolean;
  out: boolean;
  cancelColor: (() => void) | null;
  el: HTMLElement;
  count: HTMLElement;
  rows: HTMLElement;
  previous: HTMLButtonElement;
  next: HTMLButtonElement;
  view: HTMLButtonElement;
  reload: HTMLButtonElement;
}

const COLOR_NOW_MAX = 30000;
const COLOR_WAIT_MS = 150;

const MARKS = { removed: "−", added: "+", same: "", changed: "" };

const diffs = new Map<string, DiffTab>();
let lastId = 0;
let inline = false;

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The text is colored as a whole, so a token of several lines (a comment, a string) is closed at the end of each line and opened again at the next.
function htmlLines(lines: string[], language: string | null): string[] {
  if (lines.length === 0) return [];
  if (!language) return lines.map(escapeText);
  const html = hljs.highlight(lines.join("\n"), { language, ignoreIllegals: true }).value;
  const out: string[] = [];
  const open: string[] = [];
  let line = "";
  let from = 0;
  for (const m of html.matchAll(/<span[^>]*>|<\/span>|\n/g)) {
    line += html.slice(from, m.index);
    from = m.index + m[0].length;
    if (m[0] === "\n") {
      out.push(line + "</span>".repeat(open.length));
      line = open.join("");
    } else {
      if (m[0] === "</span>") open.pop();
      else open.push(m[0]);
      line += m[0];
    }
  }
  out.push(line + html.slice(from));
  return out;
}

// Not JSON.stringify: a read every 10 seconds of a large file would build two JSON texts to compare.
const sameLines = (a: string[], b: string[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const sameRows = (a: OrcaDiffRow[], b: OrcaDiffRow[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].kind !== b[i].kind || a[i].old !== b[i].old || a[i].new !== b[i].new) return false;
  return true;
};

function sameDiff(a: OrcaFileDiff, b: OrcaFileDiff) {
  if (a.language !== b.language || a.highlight !== b.highlight || a.changes.length !== b.changes.length) return false;
  for (let i = 0; i < a.changes.length; i++) if (a.changes[i].side !== b.changes[i].side || a.changes[i].inline !== b.changes[i].inline) return false;
  return sameRows(a.side, b.side) && sameRows(a.inline, b.inline) && sameLines(a.oldLines, b.oldLines) && sameLines(a.newLines, b.newLines);
}

const lineOf = (html: string[], n: number | null) => (n === null ? "" : (html[n - 1] ?? ""));

function rowHtml(d: DiffTab, row: OrcaDiffRow): string {
  const number = (n: number | null) => `<span class="odf-num">${n ?? ""}</span>`;
  if (inline) {
    const html = row.kind === "removed" ? lineOf(d.oldHtml, row.old) : lineOf(d.newHtml, row.new);
    return `<div class="odf-row odf-inline" data-kind="${row.kind}">${number(row.old)}${number(row.new)}<span class="odf-mark">${MARKS[row.kind]}</span><span class="odf-code">${html}</span></div>`;
  }
  const code = (side: "old" | "new", html: string, blank: boolean) => `<span class="odf-code ${side}${blank ? " blank" : ""}">${html}</span>`;
  return `<div class="odf-row" data-kind="${row.kind}">${number(row.old)}${code("old", lineOf(d.oldHtml, row.old), row.old === null)}${number(row.new)}${code("new", lineOf(d.newHtml, row.new), row.new === null)}</div>`;
}

const viewRows = (d: DiffTab) => (d.diff === null ? [] : inline ? d.diff.inline : d.diff.side);

function goTo(d: DiffTab, index: number) {
  const changes = d.diff?.changes ?? [];
  if (index < 0 || index >= changes.length) return;
  d.current = index;
  const row = d.rows.children[inline ? changes[index].inline : changes[index].side];
  row?.scrollIntoView({ block: "center" });
  d.scroll = d.rows.scrollTop;
  syncHead(d);
}

function syncHead(d: DiffTab) {
  const n = d.diff?.changes.length ?? 0;
  d.count.textContent = d.read !== "ready" ? "" : n === 0 ? "変更はありません" : `変更 ${n} 件`;
  d.previous.disabled = n === 0 || d.current <= 0;
  d.next.disabled = n === 0 || d.current >= n - 1;
  d.view.disabled = d.read !== "ready";
  d.view.innerHTML = inline ? COLUMNS_SVG : LINES_SVG;
  d.view.setAttribute("aria-label", inline ? "左右に並べて表示" : "1 列で表示");
  d.view.setAttribute("aria-pressed", String(inline));
  d.reload.disabled = d.read === "loading";
}

function render(d: DiffTab) {
  d.rows.innerHTML = viewRows(d)
    .map((row) => rowHtml(d, row))
    .join("");
  d.rows.dataset.view = inline ? "inline" : "side";
  d.stale = false;
}

function redraw(d: DiffTab) {
  render(d);
  syncHead(d);
  if (d.current >= 0) goTo(d, d.current);
}

function cancelColor(d: DiffTab) {
  d.cancelColor?.();
  d.cancelColor = null;
}

function paint(d: DiffTab, diff: OrcaFileDiff) {
  cancelColor(d);
  const size = diff.oldLines.reduce((n, l) => n + l.length, 0) + diff.newLines.reduce((n, l) => n + l.length, 0);
  if (diff.highlight && (size > COLOR_NOW_MAX || !highlightReady())) {
    d.oldHtml = htmlLines(diff.oldLines, null);
    d.newHtml = htmlLines(diff.newLines, null);
    const color = () => {
      d.cancelColor = null;
      d.oldHtml = htmlLines(diff.oldLines, diff.highlight);
      d.newHtml = htmlLines(diff.newLines, diff.highlight);
      const top = d.rows.scrollTop;
      render(d);
      d.rows.scrollTop = top;
    };
    if (highlightReady()) {
      const id = window.setTimeout(color, COLOR_WAIT_MS);
      d.cancelColor = () => clearTimeout(id);
    } else {
      let live = true;
      loadHighlight().then(() => live && color(), () => {});
      d.cancelColor = () => {
        live = false;
      };
    }
  } else {
    d.oldHtml = htmlLines(diff.oldLines, diff.highlight);
    d.newHtml = htmlLines(diff.newLines, diff.highlight);
  }
}

function adopt(d: DiffTab, diff: OrcaFileDiff, first: boolean) {
  d.diff = diff;
  paint(d, diff);
  d.read = "ready";
  setNotice(noticeKey(d), null);
  d.rows.hidden = false;
  const top = d.rows.scrollTop;
  render(d);
  d.current = Math.min(d.current, diff.changes.length - 1);
  syncHead(d);
  if (first && diff.changes.length > 0) {
    if (d.el.isConnected) goTo(d, 0);
    else d.pending = true;
  } else d.rows.scrollTop = top;
}

async function reread(d: DiffTab, again = false) {
  if (d.commit !== null || d.read === "loading") return;
  if (d.rereading) {
    d.again ||= again;
    return;
  }
  const mine = d.seq;
  d.rereading = true;
  try {
    const diff = await invoke("orca_file_diff", { path: d.path, relative: d.relative, environment: d.target });
    if (mine !== d.seq || diffs.get(d.id) !== d) return;
    if (d.diff !== null && sameDiff(diff, d.diff)) return;
    adopt(d, diff, d.diff === null);
  } catch {
  } finally {
    d.rereading = false;
    if (d.again) {
      d.again = false;
      void reread(d);
    }
  }
}

async function load(d: DiffTab) {
  const mine = ++d.seq;
  const first = d.diff === null;
  d.read = "loading";
  d.reload.disabled = true;
  try {
    const c = d.commit;
    const diff = c === null ? await invoke("orca_file_diff", { path: d.path, relative: d.relative, environment: d.target }) : await invoke("orca_commit_file_diff", { path: d.path, commitId: c.id, parentId: c.parentId, relative: d.relative, oldRelative: c.oldRelative, environment: d.target });
    if (mine !== d.seq) return;
    adopt(d, diff, first);
  } catch (e) {
    if (mine !== d.seq) return;
    cancelColor(d);
    d.diff = null;
    d.read = "failed";
    d.current = -1;
    setNotice(noticeKey(d), { text: String(e) });
    d.rows.hidden = true;
    d.rows.replaceChildren();
    syncHead(d);
  }
}

function create(id: string, target: string | null, project: string, path: string, relative: string, commit: DiffCommit | null): DiffTab {
  const el = tag("div", "orca-diff");
  el.dataset.diff = id;
  const count = tag("span", "orca-diff-count");
  count.setAttribute("role", "status");
  const button = (label: string, svg: string) => {
    const b = tag("button", "icon-btn orca-diff-btn");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.innerHTML = svg;
    return b;
  };
  const previous = button("前の変更", UP_SVG);
  const next = button("次の変更", DOWN_SVG);
  const view = button("1 列で表示", LINES_SVG);
  const after: HTMLElement[] = [];
  if (commit !== null) after.push(tag("span", "orca-diff-commit", commit.shortId));
  after.push(count, previous, next, view);
  const { head, reload } = orcaDocHead({
    className: "orca-diff-head",
    path: relative,
    reloadClass: "orca-diff-btn",
    after,
    appendReload: true,
  });
  const rows = tag("div", "orca-diff-rows");
  rows.hidden = true;
  el.append(head, rows);
  const d: DiffTab = { id, target, project, path, relative, commit, read: "loading", diff: null, oldHtml: [], newHtml: [], current: -1, scroll: 0, stale: false, pending: false, seq: 0, rereading: false, again: false, placed: false, out: false, cancelColor: null, el, count, rows, previous, next, view, reload };
  previous.onclick = () => goTo(d, d.current - 1);
  next.onclick = () => goTo(d, d.current + 1);
  reload.onclick = () => void load(d);
  view.onclick = () => {
    inline = !inline;
    for (const other of diffs.values()) {
      if (other.diff === null) continue;
      if (other.el.isConnected) redraw(other);
      else other.stale = true;
    }
  };
  rows.onscroll = () => {
    d.scroll = rows.scrollTop;
  };
  syncHead(d);
  return d;
}

export function openDiff(target: string | null, project: string, path: string, relative: string, commit: DiffCommit | null = null) {
  const open = [...diffs.values()].find((d) => d.target === target && d.project === project && d.path === path && d.relative === relative && (d.commit?.id ?? null) === (commit?.id ?? null));
  if (open) {
    void load(open);
    return open.id;
  }
  const d = create(`diff:${++lastId}`, target, project, path, relative, commit);
  diffs.set(d.id, d);
  void load(d);
  return d.id;
}

export const hasDiffIn = (target: string | null, path: string) => [...diffs.values()].some((d) => d.target === target && d.path === path);

export const diffsOf = (target: string | null, project: string) => [...diffs.values()].filter((d) => d.target === target && d.project === project);

const noticeKey = (d: DiffTab) => `orca-diff:${d.id}`;

export function closeDiff(id: string) {
  const d = diffs.get(id);
  if (!d) return;
  cancelColor(d);
  d.seq++;
  setNotice(noticeKey(d), null);
  d.el.remove();
  diffs.delete(id);
}

export function refreshDiffs() {
  for (const d of diffs.values()) if (d.el.isConnected) void reread(d);
}

export function diffWorktrees() {
  return [...diffs.values()].filter((d) => d.el.isConnected && d.commit === null).map((d) => ({ target: d.target, path: d.path }));
}

export function rereadDiffs(target: string | null, path: string, touched: (absolute: string) => boolean) {
  const root = path.replace(/\/+$/, "");
  for (const d of diffs.values()) if (d.el.isConnected && d.target === target && d.path === path && touched(`${root}/${d.relative}`)) void reread(d, true);
}

export function showDiffs(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, d] of diffs) {
    if (shown.has(id)) continue;
    d.el.remove();
    if (d.placed) d.out = true;
  }
  for (const { id, host } of placements) {
    const d = diffs.get(id);
    if (!d) continue;
    const back = d.out;
    d.placed = true;
    d.out = false;
    if (d.el.parentElement !== host) {
      host.replaceChildren(d.el);
      // Rows that were out of the page start at the top again.
      const drawnAgain = d.stale;
      if (drawnAgain) {
        render(d);
        syncHead(d);
      }
      if (d.pending) {
        d.pending = false;
        goTo(d, 0);
      } else if (!drawnAgain) d.rows.scrollTop = d.scroll;
      else if (d.current >= 0) goTo(d, d.current);
      else d.rows.scrollTop = 0;
    }
    if (back) void reread(d);
  }
}
