import type { PopoutPosition } from "./bindings/PopoutPosition";
import { tag } from "./dom.js";
import { POPOUT_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

const DRAG_PX = 5;
const WARN_ENDS = new Set(["pointercancel", "blur"]);

export type DropHintKind = "box" | "line" | "split";

export interface TabDragHit<T> {
  kind: string;
  rect: DOMRect;
  hint: DropHintKind;
  shiftEl?: HTMLElement | null;
  data: T;
}

export type TabDragResult<T> = TabDragHit<T> | { kind: "none"; why?: string | null } | null;

export interface TabDragDropOutcome {
  extra?: [string, string | number][];
  warn?: boolean;
}

export interface TabDragOptions<T> {
  title: () => string;
  allowPopout?: () => boolean;
  onStart?: () => void;
  targetAt: (x: number, y: number) => TabDragResult<T>;
  onDrop: (data: T) => TabDragDropOutcome | undefined;
  onPopout?: (at: PopoutPosition) => void;
  logSnapshot?: (x: number, y: number) => [string, string | number][];
  logAfter?: () => [string, string | number][];
}

export interface ReorderSlot {
  slot: number;
  before: HTMLElement | null;
  rect: DOMRect;
  shiftEl: HTMLElement | null;
}

let dropHint: HTMLElement | null = null;
let ghost: HTMLElement | null = null;
let shiftedTab: HTMLElement | null = null;
let activeEnd: (() => void) | null = null;

const whole = (n: number) => String(Math.round(n));

// Not `window.screenX` against `screenX`: an event with no screen position would count as outside, and the viewport is what the pointer leaves.
function outsideWindow(e: PointerEvent): boolean {
  return e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight;
}

function clearShift() {
  if (shiftedTab !== null) {
    shiftedTab.classList.remove("shift-right");
    shiftedTab = null;
  }
}

function showDropHint(rect: DOMRect | null, kind: DropHintKind = "box") {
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

// An element cannot draw outside the window, so the shadow of the dragged tab stays at the nearest edge and shows the mark of a window of its own while the pointer is out.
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

function isHit<T>(target: TabDragResult<T>): target is TabDragHit<T> {
  return target !== null && "rect" in target;
}

export function reorderSlot(items: HTMLElement[], x: number, fromIndex: number): ReorderSlot | null {
  if (items.length === 0) return null;
  const rects = items.map((el) => el.getBoundingClientRect());
  let slot = items.length;
  for (let i = 0; i < rects.length; i++) {
    if (x < rects[i].left + rects[i].width / 2) {
      slot = i;
      break;
    }
  }
  if (fromIndex >= 0 && (slot === fromIndex || slot === fromIndex + 1)) return null;
  const before = slot < items.length ? items[slot] : null;
  const ref = rects[Math.min(slot, rects.length - 1)];
  const lx =
    slot === 0
      ? rects[0].left - 1
      : slot === items.length
        ? rects[items.length - 1].right - 1
        : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
  return { slot, before, rect: new DOMRect(lx, ref.top + 3, 3, Math.max(8, ref.height - 6)), shiftEl: before };
}

export function cancelTabDrag() {
  activeEnd?.();
}

export function startTabDrag<T>(down: PointerEvent, wrap: HTMLElement, opts: TabDragOptions<T>) {
  activeEnd?.();
  const startedAt = performance.now();
  const selectionAtDown = document.getSelection()?.type || "-";
  let dragging = false;
  let lastMoveAt = startedAt;
  let lastX = down.clientX;
  let lastY = down.clientY;
  let hint = "-";
  let hintWhy: string | null = null;

  const end = () => {
    if (activeEnd === end) activeEnd = null;
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", key);
    window.removeEventListener("blur", blur);
    document.removeEventListener("click", onClick, true);
    document.body.classList.remove("orca-dragging");
    wrap.classList.remove("dragging");
    clearShift();
    showDropHint(null);
    showGhost(null);
  };
  activeEnd = end;

  // One line per drag that passed the threshold, so that a drop that did not happen on a real machine can be traced (A-57, #2362). Taken before the handler runs: it redraws the panes.
  const snapshot = (e: Event) => {
    const pe = e instanceof PointerEvent ? e : null;
    const x = pe?.clientX ?? lastX;
    const y = pe?.clientY ?? lastY;
    const now = performance.now();
    return {
      x: whole(x),
      y: whole(y),
      ms: whole(now - startedAt),
      idle: whole(now - lastMoveAt),
      btn: pe === null ? "-" : String(pe.buttons),
      pt: pe?.pointerType || "-",
      trusted: e.isTrusted ? "1" : "0",
      extra: opts.logSnapshot?.(x, y) ?? [],
    };
  };

  const emit = (
    endKind: string,
    s: ReturnType<typeof snapshot>,
    drop: string,
    dropWhy: string | null,
    outcome: TabDragDropOutcome | null,
  ) => {
    const why = drop === "none" ? dropWhy : hint === "none" ? hintWhy : null;
    const pairs: [string, string | number][] = [
      ["end", endKind],
      ...s.extra,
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
      ...(opts.logAfter?.() ?? []),
      ["conn", wrap.isConnected ? 1 : 0],
      ...(outcome?.extra ?? []),
    ];
    const level = WARN_ENDS.has(endKind) || outcome?.warn === true ? "warn" : "info";
    const message = pairs.map(([k, v]) => `${k}=${v}`).join(" ").slice(0, 500);
    invoke("log_write", { level, source: "orca-tab-drag", message }).catch(() => {});
  };

  const stop = (endKind: string, e: Event) => {
    end();
    if (dragging) emit(endKind, snapshot(e), "-", null, null);
  };

  const release = (e: PointerEvent, by: "up" | "move") => {
    end();
    if (!dragging) return;
    // The click that follows the release would select the tab.
    const swallow = (c: Event) => c.stopPropagation();
    const lift = () => {
      window.removeEventListener("click", swallow, true);
      document.removeEventListener("pointerup", liftAfterUp, true);
      document.removeEventListener("pointerdown", lift, true);
    };
    const liftAfterUp = () => setTimeout(lift, 0);
    window.addEventListener("click", swallow, { capture: true, once: true });
    if (by === "up") setTimeout(lift, 0);
    else {
      // Not a timer from here: the real `pointerup` and its click come after this `pointermove`, in tasks of their own, so a timer can run first and the click would select the dragged tab. A new press means no click is coming.
      document.addEventListener("pointerup", liftAfterUp, { capture: true, once: true });
      document.addEventListener("pointerdown", lift, { capture: true, once: true });
    }
    const snap = snapshot(e);
    if (outsideWindow(e)) {
      if (opts.allowPopout?.() === true) opts.onPopout?.({ x: e.screenX, y: e.screenY });
      emit(`${by}-outside`, snap, "-", null, null);
      return;
    }
    const target = opts.targetAt(e.clientX, e.clientY);
    if (!isHit(target)) {
      emit(`${by}-none`, snap, "none", target?.why ?? null, null);
      return;
    }
    const outcome = opts.onDrop(target.data) ?? null;
    emit(`${by}-${target.kind}`, snap, target.kind, null, outcome);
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
      opts.onStart?.();
      document.body.classList.add("orca-dragging");
      wrap.classList.add("dragging");
    }
    lastMoveAt = performance.now();
    lastX = e.clientX;
    lastY = e.clientY;
    showGhost(ghost === null ? opts.title() : "", e, opts.allowPopout?.() === true);
    clearShift();
    if (outsideWindow(e)) {
      hint = "none";
      hintWhy = null;
      showDropHint(null);
      return;
    }
    const target = opts.targetAt(e.clientX, e.clientY);
    if (!isHit(target)) {
      hint = "none";
      hintWhy = target?.why ?? null;
      showDropHint(null);
      return;
    }
    hint = target.kind;
    hintWhy = null;
    if (target.shiftEl) {
      shiftedTab = target.shiftEl;
      shiftedTab.classList.add("shift-right");
    }
    showDropHint(target.rect, target.hint);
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
