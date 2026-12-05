import { settingsAccountsHtml, settingsNotionHtml } from "./settings-accounts.js";
import { settingsDevHtml } from "./settings-dev.js";
import { settingsSlackHtml } from "./settings-slack.js";
import { FONT_SVG, HELP_SVG, LOG_SVG, RELOAD_SVG, SIDEBAR_SVG, UPDATE_SVG } from "../icons.js";

// The panels keep the order they had in index.html: the tab order and the tests that count a panel's cards follow it.
export const settingsHtml = `    <section id="settings" hidden>
      <aside id="settings-side">
        <div id="settings-head" data-tauri-drag-region="deep">
          <h1>設定</h1>
        </div>
        <div id="settings-tabs" role="tablist" aria-label="設定の項目" aria-orientation="vertical">
          <button id="settings-tab-google" class="tab" role="tab" aria-controls="settings-panel-google" aria-selected="true">Google</button>
          <button id="settings-tab-icloud" class="tab" role="tab" aria-controls="settings-panel-icloud" aria-selected="false" tabindex="-1">iCloud</button>
          <button id="settings-tab-calendar" class="tab" role="tab" aria-controls="settings-panel-calendar" aria-selected="false" tabindex="-1">カレンダー</button>
          <button id="settings-tab-todoist" class="tab" role="tab" aria-controls="settings-panel-todoist" aria-selected="false" tabindex="-1">Todoist</button>
          <button id="settings-tab-slack" class="tab" role="tab" aria-controls="settings-panel-slack" aria-selected="false" tabindex="-1">Slack</button>
          <button id="settings-tab-notion" class="tab" role="tab" aria-controls="settings-panel-notion" aria-selected="false" tabindex="-1">Notion</button>
          <button id="settings-tab-claude" class="tab" role="tab" aria-controls="settings-panel-claude" aria-selected="false" tabindex="-1">Claude</button>
          <button id="settings-tab-antigravity" class="tab" role="tab" aria-controls="settings-panel-antigravity" aria-selected="false" tabindex="-1">Antigravity</button>
          <button id="settings-tab-orca" class="tab" role="tab" aria-controls="settings-panel-orca" aria-selected="false" tabindex="-1">開発</button>
          <button id="settings-tab-menu" class="tab" role="tab" aria-controls="settings-panel-menu" aria-selected="false" tabindex="-1">メニュー</button>
          <button id="settings-tab-font" class="tab" role="tab" aria-controls="settings-panel-font" aria-selected="false" tabindex="-1">フォント</button>
          <button id="settings-tab-update" class="tab" role="tab" aria-controls="settings-panel-update" aria-selected="false" tabindex="-1">アップデート<span class="tab-dot" hidden></span></button>
          <button id="settings-tab-log" class="tab" role="tab" aria-controls="settings-panel-log" aria-selected="false" tabindex="-1">ログ</button>
        </div>
      </aside>
      <div id="settings-main">
${settingsAccountsHtml}
${settingsSlackHtml}
${settingsNotionHtml}
${settingsDevHtml}
      <section id="settings-panel-menu" class="card" role="tabpanel" aria-labelledby="settings-tab-menu" hidden>
        <div class="card-head">
          <h2>
            <span class="logo orca">${SIDEBAR_SVG}</span>メニュー
          </h2>
          <button id="menu-help" class="icon-btn" data-hint aria-label="メニューの説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="menu-items"></div>
      </section>
      <section id="settings-panel-font" class="card" role="tabpanel" aria-labelledby="settings-tab-font" hidden>
        <div class="card-head">
          <h2>
            <span class="logo orca">${FONT_SVG}</span>画面ごとのフォント
          </h2>
          <button id="font-help" class="icon-btn" data-hint aria-label="フォントの説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="font-items"></div>
      </section>
      <section id="settings-panel-update" class="card" role="tabpanel" aria-labelledby="settings-tab-update" hidden>
        <div class="card-head">
          <h2>
            <span class="logo update">${UPDATE_SVG}</span>アップデート
          </h2>
          <button id="update-recheck" class="icon-btn" aria-label="今すぐ確認">
            ${RELOAD_SVG}
          </button>
          <button id="update-help" class="icon-btn" data-hint aria-label="アップデートの説明" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="update-items"></div>
      </section>
      <section id="settings-panel-log" class="card log-card" role="tabpanel" aria-labelledby="settings-tab-log" hidden>
        <div class="card-head">
          <h2>
            <span class="logo orca">${LOG_SVG}</span>ログ
          </h2>
          <div class="log-filters" role="group" aria-label="絞り込み">
            <button id="log-filter-all" type="button" class="text-btn" aria-pressed="true">すべて</button>
            <button id="log-filter-error" type="button" class="text-btn" aria-pressed="false">エラー</button>
            <button id="log-filter-warn" type="button" class="text-btn" aria-pressed="false">警告</button>
          </div>
          <button id="log-copy" type="button" class="text-btn">コピー</button>
          <button id="log-open-folder" type="button" class="text-btn">フォルダを開く</button>
        </div>
        <div id="log-body"></div>
      </section>
      </div>
    </section>`;
