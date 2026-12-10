import { CHEVRON_LEFT_SVG, CHEVRON_SVG, CLAUDE_SVG } from "../icons.js";
import { claudePaneHtml } from "./claude-pane.js";

const calendarSection = (attrs: string) => `    <section id="calendar"${attrs}>
      <div id="cal-bar" data-tauri-drag-region="deep">
        <button id="cal-today" class="text-btn">今日</button>
        <button id="cal-prev" class="icon-btn" aria-label="前の週">
          ${CHEVRON_LEFT_SVG}
        </button>
        <button id="cal-next" class="icon-btn" aria-label="次の週">
          ${CHEVRON_SVG}
        </button>
        <h1 id="cal-heading"><button id="cal-title" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="cal-month-pop"></button></h1>
        <span id="cal-slots-chip" class="chip" hidden><span id="cal-slots-count"></span><button id="cal-slots-clear" type="button" aria-label="候補を消す">✕</button></span>
        <button id="cal-bar-claude" class="icon-btn" aria-label="Claude に相談" aria-pressed="false">
          ${CLAUDE_SVG}
        </button>
      </div>
      <div id="cal-month-pop" role="dialog" aria-label="月のカレンダー" hidden></div>
      <div id="cal-frame">
        <aside id="cal-side" aria-label="カレンダー">
          <div id="cal-month"></div>
          <div id="cal-side-feed"></div>
        </aside>
        <div id="cal-main">
          <div id="cal-scroll">
            <div id="cal-top">
              <div id="cal-head" class="cal-row"></div>
              <div id="cal-allday" class="cal-row"></div>
            </div>
            <div id="cal-body"></div>
          </div>
        </div>
        ${claudePaneHtml({
          id: "cal-claude",
          restart: { id: "cal-claude-restart" },
          term: { id: "cal-claude-term" },
          split: { id: "cal-split", min: 30, max: 45, now: 30 },
          hidden: true,
        })}
      </div>
    </section>`;

export const calendarHtml = calendarSection(" hidden");
export const calendarPopoutHtml = calendarSection("");
