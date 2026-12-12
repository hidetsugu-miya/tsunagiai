import { CLOSE_SVG, MORE_SVG, PLUS_SVG, SEARCH_SVG } from "../icons.js";

const todoDetailSection = (hidden: boolean) => `<section id="todo-detail"${hidden ? " hidden" : ""}></section>`;

const todoSection = (hidden: boolean) => `    <section id="todo" class="split-main"${hidden ? " hidden" : ""}>
      <aside id="todo-nav" aria-label="プロジェクト">
        <div id="todo-nav-head" data-tauri-drag-region="deep">
          <div id="todo-search" role="search" hidden>
            ${SEARCH_SVG}
            <input id="todo-search-input" type="text" autocomplete="off" spellcheck="false" aria-label="タスクを検索">
            <button id="todo-search-clear" class="icon-btn" type="button" aria-label="検索を消す" hidden>
              ${CLOSE_SVG}
            </button>
          </div>
        </div>
        <div id="todo-projects"></div>
      </aside>
      <div id="todo-nav-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="20" tabindex="0"><span></span></div>
      <div id="todo-work" class="split-main">
        <div id="todo-body">
          <header data-tauri-drag-region="deep">
            <h1 id="todo-title">今日</h1>
            <div id="todo-completed-filters" hidden></div>
            <button id="todo-project-more" class="icon-btn" type="button" aria-label="プロジェクトの操作" hidden>${MORE_SVG}</button>
          </header>
          <div id="todo-main">
            <form id="todo-token" hidden>
              <div class="row">
                <input id="todo-custom-endpoint-input" type="url" autocomplete="off" aria-label="カスタム API のエンドポイント URL" placeholder="エンドポイント URL" hidden>
                <input id="todo-token-input" type="password" autocomplete="off" aria-label="Todoist の API トークン" placeholder="API トークン">
                <button class="text-btn">保存</button>
              </div>
            </form>
            <div id="todo-pending"></div>
            <div id="todo-list"></div>
            <button id="todo-add-open" type="button" hidden><span class="plus">${PLUS_SVG}</span>タスクを追加</button>
            <form id="todo-add" hidden>
              <input id="todo-add-input" aria-label="タスクを追加" placeholder="タスク名" autocomplete="off">
              <p id="todo-add-hint" hidden></p>
              <div id="todo-add-bar">
                <button id="todo-add-project" class="review-chip" type="button"></button>
                <button id="todo-add-due" class="review-chip" type="button"></button>
                <span class="grow"></span>
                <button id="todo-add-cancel" class="icon-btn" type="button" aria-label="キャンセル">${CLOSE_SVG}</button>
                <button id="todo-add-button" class="text-btn">追加</button>
              </div>
            </form>
          </div>
        </div>
        ${todoDetailSection(true)}
      </div>
    </section>`;

export const todoDetailHtml = todoDetailSection(false);
export const todoHtml = todoSection(true);
export const todoWindowHtml = todoSection(false);
