import { BOT_SVG, CALENDAR_SVG, CHEVRON_SVG, CODE_SVG, DATABASE_SVG, INBOX_SVG, PLUS_SVG, SLACK_SVG, TASK_SVG, TICKET_SVG } from "../icons.js";

export const leftNavHtml = `<section class="feat-toggle" data-screen="orca">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="開発を折りたたむ" aria-expanded="true">${CHEVRON_SVG}</button>
    <button id="nav-orca" class="nav-item" type="button" aria-label="開発" aria-current="page">${CODE_SVG}<span class="nav-label">開発</span><span class="nav-count" aria-hidden="true" hidden></span></button>
    <button id="orca-group-add" class="icon-btn feat-add" type="button" aria-label="グループを追加">${PLUS_SVG}</button>
  </div>
  <div class="feat-body">
    <div id="orca-feed"></div>
    <div id="orca-bots">
      <div class="orca-bots-head">
        <button id="orca-bots-fold" class="orca-bots-title" type="button" aria-expanded="true" aria-label="ボットをたたむ">${BOT_SVG}<span>ボット</span><span class="orca-bots-chevron">${CHEVRON_SVG}</span></button>
        <span id="orca-bot-faces"></span>
        <button id="orca-bot-add" class="icon-btn feat-add" type="button" aria-label="ボットを作る">${PLUS_SVG}</button>
      </div>
      <div id="orca-bot-list"></div>
    </div>
  </div>
</section>
<section class="feat-toggle feat-fixed" data-screen="mail">
  <div class="feat-head">
    <button id="nav-mail" class="nav-item" type="button" aria-label="受信トレイ">${INBOX_SVG}<span class="nav-label">メール</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-mail-cards"></div></div>
</section>
<section class="feat-toggle feat-fixed" data-screen="calendar">
  <div class="feat-head">
    <button id="nav-calendar" class="nav-item" type="button" aria-label="カレンダー" disabled>${CALENDAR_SVG}<span class="nav-label">カレンダー</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-calendar-cards"></div></div>
</section>
<section class="feat-toggle feat-fixed" data-screen="todo">
  <div class="feat-head">
    <button id="nav-todo" class="nav-item" type="button" aria-label="Todo">${TASK_SVG}<span class="nav-label">Todo</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-todo-cards"></div></div>
</section>
<section class="feat-toggle feat-fixed" data-screen="slack">
  <div class="feat-head">
    <button id="nav-slack" class="nav-item" type="button" aria-label="Slack">${SLACK_SVG}<span class="nav-label">Slack</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-slack-cards"></div></div>
</section>
<section class="feat-toggle feat-fixed" data-screen="database">
  <div class="feat-head">
    <button id="nav-database" class="nav-item" type="button" aria-label="データベース">${DATABASE_SVG}<span class="nav-label">データベース</span></button>
  </div>
  <div class="feat-body"><div id="left-database-cards"></div></div>
</section>
<section class="feat-toggle feat-fixed" data-screen="jira">
  <div class="feat-head">
    <button id="nav-jira" class="nav-item" type="button" aria-label="Jira">${TICKET_SVG}<span class="nav-label">Jira</span></button>
  </div>
  <div class="feat-body"><div id="left-jira-cards"></div></div>
</section>`;
