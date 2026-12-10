import { SLACK_SVG } from "../icons.js";
import { cardHeadHtml } from "./settings-shared.js";

export const settingsSlackHtml = `      <div id="settings-panel-slack" role="tabpanel" aria-labelledby="settings-tab-slack" hidden>
      <section class="card">
        ${cardHeadHtml({ title: "Slack", logo: { kind: "slack", content: SLACK_SVG }, help: { id: "slack-help", label: "Slack の設定方法" } })}
        <div id="slack-workspaces"></div>
        <form id="slack-token" class="card-add">
          <input id="slack-token-input" type="password" autocomplete="off" aria-label="Slack の User OAuth Token" placeholder="User OAuth Token">
          <button class="text-btn">追加</button>
        </form>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "一覧に出さないチャンネル", extra: `<span id="slack-hidden-count" class="header-sub"></span>` })}
        <div id="slack-hidden"></div>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "リアルタイム更新", help: { id: "slack-socket-help", label: "リアルタイム更新の設定方法" } })}
        <div id="slack-socket-items"></div>
        <form id="slack-socket-form" class="card-add">
          <select id="slack-socket-team" aria-label="ワークスペース"></select>
          <input id="slack-socket-token" type="password" autocomplete="off" aria-label="Slack の App-Level Token" placeholder="App-Level Token">
          <button class="text-btn">登録</button>
        </form>
      </section>
      <section class="card">
        ${cardHeadHtml({ title: "Sentry", logo: { kind: "sentry", content: "S" }, help: { id: "sentry-help", label: "Sentry の設定方法" } })}
        <div id="sentry-items"></div>
        <form id="sentry-form" class="card-add">
          <select id="sentry-team" aria-label="ワークスペース"></select>
          <input id="sentry-token" type="password" autocomplete="off" aria-label="Sentry の Personal Token" placeholder="Personal Token">
          <button class="text-btn">追加</button>
        </form>
      </section>
      </div>`;
