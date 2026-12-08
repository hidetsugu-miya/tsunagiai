// Not drawn in the tree: the error of a connection or of a database is a card (A-28, `setNotice`), one for each. A card closed with its × stays closed until the error is gone or the row is closed.
import type { DatabaseProfileView } from "./bindings/DatabaseProfileView";
import { tag } from "./dom.js";
import { setNotice } from "./error-card.js";
import { closeHint, toggleHint } from "./hint.js";
import { CHEVRON_SVG, CLOSE_SVG, CODE_SVG, DATABASE_SVG, DELETE_SVG, EDIT_SVG, INFO_SVG } from "./icons.js";
import { openMenu } from "./menu.js";
import { copyText } from "./view.js";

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

export interface SideState {
  connections: ConnectionNode[];
  selected: Selected | null;
}

export interface SideActions {
  pressConnection: (profile: DatabaseProfileView) => void;
  pressDatabase: (profile: DatabaseProfileView, database: string) => void;
  pressTable: (profile: DatabaseProfileView, database: string, table: string) => void;
  newQuery?: (profile: DatabaseProfileView, database: string) => void;
  closeDatabase: (profile: DatabaseProfileView, database: string) => void;
  edit?: (profile: DatabaseProfileView) => void;
  disconnect: (profile: DatabaseProfileView) => void;
  remove?: (profile: DatabaseProfileView, anchor: Element) => void;
}

const drawn = new WeakMap<HTMLElement, string>();

function row(key: string, depth: number, pressed: boolean, expanded: boolean | null, icon: string | null, name: string, onclick: () => void) {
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
  return button;
}

const STATE_LABELS = { connected: "接続済み", connecting: "接続しています", closed: "未接続" };
const STATE_TONES = { connected: "ok", connecting: "warn", closed: "off" };

const stateOf = (node: ConnectionNode) => (node.connected ? "connected" : node.loading ? "connecting" : "closed");

function dotNode(node: ConnectionNode) {
  const state = stateOf(node);
  const dot = tag("span", "database-dot");
  dot.dataset.state = state;
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", STATE_LABELS[state]);
  return dot;
}

const statusNode = (text: string, tone: string) => tag("span", `status ${tone}`, text);

// The password and the body of the script are never drawn: the view holds no password, and a script may hold a secret.
function infoPopup(node: ConnectionNode, edit: SideActions["edit"]) {
  const profile = node.profile;
  const state = stateOf(node);
  const pop = tag("div", "pop database-info");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", `${profile.name} の接続情報`);
  const head = tag("div", "database-info-head");
  head.append(tag("span", "database-info-name", profile.name), statusNode(STATE_LABELS[state], STATE_TONES[state]));
  const lines = profile.script.trim() === "" ? 0 : profile.script.replace(/\n+$/, "").split("\n").length;
  const rows: [string, string | Node][] = [
    ["ホスト", profile.dbHost],
    ["ポート", String(profile.dbPort)],
    ["ユーザー名", profile.username],
    ["パスワード", profile.passwordSaved ? statusNode("保存済み", "ok") : statusNode("未保存", "off")],
    ["事前スクリプト", lines > 0 ? `あり（${lines} 行）` : "なし"],
  ];
  const list = tag("dl", "database-info-list");
  for (const [term, value] of rows) {
    const dd = tag("dd");
    dd.append(value);
    list.append(tag("dt", "", term), dd);
  }
  const copy = tag("button", "text-btn", "コピー");
  copy.type = "button";
  copy.onclick = () => void copyText([`名前: ${profile.name}`, `ホスト: ${profile.dbHost}`, `ポート: ${profile.dbPort}`, `ユーザー名: ${profile.username}`].join("\n"), "接続情報をコピーしました");
  const actions = tag("div", "popup-actions");
  actions.append(copy);
  if (edit) {
    const editButton = tag("button", "text-btn", "編集");
    editButton.type = "button";
    editButton.onclick = () => {
      closeHint();
      edit(profile);
    };
    actions.append(editButton);
  }
  pop.append(head, list, actions);
  return { pop, copy };
}

function note(text: string, depth: number) {
  const line = tag("p", "database-note", text);
  line.style.setProperty("--depth", String(depth));
  line.setAttribute("role", "status");
  return line;
}

function databaseNodes(node: ConnectionNode, selected: Selected | null, actions: SideActions) {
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
      for (const table of db.tables) {
        out.push(row(`${id}/d/${db.name}/t/${table}`, 2, here && selected?.table === table, null, null, table, () => actions.pressTable(node.profile, db.name, table)));
      }
    }
    return out;
  });
}

function itemNode(node: ConnectionNode, selected: Selected | null, actions: SideActions) {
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
      {
        label: "接続情報",
        color: "",
        icon: INFO_SVG,
        current: false,
        pick: () => {
          const { pop, copy } = infoPopup(node, edit);
          toggleHint(name, pop);
          copy.focus();
        },
      },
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
    children.append(...databaseNodes(node, selected, actions));
    item.append(children);
  }
  return item;
}

// In place, not by drawing the box again: a script may write many lines in a second.
export function showScriptOutput(box: HTMLElement, id: string, line: string): boolean {
  const note = box.querySelector(`[data-key="${CSS.escape(id)}"]`)?.closest(".database-item")?.querySelector<HTMLElement>("[data-script-note]");
  if (!note) return false;
  note.textContent = line;
  return true;
}

const cards = new WeakMap<HTMLElement, Set<string>>();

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
  box.replaceChildren(...state.connections.map((c) => itemNode(c, state.selected, actions)));
  box.scrollTop = top;
  if (focused) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
