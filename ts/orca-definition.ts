// A project has one such tab, whatever is pressed: the next press puts its answer in the tab that is open, and an answer that comes late for an older question (or for a tab that was closed) is dropped. A place outside the worktree is read by `lsp_read_outside`, only for the lines shown.
import type { LspLocation } from "./bindings/LspLocation";
import type { LspPlace } from "./bindings/LspPlace";
import { tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { orcaDocHead } from "./orca-doc-head.js";

// `line` is from 0 and `character` in UTF-16 units, as the server counts.
export interface DefinitionQuery {
  target: string | null;
  project: string;
  path: string;
  server: string;
  relative: string;
  text: string;
  line: number;
  character: number;
  word: string;
  // The tab of the editor the question came from: a place opens in the pane that holds it.
  tab: string;
}

export interface DefinitionOpen {
  definition: string;
  query: DefinitionQuery;
  path: string;
  outside: boolean;
  line: number;
  character: number;
}

const AROUND = 3;
const READS = 4;

interface Preview {
  read: "loading" | "ready" | "failed";
  first: number;
  hit: number;
  lines: string[];
}

interface Row {
  location: LspLocation;
  place: LspPlace;
  preview: Preview;
  body: HTMLElement;
}

export interface DefinitionTab {
  id: string;
  target: string | null;
  project: string;
  query: DefinitionQuery;
  phase: "loading" | "ready" | "failed";
  rows: Row[];
  // Counts the questions, so that an answer of an earlier one than the last is dropped.
  seq: number;
  // The scroll of the list, which a tab taken out of the page and put back keeps.
  scroll: number;
  el: HTMLElement;
  head: HTMLElement;
  list: HTMLElement;
}

const tabs = new Map<string, DefinitionTab>();
let lastId = 0;
let open: (place: DefinitionOpen) => void = () => {};

function note(text: string) {
  return tag("p", "orca-file-note", text);
}

function loading() {
  const line = tag("div", "pending");
  line.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
  return line;
}

function drawHead(d: DefinitionTab) {
  const parts = [tag("span", "orca-def-word", d.query.word)];
  if (d.phase === "ready") parts.push(tag("span", "orca-def-count", `${d.rows.length} 件`));
  d.head.replaceChildren(...parts);
}

function drawPreview(row: Row) {
  const preview = row.preview;
  if (preview.read === "loading") return row.body.replaceChildren(loading());
  if (preview.read === "failed") return row.body.replaceChildren();
  const code = tag("div", "orca-def-code");
  preview.lines.forEach((text, i) => {
    const line = tag("div", "orca-def-line");
    const n = preview.first + i;
    line.dataset.line = String(n);
    if (n === preview.hit) line.dataset.hit = "true";
    line.append(tag("span", "orca-def-n", String(n)), tag("span", "orca-def-text", text));
    code.append(line);
  });
  row.body.replaceChildren(code);
}

function rowNode(d: DefinitionTab, row: Row, index: number) {
  const box = tag("div", "orca-def");
  box.dataset.index = String(index);
  const bar = tag("div", "orca-def-row");
  const names = tag("span", "orca-def-names");
  names.title = row.location.path;
  const { place } = row;
  names.append(tag("span", "orca-def-file", `${row.location.outside ? place.file : row.location.path}:${place.line}`));
  if (row.location.outside) names.append(tag("span", "orca-def-place", place.place));
  bar.append(names);
  if (row.location.outside && place.language === "ruby") bar.append(tag("span", "orca-def-gem", "gem"));
  const button = tag("button", "text-btn orca-def-open", "開く");
  button.type = "button";
  button.onclick = () => open({ definition: d.id, query: d.query, path: row.location.path, outside: row.location.outside, line: row.location.line, character: row.location.character });
  bar.append(button);
  box.append(bar, row.body);
  return box;
}

function draw(d: DefinitionTab) {
  drawHead(d);
  const parts: HTMLElement[] = [];
  if (d.phase === "loading") parts.push(loading());
  else if (d.phase === "ready" && d.rows.length === 0) parts.push(note("定義はありません"));
  parts.push(...d.rows.map((row, i) => rowNode(d, row, i)));
  d.list.replaceChildren(...parts);
}

// An answer for an older question, or for a tab that was closed, is dropped.
async function readPreview(d: DefinitionTab, rows: Row[], seq: number) {
  const q = d.query;
  const { location } = rows[0];
  let all: string[] | null = null;
  let error: string | null = null;
  try {
    const text = location.outside
      ? (await invoke("lsp_read_outside", { environment: q.target, project: q.project, worktree: q.path, server: q.server, path: location.path })).text
      : (await invoke("orca_file_read", { path: q.path, relative: location.path, environment: q.target })).content;
    all = text.split("\n").map((l) => l.replace(/\r$/, ""));
  } catch (e) {
    error = String(e);
  }
  if (seq !== d.seq) return;
  if (error !== null) showFailure("orca-definition", error);
  for (const row of rows) {
    const hit = row.location.line + 1;
    const from = Math.max(0, hit - 1 - AROUND);
    row.preview = all === null ? { read: "failed", first: hit, hit, lines: [] } : { read: "ready", first: from + 1, hit, lines: all.slice(from, Math.min(all.length, hit + AROUND)) };
    drawPreview(row);
  }
}

async function readPreviews(d: DefinitionTab, seq: number) {
  const files = new Map<string, Row[]>();
  for (const row of d.rows) {
    const key = JSON.stringify([row.location.outside, row.location.path]);
    files.set(key, [...(files.get(key) ?? []), row]);
  }
  const queue = [...files.values()];
  const worker = async () => {
    for (let rows = queue.shift(); rows !== undefined && seq === d.seq; rows = queue.shift()) await readPreview(d, rows, seq);
  };
  await Promise.all(Array.from({ length: Math.min(READS, queue.length) }, worker));
}

async function ask(d: DefinitionTab) {
  const seq = ++d.seq;
  const q = d.query;
  d.phase = "loading";
  d.rows = [];
  draw(d);
  try {
    const locations = await invoke("lsp_definition", { environment: q.target, worktree: q.path, server: q.server, relative: q.relative, text: q.text, line: q.line, character: q.character });
    if (seq !== d.seq) return;
    const places = locations.length === 0 ? [] : await invoke("lsp_places", { locations });
    if (seq !== d.seq) return;
    d.rows = locations.map((location, i) => {
      const row: Row = { location, place: places[i], preview: { read: "loading", first: 1, hit: 1, lines: [] }, body: tag("div", "orca-def-body") };
      drawPreview(row);
      return row;
    });
    d.phase = "ready";
    draw(d);
    void readPreviews(d, seq);
  } catch (e) {
    if (seq !== d.seq) return;
    d.phase = "failed";
    showFailure("orca-definition", e);
    draw(d);
  }
}

function create(id: string, q: DefinitionQuery): DefinitionTab {
  const el = tag("div", "orca-definition");
  el.dataset.definition = id;
  const { head } = orcaDocHead({ className: "orca-definition-head" });
  const list = tag("div", "orca-definition-list");
  el.append(head, list);
  const d: DefinitionTab = { id, target: q.target, project: q.project, query: q, phase: "loading", rows: [], seq: 0, scroll: 0, el, head, list };
  list.onscroll = () => {
    d.scroll = list.scrollTop;
  };
  return d;
}

export function openDefinition(q: DefinitionQuery) {
  const held = [...tabs.values()].find((d) => d.target === q.target && d.project === q.project);
  const d = held ?? create(`definition:${++lastId}`, q);
  d.query = q;
  d.scroll = 0;
  d.list.scrollTop = 0;
  tabs.set(d.id, d);
  void ask(d);
  return { tab: d, created: held === undefined };
}

export const definitionsOf = (target: string | null, project: string) => [...tabs.values()].filter((d) => d.target === target && d.project === project);

export const hasDefinitionIn = (target: string | null, path: string) => [...tabs.values()].some((d) => d.target === target && d.query.path === path);

export function closeDefinition(id: string) {
  const d = tabs.get(id);
  if (!d) return;
  d.seq++;
  d.el.remove();
  tabs.delete(id);
}

export function showDefinitions(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, d] of tabs) if (!shown.has(id)) d.el.remove();
  for (const { id, host } of placements) {
    const d = tabs.get(id);
    if (!d || d.el.parentElement === host) continue;
    host.replaceChildren(d.el);
    d.list.scrollTop = d.scroll;
  }
}

export function initDefinition(on: { open: (place: DefinitionOpen) => void }) {
  open = on.open;
}
