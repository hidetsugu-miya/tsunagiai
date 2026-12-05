import { AGENT_SVG, CLAUDE_SVG, FILE_SVG, HELP_SVG, MONITOR_SVG, PALETTE_SVG, RELOAD_SVG, SERVER_PC_SVG } from "../icons.js";

export const settingsDevHtml = `      <div id="settings-panel-claude" role="tabpanel" aria-labelledby="settings-tab-claude" hidden>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo claude">${CLAUDE_SVG}</span>Claude
          </h2>
          <button id="claude-recheck" class="icon-btn" aria-label="状態を確かめ直す">
            ${RELOAD_SVG}
          </button>
          <button id="claude-help" class="icon-btn" data-hint aria-label="Claude の設定方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="claude-items" role="radiogroup" aria-label="接続方式"></div>
        <form id="claude-key" class="card-add" hidden>
          <input id="claude-key-input" type="password" autocomplete="off" aria-label="API キー" placeholder="API キー">
          <button class="text-btn primary">確認して保存</button>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>モデルと effort</h2></div>
        <div id="claude-models"></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>プロンプト</h2></div>
        <div id="claude-prompt"></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>AI 使用量</h2></div>
        <div id="claude-ai-usage"></div>
      </section>
      </div>
      <div id="settings-panel-antigravity" role="tabpanel" aria-labelledby="settings-tab-antigravity" hidden>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo antigravity">${AGENT_SVG}</span>Antigravity の接続
          </h2>
          <button id="antigravity-recheck" type="button" class="text-btn">確認する</button>
          <button id="antigravity-help" type="button" class="icon-btn" data-hint aria-label="Antigravity の設定方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="antigravity-items"></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>AI 使用量</h2></div>
        <div id="antigravity-ai-usage"></div>
      </section>
      </div>
      <div id="settings-panel-orca" role="tabpanel" aria-labelledby="settings-tab-orca" hidden>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo orca">${PALETTE_SVG}</span>ターミナルの配色
          </h2>
          <button id="terminal-theme-help" class="icon-btn" data-hint aria-label="ターミナルの配色の説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="terminal-theme-items"></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo orca">${FILE_SVG}</span>エディタ
          </h2>
          <button id="editor-help" class="icon-btn" data-hint aria-label="エディタの説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="editor-items"></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo orca">${SERVER_PC_SVG}</span>サーバーを置いた PC
          </h2>
          <button id="formation-consent-help" class="icon-btn" data-hint aria-label="サーバーを置いた PC の説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="formation-consent-items"></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo orca">${MONITOR_SVG}</span>このマシンの Orca
          </h2>
          <button id="orca-pairing-help" class="icon-btn" data-hint aria-label="このマシンの Orca の説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="orca-pairing-items"></div>
        <form id="orca-pairing-form" class="card-add">
          <input id="orca-pairing-link" type="password" aria-label="ペアリングリンク" placeholder="ペアリングリンク" autocomplete="off" spellcheck="false">
          <button id="orca-pairing-save" class="text-btn primary">保存</button>
        </form>
      </section>
      </div>`;
