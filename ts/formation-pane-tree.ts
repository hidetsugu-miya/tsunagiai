// The panes of the middle area of a formation (A-37), drawn in `#formation-panes` from a tree: a pane (its header with its tab strip, its terminal host and its decision page host), or a split of panes side by side or one above the other.
// While the list of projects is closed (A-23), `#formation-list-toggle` sits at the left end of the header of the pane at the left edge.
// Between two nodes of a split is a divider (`.orca-divider`), and each node is as large as its share of the split.
// This module only draws and takes the user's operations: a tab dragged by the pointer (an edge of a pane splits it, its tab strip or its middle joins its tabs), a divider dragged by the pointer (the two nodes beside it follow the pointer, and the release names the ratio), and the pane that was pressed. What an operation does to the layout is decided in Rust (`formation_panes`).
// The pane elements are kept from one drawing to the next while their pane stays, so a terminal or a decision page in a pane is not rebuilt when the tree changes elsewhere; the structure is built again only when the tree's shape changes.
import type { Direction } from "./bindings/Direction";
import type { Edge } from "./bindings/Edge";
import { tag } from "./dom.js";
import { MIN_SHARE } from "./orca-panes.js";

// How far from an edge of a pane's body a tab dropped there splits the pane (a share of the body's size), and how far the pointer goes before a press is a drag (px).
const EDGE_SHARE = 0.25;
const DRAG_PX = 5;
// The shares of a split are drawn as `flex-grow`, times this (so that rounding never leaves them under 1, which would leave room unused).
const GROW = 100;

export interface FormationPaneModel {
  id: string;
  key: string;
  tabs: () => HTMLElement[];
  focused: boolean;
  terminal: boolean;
  page: boolean;
}

export type FormationTreeModel = { kind: "pane"; pane: FormationPaneModel } | { kind: "split"; direction: Direction; children: FormationTreeModel[]; sizes: number[] };

export interface FormationTreeHandlers {
  focus: (pane: string) => void;
  move: (tab: string, pane: string, edge: Edge) => void;
  resize: (before: string, after: string, share: number) => void;
  menu: (anchor: Element, tab: string, pane: string) => void;
}

interface PaneEl {
  el: HTMLElement;
  head: HTMLElement;
  strip: HTMLElement;
  term: HTMLElement;
  page: HTMLElement;
  key: string | null;
  tabCount: number;
}

const paneEls = new Map<string, PaneEl>();
let handlers: FormationTreeHandlers;
let root: HTMLElement;
let listToggleEl: HTMLButtonElement | null = null;
// The shape last built, so that a drawing of the same shape only updates the panes.
let shape = "";
// The hint of where the tab dragged would go.
let hint: HTMLElement | null = null;
// Ends the drag of a divider that is going on, leaving the sizes as they are (null: none is dragged).
let stopResize: (() => void) | null = null;

const shapeOf = (tree: FormationTreeModel): unknown => (tree.kind === "pane" ? tree.pane.id : [tree.direction, tree.children.map(shapeOf)]);

function focusSelector(el: HTMLElement | null): string | undefined {
  if (!el) return undefined;
  if (el.id === "formation-tab-leader-main") return "#formation-tab-leader-main";
  for (const key of ["child", "page", "hide", "hidePage"]) {
    const value = el.dataset[key];
    if (value) return `[data-${key === "hidePage" ? "hide-page" : key}="${CSS.escape(value)}"]`;
  }
  return undefined;
}

function newPane(id: string): PaneEl {
  const el = tag("div", "formation-pane");
  el.dataset.pane = id;
  const head = tag("header", "formation-head");
  head.setAttribute("data-tauri-drag-region", "deep");
  const strip = tag("div", "formation-tabs");
  strip.setAttribute("role", "tablist");
  head.append(strip);
  const term = tag("div", "formation-term");
  term.hidden = true;
  const page = tag("div", "formation-page");
  page.hidden = true;
  el.append(head, term, page);
  // Pressing anywhere in a pane gives it the focus (capturing: the terminal and the tabs take the press themselves).
  el.addEventListener("pointerdown", () => handlers.focus(id), true);
  // Focus that moves into a pane by the keyboard gives it the focus too.
  el.addEventListener("focusin", () => handlers.focus(id));
  strip.addEventListener("pointerdown", (e) => startDrag(e, id));
  strip.addEventListener("contextmenu", (e) => {
    const tab = (e.target as Element).closest<HTMLElement>("[data-tab]");
    if (!tab) return;
    e.preventDefault();
    handlers.menu(tab, tab.dataset.tab!, id);
  });
  return { el, head, strip, term, page, key: null, tabCount: 0 };
}

function drawPane(p: PaneEl, m: FormationPaneModel, edge: boolean) {
  p.el.dataset.focused = String(m.focused);
  if (edge && listToggleEl && listToggleEl.parentElement !== p.head) p.head.prepend(listToggleEl);
  if (p.key !== m.key) {
    p.key = m.key;
    const focused = focusSelector(p.strip.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null);
    const tabs = m.tabs();
    p.tabCount = tabs.length;
    p.strip.replaceChildren(...tabs);
    if (focused) p.strip.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  }
  p.term.hidden = !m.terminal;
  p.page.hidden = !m.page;
}

function build(tree: FormationTreeModel): HTMLElement {
  if (tree.kind === "pane") return paneEls.get(tree.pane.id)!.el;
  const node = tag("div", "orca-split-node");
  node.dataset.direction = tree.direction;
  tree.children.forEach((child, i) => {
    if (i > 0) node.append(divider(tree.direction, leftEdge(tree.children[i - 1]).id, leftEdge(child).id));
    node.append(build(child));
  });
  return node;
}

function drawSizes(tree: FormationTreeModel, el: HTMLElement) {
  if (tree.kind === "pane") return;
  tree.children.forEach((child, i) => {
    const part = el.children[i * 2] as HTMLElement;
    part.style.flexGrow = String((tree.sizes[i] ?? 1 / tree.children.length) * GROW);
    drawSizes(child, part);
  });
}

function paneModels(tree: FormationTreeModel): FormationPaneModel[] {
  return tree.kind === "pane" ? [tree.pane] : tree.children.flatMap(paneModels);
}

function leftEdge(tree: FormationTreeModel): FormationPaneModel {
  return tree.kind === "pane" ? tree.pane : leftEdge(tree.children[0]);
}

export function drawFormationTree(tree: FormationTreeModel): { termHosts: Map<string, HTMLElement>; pageHosts: Map<string, HTMLElement> } {
  const models = paneModels(tree);
  const ids = new Set(models.map((m) => m.id));
  for (const id of [...paneEls.keys()]) if (!ids.has(id)) paneEls.delete(id);
  for (const m of models) if (!paneEls.has(m.id)) paneEls.set(m.id, newPane(m.id));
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
  const left = leftEdge(tree);
  for (const m of models) drawPane(paneEls.get(m.id)!, m, m === left);
  return {
    termHosts: new Map(models.map((m) => [m.id, paneEls.get(m.id)!.term])),
    pageHosts: new Map(models.map((m) => [m.id, paneEls.get(m.id)!.page])),
  };
}

export function setFormationListToggle(button: HTMLButtonElement) {
  listToggleEl = button;
}

// ---- dragging a tab ----

function dropAt(x: number, y: number, from: string): { pane: string; edge: Edge; rect: DOMRect } | null {
  for (const [id, p] of paneEls) {
    const box = p.el.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
    const bar = p.head.getBoundingClientRect();
    const body = new DOMRect(box.left, bar.bottom, box.width, Math.max(1, box.bottom - bar.bottom));
    let edge: Edge = "center";
    if (y >= bar.bottom) {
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
    }
    if (id === from && (edge === "center" || p.tabCount < 2)) return null;
    const half = (r: DOMRect): DOMRect =>
      edge === "left"
        ? new DOMRect(r.left, r.top, r.width / 2, r.height)
        : edge === "right"
          ? new DOMRect(r.left + r.width / 2, r.top, r.width / 2, r.height)
          : edge === "top"
            ? new DOMRect(r.left, r.top, r.width, r.height / 2)
            : new DOMRect(r.left, r.top + r.height / 2, r.width, r.height / 2);
    return { pane: id, edge, rect: edge === "center" ? box : half(body) };
  }
  return null;
}

function showHint(rect: DOMRect | null) {
  if (!rect) {
    hint?.remove();
    hint = null;
    return;
  }
  if (!hint) {
    hint = tag("div", "orca-drop");
    document.body.append(hint);
  }
  Object.assign(hint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
}

function startDrag(down: PointerEvent, from: string) {
  const wrap = (down.target as Element).closest<HTMLElement>("[data-tab]");
  if (down.button !== 0 || !wrap || (down.target as Element).closest(".formation-tab-close")) return;
  const tab = wrap.dataset.tab!;
  let dragging = false;
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", key);
    document.body.classList.remove("orca-dragging");
    showHint(null);
  };
  const move = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      dragging = true;
      document.body.classList.add("orca-dragging");
    }
    showHint(dropAt(e.clientX, e.clientY, from)?.rect ?? null);
  };
  const up = (e: PointerEvent) => {
    end();
    if (!dragging) return;
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const target = dropAt(e.clientX, e.clientY, from);
    if (target) handlers.move(tab, target.pane, target.edge);
  };
  const cancel = () => end();
  const key = (e: KeyboardEvent) => e.key === "Escape" && end();
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("keydown", key);
}

// ---- dragging a divider ----

function divider(direction: Direction, before: string, after: string): HTMLElement {
  const bar = tag("div", "orca-divider");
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

export function initFormationPaneTree(host: HTMLElement, on: FormationTreeHandlers) {
  root = host;
  handlers = on;
}
