import type { AllDayItem } from "./bindings/AllDayItem";
import type { Info } from "./bindings/Info";
import type { TimedItem } from "./bindings/TimedItem";
import { closeCreate, rfc3339, writeRelogin } from "./calendar-create.js";
import { closeDetail } from "./calendar-detail.js";
import { $, el } from "./dom.js";
import { showFailure } from "./error-card.js";
import { addDays, hhmm, isoDate, pad2 } from "./format.js";
import { invoke } from "./ipc.js";

const HOUR_PX = 64;
const MIN_EVENT_MIN = 20;
const STEP_MIN = 15;
const DRAG_THRESHOLD_PX = 4;

let justDragged = false;
let resetTimer: ReturnType<typeof setTimeout> | undefined;

export function consumeDragged() {
  if (!justDragged) return false;
  justDragged = false;
  clearTimeout(resetTimer);
  return true;
}

function markDragged() {
  justDragged = true;
  clearTimeout(resetTimer);
  resetTimer = setTimeout(() => {
    justDragged = false;
  }, 0);
}

function hhmm2(min: number) {
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

function rfcAt(date: string, minutes: number) {
  if (minutes >= 24 * 60) {
    const extraDays = Math.floor(minutes / (24 * 60));
    const rem = minutes % (24 * 60);
    return rfc3339(isoDate(addDays(date, extraDays)), hhmm2(rem));
  }
  return rfc3339(date, hhmm2(minutes));
}

async function saveMoved(info: Info, allDay: boolean, start: string, end: string, onChanged: () => Promise<void> | void, restore: () => void) {
  try {
    const saved = await invoke("calendar_update_event", {
      event: {
        eventId: info.eventId,
        account: info.account,
        calendarId: info.calendarId,
        title: info.summary,
        allDay,
        start,
        end,
        guests: info.guests,
        meet: info.meetUrl !== null,
        description: info.description ?? "",
      },
    });
    if (saved === null) {
      writeRelogin(info.account, `${info.account} は予定を書き換えるため再ログインが必要です`);
      return;
    }
    await onChanged();
  } catch (err) {
    showFailure("calendar-edit", err);
  } finally {
    restore();
  }
}

function hitColumn(containerId: string, clientX: number, fallback: number) {
  const children = [...$(containerId).children].slice(1);
  for (let i = 0; i < children.length; i++) {
    const r = children[i].getBoundingClientRect();
    if (clientX >= r.left && clientX <= r.right) return i;
  }
  return fallback;
}

function isMultiDayTimed(item: TimedItem) {
  const from = new Date(item.start);
  const to = new Date(item.end);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return false;
  // An event ending exactly at 00:00 of the next day is drawn as a single day (up to 24:00).
  const adjustedEnd = new Date(to.getTime() - 1);
  return isoDate(from) !== isoDate(adjustedEnd);
}

export function bindTimedDrag(box: HTMLElement, item: TimedItem, weekStart: string, color: string, onChanged: () => Promise<void> | void) {
  if (!item.editable || isMultiDayTimed(item)) return;
  box.classList.add("cal-draggable");
  const handle = el("cal-resize-handle");
  box.append(handle);

  box.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const resizing = e.target === handle;
    const startX = e.clientX;
    const startY = e.clientY;
    const boxRect = box.getBoundingClientRect();
    const offsetY = startY - boxRect.top;
    const origDay = item.day;
    const origStart = item.startMin;
    const origEnd = item.endMin;
    const duration = Math.max(origEnd - origStart, STEP_MIN);

    let dragging = false;
    let targetDay = origDay;
    let targetStart = origStart;
    let targetEnd = origEnd;
    let ghost: HTMLElement | null = null;

    const cleanupListeners = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
    };
    const restore = () => {
      ghost?.remove();
      ghost = null;
      box.classList.remove("dragging");
    };
    const drawGhost = () => {
      const col = $("cal-body").children[targetDay + 1] as HTMLElement | undefined;
      if (!col) return;
      if (!ghost) {
        ghost = el("cal-draft cal-drag-ghost");
        ghost.style.setProperty("--c", color);
      }
      const len = Math.max(targetEnd - targetStart, MIN_EVENT_MIN);
      ghost.style.setProperty("--s", String(targetStart));
      ghost.style.setProperty("--d", String(len));
      ghost.replaceChildren(el("", item.summary || "(件名なし)"), el("cal-draft-time", `${hhmm(targetStart)} - ${hhmm(targetEnd)}`));
      if (ghost.parentElement !== col) col.append(ghost);
    };
    const onMove = (me: PointerEvent) => {
      if (!dragging && Math.hypot(me.clientX - startX, me.clientY - startY) < DRAG_THRESHOLD_PX) return;
      if (!dragging) {
        dragging = true;
        closeDetail();
        closeCreate();
        box.classList.add("dragging");
      }
      me.preventDefault();
      if (resizing) {
        const col = $("cal-body").children[origDay + 1] as HTMLElement | undefined;
        if (!col) return;
        const rawEnd = ((me.clientY - col.getBoundingClientRect().top) / HOUR_PX) * 60;
        const snapped = Math.round(rawEnd / STEP_MIN) * STEP_MIN;
        targetDay = origDay;
        targetStart = origStart;
        targetEnd = Math.max(origStart + STEP_MIN, Math.min(24 * 60, snapped));
      } else {
        targetDay = hitColumn("cal-body", me.clientX, targetDay);
        const col = $("cal-body").children[targetDay + 1] as HTMLElement | undefined;
        if (!col) return;
        const rawStart = ((me.clientY - col.getBoundingClientRect().top - offsetY) / HOUR_PX) * 60;
        const snapped = Math.round(rawStart / STEP_MIN) * STEP_MIN;
        targetStart = Math.max(0, Math.min(24 * 60 - duration, snapped));
        targetEnd = targetStart + duration;
      }
      drawGhost();
    };
    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === "Escape" && dragging) {
        ke.preventDefault();
        cleanupListeners();
        restore();
      }
    };
    const onUp = () => {
      cleanupListeners();
      if (!dragging) return;
      markDragged();
      if (targetDay === origDay && targetStart === origStart && targetEnd === origEnd) {
        restore();
        return;
      }
      const date = isoDate(addDays(weekStart, targetDay));
      saveMoved(item, false, rfcAt(date, targetStart), rfcAt(date, targetEnd), onChanged, restore);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
  });
}

export function bindAllDayDrag(chip: HTMLElement, item: AllDayItem, _weekStart: string, color: string, onChanged: () => Promise<void> | void) {
  if (!item.editable) return;
  chip.classList.add("cal-draggable");

  chip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const origDay = item.day;
    let dragging = false;
    let targetDay = origDay;
    let ghost: HTMLElement | null = null;

    const cleanupListeners = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
    };
    const restore = () => {
      ghost?.remove();
      ghost = null;
      chip.classList.remove("dragging");
    };
    const drawGhost = () => {
      const cell = $("cal-allday").children[targetDay + 1] as HTMLElement | undefined;
      if (!cell) return;
      if (!ghost) {
        ghost = el("cal-draft cal-draft-chip cal-drag-ghost", item.summary || "(件名なし)");
        ghost.style.setProperty("--c", color);
      }
      if (ghost.parentElement !== cell) cell.append(ghost);
    };
    const onMove = (me: PointerEvent) => {
      if (!dragging && Math.hypot(me.clientX - startX, me.clientY - startY) < DRAG_THRESHOLD_PX) return;
      if (!dragging) {
        dragging = true;
        closeDetail();
        closeCreate();
        chip.classList.add("dragging");
      }
      me.preventDefault();
      targetDay = hitColumn("cal-allday", me.clientX, targetDay);
      drawGhost();
    };
    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === "Escape" && dragging) {
        ke.preventDefault();
        cleanupListeners();
        restore();
      }
    };
    const onUp = () => {
      cleanupListeners();
      if (!dragging) return;
      markDragged();
      const delta = targetDay - origDay;
      if (delta === 0) {
        restore();
        return;
      }
      const nextStart = isoDate(addDays(item.start, delta));
      const nextEnd = isoDate(addDays(item.end, delta));
      saveMoved(item, true, nextStart, nextEnd, onChanged, restore);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
  });
}
