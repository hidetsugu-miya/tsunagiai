import { CHEVRON_LEFT_SVG, CHEVRON_SVG, CLAUDE_SVG } from "../icons.js";

// The window of the calendar tab (A-57) has no Claude pane, so it is made without the button and the pane.
const calendarSection = (attrs: string, claude: boolean) => `    <section id="calendar"${attrs}>
      <div id="cal-bar" data-tauri-drag-region="deep">
        <button id="cal-today" class="text-btn">今日</button>
        <button id="cal-prev" class="icon-btn" aria-label="前の週">
          ${CHEVRON_LEFT_SVG}
        </button>
        <button id="cal-next" class="icon-btn" aria-label="次の週">
          ${CHEVRON_SVG}
        </button>
        <h1 id="cal-heading"><button id="cal-title" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="cal-month-pop"></button></h1>
        <span id="cal-slots-chip" class="chip" hidden><span id="cal-slots-count"></span><button id="cal-slots-clear" type="button" aria-label="候補を消す">✕</button></span>${
          claude
            ? `
        <button id="cal-bar-claude" class="icon-btn" aria-label="Claude に相談" aria-pressed="false">
          ${CLAUDE_SVG}
        </button>`
            : ""
        }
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
        </div>${
          claude
            ? `
        <div id="cal-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="Claude の幅" aria-valuemin="30" aria-valuemax="45" aria-valuenow="30" tabindex="0" hidden><span></span></div>
        <aside id="cal-claude" class="chat-pane" aria-label="Claude" hidden>
          <div class="chat-head">
            ${CLAUDE_SVG}Claude
            <button id="cal-claude-restart" type="button" class="text-btn chat-clear">やり直す</button>
          </div>
          <div id="cal-claude-term"></div>
        </aside>`
            : ""
        }
      </div>
    </section>`;

export const calendarHtml = calendarSection(" hidden", true);
export const calendarPopoutHtml = calendarSection("", false);
