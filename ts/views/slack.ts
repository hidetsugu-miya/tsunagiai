import { BACK_SVG, CLAUDE_SVG, OPEN_SVG } from "../icons.js";

// The window of the Slack tab (A-57) has no button to the settings and no Claude pane, so it is made without them.
const slackSection = (popout: boolean) => `    <section id="slack-screen" class="split-main"${popout ? "" : " hidden"}>
      <aside id="slack-side" aria-label="チャンネル">
        <div id="slack-side-feed"></div>
      </aside>
      <div id="slack-side-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="20" tabindex="0"><span></span></div>
      <div id="slack-pane">
        <section id="slack-list"${popout ? "" : " hidden"}>
          <header id="slack-header" data-tauri-drag-region="deep">
            <h1>Slack</h1>
${popout ? "" : `            <button id="slack-hidden-open" class="icon-btn" aria-label="一覧に出さないチャンネル"></button>
`}          </header>
          <span id="slack-pending" class="header-sub" hidden></span>
          <div id="slack-feed"></div>
        </section>
        <section id="slack-channel" hidden>
          <header id="sc-head" data-tauri-drag-region="deep">
            <h1><span id="sc-ic"></span><span id="sc-name"></span><small id="sc-team"></small></h1>
          </header>
          <div id="sc-feed"></div>
          <div id="sc-reply">
          </div>
        </section>
        <section id="slack-thread" class="split-main" hidden>
          <div id="st-detail">
            <header id="st-head" data-tauri-drag-region="deep">
              <button id="st-back" class="icon-btn" aria-label="戻る">
                ${BACK_SVG}
              </button>
              <h1><span id="st-channel"></span><small id="st-team"></small></h1>
              <a id="st-open" class="icon-btn" aria-label="Slack で開く">
                ${OPEN_SVG}
              </a>
${popout ? "" : `              <button id="st-claude" class="icon-btn" type="button" aria-label="Claude に相談" aria-pressed="false">
                ${CLAUDE_SVG}
              </button>
`}            </header>
            <div id="st-body">
              <div id="st-msgs"></div>
              <div id="st-note" role="status" hidden></div>
            </div>
            <div id="st-reply">
              <div id="st-undo-bar" hidden>
                <button id="st-undo" class="text-btn" type="button">元に戻す</button>
              </div>
            </div>
          </div>
${popout ? "" : `          <div id="reply-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="Claude の幅" aria-valuemin="33" aria-valuemax="50" aria-valuenow="33" tabindex="0" hidden><span></span></div>
          <aside id="reply-chat" class="chat-pane split-chat" aria-label="Claude" hidden>
            <div class="chat-head">
              ${CLAUDE_SVG}Claude
              <button id="reply-restart" type="button" class="text-btn chat-clear">やり直す</button>
            </div>
            <div id="reply-term"></div>
          </aside>
`}        </section>
      </div>
    </section>`;

export const slackHtml = slackSection(false);
export const slackWindowHtml = slackSection(true);
