import { ARCHIVE_FLAT_SVG, BACK_SVG, CLAUDE_SVG, CLIP_SVG, DOT_SVG, EDIT_SVG, EYE_SVG, SUMMARY_SVG, TODO_SVG, TRASH_SVG } from "../icons.js";

export const mailHtml = `    <div id="mail-screen" class="split-main side-off">
    <div id="mail-col">
    <header id="inbox-header" data-tauri-drag-region="deep" hidden>
      <h1>受信トレイ</h1>
      <button id="mail-compose" class="icon-btn" aria-label="作成">
        ${EDIT_SVG}
      </button>
    </header>
    <header id="new-mail-header" data-tauri-drag-region="deep" hidden>
      <button id="new-mail-back" class="icon-btn" aria-label="戻る">
        ${BACK_SVG}
      </button>
      <h1>新規メッセージ</h1>
      <button id="new-mail-discard" class="text-btn" type="button">破棄</button>
    </header>
    <div id="mail-area">
    <main id="main">
      <section id="login" hidden>
        <button id="login-button" type="button" class="text-btn primary">Google でログイン</button>
      </section>
      <div id="inbox-state" hidden></div>
      <div id="threads" hidden>
        <h2 id="unread-heading" hidden>${DOT_SVG}<span>未読</span><span id="unread-count"></span><button id="mail-mark-all" class="text-btn">すべて既読にする</button></h2>
        <ul id="unread-threads"></ul>
        <h2 id="read-heading">${EYE_SVG}既読</h2>
        <ul id="read-threads"></ul>
      </div>
      <section id="new-mail" hidden>
        <div class="mail-reply-row">
          <span class="mail-reply-key">差出人</span>
          <label class="mail-reply-mode"><select id="new-mail-from-select" aria-label="差出人" hidden></select></label>
          <span id="new-mail-from-text"></span>
        </div>
        <div class="mail-reply-row">
          <span class="mail-reply-key">宛先</span>
          <div id="new-mail-to-field" class="mail-reply-field"><input id="new-mail-to-input" class="mail-reply-input" aria-label="宛先を追加" autocomplete="off" spellcheck="false"></div>
          <span class="mail-reply-more"><button id="new-mail-cc-open" class="mail-reply-link" type="button">Cc</button><button id="new-mail-bcc-open" class="mail-reply-link" type="button">Bcc</button></span>
        </div>
        <div id="new-mail-cc-row" class="mail-reply-row" hidden>
          <span class="mail-reply-key">Cc</span>
          <div id="new-mail-cc-field" class="mail-reply-field"><input id="new-mail-cc-input" class="mail-reply-input" aria-label="Cc を追加" autocomplete="off" spellcheck="false"></div>
        </div>
        <div id="new-mail-bcc-row" class="mail-reply-row" hidden>
          <span class="mail-reply-key">Bcc</span>
          <div id="new-mail-bcc-field" class="mail-reply-field"><input id="new-mail-bcc-input" class="mail-reply-input" aria-label="Bcc を追加" autocomplete="off" spellcheck="false"></div>
        </div>
        <div class="mail-reply-row">
          <span class="mail-reply-key">件名</span>
          <input id="new-mail-subject" aria-label="件名" autocomplete="off">
        </div>
        <textarea id="new-mail-body" aria-label="本文"></textarea>
        <div id="new-mail-attach" class="mail-attach" hidden></div>
        <div id="new-mail-foot">
          <button id="new-mail-send" class="text-btn primary" type="button" disabled>送信</button>
          <button id="new-mail-attach-open" class="icon-btn" type="button" aria-label="ファイルを添付">${CLIP_SVG}</button>
          <button id="new-mail-undo" class="text-btn" type="button" hidden>元に戻す</button>
        </div>
      </section>
    </main>
    </div>
    </div>
    <div id="mail-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="詳細の幅" aria-valuemin="35" aria-valuemax="65" aria-valuenow="55" tabindex="0" hidden><span></span></div>
    <div id="mail-side" hidden>
      <div id="mail-tabbar" data-tauri-drag-region="deep" hidden>
        <div id="mail-tabs" role="tablist" aria-label="開いているメール"></div>
      </div>
      <div id="mail-pane" hidden>
        <section id="thread" hidden>
          <div id="thread-actions">
            <button id="thread-summary" class="icon-btn" aria-label="AI 要約" hidden>
              ${SUMMARY_SVG}
            </button>
            <button id="thread-todo" class="icon-btn" aria-label="Todo にする">
              ${TODO_SVG}
            </button>
            <button id="trash" class="icon-btn" aria-label="ゴミ箱へ移動">
              ${TRASH_SVG}
            </button>
            <button id="archive" class="icon-btn" aria-label="アーカイブ">
              ${ARCHIVE_FLAT_SVG}
            </button>
          </div>
          <div id="thread-head"><h2 id="thread-subject"></h2><span id="thread-label" class="label">受信トレイ</span></div>
          <div id="mail-summary" role="status" hidden></div>
          <div id="messages"></div>
          <div id="mail-reply" hidden>
            <div class="mail-reply-card">
              <div class="mail-reply-row">
                <label class="mail-reply-mode"><select id="mail-reply-mode" aria-label="返信の種類"><option value="one">返信</option><option value="all">全員に返信</option></select></label>
                <div id="mail-reply-to-field" class="mail-reply-field"><input id="mail-reply-to-input" class="mail-reply-input" aria-label="宛先を追加" autocomplete="off" spellcheck="false"></div>
                <span class="mail-reply-more"><button id="mail-reply-cc-open" class="mail-reply-link" type="button">Cc</button><button id="mail-reply-bcc-open" class="mail-reply-link" type="button">Bcc</button></span>
              </div>
              <div id="mail-reply-cc-row" class="mail-reply-row" hidden>
                <span class="mail-reply-key">Cc</span>
                <div id="mail-reply-cc-field" class="mail-reply-field"><input id="mail-reply-cc-input" class="mail-reply-input" aria-label="Cc を追加" autocomplete="off" spellcheck="false"></div>
              </div>
              <div id="mail-reply-bcc-row" class="mail-reply-row" hidden>
                <span class="mail-reply-key">Bcc</span>
                <div id="mail-reply-bcc-field" class="mail-reply-field"><input id="mail-reply-bcc-input" class="mail-reply-input" aria-label="Bcc を追加" autocomplete="off" spellcheck="false"></div>
              </div>
              <div id="mail-reply-body"></div>
              <div id="mail-reply-attach" class="mail-attach" hidden></div>
              <div class="mail-reply-foot">
                <button id="mail-reply-send" class="text-btn primary" type="button" disabled>送信</button>
                <button id="mail-reply-attach-open" class="icon-btn" type="button" aria-label="ファイルを添付">${CLIP_SVG}</button>
                <button id="mail-reply-discard" class="text-btn" type="button">破棄</button>
              </div>
            </div>
          </div>
        </section>
      </div>
      <div id="mail-tools" data-tauri-drag-region="deep" hidden>
        <button id="mail-tool-claude" class="icon-btn" aria-label="Claude に相談" aria-pressed="false">
          ${CLAUDE_SVG}
        </button>
      </div>
      <aside id="mail-claude" class="chat-pane" aria-label="Claude" hidden>
        <div id="mail-claude-ask">
          <p>Claude に相談しますか？</p>
          <button id="mail-claude-open" type="button" class="text-btn">相談する</button>
        </div>
        <div class="chat-head" hidden>
          ${CLAUDE_SVG}Claude
          <button id="mail-claude-restart" type="button" class="text-btn chat-clear">やり直す</button>
        </div>
        <div id="mail-claude-term" hidden></div>
      </aside>
    </div>
    </div>`;
