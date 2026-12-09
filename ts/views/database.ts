// The window of the database tab (A-57) has no terminal pane (D-7), so it is made without the button, the divider and the pane.
const databaseSection = (popout: boolean) => `    <section id="database" class="split-main"${popout ? "" : " hidden"}>
      <aside id="database-side" aria-label="接続">
        <header id="database-side-head" data-tauri-drag-region="deep">
          <button id="database-add" class="icon-btn" type="button" aria-label="接続を追加"></button>
        </header>
        <div id="database-side-feed"></div>
      </aside>
      <div id="database-side-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="一覧の幅" aria-valuemin="15" aria-valuemax="40" aria-valuenow="20" tabindex="0"><span></span></div>
      <div id="database-pane">
        <header id="database-header" data-tauri-drag-region="deep">
          <h1>データベース</h1>
${popout ? "" : `          <button id="database-terminal-toggle" class="icon-btn" type="button" aria-label="ターミナル" aria-pressed="false"></button>
`}        </header>
        <div id="database-work-tabs" role="tablist" aria-label="開いているタブ" hidden></div>
        <div id="database-work"></div>
      </div>
      <div id="database-edit" hidden></div>
${popout ? "" : `      <div id="database-terminal-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="ターミナルの幅" aria-valuemin="25" aria-valuemax="50" aria-valuenow="35" tabindex="0" hidden><span></span></div>
      <aside id="database-terminal" aria-label="ターミナル" hidden>
        <header id="database-terminal-head" data-tauri-drag-region>
          <div id="database-terminal-tabs" role="tablist" aria-label="タブ"></div>
          <button id="database-terminal-plus" class="icon-btn" type="button" aria-label="ターミナルを開く" aria-haspopup="dialog"></button>
        </header>
        <div id="database-terminal-body"></div>
      </aside>
`}    </section>`;

export const databaseHtml = databaseSection(false);
export const databaseWindowHtml = databaseSection(true);
