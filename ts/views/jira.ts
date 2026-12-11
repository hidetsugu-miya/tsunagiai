const jiraSection = (hidden: boolean) => `    <section id="jira" class="split-main"${hidden ? " hidden" : ""}>
      <aside id="jira-side" aria-label="チケット一覧">
        <header id="jira-side-head" data-tauri-drag-region="deep">
          <select id="jira-project" aria-label="プロジェクト"></select>
          <span id="jira-project-env" class="orca-jira-copy-chip" hidden></span>
        </header>
        <div id="jira-bar">
          <select id="jira-board" aria-label="ボード" hidden></select>
          <select id="jira-sprint" aria-label="スプリント" hidden></select>
          <div id="jira-filters" hidden>
            <select id="jira-status" aria-label="ステータス" hidden></select>
            <select id="jira-assignee" aria-label="担当者" hidden></select>
          </div>
          <button id="jira-new" class="icon-btn" type="button" aria-label="チケットを作る" hidden></button>
          <button id="jira-reload" class="icon-btn" type="button" aria-label="再読み込み" hidden></button>
          <button id="jira-config" class="icon-btn" type="button" aria-label="接続の設定" hidden></button>
        </div>
        <div id="jira-copy" hidden></div>
        <form id="jira-conn" hidden>
          <input id="jira-site" aria-label="サイトの URL" placeholder="サイトの URL" autocomplete="off" spellcheck="false">
          <input id="jira-email" aria-label="メールアドレス" placeholder="メールアドレス" autocomplete="off" spellcheck="false">
          <input id="jira-token" type="password" aria-label="API トークン" placeholder="API トークン" autocomplete="off">
          <div id="jira-conn-buttons">
            <button id="jira-save" class="text-btn primary">保存</button>
            <button id="jira-test" type="button" class="text-btn">接続を試す</button>
            <button id="jira-delete" type="button" class="text-btn" hidden>削除</button>
            <button id="jira-close" type="button" class="text-btn" hidden>閉じる</button>
          </div>
          <div id="jira-conn-state" hidden><span id="jira-conn-status" class="status"></span><span id="jira-conn-user" class="orca-file-note"></span></div>
        </form>
        <div id="jira-list"></div>
      </aside>
      <div id="jira-side-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="45" aria-valuenow="28" tabindex="0"><span></span></div>
      <div id="jira-main">
        <header id="jira-main-head" data-tauri-drag-region="deep">
          <div id="jira-tabs" role="tablist" aria-label="開いているチケット"></div>
        </header>
        <div id="jira-body"></div>
      </div>
    </section>`;

export const jiraHtml = jiraSection(true);
export const jiraWindowHtml = jiraSection(false);
