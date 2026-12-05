import type { MonthGrid } from "./bindings/MonthGrid";
import type { MonthDay } from "./bindings/MonthDay";
import { $, composing, tag } from "./dom.js";
import { addDays, isoDate, WEEKDAYS } from "./format.js";
import { CHEVRON_LEFT_SVG, CHEVRON_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { logError } from "./error-card.js";

const today = new Date();
let view = { year: today.getFullYear(), month: today.getMonth() + 1 };
let weekStart = "";
let first = 0;
let middleDay = today;
let drawnOn = "";
let pick: (date: string) => void = () => {};
// The calendars made, with what is redrawn in each. A read that began before a newer one must not draw over it.
const calendars: { title: HTMLElement; grid: HTMLElement }[] = [];
let seq = 0;

function dayButton(d: MonthDay, todayDate: string) {
  const b = tag("button", `cal-mini-day${d.inMonth ? "" : " other"}${d.date === todayDate ? " today" : ""}`, String(d.day));
  b.type = "button";
  b.dataset.date = d.date;
  const [, m, day] = d.date.split("-").map(Number);
  b.setAttribute("aria-label", `${m}月${day}日`);
  if (d.date === todayDate) b.setAttribute("aria-current", "date");
  b.onclick = () => pick(d.date);
  return b;
}

function rowsOf(grid: MonthGrid) {
  const todayDate = isoDate(new Date());
  const rows = [tag("div", "cal-mini-row")];
  rows[0].append(...grid.weekdays.map((w) => tag("span", "cal-mini-wd", WEEKDAYS[w])));
  for (let i = 0; i < grid.days.length; i += 7) {
    const week = grid.days.slice(i, i + 7);
    const row = tag("div", `cal-mini-row${week[0].date === weekStart ? " current" : ""}`);
    row.append(...week.map((d) => dayButton(d, todayDate)));
    rows.push(row);
  }
  return rows;
}

async function redraw() {
  const mine = ++seq;
  const text = `${view.year}年${view.month}月`;
  for (const c of calendars) c.title.textContent = text;
  try {
    const grid = await invoke("calendar_month", { year: view.year, month: view.month, firstDay: first });
    if (mine !== seq) return;
    drawnOn = isoDate(new Date());
    for (const c of calendars) c.grid.replaceChildren(...rowsOf(grid));
  } catch (e) {
    if (mine === seq) logError("calendar-month", e);
  }
}

function moveMonth(delta: number) {
  const at = new Date(view.year, view.month - 1 + delta, 1);
  view = { year: at.getFullYear(), month: at.getMonth() + 1 };
  redraw();
}

function navButton(label: string, svg: string, delta: number) {
  const b = tag("button", "icon-btn");
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.innerHTML = svg;
  b.onclick = () => moveMonth(delta);
  return b;
}

function monthCalendar() {
  const root = tag("div", "cal-mini");
  const title = tag("span", "cal-mini-title");
  const head = tag("div", "cal-mini-head");
  head.append(title, navButton("前の月", CHEVRON_LEFT_SVG, -1), navButton("次の月", CHEVRON_SVG, 1));
  const grid = tag("div", "cal-mini-grid");
  root.append(head, grid);
  calendars.push({ title, grid });
  return root;
}

const popOpen = () => !$("cal-month-pop").hidden;

export function closeMonthPop(restoreFocus = false) {
  if (!popOpen()) return;
  $("cal-month-pop").hidden = true;
  $("cal-title").setAttribute("aria-expanded", "false");
  if (restoreFocus) $("cal-title").focus({ preventScroll: true });
}

function openMonthPop() {
  const pop = $("cal-month-pop");
  const [bar, screen, title] = [$("cal-bar"), $("calendar"), $("cal-title")];
  pop.style.top = `${bar.offsetHeight}px`;
  pop.style.left = `${title.getBoundingClientRect().left - screen.getBoundingClientRect().left}px`;
  pop.hidden = false;
  title.setAttribute("aria-expanded", "true");
}

export function showCalendarMonth(start: string, middle: Date) {
  if (start === weekStart) return;
  weekStart = start;
  first = addDays(start, 0).getDay();
  middleDay = middle;
  view = { year: middle.getFullYear(), month: middle.getMonth() + 1 };
  redraw();
}

export function followCalendarWeek() {
  if (view.year === middleDay.getFullYear() && view.month === middleDay.getMonth() + 1) return;
  view = { year: middleDay.getFullYear(), month: middleDay.getMonth() + 1 };
  redraw();
}

export function refreshCalendarDay() {
  if (weekStart && drawnOn !== isoDate(new Date())) redraw();
}

export function initCalendarMonth(pickDate: (date: string) => void) {
  pick = (date) => {
    closeMonthPop(popOpen());
    pickDate(date);
  };
  $("cal-month").append(monthCalendar());
  $("cal-month-pop").append(monthCalendar());
  $("cal-title").onclick = () => (popOpen() ? closeMonthPop() : openMonthPop());
  document.addEventListener("pointerdown", (e) => {
    if (popOpen() && !(e.target as Element).closest("#cal-month-pop, #cal-title")) closeMonthPop();
  });
  document.addEventListener("keydown", (e) => {
    if (popOpen() && e.key === "Escape" && !composing(e)) closeMonthPop(true);
  });
}
