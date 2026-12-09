import { FILE_SVG, HELP_SVG, MONITOR_SVG, PALETTE_SVG, SERVER_PC_SVG } from "../icons.js";

export const settingsDevHtml = `      <div id="settings-panel-orca" role="tabpanel" aria-labelledby="settings-tab-orca" hidden>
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
