import type { AllDayItem } from "./bindings/AllDayItem";
import type { DirectoryPerson } from "./bindings/DirectoryPerson";
import type { Info } from "./bindings/Info";
import type { TimedItem } from "./bindings/TimedItem";
import type { Week } from "./bindings/Week";
import { renderGoogleCard } from "./accounts.js";
import { weekDrawn } from "./calendar-notice.js";
import { closeCreate, forgetOwnedCalendars, initCalendarCreate, openCreate, redrawDraft } from "./calendar-create.js";
import { bindAllDayDrag, bindTimedDrag } from "./calendar-drag.js";
import { initCalendarClaude } from "./calendar-claude.js";
import { drawSlots } from "./calendar-slots.js";
import { reloginAccount } from "./calendar-login.js";
import { bindEvent, closeDetail, endEvents, eventNode, startEvents } from "./calendar-detail.js";
import { closeMonthPop, followCalendarWeek, initCalendarMonth, refreshCalendarDay, showCalendarMonth } from "./calendar-month.js";
import { forgetGuestReads, drawGuestNotices, GUEST_LEFT, GUEST_SPAN, guestColor, guestWeek, loadGuestWeeks, OWN_SHARE, shownGuests } from "./calendar-guests.js";
import { forgetCalendarChoices, initCalendarSide, loadCalendarChoices } from "./calendar-side.js";
import { $, el } from "./dom.js";
import { addDays, avatarColor, hhmm, isoDate, pad2, WEEKDAYS } from "./format.js";
import { invoke } from "./ipc.js";
import { everyWhileOn } from "./menu-state.js";
import { currentScreen, setScreen } from "./nav.js";
import { logError, setNotice, setRelogin } from "./error-card.js";
import { noticeCalendarPopouts } from "./orca-popout.js";
import { onScreenChanged } from "./screen-bridge.js";
import { show } from "./view.js";

const HOUR_PX = 64;
// Keep in step with MIN_MINUTES in calendar.rs.
const MIN_EVENT_MIN = 20;
const TIME_MIN_WIDTH = 600;
const CAL_REFRESH_MS = 5 * 60 * 1000;
const DRAG_THRESHOLD_PX = 4;
const SLOT_STEP_MIN = 15;

// No week is fetched before it is known.
let firstDayRead: Promise<number> | null = null;

export function calendarFirstDay() {
  firstDayRead ??= invoke("calendar_first_day").catch((e) => {
    firstDayRead = null;
    throw e;
  });
  return firstDayRead;
}

let calDate = isoDate(new Date());
let calShown: Week | null = null;
let calSeq = 0;
const calCache = new Map<string, Week>();
const CAL_CACHE_MAX = 10;
// Not fetched weeks, so a draw from it is always followed by a fetch.
let keptWeeks: Promise<Week[]> | null = null;
// Bumped when the cache is dropped, so a fetch that began before cannot put its week back.
let calEpoch = 0;
let calRefresh = false;
const calAhead = new Set<string>();
let calScrolled = false;
let pendingOpen: Info | null = null;

function openPendingEvent() {
  const node = pendingOpen && eventNode(pendingOpen);
  if (!node) return;
  pendingOpen = null;
  node.scrollIntoView({ block: "nearest" });
  node.click();
}

// A week of today that is drawn already is not drawn again by the load that the screen starts, so the detail opens at once; otherwise it opens when the week is drawn.
export function openCalendarEvent(info: Info) {
  pendingOpen = info;
  calDate = isoDate(new Date());
  setScreen("calendar");
  if (calShown) openPendingEvent();
}

// The popup must not keep the old state until the calendar is opened; `dropKept` also forgets the weeks of the last run.
export function resetCalendar(dropKept: boolean) {
  dropWeeks();
  if (dropKept) keptWeeks = Promise.resolve([]);
  calRefresh = true;
  forgetCalendarChoices();
  forgetOwnedCalendars();
  forgetGuestReads();
}

function dropWeeks() {
  closeDetail();
  calCache.clear();
  calEpoch++;
  calShown = null;
}

// A week is told by its first day's date, which falls on the chosen weekday, so a week kept for another first day is never taken for one of this.
export async function setCalendarFirstDay(day: number) {
  await invoke("set_calendar_first_day", { firstDay: day });
  firstDayRead = Promise.resolve(day);
  // A load on its way would draw a week of the old first day.
  calSeq++;
  dropWeeks();
}

export const calendarNeedsLogin = (account: string) => calShown?.needsLogin.includes(account);

export const eventColor = (e: { color: string | null; account: string }) => e.color || avatarColor(e.account);
const CAL_NAME_MAX = 20;

const RESPONSE_CLASS: Record<string, string> = { declined: " declined", tentative: " tentative", needsAction: " needs-action" };
const responseClass = (response: string) => RESPONSE_CLASS[response] ?? "";

function eventButton(className: string, e: AllDayItem | TimedItem, weekStart: string) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  bindEvent(b, e, eventColor(e), e.day, weekStart);
  return b;
}

// A cache of an older version has no end: the day of the item stands for it.
const timedEndAt = (weekStart: string, e: TimedItem) => {
  const d = addDays(weekStart, e.day);
  d.setMinutes(e.endMin);
  return d.getTime();
};
const allDayEndAt = (weekStart: string, e: AllDayItem) => addDays(/^\d{4}-\d{2}-\d{2}$/.test(e.end) ? e.end : isoDate(addDays(weekStart, e.day)), 1).getTime();

// Counted by code point so an emoji is never split in half.
function cutName(name: string) {
  const chars = [...name];
  return chars.length > CAL_NAME_MAX ? `${chars.slice(0, CAL_NAME_MAX).join("")}…` : name;
}

function eventBox(e: TimedItem, weekStart: string) {
  const box = eventButton(`cal-event${responseClass(e.response)}`, e, weekStart);
  const share = shownGuests().length > 0 ? OWN_SHARE : 1;
  box.dataset.endAt = String(timedEndAt(weekStart, e));
  box.style.top = `${(e.startMin / 60) * HOUR_PX}px`;
  box.style.height = `${(Math.max(e.endMin - e.startMin, MIN_EVENT_MIN) / 60) * HOUR_PX - 1}px`;
  box.style.left = `${(e.left / 10) * share}%`;
  box.style.width = `${(e.width / 10) * share}%`;
  box.style.setProperty("--c", eventColor(e));
  box.title = `${e.summary}\n${e.account}`;
  box.append(el("cal-name", cutName(e.summary || "(件名なし)")));
  // Under 45 minutes has no room for a second line, so the title takes the only one.
  if (e.endMin - e.startMin < 45) box.classList.add("short");
  // A box narrower than this (side by side with others) has no room for the time; a long title would push it out of sight anyway.
  else if (e.width * share >= TIME_MIN_WIDTH) box.append(el("cal-time", `${hhmm(e.startMin)} - ${hhmm(e.endMin)}`));
  bindTimedDrag(box, e, weekStart, eventColor(e), () => loadCalendar());
  return box;
}

// Not a button: the detail of another person's event is not shown.
function guestBox(guest: DirectoryPerson, k: number, n: number, e: TimedItem, weekStart: string) {
  const box = el("cal-event cal-guest");
  box.dataset.guest = guest.email;
  box.dataset.endAt = String(timedEndAt(weekStart, e));
  const strip = GUEST_SPAN / n;
  box.style.top = `${(e.startMin / 60) * HOUR_PX}px`;
  box.style.height = `${(Math.max(e.endMin - e.startMin, MIN_EVENT_MIN) / 60) * HOUR_PX - 1}px`;
  box.style.left = `${GUEST_LEFT + k * strip + (e.left / 1000) * strip}%`;
  box.style.width = `${(e.width / 1000) * strip}%`;
  box.style.setProperty("--c", guestColor(guest));
  box.title = `${e.summary}\n${guest.name || guest.email}`;
  box.append(el("cal-name", cutName(e.summary)));
  // A guest's strip has no room for a second line.
  box.classList.add("short");
  // A press on it only closes an open detail (the detail closes on a press elsewhere, but not on a box).
  box.onclick = () => closeDetail();
  return box;
}

function guestChip(guest: DirectoryPerson, e: AllDayItem, weekStart: string) {
  const c = el("cal-chip cal-guest", e.summary || "(件名なし)");
  c.dataset.guest = guest.email;
  c.dataset.endAt = String(allDayEndAt(weekStart, e));
  c.style.setProperty("--c", guestColor(guest));
  c.title = `${e.summary}\n${guest.name || guest.email}`;
  c.onclick = () => closeDetail();
  return c;
}

function allDayChip(e: AllDayItem, weekStart: string) {
  const c = eventButton(`cal-chip${responseClass(e.response)}`, e, weekStart);
  c.dataset.endAt = String(allDayEndAt(weekStart, e));
  c.textContent = e.summary || "(件名なし)";
  c.style.setProperty("--c", eventColor(e));
  c.title = `${e.summary}\n${e.account}`;
  bindAllDayDrag(c, e, weekStart, eventColor(e), () => loadCalendar());
  return c;
}

function drawPast() {
  const now = Date.now();
  document.querySelectorAll<HTMLElement>("[data-end-at]").forEach((n) => {
    n.classList.toggle("past", Number(n.dataset.endAt) <= now);
  });
}

function drawNow() {
  document.querySelectorAll(".cal-now").forEach((n) => {
    n.remove();
  });
  const shown = calShown;
  if (!shown) return;
  const now = new Date();
  const day = [0, 1, 2, 3, 4, 5, 6].find((i) => isoDate(addDays(shown.weekStart, i)) === isoDate(now));
  if (day === undefined) return;
  const top = `${((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX}px`;
  const line = el("cal-now cal-now-line");
  const label = el("cal-now cal-now-label", `${now.getHours()}:${pad2(now.getMinutes())}`);
  line.style.top = label.style.top = top;
  // Children of #cal-body: the time gutter, then the seven day columns.
  $("cal-body").children[day + 1].append(line);
  $("cal-body").firstElementChild!.append(label);
}

let weekNotices = new Set<string>();

function drawWeekNotices() {
  const texts = new Map<string, string>();
  const week = $("calendar").hidden ? null : calShown;
  if (week) {
    for (const [a, message] of Object.entries(week.failed)) texts.set(`calendar:failed:${a}`, `${a} の予定の読み込みに失敗しました: ${message}`);
    for (const [i, message] of week.calendarFailed.entries()) texts.set(`calendar:list:${i}`, message);
  }
  for (const key of weekNotices) if (!texts.has(key)) setNotice(key, null);
  for (const [key, text] of texts) setNotice(key, { text });
  weekNotices = new Set(texts.keys());
}

function bindSlotDrag(col: HTMLElement, weekStart: string, day: number) {
  col.onpointerdown = (e) => {
    if (e.button !== 0 || e.target !== col) return;
    const rect = col.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const snapFloor = (y: number) => Math.max(0, Math.min(24 * 60 - SLOT_STEP_MIN, Math.floor(((y - rect.top) / HOUR_PX) * 60 / SLOT_STEP_MIN) * SLOT_STEP_MIN));
    const snapRound = (y: number) => Math.max(0, Math.min(24 * 60, Math.round(((y - rect.top) / HOUR_PX) * 60 / SLOT_STEP_MIN) * SLOT_STEP_MIN));
    const anchorMin = snapFloor(startY);
    let dragging = false;
    let fromMin = anchorMin;
    let toMin = Math.min(24 * 60, anchorMin + 60);
    let preview: HTMLElement | null = null;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
      preview?.remove();
      preview = null;
    };
    const drawPreview = () => {
      if (!preview) {
        preview = el("cal-draft cal-drag-preview");
        preview.style.setProperty("--c", "var(--accent)");
        col.append(preview);
      }
      const len = Math.max(toMin - fromMin, MIN_EVENT_MIN);
      preview.style.setProperty("--s", String(fromMin));
      preview.style.setProperty("--d", String(len));
      preview.replaceChildren(el("", "(件名なし)"), el("cal-draft-time", `${hhmm(fromMin)} - ${hhmm(toMin)}`));
    };
    const onMove = (me: PointerEvent) => {
      if (!dragging && Math.hypot(me.clientX - startX, me.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      me.preventDefault();
      const cur = snapRound(me.clientY);
      fromMin = Math.min(anchorMin, cur);
      toMin = Math.max(fromMin + SLOT_STEP_MIN, Math.max(anchorMin, cur));
      drawPreview();
    };
    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === "Escape" && dragging) {
        ke.preventDefault();
        cleanup();
      }
    };
    const onUp = () => {
      const wasDragging = dragging;
      const s = fromMin;
      const end = toMin;
      cleanup();
      if (wasDragging) {
        openCreate(weekStart, day, false, s, end);
      } else {
        openCreate(weekStart, day, false, Math.floor((startY - rect.top) / HOUR_PX) * 60);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
  };
}

function renderWeek(w: Week) {
  calShown = w;
  startEvents();
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w.weekStart, i));
  const todayIndex = days.findIndex((d) => isoDate(d) === isoDate(new Date()));
  const mark = <N extends HTMLElement>(node: N, i: number) => {
    if (i === todayIndex) node.classList.add("today");
    return node;
  };
  $("cal-title").textContent = `${days[3].getFullYear()}年${days[3].getMonth() + 1}月`;
  showCalendarMonth(w.weekStart, days[3]);
  $("cal-head").replaceChildren(
    el("cal-gutter"),
    ...days.map((d, i) => {
      const cell = mark(el("cal-day", `${WEEKDAYS[d.getDay()]} `), i);
      cell.append(el("cal-date", String(d.getDate())));
      return cell;
    }),
  );
  const guests = shownGuests().flatMap((g, k) => {
    const week = guestWeek(g, w.weekStart);
    return week ? [{ g, k, week }] : [];
  });
  $("cal-allday").replaceChildren(
    el("cal-allday-label", "終日"),
    ...days.map((_, i) => {
      const cell = el("cal-cell");
      cell.onclick = (e) => e.target === cell && openCreate(w.weekStart, i, true, 0);
      cell.append(...w.allDay.filter((e) => e.day === i).map((e) => allDayChip(e, w.weekStart)));
      for (const { g, week } of guests) cell.append(...week.allDay.filter((e) => e.day === i).map((e) => guestChip(g, e, w.weekStart)));
      return cell;
    }),
  );
  const gutter = el("cal-gutter");
  for (let h = 1; h < 24; h++) {
    const label = el("cal-hour", `${h}:00`);
    label.style.top = `${h * HOUR_PX}px`;
    gutter.append(label);
  }
  $("cal-body").replaceChildren(
    gutter,
    ...days.map((_, i) => {
      const col = el("cal-col");
      bindSlotDrag(col, w.weekStart, i);
      // Drawn from the lowest layer, so a box that starts later is above the ones it overlaps (and the selected box, which has its own z-index, stays above all).
      col.append(...w.timed.filter((e) => e.day === i).sort((a, b) => a.layer - b.layer).map((e) => eventBox(e, w.weekStart)));
      for (const { g, k, week } of guests) col.append(...week.timed.filter((e) => e.day === i).sort((a, b) => a.layer - b.layer).map((e) => guestBox(g, k, shownGuests().length, e, w.weekStart)));
      return col;
    }),
  );
  drawNow();
  drawPast();
  setRelogin("calendar", w.needsLogin, (a) => `${a} はカレンダーを読むため再ログインが必要です`, reloginAccount);
  endEvents();
  drawWeekNotices();
  redrawDraft(w.weekStart);
  drawSlots(w.weekStart);
  renderGoogleCard();
  if (!calScrolled) {
    // Two hours before now at the top (11:00 shows from 9:00); a little less keeps the hour label whole.
    $("cal-scroll").scrollTop = Math.max(0, (new Date().getHours() - 2) * HOUR_PX - 12);
    calScrolled = true;
  }
  openPendingEvent();
  // The week of today is the week of the notices of C-8 too, so they do not read it again.
  if (todayIndex >= 0) weekDrawn(w);
}

// Keep in step with week_start in calendar.rs.
const weekKey = (iso: string, first: number) => isoDate(addDays(iso, -((addDays(iso, 0).getDay() + 7 - first) % 7)));

async function fetchWeek(date: string, first: number, refresh: boolean) {
  const epoch = calEpoch;
  refresh ||= calRefresh;
  calRefresh = false;
  const week = await invoke("calendar_week", { date, firstDay: first, refresh });
  if (epoch === calEpoch) {
    calCache.delete(week.weekStart);
    calCache.set(week.weekStart, week);
    while (calCache.size > CAL_CACHE_MAX) calCache.delete(calCache.keys().next().value!);
  }
  return week;
}

function prefetchAround(key: string, first: number) {
  for (const k of [isoDate(addDays(key, -7)), isoDate(addDays(key, 7))]) {
    if (calCache.has(k) || calAhead.has(k)) continue;
    calAhead.add(k);
    fetchWeek(k, first, false)
      .catch(() => {})
      .finally(() => calAhead.delete(k));
  }
}

async function showKeptWeek(key: string, seq: number) {
  keptWeeks ??= invoke("calendar_cached").catch(() => []);
  const kept = (await keptWeeks).find((w) => w.weekStart === key);
  if (!kept || seq !== calSeq || calShown?.weekStart === key) return;
  renderWeek(kept);
  $("calendar").classList.remove("loading");
}

export async function loadCalendar(refresh = false, follow = false, ahead = true) {
  const seq = ++calSeq;
  let first: number;
  try {
    first = await calendarFirstDay();
  } catch (e) {
    if (seq === calSeq) logError("calendar", e);
    return;
  }
  if (seq !== calSeq) return;
  const key = weekKey(calDate, first);
  if (follow && calShown?.weekStart === key) followCalendarWeek();
  loadGuestWeeks(key, first);
  const kept = calCache.get(key);
  if (kept) {
    if (calShown?.weekStart !== key) renderWeek(kept);
  } else {
    $("calendar").classList.add("loading");
    showKeptWeek(key, seq);
  }
  try {
    const week = await fetchWeek(calDate, first, refresh);
    if (seq === calSeq) {
      if (JSON.stringify(week) !== JSON.stringify(calShown)) renderWeek(week);
      // Only the week on the screen: a week read ahead is not what the windows of an event wait for.
      noticeCalendarPopouts();
      if (ahead) prefetchAround(key, first);
    }
  } catch (e) {
    if (seq === calSeq) logError("calendar", e);
  } finally {
    if (seq === calSeq) {
      $("calendar").classList.remove("loading");
      pendingOpen = null;
    }
    // After the week, whose fetch lists the calendars again when they are stale, so this read finds them kept.
    loadCalendarChoices(refresh);
  }
}

// The window of the calendar tab (A-57) draws the week with no screen to show.
export function showCalendarFeature() {
  calScrolled = false;
  closeMonthPop();
  refreshCalendarDay();
  loadCalendar();
}

export function showCalendar() {
  calScrolled = false;
  closeMonthPop();
  refreshCalendarDay();
  show("calendar");
  loadCalendar();
}

// How long after the last change of the choice the week is fetched again, so a run of changes fetches once.
const CHOICE_FETCH_MS = 300;
let choiceTimer: ReturnType<typeof setTimeout> | undefined;

function weeksChanged(ahead: boolean) {
  dropWeeks();
  keptWeeks = Promise.resolve([]);
  clearTimeout(choiceTimer);
  choiceTimer = setTimeout(() => (currentScreen() === "calendar" || !$("calendar").hidden) && loadCalendar(false, false, ahead), CHOICE_FETCH_MS);
}

const choiceChanged = () => weeksChanged(true);

// C-6: the calendars do not change, so the list of C-4 stays.
const eventChangedByClaude = () => weeksChanged(false);

function shownChangedByClaude() {
  forgetCalendarChoices();
  choiceChanged();
}

const guestsChanged = (weekStart: string | null) => {
  if (calShown && (weekStart === null || weekStart === calShown.weekStart)) renderWeek(calShown);
};

const moveWeek = (date: string) => {
  closeDetail();
  closeCreate();
  calDate = date;
  loadCalendar(false, true);
};

export function initCalendar() {
  new MutationObserver(() => {
    drawWeekNotices();
    drawGuestNotices();
  }).observe($("calendar"), { attributes: true, attributeFilter: ["hidden"] });
  initCalendarSide(choiceChanged, guestsChanged);
  initCalendarMonth(moveWeek);
  initCalendarClaude();
  onScreenChanged("calendar", eventChangedByClaude);
  onScreenChanged("calendar-shown", shownChangedByClaude);
  initCalendarCreate(() => loadCalendar());
  $("cal-prev").onclick = () => moveWeek(isoDate(addDays(calDate, -7)));
  $("cal-next").onclick = () => moveWeek(isoDate(addDays(calDate, 7)));
  $("cal-today").onclick = () => moveWeek(isoDate(new Date()));
  $("calendar").style.setProperty("--hour", `${HOUR_PX}px`);
  everyWhileOn("calendar", () => (currentScreen() === "calendar" || !$("calendar").hidden) && !document.hidden && loadCalendar(true), CAL_REFRESH_MS);
  everyWhileOn(
    "calendar",
    () => {
      if (currentScreen() !== "calendar" && $("calendar").hidden) return;
      drawNow();
      drawPast();
      refreshCalendarDay();
    },
    60000,
  );
}
