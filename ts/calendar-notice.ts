// What was pressed is saved in `calendar-notices.json` until each event ends, so dismissed cards do not come back after a restart.
import type { EventNotice } from "./bindings/EventNotice";
import type { Week } from "./bindings/Week";
import { accountList } from "./accounts.js";
import { calendarFirstDay, openCalendarEvent } from "./calendar.js";
import { $, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { card, logError } from "./error-card.js";
import { addDays, hhmm, isoDate } from "./format.js";
import { CLOSE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { screenOn, whileOn } from "./menu-state.js";
import { setNavCount } from "./view.js";

const TICK_MS = 60_000;
const READ_TICKS = 5;
// Keep in step with NOTICE_LEAD_MIN in calendar.rs.
const AHEAD_MS = 5 * 60_000;

let week: Week | null = null;
let readAt = 0;
let readDay = "";
let readFor = "";
let reading = false;
let nextWeek: Week | null = null;
let nextFor = "";
// Bumped by every draw, so that an answer that comes late is not drawn over a newer one.
let drawSeq = 0;
const pressed = new Set<string>();
let pressedLoaded: Promise<void> | null = null;
// A card is drawn in the calendar section of the left pane while the pane is open, and at the bottom right while it is closed (C-8).
type Place = "left" | "float";
type Shown = { root: HTMLElement; when: HTMLElement; n: EventNotice; at: Place };
const cards = new Map<string, Shown>();

const placeNow = (): Place => (document.body.classList.contains("list-closed") ? "float" : "left");

function loadPressed(): Promise<void> {
  pressedLoaded ??= invoke("calendar_notices_pressed")
    .then((keys) => {
      for (const key of keys) pressed.add(key);
    })
    .catch((e) => {
      logError("calendar-notice", e);
    });
  return pressedLoaded;
}

const tickMs = () => periodMs("calendarNotice", TICK_MS);
// An event is told by its account, calendar, ID, start and stage, so an event moved to another time is a new one, and a card closed in the 5-minute stage appears again in the 1-minute stage.
const keyOf = ({ event: e, stage }: EventNotice) => `${e.account}\n${e.calendarId}\n${e.eventId}\n${e.start}\n${stage}`;

const leftText = ({ minutes, started }: EventNotice) => (!started ? `${minutes} 分後` : minutes === 0 ? "開始" : `開始から ${minutes} 分`);

const whenText = (n: EventNotice) => `${leftText(n)} · ${hhmm(n.event.startMin)}–${hhmm(n.event.endMin)}`;

const whenOf = ({ at }: { at: Place }, n: EventNotice) => (at === "left" ? leftText(n) : whenText(n));

const showCount = () => setNavCount("nav-calendar", cards.size, "カレンダー", "予定");

function press(key: string, end: string) {
  pressed.add(key);
  cards.get(key)?.root.remove();
  cards.delete(key);
  showCount();
  if (end) void invoke("calendar_notice_press", { key, end }).catch((e) => logError("calendar-notice", e));
}

function openNoticeEvent(n: EventNotice) {
  press(keyOf(n), n.event.end);
  openCalendarEvent(n.event);
}

function makeCard(key: string, n: EventNotice): Shown {
  const e = n.event;
  const actions = tag("div", "event-card-actions");
  if (e.meetUrl) {
    const join = tag("a", "text-btn primary event-card-join", "参加");
    join.href = e.meetUrl;
    join.onclick = () => press(key, e.end);
    actions.append(join);
  }
  const open = tag("button", "text-btn", "予定を開く");
  open.type = "button";
  open.onclick = () => openNoticeEvent(n);
  actions.append(open);
  const { root, close } = card(whenText(n), [tag("div", "event-card-title", e.summary || "(件名なし)"), actions], "event-card");
  root.setAttribute("role", "status");
  const when = root.querySelector<HTMLElement>(".error-card-text")!;
  when.classList.add("event-card-when");
  close.onclick = () => press(key, e.end);
  return { root, when, n, at: "float" };
}

// A button never holds a button, so the join link and the close button sit beside the one that opens the event, as in the cards of the mail and Slack.
function makeLeftCard(key: string, n: EventNotice): Shown {
  const e = n.event;
  const root = tag("div", "left-item-card");
  root.setAttribute("role", "status");
  const shown: Shown = { root, when: tag("span", "left-item-date event-notice-left", leftText(n)), n, at: "left" };
  const open = tag("button", "left-item-open");
  open.type = "button";
  const head = tag("span", "left-item-head");
  head.append(tag("span", "left-item-title", e.summary || "(件名なし)"), shown.when);
  open.append(head, tag("span", "left-item-sub", `${hhmm(e.startMin)}–${hhmm(e.endMin)}`));
  open.onclick = () => openNoticeEvent(shown.n);
  root.append(open);
  if (e.meetUrl) {
    const join = tag("a", "text-btn primary event-notice-join", "参加");
    join.href = e.meetUrl;
    join.onclick = () => press(key, e.end);
    const row = tag("div", "event-notice-join-row");
    row.append(join);
    root.append(row);
  }
  const close = tag("button", "left-item-act event-notice-close");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.onclick = () => press(key, e.end);
  const actions = tag("div", "left-item-actions");
  actions.append(close);
  root.append(actions);
  const section = $("left-calendar-cards").closest<HTMLElement>(".feat-toggle");
  if (section?.classList.contains("folded")) section.querySelector<HTMLButtonElement>(".feat-fold")?.click();
  $("left-calendar-cards").prepend(root);
  return shown;
}

const build = (key: string, n: EventNotice, at: Place) => (at === "left" ? makeLeftCard(key, n) : makeCard(key, n));

// The pane was opened or closed: the cards move to the place that is shown now, with no read and no sound.
function replace() {
  const at = placeNow();
  for (const [key, c] of cards) {
    if (c.at === at) continue;
    c.root.remove();
    cards.set(key, build(key, c.n, at));
  }
}

// The timed events of the week after the one read, when 5 minutes ahead is in it: those of its first minutes are told of at the end of the day before.
async function nextTimed() {
  if (!week) return [];
  const first = isoDate(addDays(week.weekStart, 7));
  if (isoDate(new Date(Date.now() + AHEAD_MS)) < first) return [];
  if (nextFor !== first) {
    nextFor = first;
    try {
      nextWeek = await invoke("calendar_week", { date: first, firstDay: await calendarFirstDay(), refresh: false });
    } catch (e) {
      nextFor = "";
      logError("calendar-notice", e);
      return [];
    }
  }
  return nextWeek?.timed ?? [];
}

async function draw() {
  if (!screenOn("calendar")) return;
  const seq = ++drawSeq;
  const ready = loadPressed();
  const accounts = accountList();
  const events = [...(week?.timed ?? []), ...(await nextTimed())].filter((e) => accounts.includes(e.account));
  if (seq !== drawSeq) return;
  let found: EventNotice[] = [];
  if (events.length > 0) {
    try {
      found = await invoke("calendar_notices", { events, nowMs: Date.now() });
    } catch (e) {
      if (seq === drawSeq) logError("calendar-notice", e);
      return;
    }
  }
  await ready;
  if (seq !== drawSeq) return;
  const due = found.filter((n) => !pressed.has(keyOf(n)));
  const keys = new Set(due.map(keyOf));
  for (const [key, c] of cards) {
    if (keys.has(key)) continue;
    c.root.remove();
    cards.delete(key);
  }
  replace();
  const at = placeNow();
  let sound = false;
  for (const n of due) {
    const key = keyOf(n);
    const kept = cards.get(key);
    if (kept) {
      kept.when.textContent = whenOf(kept, n);
      kept.n = n;
    } else {
      cards.set(key, build(key, n, at));
      if (!n.started) sound = true;
    }
  }
  if (sound) void invoke("calendar_notice_sound").catch((e) => logError("calendar-notice", e));
  showCount();
}

async function read(accounts: string) {
  reading = true;
  readFor = accounts;
  readAt = Date.now();
  readDay = isoDate(new Date());
  nextFor = "";
  try {
    const fetched = await invoke("calendar_week", { date: readDay, firstDay: await calendarFirstDay(), refresh: false });
    // The calendar was turned off while the week was being read: the answer is dropped.
    if (screenOn("calendar")) week = fetched;
  } catch (e) {
    logError("calendar-notice", e);
  } finally {
    reading = false;
  }
  await draw();
}

// The calendar screen drew a week that holds today (`calendar_week` of the screen): it is the week of today as read now, so the clock of the next read starts from it.
export function weekDrawn(w: Week) {
  week = w;
  readAt = Date.now();
  readDay = isoDate(new Date());
  readFor = accountList().join("\n");
  nextFor = "";
}

export function syncCalendarNotice() {
  if (!screenOn("calendar")) return;
  const accounts = accountList();
  if (accounts.length === 0) {
    week = null;
    readFor = "";
  } else if (!reading && !document.hidden) {
    const joined = accounts.join("\n");
    if (joined !== readFor || readDay !== isoDate(new Date()) || Date.now() - readAt >= READ_TICKS * tickMs()) {
      void read(joined);
      return;
    }
  }
  void draw();
}

const onVisible = () => !document.hidden && syncCalendarNotice();

// Turning it off forgets the week, so a late answer draws nothing.
export function initCalendarNotice() {
  let timer: number | null = null;
  whileOn(
    "calendar",
    () => {
      timer = window.setInterval(syncCalendarNotice, tickMs());
      document.addEventListener("visibilitychange", onVisible);
      document.addEventListener("list-toggle", replace);
      syncCalendarNotice();
    },
    () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("list-toggle", replace);
      drawSeq++;
      week = null;
      nextWeek = null;
      readFor = "";
      nextFor = "";
      readAt = 0;
      for (const c of cards.values()) c.root.remove();
      cards.clear();
      showCount();
    },
  );
}
