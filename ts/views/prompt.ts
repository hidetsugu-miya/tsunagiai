import { BACK_SVG, CLAUDE_SVG, LOCK_SVG } from "../icons.js";

export const promptHtml = `    <section id="prompt" hidden>
      <header data-tauri-drag-region="deep">
        <button id="prompt-back" class="icon-btn" aria-label="戻る">
          ${BACK_SVG}
        </button>
        <h1>Todo の要約プロンプト</h1>
        <span id="prompt-status" class="status warn" hidden>未保存の変更</span>
        <span class="grow"></span>
        <button id="prompt-undo" type="button" class="text-btn" hidden>元に戻す</button>
        <button id="prompt-reset" class="text-btn">デフォルトに戻す</button>
        <button id="prompt-save" class="text-btn primary">保存</button>
      </header>
      <div id="prompt-main">
        <div id="prompt-edit">
          <div>
            <div class="prompt-label">${LOCK_SVG}固定（編集できません）</div>
            <pre id="prompt-fixed"></pre>
          </div>
          <div class="prompt-body-box">
            <label class="prompt-label" for="prompt-body">編集できる指示</label>
            <textarea id="prompt-body" spellcheck="false"></textarea>
          </div>
          <div>
            <div class="prompt-label">${LOCK_SVG}固定（編集できません）</div>
            <pre id="prompt-fixed-after"></pre>
          </div>
        </div>
        <aside id="prompt-chat" class="chat-pane" aria-label="Claude と編集">
          <div class="chat-head">
            ${CLAUDE_SVG}
            Claude と編集
            <button id="prompt-restart" type="button" class="text-btn chat-clear">やり直す</button>
          </div>
          <div id="prompt-term"></div>
        </aside>
      </div>
    </section>`;
