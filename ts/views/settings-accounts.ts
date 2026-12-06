import { CALENDAR_SVG, CHECK_SVG, HELP_SVG, ICLOUD_SVG } from "../icons.js";

export const settingsAccountsHtml = `      <section id="settings-panel-google" class="card" role="tabpanel" aria-labelledby="settings-tab-google">
        <div class="card-head">
          <h2>
            <span class="logo google">G</span>Google
          </h2>
          <button id="google-help" class="icon-btn" data-hint aria-label="Google アカウントの追加方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="google-accounts"></div>
        <div class="card-add">
          <button id="google-add" class="text-btn primary">アカウントを追加</button>
        </div>
      </section>
      <section id="settings-panel-icloud" class="card" role="tabpanel" aria-labelledby="settings-tab-icloud" hidden>
        <div class="card-head">
          <h2>
            <span class="logo icloud">${ICLOUD_SVG}</span>iCloud
          </h2>
          <button id="icloud-help" class="icon-btn" data-hint aria-label="iCloud アカウントの追加方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="icloud-accounts"></div>
        <form id="icloud-add" class="card-add">
          <input id="icloud-address" type="email" autocomplete="off" aria-label="iCloud のメールアドレス" placeholder="メールアドレス">
          <input id="icloud-password" type="password" autocomplete="off" aria-label="App 用パスワード" placeholder="App 用パスワード">
          <button id="icloud-add-button" class="text-btn primary">追加</button>
        </form>
      </section>
      <section id="settings-panel-calendar" class="card" role="tabpanel" aria-labelledby="settings-tab-calendar" hidden>
        <div class="card-head">
          <h2>
            <span class="logo calendar">${CALENDAR_SVG}</span>カレンダー
          </h2>
        </div>
        <div id="calendar-items"></div>
      </section>
      <section id="settings-panel-todoist" class="card" role="tabpanel" aria-labelledby="settings-tab-todoist" hidden>
        <div class="card-head">
          <h2>
            <span class="logo todoist">${CHECK_SVG}</span>Todo
          </h2>
          <button id="todoist-help" class="icon-btn" type="button" data-hint aria-label="Todo の接続方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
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
        <div class="card-head">
          <h2>
            <span class="logo notion">N</span>Notion
          </h2>
          <button id="notion-help" class="icon-btn" data-hint aria-label="Notion のワークスペースの追加方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="notion-accounts"></div>
        <div class="card-add">
          <button id="notion-add" class="text-btn primary">追加</button>
        </div>
      </section>`;
