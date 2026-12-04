// The upper row of the Orca screen's right side (A-57, A-58): one group tab for each open group (persisted or single ungrouped project), the plus at its end that opens the project picker, and the close button of each tab.
// Double-clicking or right-clicking a group tab opens a small popup (in the style of `project-labels.ts`) to edit its name and color.
// This module only draws and takes the user's operations; which projects are open, which is selected and what a pick, close or save does are decided in `orca.ts`.
import type { OrcaStatus } from "./bindings/OrcaStatus";
import { composing, onEnter, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { CLOSE_SVG, PLUS_SVG } from "./icons.js";
import { statusIcon } from "./orca-status.js";
import { GROUP_COLORS, type GroupColor, nextGroupColor } from "./project-groups.js";

// The longest name of a group, matching `MAX_NAME` of `project_groups.rs`.
const MAX_NAME = 64;
// How far the pointer moves before a press on a group tab becomes a drag (px).
const DRAG_PX = 5;

export interface GroupTabProject {
  key: string;
  environment: string | null;
  path: string | null;
  name: string;
  status: OrcaStatus;
}

// A group tab to draw in the upper row: either a persisted group (with `groupName` and `color`) or a single ungrouped project (`groupName` and `color` are null).
export interface GroupTab {
  id: string;
  groupName: string | null;
  name: string;
  color: GroupColor | null;
  status: OrcaStatus;
  selected: boolean;
  projects: GroupTabProject[];
}

export interface GroupTabHandlers {
  // The group tab was pressed.
  select: (tab: GroupTab) => void;
  // The close button of the group tab was pressed.
  close: (tab: GroupTab) => void;
  // The plus was pressed.
  plus: (anchor: Element) => void;
  // The group's name and color were saved from the edit popup.
  saveGroup: (tab: GroupTab, name: string, color: GroupColor) => Promise<void>;
  // A group tab was dragged to a new position in the upper row.
  reorder: (fromGroupId: string, toIndex: number) => void;
}

let strip: HTMLElement;
let handlers: GroupTabHandlers;
// What was drawn last, so that a drawing of the same tabs changes nothing.
let drawn = "";
let lastTabs: GroupTab[] = [];
let lastSelectedId: string | null = null;

type GroupEdit = { id: string; pop: HTMLElement; anchor: HTMLElement; close: () => void };
let edit: GroupEdit | null = null;
// The vertical insertion indicator while a group tab is dragged.
let dropHint: HTMLElement | null = null;

function showDropHint(rect: DOMRect | null) {
  if (!rect) {
    dropHint?.remove();
    dropHint = null;
    return;
  }
  if (!dropHint) {
    dropHint = tag("div", "orca-drop orca-drop-line");
    document.body.append(dropHint);
  }
  Object.assign(dropHint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
}

// Where dragging `fromId` to pointer x would place it among the group tabs: the target index in the reordered list and the insertion line geometry, or null when the order would not change.
function reorderAt(x: number, fromId: string): { toIndex: number; rect: DOMRect } | null {
  const items = [...strip.querySelectorAll<HTMLElement>(".orca-ptab")];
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
  const toIndex = slot > fromIndex ? slot - 1 : slot;
  const ref = rects[Math.min(slot, rects.length - 1)];
  const lx = slot === 0 ? rects[0].left - 1 : slot === items.length ? rects[items.length - 1].right - 1 : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
  return { toIndex, rect: new DOMRect(lx, ref.top + 2, 2, Math.max(4, ref.height - 4)) };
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
  };
  const move = (e: PointerEvent) => {
    if (e.isTrusted && (e.buttons & 1) === 0) return end();
    if (!dragging) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
      dragging = true;
      closeGroupEdit();
      document.body.classList.add("orca-dragging");
    }
    showDropHint(reorderAt(e.clientX, fromId)?.rect ?? null);
  };
  const up = (e: PointerEvent) => {
    end();
    if (!dragging) return;
    const swallow = (c: Event) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    const target = reorderAt(e.clientX, fromId);
    if (target) handlers.reorder(fromId, target.toIndex);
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

export function closeGroupEdit() {
  edit?.close();
}

function placeEdit(pop: HTMLElement, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8))}px`;
}

function tabElOf(id: string) {
  return [...strip.querySelectorAll<HTMLElement>(".orca-ptab")].find((el) => el.dataset.groupTab === id);
}

function syncGroupEdit() {
  if (edit === null) return;
  const anchor = tabElOf(edit.id);
  if (anchor === undefined) return edit.close();
  edit.anchor = anchor;
  placeEdit(edit.pop, anchor);
}

function openGroupEdit(tab: GroupTab, anchor: HTMLElement) {
  closeGroupEdit();
  let color: GroupColor = tab.color ?? nextGroupColor();
  const pop = tag("div", "pop project-group-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "グループを編集");

  const input = tag("input", "project-group-input");
  input.type = "text";
  input.maxLength = MAX_NAME;
  input.value = tab.name;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "グループ名");

  const swatches = GROUP_COLORS.map(([name, read]) => {
    const swatch = tag("button", "project-group-swatch");
    swatch.type = "button";
    swatch.dataset.groupColor = name;
    swatch.setAttribute("aria-label", read);
    swatch.setAttribute("aria-pressed", String(name === color));
    swatch.onclick = () => {
      color = name;
      for (const s of swatches) s.setAttribute("aria-pressed", String(s === swatch));
      input.focus();
    };
    return swatch;
  });
  const colors = tag("div", "project-group-colors");
  colors.append(...swatches);

  const save = tag("button", "text-btn primary", "保存");
  save.type = "button";
  const actions = tag("div", "project-group-actions");
  actions.append(save);

  pop.append(input, colors, actions);

  const onPress = (e: PointerEvent) => {
    const target = e.target as Element;
    if (!pop.contains(target)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || composing(e)) return;
    e.preventDefault();
    const back = edit?.anchor.querySelector<HTMLElement>(".orca-ptab-btn");
    close();
    back?.focus();
  };
  const close = () => {
    if (edit?.pop !== pop) return;
    pop.remove();
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("keydown", onKey);
    edit = null;
  };

  let busy = false;
  const submit = async () => {
    if (busy) return;
    busy = true;
    save.disabled = true;
    try {
      await handlers.saveGroup(tab, input.value, color);
    } catch (e) {
      showFailure("orca", e);
      busy = false;
      save.disabled = false;
      return;
    }
    close();
  };
  onEnter(input, () => void submit());
  save.onclick = () => void submit();

  edit = { id: tab.id, pop, anchor, close };
  document.body.append(pop);
  placeEdit(pop, anchor);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onKey);
  input.focus();
  input.select();
}

function updateTabNode(wrap: HTMLElement, t: GroupTab) {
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
  select.onclick = () => handlers.select(t);
  select.ondblclick = () => openGroupEdit(t, wrap);
  select.oncontextmenu = (e) => {
    e.preventDefault();
    openGroupEdit(t, wrap);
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
  // The close button is beside the tab, not in it, so that pressing it never selects the tab.
  const close = tag("button", "icon-btn orca-ptab-close");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  wrap.append(select, close);
  updateTabNode(wrap, t);
  return wrap;
}

// Draws the group tabs, keeping existing DOM nodes in place when the tab list order is unchanged so double-click and focus stay intact.
export function drawProjectTabs(tabs: GroupTab[]) {
  const prev = lastTabs;
  lastTabs = tabs;
  const next = JSON.stringify(tabs);
  if (next === drawn) return;
  drawn = next;
  const sameOrder = prev.length === tabs.length && prev.every((t, i) => t.id === tabs[i].id) && strip.children.length === tabs.length;
  if (sameOrder) {
    for (let i = 0; i < tabs.length; i++) updateTabNode(strip.children[i] as HTMLElement, tabs[i]);
  } else {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.groupTab;
    strip.replaceChildren(...tabs.map(tabNode));
    if (focused !== undefined) tabElOf(focused)?.querySelector<HTMLElement>(".orca-ptab-btn")?.focus({ preventScroll: true });
  }
  const selectedId = tabs.find((t) => t.selected)?.id ?? null;
  if (selectedId !== lastSelectedId) {
    lastSelectedId = selectedId;
    if (selectedId !== null) {
      const selectedEl = strip.querySelector<HTMLElement>('[aria-selected="true"]');
      if (selectedEl) {
        const stripRect = strip.getBoundingClientRect();
        const elRect = selectedEl.getBoundingClientRect();
        if (stripRect.width > 0 && (elRect.left < stripRect.left || elRect.right > stripRect.right)) {
          selectedEl.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
    }
  }
  syncGroupEdit();
}

// `bar` is the row, `tabs` the strip of group tabs in it.
export function initProjectTabs(_bar: HTMLElement, tabs: HTMLElement, on: GroupTabHandlers) {
  strip = tabs;
  handlers = on;
  strip.addEventListener("pointerdown", startTabDrag);
  const plus = tag("button", "icon-btn orca-pplus");
  plus.type = "button";
  plus.setAttribute("aria-label", "プロジェクトを開く");
  plus.setAttribute("aria-haspopup", "menu");
  plus.innerHTML = PLUS_SVG;
  plus.onclick = () => handlers.plus(plus);
  tabs.after(plus);
}
