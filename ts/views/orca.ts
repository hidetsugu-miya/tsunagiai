import { FOLDER_PLUS_SVG, PROJECT_FOLDER_SVG } from "../icons.js";

export const orcaHtml = `    <section id="orca" class="split-main" hidden>
      <div id="orca-body">
      <aside id="orca-list" aria-label="一覧">
        <header id="orca-header" data-tauri-drag-region></header>
        <div id="orca-projects">
          <div id="orca-projects-head">
            <h2 class="orca-list-head">${PROJECT_FOLDER_SVG}<span id="orca-projects-title">作業中</span></h2>
            <button id="orca-add" class="icon-btn" type="button" aria-label="プロジェクトを追加" aria-haspopup="dialog">
              ${FOLDER_PLUS_SVG}
            </button>
          </div>
        </div>
        <div id="orca-feed"></div>
        <div id="orca-stopped" hidden>
          <div id="orca-stopped-bar"></div>
          <div id="orca-stopped-feed" hidden></div>
        </div>
        <div id="orca-dock" hidden>
          <div id="ai-usage" role="group" aria-label="AI 使用量" hidden></div>
        </div>
      </aside>
      <div id="orca-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="50" aria-valuenow="19" tabindex="0"><span></span></div>
      <div id="orca-session" class="split-main">
        <div id="orca-gpanes-row">
          <div id="orca-gpanes"></div>
        </div>
        <div id="orca-stash" hidden></div>
      <div id="orca-files-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="ファイル欄の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="25" tabindex="0" hidden><span></span></div>
      <aside id="orca-files" aria-label="ファイル" hidden>
        <div id="orca-files-top" class="orca-files-slot" hidden>
          <header id="orca-files-head" class="orca-files-head">
            <h2 id="orca-files-title" class="orca-files-title"></h2>
          </header>
        </div>
        <div id="orca-files-vsplit" class="split-bar" role="separator" aria-orientation="horizontal" aria-label="ツール欄の上下の割合" aria-valuemin="15" aria-valuemax="85" aria-valuenow="50" tabindex="0" hidden><span></span></div>
        <div id="orca-files-bottom" class="orca-files-slot" hidden>
          <header id="orca-files-bottom-head" class="orca-files-head">
            <h2 id="orca-files-bottom-title" class="orca-files-title"></h2>
          </header>
        </div>
        <div id="orca-files-pool" hidden>
        <div id="orca-files-panel" class="orca-files-panel">
        <div id="orca-drop" role="status" hidden>
          <div class="orca-drop-text"><span id="orca-drop-label"></span><span id="orca-drop-count"></span></div>
          <div class="orca-drop-bar"><i id="orca-drop-fill"></i></div>
        </div>
        <div id="orca-files-tree"></div>
        </div>
        <div id="orca-history" hidden>
          <div id="orca-history-list"></div>
          <div id="orca-history-files"></div>
        </div>
        <div id="orca-database" hidden></div>
        <div id="orca-jira" hidden>
          <div id="orca-jira-bar">
            <select id="orca-jira-board" aria-label="ボード" hidden></select>
            <select id="orca-jira-sprint" aria-label="スプリント" hidden></select>
            <div id="orca-jira-filters" hidden>
              <select id="orca-jira-status" aria-label="ステータス" hidden></select>
              <select id="orca-jira-assignee" aria-label="担当者" hidden></select>
            </div>
            <button id="orca-jira-new" class="icon-btn" type="button" aria-label="チケットを作る" hidden></button>
            <button id="orca-jira-reload" class="icon-btn" type="button" aria-label="再読み込み" hidden></button>
            <button id="orca-jira-config" class="icon-btn" type="button" aria-label="接続の設定" hidden></button>
          </div>
          <div id="orca-jira-copy" hidden></div>
          <form id="orca-jira-conn" hidden>
            <input id="orca-jira-site" aria-label="サイトの URL" placeholder="サイトの URL" autocomplete="off" spellcheck="false">
            <input id="orca-jira-email" aria-label="メールアドレス" placeholder="メールアドレス" autocomplete="off" spellcheck="false">
            <input id="orca-jira-token" type="password" aria-label="API トークン" placeholder="API トークン" autocomplete="off">
            <div id="orca-jira-conn-buttons">
              <button id="orca-jira-save" class="text-btn primary">保存</button>
              <button id="orca-jira-test" type="button" class="text-btn">接続を試す</button>
              <button id="orca-jira-delete" type="button" class="text-btn" hidden>削除</button>
              <button id="orca-jira-close" type="button" class="text-btn" hidden>閉じる</button>
            </div>
            <div id="orca-jira-conn-state" hidden><span id="orca-jira-conn-status" class="status"></span><span id="orca-jira-conn-user" class="orca-file-note"></span></div>
          </form>
          <div id="orca-jira-list"></div>
        </div>
        <div id="orca-todo" hidden>
          <div id="orca-todo-bar">
            <select id="orca-todo-project" aria-label="プロジェクト"></select>
          </div>
          <div id="orca-todo-list"></div>
        </div>
        <div id="orca-server" hidden>
          <section id="orca-lsp" aria-label="言語サーバー" hidden>
            <div id="orca-lsp-head">
              <span id="orca-lsp-title">言語サーバー</span>
              <button id="orca-lsp-ask" class="icon-btn" type="button" aria-label="Claude に設定を頼む"></button>
              <button id="orca-lsp-reload" class="icon-btn" type="button" aria-label="再読み込み"></button>
            </div>
            <div id="orca-lsp-ssh-row" class="orca-lsp-row" hidden>
              <label for="orca-lsp-ssh">ssh の接続先</label>
              <select id="orca-lsp-ssh"></select>
            </div>
            <div id="orca-lsp-cards"></div>
          </section>
        </div>
        </div>
      </aside>
      <aside id="orca-rail" aria-label="ツール">
        <div id="orca-rail-top" class="orca-rail-zone" data-zone="top"></div>
        <div id="orca-rail-bottom" class="orca-rail-zone" data-zone="bottom"></div>
      </aside>
      </div>
      </div>
      <footer id="orca-footer" hidden><div id="orca-resources" role="group" aria-label="リソース" hidden></div></footer>
    </section>`;
