// The pane elements are kept from one drawing to the next while their pane stays, so a terminal in a pane is not made again when the tree changes elsewhere; the structure is built again only when the tree's shape changes.
import type { Direction } from "./bindings/Direction";
import type { Edge } from "./bindings/Edge";
import type { PopoutPosition } from "./bindings/PopoutPosition";
import { tag } from "./dom.js";
import { PLUS_SVG, POPOUT_SVG } from "./icons.js";
import { MIN_SHARE } from "./orca-panes.js";

const EDGE_SHARE = 0.25;
const DRAG_PX = 5;
// Times this, so that rounding never leaves a share under 1, which would leave room unused.
const GROW = 100;

export interface PaneModel {
  id: string;
  key: string;
  tabs: () => HTMLElement[];
  title: string;
  focused: boolean;
  empty: string | null;
  terminal: boolean;
  editor: boolean;
  plusDisabled: boolean;
  sessionHandle?: string | null;
}
export type TreeModel = { kind: "pane"; pane: PaneModel } | { kind: "split"; direction: Direction; children: TreeModel[]; sizes: number[] };

export interface GroupBarDrop {
  rect: DOMRect;
  line?: boolean;
  run: () => void;
}

export interface TreeHandlers {
  plus: (anchor: Element, pane: string) => void;
  focus: (pane: string) => void;
  move: (tab: string, pane: string, edge: Edge) => void;
  reorder: (tab: string, pane: string, before: string | null) => void;
  dropToGroupBar?: (tab: string, x: number, y: number) => GroupBarDrop | null;
  canPopout?: (tab: string) => boolean;
  popoutAt?: (tab: string, at: PopoutPosition) => void;
  resize: (before: string, after: string, share: number) => void;
  menu: (anchor: Element, tab: string, pane: string) => void;
  drawSessionBar?: (bar: HTMLElement, handle: string | null) => void;
}

export interface PaneTreeInstance {
  drawTree: (tree: TreeModel) => Map<string, HTMLElement>;
  editorHostOf: (id: string) => HTMLElement | null;
  destroy: () => void;
}

interface PaneEl {
  el: HTMLElement;
  tabbar: HTMLElement;
  strip: HTMLElement;
  plus: HTMLButtonElement;
  tools: HTMLElement;
  title: HTMLElement;
  empty: HTMLElement;
  host: HTMLElement;
  editor: HTMLElement;
  sessionBar: HTMLElement;
  key: string | null;
  tabCount: number;
}

type DropTarget =
  | { kind: "move"; pane: string; edge: Edge; rect: DOMRect }
  | { kind: "reorder"; pane: string; before: string | null; rect: DOMRect; shiftEl: HTMLElement | null }
  | { kind: "group"; rect: DOMRect; line: boolean; run: () => void };

const shapeOf = (tree: TreeModel): unknown => (tree.kind === "pane" ? tree.pane.id : [tree.direction, tree.children.map(shapeOf)]);

function paneModels(tree: TreeModel): PaneModel[] {
  return tree.kind === "pane" ? [tree.pane] : tree.children.flatMap(paneModels);
}

function leftEdge(tree: TreeModel): PaneModel {
  return tree.kind === "pane" ? tree.pane : leftEdge(tree.children[0]);
}

export function createPaneTree(host: HTMLElement, handlers: TreeHandlers): PaneTreeInstance {
  const paneEls = new Map<string, PaneEl>();
  const root = host;
  let shape = "";
  let hint: HTMLElement | null = null;
  let ghost: HTMLElement | null = null;
  let shiftedTab: HTMLElement | null = null;
  let lastPoppedId: string | null = null;
  let stopResize: (() => void) | null = null;

  function clearShift() {
    if (shiftedTab !== null) {
      shiftedTab.classList.remove("shift-right");
      shiftedTab = null;
    }
  }

  function outsideWindow(e: PointerEvent) {
    return e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight;
  }

  function showGhost(title: string | null, e?: PointerEvent, allowPopout = false) {
    if (title === null || !e) {
      ghost?.remove();
      ghost = null;
      return;
    }
    if (!ghost) {
      ghost = tag("div", "orca-tab-ghost");
      ghost.append(tag("span", "orca-tab-ghost-icon"), tag("span", "orca-tab-ghost-title", title));
      document.body.append(ghost);
    }
    const out = allowPopout && outsideWindow(e);
    const icon = ghost.firstElementChild as HTMLElement;
    if (out && icon.innerHTML === "") icon.innerHTML = POPOUT_SVG;
    if (!out) icon.replaceChildren();
    ghost.dataset.out = String(out);
    const { width, height } = ghost.getBoundingClientRect();
    const left = Math.min(Math.max(e.clientX + 8, 0), Math.max(0, window.innerWidth - width));
    const top = Math.min(Math.max(e.clientY + 8, 0), Math.max(0, window.innerHeight - height));
    Object.assign(ghost.style, { left: `${left}px`, top: `${top}px` });
  }

  function showHint(rect: DOMRect | null, line = false) {
    if (!rect) {
      hint?.remove();
      hint = null;
      return;
    }
    if (!hint) {
      hint = tag("div", "orca-drop");
      document.body.append(hint);
    }
    hint.className = line ? "orca-drop orca-drop-line" : "orca-drop";
    Object.assign(hint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }

  function newPane(id: string): PaneEl {
    const el = tag("div", "orca-pane");
    el.dataset.pane = id;
    const tabbar = tag("div", "orca-tabbar");
    tabbar.setAttribute("data-tauri-drag-region", "");
    const strip = tag("div", "orca-tabs");
    strip.setAttribute("role", "tablist");
    strip.setAttribute("aria-label", "セッション");
    const plus = tag("button", "icon-btn orca-plus");
    plus.type = "button";
    plus.setAttribute("aria-label", "セッションを始める");
    plus.setAttribute("aria-haspopup", "menu");
    plus.innerHTML = PLUS_SVG;
    plus.onclick = () => handlers.plus(plus, id);
    tabbar.append(strip, plus);
    const tools = tag("div", "orca-pane-tools");
    const title = tag("span", "orca-pane-title");
    tools.append(title);
    const empty = tag("p", "orca-empty feed-empty");
    empty.hidden = true;
    const termHost = tag("div", "orca-term");
    termHost.hidden = true;
    const editor = tag("div", "orca-edit-host");
    editor.hidden = true;
    const sessionBar = tag("div", "orca-pane-sbar");
    sessionBar.hidden = true;
    el.append(tabbar, tools, empty, termHost, editor, sessionBar);
    // Pressing anywhere in a pane gives it the focus (capturing: the terminal and the tabs take the press themselves).
    el.addEventListener("pointerdown", () => handlers.focus(id), true);
    // Focus that moves into a pane by the keyboard gives it the focus too (the terminal that is shown takes the keyboard after a press, which is the same pane).
    el.addEventListener("focusin", () => handlers.focus(id));
    strip.addEventListener("pointerdown", (e) => startDrag(e, id));
    strip.addEventListener("contextmenu", (e) => {
      const tab = (e.target as Element).closest<HTMLElement>("[data-tab]");
      if (!tab) return;
      e.preventDefault();
      handlers.menu(tab, tab.dataset.tab!, id);
    });
    return { el, tabbar, strip, plus, tools, title, empty, host: termHost, editor, sessionBar, key: null, tabCount: 0 };
  }

  function drawPane(p: PaneEl, m: PaneModel) {
    p.el.dataset.focused = String(m.focused);
    if (p.key !== m.key) {
      p.key = m.key;
      const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-tab]")?.dataset.tab;
      const tabs = m.tabs();
      p.tabCount = tabs.length;
      p.strip.replaceChildren(...tabs);
      if (focused) p.strip.querySelector<HTMLElement>(`[data-tab="${CSS.escape(focused)}"] .orca-tab-btn`)?.focus({ preventScroll: true });
    }
    p.title.textContent = m.title;
    p.empty.hidden = m.empty === null;
    p.empty.textContent = m.empty ?? "";
    p.host.hidden = !m.terminal;
    p.editor.hidden = !m.editor;
    p.plus.disabled = m.plusDisabled;
    if (handlers.drawSessionBar) handlers.drawSessionBar(p.sessionBar, m.sessionHandle ?? null);
  }

  function build(tree: TreeModel): HTMLElement {
    if (tree.kind === "pane") return paneEls.get(tree.pane.id)!.el;
    const node = tag("div", "orca-split-node");
    node.dataset.direction = tree.direction;
    tree.children.forEach((child, i) => {
      if (i > 0) node.append(divider(tree.direction, leftEdge(tree.children[i - 1]).id, leftEdge(child).id));
      node.append(build(child));
    });
    return node;
  }

  function drawSizes(tree: TreeModel, el: HTMLElement) {
    if (tree.kind === "pane") return;
    tree.children.forEach((child, i) => {
      const part = el.children[i * 2] as HTMLElement;
      part.style.flexGrow = String((tree.sizes[i] ?? 1 / tree.children.length) * GROW);
      drawSizes(child, part);
    });
  }

  function samePaneReorder(p: PaneEl, x: number, tab: string): { before: string | null; rect: DOMRect; shiftEl: HTMLElement | null } | null {
    const items = [...p.strip.querySelectorAll<HTMLElement>("[data-tab]")];
    const fromIndex = items.findIndex((el) => el.dataset.tab === tab);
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
    const before = slot < items.length ? items[slot].dataset.tab! : null;
    const shiftEl = slot < items.length && items[slot].dataset.tab !== tab ? items[slot] : null;
    const ref = rects[Math.min(slot, rects.length - 1)];
    const lx = slot === 0 ? rects[0].left - 1 : slot === items.length ? rects[items.length - 1].right - 1 : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
    return { before, rect: new DOMRect(lx, ref.top + 3, 3, Math.max(8, ref.height - 6)), shiftEl };
  }

  function dropAt(x: number, y: number, from: string, tab: string): DropTarget | null {
    const groupDrop = handlers.dropToGroupBar?.(tab, x, y) ?? null;
    if (groupDrop !== null) return { kind: "group", rect: groupDrop.rect, line: groupDrop.line === true, run: groupDrop.run };
    for (const [id, p] of paneEls) {
      const box = p.el.getBoundingClientRect();
      if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
      const bar = p.tabbar.getBoundingClientRect();
      if (id === from && y < bar.bottom) {
        const reordered = samePaneReorder(p, x, tab);
        return reordered === null ? null : { kind: "reorder", pane: id, ...reordered };
      }
      const toolsBottom = p.tools.getBoundingClientRect().bottom;
      const body = new DOMRect(box.left, toolsBottom, box.width, Math.max(1, box.bottom - toolsBottom));
      let edge: Edge = "center";
      if (y >= toolsBottom) {
        const fx = (x - body.left) / body.width;
        const fy = (y - body.top) / body.height;
        const near: [Edge, number][] = [["left", fx], ["right", 1 - fx], ["top", fy], ["bottom", 1 - fy]];
        const [nearest, share] = near.reduce((a, b) => (b[1] < a[1] ? b : a));
        if (share < EDGE_SHARE) edge = nearest;
      }
      if (id === from && (edge === "center" || p.tabCount < 2)) return null;
      const half = (r: DOMRect): DOMRect =>
        edge === "left" ? new DOMRect(r.left, r.top, r.width / 2, r.height) : edge === "right" ? new DOMRect(r.left + r.width / 2, r.top, r.width / 2, r.height) : edge === "top" ? new DOMRect(r.left, r.top, r.width, r.height / 2) : new DOMRect(r.left, r.top + r.height / 2, r.width, r.height / 2);
      return { kind: "move", pane: id, edge, rect: edge === "center" ? box : half(body) };
    }
    return null;
  }

  function startDrag(down: PointerEvent, from: string) {
    const wrap = (down.target as Element).closest<HTMLElement>("[data-tab]");
    if (down.button !== 0 || !wrap || (down.target as Element).closest(".orca-tab-close")) return;
    const tab = wrap.dataset.tab!;
    let dragging = false;
    const end = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
      document.body.classList.remove("orca-dragging");
      wrap.classList.remove("dragging");
      clearShift();
      showHint(null);
      showGhost(null);
    };
    const move = (e: PointerEvent) => {
      // Not `end()` alone once dragging: macOS WebKit fills `buttons` from the hardware state when it converts the event, so a drag event queued before the release arrives with `buttons=0` just before the `pointerup`, and the drop would be lost (#2363). Not `isTrusted` here, so that E2E can drive it.
      if ((e.buttons & 1) === 0) {
        if (dragging) return release(e);
        if (e.isTrusted) return end();
      }
      if (!dragging) {
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
        dragging = true;
        document.body.classList.add("orca-dragging");
        wrap.classList.add("dragging");
      }
      const label = wrap.querySelector(".orca-tab-name, .orca-tab-proj, .orca-tab-title")?.textContent ?? "";
      const allowPopout = handlers.popoutAt !== undefined && (handlers.canPopout === undefined || handlers.canPopout(tab));
      showGhost(label, e, allowPopout);
      clearShift();
      if (outsideWindow(e)) {
        showHint(null);
        return;
      }
      const target = dropAt(e.clientX, e.clientY, from, tab);
      if (target?.kind === "reorder" && target.shiftEl) {
        shiftedTab = target.shiftEl;
        shiftedTab.classList.add("shift-right");
      }
      showHint(target?.rect ?? null, target?.kind === "reorder" || (target?.kind === "group" && target.line));
    };
    const release = (e: PointerEvent) => {
      end();
      if (!dragging) return;
      // The click that follows the release would select the tab.
      const swallow = (c: Event) => c.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (outsideWindow(e)) {
        const allowPopout = handlers.popoutAt !== undefined && (handlers.canPopout === undefined || handlers.canPopout(tab));
        if (allowPopout) handlers.popoutAt?.(tab, { x: e.screenX, y: e.screenY });
        return;
      }
      const target = dropAt(e.clientX, e.clientY, from, tab);
      if (!target) return;
      lastPoppedId = tab;
      if (target.kind === "move") handlers.move(tab, target.pane, target.edge);
      else if (target.kind === "reorder") handlers.reorder(tab, target.pane, target.before);
      else target.run();
    };
    const up = release;
    const cancel = () => end();
    const key = (e: KeyboardEvent) => e.key === "Escape" && end();
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
  }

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
    // Where in the divider it was pressed, so that the press alone moves nothing.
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

  return {
    drawTree(tree: TreeModel): Map<string, HTMLElement> {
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
      // A drawing in the middle of a drag leaves the sizes to the drag.
      if (stopResize === null) {
        const top = root.firstElementChild as HTMLElement;
        top.style.flexGrow = "";
        drawSizes(tree, top);
      }
      for (const m of models) drawPane(paneEls.get(m.id)!, m);
      if (lastPoppedId !== null) {
        const popped = root.querySelector<HTMLElement>(`.orca-tab[data-tab="${CSS.escape(lastPoppedId)}"]`);
        if (popped) {
          popped.classList.add("pop-in");
          popped.addEventListener("animationend", () => popped.classList.remove("pop-in"), { once: true });
          lastPoppedId = null;
        }
      }
      return new Map(models.map((m) => [m.id, paneEls.get(m.id)!.host]));
    },
    editorHostOf(id: string) {
      return paneEls.get(id)?.editor ?? null;
    },
    destroy() {
      stopResize?.();
      showHint(null);
      paneEls.clear();
      shape = "";
      root.replaceChildren();
    },
  };
}
