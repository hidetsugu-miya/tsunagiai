import { CLOSE_SVG, SEARCH_SVG } from "../icons.js";

export const todoHtml = `    <section id="todo" class="split-main side-off" hidden>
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
          </header>
          <div id="todo-main">
            <form id="todo-token" hidden>
              <div class="row">
                <input id="todo-custom-endpoint-input" type="url" autocomplete="off" aria-label="カスタム API のエンドポイント URL" placeholder="エンドポイント URL" hidden>
                <input id="todo-token-input" type="password" autocomplete="off" aria-label="Todoist の API トークン" placeholder="API トークン">
                <button class="text-btn">保存</button>
              </div>
            </form>
            <form id="todo-add">
              <input id="todo-add-input" aria-label="タスクを追加" autocomplete="off">
              <button id="todo-add-button" class="text-btn">追加</button>
              <p id="todo-add-hint" hidden></p>
            </form>
            <div id="todo-pending"></div>
            <div id="todo-list"></div>
          </div>
        </div>
        <div id="todo-split" class="split-bar" role="separator" aria-orientation="horizontal" aria-label="詳細の高さ" aria-valuemin="35" aria-valuemax="65" aria-valuenow="50" tabindex="0" hidden><span></span></div>
        <div id="todo-side" hidden>
          <div id="todo-tools" data-tauri-drag-region="deep">
            <div id="todo-tabs" role="tablist" aria-label="開いているタスク"></div>
          </div>
          <div id="todo-pane">
            <section id="todo-detail" hidden></section>
          </div>
        </div>
      </div>
    </section>`;
