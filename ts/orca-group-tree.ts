import { $, tag } from "./dom.js";
import { CALENDAR_SVG, CLOSE_SVG, DATABASE_SVG, INBOX_SVG, PLUS_SVG, POPOUT_SVG, SLACK_SVG, TASK_SVG } from "./icons.js";
import { drawListToggle, listToggle } from "./list-toggle.js";
import type { PopoutPosition } from "./bindings/PopoutPosition";
import { closeGroupEdit, type FeatureTabKind, type GroupTab, syncGroupEdit } from "./orca-project-tabs.js";
import { statusIcon } from "./orca-status.js";

const FEATURE_ICONS: Record<FeatureTabKind, string> = {
  mail: INBOX_SVG,
  calendar: CALENDAR_SVG,
  todo: TASK_SVG,
  slack: SLACK_SVG,
  database: DATABASE_SVG,
};

const DRAG_PX = 5;

export interface GroupPaneModel {
  tabs: GroupTab[];
  selected: string | null;
  listOpen: boolean;
}

export interface GroupTreeHandlers {
  select: (tab: GroupTab) => void;
  close: (tab: GroupTab) => void;
  plus: (anchor: Element) => void;
  list: () => void;
  edit: (tab: GroupTab, anchor: HTMLElement) => void;
  menu: (tab: GroupTab, anchor: HTMLElement) => void;
  reorder: (tab: string, before: string | null) => void;
  popoutAt: (tab: string, at: PopoutPosition) => void;
}

interface GroupPaneEl {
  el: HTMLElement;
  bar: HTMLElement;
  list: HTMLButtonElement;
  strip: HTMLElement;
  body: HTMLElement;
  work: HTMLElement;
  panesHost: HTMLElement;
  drawn: string;
  lastTabs: GroupTab[];
  lastSelectedId: string | null;
}

let pane: GroupPaneEl;
let root: HTMLElement;
let handlers: GroupTreeHandlers;
let dropHint: HTMLElement | null = null;
let ghost: HTMLElement | null = null;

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

// Not `window.screenX` against `screenX`: an event with no screen position would count as outside, and the viewport is what the pointer leaves.
function outsideWindow(e: PointerEvent) {
  return e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight;
}

// An element cannot draw outside the window, so the shadow of the dragged tab stays at the nearest edge and shows the mark of a window of its own while the pointer is out.
function showGhost(title: string | null, e?: PointerEvent) {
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
  const out = outsideWindow(e);
  const icon = ghost.firstElementChild as HTMLElement;
  if (out && icon.innerHTML === "") icon.innerHTML = POPOUT_SVG;
  if (!out) icon.replaceChildren();
  ghost.dataset.out = String(out);
  const { width, height } = ghost.getBoundingClientRect();
  const left = Math.min(Math.max(e.clientX + 8, 0), Math.max(0, window.innerWidth - width));
  const top = Math.min(Math.max(e.clientY + 8, 0), Math.max(0, window.innerHeight - height));
  Object.assign(ghost.style, { left: `${left}px`, top: `${top}px` });
}

function updateTabNode(wrap: HTMLElement, t: GroupTab) {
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
  select.onclick = () => handlers.select(t);
  select.oncontextmenu = (e) => {
    e.preventDefault();
    handlers.menu(t, wrap);
  };

  const close = wrap.querySelector<HTMLButtonElement>(".orca-ptab-close")!;
  close.setAttribute("aria-label", `${t.name}を閉じる`);
  close.onclick = () => handlers.close(t);
}

function tabNode(t: GroupTab): HTMLElement {
  const wrap = tag("div", "orca-ptab");
  wrap.setAttribute("role", "presentation");
  const select = tag("button", "orca-ptab-btn");
  select.type = "button";
  select.setAttribute("role", "tab");
  const close = tag("button", "icon-btn orca-ptab-close");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  wrap.append(select, close);
  updateTabNode(wrap, t);
  return wrap;
}

function newGroupPane(): GroupPaneEl {
  const el = tag("div", "orca-gpane");
  const bar = tag("div", "orca-gpane-bar");
  bar.id = "orca-ptabbar";
  bar.setAttribute("data-tauri-drag-region", "");
  const list = listToggle("プロジェクト一覧", () => handlers.list());
  list.id = "orca-ptab-list-toggle";
  const strip = tag("div", "orca-ptabs");
  strip.id = "orca-ptabs";
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "プロジェクト");
  const plus = tag("button", "icon-btn orca-pplus");
  plus.type = "button";
  plus.setAttribute("aria-label", "プロジェクトを開く");
  plus.setAttribute("aria-haspopup", "menu");
  plus.innerHTML = PLUS_SVG;
  plus.onclick = () => handlers.plus(plus);

  bar.append(list, strip, plus);

  const body = tag("div", "orca-gpane-body");
  body.id = "orca-body";
  const work = tag("div", "orca-work");
  work.id = "orca-work";
  const panesHost = tag("div", "orca-panes");
  panesHost.id = "orca-panes";
  work.append(panesHost);
  body.append(work);
  el.append(bar, body);

  strip.addEventListener("pointerdown", startTabDrag);

  return { el, bar, list, strip, body, work, panesHost, drawn: "", lastTabs: [], lastSelectedId: null };
}

function drawGroupPane(p: GroupPaneEl, m: GroupPaneModel) {
  p.list.hidden = m.listOpen;
  drawListToggle(p.list, m.listOpen);
  const tabs = m.tabs.map((t) => ({ ...t, selected: t.id === m.selected }));
  const next = JSON.stringify(tabs);
  if (next !== p.drawn) {
    const prev = p.lastTabs;
    p.lastTabs = tabs;
    p.drawn = next;
    const sameOrder =
      prev.length === tabs.length && prev.every((t, i) => t.id === tabs[i].id) && p.strip.children.length === tabs.length;
    if (sameOrder) {
      for (let i = 0; i < tabs.length; i++) updateTabNode(p.strip.children[i] as HTMLElement, tabs[i]);
    } else {
      const focusedTabId = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.groupTab;
      const hadFocus = focusedTabId !== undefined && p.strip.contains(document.activeElement);
      p.strip.replaceChildren(...tabs.map((t) => tabNode(t)));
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

// Places `#orca-files-split`, `#orca-files` and `#orca-rail` inside the group pane's `#orca-body`, so `#orca-ptabbar` spans above them.
function placeFilesPane() {
  const split = $("orca-files-split");
  const files = $("orca-files");
  const rail = $("orca-rail");
  if (files.parentElement !== pane.body || rail.parentElement !== pane.body) pane.body.append(split, files, rail);
}

export function drawGroupTree(model: GroupPaneModel): { panesHost: HTMLElement; body: HTMLElement; work: HTMLElement } {
  placeFilesPane();
  drawGroupPane(pane, model);
  syncGroupEdit(root);
  return { panesHost: pane.panesHost, body: pane.body, work: pane.work };
}

export function groupBar(): { bar: HTMLElement; strip: HTMLElement } {
  return { bar: pane.bar, strip: pane.strip };
}

function reorderAt(x: number, y: number, fromId: string): { before: string | null; rect: DOMRect } | null {
  const bar = pane.bar.getBoundingClientRect();
  if (x < bar.left || x >= bar.right || y < bar.top || y >= bar.bottom) return null;
  const items = [...pane.strip.querySelectorAll<HTMLElement>(".orca-ptab")];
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

function startTabDrag(down: PointerEvent) {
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
    showGhost(null);
  };
  const move = (e: PointerEvent) => {
    if (e.isTrusted && (e.buttons & 1) === 0) return end();
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      dragging = true;
      closeGroupEdit();
      document.body.classList.add("orca-dragging");
    }
    showGhost(wrap.querySelector(".orca-ptab-title")?.textContent ?? "", e);
    const target = outsideWindow(e) ? null : reorderAt(e.clientX, e.clientY, fromId);
    showDropHint(target?.rect ?? null, true);
  };
  const up = (e: PointerEvent) => {
    end();
    if (!dragging) return;
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    if (outsideWindow(e)) {
      if (wrap.dataset.feature !== undefined) return;
      return handlers.popoutAt(fromId, { x: e.screenX, y: e.screenY });
    }
    const target = reorderAt(e.clientX, e.clientY, fromId);
    if (!target) return;
    handlers.reorder(fromId, target.before);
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

export function initGroupTree(host: HTMLElement, on: GroupTreeHandlers) {
  root = host;
  handlers = on;
  pane = newGroupPane();
  root.replaceChildren(pane.el);
  drawGroupTree({ tabs: [], selected: null, listOpen: true });
}
