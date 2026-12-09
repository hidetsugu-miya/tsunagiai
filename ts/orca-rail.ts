// A-18: the right-edge vertical tool rail of the Orca screen, with top and bottom drop zones.
import { $, tag } from "./dom.js";
import { BRANCH_SVG, FOLDER_SVG, SERVER_SVG, SESSION_SVG, TICKET_SVG } from "./icons.js";
import type { FilesMode } from "./orca-files.js";

export type RailZone = "top" | "bottom";

export interface RailLayout {
  top: FilesMode[];
  bottom: FilesMode[];
}

export interface RailHandlers {
  press: (zone: RailZone, mode: FilesMode) => void;
  reorder: (layout: RailLayout, moved: { mode: FilesMode; from: RailZone; to: RailZone } | null) => void;
}

const DRAG_PX = 5;

const ITEMS: Record<FilesMode, { label: string; svg: string }> = {
  files: { label: "ファイル", svg: FOLDER_SVG },
  history: { label: "履歴", svg: BRANCH_SVG },
  server: { label: "言語サーバー", svg: SERVER_SVG },
  jira: { label: "Jira", svg: TICKET_SVG },
  sessions: { label: "セッション", svg: SESSION_SVG },
};

export const DEFAULT_RAIL_TOP: FilesMode[] = ["files", "history", "server", "jira", "sessions"];

const isMode = (value: string): value is FilesMode => Object.hasOwn(ITEMS, value);

let top: FilesMode[] = [...DEFAULT_RAIL_TOP];
let bottom: FilesMode[] = [];
let handlers: RailHandlers = { press: () => {}, reorder: () => {} };
let dropHint: HTMLElement | null = null;
let activeModes = new Set<FilesMode>();
const layoutListeners = new Set<() => void>();

export const isRailModeActive = (mode: FilesMode): boolean => activeModes.has(mode);

export const railLayoutKey = (): string => `${top.join(",")}|${bottom.join(",")}`;

export function onRailLayoutChange(fn: () => void) {
  layoutListeners.add(fn);
}

export function normalizeRail(rawTop?: string[], rawBottom?: string[]): RailLayout {
  const seen = new Set<FilesMode>();
  const nextTop: FilesMode[] = [];
  const nextBottom: FilesMode[] = [];
  for (const item of rawTop ?? []) {
    if (isMode(item) && !seen.has(item)) {
      seen.add(item);
      nextTop.push(item);
    }
  }
  for (const item of rawBottom ?? []) {
    if (isMode(item) && !seen.has(item)) {
      seen.add(item);
      nextBottom.push(item);
    }
  }
  for (const item of DEFAULT_RAIL_TOP) {
    if (!seen.has(item)) nextTop.push(item);
  }
  return { top: nextTop, bottom: nextBottom };
}

export const railLayout = (): RailLayout => ({ top: [...top], bottom: [...bottom] });

export function isDefaultRail(): boolean {
  return bottom.length === 0 && top.length === DEFAULT_RAIL_TOP.length && top.every((m, i) => m === DEFAULT_RAIL_TOP[i]);
}

export function railZoneOf(mode: FilesMode): RailZone {
  return bottom.includes(mode) ? "bottom" : "top";
}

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

function makeRailButton(
  zone: RailZone,
  mode: FilesMode,
  pressed: boolean,
  onPress: (zone: RailZone, mode: FilesMode) => void,
  withId: boolean,
): HTMLButtonElement {
  const meta = ITEMS[mode];
  const btn = tag("button", "icon-btn orca-rail-btn");
  if (withId) btn.id = `orca-rail-mode-${mode}`;
  btn.type = "button";
  btn.dataset.mode = mode;
  btn.dataset.zone = zone;
  btn.setAttribute("aria-label", meta.label);
  btn.setAttribute("aria-pressed", String(pressed));
  btn.innerHTML = meta.svg;
  btn.onclick = () => onPress(zone, mode);
  return btn;
}

function makeButton(zone: RailZone, mode: FilesMode): HTMLButtonElement {
  return makeRailButton(zone, mode, activeModes.has(mode), handlers.press, true);
}

export function renderAuxRail(railEl: HTMLElement, onPress: (zone: RailZone, mode: FilesMode) => void) {
  let topEl = railEl.querySelector<HTMLElement>(".orca-rail-top");
  let bottomEl = railEl.querySelector<HTMLElement>(".orca-rail-bottom");
  if (!topEl || !bottomEl) {
    topEl = tag("div", "orca-rail-zone orca-rail-top");
    topEl.dataset.zone = "top";
    bottomEl = tag("div", "orca-rail-zone orca-rail-bottom");
    bottomEl.dataset.zone = "bottom";
    railEl.replaceChildren(topEl, bottomEl);
  }
  topEl.replaceChildren(...top.map((mode) => makeRailButton("top", mode, false, onPress, false)));
  bottomEl.replaceChildren(...bottom.map((mode) => makeRailButton("bottom", mode, false, onPress, false)));
}

function drawRail() {
  const topEl = document.getElementById("orca-rail-top");
  const bottomEl = document.getElementById("orca-rail-bottom");
  if (topEl && bottomEl) {
    topEl.replaceChildren(...top.map((mode) => makeButton("top", mode)));
    bottomEl.replaceChildren(...bottom.map((mode) => makeButton("bottom", mode)));
  }
  for (const fn of layoutListeners) fn();
}

export function setRailLayout(rawTop?: string[], rawBottom?: string[]) {
  const next = normalizeRail(rawTop, rawBottom);
  top = next.top;
  bottom = next.bottom;
  drawRail();
}

export function syncRailPressed(modes: Set<FilesMode>) {
  activeModes = new Set(modes);
  for (const mode of DEFAULT_RAIL_TOP) {
    const btn = document.getElementById(`orca-rail-mode-${mode}`);
    if (btn) btn.setAttribute("aria-pressed", String(activeModes.has(mode)));
  }
}

export function focusRail(mode: FilesMode) {
  document.getElementById(`orca-rail-mode-${mode}`)?.focus({ preventScroll: true });
}

interface DropTarget {
  zone: RailZone;
  before: FilesMode | null;
  rect: DOMRect;
}

function dropTargetAt(x: number, y: number, fromMode: FilesMode): DropTarget | null {
  const rail = document.getElementById("orca-rail");
  if (!rail) return null;
  const r = rail.getBoundingClientRect();
  if (x < r.left - 36 || x > r.right + 16 || y < r.top - 16 || y > r.bottom + 16) return null;

  const topEl = $("orca-rail-top");
  const bottomEl = $("orca-rail-bottom");
  const topRect = topEl.getBoundingClientRect();
  const bottomRect = bottomEl.getBoundingClientRect();
  const midY = (topRect.bottom + bottomRect.top) / 2;
  const zone: RailZone = y >= Math.min(bottomRect.top, midY) ? "bottom" : "top";
  const host = zone === "top" ? topEl : bottomEl;
  const buttons = [...host.querySelectorAll<HTMLElement>(".orca-rail-btn")].filter((el) => el.offsetParent !== null);

  for (const el of buttons) {
    const box = el.getBoundingClientRect();
    if (y < box.top + box.height / 2) {
      const targetMode = el.dataset.mode as FilesMode;
      if (targetMode === fromMode) return null;
      return { zone, before: targetMode, rect: new DOMRect(r.left + 4, box.top - 1, Math.max(0, r.width - 8), 2) };
    }
  }
  const last = buttons[buttons.length - 1];
  if (last && last.dataset.mode === fromMode && railZoneOf(fromMode) === zone) return null;
  const lineY = last ? last.getBoundingClientRect().bottom - 1 : zone === "bottom" ? r.bottom - 10 : r.top + 8;
  return { zone, before: null, rect: new DOMRect(r.left + 4, lineY, Math.max(0, r.width - 8), 2) };
}

function applyMove(mode: FilesMode, toZone: RailZone, before: FilesMode | null): boolean {
  const fromZone = railZoneOf(mode);
  const nextTop = top.filter((m) => m !== mode);
  const nextBottom = bottom.filter((m) => m !== mode);
  const target = toZone === "top" ? nextTop : nextBottom;
  const at = before === null ? target.length : target.indexOf(before);
  target.splice(at === -1 ? target.length : at, 0, mode);
  const unchanged =
    nextTop.length === top.length &&
    nextBottom.length === bottom.length &&
    nextTop.every((m, i) => m === top[i]) &&
    nextBottom.every((m, i) => m === bottom[i]);
  if (unchanged) return false;
  top = nextTop;
  bottom = nextBottom;
  drawRail();
  handlers.reorder(railLayout(), fromZone !== toZone ? { mode, from: fromZone, to: toZone } : null);
  return true;
}

function startDrag(down: PointerEvent) {
  const btn = (down.target as Element).closest<HTMLElement>(".orca-rail-btn");
  if (down.button !== 0 || !btn) return;
  const fromMode = btn.dataset.mode as FilesMode | undefined;
  if (!fromMode || !isMode(fromMode)) return;
  let dragging = false;
  let target: DropTarget | null = null;
  let suppressClick = false;
  const rail = $("orca-rail");

  const stop = (cancel: boolean) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", key);
    showDropHint(null);
    delete rail.dataset.dragging;
    if (dragging) {
      suppressClick = true;
      setTimeout(() => {
        suppressClick = false;
      }, 0);
    }
    if (!cancel && dragging && target) {
      applyMove(fromMode, target.zone, target.before);
    }
  };
  const move = (e: PointerEvent) => {
    if (!dragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
    dragging = true;
    rail.dataset.dragging = "true";
    target = dropTargetAt(e.clientX, e.clientY, fromMode);
    showDropHint(target?.rect ?? null);
  };
  const up = () => stop(false);
  const onCancel = () => stop(true);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") stop(true);
  };
  const blockClick = (e: MouseEvent) => {
    if (!suppressClick) return;
    e.stopPropagation();
    e.preventDefault();
  };
  rail.addEventListener("click", blockClick, { capture: true, once: true });
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", key);
}

export function initOrcaRail(h: RailHandlers) {
  handlers = h;
  const rail = document.getElementById("orca-rail");
  if (!rail) return;
  rail.addEventListener("pointerdown", startDrag);
  drawRail();
}
