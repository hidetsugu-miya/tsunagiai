// A-46, A-57: the calendar tab shown in a window of its own: the week, the detail, the creation of an event and the Claude pane, with no left sidebar.
// The week is drawn by `calendar.ts` with the ids of the calendar screen, so its CSS draws this too; it reads and refreshes the week itself.
import { initCalendar, showCalendarFeature as drawCalendar } from "./calendar.js";
import { closeCalendarClaude } from "./calendar-claude.js";
import { $ } from "./dom.js";
import { calendarPopoutHtml } from "./views/calendar.js";

let mounted = false;

export function showCalendarFeature() {
  if (!mounted) {
    mounted = true;
    $("popout-feature").innerHTML = calendarPopoutHtml;
    initCalendar();
    window.addEventListener("beforeunload", closeCalendarClaude);
    window.addEventListener("pagehide", closeCalendarClaude);
  }
  drawCalendar();
}
