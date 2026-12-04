// The group pane tree of the Orca development screen (A-57, A-58): renders one or more `.orca-gpane` nodes in `#orca-gpanes`, split horizontally (`row`) or vertically (`column`) with draggable `.orca-gdivider` dividers.
// Each `.orca-gpane` has Row 1 (`.orca-gpane-bar`: group tab strip, `+`, split right/down buttons, and right-end Database/Jira/Todo tools) and a body holding that group pane's own `.orca-panes` work-pane tree host.
// Existing `.orca-gpane` elements are kept alive across redraws while their id stays so work-pane terminals and editors are never recreated unnecessarily.
import type { Direction } from "./bindings/Direction";
import type { Edge } from "./bindings/Edge";
import { $, tag } from "./dom.js";
import { CLOSE_SVG, COLUMNS_SVG, DATABASE_SVG, PLUS_SVG, POPOUT_SVG, ROWS_SVG, TICKET_SVG, TODO_SVG } from "./icons.js";
import type { FilesMode } from "./orca-files.js";
import { MIN_SHARE } from "./orca-panes.js";
import { closeGroupEdit, type GroupTab, syncGroupEdit } from "./orca-project-tabs.js";
import { statusIcon } from "./orca-status.js";

const EDGE_SHARE = 0.25;
const DRAG_PX = 5;
const GROW = 100;

export interface GroupPaneModel {
  id: string;
  tabs: GroupTab[];
  selected: string | null;
  focused: boolean;
  activeMode: FilesMode | null;
}

export type GroupTreeModel =
  | { kind: "pane"; pane: GroupPaneModel }
  | { kind: "split"; direction: Direction; children: GroupTreeModel[]; sizes: number[] };

export interface GroupTreeHandlers {
  select: (gpane: string, tab: GroupTab) => void;
  close: (gpane: string, tab: GroupTab) => void;
  plus: (gpane: string, anchor: Element) => void;
  edit: (tab: GroupTab, anchor: HTMLElement) => void;
  menu: (gpane: string, tab: GroupTab, anchor: HTMLElement) => void;
  split: (gpane: string, edge: "right" | "bottom") => void;
  popout: (gpane: string) => void;
  groupTool: (gpane: string, mode: FilesMode) => void;
  focus: (gpane: string) => void;
  move: (tab: string, pane: string, edge: Edge) => void;
  reorder: (pane: string, tab: string, before: string | null) => void;
  resize: (before: string, after: string, share: number) => void;
  onPaneRemoved?: (gpane: string) => void;
}

interface GroupPaneEl {
  el: HTMLElement;
  bar: HTMLElement;
  strip: HTMLElement;
  plus: HTMLButtonElement;
  splitRight: HTMLButtonElement;
  splitDown: HTMLButtonElement;
  popout: HTMLButtonElement;
  tools: HTMLElement;
  toolButtons: Map<FilesMode, HTMLButtonElement>;
  body: HTMLElement;
  work: HTMLElement;
  panesHost: HTMLElement;
  drawn: string;
  lastTabs: GroupTab[];
  lastSelectedId: string | null;
  tabCount: number;
}

const GROUP_TOOLS: [FilesMode, string, string, string][] = [
  ["database", "orca-group-tool-database", "データベース", DATABASE_SVG],
  ["jira", "orca-group-tool-jira", "Jira", TICKET_SVG],
  ["todo", "orca-group-tool-todo", "Todo", TODO_SVG],
];

const gpaneEls = new Map<string, GroupPaneEl>();
let root: HTMLElement;
let outerRow: HTMLElement;
let handlers: GroupTreeHandlers;
let shape = "";
let dropHint: HTMLElement | null = null;
let stopResize: (() => void) | null = null;

const shapeOf = (tree: GroupTreeModel): unknown =>
  tree.kind === "pane" ? tree.pane.id : [tree.direction, tree.children.map(shapeOf)];

function paneModels(tree: GroupTreeModel): GroupPaneModel[] {
  return tree.kind === "pane" ? [tree.pane] : tree.children.flatMap(paneModels);
}

function leftEdge(tree: GroupTreeModel): GroupPaneModel {
  return tree.kind === "pane" ? tree.pane : leftEdge(tree.children[0]);
}

function showDropHint(rect: DOMRect | null, line = false) {
  if (!rect) {
    dropHint?.remove();
    dropHint = null;
    return;
  }
  if (!dropHint) {
    dropHint = tag("div", "orca-drop");
    document.body.append(dropHint);
  }
  dropHint.className = line ? "orca-drop orca-drop-line" : "orca-drop";
  Object.assign(dropHint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
}

function updateTabNode(gpaneId: string, wrap: HTMLElement, t: GroupTab) {
  wrap.dataset.groupTab = t.id;
  if (t.groupName !== null) wrap.dataset.group = t.groupName;
  else delete wrap.dataset.group;
  if (t.color !== null) wrap.dataset.groupColor = t.color;
  else delete wrap.dataset.groupColor;
  if (t.groupName === null && t.projects.length === 1) wrap.dataset.project = t.projects[0].key;
  else delete wrap.dataset.project;

  const select = wrap.querySelector<HTMLButtonElement>(".orca-ptab-btn")!;
  select.setAttribute("aria-selected", String(t.selected));
  const title = t.projects.length === 1 && t.projects[0].environment !== null ? t.projects[0].environment : "";
  if (title !== "") select.title = title;
  else select.removeAttribute("title");
  select.replaceChildren(tag("span", "orca-ptab-dot"), statusIcon(t.status), tag("span", "orca-ptab-title", t.name));
  select.onclick = () => handlers.select(gpaneId, t);
  select.ondblclick = () => handlers.edit(t, wrap);
  select.oncontextmenu = (e) => {
    e.preventDefault();
    handlers.menu(gpaneId, t, wrap);
  };

  const close = wrap.querySelector<HTMLButtonElement>(".orca-ptab-close")!;
  close.setAttribute("aria-label", `${t.name}を閉じる`);
  close.onclick = () => handlers.close(gpaneId, t);
}

function tabNode(gpaneId: string, t: GroupTab): HTMLElement {
  const wrap = tag("div", "orca-ptab");
  wrap.setAttribute("role", "presentation");
  const select = tag("button", "orca-ptab-btn");
  select.type = "button";
  select.setAttribute("role", "tab");
  const close = tag("button", "icon-btn orca-ptab-close");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  wrap.append(select, close);
  updateTabNode(gpaneId, wrap, t);
  return wrap;
}

function newGroupPane(id: string): GroupPaneEl {
  const el = tag("div", "orca-gpane");
  el.dataset.gpane = id;
  const bar = tag("div", "orca-gpane-bar");
  bar.setAttribute("data-tauri-drag-region", "");
  const strip = tag("div", "orca-ptabs");
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "プロジェクト");
  const plus = tag("button", "icon-btn orca-pplus");
  plus.type = "button";
  plus.setAttribute("aria-label", "プロジェクトを開く");
  plus.setAttribute("aria-haspopup", "menu");
  plus.innerHTML = PLUS_SVG;
  plus.onclick = () => handlers.plus(id, plus);

  const splits = tag("div", "orca-gpane-splits");
  const splitRight = tag("button", "icon-btn orca-gpane-split");
  splitRight.type = "button";
  splitRight.dataset.edge = "right";
  splitRight.setAttribute("aria-label", "右に分割");
  splitRight.innerHTML = COLUMNS_SVG;
  splitRight.onclick = () => handlers.split(id, "right");

  const splitDown = tag("button", "icon-btn orca-gpane-split");
  splitDown.type = "button";
  splitDown.dataset.edge = "bottom";
  splitDown.setAttribute("aria-label", "下に分割");
  splitDown.innerHTML = ROWS_SVG;
  splitDown.onclick = () => handlers.split(id, "bottom");

  const popout = tag("button", "icon-btn orca-gpane-popout");
  popout.type = "button";
  popout.setAttribute("aria-label", "別ウィンドウで開く");
  popout.innerHTML = POPOUT_SVG;
  popout.onclick = () => handlers.popout(id);
  splits.append(splitRight, splitDown, popout);

  const tools = tag("div", "orca-group-tools");
  const toolButtons = new Map<FilesMode, HTMLButtonElement>();
  for (const [mode, _btnId, label, svg] of GROUP_TOOLS) {
    const button = tag("button", "icon-btn orca-group-tool");
    button.type = "button";
    button.dataset.mode = mode;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", "false");
    button.innerHTML = svg;
    button.onclick = () => handlers.groupTool(id, mode);
    tools.append(button);
    toolButtons.set(mode, button);
  }
  bar.append(strip, plus, splits, tools);

  const body = tag("div", "orca-gpane-body");
  const work = tag("div", "orca-work");
  const panesHost = tag("div", "orca-panes");
  work.append(panesHost);
  body.append(work);
  el.append(bar, body);

  const skipFocus = (e: Event) =>
    e.target instanceof Element && e.target.closest(".orca-group-tools, .orca-gpane-splits, .orca-ptab-close, .orca-pane-tools, #orca-files") !== null;
  el.addEventListener(
    "pointerdown",
    (e) => {
      if (!skipFocus(e)) handlers.focus(id);
    },
    true,
  );
  el.addEventListener("focusin", (e) => {
    if (!skipFocus(e)) handlers.focus(id);
  });
  strip.addEventListener("pointerdown", (e) => startTabDrag(e, id));

  return {
    el,
    bar,
    strip,
    plus,
    splitRight,
    splitDown,
    popout,
    tools,
    toolButtons,
    body,
    work,
    panesHost,
    drawn: "",
    lastTabs: [],
    lastSelectedId: null,
    tabCount: 0,
  };
}

function assignPrimaryIds(p: GroupPaneEl, primary: boolean, single: boolean) {
  if (primary) {
    p.bar.id = "orca-ptabbar";
    p.strip.id = "orca-ptabs";
    p.tools.id = "orca-group-tools";
    p.work.id = "orca-work";
    p.panesHost.id = "orca-panes";
    for (const [mode, btnId] of GROUP_TOOLS) p.toolButtons.get(mode)!.id = btnId;
  } else {
    if (p.bar.id === "orca-ptabbar") p.bar.removeAttribute("id");
    if (p.strip.id === "orca-ptabs") p.strip.removeAttribute("id");
    if (p.tools.id === "orca-group-tools") p.tools.removeAttribute("id");
    if (p.work.id === "orca-work") p.work.removeAttribute("id");
    if (p.panesHost.id === "orca-panes") p.panesHost.removeAttribute("id");
    for (const [mode, btnId] of GROUP_TOOLS) {
      const btn = p.toolButtons.get(mode)!;
      if (btn.id === btnId) btn.removeAttribute("id");
    }
  }
  if (primary && single) p.body.id = "orca-body";
  else if (p.body.id === "orca-body") p.body.removeAttribute("id");
}

function drawGroupPane(p: GroupPaneEl, m: GroupPaneModel, single: boolean) {
  p.el.dataset.focused = String(m.focused);
  const canSplit = m.tabs.length >= 2;
  p.splitRight.disabled = !canSplit;
  p.splitDown.disabled = !canSplit;
  p.popout.disabled = m.selected === null || m.tabs.length === 0;
  const active = m.focused || single;
  for (const [mode, button] of p.toolButtons) button.setAttribute("aria-pressed", String(active && m.activeMode === mode));

  const tabs = m.tabs.map((t) => ({ ...t, selected: t.id === m.selected }));
  p.tabCount = tabs.length;
  const next = JSON.stringify(tabs);
  if (next !== p.drawn) {
    const prev = p.lastTabs;
    p.lastTabs = tabs;
    p.drawn = next;
    const sameOrder =
      prev.length === tabs.length && prev.every((t, i) => t.id === tabs[i].id) && p.strip.children.length === tabs.length;
    if (sameOrder) {
      for (let i = 0; i < tabs.length; i++) updateTabNode(m.id, p.strip.children[i] as HTMLElement, tabs[i]);
    } else {
      const focusedTabId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.groupTab;
      const hadFocus = focusedTabId !== undefined && p.strip.contains(document.activeElement);
      p.strip.replaceChildren(...tabs.map((t) => tabNode(m.id, t)));
      if (hadFocus && focusedTabId !== undefined) {
        [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")]
          .find((el) => el.dataset.groupTab === focusedTabId)
          ?.querySelector<HTMLElement>(".orca-ptab-btn")
          ?.focus({ preventScroll: true });
      }
    }
    const selectedId = m.selected;
    if (selectedId !== p.lastSelectedId) {
      p.lastSelectedId = selectedId;
      if (selectedId !== null) {
        const selectedEl = p.strip.querySelector<HTMLElement>('[aria-selected="true"]');
        if (selectedEl) {
          const stripRect = p.strip.getBoundingClientRect();
          const elRect = selectedEl.getBoundingClientRect();
          if (stripRect.width > 0 && (elRect.left < stripRect.left || elRect.right > stripRect.right)) {
            selectedEl.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }
      }
    }
  }
}

function build(tree: GroupTreeModel): HTMLElement {
  if (tree.kind === "pane") return gpaneEls.get(tree.pane.id)!.el;
  const node = tag("div", "orca-gsplit-node");
  node.dataset.direction = tree.direction;
  tree.children.forEach((child, i) => {
    if (i > 0) node.append(divider(tree.direction, leftEdge(tree.children[i - 1]).id, leftEdge(child).id));
    node.append(build(child));
  });
  return node;
}

function drawSizes(tree: GroupTreeModel, el: HTMLElement) {
  if (tree.kind === "pane") return;
  tree.children.forEach((child, i) => {
    const part = el.children[i * 2] as HTMLElement;
    part.style.flexGrow = String((tree.sizes[i] ?? 1 / tree.children.length) * GROW);
    drawSizes(child, part);
  });
}

// Places `#orca-files-split` and `#orca-files` inside the sole group pane's `#orca-body` when unsplit (so `#orca-ptabbar` spans above `#orca-files` and `#orca-files-bar` aligns with `.orca-tabbar`), or beside `#orca-gpanes` in `#orca-gpanes-row` when split.
function placeFilesPane(single: boolean, soleBody: HTMLElement | null) {
  const split = $("orca-files-split");
  const files = $("orca-files");
  const target = single && soleBody !== null ? soleBody : outerRow;
  if (files.parentElement !== target) target.append(split, files);
}

// Draws the group pane tree and returns a map of group pane id -> `.orca-panes` work-pane host element.
export function drawGroupTree(tree: GroupTreeModel): Map<string, HTMLElement> {
  const models = paneModels(tree);
  const ids = new Set(models.map((m) => m.id));
  for (const id of [...gpaneEls.keys()]) {
    if (!ids.has(id)) {
      gpaneEls.delete(id);
      handlers.onPaneRemoved?.(id);
    }
  }
  for (const m of models) if (!gpaneEls.has(m.id)) gpaneEls.set(m.id, newGroupPane(m.id));
  const next = JSON.stringify(shapeOf(tree));
  if (next !== shape) {
    shape = next;
    stopResize?.();
    root.replaceChildren(build(tree));
    root.dataset.multi = String(models.length > 1);
  }
  if (stopResize === null) {
    const top = root.firstElementChild as HTMLElement;
    top.style.flexGrow = "";
    drawSizes(tree, top);
  }
  const single = models.length === 1;
  const primaryId = models.find((m) => m.focused)?.id ?? models[0]?.id ?? null;
  // Clear old primary IDs first so no duplicate IDs exist even briefly.
  for (const m of models) {
    if (m.id !== primaryId) assignPrimaryIds(gpaneEls.get(m.id)!, false, single);
  }
  if (primaryId !== null) assignPrimaryIds(gpaneEls.get(primaryId)!, true, single);
  placeFilesPane(single, single && primaryId !== null ? gpaneEls.get(primaryId)!.body : null);
  for (const m of models) drawGroupPane(gpaneEls.get(m.id)!, m, single);
  syncGroupEdit(root);
  return new Map(models.map((m) => [m.id, gpaneEls.get(m.id)!.panesHost]));
}

// Updates `aria-pressed` on every group pane's Database/Jira/Todo tool buttons.
export function syncGroupTools(activeMode: FilesMode | null) {
  const single = gpaneEls.size === 1;
  for (const p of gpaneEls.values()) {
    const active = p.el.dataset.focused === "true" || single;
    for (const [mode, button] of p.toolButtons) button.setAttribute("aria-pressed", String(active && activeMode === mode));
  }
}

// Returns all visible `.orca-gpane-bar` elements with their group pane id and tab strip (used by lower-row tab drag-to-group-bar).
export function groupBars(): { id: string; bar: HTMLElement; strip: HTMLElement }[] {
  return [...gpaneEls.entries()].map(([id, p]) => ({ id, bar: p.bar, strip: p.strip }));
}

// ---- dragging a group tab ----

type GroupDropTarget =
  | { kind: "reorder"; pane: string; before: string | null; rect: DOMRect }
  | { kind: "move"; pane: string; edge: Edge; rect: DOMRect };

function sameStripReorder(p: GroupPaneEl, x: number, fromId: string): { before: string | null; rect: DOMRect } | null {
  const items = [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")];
  const fromIndex = items.findIndex((el) => el.dataset.groupTab === fromId);
  if (items.length < 2 || fromIndex < 0) return null;
  const rects = items.map((el) => el.getBoundingClientRect());
  let slot = items.length;
  for (let i = 0; i < rects.length; i++) {
    if (x < rects[i].left + rects[i].width / 2) {
      slot = i;
      break;
    }
  }
  if (slot === fromIndex || slot === fromIndex + 1) return null;
  const before = slot < items.length ? items[slot].dataset.groupTab! : null;
  const ref = rects[Math.min(slot, rects.length - 1)];
  const lx =
    slot === 0
      ? rects[0].left - 1
      : slot === items.length
        ? rects[items.length - 1].right - 1
        : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
  return { before, rect: new DOMRect(lx, ref.top + 2, 2, Math.max(4, ref.height - 4)) };
}

function groupDropAt(x: number, y: number, fromPane: string, tabId: string): GroupDropTarget | null {
  for (const [id, p] of gpaneEls) {
    const box = p.el.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
    const bar = p.bar.getBoundingClientRect();
    if (y < bar.bottom) {
      if (id === fromPane) {
        const reordered = sameStripReorder(p, x, tabId);
        return reordered === null ? null : { kind: "reorder", pane: id, ...reordered };
      }
      return { kind: "move", pane: id, edge: "center", rect: box };
    }
    const body = new DOMRect(box.left, bar.bottom, box.width, Math.max(1, box.bottom - bar.bottom));
    let edge: Edge = "center";
    const fx = (x - body.left) / body.width;
    const fy = (y - body.top) / body.height;
    const near: [Edge, number][] = [
      ["left", fx],
      ["right", 1 - fx],
      ["top", fy],
      ["bottom", 1 - fy],
    ];
    const [nearest, share] = near.reduce((a, b) => (b[1] < a[1] ? b : a));
    if (share < EDGE_SHARE) edge = nearest;
    if (id === fromPane && (edge === "center" || p.tabCount < 2)) return null;
    const half = (r: DOMRect): DOMRect =>
      edge === "left"
        ? new DOMRect(r.left, r.top, r.width / 2, r.height)
        : edge === "right"
          ? new DOMRect(r.left + r.width / 2, r.top, r.width / 2, r.height)
          : edge === "top"
            ? new DOMRect(r.left, r.top, r.width, r.height / 2)
            : new DOMRect(r.left, r.top + r.height / 2, r.width, r.height / 2);
    return { kind: "move", pane: id, edge, rect: edge === "center" ? box : half(body) };
  }
  return null;
}

function startTabDrag(down: PointerEvent, fromPane: string) {
  const wrap = (down.target as Element).closest<HTMLElement>(".orca-ptab");
  if (down.button !== 0 || !wrap || (down.target as Element).closest(".orca-ptab-close")) return;
  const fromId = wrap.dataset.groupTab;
  if (!fromId) return;
  let dragging = false;
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", key);
    window.removeEventListener("blur", cancel);
    document.removeEventListener("click", onClick, true);
    document.body.classList.remove("orca-dragging");
    showDropHint(null);
  };
  const move = (e: PointerEvent) => {
    if (e.isTrusted && (e.buttons & 1) === 0) return end();
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      dragging = true;
      closeGroupEdit();
      document.body.classList.add("orca-dragging");
    }
    const target = groupDropAt(e.clientX, e.clientY, fromPane, fromId);
    showDropHint(target?.rect ?? null, target?.kind === "reorder");
  };
  const up = (e: PointerEvent) => {
    end();
    if (!dragging) return;
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const target = groupDropAt(e.clientX, e.clientY, fromPane, fromId);
    if (!target) return;
    if (target.kind === "reorder") handlers.reorder(target.pane, fromId, target.before);
    else handlers.move(fromId, target.pane, target.edge);
  };
  const cancel = () => end();
  const onClick = () => {
    if (!dragging) end();
  };
  const key = (e: KeyboardEvent) => e.key === "Escape" && end();
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("keydown", key);
  window.addEventListener("blur", cancel);
  document.addEventListener("click", onClick, true);
}

// ---- dragging a group pane divider ----

function divider(direction: Direction, before: string, after: string): HTMLElement {
  const bar = tag("div", "orca-gdivider");
  bar.setAttribute("role", "separator");
  bar.setAttribute("aria-orientation", direction === "row" ? "vertical" : "horizontal");
  bar.append(tag("span"));
  bar.onpointerdown = (down) => startResize(down, bar, direction, before, after);
  return bar;
}

function startResize(down: PointerEvent, bar: HTMLElement, direction: Direction, before: string, after: string) {
  const first = bar.previousElementSibling as HTMLElement | null;
  const second = bar.nextElementSibling as HTMLElement | null;
  if (down.button !== 0 || !first || !second) return;
  down.preventDefault();
  stopResize?.();
  const pointer = down.pointerId;
  const row = direction === "row";
  const at = (e: PointerEvent) => (row ? e.clientX : e.clientY);
  const a = first.getBoundingClientRect();
  const b = second.getBoundingClientRect();
  const start = row ? a.left : a.top;
  const size = row ? a.width : a.height;
  const room = size + (row ? b.width : b.height);
  const grab = at(down) - (start + size);
  const was = [first.style.flexGrow, second.style.flexGrow];
  const both = Number(was[0]) + Number(was[1]);
  const least = Math.min(MIN_SHARE * GROW, both / 2);
  let moved = false;
  let pending: number | null = null;
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (pending === null) return;
    const grow = Math.min(both - least, Math.max(least, pending * both));
    first.style.flexGrow = String(grow);
    second.style.flexGrow = String(both - grow);
    pending = null;
    moved = true;
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer || room <= 0) return;
    pending = (at(e) - grab - start) / room;
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    stopResize = null;
    delete root.dataset.resizing;
    delete bar.dataset.dragging;
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    flush();
    stop();
    if (moved) handlers.resize(before, after, Number(first.style.flexGrow) / both);
  };
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== pointer) return;
    stop();
    [first.style.flexGrow, second.style.flexGrow] = was;
  };
  stopResize = stop;
  root.dataset.resizing = direction;
  bar.dataset.dragging = "true";
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
}

export function initGroupTree(host: HTMLElement, row: HTMLElement, on: GroupTreeHandlers) {
  root = host;
  outerRow = row;
  handlers = on;
}
