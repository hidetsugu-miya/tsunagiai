import { CALENDAR_SVG, CHECK_SVG, ICLOUD_SVG } from "../icons.js";
import { cardHeadHtml } from "./settings-shared.js";

export const settingsAccountsHtml = `      <section id="settings-panel-google" class="card" role="tabpanel" aria-labelledby="settings-tab-google">
        ${cardHeadHtml({ title: "Google", logo: { kind: "google", content: "G" }, help: { id: "google-help", label: "Google アカウントの追加方法" } })}
        <div id="google-accounts"></div>
        <div class="card-add">
          <button id="google-add" class="text-btn primary">アカウントを追加</button>
        </div>
      </section>
      <section id="settings-panel-icloud" class="card" role="tabpanel" aria-labelledby="settings-tab-icloud" hidden>
        ${cardHeadHtml({ title: "iCloud", logo: { kind: "icloud", content: ICLOUD_SVG }, help: { id: "icloud-help", label: "iCloud アカウントの追加方法" } })}
        <div id="icloud-accounts"></div>
        <form id="icloud-add" class="card-add">
          <input id="icloud-address" type="email" autocomplete="off" aria-label="iCloud のメールアドレス" placeholder="メールアドレス">
          <input id="icloud-password" type="password" autocomplete="off" aria-label="App 用パスワード" placeholder="App 用パスワード">
          <button id="icloud-add-button" class="text-btn primary">追加</button>
        </form>
      </section>
      <section id="settings-panel-calendar" class="card" role="tabpanel" aria-labelledby="settings-tab-calendar" hidden>
        ${cardHeadHtml({ title: "カレンダー", logo: { kind: "calendar", content: CALENDAR_SVG } })}
        <div id="calendar-items"></div>
      </section>
      <section id="settings-panel-todoist" class="card" role="tabpanel" aria-labelledby="settings-tab-todoist" hidden>
        ${cardHeadHtml({ title: "Todo", logo: { kind: "todoist", content: CHECK_SVG }, help: { id: "todoist-help", label: "Todo の接続方法" } })}
        <div class="item">
          <div class="who">
            <div class="item-name">接続先</div>
          </div>
          <div class="todo-provider-picks" role="group" aria-label="接続先">
            <button id="todo-provider-todoist" type="button" class="text-btn" aria-pressed="true">Todoist</button>
            <button id="todo-provider-custom" type="button" class="text-btn" aria-pressed="false">カスタム API</button>
          </div>
        </div>
        <div id="todoist-items"></div>
        <form id="todoist-add" class="card-add" hidden>
          <input id="todoist-token-input" type="password" autocomplete="off" aria-label="Todoist の API トークン" placeholder="API トークン">
          <button id="todoist-add-button" class="text-btn primary">追加</button>
        </form>
        <form id="todoist-custom-add" class="card-add" hidden>
          <input id="todoist-custom-endpoint-input" type="url" autocomplete="off" aria-label="カスタム API のエンドポイント URL" placeholder="エンドポイント URL">
          <input id="todoist-custom-token-input" type="password" autocomplete="off" aria-label="カスタム API の API キー" placeholder="API キー">
          <button id="todoist-custom-add-button" class="text-btn primary">追加</button>
        </form>
      </section>`;

export const settingsNotionHtml = `      <section id="settings-panel-notion" class="card" role="tabpanel" aria-labelledby="settings-tab-notion" hidden>
        ${cardHeadHtml({ title: "Notion", logo: { kind: "notion", content: "N" }, help: { id: "notion-help", label: "Notion のワークスペースの追加方法" } })}
        <div id="notion-accounts"></div>
        <div class="card-add">
          <button id="notion-add" class="text-btn primary">追加</button>
        </div>
      </section>`;
