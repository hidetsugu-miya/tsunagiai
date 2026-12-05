// Not drawn in the tree: the error of a connection or of a database is a card (A-28, `setNotice`), one for each. A card closed with its × stays closed until the error is gone or the row is closed.
import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import { tag } from "./dom.js";
import { setNotice } from "./error-card.js";
import { BOOKMARK_SVG, CHEVRON_SVG, CLOSE_SVG, CODE_SVG, DATABASE_SVG, DELETE_SVG, EDIT_SVG } from "./icons.js";
import { openMenu } from "./menu.js";

export interface DatabaseNode {
  name: string;
  expanded: boolean;
  loading: boolean;
  error: string | null;
  tables: string[];
}

export interface ConnectionNode {
  profile: DatabaseProfileView;
  expanded: boolean;
  connected: boolean;
  loading: boolean;
  output: string | null;
  error: string | null;
  databases: DatabaseNode[];
}

export interface Selected {
  id: string;
  database: string | null;
  table: string | null;
}

export interface FavoriteNode {
  profile: DatabaseProfileView;
  database: string;
  table: string;
}

export interface SideState {
  connections: ConnectionNode[];
  favorites?: FavoriteNode[];
  selected: Selected | null;
}

export interface SideActions {
  pressConnection: (profile: DatabaseProfileView) => void;
  pressDatabase: (profile: DatabaseProfileView, database: string) => void;
  pressTable: (profile: DatabaseProfileView, database: string, table: string) => void;
  newQuery?: (profile: DatabaseProfileView, database: string) => void;
  closeDatabase: (profile: DatabaseProfileView, database: string) => void;
  pressFavorite?: (profile: DatabaseProfileView, database: string, table: string) => void;
  favorite?: (profile: DatabaseProfileView, database: string, table: string, on: boolean) => void;
  edit?: (profile: DatabaseProfileView) => void;
  disconnect: (profile: DatabaseProfileView) => void;
  remove?: (profile: DatabaseProfileView, anchor: Element) => void;
}

const drawn = new WeakMap<HTMLElement, string>();

function star(decorative: boolean) {
  const mark = tag("span", "database-star", "★");
  if (decorative) mark.setAttribute("aria-hidden", "true");
  else {
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", "お気に入り");
  }
  return mark;
}

const favoriteId = (id: string, database: string, table: string) => JSON.stringify([id, database, table]);

function row(key: string, depth: number, pressed: boolean, expanded: boolean | null, icon: string | null, name: string, onclick: () => void, starred = false) {
  const button = tag("button", "database-btn");
  button.type = "button";
  button.dataset.key = key;
  button.style.setProperty("--depth", String(depth));
  button.setAttribute("aria-pressed", String(pressed));
  if (expanded !== null) button.setAttribute("aria-expanded", String(expanded));
  button.onclick = onclick;
  const mark = tag("span", "database-mark");
  if (expanded !== null) mark.innerHTML = CHEVRON_SVG;
  const ic = tag("span", "database-ic");
  if (icon) ic.innerHTML = icon;
  button.append(mark, ic, tag("span", "database-name", name));
  if (starred) button.append(star(false));
  return button;
}

function dotNode(node: ConnectionNode) {
  const state = node.connected ? "connected" : node.loading ? "connecting" : "closed";
  const dot = tag("span", "database-dot");
  dot.dataset.state = state;
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", { connected: "接続済み", connecting: "接続しています", closed: "未接続" }[state]);
  return dot;
}

function note(text: string, depth: number) {
  const line = tag("p", "database-note", text);
  line.style.setProperty("--depth", String(depth));
  line.setAttribute("role", "status");
  return line;
}

function databaseNodes(node: ConnectionNode, selected: Selected | null, favorites: Set<string> | null, actions: SideActions) {
  const id = node.profile.id;
  return node.databases.flatMap((db) => {
    const here = selected?.id === id && selected.database === db.name;
    const button = row(`${id}/d/${db.name}`, 1, here && selected?.table === null, db.expanded, null, db.name, () => actions.pressDatabase(node.profile, db.name));
    const name = button.querySelector(".database-name")!;
    const { newQuery } = actions;
    button.oncontextmenu = (e) => {
      e.preventDefault();
      openMenu(
        name,
        [
          ...(newQuery ? [{ label: "新規クエリ", color: "", icon: CODE_SVG, current: false, pick: () => newQuery(node.profile, db.name) }] : []),
          { label: "データベースを閉じる", color: "", icon: CLOSE_SVG, current: false, pick: () => actions.closeDatabase(node.profile, db.name) },
        ],
        { at: { x: e.clientX, y: e.clientY } },
      );
    };
    const out: Node[] = [button];
    if (db.expanded) {
      if (db.loading) out.push(note("読み込み中…", 2));
      const { favorite } = actions;
      for (const table of db.tables) {
        const on = favorites?.has(favoriteId(id, db.name, table)) ?? false;
        const button = row(`${id}/d/${db.name}/t/${table}`, 2, here && selected?.table === table, null, null, table, () => actions.pressTable(node.profile, db.name, table), on);
        if (favorite && favorites) {
          const name = button.querySelector(".database-name")!;
          button.oncontextmenu = (e) => {
            e.preventDefault();
            openMenu(name, [on ? { label: "お気に入りから外す", color: "", icon: CLOSE_SVG, current: false, pick: () => favorite(node.profile, db.name, table, false) } : { label: "お気に入りに追加", color: "", icon: BOOKMARK_SVG, current: false, pick: () => favorite(node.profile, db.name, table, true) }], { at: { x: e.clientX, y: e.clientY } });
          };
        }
        out.push(button);
      }
    }
    return out;
  });
}

function itemNode(node: ConnectionNode, selected: Selected | null, favorites: Set<string> | null, actions: SideActions) {
  const profile = node.profile;
  const item = tag("div", "database-item");
  const button = row(profile.id, 0, selected?.id === profile.id && selected.database === null, node.expanded, DATABASE_SVG, profile.name, () => actions.pressConnection(profile));
  button.append(dotNode(node));
  // Anchored on the name, not on the button: the button carries the aria-expanded of its tree.
  const name = button.querySelector(".database-name")!;
  const { edit, remove } = actions;
  button.oncontextmenu = (e) => {
    e.preventDefault();
    const items = [
      ...(edit ? [{ label: "編集", color: "", icon: EDIT_SVG, current: false, pick: () => edit(profile) }] : []),
      ...(node.connected || node.loading ? [{ label: "切断", color: "", icon: CLOSE_SVG, current: false, pick: () => actions.disconnect(profile) }] : []),
      ...(remove ? [{ label: "削除", color: "", icon: DELETE_SVG, current: false, danger: true, pick: () => remove(profile, name) }] : []),
    ];
    if (items.length > 0) openMenu(name, items, { at: { x: e.clientX, y: e.clientY } });
  };
  item.append(button);
  if (node.expanded) {
    const children = tag("div", "database-children");
    if (node.loading) {
      const line = note(node.output ?? (node.connected ? "読み込み中…" : "接続中…"), 1);
      line.dataset.scriptNote = "";
      children.append(line);
    }
    children.append(...databaseNodes(node, selected, favorites, actions));
    item.append(children);
  }
  return item;
}

function favoriteSection(state: SideState, actions: SideActions): Node[] {
  const list = state.favorites ?? [];
  if (list.length === 0) return [];
  const { pressFavorite, favorite } = actions;
  const section = tag("div", "database-favorites");
  section.setAttribute("role", "group");
  section.setAttribute("aria-label", "お気に入り");
  section.append(tag("p", "database-head", "お気に入り"));
  for (const f of list) {
    const button = tag("button", "database-btn database-fav");
    button.type = "button";
    button.dataset.key = `fav/${f.profile.id}/d/${f.database}/t/${f.table}`;
    button.setAttribute("aria-pressed", String(state.selected?.id === f.profile.id && state.selected.database === f.database && state.selected.table === f.table));
    button.onclick = () => pressFavorite?.(f.profile, f.database, f.table);
    const name = tag("span", "database-name", f.table);
    button.append(star(true), name, tag("span", "database-sub", `${f.database} · ${f.profile.name}`));
    if (favorite) {
      button.oncontextmenu = (e) => {
        e.preventDefault();
        openMenu(name, [{ label: "お気に入りから外す", color: "", icon: CLOSE_SVG, current: false, pick: () => favorite(f.profile, f.database, f.table, false) }], { at: { x: e.clientX, y: e.clientY } });
      };
    }
    section.append(button);
  }
  section.append(tag("div", "database-sep"));
  return [section];
}

// In place, not by drawing the box again: a script may write many lines in a second.
export function showScriptOutput(box: HTMLElement, id: string, line: string): boolean {
  const note = box.querySelector(`[data-key="${CSS.escape(id)}"]`)?.closest(".database-item")?.querySelector<HTMLElement>("[data-script-note]");
  if (!note) return false;
  note.textContent = line;
  return true;
}

const cards = new WeakMap<HTMLElement, Set<string>>();

// The key holds the box, because the database screen and the Orca file pane each have a tree.
function drawErrors(box: HTMLElement, state: SideState) {
  const errors = new Map<string, string>();
  for (const c of state.connections) {
    if (!c.expanded) continue;
    if (c.error !== null) errors.set(c.profile.id, c.error);
    for (const d of c.databases) if (d.expanded && d.error !== null) errors.set(`${c.profile.id}/${d.name}`, d.error);
  }
  const noticeKey = (key: string) => `database-side:${box.id}/${key}`;
  for (const key of cards.get(box) ?? []) if (!errors.has(key)) setNotice(noticeKey(key), null);
  for (const [key, text] of errors) setNotice(noticeKey(key), { text });
  cards.set(box, new Set(errors.keys()));
}

export function drawDatabaseSide(box: HTMLElement, state: SideState, actions: SideActions) {
  const key = JSON.stringify(state);
  if (key === drawn.get(box)) return;
  drawn.set(box, key);
  drawErrors(box, state);
  const top = box.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
  const favorites = state.favorites === undefined ? null : new Set(state.favorites.map((f) => favoriteId(f.profile.id, f.database, f.table)));
  box.replaceChildren(...favoriteSection(state, actions), ...state.connections.map((c) => itemNode(c, state.selected, favorites, actions)));
  box.scrollTop = top;
  if (focused) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
