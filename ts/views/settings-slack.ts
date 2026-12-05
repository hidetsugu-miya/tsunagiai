import { HELP_SVG, SLACK_SVG } from "../icons.js";

export const settingsSlackHtml = `      <div id="settings-panel-slack" role="tabpanel" aria-labelledby="settings-tab-slack" hidden>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo slack">${SLACK_SVG}</span>Slack
          </h2>
          <button id="slack-help" class="icon-btn" data-hint aria-label="Slack の設定方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="slack-workspaces"></div>
        <form id="slack-token" class="card-add">
          <input id="slack-token-input" type="password" autocomplete="off" aria-label="Slack の User OAuth Token" placeholder="User OAuth Token">
          <button class="text-btn">追加</button>
        </form>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>一覧に出さないチャンネル</h2>
          <span id="slack-hidden-count" class="header-sub"></span>
        </div>
        <div id="slack-hidden"></div>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>リアルタイム更新</h2>
          <button id="slack-socket-help" class="icon-btn" data-hint aria-label="リアルタイム更新の設定方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="slack-socket-items"></div>
        <form id="slack-socket-form" class="card-add">
          <select id="slack-socket-team" aria-label="ワークスペース"></select>
          <input id="slack-socket-token" type="password" autocomplete="off" aria-label="Slack の App-Level Token" placeholder="App-Level Token">
          <button class="text-btn">登録</button>
        </form>
      </section>
      <section class="card">
        <div class="card-head">
          <h2>
            <span class="logo sentry">S</span>Sentry
          </h2>
          <button id="sentry-help" class="icon-btn" data-hint aria-label="Sentry の設定方法" aria-expanded="false">
            ${HELP_SVG}
          </button>
        </div>
        <div id="sentry-items"></div>
        <form id="sentry-form" class="card-add">
          <select id="sentry-team" aria-label="ワークスペース"></select>
          <input id="sentry-token" type="password" autocomplete="off" aria-label="Sentry の Personal Token" placeholder="Personal Token">
          <button class="text-btn">追加</button>
        </form>
      </section>
      </div>`;
