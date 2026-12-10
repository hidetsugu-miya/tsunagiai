import { settingsAccountsHtml, settingsNotionHtml } from "./settings-accounts.js";
import { settingsDevHtml } from "./settings-dev.js";
import { cardHeadHtml, tabListHtml } from "./settings-shared.js";
import { settingsSlackHtml } from "./settings-slack.js";
import { FONT_SVG, LOG_SVG, RELOAD_SVG, SIDEBAR_SVG, UPDATE_SVG } from "../icons.js";

const settingsTabsHtml = tabListHtml({
  id: "settings-tabs",
  label: "設定の項目",
  buttonClass: "tab",
  orientation: "vertical",
  tabs: [
    { id: "settings-tab-google", controls: "settings-panel-google", label: "Google" },
    { id: "settings-tab-icloud", controls: "settings-panel-icloud", label: "iCloud" },
    { id: "settings-tab-calendar", controls: "settings-panel-calendar", label: "カレンダー" },
    { id: "settings-tab-todoist", controls: "settings-panel-todoist", label: "Todo" },
    { id: "settings-tab-slack", controls: "settings-panel-slack", label: "Slack" },
    { id: "settings-tab-notion", controls: "settings-panel-notion", label: "Notion" },
    { id: "settings-tab-orca", controls: "settings-panel-orca", label: "開発" },
    { id: "settings-tab-menu", controls: "settings-panel-menu", label: "メニュー" },
    { id: "settings-tab-font", controls: "settings-panel-font", label: "フォント" },
    { id: "settings-tab-update", controls: "settings-panel-update", label: "アップデート", dot: true },
    { id: "settings-tab-log", controls: "settings-panel-log", label: "ログ" },
  ],
});

// The panels keep the order they had in index.html: the tab order and the tests that count a panel's cards follow it.
export const settingsHtml = `    <section id="settings" hidden>
      <aside id="settings-side">
        <div id="settings-head" data-tauri-drag-region="deep">
          <h1>設定</h1>
        </div>
        ${settingsTabsHtml}
      </aside>
      <div id="settings-main">
${settingsAccountsHtml}
${settingsSlackHtml}
${settingsNotionHtml}
${settingsDevHtml}
      <section id="settings-panel-menu" class="card" role="tabpanel" aria-labelledby="settings-tab-menu" hidden>
        ${cardHeadHtml({ title: "メニュー", logo: { kind: "orca", content: SIDEBAR_SVG }, help: { id: "menu-help", label: "メニューの説明" } })}
        <div id="menu-items"></div>
      </section>
      <section id="settings-panel-font" class="card" role="tabpanel" aria-labelledby="settings-tab-font" hidden>
        ${cardHeadHtml({ title: "画面ごとのフォント", logo: { kind: "orca", content: FONT_SVG }, help: { id: "font-help", label: "フォントの説明" } })}
        <div id="font-items"></div>
      </section>
      <section id="settings-panel-update" class="card" role="tabpanel" aria-labelledby="settings-tab-update" hidden>
        ${cardHeadHtml({
          title: "アップデート",
          logo: { kind: "update", content: UPDATE_SVG },
          extra: `<button id="update-recheck" class="icon-btn" type="button" aria-label="今すぐ確認">${RELOAD_SVG}</button>`,
          help: { id: "update-help", label: "アップデートの説明" },
        })}
        <div id="update-items"></div>
      </section>
      <section id="settings-panel-log" class="card log-card" role="tabpanel" aria-labelledby="settings-tab-log" hidden>
        ${cardHeadHtml({
          title: "ログ",
          logo: { kind: "orca", content: LOG_SVG },
          extra: `<div class="log-filters" role="group" aria-label="絞り込み">
            <button id="log-filter-all" type="button" class="text-btn" aria-pressed="true">すべて</button>
            <button id="log-filter-error" type="button" class="text-btn" aria-pressed="false">エラー</button>
            <button id="log-filter-warn" type="button" class="text-btn" aria-pressed="false">警告</button>
          </div>
          <button id="log-copy" type="button" class="text-btn">コピー</button>
          <button id="log-open-folder" type="button" class="text-btn">フォルダを開く</button>`,
        })}
        <div id="log-body"></div>
      </section>
      </div>
    </section>`;
