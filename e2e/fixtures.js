// E2E only: sits under every invoke of the app. Loaded after the plugin and before the app.
// On WKWebView `core.invoke` and `__TAURI_INTERNALS__.invoke` are read-only, so the plugin cannot intercept the app's calls itself;
// but `window.__TAURI__.core` is writable, so it is replaced by a copy with a wrapped `invoke`. `ts/ipc.ts` reads `invoke` from it after this script ran.
// Order of lookup: a spec's `mock(...)` in e2e/support.ts (window.__e2e_mocks__), then the fixtures, then the base answers below, else reject.
// Every app command call is recorded in window.__e2e_calls__[command] as its argument list, for `callsOf` in e2e/support.ts (a raw body as {bytes, headers}).
// Both live in the page, so a reload clears them. (@wdio/tauri-service's own `mock` is not used: it does not put the mock back into a reloaded page.)
// Every command the app calls at startup has a harmless base answer, so no test can reach Gmail, the keychain or Slack.
// To change what the app sees at startup, put {command: value} in sessionStorage["e2e-fixtures"] and reload (`boot` in e2e/support.ts does it).
// A mock value of the form {__e2e_reject__: text} makes the command fail with that text, as a Rust `Err(String)` reaches the app.
// {e2e_timers: {...}} is no command: it sets the periods of the app's timers for the spec (`timers` in e2e/support.ts).
// A mock or fixture value {__e2e_hold__: true} makes the command wait until `release` in e2e/support.ts answers it, so a spec decides when the answer arrives.
// Calls held at the same time are answered by `release` in the order they were made.
// An unmocked command is also recorded in window.__e2e_unmocked__: the app swallows some rejections, and wdio.conf.ts prints the list when a test fails.
// The window is never shown (visible: false in tauri.e2e.conf.json), and WKWebView then reports document.hidden and runs no animation frames,
// which would stop the app's sync, Todo refresh and its requestAnimationFrame work. Make the page behave as in a shown window.
Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
Object.defineProperty(document, "visibilityState", { get: () => "visible" });
window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);

// The system's appearance, which a spec cannot change: the app's `matchMedia("(prefers-color-scheme: dark)")` answers the real one until `setDark` in e2e/support.ts sets it, and then tells the listeners.
const darkQuery = new EventTarget();
darkQuery.media = "(prefers-color-scheme: dark)";
const realMatchMedia = window.matchMedia.bind(window);
let forcedDark = null;
Object.defineProperty(darkQuery, "matches", { get: () => forcedDark ?? realMatchMedia(darkQuery.media).matches });
window.__e2e_set_dark__ = (dark) => {
  forcedDark = dark;
  darkQuery.dispatchEvent(new Event("change"));
};
window.matchMedia = (query) => (query === darkQuery.media ? darkQuery : realMatchMedia(query));

// The editors of the Orca screen's files (A-18) are CodeMirror, which draws only the lines near the window, so a spec reads the whole text from the editor and not from the page.
// `TsunagiaiCodeMirror` (src/vendor/codemirror.js) is read when the first file is opened, and the page sets the global once: the setter wraps `create`, which records each editor in window.__e2e_editors__ (`editorText` in e2e/orca-support.ts).
window.__e2e_editors__ = [];
let codeMirror;
Object.defineProperty(window, "TsunagiaiCodeMirror", {
  configurable: true,
  get: () => codeMirror,
  set: (value) => {
    // The exports of the bundle are getters that cannot be set, so the page gets a copy.
    codeMirror = {
      ...value,
      create: (...args) => {
        const editor = value.create(...args);
        window.__e2e_editors__.push(editor);
        return editor;
      },
    };
  },
});

// Lets a script run once even when the driver runs it twice: see `onceId` in e2e/support.ts.
const ran = new Set();
window.__e2e_once__ = (id) => !ran.has(id) && !!ran.add(id);

const core = window.__TAURI__.core;
const real = core.invoke.bind(core);
const fixtures = JSON.parse(sessionStorage.getItem("e2e-fixtures") ?? "{}");
// The periods of the timers that a spec shortens (`timers` in e2e/support.ts): the app reads them with `periodMs` (ts/e2e-timers.ts), and only this build has them.
window.__e2e_timers__ = fixtures.e2e_timers;
const answers = {
  thread_held: null,
  calendar_cached: [],
  calendar_first_day: 0,
  // C-8: the app reads the week of today in the background once an account is known; a spec of the notices mocks `calendar_week` and `calendar_notices`.
  calendar_week: { weekStart: "1970-01-04", allDay: [], timed: [], needsLogin: [], failed: {}, calendarFailed: [] },
  calendar_notices: [],
  calendar_notice_sound: null,
  calendar_notices_pressed: [],
  calendar_notice_press: null,
  set_calendar_first_day: null,
  calendar_choices: { accounts: [], needsLogin: [], failed: {} },
  set_calendar_shown: null,
  calendar_owned: { accounts: [], needsLogin: [], failed: {} },
  inbox: { accounts: [], threads: [], needsLogin: [], failed: {}, historyIds: {} },
  sync: { kind: "unchanged" },
  todoist_cached: null,
  todoist_load: null,
  todoist_connected: false,
  todoist_comments: [],
  todoist_delete_comment: true,
  todoist_add_reminder: true,
  todoist_delete_reminder: true,
  todoist_picked_due: null,
  // T-9: a search finds nothing; a spec that types in the search field mocks `todoist_search` with the hits it should read.
  todoist_search: [],
  // M-13: no iCloud account added; a spec that adds or unlinks one mocks `icloud_accounts` with the list it should read next, `icloud_add_account` or `icloud_remove_account`, and `icloud_check` with the state of the password.
  icloud_accounts: [],
  icloud_check: { state: "ok" },
  // N-1: no Notion workspace connected; a spec that connects or unlinks one mocks `notion_accounts` with the list it should read next, and `notion_connect` or `notion_disconnect`.
  notion_accounts: [],
  slack_load: { workspaces: [] },
  slack_timeline: { messages: [], watched: [], failed: [], missing: [], refreshSecs: 120, pendingChannels: 0, unreadTotal: 0, unreadChannels: [], side: [] },
  slack_mark_read: true,
  slack_channel_history: [],
  slack_watch: true,
  slack_unwatch: null,
  slack_watch_seen: true,
  slack_thread_seen: false,
  slack_hidden_list: [],
  slack_hide_channel: true,
  slack_side_folded: [],
  slack_set_side_folded: true,
  slack_unhide_channel: true,
  slack_socket_status: [],
  // S-29: no workspace has a Sentry token; a spec that saves or deletes one mocks `sentry_save` or `sentry_delete`.
  sentry_connections: [],
  slack_file_images: {},
  // S-25: no emoji has been used, so the picker has no "よく使う"; a spec of the picker mocks `slack_emoji_frequent` with the names it should list.
  slack_emoji_frequent: [],
  slack_emoji_used: null,
  // D-1: no connection saved; a spec that saves or deletes one mocks `database_profiles` with the list it should read next, and `database_profile_save` or `database_profile_delete`; `database_test` (D-2) is mocked by the spec that tests a connection.
  database_profiles: [],
  // D-3: a connection opens with no database and a database with no table, nothing is open to ask about, and a disconnect succeeds; a spec that opens a tree mocks `database_connect` and `database_tables`.
  database_connect: [],
  database_tables: [],
  // D-4: a table with no row; a spec that opens a table mocks `database_records`.
  database_records: { columns: [], rows: [], page: 0, hasMore: false, summary: "0 行", lastPage: null, pages: "", tsv: "", key: [], edits: [] },
  // D-5: a table of no column; a spec that opens the tab 構造 mocks `database_structure`.
  database_structure: { columns: [], summary: "0 列", tsv: "" },
  // D-6 (#1703): a database of no table, for the completion of the SQL editor; a spec of the completion mocks `database_schema`.
  database_schema: { tables: [] },
  // D-6: a run of one statement with no row; a spec that runs one mocks `database_sql`.
  database_sql: { results: [{ columns: [], rows: [], label: "0 行", summary: "0 行 / 1 ms", tsv: "" }], error: null },
  // D-6 (#1438): the save dialog of the CSV is cancelled; a spec that writes one mocks `database_sql_csv`.
  database_sql_csv: null,
  database_connections: [],
  database_disconnect: null,
  database_favorites: [],
  database_favorite_set: ({ connection, database, table, on }) => (on ? [{ connection, database, table }] : []),
  // A-56 (#1900): no label on any project; a spec that checks a label gives `project_labels` and mocks `project_label_set`.
  project_labels: [],
  // A-58 (#1928, #1949): no group; a spec that checks one gives `project_groups`.
  project_groups: [],
  project_group_update: ({ newName, color }) => [{ name: newName.trim(), color, projects: [] }],
  project_group_create: ({ name, color, projects }) => [{ name: name.trim(), color: color ?? "blue", projects }],
  project_group_add_project: ({ name, project }) => [{ name: name.trim(), color: "blue", projects: [project] }],
  project_group_remove_project: () => [],
  project_label_set: ({ environment, project, text, color }) => (text.trim() ? [{ environment, project, text: text.trim(), color }] : []),
  // No orca command: the Orca screen reads once and stops.
  orca_overview: { state: "missing", message: "", target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: true },
  // A-8: no title fixed; a spec that checks the pin mocks `orca_titles`.
  orca_titles: {},
  // A-8 (#1786): no saved selection; a spec that checks selection restore gives `orca_selection_get`.
  orca_selection_get: null,
  orca_selection_set: null,
  orca_destination: { state: "missing", message: "", target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false },
  // The terminals of the Orca screen (A-8, A-12): this machine's mirror reads an empty screen, and a saved environment's stream sends nothing until a spec gives it events.
  orca_terminal_read: [],
  orca_terminal_input: null,
  orca_open_url: null,
  // A-8 (#1758): terminal path batch resolution returns an empty list by default; specs mock `orca_term_path` for paths under test.
  orca_term_path: [],
  // A-16: Claude alone is installed, so the plus has its row 「Claude を起動」; a spec that draws other agents of the plus menu mocks `orca_agents_installed`.
  orca_agents_installed: [{ id: "claude", name: "Claude", default: true }],
  // M-12: a file may always be added; a spec that picks files mocks `mail_attach_pick`.
  mail_attach_check: null,
  mail_attach_pick: [],
  orca_attach_file: { text: "/work/example/.orca/drops/image.png ", bracketed: true },
  orca_files_ignored: [],
  // A-39: no entry differs from HEAD; a spec that checks the marks mocks `orca_files_changes`.
  orca_files_changes: [],
  // A-25: the pick of a remote branch is remembered by Rust; a spec that checks it, or its failure, mocks `orca_branch_used`.
  orca_branch_used: null,
  // A-25: the git worktrees of the list of branches; none by default, so the list draws no worktree section.
  orca_git_worktrees: [],
  // A-20: the fonts of the screens are read at the start (the first values), and this Mac has three families; a spec that presses a select mocks `font_settings_set`.
  font_settings: {
    app: { family: null, size: 14 },
    mail: { family: null, size: 14 },
    calendar: { family: null, size: 14 },
    todoList: { family: null, size: 14 },
    todoWork: { family: null, size: 14 },
    slack: { family: null, size: 14 },
    orcaList: { family: null, size: 14 },
    orcaPane: { family: null, size: 14 },
    orcaWork: { family: null, size: 13 },
    editor: { family: null, size: 12.5 },
    mono: { family: null, size: 14 },
  },
  font_families: ["Hiragino Sans", "Menlo", "Times New Roman"],
  // #676: the sidebar's first order, all six screens shown; a spec that saves a change mocks `side_menu_settings_set`.
  side_menu_settings: {
    items: [
      { screen: "mail", enabled: true },
      { screen: "calendar", enabled: true },
      { screen: "todo", enabled: true },
      { screen: "slack", enabled: true },
      { screen: "orca", enabled: true },
      { screen: "database", enabled: true },
    ],
  },
  // A-18: the files and the editor are answered by the spec that opens them; the settings are read at the start.
  editor_settings: { autosaveMs: 1000, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 },
  // A-48: the footer reads the load of this Mac; a spec that checks the numbers answers with its own values.
  machine_resources: [{ environment: null, name: "my-mac", cpuPercent: 38, loadAverage: 4.52, cores: 12, memoryPercent: 10, usedBytes: 6871947674, totalBytes: 68719476736, error: null }],
  // A-48 (#1652, #1655, #1700): no AI usage recorded yet and launchd agent off; specs that show per-PC usage or toggle launchd mock these.
  ai_usage_all: { claudeAccounts: [], antigravity: null },
  ai_usage_launchd_list: [{ environment: null, name: "my-mac", enabled: false, error: null }],
  // A-12: this machine's Orca is not paired; a spec that streams its list answers `orca_pairing_status` with a pairing, and one that saves or revokes one mocks `orca_pairing_save` or `orca_pairing_revoke`.
  orca_pairing_status: { paired: false },
  orca_pairing_save: { paired: true },
  orca_pairing_revoke: { paired: false },
  orca_stream_open: null,
  orca_stream_close: null,
  orca_stream_terminal: null,
  orca_stream_terminal_close: null,
  orca_stream_files: null,
  orca_stream_files_close: null,
  // A-46: no tab is in a window of its own, and a spec of the screen mocks `orca_popout_open`; the page of a window (a spec of `orca-popout`) mocks `orca_popout_attach` with the tab it shows.
  orca_popout_main: [],
  orca_popout_open: "tab-1",
  orca_popout_focus: null,
  orca_popout_end: null,
  orca_popout_update: null,
  orca_popout_reload_preview: null,
  orca_popout_todo_read: null,
  orca_popout_pin: null,
  orca_popout_pinned: false,
  orca_popout_restore: null,
  orca_popout_close: null,
  orca_popout_definition: null,
  orca_popout_place: null,
  orca_popout_lost: null,
  orca_popout_open_file: null,
  orca_popout_open_diff: null,
  orca_popout_branch_switched: null,
  orca_popout_worktree_picked: null,
  orca_popout_files_deleted: null,
  orca_popout_file_moved: null,
  orca_popout_open_database_table: null,
  orca_popout_open_database_query: null,
  orca_popout_database_gone: null,
  orca_popout_open_jira: null,
  orca_popout_open_jira_new: null,
  orca_popout_open_todo: null,
  orca_stream_viewport: null,
  orca_stream_input: null,
  // A-36: a Claude Code pane's process; a spec that checks the calls reads them with `callsOf`.
  claude_code_start: 1,
  claude_code_input: null,
  claude_code_resize: null,
  claude_code_close: null,
  // A-53 (#1701): Antigravity CLI status for the Antigravity settings tab.
  antigravity_status: { installed: false, path: null, version: null },
  orca_preview_reply: null,
  // A-33 (#893): no PC has the owner's consent yet; a spec that needs one gives `formationConsent` of e2e/support.ts, and one that presses 「取り消す」 mocks `formation_consent_revoke`.
  formation_consents: [],
  // J-1: no Jira connection saved yet; a spec that saves or tries one mocks `jira_save` or `jira_test`, and one that starts with a saved connection gives `jira_settings`.
  jira_settings: { site: "", email: "", hasToken: false, boardId: null },
  // J-2 (#1544): who the credential is; no account id, so the assignee select starts with 「すべての担当者」. A spec of the default gives `jira_myself`.
  jira_myself: { accountId: null, displayName: "", emailAddress: null },
  // J-1 (#1425): no connection of another project to copy; a spec of the copy gives `jira_connections`, and presses 「使う」 with `jira_copy` mocked.
  jira_connections: [],
  // A-34: the language server of a worktree that was never started, with no way to start it (a spec that checks the pane or the start gives its own).
  lsp_status: { state: "stopped", reason: "notStarted" },
  lsp_start: { state: "indexing" },
  lsp_stop: null,
  lsp_restart: { state: "indexing" },
  lsp_container_start: null,
  // The key of the server that takes a language: none, as a repository with nothing saved has no server (a spec that checks a definition gives its own).
  lsp_server_for: null,
  // A-34: the languages found in a worktree: none (a spec that checks the finding gives its own).
  lsp_detect: [],
  // A-34: the Claude tab that the language server part starts in the work pane (a spec that checks the start gives its own).
  lsp_claude_start: { paneKey: "tab_lsp:leaf_1", handle: "term_lsp" },
  // How the card of a language server draws a language (A-34), as `lsp_language_looks` answers it: the six of the table with their titles and icons, and one that has neither.
  lsp_language_looks: [
    { language: "go", title: "Go", icon: "go" },
    { language: "javascript", title: "JavaScript", icon: "javaScript" },
    { language: "plaintext", title: "plaintext", icon: null },
    { language: "python", title: "Python", icon: "python" },
    { language: "ruby", title: "Ruby", icon: "ruby" },
    { language: "rust", title: "Rust", icon: "rust" },
    { language: "typescript", title: "TypeScript", icon: "typeScript" },
  ],
  lsp_launches: ({ servers }) => servers.map(() => ({ method: "none", candidates: [], service: null, command: null, mount: null })),
  // A-14: the two default themes, with example colors (a spec that chooses among themes gives `terminalThemes` of e2e/support.ts); a spec that presses a select mocks `terminal_theme_set`.
  terminal_themes: {
    themes: [
      { name: "Ghostty Default Style Dark", colors: { background: "#10203a", foreground: "#e0e0e0", cursor: "#e0e0e0", cursorAccent: "#10203a", selectionBackground: "#445566", selectionForeground: "#e0e0e0", palette: [] } },
      { name: "Builtin Tango Light", colors: { background: "#fafafa", foreground: "#202020", cursor: "#202020", cursorAccent: "#fafafa", selectionBackground: "#445566", selectionForeground: "#202020", palette: [] } },
    ],
    selection: { light: "Builtin Tango Light", dark: "Ghostty Default Style Dark", appearance: "system" },
  },
  fetch_images: {},
  claude_status: { state: "missing" },
  claude_model_settings: Object.fromEntries(
    ["slackSummary", "mailSummary", "orcaHandoff"].map((purpose) => [purpose, { model: "sonnet", effort: "medium" }]),
  ),
  claude_todo_prompt: { body: "Default body", defaultBody: "Default body", fixed: "Fixed part\nToday is {today}.\n{projects}", fixedAfter: "Fixed tail", edited: false },
  app_info: { version: "1.2.3", updatable: true },
  // Manual, so that no spec replaces the app by accident; the real default (Rust) is auto.
  update_mode: "manual",
  set_update_mode: null,
  check_update: null,
  install_update: null,
  restart_app: null,
  set_badge: null,
  screen_bridge_answer: null,
  // The app's log (A-28): every failure is written with `log_write`, and the log tab (or the card's button) reads it.
  log_write: null,
  log_read: [],
  ...fixtures,
};
// The settings card's view of the connection follows the usable state (the subscription is the method in use) unless a spec gives its own.
answers.claude_connection ??= { method: "subscription", subscription: answers.claude_status, apiKey: { state: "none" }, claude: answers.claude_status };
window.__e2e_mocks__ = {};
window.__e2e_calls__ = {};

// A-38: the folders of a saved environment's server (`orca_browse_dir`), as Rust answers them (the names of the folders, in the order of their names; the home folder for an empty path). A path that is none of these fails as an unreadable one does.
const browseTree = {
  "/": ["home", "srv"],
  "/home": ["dev"],
  "/home/dev": [".config", "Documents", "workspace"],
  "/home/dev/workspace": ["api", "app", "web"],
  "/srv": [],
};

// Commands whose base answer follows their arguments. `orca_panes` (A-17) answers as Rust does for a project that was never split: one pane with every tab that is not away (`away`: in a window of its own), the tab last selected shown (kept between calls, as the saved layout is, else the first), and nothing else changed;
// a spec that splits mocks it with the layout it wants.
const selectedIn = {};
const orderIn = {};
let groupLayoutState = { root: null, focus: null };

// Helper mirroring Rust `orca_panes` tree operations for `orca_group_panes` in E2E.
function groupPanesList(node) {
  if (!node) return [];
  return node.kind === "pane" ? [node] : node.children.flatMap(groupPanesList);
}
function groupNormalize(node) {
  if (!node) return null;
  if (node.kind === "pane") {
    if (node.tabs.length === 0) return null;
    const selected = node.tabs.includes(node.selected) ? node.selected : node.tabs[0];
    return { kind: "pane", id: node.id, tabs: [...node.tabs], selected };
  }
  const raw = node.sizes?.length === node.children.length ? node.sizes : node.children.map(() => 1 / node.children.length);
  const flat = [];
  const flatSizes = [];
  node.children.forEach((child, i) => {
    const c = groupNormalize(child);
    if (!c) return;
    if (c.kind === "split" && c.direction === node.direction) {
      flatSizes.push(...c.sizes.map((s) => s * raw[i]));
      flat.push(...c.children);
    } else {
      flat.push(c);
      flatSizes.push(raw[i]);
    }
  });
  if (flat.length === 0) return null;
  if (flat.length === 1) return flat[0];
  const sum = flatSizes.reduce((a, b) => a + b, 0);
  return { kind: "split", direction: node.direction, children: flat, sizes: sum > 0 ? flatSizes.map((s) => s / sum) : flat.map(() => 1 / flat.length) };
}
function groupReconcile(layout, live) {
  const liveSet = new Set(live);
  const seen = new Set();
  const prune = (node) => {
    if (!node) return null;
    if (node.kind === "pane") {
      const tabs = node.tabs.filter((t) => liveSet.has(t) && !seen.has(t) && (seen.add(t), true));
      return { kind: "pane", id: node.id, tabs, selected: node.selected };
    }
    return { kind: "split", direction: node.direction, children: node.children.map(prune), sizes: [...node.sizes] };
  };
  let root = layout.root ? groupNormalize(prune(layout.root)) : null;
  const held = new Set(groupPanesList(root).flatMap((p) => p.tabs));
  const missing = [...new Set(live.filter((t) => !held.has(t)))];
  let focus = layout.focus;
  if (missing.length > 0) {
    if (!root) {
      focus = "p1";
      root = { kind: "pane", id: "p1", tabs: missing, selected: missing[0] };
    } else {
      const panes = groupPanesList(root);
      const target = panes.find((p) => p.id === focus) ?? panes[0];
      target.tabs.push(...missing);
    }
  }
  const panes = groupPanesList(root);
  focus = panes.some((p) => p.id === focus) ? focus : (panes[0]?.id ?? null);
  return { root, focus };
}
function groupApply(layout, op) {
  if (!layout.root || !op) return layout;
  const clone = structuredClone(layout);
  const panes = () => groupPanesList(clone.root);
  const freshId = () => {
    const used = new Set(panes().map((p) => p.id));
    for (let n = 1; ; n++) if (!used.has(`p${n}`)) return `p${n}`;
  };
  const takeTab = (tab) => {
    for (const p of panes()) {
      const at = p.tabs.indexOf(tab);
      if (at >= 0) {
        p.tabs.splice(at, 1);
        if (p.selected === tab) p.selected = p.tabs[at] ?? p.tabs[p.tabs.length - 1] ?? "";
      }
    }
  };
  const insertBeside = (node, targetId, nextPane, direction, after) => {
    if (node.kind === "pane" && node.id === targetId) {
      return { kind: "split", direction, children: after ? [node, nextPane] : [nextPane, node], sizes: [0.5, 0.5] };
    }
    if (node.kind !== "split") return node;
    const at = node.children.findIndex((c) => c.kind === "pane" && c.id === targetId);
    if (at >= 0 && node.direction === direction) {
      const sizes = [...node.sizes];
      sizes[at] /= 2;
      sizes.splice(at, 0, sizes[at]);
      const children = [...node.children];
      children.splice(after ? at + 1 : at, 0, nextPane);
      return { kind: "split", direction, children, sizes };
    }
    return { ...node, children: node.children.map((c) => (groupPanesList(c).some((p) => p.id === targetId) ? insertBeside(c, targetId, nextPane, direction, after) : c)) };
  };
  const resizeNode = (node, before, after, share) => {
    if (!node || node.kind !== "split") return;
    const holds = (id) => node.children.findIndex((c) => groupPanesList(c).some((p) => p.id === id));
    const i = holds(before);
    const j = holds(after);
    if (i < 0 || j < 0) return;
    if (i === j) return resizeNode(node.children[i], before, after, share);
    if (j === i + 1 && Number.isFinite(share)) {
      const both = node.sizes[i] + node.sizes[j];
      const least = Math.min(0.1, both / 2);
      node.sizes[i] = Math.min(both - least, Math.max(least, share * both));
      node.sizes[j] = both - node.sizes[i];
    }
  };
  if (op.kind === "focus") {
    if (panes().some((p) => p.id === op.pane)) clone.focus = op.pane;
  } else if (op.kind === "select") {
    const p = panes().find((x) => x.tabs.includes(op.tab));
    if (p) {
      p.selected = op.tab;
      clone.focus = p.id;
    }
  } else if (op.kind === "reorder") {
    const p = panes().find((x) => x.id === op.pane);
    if (p && op.before !== op.tab && p.tabs.includes(op.tab)) {
      const from = p.tabs.indexOf(op.tab);
      if (op.before === null) {
        p.tabs.splice(from, 1);
        p.tabs.push(op.tab);
      } else if (p.tabs.includes(op.before)) {
        p.tabs.splice(from, 1);
        p.tabs.splice(p.tabs.indexOf(op.before), 0, op.tab);
      }
    }
  } else if (op.kind === "resize") {
    resizeNode(clone.root, op.before, op.after, op.share);
  } else if (op.kind === "move") {
    const src = panes().find((x) => x.tabs.includes(op.tab));
    const dst = panes().find((x) => x.id === op.pane);
    if (src && dst) {
      if (op.edge === "center") {
        if (src.id !== dst.id) {
          takeTab(op.tab);
          dst.tabs.push(op.tab);
        }
        dst.selected = op.tab;
        clone.focus = dst.id;
      } else if (src.id !== dst.id || dst.tabs.length > 1) {
        takeTab(op.tab);
        const id = freshId();
        const nextPane = { kind: "pane", id, tabs: [op.tab], selected: op.tab };
        const dir = op.edge === "left" || op.edge === "right" ? "row" : "column";
        const after = op.edge === "right" || op.edge === "bottom";
        clone.root = insertBeside(clone.root, dst.id, nextPane, dir, after);
        clone.focus = id;
      }
    }
  }
  clone.root = groupNormalize(clone.root);
  const left = panes();
  clone.focus = left.some((p) => p.id === clone.focus) ? clone.focus : (left[0]?.id ?? null);
  return clone;
}
const computed = {
  // A-48 (#1652): enables or disables the launchd periodic fetcher for AI usage; answers the requested state unless a spec mocks it.
  ai_usage_launchd_set: (args) => Boolean(args?.enabled),
  // The weeks that hold the month, from the first day of the week (what Rust's `calendar_month` answers).
  calendar_month: ({ year, month, firstDay }) => {
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const back = (d) => (d.getDay() + 7 - firstDay) % 7;
    const first = new Date(year, month - 1, 1);
    const last = new Date(year, month, 0);
    const start = new Date(year, month - 1, 1 - back(first));
    const end = new Date(year, month - 1, last.getDate() + 6 - back(last));
    const days = [];
    for (let d = start; d <= end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      days.push({ date: iso(d), day: d.getDate(), inMonth: d.getMonth() === month - 1 });
    }
    return { weekdays: [0, 1, 2, 3, 4, 5, 6].map((i) => (firstDay + i) % 7), days };
  },
  // A-34: the settings of a repository that has none saved (no server), and the save, which answers what it was given (the texts trimmed by Rust are given trimmed here).
  lsp_settings: ({ environment, project }) => ({ environment, project, sshHost: null, servers: [] }),
  lsp_settings_set: ({ settings }) => settings,
  ssh_hosts: () => [],
  // J-2: the tickets of a sprint, from the fixture `jira_issues_of` ({ "{sprintId}": the answer of `jira_sprint_issues` }); a sprint it does not hold fails as Jira's refusal does. A spec that wants one answer for every sprint mocks `jira_sprint_issues`.
  jira_sprint_issues: ({ sprintId }) => {
    const held = fixtures.jira_issues_of?.[sprintId];
    if (held === undefined) throw `Jira が 404 を返しました: no sprint ${sprintId}`;
    return held;
  },
  // J-1 (#1395): the save of the board of a project answers the connection the spec gave (`jira_settings`) with that board; a spec that checks a refusal mocks `jira_set_board`.
  jira_set_board: ({ boardId }) => ({ ...fixtures.jira_settings, boardId }),
  // J-2 (#871): a ticket for its tab, from the fixture `jira_details` ({ "{key}": the answer of `jira_issue` }); a ticket it does not hold fails as Jira's refusal does. A spec that wants one answer for every ticket mocks `jira_issue`.
  jira_issue: ({ key }) => {
    const held = fixtures.jira_details?.[key];
    if (held === undefined) throw `Jira が 404 を返しました: no ticket ${key}`;
    return held;
  },
  // J-2 (#874): the issue types of a project, from the fixture `jira_types_of` ({ "{projectId}": the answer of `jira_issue_types` }); a project it does not hold fails as Jira's refusal does. A spec that wants one answer for every project mocks `jira_issue_types`.
  jira_issue_types: ({ projectId }) => {
    const held = fixtures.jira_types_of?.[projectId];
    if (held === undefined) throw `Jira が 404 を返しました: no project ${projectId}`;
    return held;
  },
  // A-8: the titles as Rust answers a save of one title alone (the one saved, or none for an empty title); a spec that holds more mocks `orca_title_set`.
  orca_title_set: ({ target, key, title }) => (title.trim() === "" ? {} : { [target]: { [key]: title.trim() } }),
  // A-8: the titles left once the keys are taken out, as Rust answers when it held no other title.
  orca_titles_forget: () => ({}),
  orca_browse_dir: ({ path }) => {
    const resolvedPath = path.trim() === "" || path.trim() === "~" ? "/home/dev" : path;
    if (!(resolvedPath in browseTree)) throw "Orca のフォルダの一覧を読めません";
    return { resolvedPath, folders: browseTree[resolvedPath] };
  },
  orca_panes: ({ environment, project, tabs: all, away = [], op }) => {
    const key = JSON.stringify([environment, project]);
    const held = [...new Set([...all, ...away])];
    const prev = (orderIn[key] ?? []).filter((t) => held.includes(t));
    const saved = [...prev, ...held.filter((t) => !prev.includes(t))];
    if (op?.kind === "reorder" && op.pane === "p1" && saved.includes(op.tab)) {
      if (op.before === null) {
        saved.splice(saved.indexOf(op.tab), 1);
        saved.push(op.tab);
      } else if (op.before !== op.tab && saved.includes(op.before)) {
        saved.splice(saved.indexOf(op.tab), 1);
        saved.splice(saved.indexOf(op.before), 0, op.tab);
      }
    }
    orderIn[key] = saved;
    const tabs = saved.filter((t) => !away.includes(t));
    if (op?.kind === "select" && tabs.includes(op.tab)) selectedIn[key] = op.tab;
    const first = tabs[0] ?? null;
    const selected = tabs.includes(selectedIn[key]) ? selectedIn[key] : first;
    return { root: first === null ? null : { kind: "pane", id: "p1", tabs, selected }, focus: first === null ? null : "p1" };
  },
  orca_group_panes: ({ tabs: live = [], op = null }) => {
    const next = groupApply(groupReconcile(groupLayoutState, live), op);
    if (!(next.root === null && op === null && live.length === 0 && groupLayoutState.root?.kind === "split")) {
      groupLayoutState = next;
    }
    return next;
  },
};
const answerOf = (cmd, args) => computed[cmd](args);

const invoke = async (cmd, args, options) => {
  // Plugin and event traffic (wdio's own, listen/emit) is not an app command.
  if (cmd.startsWith("plugin:")) return real(cmd, args, options);
  window.__e2e_calls__[cmd] ??= [];
  // A raw body (a file's bytes, with its name in the headers) is recorded as {bytes, headers}, the bytes as numbers: the record is read through the driver, which cannot carry bytes.
  const raw = args instanceof Uint8Array || args instanceof ArrayBuffer;
  window.__e2e_calls__[cmd].push(raw ? { bytes: Array.from(new Uint8Array(args)), headers: options?.headers ?? {} } : (args ?? null));
  if (!(cmd in window.__e2e_mocks__) && !(cmd in answers) && !(cmd in computed)) {
    window.__e2e_unmocked__ ??= [];
    window.__e2e_unmocked__.push(cmd);
    throw new Error(`e2e: unmocked command "${cmd}" (args ${JSON.stringify(args)})`);
  }
  const value = structuredClone(cmd in window.__e2e_mocks__ ? window.__e2e_mocks__[cmd] : cmd in answers ? answers[cmd] : answerOf(cmd, args));
  // A fixture can make a command fail or wait from the start too (a mock does the same, once the page is loaded).
  if (value?.__e2e_reject__ !== undefined) throw value.__e2e_reject__;
  if (value?.__e2e_hold__) {
    window.__e2e_release__ ??= {};
    window.__e2e_release__[cmd] ??= [];
    return new Promise((resolve, reject) => {
      // `release` with a {__e2e_reject__: text} value makes the held call fail.
      window.__e2e_release__[cmd].push((answer) => (answer?.__e2e_reject__ !== undefined ? reject(answer.__e2e_reject__) : resolve(answer)));
    });
  }
  return value;
};
window.__TAURI__.core = { ...core, invoke };
