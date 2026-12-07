import { CALENDAR_SVG, CHEVRON_SVG, CODE_SVG, DATABASE_SVG, EDIT_SVG, INBOX_SVG, PLUS_SVG, SLACK_SVG, TASK_SVG } from "../icons.js";

export const leftNavHtml = `<section class="feat-toggle" data-screen="orca">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="開発を折りたたむ" aria-expanded="true">${CHEVRON_SVG}</button>
    <button id="nav-orca" class="nav-item" type="button" aria-label="開発">${CODE_SVG}<span class="nav-label">開発</span><span class="nav-count" aria-hidden="true" hidden></span></button>
    <button id="orca-list-plus" class="icon-btn feat-plus" type="button" aria-label="プロジェクトを開く" aria-haspopup="menu">${PLUS_SVG}</button>
  </div>
  <div class="feat-body"><div id="orca-feed"></div></div>
</section>
<section class="feat-toggle" data-screen="mail">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="メールを折りたたむ" aria-expanded="true">${CHEVRON_SVG}</button>
    <button id="nav-mail" class="nav-item" type="button" aria-label="受信トレイ" aria-current="page">${INBOX_SVG}<span class="nav-label">メール</span><span class="nav-count" aria-hidden="true" hidden></span><span class="nav-count nav-count-read" aria-hidden="true" hidden></span></button>
    <button id="left-mail-compose" class="icon-btn feat-plus" type="button" aria-label="作成">${EDIT_SVG}</button>
  </div>
  <div class="feat-body"><div id="left-mail-cards"></div></div>
</section>
<section class="feat-toggle folded" data-screen="calendar">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="カレンダーを開く" aria-expanded="false">${CHEVRON_SVG}</button>
    <button id="nav-calendar" class="nav-item" type="button" aria-label="カレンダー" disabled>${CALENDAR_SVG}<span class="nav-label">カレンダー</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-calendar-cards"></div></div>
</section>
<section class="feat-toggle folded" data-screen="todo">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="Todo を開く" aria-expanded="false">${CHEVRON_SVG}</button>
    <button id="nav-todo" class="nav-item" type="button" aria-label="Todo">${TASK_SVG}<span class="nav-label">Todo</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-todo-cards"></div></div>
</section>
<section class="feat-toggle" data-screen="slack">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="Slack を折りたたむ" aria-expanded="true">${CHEVRON_SVG}</button>
    <button id="nav-slack" class="nav-item" type="button" aria-label="Slack">${SLACK_SVG}<span class="nav-label">Slack</span><span class="nav-count" aria-hidden="true" hidden></span></button>
  </div>
  <div class="feat-body"><div id="left-slack-cards"></div></div>
</section>
<section class="feat-toggle folded" data-screen="database">
  <div class="feat-head">
    <button class="icon-btn feat-fold" type="button" aria-label="データベースを開く" aria-expanded="false">${CHEVRON_SVG}</button>
    <button id="nav-database" class="nav-item" type="button" aria-label="データベース">${DATABASE_SVG}<span class="nav-label">データベース</span></button>
  </div>
  <div class="feat-body"><div id="left-database-cards"></div></div>
</section>`;
