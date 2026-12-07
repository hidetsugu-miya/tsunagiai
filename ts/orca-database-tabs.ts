// A tab that is not shown keeps its box and what it read; a read that ends after its tab was closed is dropped.
import { attachSqlField, csvFailed, drawTableTab, dropBodyError, focusSqlField, hasOutput, lastResultTab, type RecordsState, type SqlState, type StructureState, type TabActions, writeCsv } from "./database-work.js";
import { dropSchemas } from "./database-schema.js";
import { tag } from "./dom.js";
import { invoke } from "./ipc.js";

export interface DatabaseTab {
  id: string;
  target: string | null;
  project: string;
  connection: string;
  name: string;
  database: string;
  table: string | null;
  tab: string;
  title: string;
  records: RecordsState | null;
  structure: StructureState | null;
  sql: SqlState;
  wantFocus: boolean;
  el: HTMLElement;
  actions: TabActions;
}

const tabs = new Map<string, DatabaseTab>();
let lastId = 0;
let lost: (connection: string, error: string) => void = () => {};

export function initDatabaseTabs(on: { lost: (connection: string, error: string) => void }) {
  lost = on.lost;
}

export interface DatabaseCondition {
  connection: string;
  name: string;
  database: string;
  table: string | null;
  tab: string;
  page: number;
  sql: string;
}

export const conditionOf = (t: DatabaseTab): DatabaseCondition => ({ connection: t.connection, name: t.name, database: t.database, table: t.table, tab: t.tab, page: t.records?.page ?? 0, sql: t.sql.text });

const draw = (t: DatabaseTab) => drawTableTab(t.el, { connection: t.connection, database: t.database, table: t.table, tab: t.tab, records: t.records, structure: t.structure, sql: t.sql }, t.actions);

async function readRecords(t: DatabaseTab, page: number, typed?: string) {
  const { connection: id, database, table } = t;
  if (table === null) return;
  const mine: RecordsState = { page, loading: true, error: null, data: t.records?.data ?? null };
  t.records = mine;
  draw(t);
  try {
    mine.data = await invoke("database_records", { id, database, table, page, estimate: mine.data?.estimate ?? null, ...(typed === undefined ? {} : { typed }) });
    mine.page = mine.data.page;
  } catch (e) {
    mine.data = null;
    mine.error = String(e);
    if (t.records === mine && tabs.has(t.id)) lost(id, mine.error);
  }
  mine.loading = false;
  draw(t);
}

async function readStructure(t: DatabaseTab) {
  const { connection: id, database, table } = t;
  if (table === null) return;
  const mine: StructureState = { loading: true, error: null, data: null };
  t.structure = mine;
  draw(t);
  try {
    mine.data = await invoke("database_structure", { id, database, table });
  } catch (e) {
    mine.error = String(e);
    if (t.structure === mine && tabs.has(t.id)) lost(id, mine.error);
  }
  mine.loading = false;
  draw(t);
}

// A run waits for the one before it.
async function runSql(t: DatabaseTab) {
  const mine = t.sql;
  if (mine.loading) return;
  mine.loading = true;
  mine.error = null;
  mine.outputOpen = true;
  draw(t);
  try {
    const sent = mine.text;
    mine.data = await invoke("database_sql", { id: t.connection, database: t.database, sql: sent });
    mine.ran = sent;
    mine.tab = lastResultTab(mine.data);
    if (!hasOutput(mine.data)) mine.outputOpen = false;
  } catch (e) {
    mine.data = null;
    mine.ran = null;
    mine.tab = 0;
    mine.error = String(e);
    mine.outputOpen = false;
    if (tabs.has(t.id)) lost(t.connection, mine.error);
  }
  mine.loading = false;
  draw(t);
}

// Rust runs the statement again and writes every row (#1438). A stream that broke is a lost connection as a run shows it.
async function exportCsv(t: DatabaseTab) {
  const mine = t.sql;
  if (mine.exporting || mine.loading || mine.ran === null) return;
  mine.exporting = true;
  draw(t);
  try {
    await writeCsv(t.connection, t.database, mine.ran);
  } catch (e) {
    csvFailed(e);
    if (tabs.has(t.id)) lost(t.connection, String(e));
  }
  mine.exporting = false;
  draw(t);
}

function create(target: string | null, project: string, profile: { id: string; name: string }, database: string, table: string | null): DatabaseTab {
  const id = `database:${++lastId}`;
  const el = tag("div", "orca-database-tab");
  el.dataset.databaseTab = id;
  const t: DatabaseTab = {
    id,
    target,
    project,
    connection: profile.id,
    name: profile.name,
    database,
    table,
    tab: table === null ? "sql" : "records",
    title: table === null ? `SQL · ${database} · ${profile.name}` : `${table} · ${profile.name}`,
    records: null,
    structure: null,
    sql: { text: "", loading: false, error: null, data: null, tab: 0, ran: null, exporting: false, outputOpen: false, height: null },
    wantFocus: false,
    el,
    actions: {
      page: (page) => {
        if (t.records) void readRecords(t, page);
      },
      pageInput: (text) => {
        if (t.records) void readRecords(t, t.records.page, text);
      },
      tab: (next) => {
        if (next === t.tab) return;
        t.tab = next;
        if (next === "structure") void readStructure(t);
        else draw(t);
      },
      sqlText: (text) => {
        t.sql.text = text;
      },
      runSql: () => void runSql(t),
      sqlCsv: () => void exportCsv(t),
      sqlTab: (index) => {
        if (t.sql.tab === index) return;
        t.sql.tab = index;
        draw(t);
      },
      closeSqlOutput: () => {
        t.sql.outputOpen = false;
        draw(t);
      },
      sqlHeight: (px) => {
        t.sql.height = px;
      },
    },
  };
  tabs.set(id, t);
  return t;
}

export function openTable(target: string | null, project: string, profile: { id: string; name: string }, database: string, table: string) {
  const held = [...tabs.values()].find((t) => t.target === target && t.project === project && t.connection === profile.id && t.database === database && t.table === table);
  const t = held ?? create(target, project, profile, database, table);
  t.tab = "records";
  t.structure = null;
  void readRecords(t, 0);
  return { tab: t, created: held === undefined };
}

export function openQuery(target: string | null, project: string, profile: { id: string; name: string }, database: string) {
  const t = create(target, project, profile, database, null);
  t.wantFocus = true;
  draw(t);
  return t;
}

// Nothing else is read, and no SQL is run.
export function restoreDatabaseTab(target: string | null, project: string, c: DatabaseCondition) {
  const t = create(target, project, { id: c.connection, name: c.name }, c.database, c.table);
  t.sql.text = c.sql;
  if (c.table === null) {
    draw(t);
    return t;
  }
  t.tab = c.tab;
  void readRecords(t, c.page);
  if (c.tab === "structure") void readStructure(t);
  return t;
}

export const databaseTabsOf = (target: string | null, project: string) => [...tabs.values()].filter((t) => t.target === target && t.project === project);

export function closeDatabaseTab(id: string) {
  const t = tabs.get(id);
  if (!t) return;
  dropBodyError(t.el);
  t.el.remove();
  tabs.delete(id);
}

export function closeConnectionTabs(connection: string) {
  dropSchemas(connection);
  const mine = [...tabs.values()].filter((t) => t.connection === connection);
  for (const t of mine) closeDatabaseTab(t.id);
  return mine.length > 0;
}

export function showDatabaseTabs(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, t] of tabs) if (!shown.has(id)) t.el.remove();
  for (const { id, host } of placements) {
    const t = tabs.get(id);
    if (!t || t.el.parentElement === host) continue;
    host.replaceChildren(t.el);
    attachSqlField(t.el);
    if (t.wantFocus) {
      t.wantFocus = false;
      focusSqlField(t.el);
    }
  }
}
