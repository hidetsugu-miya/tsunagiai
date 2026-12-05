import { BACK_SVG, CLAUDE_SVG, OPEN_SVG, ORCA_SVG, TODO_SVG } from "../icons.js";

export const slackHtml = `    <section id="slack-screen" class="split-main" hidden>
      <aside id="slack-side" aria-label="チャンネル">
        <div id="slack-side-feed"></div>
      </aside>
      <div id="slack-side-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="20" tabindex="0"><span></span></div>
      <div id="slack-pane">
        <section id="slack-list" hidden>
          <header id="slack-header" data-tauri-drag-region="deep">
            <h1>Slack</h1>
            <button id="slack-hidden-open" class="icon-btn" aria-label="一覧に出さないチャンネル"></button>
          </header>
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
              <button id="st-todo" class="icon-btn" aria-label="Todo にする" hidden>
                ${TODO_SVG}
              </button>
            </header>
            <div id="st-body">
              <div id="st-msgs"></div>
              <div id="st-note" role="status" hidden></div>
              <div id="st-card"></div>
            </div>
            <div id="st-reply">
              <div id="st-undo-bar" hidden>
                <button id="st-undo" class="text-btn" type="button">元に戻す</button>
              </div>
            </div>
          </div>
          <div id="reply-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="Claude の幅" aria-valuemin="33" aria-valuemax="50" aria-valuenow="33" tabindex="0"><span></span></div>
          <aside id="reply-chat" class="chat-pane split-chat" aria-label="Claude">
            <div class="chat-head">
              <div id="reply-tabs" role="tablist" aria-label="Claude と Orca">
                <button id="reply-tab-claude" class="chat-tab" role="tab" aria-selected="true" type="button">
                  ${CLAUDE_SVG}Claude
                </button>
                <button id="reply-tab-orca" class="chat-tab" role="tab" aria-selected="false" type="button">
                  ${ORCA_SVG}Orca
                </button>
              </div>
              <button id="reply-restart" type="button" class="text-btn chat-clear" hidden>やり直す</button>
            </div>
            <div id="reply-claude-ask">
              <p>Claude に相談しますか？</p>
              <button id="reply-claude-open" type="button" class="text-btn">相談する</button>
            </div>
            <div id="reply-term" hidden></div>
            <div id="st-orca" class="ho-pane ho-slack" hidden></div>
          </aside>
        </section>
      </div>
    </section>`;
