import { $, tag } from "./dom.js";
import { CALENDAR_SVG, DATABASE_SVG, INBOX_SVG, PLUS_SVG, POPOUT_SVG, SLACK_SVG, TASK_SVG, TICKET_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { drawListToggle, listToggle } from "./list-toggle.js";
import type { PopoutPosition } from "./bindings/PopoutPosition";
import { closeGroupEdit, type FeatureTabKind, type GroupTab, isPopoutFeature, syncGroupEdit } from "./orca-project-tabs.js";
import type { FilesMode } from "./orca-files.js";
import { onRailLayoutChange, type RailZone, railLayoutKey, renderAuxRail } from "./orca-rail.js";
import { statusIcon } from "./orca-status.js";
import { closableTab } from "./tab.js";

const DRAG_PX = 5;
const SPLIT_EDGE_SHARE = 0.5;
const MIN_SPLIT = 0.25;
const MAX_SPLIT = 0.75;

const FEATURE_ICONS: Record<FeatureTabKind, string> = {
  mail: INBOX_SVG,
  calendar: CALENDAR_SVG,
  todo: TASK_SVG,
  slack: SLACK_SVG,
  database: DATABASE_SVG,
  jira: TICKET_SVG,
};

export type GroupPaneId = "p1" | "p2";

export interface GroupPaneSlice {
  id: GroupPaneId;
  tabs: GroupTab[];
  selected: string | null;
  focused: boolean;
}

export interface GroupPaneModel {
  panes: GroupPaneSlice[];
  listOpen: boolean;
}

export interface GroupTreeHandlers {
  select: (tab: GroupTab, paneId: GroupPaneId) => void;
  close: (tab: GroupTab, paneId: GroupPaneId) => void;
  focusPane: (paneId: GroupPaneId) => void;
  plus: (anchor: Element, paneId: GroupPaneId) => void;
  list: () => void;
  edit: (tab: GroupTab, anchor: HTMLElement) => void;
  menu: (tab: GroupTab, anchor: HTMLElement, paneId: GroupPaneId) => void;
  reorder: (tab: string, paneId: GroupPaneId, before: string | null) => void;
  splitRight: (tab: string) => void;
  popoutAt: (tab: string, at: PopoutPosition) => void;
}

export interface GroupPaneHandle {
  id: GroupPaneId;
  panesHost: HTMLElement;
  body: HTMLElement;
  work: HTMLElement;
}

interface GroupPaneEl {
  id: GroupPaneId;
  el: HTMLElement;
  bar: HTMLElement;
  list: HTMLButtonElement | null;
  strip: HTMLElement;
  body: HTMLElement;
  work: HTMLElement;
  panesHost: HTMLElement;
  auxRail: HTMLElement;
  drawn: string;
  lastTabs: GroupTab[];
  lastSelectedId: string | null;
}

let primary: GroupPaneEl;
let secondary: GroupPaneEl | null = null;
let divider: HTMLElement | null = null;
let splitRatio = 0.5;
let root: HTMLElement;
let handlers: GroupTreeHandlers;
let dropHint: HTMLElement | null = null;
let ghost: HTMLElement | null = null;
let shiftedTab: HTMLElement | null = null;
let lastPoppedId: string | null = null;

function activePanes(): GroupPaneEl[] {
  return secondary !== null ? [primary, secondary] : [primary];
}

function clearShiftHint() {
  if (shiftedTab !== null) {
    shiftedTab.classList.remove("shift-right");
    shiftedTab = null;
  }
}

function showDropHint(rect: DOMRect | null, kind: "line" | "split" | "box" = "box") {
  if (!rect) {
    dropHint?.remove();
    dropHint = null;
    return;
  }
  if (!dropHint) {
    dropHint = tag("div", "orca-drop");
    document.body.append(dropHint);
  }
  dropHint.className = kind === "line" ? "orca-drop orca-drop-line" : kind === "split" ? "orca-drop orca-drop-split" : "orca-drop";
  Object.assign(dropHint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
}

// Not `window.screenX` against `screenX`: an event with no screen position would count as outside, and the viewport is what the pointer leaves.
function outsideWindow(e: PointerEvent) {
  return e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight;
}

// An element cannot draw outside the window, so the shadow of the dragged tab stays at the nearest edge and shows the mark of a window of its own while the pointer is out.
function showGhost(title: string | null, e?: PointerEvent, allowPopout = true) {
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

function updateTabNode(wrap: HTMLElement, t: GroupTab, paneId: GroupPaneId) {
  wrap.dataset.groupTab = t.id;
  if (t.feature !== undefined) wrap.dataset.feature = t.feature;
  else delete wrap.dataset.feature;
  if (t.groupName !== null) wrap.dataset.group = t.groupName;
  else delete wrap.dataset.group;
  if (t.color !== null) wrap.dataset.groupColor = t.color;
  else delete wrap.dataset.groupColor;
  if (t.feature === undefined && t.groupName === null && t.projects.length === 1) wrap.dataset.project = t.projects[0].key;
  else delete wrap.dataset.project;

  const select = wrap.querySelector<HTMLButtonElement>(".orca-ptab-btn")!;
  select.setAttribute("aria-selected", String(t.selected));
  const title = t.feature === undefined && t.projects.length === 1 && t.projects[0].environment !== null ? t.projects[0].environment : "";
  if (title !== "") select.title = title;
  else select.removeAttribute("title");
  if (t.feature !== undefined) {
    const ic = tag("span", "orca-ptab-ic");
    ic.dataset.feature = t.feature;
    ic.innerHTML = FEATURE_ICONS[t.feature];
    select.replaceChildren(ic, tag("span", "orca-ptab-title", t.name));
    select.ondblclick = null;
  } else {
    select.replaceChildren(tag("span", "orca-ptab-dot"), statusIcon(t.status), tag("span", "orca-ptab-title", t.name));
    select.ondblclick = () => handlers.edit(t, wrap);
  }
  select.onclick = () => handlers.select(t, paneId);
  select.oncontextmenu = (e) => {
    e.preventDefault();
    handlers.menu(t, wrap, paneId);
  };

  const close = wrap.querySelector<HTMLButtonElement>(".orca-ptab-close")!;
  close.setAttribute("aria-label", `${t.name}を閉じる`);
  close.onclick = () => handlers.close(t, paneId);
}

const GROUP_TAB_CLASSES = {
  wrap: "orca-ptab",
  button: "orca-ptab-btn",
  close: "orca-ptab-close",
};

function tabNode(t: GroupTab, paneId: GroupPaneId): HTMLElement {
  const { wrap } = closableTab({
    classes: GROUP_TAB_CLASSES,
    title: t.name,
    selected: t.selected,
    onSelect: () => handlers.select(t, paneId),
    onClose: () => handlers.close(t, paneId),
  });
  updateTabNode(wrap, t, paneId);
  return wrap;
}

function newGroupPane(id: GroupPaneId): GroupPaneEl {
  const isPrimary = id === "p1";
  const el = tag("div", "orca-gpane");
  el.dataset.gpane = id;
  el.addEventListener(
    "pointerdown",
    (e) => {
      if ((e.target as Element | null)?.closest(".orca-rail-aux .orca-rail-btn")) return;
      handlers.focusPane(id);
    },
    true,
  );
  el.addEventListener("focusin", (e) => {
    if ((e.target as Element | null)?.closest(".orca-rail-aux .orca-rail-btn")) return;
    handlers.focusPane(id);
  });

  const bar = tag("div", "orca-gpane-bar");
  if (isPrimary) bar.id = "orca-ptabbar";
  bar.setAttribute("data-tauri-drag-region", "");

  let list: HTMLButtonElement | null = null;
  if (isPrimary) {
    list = listToggle("プロジェクト一覧", () => handlers.list());
    list.id = "orca-ptab-list-toggle";
  }

  const strip = tag("div", "orca-ptabs");
  if (isPrimary) strip.id = "orca-ptabs";
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "プロジェクト");

  const plus = tag("button", "icon-btn orca-pplus");
  plus.type = "button";
  plus.setAttribute("aria-label", "プロジェクトを開く");
  plus.setAttribute("aria-haspopup", "menu");
  plus.innerHTML = PLUS_SVG;
  plus.onclick = () => handlers.plus(plus, id);

  if (list) bar.append(list, strip, plus);
  else bar.append(strip, plus);

  const body = tag("div", "orca-gpane-body");
  if (isPrimary) body.id = "orca-body";
  const work = tag("div", "orca-work");
  if (isPrimary) work.id = "orca-work";
  const panesHost = tag("div", "orca-panes");
  if (isPrimary) panesHost.id = "orca-panes";
  work.append(panesHost);
  const auxRail = tag("aside", "orca-rail orca-rail-aux");
  auxRail.setAttribute("aria-label", "ツール");
  auxRail.hidden = true;
  body.append(work, auxRail);
  el.append(bar, body);

  strip.addEventListener("pointerdown", (e) => startTabDrag(e, id));

  return { id, el, bar, list, strip, body, work, panesHost, auxRail, drawn: "", lastTabs: [], lastSelectedId: null };
}

function applySplitRatio() {
  if (secondary === null) {
    primary.el.style.flex = "1 1 0";
    return;
  }
  primary.el.style.flex = `${Math.round(splitRatio * 1000)} 1 0`;
  secondary.el.style.flex = `${Math.round((1 - splitRatio) * 1000)} 1 0`;
}

function makeDivider(): HTMLElement {
  const el = tag("div", "orca-gdivider");
  el.setAttribute("role", "separator");
  el.setAttribute("aria-orientation", "vertical");
  el.setAttribute("aria-label", "グループ欄の幅");
  el.setAttribute("aria-valuemin", String(Math.round(MIN_SPLIT * 100)));
  el.setAttribute("aria-valuemax", String(Math.round(MAX_SPLIT * 100)));
  el.setAttribute("aria-valuenow", String(Math.round(splitRatio * 100)));
  el.tabIndex = 0;
  const setRatio = (next: number) => {
    splitRatio = Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, next));
    el.setAttribute("aria-valuenow", String(Math.round(splitRatio * 100)));
    applySplitRatio();
  };
  el.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setRatio(splitRatio - 0.02);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setRatio(splitRatio + 0.02);
    }
  });
  el.addEventListener("pointerdown", (down) => {
    if (down.button !== 0 || secondary === null) return;
    down.preventDefault();
    const box = root.getBoundingClientRect();
    if (box.width <= 0) return;
    const pid = down.pointerId;
    el.setPointerCapture(pid);
    document.body.classList.add("orca-dragging");
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      setRatio((e.clientX - box.left) / box.width);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pid) return;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      document.body.classList.remove("orca-dragging");
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  });
  return el;
}

function syncPaneCount(needTwo: boolean) {
  if (needTwo && secondary === null) {
    secondary = newGroupPane("p2");
    divider = makeDivider();
    root.append(divider, secondary.el);
    applySplitRatio();
  } else if (!needTwo && secondary !== null) {
    // Rescue shared DOM nodes (files pane, rail, mounted feature screens) before detaching p2 so they stay reachable by id.
    for (const child of [...secondary.body.children]) {
      if (child !== secondary.work && child !== secondary.auxRail) primary.body.append(child);
    }
    secondary.el.remove();
    divider?.remove();
    secondary = null;
    divider = null;
    applySplitRatio();
  }
}

function drawGroupPane(p: GroupPaneEl, slice: GroupPaneSlice, listOpen: boolean) {
  if (p.list) {
    p.list.hidden = listOpen;
    drawListToggle(p.list, listOpen);
  }
  p.el.classList.toggle("focused", slice.focused);
  const tabs = slice.tabs.map((t) => ({ ...t, selected: t.id === slice.selected }));
  const next = JSON.stringify(tabs);
  if (next !== p.drawn) {
    const prev = p.lastTabs;
    p.lastTabs = tabs;
    p.drawn = next;
    const sameOrder =
      prev.length === tabs.length && prev.every((t, i) => t.id === tabs[i].id) && p.strip.children.length === tabs.length;
    if (sameOrder) {
      for (let i = 0; i < tabs.length; i++) updateTabNode(p.strip.children[i] as HTMLElement, tabs[i], p.id);
    } else {
      const focusedTabId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.groupTab;
      const hadFocus = focusedTabId !== undefined && p.strip.contains(document.activeElement);
      p.strip.replaceChildren(...tabs.map((t) => tabNode(t, p.id)));
      if (lastPoppedId !== null) {
        const popped = [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")].find((el) => el.dataset.groupTab === lastPoppedId);
        if (popped) {
          popped.classList.add("pop-in");
          popped.addEventListener("animationend", () => popped.classList.remove("pop-in"), { once: true });
          lastPoppedId = null;
        }
      }
      if (hadFocus && focusedTabId !== undefined) {
        [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")]
          .find((el) => el.dataset.groupTab === focusedTabId)
          ?.querySelector<HTMLElement>(".orca-ptab-btn")
          ?.focus({ preventScroll: true });
      }
    }
    const selectedId = slice.selected;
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

export function placeFilesPaneIn(paneId: GroupPaneId) {
  const target = paneId === "p2" && secondary !== null ? secondary : primary;
  const split = $("orca-files-split");
  const files = $("orca-files");
  const rail = $("orca-rail");
  if (files.parentElement !== target.body || rail.parentElement !== target.body) target.body.append(split, files, rail);
}

let auxPressHandler: ((paneId: GroupPaneId, zone: RailZone, mode: FilesMode) => void) | null = null;
let railListenerReady = false;

function redrawAuxRails() {
  if (!auxPressHandler) return;
  const onPress = auxPressHandler;
  const key = railLayoutKey();
  for (const p of activePanes()) {
    if (p.auxRail.hidden || p.auxRail.dataset.layout === key) continue;
    renderAuxRail(p.auxRail, (zone, mode) => onPress(p.id, zone, mode));
    p.auxRail.dataset.layout = key;
  }
}

export function syncAuxRails(
  devPanes: Set<GroupPaneId>,
  activeFilesPane: GroupPaneId | null,
  onPress: (paneId: GroupPaneId, zone: RailZone, mode: FilesMode) => void,
) {
  auxPressHandler = onPress;
  if (!railListenerReady) {
    railListenerReady = true;
    onRailLayoutChange(redrawAuxRails);
  }
  const key = railLayoutKey();
  const rail = document.getElementById("orca-rail");
  for (const p of activePanes()) {
    const hasMainRail = p.id === activeFilesPane || (rail !== null && rail.parentElement === p.body && !rail.hidden);
    const show = devPanes.has(p.id) && !hasMainRail;
    p.auxRail.hidden = !show;
    if (show && p.auxRail.dataset.layout !== key) {
      renderAuxRail(p.auxRail, (zone, mode) => onPress(p.id, zone, mode));
      p.auxRail.dataset.layout = key;
    }
  }
}

export function drawGroupTree(model: GroupPaneModel): Map<GroupPaneId, GroupPaneHandle> {
  syncPaneCount(model.panes.length > 1);
  const handles = new Map<GroupPaneId, GroupPaneHandle>();
  for (const slice of model.panes) {
    const el = slice.id === "p2" ? secondary : primary;
    if (!el) continue;
    drawGroupPane(el, slice, model.listOpen);
    handles.set(slice.id, { id: slice.id, panesHost: el.panesHost, body: el.body, work: el.work });
  }
  syncGroupEdit(root);
  return handles;
}

export function groupBar(paneId: GroupPaneId = "p1"): { bar: HTMLElement; strip: HTMLElement } {
  const target = paneId === "p2" && secondary !== null ? secondary : primary;
  return { bar: target.bar, strip: target.strip };
}

export function groupBars(): { paneId: GroupPaneId; bar: HTMLElement; strip: HTMLElement }[] {
  return activePanes().map((p) => ({ paneId: p.id, bar: p.bar, strip: p.strip }));
}

type NoDropReason = "one-tab" | "same-slot" | "outside-zone" | "other-pane-miss";

type GroupDropTarget =
  | { kind: "reorder"; paneId: GroupPaneId; before: string | null; rect: DOMRect; shiftEl: HTMLElement | null; hint: "line" | "box" }
  | { kind: "split"; rect: DOMRect }
  | { kind: "none"; why: NoDropReason };

const none = (why: NoDropReason): GroupDropTarget => ({ kind: "none", why });

// Not the whole body: the file pane and the rail sit in the same body, and the tab is dropped on what is left of it for the work.
function workAreaOf(p: GroupPaneEl): DOMRect {
  const body = p.body.getBoundingClientRect();
  let right = body.right;
  for (const id of ["orca-files-split", "orca-files", "orca-rail"]) {
    const el = document.getElementById(id);
    if (el !== null && el.parentElement === p.body && !el.hidden) right = Math.min(right, el.getBoundingClientRect().left);
  }
  if (!p.auxRail.hidden) right = Math.min(right, p.auxRail.getBoundingClientRect().left);
  return new DOMRect(body.left, body.top, Math.max(0, right - body.left), body.height);
}

function dropTargetAt(x: number, y: number, fromId: string, fromPane: GroupPaneId): GroupDropTarget {
  for (const p of activePanes()) {
    const bar = p.bar.getBoundingClientRect();
    if (x >= bar.left && x < bar.right && y >= bar.top && y < bar.bottom) {
      const items = [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")];
      const fromIndex = p.id === fromPane ? items.findIndex((el) => el.dataset.groupTab === fromId) : -1;
      if (p.id === fromPane && items.length < 2) return none("one-tab");
      // In single-pane mode, dragging horizontally into the empty right half of the tab bar (past the plus button) splits right (#2300).
      if (secondary === null && items.length >= 2) {
        const afterTabs = p.bar.querySelector(".orca-pplus")?.getBoundingClientRect().right ?? p.strip.getBoundingClientRect().right;
        if (x >= bar.left + bar.width * SPLIT_EDGE_SHARE && x > afterTabs) {
          const work = workAreaOf(primary);
          const edgeW = work.width * SPLIT_EDGE_SHARE;
          return { kind: "split", rect: new DOMRect(work.right - edgeW, work.top, edgeW, work.height) };
        }
      }
      if (items.length === 0) {
        return { kind: "reorder", paneId: p.id, before: null, rect: new DOMRect(bar.left + 8, bar.top + 6, 3, Math.max(8, bar.height - 12)), shiftEl: null, hint: "line" };
      }
      const rects = items.map((el) => el.getBoundingClientRect());
      let slot = items.length;
      for (let i = 0; i < rects.length; i++) {
        if (x < rects[i].left + rects[i].width / 2) {
          slot = i;
          break;
        }
      }
      if (p.id === fromPane && (slot === fromIndex || slot === fromIndex + 1)) return none("same-slot");
      const before = slot < items.length ? items[slot].dataset.groupTab! : null;
      const shiftEl = slot < items.length && items[slot].dataset.groupTab !== fromId ? items[slot] : null;
      const ref = rects[Math.min(slot, rects.length - 1)];
      const lx =
        slot === 0
          ? rects[0].left - 1
          : slot === items.length
            ? rects[items.length - 1].right - 1
            : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
      return { kind: "reorder", paneId: p.id, before, rect: new DOMRect(lx, ref.top + 3, 3, Math.max(8, ref.height - 6)), shiftEl, hint: "line" };
    }
  }
  // When in single-pane mode with 2+ tabs, dragging onto the right half of the work area (extending to the right edge of the pane body, including the file pane and rail) splits right.
  if (secondary === null) {
    if (primary.strip.querySelectorAll(".orca-ptab").length < 2) return none("one-tab");
    const work = workAreaOf(primary);
    const body = primary.body.getBoundingClientRect();
    const edgeW = work.width * SPLIT_EDGE_SHARE;
    if (x >= work.right - edgeW && x <= body.right && y >= work.top && y <= work.bottom) {
      return { kind: "split", rect: new DOMRect(work.right - edgeW, work.top, edgeW, work.height) };
    }
    return none("outside-zone");
  }
  // With two panes, the body of the other pane takes the tab at the end of its strip.
  const other = activePanes().find((p) => p.id !== fromPane);
  if (other !== undefined) {
    const body = other.body.getBoundingClientRect();
    if (x >= body.left && x < body.right && y >= body.top && y < body.bottom) {
      return { kind: "reorder", paneId: other.id, before: null, rect: body, shiftEl: null, hint: "box" };
    }
  }
  return none("other-pane-miss");
}

type DragEnd = "up-split" | "up-reorder" | "up-none" | "up-outside" | "move-split" | "move-reorder" | "move-none" | "move-outside" | "pointercancel" | "blur" | "escape";

const WARN_ENDS: DragEnd[] = ["pointercancel", "blur"];

const hasSecondary = () => secondary !== null;

const whole = (n: number) => String(Math.round(n));

function startTabDrag(down: PointerEvent, fromPane: GroupPaneId) {
  const wrap = (down.target as Element).closest<HTMLElement>(".orca-ptab");
  if (down.button !== 0 || !wrap || (down.target as Element).closest(".orca-ptab-close")) return;
  const fromId = wrap.dataset.groupTab;
  if (!fromId) return;
  const allowPopout = wrap.dataset.feature === undefined || isPopoutFeature(wrap.dataset.feature);
  const startedAt = performance.now();
  const tabsAtDown = (fromPane === "p2" && secondary !== null ? secondary : primary).strip.querySelectorAll(".orca-ptab").length;
  const selectionAtDown = document.getSelection()?.type || "-";
  let dragging = false;
  let lastMoveAt = startedAt;
  let lastX = down.clientX;
  let lastY = down.clientY;
  let hint: "split" | "reorder" | "none" | "-" = "-";
  let hintWhy: NoDropReason | null = null;
  const end = () => {
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", key);
    window.removeEventListener("blur", blur);
    document.removeEventListener("click", onClick, true);
    document.body.classList.remove("orca-dragging");
    wrap.classList.remove("dragging");
    clearShiftHint();
    showDropHint(null);
    showGhost(null);
  };
  // One line per drag that passed the threshold, so that a split that did not happen on a real machine can be traced (A-57, #2362). Taken before the handler runs: it redraws the panes.
  const snapshot = (e: Event) => {
    const pe = e instanceof PointerEvent ? e : null;
    const x = pe?.clientX ?? lastX;
    const y = pe?.clientY ?? lastY;
    const now = performance.now();
    const under = activePanes().find((p) => {
      const b = p.bar.getBoundingClientRect();
      return x >= b.left && x < b.right && y >= b.top && y < b.bottom;
    });
    const bar = (under ?? (fromPane === "p2" && secondary !== null ? secondary : primary)).bar;
    const barBox = bar.getBoundingClientRect();
    const plus = bar.querySelector(".orca-pplus")?.getBoundingClientRect().right;
    const work = workAreaOf(primary);
    return {
      panes: activePanes().length,
      x: whole(x),
      y: whole(y),
      ms: whole(now - startedAt),
      idle: whole(now - lastMoveAt),
      btn: pe === null ? "-" : String(pe.buttons),
      pt: pe?.pointerType || "-",
      trusted: e.isTrusted ? "1" : "0",
      bar: `${whole(barBox.left)},${whole(barBox.width)}`,
      plus: plus === undefined ? "-" : whole(plus),
      work: [work.left, work.top, work.right, work.bottom].map(whole).join(","),
      body: whole(primary.body.getBoundingClientRect().right),
    };
  };
  const emit = (endKind: DragEnd, s: ReturnType<typeof snapshot>, drop: "split" | "reorder" | "none" | "-", dropWhy: NoDropReason | null, split: "ok" | "unchanged" | null) => {
    const shown = activePanes().some((p) => [...p.strip.querySelectorAll<HTMLElement>(".orca-ptab")].some((el) => el.dataset.groupTab === fromId));
    const why = drop === "none" ? dropWhy : hint === "none" ? hintWhy : null;
    const pairs: [string, string | number][] = [
      ["end", endKind],
      ["panes", s.panes],
      ["from", fromPane],
      ["tabs", tabsAtDown],
      ["kind", wrap.dataset.feature === undefined ? "dev" : "feature"],
      ["x", s.x],
      ["y", s.y],
      ["ms", s.ms],
      ["idle", s.idle],
      ["btn", s.btn],
      ["pt", s.pt],
      ["trusted", s.trusted],
      ["sel", selectionAtDown],
      ["hint", hint],
      ["drop", drop],
      ["why", why ?? "-"],
      ["bar", s.bar],
      ["plus", s.plus],
      ["work", s.work],
      ["body", s.body],
      ["shown", shown ? 1 : 0],
      ["conn", wrap.isConnected ? 1 : 0],
    ];
    if (split !== null) pairs.push(["split", split]);
    const level = WARN_ENDS.includes(endKind) || split === "unchanged" ? "warn" : "info";
    const message = pairs.map(([k, v]) => `${k}=${v}`).join(" ").slice(0, 500);
    invoke("log_write", { level, source: "orca-tab-drag", message }).catch(() => {});
  };
  const stop = (endKind: DragEnd, e: Event) => {
    end();
    if (dragging) emit(endKind, snapshot(e), "-", null, null);
  };
  const move = (e: PointerEvent) => {
    // Not `end()` alone once dragging: macOS WebKit fills `buttons` from the hardware state when it converts the event, so a drag event queued before the release arrives with `buttons=0` just before the `pointerup`, and the drop would be lost (#2363). Not `isTrusted` here, so that E2E can drive it.
    if ((e.buttons & 1) === 0) {
      if (dragging) return release(e, "move");
      if (e.isTrusted) return end();
    }
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      dragging = true;
      closeGroupEdit();
      document.body.classList.add("orca-dragging");
      wrap.classList.add("dragging");
    }
    lastMoveAt = performance.now();
    lastX = e.clientX;
    lastY = e.clientY;
    showGhost(wrap.querySelector(".orca-ptab-title")?.textContent ?? "", e, allowPopout);
    clearShiftHint();
    if (outsideWindow(e)) {
      hint = "none";
      hintWhy = null;
      showDropHint(null);
      return;
    }
    const target = dropTargetAt(e.clientX, e.clientY, fromId, fromPane);
    hint = target.kind;
    hintWhy = target.kind === "none" ? target.why : null;
    if (target.kind === "none") {
      showDropHint(null);
    } else if (target.kind === "split") {
      showDropHint(target.rect, "split");
    } else {
      if (target.shiftEl) {
        shiftedTab = target.shiftEl;
        shiftedTab.classList.add("shift-right");
      }
      showDropHint(target.rect, target.hint);
    }
  };
  const release = (e: PointerEvent, by: "up" | "move") => {
    end();
    if (!dragging) return;
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const snap = snapshot(e);
    if (outsideWindow(e)) {
      if (allowPopout) handlers.popoutAt(fromId, { x: e.screenX, y: e.screenY });
      emit(`${by}-outside`, snap, "-", null, null);
      return;
    }
    const target = dropTargetAt(e.clientX, e.clientY, fromId, fromPane);
    if (target.kind === "none") {
      emit(`${by}-none`, snap, "none", target.why, null);
      return;
    }
    lastPoppedId = fromId;
    if (target.kind === "split") {
      const hadSecond = hasSecondary();
      handlers.splitRight(fromId);
      emit(`${by}-split`, snap, "split", null, !hadSecond && hasSecondary() ? "ok" : "unchanged");
    } else {
      handlers.reorder(fromId, target.paneId, target.before);
      emit(`${by}-reorder`, snap, "reorder", null, null);
    }
  };
  const up = (e: PointerEvent) => release(e, "up");
  const cancel = (e: PointerEvent) => stop("pointercancel", e);
  const blur = (e: Event) => stop("blur", e);
  const onClick = () => {
    if (!dragging) end();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") stop("escape", e);
  };
  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("keydown", key);
  window.addEventListener("blur", blur);
  document.addEventListener("click", onClick, true);
}

export function initGroupTree(host: HTMLElement, on: GroupTreeHandlers) {
  root = host;
  handlers = on;
  primary = newGroupPane("p1");
  secondary = null;
  divider = null;
  root.replaceChildren(primary.el);
  drawGroupTree({ panes: [{ id: "p1", tabs: [], selected: null, focused: true }], listOpen: true });
}
