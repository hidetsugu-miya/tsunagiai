import type { DatabaseRecords } from "./bindings/DatabaseRecords";
import type { DatabaseCsvSaved } from "./bindings/DatabaseCsvSaved";
import type { DatabaseSqlRun } from "./bindings/DatabaseSqlRun";
import type { DatabaseStructure } from "./bindings/DatabaseStructure";
import type { DatabaseTable } from "./bindings/DatabaseTable";
import { canEditCell, cellKey, changesOf, type EditState, isAdded, markable, originalText } from "./database-edit.js";
import { type GridEdit, gridNode, syncEdit } from "./database-grid.js";
import { loadSchema } from "./database-schema.js";
import { $, onEnter, tag } from "./dom.js";
import { setNotice, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { CHECK_SVG, CHEVRON_LEFT_SVG, CHEVRON_SVG, CLOSE_SVG, COPY_SVG, DOWNLOAD_SVG, FORMAT_SVG, MINUS_SVG, PAGE_FIRST_SVG, PAGE_LAST_SVG, PLAY_SVG, PLUS_SVG, RELOAD_SVG } from "./icons.js";
import { codeMirrorReady, loadCodeMirror } from "./vendor-load.js";

export interface RecordsState {
  page: number;
  loading: boolean;
  error: string | null;
  data: DatabaseRecords | null;
  edit?: EditState;
}

export interface StructureState {
  loading: boolean;
  error: string | null;
  data: DatabaseStructure | null;
}

export interface SqlState {
  text: string;
  loading: boolean;
  error: string | null;
  data: DatabaseSqlRun | null;
  tab: number;
  ran: string | null;
  exporting: boolean;
  outputOpen: boolean;
  height?: number | null;
}

export const hasOutput = (run: DatabaseSqlRun): boolean => run.results.length > 0 || run.error === null;

export function lastResultTab(run: DatabaseSqlRun): number {
  return Math.max(0, run.results.length + (run.error === null ? 0 : 1) - 1);
}

export interface OpenTab {
  key: string;
  label: string;
  title: string;
}

export interface QueryState {
  key: string;
  connections: { id: string; name: string }[];
  connection: string;
  databases: string[];
  database: string;
  height: number | null;
  sql: SqlState;
}

export type WorkBody =
  | { kind: "none" }
  | { kind: "objects"; database: string; loading: boolean; error: string | null; tables: DatabaseTable[] }
  | { kind: "table"; connection: string; database: string; table: string; tab: string; records: RecordsState; structure: StructureState | null }
  | { kind: "query"; query: QueryState };

export interface WorkState {
  tabs: OpenTab[];
  active: string | null;
  body: WorkBody;
}

export interface TabState {
  connection: string;
  database: string;
  table: string | null;
  tab: string;
  records: RecordsState | null;
  structure: StructureState | null;
  sql: SqlState;
}

export interface WorkActions {
  openTab: (key: string | null) => void;
  closeOpenTab: (key: string) => void;
  page: (page: number) => void;
  pageInput: (text: string) => void;
  tab: (id: string) => void;
  addQuery: () => void;
  queryConnection: (id: string) => void;
  queryDatabase: (name: string) => void;
  queryHeight: (px: number) => void;
  sqlText: (text: string) => void;
  runSql: () => void;
  sqlTab: (index: number) => void;
  sqlCsv: () => void;
  closeSqlOutput: () => void;
  openTable: (table: string) => void;
  edit: EditActions;
}

export interface EditActions {
  add: () => void;
  addedCell: (index: number, column: number, value: string | null | undefined) => void;
  cell: (row: number, column: number, text: string) => void;
  select: (row: number, add: boolean) => void;
  markDelete: () => void;
  apply: () => void;
  revert: () => void;
}

export type TabActions = Pick<WorkActions, "page" | "pageInput" | "tab" | "sqlText" | "runSql" | "sqlTab" | "sqlCsv" | "closeSqlOutput"> & { sqlHeight?: (px: number) => void; edit?: EditActions };

const TABS = [
  { id: "records", label: "レコード" },
  { id: "structure", label: "構造" },
  { id: "sql", label: "SQL" },
];

const STRUCTURE_COLUMNS = ["名前", "型", "NULL", "キー", "既定値", "注釈"];

let drawn = "";
// The same grid drawn again (a rewrite or a press of a row, D-10) keeps its scroll position, though the box that scrolls is made again.
let drawnGrid = "";

function tableNode(tables: DatabaseTable[], actions: WorkActions) {
  const table = tag("table", "database-tables");
  const head = tag("tr");
  for (const [label, numeric] of [["名前", false], ["行数（概算）", true], ["サイズ", true], ["エンジン", false]] as const) {
    head.append(tag("th", numeric ? "num" : "", label));
  }
  const thead = tag("thead");
  thead.append(head);
  table.append(thead);
  const body = tag("tbody");
  for (const t of tables) {
    const tr = tag("tr");
    tr.tabIndex = 0;
    tr.dataset.key = `table-${t.name}`;
    tr.onclick = () => actions.openTable(t.name);
    tr.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      actions.openTable(t.name);
    };
    tr.append(tag("td", "", t.name), tag("td", "num", t.rows), tag("td", "num", t.size), tag("td", "", t.engine));
    body.append(tr);
  }
  table.append(body);
  return table;
}

function note(text: string) {
  const line = tag("p", "database-note", text);
  line.setAttribute("role", "status");
  return line;
}

const noticeKeys = new WeakMap<HTMLElement, string>();
let boxCount = 0;
const noticeKeyOf = (box: HTMLElement) => {
  let key = noticeKeys.get(box);
  if (key === undefined) {
    boxCount += 1;
    key = `database-work:${boxCount}`;
    noticeKeys.set(box, key);
  }
  return key;
};
const showBodyError = (box: HTMLElement, text: string | null) => setNotice(noticeKeyOf(box), text === null ? null : { text });

export const dropBodyError = (box: HTMLElement) => {
  showBodyError(box, null);
  const entry = boxEditors.get(box);
  if (entry) {
    destroySqlEntry(entry);
    boxEditors.delete(box);
  }
};

const sqlError = (sql: SqlState) => sql.error ?? (sql.data !== null && sql.tab >= sql.data.results.length ? sql.data.error : null);

const tableError = (t: { tab: string; records: RecordsState; structure: StructureState | null; sql: SqlState | null }) =>
  t.tab === "structure" && t.structure !== null ? t.structure.error : t.tab === "sql" && t.sql !== null ? sqlError(t.sql) : t.records.error;

// The table list has no error of its own: the card of the tree already holds the one of its database (`database-side.ts`).
const bodyError = (body: WorkBody) => (body.kind === "table" ? tableError({ ...body, sql: null }) : body.kind === "query" ? sqlError(body.query.sql) : null);

function tabsNode(tabs: { id: string; label: string }[], active: string, pick: (id: string) => void, keyPrefix = "tab") {
  const bar = tag("div", "database-tabs");
  bar.setAttribute("role", "tablist");
  for (const t of tabs) {
    const button = tag("button", "database-tab", t.label);
    button.type = "button";
    button.dataset.tab = t.id;
    button.dataset.key = `${keyPrefix}-${t.id}`;
    button.onclick = () => pick(t.id);
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(t.id === active));
    bar.append(button);
  }
  return bar;
}

// The close button is beside the tab, not in it, so that pressing it never selects the tab.
function openTabsNode(state: WorkState, actions: WorkActions) {
  const item = (key: string, label: string, title: string, selected: boolean, pick: () => void, close: (() => void) | null) => {
    const wrap = tag("div", "database-open-item");
    wrap.setAttribute("role", "presentation");
    wrap.dataset.selected = String(selected);
    const button = tag("button", "database-open-tab");
    button.type = "button";
    button.dataset.key = `open-${key}`;
    button.title = title;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(selected));
    button.append(tag("span", "database-open-title", label));
    button.onclick = pick;
    wrap.append(button);
    if (close !== null) {
      const x = tag("button", "icon-btn database-open-close");
      x.type = "button";
      x.dataset.key = `close-${key}`;
      x.setAttribute("aria-label", `${label} を閉じる`);
      x.innerHTML = CLOSE_SVG;
      x.onclick = close;
      wrap.append(x);
    }
    return wrap;
  };
  const add = tag("button", "icon-btn database-open-add");
  add.type = "button";
  add.dataset.key = "new-query";
  add.setAttribute("aria-label", "新規クエリ");
  add.innerHTML = PLUS_SVG;
  add.onclick = actions.addQuery;
  return [
    item("objects", "オブジェクト", "オブジェクト", state.active === null, () => actions.openTab(null), null),
    ...state.tabs.map((t) => item(t.key, t.label, t.title, t.key === state.active, () => actions.openTab(t.key), () => actions.closeOpenTab(t.key))),
    add,
  ];
}

function iconButton(key: string, label: string, svg: string, disabled: boolean, onclick: () => void) {
  const button = tag("button", "icon-btn", "");
  button.type = "button";
  button.dataset.key = key;
  button.setAttribute("aria-label", label);
  button.innerHTML = svg;
  button.disabled = disabled;
  // A press leaves the field of a cell that is open where it is: the blur of a press would keep the text and draw the pane again between the press and the release, and the button the pointer is released on would not be the one it was pressed on, so the click would be lost. The click keeps the text first, then does its work (D-10).
  button.onmousedown = (e) => e.preventDefault();
  button.onclick = () => {
    const open = document.activeElement;
    if (open instanceof HTMLInputElement && open.classList.contains("database-cell-input")) open.blur();
    onclick();
  };
  return button;
}

// The window of a tab (A-46) gives its own, since this module is loaded there without the screens.
let copyText: (text: string, done: string) => unknown = () => {};
export function setCopy(copy: (text: string, done: string) => unknown) {
  copyText = copy;
}

// The write is made straight from the press, as `copyText` needs.
function copyButton(data: { columns: unknown[]; tsv: string } | null, loading: boolean) {
  return iconButton("copy", "一覧をコピー", COPY_SVG, loading || data === null || data.columns.length === 0, () => {
    if (data) void copyText(data.tsv, "一覧をコピーしました");
  });
}

// The window of a tab (A-46) gives its own, since this module is loaded there without the screens.
let csvReport: { saved: (text: string) => void; failed: (e: unknown) => void } = { saved: () => {}, failed: () => {} };
export function setCsvReport(report: typeof csvReport) {
  csvReport = report;
}
export const csvFailed = (e: unknown) => csvReport.failed(e);

// Rust opens the save dialog and runs the statement again, writing every row as it comes, so the page names no place (#1438). A failure is thrown, for the screen that holds the connection to tell it (`csvFailed`).
export async function writeCsv(id: string, database: string, sql: string) {
  const saved: DatabaseCsvSaved | null = await invoke("database_sql_csv", { id, database, sql });
  if (saved !== null) csvReport.saved(`${saved.name} に ${saved.rows} 行を書き出しました`);
}

function csvButton(sql: SqlState, shown: DatabaseSqlRun["results"][number] | null, actions: TabActions) {
  const ready = sql.data !== null && sql.data.results.length === 1 && sql.data.error === null && sql.ran !== null && shown !== null && shown.columns.length > 0;
  return iconButton("csv", "CSV に書き出す", DOWNLOAD_SVG, !ready || sql.loading || sql.exporting, actions.sqlCsv);
}

function editGridNode(data: DatabaseRecords, edit: EditState, actions: EditActions, sizes: string) {
  const current: GridEdit = {
    editable: (row, i) => !edit.applying && (isAdded(data, row) || canEditCell(data, row, i)),
    rewritten: (row, i) => edit.cells[cellKey(row, i)],
    startText: (row, i) => (isAdded(data, row) ? (edit.added[row - data.rows.length]?.[i] ?? "") : (edit.cells[cellKey(row, i)] ?? originalText(data, row, i))),
    deleted: (row) => edit.deleted.includes(row),
    selected: (row) => edit.selected.includes(row),
    select: actions.select,
    commit: actions.cell,
    added: edit.added.length,
    addedValue: (index, i) => edit.added[index]?.[i],
    commitAdded: actions.addedCell,
  };
  const grid = gridOf(data, () => gridNode(data.columns, data.rows, sizes, current));
  syncEdit(grid, current);
  return grid;
}

function recordsNode(records: RecordsState, actions: TabActions, sizes: string) {
  const box = tag("div", "database-records");
  const scroll = tag("div", "database-records-scroll");
  const edit = records.edit !== undefined && actions.edit !== undefined ? { state: records.edit, actions: actions.edit } : null;
  if (records.data !== null && records.data.columns.length > 0) {
    const { data } = records;
    scroll.append(edit ? editGridNode(data, edit.state, edit.actions, sizes) : gridOf(data, () => gridNode(data.columns, data.rows, sizes)));
  }
  const pager = tag("div", "database-pager");
  const range = tag("span", "database-range", records.loading ? "読み込み中…" : (records.data?.summary ?? ""));
  range.setAttribute("role", "status");
  const changes = edit && records.data ? changesOf(records.data, edit.state).length : 0;
  const held = records.loading || changes > 0 || edit?.state.applying === true;
  const { page } = records;
  const lastPage = records.data?.lastPage ?? null;
  const input = tag("input", "database-page-input");
  input.type = "text";
  input.inputMode = "numeric";
  input.value = String(page + 1);
  input.readOnly = held;
  input.spellcheck = false;
  input.dataset.key = "page";
  input.setAttribute("aria-label", "ページ番号");
  onEnter(input, () => {
    if (!held) actions.pageInput(input.value);
  });
  const nav = tag("div", "database-pager-nav");
  nav.append(
    iconButton("first", "最初のページ", PAGE_FIRST_SVG, held || page === 0, () => actions.page(0)),
    iconButton("prev", "前のページ", CHEVRON_LEFT_SVG, held || page === 0, () => actions.page(page - 1)),
    input,
    tag("span", "database-pages", records.data?.pages ?? ""),
    iconButton("next", "次のページ", CHEVRON_SVG, held || !records.data?.hasMore, () => actions.page(page + 1)),
    iconButton("last", "最後のページ", PAGE_LAST_SVG, held || lastPage === null || page >= lastPage, () => actions.page(lastPage ?? page)),
  );
  pager.append(iconButton("reload", "再読み込み", RELOAD_SVG, held, () => actions.page(page)), copyButton(records.data, records.loading));
  if (edit) {
    const { data } = records;
    const busy = records.loading || edit.state.applying;
    pager.append(
      iconButton("add", "行を追加", PLUS_SVG, busy || data === null || data.columns.length === 0, edit.actions.add),
      iconButton("remove", "選んだ行を削除", MINUS_SVG, busy || data === null || markable(data, edit.state).length === 0, edit.actions.markDelete),
      iconButton("apply", "変更を確定", CHECK_SVG, busy || changes === 0, edit.actions.apply),
      iconButton("revert", "変更を取り消す", CLOSE_SVG, busy || changes === 0, edit.actions.revert),
    );
  }
  pager.append(range);
  if (changes > 0) {
    const count = tag("span", "database-changes", `変更 ${changes} 件`);
    count.setAttribute("role", "status");
    pager.append(count);
  }
  pager.append(nav);
  box.append(scroll, pager);
  return box;
}

function structureNode(structure: StructureState, sizes: string) {
  const box = tag("div", "database-records");
  const scroll = tag("div", "database-records-scroll");
  if (structure.data !== null && structure.data.columns.length > 0) {
    const { data } = structure;
    scroll.append(
      gridOf(data, () => {
        const rows = data.columns.map((c) => [c.name, c.columnType, c.nullable ? "YES" : "NO", c.key, c.default, c.comment].map((text) => ({ kind: "text" as const, text })));
        const grid = gridNode(STRUCTURE_COLUMNS, rows, sizes);
        grid.classList.add("database-structure");
        return grid;
      }),
    );
  }
  const footer = tag("div", "database-pager");
  const summary = tag("span", "database-range", structure.loading ? "読み込み中…" : (structure.data?.summary ?? ""));
  summary.setAttribute("role", "status");
  footer.append(copyButton(structure.data, structure.loading), summary);
  box.append(scroll, footer);
  return box;
}

// Kept across redraws so the Undo/Redo history and the caret stay.
interface SqlEditorEntry {
  host: HTMLElement;
  cm: CodeMirrorEditor | null;
  text: string;
  onText: (text: string) => void;
  pendingFocus: boolean;
  destroyed: boolean;
  loading: boolean;
  schemaKey: string;
  schema: SqlSchema | null;
}

interface SqlTarget {
  connection: string;
  database: string;
}

const queryEditors = new Map<string, SqlEditorEntry>();
const boxEditors = new Map<HTMLElement, SqlEditorEntry>();
const editorsByHost = new WeakMap<HTMLElement, SqlEditorEntry>();

function makeSqlEntry(text: string, onText: (text: string) => void): SqlEditorEntry {
  const host = tag("div", "database-sql-text");
  host.dataset.key = "sql-input";
  const entry: SqlEditorEntry = { host, cm: null, text, onText, pendingFocus: false, destroyed: false, loading: false, schemaKey: "", schema: null };
  editorsByHost.set(host, entry);
  return entry;
}

function destroySqlEntry(entry: SqlEditorEntry) {
  entry.destroyed = true;
  entry.cm?.destroy();
  entry.cm = null;
}

function mountSqlEditor(entry: SqlEditorEntry) {
  if (entry.destroyed || entry.cm !== null) return;
  entry.cm = TsunagiaiCodeMirror.create(entry.host, {
    text: entry.text,
    language: "mysql",
    readOnly: false,
    label: "SQL",
    completion: true,
    onChange: () => {
      if (!entry.cm) return;
      const next = entry.cm.text();
      entry.text = next;
      entry.onText(next);
    },
  });
  if (entry.schema !== null) entry.cm.setSchema(entry.schema);
  if (entry.pendingFocus) {
    entry.pendingFocus = false;
    if (entry.host.isConnected) entry.cm.focus();
  }
}

function sqlEntryForQuery(key: string, sql: SqlState, actions: TabActions) {
  let entry = queryEditors.get(key);
  if (!entry) {
    entry = makeSqlEntry(sql.text, actions.sqlText);
    queryEditors.set(key, entry);
  }
  return entry;
}

function sqlEntryForBox(box: HTMLElement, sql: SqlState, actions: TabActions) {
  let entry = boxEditors.get(box);
  if (!entry) {
    entry = makeSqlEntry(sql.text, actions.sqlText);
    boxEditors.set(box, entry);
  }
  return entry;
}

function completeFrom(entry: SqlEditorEntry, at: SqlTarget) {
  const key = at.database === "" ? "" : `${at.connection}\0${at.database}`;
  if (entry.schemaKey === key) return;
  entry.schemaKey = key;
  entry.schema = null;
  entry.cm?.setSchema(null);
  if (key === "") return;
  void loadSchema(at.connection, at.database).then((read) => {
    if (read === null || entry.destroyed || entry.schemaKey !== key) return;
    entry.schema = { database: at.database, tables: read.tables };
    entry.cm?.setSchema(entry.schema);
  });
}

function sqlField(entry: SqlEditorEntry, sql: SqlState, actions: TabActions, at: SqlTarget) {
  entry.onText = actions.sqlText;
  completeFrom(entry, at);
  entry.host.classList.toggle("database-sql-full", !sql.outputOpen);
  if (entry.cm !== null) {
    if (entry.cm.text() !== sql.text) {
      entry.text = sql.text;
      entry.cm.replace(sql.text);
    }
  } else {
    entry.text = sql.text;
    if (codeMirrorReady()) {
      mountSqlEditor(entry);
    } else if (!entry.loading) {
      entry.loading = true;
      void loadCodeMirror().then(
        () => {
          entry.loading = false;
          if (!entry.destroyed && entry.cm === null && entry.host.isConnected) mountSqlEditor(entry);
        },
        (e) => {
          entry.loading = false;
          showFailure("database", e);
        },
      );
    }
  }
  return entry.host;
}

async function formatSqlField(entry: SqlEditorEntry) {
  try {
    if (!codeMirrorReady()) await loadCodeMirror();
    const current = entry.cm ? entry.cm.text() : entry.text;
    const formatted = TsunagiaiCodeMirror.formatSql(current);
    if (entry.cm) entry.cm.edit(formatted);
    else {
      entry.text = formatted;
      entry.onText(formatted);
    }
  } catch (e) {
    const first = (e instanceof Error ? e.message : String(e)).split("\n")[0];
    showFailure("database", first ? `SQL を整形できません: ${first}` : "SQL を整形できません");
  }
}

function toolbarButton(key: string, label: string, svg: string, cls: string, disabled: boolean, onclick: () => void) {
  const button = tag("button", `database-sql-btn ${cls}`.trim());
  button.type = "button";
  button.dataset.key = key;
  button.disabled = disabled;
  button.innerHTML = svg;
  button.append(tag("span", "", label));
  button.onclick = onclick;
  return button;
}

function sqlToolbar(entry: SqlEditorEntry, sql: SqlState, actions: TabActions, targets?: HTMLElement[]) {
  const bar = tag("div", "database-sql-toolbar");
  const sep = tag("span", "database-sep-v");
  sep.setAttribute("aria-hidden", "true");
  bar.append(
    toolbarButton("run", "実行", PLAY_SVG, "database-sql-run", sql.loading, actions.runSql),
    sep,
    toolbarButton("format", "整形", FORMAT_SVG, "", sql.loading, () => void formatSqlField(entry)),
  );
  if (targets && targets.length > 0) {
    const right = tag("div", "database-sql-targets");
    right.append(...targets);
    bar.append(right);
  }
  return bar;
}

function resultTabsNode(run: DatabaseSqlRun, active: number, pick: (index: number) => void) {
  const tabs = run.results.map((r, i) => ({ id: String(i), label: `${i + 1}: ${r.label}` }));
  if (run.error !== null) tabs.push({ id: String(run.results.length), label: `${run.results.length + 1}: エラー` });
  const bar = tabsNode(tabs, String(active), (id) => pick(Number(id)), "result");
  bar.classList.add("database-result-tabs");
  if (run.error !== null) bar.lastElementChild?.setAttribute("data-failed", "true");
  return tabs.length > 1 ? bar : null;
}

function sqlMeta(sql: SqlState, shown: DatabaseSqlRun["results"][number] | null) {
  if (sql.loading) return "実行中…";
  if (!shown) return "";
  const at = shown.summary.lastIndexOf(" / ");
  return at >= 0 ? shown.summary.slice(at + 3) : "";
}

function sqlResultNode(sql: SqlState, sizes: string, actions: TabActions, target?: string) {
  const { data } = sql;
  const shown = data !== null && sql.tab < data.results.length ? data.results[sql.tab] : null;
  const output = tag("div", "database-output");
  const head = tag("div", "database-output-head");
  head.append(tag("span", "database-output-title", "Output"));
  const bar = data === null ? null : resultTabsNode(data, sql.tab, actions.sqlTab);
  if (bar) head.append(bar);
  head.append(tag("span", "database-output-meta", sqlMeta(sql, shown)), iconButton("close-output", "Output を閉じる", CLOSE_SVG, false, actions.closeSqlOutput));
  const tools = tag("div", "database-output-tools");
  const sep = tag("span", "database-sep-v");
  sep.setAttribute("aria-hidden", "true");
  tools.append(iconButton("rerun", "再実行", RELOAD_SVG, sql.loading, actions.runSql), sep, copyButton(shown, sql.loading), csvButton(sql, shown, actions));
  const scroll = tag("div", "database-records-scroll");
  if (shown !== null && shown.columns.length > 0) scroll.append(gridOf(shown, () => gridNode(shown.columns, shown.rows, sizes)));
  const foot = tag("div", "database-output-foot");
  const summary = tag("span", "database-range", sql.loading ? "実行中…" : (shown?.summary ?? ""));
  summary.setAttribute("role", "status");
  foot.append(summary);
  if (target) foot.append(tag("span", "database-output-target", target));
  output.append(head, tools, scroll, foot);
  return output;
}

function applySqlHeight(input: HTMLElement, outputOpen: boolean, height: number | null) {
  const sized = outputOpen && height !== null;
  input.classList.toggle("database-sql-sized", sized);
  input.style.height = sized ? `${height}px` : "";
}

function sqlNode(boxHost: HTMLElement, sql: SqlState, actions: TabActions, sizes: string, at: SqlTarget) {
  const box = tag("div", "database-records database-sql");
  const entry = sqlEntryForBox(boxHost, sql, actions);
  const input = sqlField(entry, sql, actions, at);
  applySqlHeight(input, sql.outputOpen, sql.height ?? null);
  box.append(sqlToolbar(entry, sql, actions), input);
  if (sql.outputOpen) box.append(splitNode(input, (px) => actions.sqlHeight?.(px)), sqlResultNode(sql, sizes, actions, at.database ? `MySQL · ${at.database}` : undefined));
  return box;
}

const SPLIT_MIN = 96;
const SPLIT_STEP = 24;

// The writes of a drag are gathered into one per animation frame.
function splitNode(input: HTMLElement, remember: (px: number) => void) {
  const split = tag("div", "database-query-split");
  split.tabIndex = 0;
  split.dataset.key = "query-split";
  split.setAttribute("role", "separator");
  split.setAttribute("aria-orientation", "horizontal");
  split.setAttribute("aria-label", "入力の高さ");
  const clamp = (px: number) => Math.round(Math.min(Math.max(SPLIT_MIN, px), Math.max(SPLIT_MIN, (input.parentElement?.getBoundingClientRect().height ?? 0) - 200)));
  split.onpointerdown = (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    split.classList.add("dragging");
    const pointer = down.pointerId;
    const start = input.getBoundingClientRect().height;
    let height = start;
    let frame = 0;
    const flush = () => {
      frame = 0;
      input.classList.add("database-sql-sized");
      input.style.height = `${height}px`;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      height = clamp(start + e.clientY - down.clientY);
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      cancelAnimationFrame(frame);
      split.classList.remove("dragging");
      if (height !== start) {
        flush();
        remember(height);
      }
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
  };
  split.onkeydown = (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const height = clamp(input.getBoundingClientRect().height + (e.key === "ArrowDown" ? SPLIT_STEP : -SPLIT_STEP));
    input.classList.add("database-sql-sized");
    input.style.height = `${height}px`;
    remember(height);
  };
  return split;
}

function pick(key: string, label: string, options: { value: string; text: string }[], value: string, change: (value: string) => void) {
  const select = tag("select", "database-query-select");
  select.dataset.key = key;
  select.setAttribute("aria-label", label);
  for (const o of options) {
    const option = tag("option", "", o.text);
    option.value = o.value;
    select.append(option);
  }
  select.value = value;
  select.onchange = () => change(select.value);
  return select;
}

function queryNode(query: QueryState, actions: WorkActions) {
  const box = tag("div", "database-records database-sql database-query");
  const entry = sqlEntryForQuery(query.key, query.sql, actions);
  const targets = [
    pick("query-connection", "接続", query.connections.map((c) => ({ value: c.id, text: c.name })), query.connection, actions.queryConnection),
    pick("query-database", "データベース", query.databases.map((name) => ({ value: name, text: name })), query.database, actions.queryDatabase),
  ];
  const bar = sqlToolbar(entry, query.sql, actions, targets);
  const input = sqlField(entry, query.sql, actions, { connection: query.connection, database: query.database });
  applySqlHeight(input, query.sql.outputOpen, query.height);
  box.append(bar, input);
  if (query.sql.outputOpen) box.append(splitNode(input, actions.queryHeight), sqlResultNode(query.sql, ["query", query.key, "sql"].join("\0"), actions, query.database ? `MySQL · ${query.database}` : undefined));
  return box;
}

// A draw that only changes the footer or a button (loading on, loading off) puts the same grid back, and does not build up to 1,000 rows again.
const grids = new WeakMap<object, HTMLElement>();
function gridOf(data: object, build: () => HTMLElement) {
  let node = grids.get(data);
  if (!node) {
    node = build();
    grids.set(data, node);
  }
  return node;
}

// The number of each answer of Rust that was drawn: the key of a draw holds the number and not the rows, so a draw does not turn a result of 1,000 rows into text to compare it.
const versions = new WeakMap<object, number>();
let versionCount = 0;
const versionOf = (data: object) => {
  const known = versions.get(data);
  if (known !== undefined) return known;
  versionCount += 1;
  versions.set(data, versionCount);
  return versionCount;
};

const keyOf = (state: unknown) => JSON.stringify(state, (name, value) => (name === "data" && value !== null && typeof value === "object" ? versionOf(value) : value));

function tableNodes(
  boxHost: HTMLElement,
  state: { connection: string; database: string; table: string; tab: string; records: RecordsState; structure: StructureState | null; sql: SqlState | null },
  actions: TabActions,
): Node[] {
  const sizes = (tab: string) => [state.connection, state.database, state.table, tab].join("\0");
  const { sql } = state;
  return [
    tag("h3", "database-work-title", `${state.database}.${state.table}`),
    tabsNode(sql === null ? TABS.filter((t) => t.id !== "sql") : TABS, state.tab, actions.tab),
    state.tab === "structure" && state.structure !== null
      ? structureNode(state.structure, sizes("structure"))
      : state.tab === "sql" && sql !== null
        ? sqlNode(boxHost, sql, actions, [state.connection, state.database, "sql"].join("\0"), state)
        : recordsNode(state.records, actions, sizes("records")),
  ];
}

export function drawDatabaseWork(state: WorkState | null, actions: WorkActions) {
  const key = keyOf(state);
  if (key === drawn) return;
  drawn = key;
  const openKeys = new Set(state?.tabs.map((t) => t.key) ?? []);
  for (const [k, entry] of queryEditors) {
    if (!openKeys.has(k)) {
      destroySqlEntry(entry);
      queryEditors.delete(k);
    }
  }
  const box = $("database-work");
  showBodyError(box, state === null ? null : bodyError(state.body));
  const strip = $("database-work-tabs");
  const active = document.activeElement as HTMLElement | null;
  const focused = active?.dataset?.key;
  const inStrip = active !== null && strip.contains(active);
  const inSql = active !== null && box.contains(active) && active.closest('[data-key="sql-input"]') !== null;
  // The grid is put back into the new box with the field of a cell that is open, and the field takes the focus back (D-10).
  const openField = active instanceof HTMLInputElement && active.classList.contains("database-cell-input") ? active : null;
  strip.hidden = state === null;
  strip.replaceChildren(...(state === null ? [] : openTabsNode(state, actions)));
  const body = state?.body ?? { kind: "none" };
  box.classList.toggle("database-fill", body.kind === "table" || body.kind === "query");
  if (state === null) return box.replaceChildren();
  void loadCodeMirror().catch(() => {});
  const scroller = box.querySelector<HTMLElement>(".database-records-scroll");
  const grid = body.kind === "table" ? [body.connection, body.database, body.table, body.tab, body.records.page].join("\0") : body.kind === "query" ? `query\0${body.query.key}\0${body.query.sql.tab}` : "";
  const scrolled = scroller !== null && grid === drawnGrid ? ([scroller.scrollTop, scroller.scrollLeft] as const) : null;
  drawnGrid = grid;
  const nodes: Node[] = [];
  if (body.kind === "table") nodes.push(...tableNodes(box, { ...body, sql: null }, actions));
  else if (body.kind === "query") nodes.push(queryNode(body.query, actions));
  else if (body.kind === "objects") {
    nodes.push(tag("h3", "database-work-title", body.database));
    if (body.loading) nodes.push(note("読み込み中…"));
    else if (body.tables.length > 0) nodes.push(tableNode(body.tables, actions));
  }
  box.replaceChildren(...nodes);
  const kept = box.querySelector<HTMLElement>(".database-records-scroll");
  if (scrolled !== null && kept !== null) [kept.scrollTop, kept.scrollLeft] = scrolled;
  if (openField?.isConnected) openField.focus({ preventScroll: true });
  if (inSql) {
    const host = box.querySelector<HTMLElement>('[data-key="sql-input"]');
    if (host) editorsByHost.get(host)?.cm?.focus();
  } else if (focused) {
    const again = (inStrip ? strip : box).querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    again?.focus({ preventScroll: true });
  }
}

const tabDrawn = new WeakMap<HTMLElement, string>();

export function drawTableTab(box: HTMLElement, state: TabState, actions: TabActions) {
  const key = keyOf(state);
  if (key === tabDrawn.get(box)) return;
  tabDrawn.set(box, key);
  void loadCodeMirror().catch(() => {});
  showBodyError(box, state.table !== null ? (state.records === null ? null : tableError({ ...state, records: state.records })) : sqlError(state.sql));
  const active = document.activeElement as HTMLElement | null;
  const focused = active !== null && box.contains(active) ? active.dataset?.key : undefined;
  const inSql = active !== null && box.contains(active) && active.closest('[data-key="sql-input"]') !== null;
  box.classList.add("database-fill");
  const nodes: Node[] = state.table !== null ? [] : [tag("h3", "database-work-title", state.database), sqlNode(box, state.sql, actions, [state.connection, state.database, "sql"].join("\0"), state)];
  if (state.table !== null) nodes.push(...(state.records === null ? [tag("h3", "database-work-title", `${state.database}.${state.table}`)] : tableNodes(box, { ...state, table: state.table, records: state.records }, actions)));
  box.replaceChildren(...nodes);
  if (inSql) {
    const host = box.querySelector<HTMLElement>('[data-key="sql-input"]');
    if (host) editorsByHost.get(host)?.cm?.focus();
  } else if (focused) {
    const again = box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    again?.focus({ preventScroll: true });
  }
}

// The field that was drawn while its script was loading and left the document before the script came is built here, when it is put back.
export function attachSqlField(box: HTMLElement) {
  const host = box.querySelector<HTMLElement>('[data-key="sql-input"]');
  const entry = host ? editorsByHost.get(host) : undefined;
  if (entry && entry.cm === null && !entry.destroyed && entry.host.isConnected && codeMirrorReady()) mountSqlEditor(entry);
}

export function focusSqlField(box: HTMLElement = $("database-work")) {
  attachSqlField(box);
  const host = box.querySelector<HTMLElement>('[data-key="sql-input"]');
  if (!host) return;
  const entry = editorsByHost.get(host);
  if (!entry) return;
  if (entry.cm) entry.cm.focus();
  else entry.pendingFocus = true;
}
