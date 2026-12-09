export const orcaFilesHtml = `      <div id="orca-files-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="ファイル欄の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="25" tabindex="0" hidden><span></span></div>
      <aside id="orca-files" aria-label="ファイル" hidden>
        <div id="orca-files-top" class="orca-files-slot" hidden>
          <header id="orca-files-head" class="orca-files-head">
            <h2 id="orca-files-title" class="orca-files-title"></h2>
            <button id="orca-files-search-btn" class="icon-btn orca-files-search-btn" type="button" aria-label="ファイルを検索" aria-pressed="false" hidden></button>
          </header>
        </div>
        <div id="orca-files-vsplit" class="split-bar" role="separator" aria-orientation="horizontal" aria-label="ツール欄の上下の割合" aria-valuemin="15" aria-valuemax="85" aria-valuenow="50" tabindex="0" hidden><span></span></div>
        <div id="orca-files-bottom" class="orca-files-slot" hidden>
          <header id="orca-files-bottom-head" class="orca-files-head">
            <h2 id="orca-files-bottom-title" class="orca-files-title"></h2>
            <button id="orca-files-bottom-search-btn" class="icon-btn orca-files-search-btn" type="button" aria-label="ファイルを検索" aria-pressed="false" hidden></button>
          </header>
        </div>
        <div id="orca-files-pool" hidden>
        <div id="orca-files-panel" class="orca-files-panel">
        <div id="orca-files-search-wrap" hidden>
          <span id="orca-files-search-icon" aria-hidden="true"></span>
          <input id="orca-files-search" type="text" aria-label="ファイル・フォルダを検索" autocomplete="off" spellcheck="false">
          <button id="orca-files-search-clear" class="icon-btn" type="button" aria-label="検索をクリア" hidden></button>
        </div>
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
        <div id="orca-sessions" hidden>
          <div id="orca-sessions-head">
            <div class="orca-sessions-seg" role="tablist" aria-label="セッション表示">
              <button id="orca-sessions-tab-live" type="button" role="tab" aria-selected="true">ライブ</button>
              <button id="orca-sessions-tab-history" type="button" role="tab" aria-selected="false">履歴</button>
            </div>
            <button id="orca-sessions-reload" class="icon-btn" type="button" aria-label="再読み込み"></button>
          </div>
          <div id="orca-sessions-controls">
            <input id="orca-sessions-search" type="text" aria-label="セッションを検索" autocomplete="off" spellcheck="false">
            <div id="orca-sessions-filters">
              <button id="orca-sessions-f-all" class="orca-session-chip active" type="button">すべて</button>
              <button id="orca-sessions-f-claude" class="orca-session-chip" type="button">Claude</button>
              <button id="orca-sessions-f-agy" class="orca-session-chip" type="button">Antigravity</button>
              <button id="orca-sessions-f-pinned" class="orca-session-chip" type="button">ピン留め</button>
            </div>
          </div>
          <div id="orca-sessions-list"></div>
        </div>
        </div>
      </aside>
      <aside id="orca-rail" aria-label="ツール">
        <div id="orca-rail-top" class="orca-rail-zone" data-zone="top"></div>
        <div id="orca-rail-bottom" class="orca-rail-zone" data-zone="bottom"></div>
      </aside>`;

export const orcaHtml = `    <section id="orca" class="split-main" hidden>
      <div id="orca-body">
      <div id="orca-session" class="split-main">
        <div id="orca-gpanes-row">
          <div id="orca-gpanes"></div>
        </div>
        <div id="orca-session-bar" hidden>
          <div id="orca-session-bar-metrics"></div>
          <div id="orca-session-bar-actions">
            <button id="orca-session-bar-links" class="orca-sbar-btn" type="button" aria-label="このセッションのリンク"></button>
            <button id="orca-session-bar-stats" class="orca-sbar-btn" type="button" aria-label="セッションの統計"></button>
            <button id="orca-session-bar-pin" class="orca-sbar-btn" type="button" aria-label="ピン留め"></button>
          </div>
        </div>
        <div id="orca-stash" hidden></div>
        <div id="orca-session-modal" class="orca-session-scrim" role="dialog" aria-modal="true" hidden>
          <div id="orca-session-modal-box" class="orca-session-modal-box">
            <header id="orca-session-modal-head">
              <div id="orca-session-modal-title-wrap">
                <h2 id="orca-session-modal-title"></h2>
                <span id="orca-session-modal-sub"></span>
              </div>
              <div id="orca-session-modal-right">
                <button id="orca-session-modal-pin" class="orca-sbar-btn" type="button"></button>
                <div id="orca-session-modal-tabs" role="tablist"></div>
                <button id="orca-session-modal-close" class="icon-btn" type="button" aria-label="閉じる"></button>
              </div>
            </header>
            <div id="orca-session-modal-body"></div>
          </div>
        </div>
${orcaFilesHtml}
      </div>
      </div>
    </section>`;
