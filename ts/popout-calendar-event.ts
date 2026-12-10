// A-46, C-2: the tab of an event shown in a window of its own: the detail of the popover, with no edit or delete.
// The page reads the week that holds the event from the weeks the screen kept (`calendar_cached`), and only when none holds that day (a window just opened or restored) once with `calendar_week` with no refresh, so Google is not asked again for each notice. It reads when it opens and when the screen tells it that it has read the week it shows (`calendarRead`); it draws again only when the event changed, and asks for the close of its window when the week no longer has the event.
import type { Info } from "./bindings/Info";
import type { PopoutCalendarEvent } from "./bindings/PopoutCalendarEvent";
import type { Week } from "./bindings/Week";
import { eventColor } from "./calendar.js";
import { detailRows, detailTitle } from "./calendar-detail.js";
import { $, tag } from "./dom.js";
import { addDays, isoDate } from "./format.js";
import { invoke } from "./ipc.js";

export interface CalendarEventPage {
  fail: (e: unknown) => void;
  named: (name: string) => void;
  gone: () => void;
}

let current: { event: PopoutCalendarEvent; page: CalendarEventPage } | null = null;
let drawn: string | null = null;
let readCount = 0;

// The page of the window has no section for it in `popout.html`, so it is made here.
export function mountCalendarEvent() {
  const node = tag("div");
  node.id = "popout-calendar-event";
  node.hidden = true;
  $("popout-main").append(node);
}

function draw(info: Info, page: CalendarEventPage) {
  const color = eventColor(info);
  const built = JSON.stringify([info, color]);
  if (built === drawn) return;
  drawn = built;
  const pop = tag("div", "cal-pop");
  pop.style.setProperty("--c", color);
  const title = tag("div", "cal-pop-title");
  title.append(...detailTitle(info));
  const head = tag("div", "cal-pop-head");
  head.append(tag("span", "cal-pop-dot"), title);
  pop.append(head, ...detailRows(info));
  $("popout-calendar-event").replaceChildren(pop);
  page.named(info.summary || "(件名なし)");
}

async function weekOf(event: PopoutCalendarEvent): Promise<Week> {
  const kept = (await invoke("calendar_cached").catch((): Week[] => [])).find((w) => w.weekStart <= event.date && event.date < isoDate(addDays(w.weekStart, 7)));
  if (kept) return kept;
  const first = await invoke("calendar_first_day");
  return invoke("calendar_week", { date: event.date, firstDay: first, refresh: false });
}

async function read() {
  if (current === null) return;
  const { event, page } = current;
  const seq = ++readCount;
  try {
    const week = await weekOf(event);
    if (seq !== readCount) return;
    const found = [...week.allDay, ...week.timed].find((e) => e.account === event.account && e.calendarId === event.calendarId && e.eventId === event.eventId);
    if (found) return draw(found, page);
    // A week that could not be read tells nothing about the event.
    if (week.failed[event.account] !== undefined || week.needsLogin.includes(event.account) || week.calendarFailed.length > 0) return;
    page.gone();
  } catch (e) {
    if (seq === readCount) page.fail(e);
  }
}

export function showCalendarEvent(event: PopoutCalendarEvent, page: CalendarEventPage) {
  const same = current !== null && JSON.stringify(current.event) === JSON.stringify(event);
  current = { event, page };
  if (same) return;
  drawn = null;
  $("popout-calendar-event").replaceChildren();
  void read();
}

export const rereadCalendarEvent = () => void read();
