// An opening of a row reads again, so the tree is never kept apart from what Rust holds (the open connections, with their session and script).
import type { DatabaseProfile } from "./bindings/DatabaseProfile";
import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import type { DatabaseScriptOutput } from "./bindings/DatabaseScriptOutput";
import type { DatabaseSqlRun } from "./bindings/DatabaseSqlRun";
import type { DatabaseTable } from "./bindings/DatabaseTable";
import { changesOf, cellKey, emptyEdit, type EditState, markable, originalText } from "./database-edit.js";
import { dropSchemas, onSchemaFailed } from "./database-schema.js";
import { drawDatabaseSide, showScriptOutput, type Selected, type SideActions, type SideState } from "./database-side.js";
import { openDatabaseForm, syncDatabaseForm } from "./database-form.js";
import { initDatabaseTerminal } from "./database-terminal.js";
import { csvFailed, drawDatabaseWork, type EditActions, focusSqlField, hasOutput, lastResultTab, setCopy, setCsvReport, writeCsv, type RecordsState, type StructureState, type WorkActions, type WorkBody, type WorkState } from "./database-work.js";
import { $ } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { confirmDelete, confirmDiscardChanges } from "./hint.js";
import { PLUS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { drawListToggle, listToggle } from "./list-toggle.js";
import { initSplit } from "./split.js";
import { logError, showFailure } from "./error-card.js";
import { toast } from "./toast.js";
import { copyText, show } from "./view.js";

interface DatabaseState {
  expanded: boolean;
  loading: boolean;
  error: string | null;
  tables: DatabaseTable[];
}

// Dropped when the connection is closed, so a state that is held always belongs to a connection of the list.
interface ConnectionState {
  expanded: boolean;
  connected: boolean;
  loading: boolean;
  output: string | null;
  error: string | null;
  databases: string[];
  byName: Map<string, DatabaseState>;
}

// A read that ends after the tab was closed or another read replaced it is dropped.
interface TableTab {
  kind: "table";
  key: string;
  id: string;
  database: string;
  table: string;
  tab: string;
  records: RecordsState | null;
  edit: EditState;
  structure: StructureState | null;
}

interface QueryTab {
  kind: "query";
  key: string;
  id: string;
  database: string;
  text: string;
  loading: boolean;
  error: string | null;
  data: DatabaseSqlRun | null;
  tab: number;
  ran: string | null;
  exporting: boolean;
  outputOpen: boolean;
  height: number | null;
}

type OpenTab = TableTab | QueryTab;

let profiles: DatabaseProfileView[] = [];
let openTabs: OpenTab[] = [];
let active: OpenTab | null = null;
let queries = 0;
let selected: Selected | null = null;
const connections = new Map<string, ConnectionState>();
// A press on a connection that is closing waits, so that an opening cannot meet the closing.
const closing = new Set<string>();
// The newest read: an older one that ends later is dropped.
let loadSeq = 0;
// `tsunagiai-mcp` saves a connection in its own process and tells the app nothing (D-8), so the list is read at an interval (#866).
const WATCH_MS = 2000;
let watcher: number | null = null;
let quietRead: Promise<DatabaseProfileView[] | null> | null = null;

const emptyConnection = (): ConnectionState => ({ expanded: false, connected: false, loading: false, output: null, error: null, databases: [], byName: new Map() });
const tabKey = (id: string, database: string, table: string) => `${id}/d/${database}/t/${table}`;
const activeTable = () => (active?.kind === "table" ? active : null);
const activeQuery = () => (active?.kind === "query" ? active : null);
const databaseOf = (c: ConnectionState, name: string) => {
  let d = c.byName.get(name);
  if (!d) {
    d = { expanded: false, loading: false, error: null, tables: [] };
    c.byName.set(name, d);
  }
  return d;
};

function dropTabs(drop: (t: OpenTab) => boolean) {
  openTabs = openTabs.filter((t) => !drop(t));
  const was = active;
  if (was === null || openTabs.includes(was)) return;
  active = null;
  if (was.kind === "table" && selected?.id === was.id && selected.database === was.database && selected.table === was.table) selected = { id: was.id, database: was.database, table: null };
}

function sideState(): SideState {
  return {
    selected,
    connections: profiles.map((profile) => {
      const c = connections.get(profile.id) ?? emptyConnection();
      return {
        profile,
        expanded: c.expanded,
        connected: c.connected,
        loading: c.loading,
        output: c.output,
        error: c.error,
        databases: c.databases.map((name) => {
          const d = databaseOf(c, name);
          return { name, expanded: d.expanded, loading: d.loading, error: d.error, tables: d.tables.map((t) => t.name) };
        }),
      };
    }),
  };
}

function queryTarget(): { id: string; database: string } | null {
  const tries = [
    ...(selected ? [{ id: selected.id, database: selected.database }] : []),
    ...(active?.kind === "query" ? [{ id: active.id, database: active.database }] : []),
    ...profiles.map((p) => ({ id: p.id, database: null })),
  ];
  for (const { id, database } of tries) {
    const c = connections.get(id);
    const name = database ?? c?.databases[0];
    if (c?.connected && name !== undefined) return { id, database: name };
  }
  return null;
}

function workBody(): WorkBody {
  if (active?.kind === "query") {
    const c = connections.get(active.id);
    return {
      kind: "query",
      query: {
        key: active.key,
        connections: profiles.filter((p) => connections.get(p.id)?.connected).map((p) => ({ id: p.id, name: p.name })),
        connection: active.id,
        databases: c?.databases ?? [active.database],
        database: active.database,
        height: active.height,
        sql: { text: active.text, loading: active.loading, error: active.error, data: active.data, tab: active.tab, ran: active.ran, exporting: active.exporting, outputOpen: active.outputOpen },
      },
    };
  }
  if (active?.kind === "table") {
    const { records, structure } = active;
    if (records === null) return { kind: "none" };
    return {
      kind: "table",
      connection: active.id,
      database: active.database,
      table: active.table,
      tab: active.tab,
      records: { page: records.page, loading: records.loading, error: records.error, data: records.data, edit: active.edit },
      structure: structure ? { loading: structure.loading, error: structure.error, data: structure.data } : null,
    };
  }
  const d = selected?.database == null ? undefined : connections.get(selected.id)?.byName.get(selected.database);
  return selected?.database != null && d ? { kind: "objects", database: selected.database, loading: d.loading, error: d.error, tables: d.tables } : { kind: "none" };
}

function workState(): WorkState | null {
  const body = workBody();
  if (body.kind === "none" && openTabs.length === 0) return null;
  const nameOf = (id: string) => profiles.find((p) => p.id === id)?.name ?? "";
  return {
    tabs: openTabs.map((t) =>
      t.kind === "table" ? { key: t.key, label: t.table, title: `${t.database}.${t.table}` } : { key: t.key, label: `無題 @${t.database}`, title: `${nameOf(t.id)} · ${t.database}` },
    ),
    active: active?.key ?? null,
    body,
  };
}

const draw = () => {
  drawDatabaseSide($("database-side-feed"), sideState(), actions);
  drawDatabaseWork(workState(), workActions);
};

// The file and the keychain are the only copy of the connections.
function load(quiet = false): Promise<DatabaseProfileView[] | null> {
  if (!quiet) return read(false);
  quietRead ??= read(true).finally(() => {
    quietRead = null;
  });
  return quietRead;
}

async function read(quiet: boolean): Promise<DatabaseProfileView[] | null> {
  const seq = ++loadSeq;
  try {
    const list = await invoke("database_profiles");
    if (seq !== loadSeq) return null;
    const same = JSON.stringify(list) === JSON.stringify(profiles);
    profiles = list;
    // Rust closed it with the delete.
    for (const id of [...connections.keys()]) {
      if (profiles.some((p) => p.id === id)) continue;
      connections.delete(id);
      dropSchemas(id);
    }
    dropTabs((t) => !profiles.some((p) => p.id === t.id));
    if (selected !== null && !profiles.some((p) => p.id === selected?.id)) selected = null;
    if (!quiet || !same) draw();
    if (!same) syncDatabaseForm(list);
    return list;
  } catch (e) {
    if (seq === loadSeq && !quiet) logError("database", e);
    return null;
  }
}

async function dropClosed(): Promise<string[]> {
  let open: string[];
  try {
    open = await invoke("database_connections");
  } catch {
    return [];
  }
  const dropped = [...connections].filter(([id, c]) => c.connected && !open.includes(id)).map(([id]) => id);
  dropTabs((t) => dropped.includes(t.id));
  for (const id of dropped) {
    connections.delete(id);
    dropSchemas(id);
    if (selected?.id === id) selected = { id, database: null, table: null };
  }
  if (dropped.length > 0) draw();
  return dropped;
}

// A read of the tables for the completion failed (D-6): when Rust closed the connection with it (a timeout, a broken stream), its tree closes and says why, and its tabs close; when the connection is open, nothing is shown.
async function schemaFailed(id: string, error: string) {
  if (!(await dropClosed()).includes(id)) return;
  connections.set(id, { ...emptyConnection(), expanded: true, error });
  draw();
}

// The save of the edit pane. Rust closes an edited connection, and the tabs of its tables go with it, so a save of a connection whose selected table has gathered changes asks first (D-10), under 保存, and answers false: nothing is saved and the edit pane stays with 保存 on again. When the owner agrees, the changes are dropped and the form is submitted again, and that save finds nothing to ask about.
function saveAsking(profile: DatabaseProfile, password: string): Promise<boolean> {
  if (profile.id === "") return save(profile, password);
  const submit = document.querySelector<HTMLButtonElement>('#database-form [type="submit"]');
  let asking = true;
  let direct = false;
  leaving(
    () => {
      if (asking) direct = true;
      else if (submit?.isConnected) submit.form?.requestSubmit();
    },
    (t) => t.id === profile.id,
    submit,
  );
  asking = false;
  return direct ? save(profile, password) : Promise.resolve(false);
}

async function save(profile: DatabaseProfile, password: string): Promise<boolean> {
  const known = new Set(profiles.map((p) => p.id));
  let failure: unknown = null;
  try {
    await invoke("database_profile_save", { profile, password });
  } catch (e) {
    failure = e;
  }
  // Rust closes an edited connection that was open.
  if (profile.id !== "") await dropClosed();
  await load();
  if (failure === null) return true;
  // Rust writes the file before the keychain, so a refusal of the keychain leaves the new connection saved: the edit pane would save it again as a new one. It closes, and a failure card shows the error.
  if (profile.id === "" && profiles.some((p) => !known.has(p.id))) {
    showFailure("database", failure);
    return true;
  }
  throw failure;
}

const test = (profile: DatabaseProfile, password: string) => invoke("database_test", { profile, password });

async function remove(profile: DatabaseProfileView, anchor: Element) {
  confirmDelete(anchor, profile.name, async () => {
    try {
      await invoke("database_profile_delete", { id: profile.id });
    } catch (e) {
      showFailure("database", e);
    }
    await dropClosed();
    await load();
  });
}

async function openConnection(profile: DatabaseProfileView) {
  const c = connections.get(profile.id) ?? emptyConnection();
  connections.set(profile.id, c);
  c.expanded = true;
  c.loading = true;
  c.output = null;
  c.error = null;
  draw();
  try {
    const names = await invoke("database_connect", { id: profile.id });
    // The connection was deleted while it opened: Rust holds a session that no row shows.
    if (!profiles.some((p) => p.id === profile.id)) {
      invoke("database_disconnect", { id: profile.id }).catch((e) => logError("database", e));
      return;
    }
    if (connections.get(profile.id) !== c) return;
    c.connected = true;
    dropSchemas(profile.id);
    c.databases = names;
    for (const name of [...c.byName.keys()]) if (!names.includes(name)) c.byName.delete(name);
    dropTabs((t) => t.id === profile.id && !names.includes(t.database));
  } catch (e) {
    if (connections.get(profile.id) !== c) return;
    c.connected = false;
    c.databases = [];
    c.byName.clear();
    dropTabs((t) => t.id === profile.id);
    c.error = String(e);
  }
  c.loading = false;
  c.output = null;
  draw();
}

async function openDatabase(profile: DatabaseProfileView, c: ConnectionState, name: string) {
  const d = databaseOf(c, name);
  d.expanded = true;
  d.loading = true;
  d.error = null;
  draw();
  try {
    const tables = await invoke("database_tables", { id: profile.id, database: name });
    if (connections.get(profile.id) !== c) return;
    d.tables = tables;
  } catch (e) {
    if (connections.get(profile.id) !== c) return;
    d.tables = [];
    d.error = String(e);
    // A stream that broke closes the connection: its tree closes and says why.
    if ((await dropClosed()).includes(profile.id)) {
      connections.set(profile.id, { ...emptyConnection(), expanded: true, error: d.error });
      draw();
      return;
    }
  }
  d.loading = false;
  draw();
}

async function readRecords(t: TableTab, page: number, typed?: string) {
  const { id, database, table } = t;
  const mine: RecordsState = { page, loading: true, error: null, data: t.records?.data ?? null };
  t.records = mine;
  t.edit = emptyEdit();
  draw();
  try {
    mine.data = await invoke("database_records", { id, database, table, page, estimate: mine.data?.estimate ?? null, ...(typed === undefined ? {} : { typed }) });
    mine.page = mine.data.page;
  } catch (e) {
    mine.data = null;
    mine.error = String(e);
    // A stream that broke closes the connection: its tree closes and says why.
    if (t.records === mine && (await dropClosed()).includes(id)) {
      connections.set(id, { ...emptyConnection(), expanded: true, error: mine.error });
      draw();
      return;
    }
  }
  mine.loading = false;
  draw();
}

async function readStructure(t: TableTab) {
  const { id, database, table } = t;
  const mine: StructureState = { loading: true, error: null, data: null };
  t.structure = mine;
  draw();
  try {
    mine.data = await invoke("database_structure", { id, database, table });
  } catch (e) {
    mine.error = String(e);
    // A stream that broke closes the connection: its tree closes and says why.
    if (t.structure === mine && (await dropClosed()).includes(id)) {
      connections.set(id, { ...emptyConnection(), expanded: true, error: mine.error });
      draw();
      return;
    }
  }
  mine.loading = false;
  draw();
}

// The result of an older run is dropped by a newer one: a run waits for the one before it.
async function runQuery(q: QueryTab) {
  if (q.loading) return;
  q.loading = true;
  q.error = null;
  q.outputOpen = true;
  draw();
  try {
    const sent = q.text;
    q.data = await invoke("database_sql", { id: q.id, database: q.database, sql: sent });
    q.ran = sent;
    q.tab = lastResultTab(q.data);
    if (!hasOutput(q.data)) q.outputOpen = false;
  } catch (e) {
    q.data = null;
    q.ran = null;
    q.tab = 0;
    q.error = String(e);
    q.outputOpen = false;
    // A stream that broke closes the connection: its tree closes and says why, and its tabs close.
    if (openTabs.includes(q) && (await dropClosed()).includes(q.id)) {
      connections.set(q.id, { ...emptyConnection(), expanded: true, error: q.error });
      draw();
      return;
    }
  }
  q.loading = false;
  draw();
}

// Rust runs the statement again, with the connection and database the tab has now, and writes every row (#1438). A stream that broke closes the connection as a run does.
async function exportQuery(q: QueryTab) {
  if (q.exporting || q.loading || q.ran === null) return;
  q.exporting = true;
  draw();
  try {
    await writeCsv(q.id, q.database, q.ran);
  } catch (e) {
    csvFailed(e);
    if (openTabs.includes(q) && (await dropClosed()).includes(q.id)) {
      connections.set(q.id, { ...emptyConnection(), expanded: true, error: String(e) });
      draw();
      return;
    }
  }
  q.exporting = false;
  draw();
}

function openQuery(id: string, database: string) {
  queries += 1;
  const q: QueryTab = { kind: "query", key: `query-${queries}`, id, database, text: "", loading: false, error: null, data: null, tab: 0, ran: null, exporting: false, outputOpen: false, height: null };
  openTabs.push(q);
  active = q;
  draw();
  focusSqlField();
}

function gathered(t: TableTab | null): number {
  const data = t?.records?.data;
  return t && data ? changesOf(data, t.edit).length : 0;
}

function leaving(go: () => void, affects: (t: TableTab) => boolean = () => true, under?: Element | null) {
  const t = activeTable();
  const n = gathered(t);
  if (t === null || n === 0 || !affects(t)) return go();
  const anchor = under ?? document.querySelector(`#database-work-tabs [data-key="open-${CSS.escape(t.key)}"]`) ?? $("database-work");
  confirmDiscardChanges(anchor, n, () => {
    t.edit = emptyEdit();
    go();
  });
}

export const databaseChanges = () => gathered(activeTable());

export function discardDatabaseChanges() {
  const t = activeTable();
  if (t) t.edit = emptyEdit();
  draw();
}

async function applyChanges() {
  const t = activeTable();
  const data = t?.records?.data;
  if (!t || !data || t.edit.applying) return;
  const changes = changesOf(data, t.edit);
  if (changes.length === 0) return;
  const { id, database, table } = t;
  const mine = t.edit;
  mine.applying = true;
  draw();
  try {
    await invoke("database_apply", { id, database, table, changes });
  } catch (e) {
    mine.applying = false;
    showFailure("database", e);
    // A stream that broke closes the connection: its tree closes and says why.
    if ((await dropClosed()).includes(id)) connections.set(id, { ...emptyConnection(), expanded: true, error: String(e) });
    draw();
    return;
  }
  // The tab was closed while the write was on its way: there is nothing to read again.
  if (openTabs.includes(t)) await readRecords(t, t.records?.page ?? 0);
}

const editActions: EditActions = {
  add: () => {
    const t = activeTable();
    if (!t) return;
    t.edit.added = [...t.edit.added, {}];
    draw();
    document.querySelector("#database-work .database-grid tbody tr.added:last-child")?.scrollIntoView({ block: "nearest" });
  },
  addedCell: (index, column, value) => {
    const t = activeTable();
    if (!t || t.edit.added[index] === undefined) return;
    const { [String(column)]: _, ...rest } = t.edit.added[index];
    t.edit.added[index] = value === undefined ? rest : { ...rest, [String(column)]: value };
    draw();
  },
  cell: (row, column, text) => {
    const t = activeTable();
    const data = t?.records?.data;
    if (!t || !data) return;
    const key = cellKey(row, column);
    if (text === originalText(data, row, column)) delete t.edit.cells[key];
    else t.edit.cells[key] = text;
    draw();
  },
  select: (row, add) => {
    const t = activeTable();
    if (!t) return;
    const { selected } = t.edit;
    if (!add) t.edit.selected = [row];
    else t.edit.selected = selected.includes(row) ? selected.filter((r) => r !== row) : [...selected, row];
    draw();
  },
  markDelete: () => {
    const t = activeTable();
    const data = t?.records?.data;
    if (!t || !data) return;
    const rows = markable(data, t.edit);
    const n = data.rows.length;
    t.edit.deleted = [...t.edit.deleted, ...rows.filter((row) => row < n)].sort((a, b) => a - b);
    t.edit.added = t.edit.added.filter((_, k) => !rows.includes(n + k));
    t.edit.selected = [];
    draw();
  },
  apply: () => void applyChanges(),
  revert: () => {
    const t = activeTable();
    if (!t) return;
    t.edit = emptyEdit();
    draw();
  },
};

const workActions: WorkActions = {
  edit: editActions,
  page: (page) => {
    const t = activeTable();
    if (t?.records && gathered(t) === 0) readRecords(t, page);
  },
  pageInput: (text) => {
    const t = activeTable();
    if (t?.records && gathered(t) === 0) readRecords(t, t.records.page, text);
  },
  tab: (id) => {
    const t = activeTable();
    if (t === null || id === t.tab) return;
    t.tab = id;
    if (id === "structure") void readStructure(t);
    else draw();
  },
  openTab: (key) => {
    const t = key === null ? null : openTabs.find((o) => o.key === key);
    if (t === undefined || t === active) return;
    leaving(() => {
      if (t === null) {
        if (active?.kind === "table") selected = { id: active.id, database: active.database, table: null };
      } else if (t.kind === "table") {
        selected = { id: t.id, database: t.database, table: t.table };
      }
      active = t;
      draw();
    });
  },
  closeOpenTab: (key) => {
    const t = openTabs.find((o) => o.key === key);
    leaving(
      () => {
        if (t) dropTabs((o) => o === t);
        draw();
      },
      (a) => a.key === key,
    );
  },
  addQuery: () =>
    leaving(() => {
      const target = queryTarget();
      if (target) openQuery(target.id, target.database);
    }),
  queryConnection: (id) => {
    const q = activeQuery();
    const database = connections.get(id)?.databases[0];
    if (!q || database === undefined || id === q.id) return;
    q.id = id;
    q.database = database;
    draw();
  },
  queryDatabase: (name) => {
    const q = activeQuery();
    if (!q || name === q.database) return;
    q.database = name;
    draw();
  },
  queryHeight: (px) => {
    const q = activeQuery();
    if (q) q.height = px;
  },
  sqlText: (text) => {
    const q = activeQuery();
    if (q) q.text = text;
  },
  runSql: () => {
    const q = activeQuery();
    if (q) void runQuery(q);
  },
  sqlCsv: () => {
    const q = activeQuery();
    if (q) void exportQuery(q);
  },
  sqlTab: (index) => {
    const q = activeQuery();
    if (!q || q.tab === index) return;
    q.tab = index;
    draw();
  },
  closeSqlOutput: () => {
    const q = activeQuery();
    if (!q) return;
    q.outputOpen = false;
    draw();
  },
  openTable: (table) => {
    const profile = profiles.find((p) => p.id === selected?.id);
    if (profile && selected?.database != null) actions.pressTable(profile, selected.database, table);
  },
};

const treeActions: SideActions = {
  pressConnection: (profile) => {
    selected = { id: profile.id, database: null, table: null };
    const c = connections.get(profile.id);
    if (closing.has(profile.id) || c?.loading) return draw();
    if (c?.expanded && c.error === null) {
      c.expanded = false;
      return draw();
    }
    openConnection(profile);
  },
  pressDatabase: (profile, name) => {
    selected = { id: profile.id, database: name, table: null };
    active = null;
    const c = connections.get(profile.id);
    if (!c) return draw();
    const d = databaseOf(c, name);
    if (d.loading) return draw();
    if (d.expanded && d.error === null) {
      d.expanded = false;
      return draw();
    }
    openDatabase(profile, c, name);
  },
  pressTable: (profile, database, table) => {
    selected = { id: profile.id, database, table };
    const key = tabKey(profile.id, database, table);
    let t = openTabs.find((o): o is TableTab => o.kind === "table" && o.key === key);
    if (!t) {
      t = { kind: "table", key, id: profile.id, database, table, tab: "records", records: null, edit: emptyEdit(), structure: null };
      openTabs.push(t);
    }
    t.tab = "records";
    t.structure = null;
    active = t;
    void readRecords(t, 0);
  },
  newQuery: (profile, database) => {
    selected = { id: profile.id, database, table: null };
    openQuery(profile.id, database);
  },
  // A query on the database stays: it holds the connection, not the tree.
  closeDatabase: (profile, database) => {
    const d = connections.get(profile.id)?.byName.get(database);
    if (d) d.expanded = false;
    dropTabs((t) => t.kind === "table" && t.id === profile.id && t.database === database);
    if (selected?.id === profile.id && selected.database === database) selected = { id: profile.id, database: null, table: null };
    draw();
  },
  edit: (profile) => openDatabaseForm(profile, saveAsking, test),
  disconnect: async (profile) => {
    connections.delete(profile.id);
    dropSchemas(profile.id);
    dropTabs((t) => t.id === profile.id);
    if (selected?.id === profile.id) selected = { id: profile.id, database: null, table: null };
    closing.add(profile.id);
    draw();
    try {
      await invoke("database_disconnect", { id: profile.id });
    } catch (e) {
      showFailure("database", e);
    }
    closing.delete(profile.id);
  },
  remove,
};

const actions: SideActions = {
  ...treeActions,
  pressConnection: (profile) => leaving(() => treeActions.pressConnection(profile)),
  pressDatabase: (profile, name) => leaving(() => treeActions.pressDatabase(profile, name)),
  pressTable: (profile, database, table) => leaving(() => treeActions.pressTable(profile, database, table)),
  newQuery: (profile, database) => leaving(() => treeActions.newQuery?.(profile, database)),
  closeDatabase: (profile, database) =>
    leaving(
      () => treeActions.closeDatabase(profile, database),
      (t) => t.id === profile.id && t.database === database,
    ),
  disconnect: (profile) =>
    leaving(
      () => void treeActions.disconnect(profile),
      (t) => t.id === profile.id,
    ),
};

function startWatch() {
  if (watcher !== null) return;
  watcher = window.setInterval(() => {
    if ($("database").hidden) {
      if (watcher !== null) clearInterval(watcher);
      watcher = null;
    } else if (!document.hidden) {
      void load(true);
    }
  }, periodMs("databaseProfiles", WATCH_MS));
}

// Whether the connection list is open: what the owner chose, held in memory only, so it is open again when the app starts (D-1).
let sideOpen = true;

function layoutSide() {
  $("database-side").hidden = !sideOpen;
  $("database-side-split").hidden = !sideOpen;
  $("database-header-toggle").hidden = sideOpen;
  drawListToggle($("database-side-toggle"), sideOpen);
  drawListToggle($("database-header-toggle"), sideOpen);
}

// The pressed button is hidden by it, so the focus goes on to the button that is shown now.
function toggleSide() {
  const focused = document.activeElement?.classList.contains("list-toggle") ?? false;
  sideOpen = !sideOpen;
  layoutSide();
  if (focused) $(sideOpen ? "database-side-toggle" : "database-header-toggle").focus({ preventScroll: true });
}

export function showDatabase() {
  show("database");
  draw();
  load();
  startWatch();
}

// The window of the database tab (A-57) draws the connections and the work pane with no screen to show.
export function showDatabaseFeature() {
  draw();
  load();
  startWatch();
}

export function initDatabase() {
  setCopy(copyText);
  setCsvReport({ saved: (text) => toast(text), failed: (e) => showFailure("database", e) });
  onSchemaFailed((id, error) => void schemaFailed(id, error));
  const add = $("database-add");
  add.innerHTML = PLUS_SVG;
  add.onclick = () => openDatabaseForm(null, save, test);
  const sideToggle = listToggle("接続一覧", toggleSide);
  sideToggle.id = "database-side-toggle";
  $("database-side-head").prepend(sideToggle);
  const headerToggle = listToggle("接続一覧", toggleSide);
  headerToggle.id = "database-header-toggle";
  $("database-header").prepend(headerToggle);
  layoutSide();
  initSplit($("database"), $("database-side-split"), { side: "left", min: 0.15, max: 0.4, initial: 0.2, property: "--side-w" });
  // The window of the database tab has no terminal pane.
  if (document.body.id !== "popout") initDatabaseTerminal();
  window.__TAURI__.event.listen<DatabaseScriptOutput>("database-script-output", ({ payload }) => {
    const c = connections.get(payload.id);
    if (c === undefined || !c.loading) return;
    c.output = payload.line;
    if (!showScriptOutput($("database-side-feed"), payload.id, payload.line)) draw();
  });
}
