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

export const orcaSessionModalHtml = `        <div id="orca-session-modal" class="orca-session-scrim" role="dialog" aria-modal="true" hidden>
          <div id="orca-session-modal-box" class="orca-session-modal-box">
            <header id="orca-session-modal-head">
              <div id="orca-session-modal-tabs" role="tablist"></div>
              <button id="orca-session-modal-close" class="icon-btn" type="button" aria-label="閉じる"></button>
            </header>
            <div id="orca-session-modal-body"></div>
          </div>
        </div>`;

export const orcaBotPanelHtml = `      <aside id="orca-bot-panel" aria-label="ボット" hidden>
        <header id="orca-bot-head"></header>
        <div id="orca-bot-tabs" role="tablist"></div>
        <div id="orca-bot-body"></div>
        <div id="orca-bot-files" hidden></div>
      </aside>`;

export const orcaHtml = `    <section id="orca" class="split-main" hidden>
      <div id="orca-body">
      <div id="orca-session" class="split-main">
        <div id="orca-gpanes-row">
          <div id="orca-gpanes"></div>
        </div>
        <div id="orca-stash" hidden></div>
${orcaSessionModalHtml}
${orcaFilesHtml}
${orcaBotPanelHtml}
      </div>
      </div>
    </section>`;
