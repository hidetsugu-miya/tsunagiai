// A-46, A-57: the calendar tab shown in a window of its own: the week, the detail and the creation of an event, with no left sidebar and no Claude pane.
// The week is drawn by `calendar.ts` with the ids of the calendar screen, so its CSS draws this too; it reads and refreshes the week itself.
import { initCalendar, showCalendarFeature as drawCalendar } from "./calendar.js";
import { $ } from "./dom.js";
import { calendarPopoutHtml } from "./views/calendar.js";

let mounted = false;

export function showCalendarFeature() {
  if (!mounted) {
    mounted = true;
    $("popout-feature").innerHTML = calendarPopoutHtml;
    initCalendar();
  }
  drawCalendar();
}
