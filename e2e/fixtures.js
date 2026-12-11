// E2E only. Loaded after the plugin and before the app, so that it sits under every invoke of the app.
// On WKWebView `core.invoke` and `__TAURI_INTERNALS__.invoke` are read-only, so the plugin cannot intercept the app's calls itself;
// but `window.__TAURI__.core` is writable, so it is replaced by a copy with a wrapped `invoke`. `ts/ipc.ts` reads `invoke` from it after this script ran.
// Not @wdio/tauri-service's own `mock`: it does not put the mock back into a reloaded page.
// Every command the app calls at startup has a harmless base answer, so no test can reach Gmail, the keychain or Slack.
// The app swallows some rejections, so an unmocked command is also recorded in window.__e2e_unmocked__, which wdio.conf.ts prints when a test fails.
// The window is never shown (visible: false in tauri.e2e.conf.json), and WKWebView then reports document.hidden and runs no animation frames,
// which would stop the app's sync, Todo refresh and its requestAnimationFrame work. Make the page behave as in a shown window.
Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
Object.defineProperty(document, "visibilityState", { get: () => "visible" });
window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 0);

// A spec cannot change the system's appearance, so `setDark` in e2e/support.ts overrides what the app's `matchMedia` answers.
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

// CodeMirror draws only the lines near the window, so a spec reads the whole text from the editor (window.__e2e_editors__) and not from the page.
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
window.__e2e_timers__ = fixtures.e2e_timers;
const answers = {
  thread_held: null,
  calendar_cached: [],
  calendar_first_day: 0,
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
  todo_settings_get: { provider: "todoist", todoistConnected: false, customConnected: false, customEndpoint: null },
  todo_set_provider: { provider: "todoist", todoistConnected: false, customConnected: false, customEndpoint: null },
  todo_save_custom: { provider: "custom", todoistConnected: false, customConnected: true, customEndpoint: "https://todo.example.com/api/v1" },
  todo_disconnect_provider: { provider: "todoist", todoistConnected: false, customConnected: false, customEndpoint: null },
  todoist_comments: [],
  todoist_delete_comment: true,
  todoist_add_reminder: true,
  todoist_delete_reminder: true,
  todoist_picked_due: null,
  todoist_search: [],
  icloud_accounts: [],
  icloud_check: { state: "ok" },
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
  sentry_connections: [],
  slack_file_images: {},
  slack_emoji_frequent: [],
  slack_emoji_used: null,
  database_profiles: [],
  database_connect: [],
  database_tables: [],
  database_records: { columns: [], rows: [], page: 0, hasMore: false, summary: "0 行", lastPage: null, pages: "", tsv: "", key: [], edits: [] },
  database_structure: { columns: [], summary: "0 列", tsv: "" },
  database_schema: { tables: [] },
  database_sql: { results: [{ columns: [], rows: [], label: "0 行", summary: "0 行 / 1 ms", tsv: "" }], error: null },
  database_sql_csv: null,
  database_connections: [],
  database_disconnect: null,
  project_labels: [],
  project_groups: [],
  project_group_update: ({ newName, color }) => [{ name: newName.trim(), color, projects: [] }],
  // Held: the answer of the screen's own request for a group (A-58, #2158) never comes, so a spec that does not mock it sees what it saw before: the single tabs and 「グループなし」.
  project_group_create: { __e2e_hold__: true },
  project_group_add_project: ({ name, project }) => [{ name: name.trim(), color: "blue", projects: [project] }],
  project_group_remove_project: () => [],
  project_group_delete: ({ name }) => answers.project_groups.filter((g) => g.name !== name),
  project_label_set: ({ environment, project, text, color }) => (text.trim() ? [{ environment, project, text: text.trim(), color }] : []),
  orca_overview: { state: "ready", message: "", target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: true },
  orca_titles: {},
  orca_selection_get: null,
  orca_selection_set: null,
  orca_project_recent_get: [],
  orca_project_recent_record: [],
  orca_destination: { state: "missing", message: "", target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false },
  orca_terminal_read: [],
  orca_terminal_input: null,
  orca_open_url: null,
  orca_term_path: [],
  orca_term_image: "data:image/png;base64,iVBORw0KGgo=",
  orca_agents_installed: [{ id: "claude", name: "Claude", default: true }],
  orca_worktree_create: "/work/example-app-new",
  mail_attach_check: null,
  mail_attach_pick: [],
  orca_attach_file: { text: "/work/example/.orca/drops/image.png ", bracketed: true },
  orca_files_all: { entries: [], truncated: false },
  orca_files_ignored: [],
  orca_files_changes: [],
  orca_branch_used: null,
  orca_git_worktrees: [],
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
  side_menu_settings: {
    items: [
      { screen: "orca", enabled: true },
      { screen: "mail", enabled: true },
      { screen: "calendar", enabled: true },
      { screen: "todo", enabled: true },
      { screen: "slack", enabled: true },
      { screen: "database", enabled: true },
      { screen: "jira", enabled: true },
    ],
  },
  editor_settings: { autosaveMs: 1000, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 },
  machine_resources: [{ environment: null, name: "my-mac", cpuPercent: 38, loadAverage: 4.52, cores: 12, memoryPercent: 10, usedBytes: 6871947674, totalBytes: 68719476736, error: null }],
  ai_usage_all: { claudeAccounts: [], codexAccounts: [], antigravity: null },
  session_list: [],
  session_detail: null,
  session_delete: true,
  session_live_bindings: [],
  session_sync_now: null,
  ai_usage_settings: {
    dailyPercent: 10,
    reservePercent: 16,
    todayLowPercent: 30,
    reserveOutPercent: 5,
    hotPercent: 80,
    sessionStepPercent: 10,
    fetchIntervalSecs: 180,
    accountNames: {},
    accountOrder: [],
  },
  ai_usage_launchd_list: [{ environment: null, name: "my-mac", enabled: false, error: null }],
  orca_account_list: { reachable: true, accounts: [], activeAccountId: null },
  orca_account_select: { reachable: true, accounts: [], activeAccountId: null },
  orca_bots_list: [],
  orca_bot_create: { id: "bot_1", name: "example-bot", avatar: null },
  orca_bot_avatar_upload: { id: "bot_1", name: "example-bot", avatar: "data:image/png;base64,iVBORw0KGgo=" },
  orca_bot_image: "iVBORw0KGgo=",
  orca_bot_open: { path: "/home/example/.orca/bots/example-bot", projectKey: "folder-workspace:example" },
  orca_bot_chat_open: { id: "chat_1", sessionId: "sess_1" },
  orca_bot_chat_history: { items: [], hasOlder: false, cursor: null },
  orca_bot_chat_close: null,
  orca_bot_chat_seen: null,
  orca_bot_chat_send: true,
  orca_bot_chat_approve: true,
  orca_bot_chat_answer: true,
  orca_bot_chat_cancel: true,
  orca_bot_chat_options: { models: [], efforts: [], model: null, effort: null },
  orca_bot_chat_set_option: true,
  orca_bot_panel: { name: "example-bot", lastSay: null, items: [], lookAround: { on: true, every: "every-4h" }, tidyUp: null, chats: [], connectorStatus: null, connectors: [], agent: null, agents: [], paused: false, permissionMode: null, projectId: null, itemsStale: "5", notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }, members: 0, memoryFiles: 0, tools: 0, skills: 0 },
  orca_bot_update: null,
  orca_bot_delete: null,
  orca_bot_mark_read: null,
  orca_pairing_status: { paired: false },
  orca_pairing_save: { paired: true },
  orca_pairing_revoke: { paired: false },
  orca_stream_open: null,
  orca_stream_close: null,
  orca_stream_terminal: null,
  orca_stream_terminal_close: null,
  orca_stream_files: null,
  orca_stream_files_close: null,
  orca_popout_main: [],
  orca_popout_open: "tab-1",
  orca_popout_focus: null,
  orca_popout_request_restore: false,
  orca_popout_end: null,
  orca_popout_update: null,
  orca_popout_reload_preview: null,
  orca_popout_open_preview: null,
  orca_popout_todo_read: null,
  orca_popout_calendar_read: null,
  orca_popout_pin: null,
  orca_popout_pinned: false,
  orca_popout_restore: null,
  orca_popout_close: null,
  orca_popout_definition: null,
  orca_popout_place: null,
  orca_popout_open_file: null,
  orca_popout_open_diff: null,
  orca_popout_branch_switched: null,
  orca_popout_worktree_picked: null,
  orca_popout_files_deleted: null,
  orca_popout_file_moved: null,
  orca_popout_group_edit: null,
  orca_stream_viewport: null,
  orca_stream_input: null,
  claude_code_start: 1,
  claude_code_input: null,
  claude_code_resize: null,
  claude_code_close: null,
  antigravity_status: { installed: false, path: null, version: null },
  orca_preview_reply: null,
  formation_consents: [],
  jira_settings: { site: "", email: "", hasToken: false, boardId: null },
  jira_myself: { accountId: null, displayName: "", emailAddress: null },
  jira_connections: [],
  lsp_status: { state: "stopped", reason: "notStarted" },
  lsp_start: { state: "indexing" },
  lsp_stop: null,
  lsp_restart: { state: "indexing" },
  lsp_container_start: null,
  lsp_server_for: null,
  lsp_detect: [],
  lsp_claude_start: { paneKey: "tab_lsp:leaf_1", handle: "term_lsp" },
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
  terminal_themes: {
    themes: [
      { name: "Ghostty Default Style Dark", colors: { background: "#10203a", foreground: "#e0e0e0", cursor: "#e0e0e0", cursorAccent: "#10203a", selectionBackground: "#445566", selectionForeground: "#e0e0e0", palette: [] } },
      { name: "Builtin Tango Light", colors: { background: "#fafafa", foreground: "#202020", cursor: "#202020", cursorAccent: "#fafafa", selectionBackground: "#445566", selectionForeground: "#202020", palette: [] } },
    ],
    selection: { light: "Builtin Tango Light", dark: "Ghostty Default Style Dark", appearance: "system" },
  },
  fetch_images: {},
  slack_fetch_icons: {},
  claude_status: { state: "missing" },
  claude_model_settings: Object.fromEntries(
    ["slackSummary", "mailSummary"].map((purpose) => [purpose, { model: "sonnet", effort: "medium" }]),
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
  log_write: null,
  log_read: [],
  ...fixtures,
};
answers.claude_connection ??= { method: "subscription", subscription: answers.claude_status, apiKey: { state: "none" }, claude: answers.claude_status };
window.__e2e_mocks__ = {};
window.__e2e_calls__ = {};

const browseTree = {
  "/": ["home", "srv"],
  "/home": ["dev"],
  "/home/dev": [".config", "Documents", "workspace"],
  "/home/dev/workspace": ["api", "app", "web"],
  "/srv": [],
};

const selectedIn = {};
const orderIn = {};
const aiAccountNames = { ...(answers.ai_usage_settings?.accountNames ?? {}) };
const aiAccountOrder = [...(answers.ai_usage_settings?.accountOrder ?? [])];
const computed = {
  ai_usage_launchd_set: (args) => Boolean(args?.enabled),
  ai_usage_settings_set: ({ settings }) => ({ ...settings, accountNames: { ...aiAccountNames }, accountOrder: [...aiAccountOrder] }),
  ai_usage_account_name_set: ({ key, name }) => {
    const trimmed = name.trim();
    if (trimmed === "") delete aiAccountNames[key];
    else aiAccountNames[key] = trimmed;
    return { ...aiAccountNames };
  },
  ai_usage_account_order_set: ({ order }) => {
    aiAccountOrder.splice(0, aiAccountOrder.length, ...order);
    return [...aiAccountOrder];
  },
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
  lsp_settings: ({ environment, project }) => ({ environment, project, sshHost: null, servers: [] }),
  lsp_settings_set: ({ settings }) => settings,
  ssh_hosts: () => [],
  jira_sprint_issues: ({ sprintId }) => {
    const held = fixtures.jira_issues_of?.[sprintId];
    if (held === undefined) throw `Jira が 404 を返しました: no sprint ${sprintId}`;
    return held;
  },
  jira_set_board: ({ boardId }) => ({ ...fixtures.jira_settings, boardId }),
  jira_issue: ({ key }) => {
    const held = fixtures.jira_details?.[key];
    if (held === undefined) throw `Jira が 404 を返しました: no ticket ${key}`;
    return held;
  },
  jira_issue_types: ({ projectId }) => {
    const held = fixtures.jira_types_of?.[projectId];
    if (held === undefined) throw `Jira が 404 を返しました: no project ${projectId}`;
    return held;
  },
  orca_title_set: ({ target, key, title }) => (title.trim() === "" ? {} : { [target]: { [key]: title.trim() } }),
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
};
const answerOf = (cmd, args) => computed[cmd](args);

const invoke = async (cmd, args, options) => {
  if (cmd.startsWith("plugin:")) return real(cmd, args, options);
  window.__e2e_calls__[cmd] ??= [];
  // The record is read through the driver, which cannot carry bytes, so a raw body is recorded as {bytes, headers} with the bytes as numbers.
  const raw = args instanceof Uint8Array || args instanceof ArrayBuffer;
  window.__e2e_calls__[cmd].push(raw ? { bytes: Array.from(new Uint8Array(args)), headers: options?.headers ?? {} } : (args ?? null));
  if (!(cmd in window.__e2e_mocks__) && !(cmd in answers) && !(cmd in computed)) {
    window.__e2e_unmocked__ ??= [];
    window.__e2e_unmocked__.push(cmd);
    throw new Error(`e2e: unmocked command "${cmd}" (args ${JSON.stringify(args)})`);
  }
  const value = structuredClone(cmd in window.__e2e_mocks__ ? window.__e2e_mocks__[cmd] : cmd in answers ? answers[cmd] : answerOf(cmd, args));
  if (value?.__e2e_reject__ !== undefined) throw value.__e2e_reject__;
  if (value?.__e2e_hold__) {
    window.__e2e_release__ ??= {};
    window.__e2e_release__[cmd] ??= [];
    return new Promise((resolve, reject) => {
      window.__e2e_release__[cmd].push((answer) => (answer?.__e2e_reject__ !== undefined ? reject(answer.__e2e_reject__) : resolve(answer)));
    });
  }
  return value;
};
window.__TAURI__.core = { ...core, invoke };
