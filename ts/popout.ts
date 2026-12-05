// A-46: a page of its own, since `index.html` would start every screen again and answer the questions of the screen bridge twice.
// It loads only what draws a terminal, and the window has no permission of its own: what it does goes through the commands `orca_popout_*`.
// The red button is not handled here: Rust stops it and asks the Orca screen to close the tab, except for a file, whose text and save this page holds.
// A file is read from the disk again: nothing of the editor it left (the undo history, the scroll, the caret) comes with it. Its disk is read by the clock, because the watch of the disk belongs to the Orca screen.
// A place that a definition tab opens (A-34) is shown by the Orca screen in its own pane (`orca_popout_definition`).
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import type { PopoutPage } from "./bindings/PopoutPage";
import type { PopoutTab } from "./bindings/PopoutTab";
import type { Todo } from "./bindings/Todo";
import { $, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { initHint } from "./hint.js";
import { BRANCH_SVG, CLOSE_SVG, DATABASE_SVG, EDIT_SVG, fillIcons, FOLDER_SVG, SERVER_SVG, TICKET_SVG, TODO_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { initMenu, openMenu } from "./menu.js";
import { applyMenu, everyScreenOn, screenOn } from "./menu-state.js";
import { GROUP_COLORS } from "./project-groups.js";
import { initSplit } from "./split.js";
import { initToast, toast } from "./toast.js";
import { initTooltip } from "./tooltip.js";
import { onSchemaFailed } from "./database-schema.js";
import { setCopy, setCsvReport } from "./database-work.js";
import { closeFile, discardFiles, holdFiles, initOrcaEditor, openFile, refreshEditors, reloadPreview, renameFile, resolveServers, saveFile, setAutosaveMs, setPreviewReplyTarget, showEditors } from "./orca-editor.js";
import { initFileDrops } from "./orca-attach.js";
import { initOrcaDatabase, syncOrcaDatabase, syncOrcaDatabasePlace } from "./orca-database.js";
import { closeDatabaseTab, initDatabaseTabs, restoreDatabaseTab, showDatabaseTabs } from "./orca-database-tabs.js";
import { closeDefinition, initDefinition, openDefinition, showDefinitions } from "./orca-definition.js";
import { closeDiff, openDiff, refreshDiffs, showDiffs } from "./orca-diff.js";
import { type FilesContext, type FilesMode, filesMode, filesShown, initOrcaFiles, openFilesAs, refreshFiles, rereadChanges, syncFiles, toggleFiles, treeWatch } from "./orca-files.js";
import { openGroupEdit } from "./orca-project-tabs.js";
import { initOrcaJira, refreshOrcaJira, syncOrcaJira } from "./orca-jira.js";
import { initLsp } from "./orca-lsp.js";
import { databaseIcon, definitionIcon, diffIcon, fileIcon, lockIcon, mailIcon, statusIcon, todoIcon } from "./orca-status.js";
import { drawOrcaTodoList, initOrcaTodo, orcaTodoShown, syncOrcaTodo } from "./orca-todo.js";
import { showMail } from "./mail-window.js";
import { cleanupGroup, closeGroupDatabaseConnection, discardGroupFiles, groupActivePlace, groupFilesContext, groupOpenFiles, openGroupDatabaseQuery, openGroupDatabaseTable, openGroupDefinition, openGroupDiff, openGroupFile, openGroupJira, openGroupJiraNew, openGroupPlace, openGroupTodo, redrawGroup, refreshGroup, showGroup } from "./popout-group.js";
import { todoState } from "./todo-data.js";
import { rereadTodo, showTodo } from "./todo-window.js";
import { applyTerminalFont, applyTerminalTheme, fileUriToHtmlPath, hideTerminals, initOrcaTerminal, pathToFileUri, showTerminals, type TermPathAction, type TermSource } from "./orca-terminal.js";

const OWNER = "orca-popout";
const MODES: readonly [FilesMode, string, string][] = [
  ["history", "履歴", BRANCH_SVG],
  ["server", "言語サーバー", SERVER_SVG],
  ["database", "データベース", DATABASE_SVG],
  ["jira", "Jira", TICKET_SVG],
  ["todo", "Todo", TODO_SVG],
  ["files", "ファイル", FOLDER_SVG],
];

const GROUP_MODES: readonly [FilesMode, string, string][] = [
  ["database", "データベース", DATABASE_SVG],
  ["jira", "Jira", TICKET_SVG],
  ["todo", "Todo", TODO_SVG],
];

let current: PopoutTab | null = null;
let pickedWorktree: FilesContext | null = null;

// `error-card.ts` is not loaded in this page, so a failure is written to the log and shown as a card here (A-28).
function fail(e: unknown) {
  const text = String(e);
  invoke("log_write", { level: "error", source: "orca-popout", message: text }).catch(() => {});
  if ([...document.querySelectorAll(".error-card-text")].some((n) => n.textContent === text)) return;
  const card = tag("div", "error-card");
  card.setAttribute("role", "alert");
  const close = tag("button", "icon-btn error-card-close");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.onclick = () => card.remove();
  const body = tag("div", "error-card-body");
  body.append(tag("div", "error-card-text", text));
  card.append(body, close);
  $("error-cards").prepend(card);
}

const shows: { [K in PopoutTab["content"]["kind"]]: (tab: PopoutTab & { content: { kind: K } }) => void } = {
  claude: (tab) => showTerminal(tab),
  terminal: (tab) => showTerminal(tab),
  file: (tab) => showFile(tab),
  diff: (tab) => {
    const { path, relative, commit } = tab.content;
    showDocument(tab, () => openDiff(tab.environment, tab.project, path, relative, commit), closeDiff, showDiffs);
  },
  definition: (tab) => {
    const { kind: _kind, ...query } = tab.content;
    showDocument(tab, () => openDefinition({ ...query, tab: tab.tab }).tab.id, closeDefinition, showDefinitions);
  },
  database: (tab) => {
    const { connection, name, database, table, tab: selected, page, sql } = tab.content;
    showDocument(tab, () => restoreDatabaseTab(tab.environment, tab.project, { connection, name, database, table, tab: selected, page, sql }).id, closeDatabaseTab, showDatabaseTabs);
  },
  todo: (tab) => {
    showBody("todo");
    showTodo(tab.content.id, {
      fail,
      named: (name) => {
        $("popout-name").textContent = name;
      },
      gone: () => void invoke("orca_popout_close").catch(fail),
    });
  },
  mail: (tab) => {
    showBody("mail");
    showMail(tab.content.account, tab.content.id, tab.title, {
      fail,
      named: (name) => {
        $("popout-name").textContent = name;
        document.title = name;
      },
      gone: () => void invoke("orca_popout_close").catch(fail),
    });
  },
  group: (tab) => {
    showBody("group");
    showGroup(tab, {
      fail,
      toggleRightPane: (mode) => {
        if (filesShown() && filesMode() === mode) closeRightPane(mode);
        else openRightPane(mode);
      },
      syncRightPane: () => syncRightPane(),
    });
  },
};

// It is opened again only when the tab's conditions are other than the ones it was opened with, because the screen gives the tab at each change of its name or status too.
let opened: { key: string; id: string; close: (id: string) => void } | null = null;

function showDocument(tab: PopoutTab, open: () => string, close: (id: string) => void, show: (placements: { id: string; host: HTMLElement }[]) => void) {
  showBody("file");
  const key = JSON.stringify([tab.environment, tab.project, tab.content]);
  if (opened?.key !== key) {
    opened?.close(opened.id);
    opened = { key, id: open(), close };
  }
  show([{ id: opened.id, host: $("popout-file") }]);
}

function showBody(shown: "term" | "file" | "todo" | "mail" | "group") {
  $("popout-term").hidden = shown !== "term";
  $("popout-file").hidden = shown !== "file";
  $("popout-todo").hidden = shown !== "todo";
  $("popout-mail").hidden = shown !== "mail";
  $("popout-group").hidden = shown !== "group";
}

function showFile(tab: PopoutTab & { content: { kind: "file" } }) {
  const { path, relative, server, replyTerminal } = tab.content;
  showBody("file");
  const id = renameFile(tab.tab, relative) ? tab.tab : openFile(tab.environment, tab.project, path, relative, server, tab.tab);
  setPreviewReplyTarget(id, replyTerminal ?? null);
  showEditors([{ id, host: $("popout-file") }]);
}

function showTerminal(tab: PopoutTab & { content: { kind: "claude" | "terminal" } }) {
  showBody("term");
  const { handle, path, stream, ended } = tab.content;
  const source = { kind: stream ? ("stream" as const) : ("mirror" as const), handle, path, environment: tab.environment, ended };
  showTerminals([{ id: handle, source, host: $("popout-term") }], handle, OWNER);
}

// Outside the worktree, a saved environment opens only HTML links (`orca_remote_html_open`) and refuses the others (#1692, #1796).
async function openTerminalLink(source: TermSource, uri: string) {
  const { path, environment } = source;
  let relative: string;
  try {
    relative = await invoke("orca_link_relative", { uri, path });
  } catch (e) {
    if (environment !== null) {
      const htmlPath = fileUriToHtmlPath(uri);
      if (htmlPath === null) throw e;
      await invoke("orca_remote_html_open", { path: htmlPath, environment });
      return;
    }
    await invoke("orca_link_open", { uri });
    return;
  }
  if (/\.html?$/i.test(relative)) await invoke("orca_file_open_in_browser", { path, relative, environment });
  else await invoke("orca_popout_open_file", { path, relative });
}

async function openTerminalPath(source: TermSource, target: OrcaTermPath, action: TermPathAction) {
  if (target.kind === "outside") {
    if (target.html) await invoke("orca_remote_html_open", { path: target.path, environment: source.environment });
    else await invoke("orca_link_open", { uri: pathToFileUri(target.path) });
    return;
  }
  if (action === "browser" || action === "preview") {
    await invoke("orca_file_open_in_browser", { path: source.path, relative: target.path, environment: source.environment });
  } else {
    await invoke("orca_popout_open_file", { path: source.path, relative: target.path });
  }
}

function iconOf(tab: PopoutTab) {
  const { content } = tab;
  if (content.kind === "file") return content.server === null ? fileIcon() : lockIcon();
  if (content.kind === "diff") return diffIcon();
  if (content.kind === "definition") return definitionIcon();
  if (content.kind === "database") return databaseIcon();
  if (content.kind === "todo") return todoIcon();
  if (content.kind === "mail") return mailIcon();
  return statusIcon(tab.status, tab.label);
}

const hasRightPane = (tab: PopoutTab | null) => tab !== null && tab.content.kind !== "todo" && tab.content.kind !== "mail";

function filesContextOf(tab: PopoutTab | null): FilesContext | null {
  if (!hasRightPane(tab)) return null;
  if (tab!.content.kind === "group") {
    const ctx = groupFilesContext();
    if (pickedWorktree !== null && ctx !== null && pickedWorktree.project === ctx.project && pickedWorktree.target === ctx.target) return pickedWorktree;
    pickedWorktree = null;
    return ctx;
  }
  if (pickedWorktree !== null && pickedWorktree.project === tab!.project && pickedWorktree.target === tab!.environment) return pickedWorktree;
  pickedWorktree = null;
  if (tab!.files === null) return null;
  return { target: tab!.environment, path: tab!.files.path, label: tab!.files.label, project: tab!.project, branch: tab!.files.branch };
}

let modeSetKind: "all" | "group" | null = null;

function drawModeButtons() {
  const box = $("popout-modes");
  const sep = $("popout-sep");
  if (!hasRightPane(current)) {
    box.replaceChildren();
    modeSetKind = null;
    box.hidden = true;
    sep.hidden = true;
    if (filesShown()) toggleFiles();
    return;
  }
  const isGroup = current!.content.kind === "group";
  const wantKind = isGroup ? "group" : "all";
  if (modeSetKind !== wantKind || box.childElementCount === 0) {
    modeSetKind = wantKind;
    box.replaceChildren();
    for (const [mode, label, svg] of isGroup ? GROUP_MODES : MODES) {
      const button = tag("button", "icon-btn orca-tab-mode");
      button.type = "button";
      button.dataset.mode = mode;
      button.setAttribute("aria-label", label);
      button.innerHTML = svg;
      button.onclick = () => {
        if (isGroup && filesShown() && filesMode() === mode) closeRightPane(mode);
        else openRightPane(mode);
      };
      box.append(button);
    }
  }
  const open = filesShown();
  if (isGroup) {
    box.hidden = false;
    sep.hidden = false;
  } else {
    box.hidden = open;
    sep.hidden = open;
  }
}

let popoutTodoSeq = 0;

function applyPopoutTodo(data: Todo) {
  todoState.todo = data;
  todoState.kept = false;
  todoState.projectById = new Map(data.projects.map((p) => [p.id, p]));
  todoState.taskById = new Map(data.tasks.map((t) => [t.id, t]));
  drawOrcaTodoList();
}

async function loadPopoutTodo(cachedOnly: boolean) {
  if (!screenOn("todo")) return;
  const seq = ++popoutTodoSeq;
  if (cachedOnly || todoState.todo === null) {
    try {
      const cached = await invoke("todoist_cached");
      if (seq !== popoutTodoSeq) return;
      if (cached !== null) applyPopoutTodo(cached);
    } catch {
      // Cache read failure is silent; live load follows when not cachedOnly.
    }
    if (cachedOnly) return;
  }
  try {
    const data = await invoke("todoist_load", { withDone: false });
    if (seq !== popoutTodoSeq) return;
    if (data !== null) applyPopoutTodo(data);
  } catch (e) {
    if (seq === popoutTodoSeq) fail(e);
  }
}

function syncRightPane() {
  drawModeButtons();
  const ctx = filesContextOf(current);
  const open =
    current?.content.kind === "group"
      ? groupOpenFiles()
      : current?.content.kind === "file" && current.content.server === null && ctx !== null && current.content.path === ctx.path
        ? new Set([current.content.relative])
        : new Set<string>();
  syncFiles(ctx, open);
  const place =
    current?.content.kind === "group"
      ? groupActivePlace()
      : hasRightPane(current)
        ? { environment: current!.environment, project: current!.project }
        : null;
  syncOrcaDatabasePlace(place);
}

function openRightPane(next: FilesMode) {
  openFilesAs(next);
  drawModeButtons();
  document.getElementById(`orca-files-mode-${next}`)?.focus({ preventScroll: true });
}

function closeRightPane(from: FilesMode) {
  if (!filesShown()) return;
  toggleFiles();
  drawModeButtons();
  document.querySelector<HTMLElement>(`#popout-modes .orca-tab-mode[data-mode="${from}"]`)?.focus({ preventScroll: true });
}

// The dot of the group's color before the title, as the tab of the main window has it (A-58): neutral for a single project's window that is no group yet.
function drawGroupDot(tab: PopoutTab) {
  const dot = $("popout-dot");
  dot.hidden = tab.content.kind !== "group";
  const color = tab.content.kind === "group" ? tab.content.color : null;
  if (color === null) delete dot.dataset.groupColor;
  else dot.dataset.groupColor = color;
}

// The window reads no group (A-58), so the edit of its title only asks the screen to save it, and the window gets the new title with the next tab (A-46, #2159).
function editGroupTitle() {
  if (current?.content.kind !== "group") return;
  const wasColor = current.content.color;
  const color = GROUP_COLORS.find(([name]) => name === wasColor)?.[0] ?? null;
  openGroupEdit({ id: current.tab, name: current.title, color }, $("popout-title"), async (_tab, name, picked) => {
    await invoke("orca_popout_group_edit", { name, color: picked });
  });
}

function draw(tab: PopoutTab) {
  current = tab;
  drawGroupDot(tab);
  $("popout-icon").replaceChildren(iconOf(tab));
  $("popout-name").textContent = tab.title;
  document.title = tab.title;
  $("popout-restore").hidden = false;
  (shows[tab.content.kind] as (tab: PopoutTab) => void)(tab);
  syncRightPane();
}

async function drawLook() {
  const [themes, fonts, editor] = await Promise.all([invoke("terminal_themes"), invoke("font_settings"), invoke("editor_settings")]);
  setAutosaveMs(editor.autosaveMs);
  const root = document.documentElement.style;
  if (fonts.editor.family) root.setProperty("--editor-family", `${JSON.stringify(fonts.editor.family)}, ui-monospace, Menlo, monospace`);
  root.setProperty("--editor-size", `${fonts.editor.size}px`);
  if (fonts.app.family) root.setProperty("--ff-app", `${JSON.stringify(fonts.app.family)}, -apple-system, sans-serif`);
  if (fonts.app.size !== 14) root.setProperty("--fs-app", String(fonts.app.size / 14));
  if (fonts.mail.family) root.setProperty("--ff-mail", `${JSON.stringify(fonts.mail.family)}, var(--ff-base)`);
  if (fonts.mail.size !== 14) root.setProperty("--fs-mail", String(fonts.mail.size / 14));
  if (fonts.mono.family) root.setProperty("--ff-mono", `${JSON.stringify(fonts.mono.family)},`);
  const colorsOf = (name: string) => themes.themes.find((t) => t.name === name)?.colors;
  const [light, dark] = [colorsOf(themes.selection.light), colorsOf(themes.selection.dark)];
  applyTerminalTheme(light && dark ? { light, dark, appearance: themes.selection.appearance } : null);
  const pick = fonts.orcaWork;
  applyTerminalFont({ family: pick.family, size: pick.size });
}

async function closeWindow() {
  if (current?.content.kind === "file" && !(await closeFile(current.tab))) return;
  if (current?.content.kind === "group" && !(await cleanupGroup())) return;
  invoke("orca_popout_close").catch(fail);
}

async function restore() {
  const tab = current;
  if (tab?.content.kind === "group") {
    if (!(await cleanupGroup())) return;
    invoke("orca_popout_restore").catch(fail);
    return;
  }
  if (tab?.content.kind !== "file") {
    // The terminal stops here first, so the keys not sent yet go before the screen shows it again.
    hideTerminals(OWNER);
    invoke("orca_popout_restore").catch(fail);
    return;
  }
  if (!((await saveFile(tab.tab)) && (await closeFile(tab.tab)))) return;
  try {
    await invoke("orca_popout_restore");
  } catch (e) {
    fail(e);
    draw(tab);
  }
}

async function init() {
  fillIcons();
  initToast();
  initTooltip();
  initMenu();
  initHint();
  initFileDrops();
  initSplit(document.body, $("orca-files-split"), { side: "right", min: 0.15, max: 0.4, initial: 0.22, property: "--files-w" });
  initOrcaTerminal(
    fail,
    (source, uri) => void openTerminalLink(source, uri).catch(fail),
    (source, target, action) => void openTerminalPath(source, target, action).catch(fail),
  );
  initOrcaEditor({
    changed: () => {
      if (current?.content.kind === "file") showFile(current as PopoutTab & { content: { kind: "file" } });
      else if (current?.content.kind === "group") redrawGroup();
    },
    error: fail,
    definition: (query) => {
      if (current?.content.kind === "group") return openGroupDefinition(query);
      const { tab: _tab, ...rest } = query;
      void invoke("orca_popout_definition", { query: rest }).catch(fail);
    },
    serve: () => {},
    mayAsk: () => true,
    closePreviewTab: (id) => {
      if (current?.content.kind === "group") {
        void closeFile(id).then(() => redrawGroup());
        return;
      }
      void closeWindow();
    },
  });
  initLsp({
    changed: ({ target, project }) => {
      resolveServers(target, project);
      void invoke("orca_popout_lsp_changed", { target, project }).catch(fail);
    },
    started: (launched, target) => void invoke("orca_popout_lsp_started", { paneKey: launched.paneKey, handle: launched.handle, target }).catch(fail),
  });
  initOrcaDatabase({
    table: (profile, database, table) => {
      if (current?.content.kind === "group") return openGroupDatabaseTable(profile, database, table);
      void invoke("orca_popout_open_database_table", { connection: profile.id, name: profile.name, database, table }).catch(fail);
    },
    query: (profile, database) => {
      if (current?.content.kind === "group") return openGroupDatabaseQuery(profile, database);
      void invoke("orca_popout_open_database_query", { connection: profile.id, name: profile.name, database }).catch(fail);
    },
    gone: (connection) => {
      if (current?.content.kind === "group") closeGroupDatabaseConnection(connection);
      void invoke("orca_popout_database_gone", { connection }).catch(fail);
    },
  });
  initOrcaJira({
    open: (key, boardId) => {
      if (current?.content.kind === "group") return openGroupJira(key, boardId);
      void invoke("orca_popout_open_jira", { key, boardId }).catch(fail);
    },
    create: (boardId, sprintId) => {
      if (current?.content.kind === "group") return openGroupJiraNew(boardId, sprintId);
      void invoke("orca_popout_open_jira_new", { boardId, sprintId }).catch(fail);
    },
  });
  initOrcaTodo({
    open: (id) => {
      if (current?.content.kind === "group") return openGroupTodo(id);
      void invoke("orca_popout_open_todo", { id }).catch(fail);
    },
    changed: () => {
      if (current?.content.kind === "group") redrawGroup();
    },
    load: () => void loadPopoutTodo(false),
  });
  initOrcaFiles({
    open: (relative) => {
      const ctx = filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupFile(ctx.path, relative);
      void invoke("orca_popout_open_file", { path: ctx.path, relative }).catch(fail);
    },
    diff: (relative) => {
      const ctx = filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupDiff(ctx.path, relative, null);
      void invoke("orca_popout_open_diff", { path: ctx.path, relative, commit: null }).catch(fail);
    },
    commitDiff: (relative, commit) => {
      const ctx = filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupDiff(ctx.path, relative, commit);
      void invoke("orca_popout_open_diff", { path: ctx.path, relative, commit }).catch(fail);
    },
    close: closeRightPane,
    syncDatabase: syncOrcaDatabase,
    syncJira: (visible, place) =>
      syncOrcaJira(
        visible,
        place ??
          (current?.content.kind === "group"
            ? groupActivePlace()
            : hasRightPane(current)
              ? { environment: current!.environment, project: current!.project }
              : null),
      ),
    refreshJira: refreshOrcaJira,
    syncTodo: syncOrcaTodo,
    switched: (here, branch) => {
      if (pickedWorktree !== null && pickedWorktree.path === here.path && pickedWorktree.target === here.target) {
        const end = here.branch === null ? "" : ` ・ ${here.branch}`;
        const repo = end !== "" && here.label.endsWith(end) ? here.label.slice(0, here.label.length - end.length) : here.label.split(" ・ ")[0];
        pickedWorktree = { ...pickedWorktree, label: `${repo} ・ ${branch}`, branch };
        syncRightPane();
      }
      void invoke("orca_popout_branch_switched", { path: here.path, branch }).catch(fail);
    },
    picked: (here, worktree) => {
      const end = here.branch === null ? "" : ` ・ ${here.branch}`;
      const repo = end !== "" && here.label.endsWith(end) ? here.label.slice(0, here.label.length - end.length) : here.label.split(" ・ ")[0];
      const label = worktree.name ? `${repo} ・ ${worktree.name}` : repo;
      pickedWorktree = { target: here.target, path: worktree.path, label, project: here.project, branch: worktree.gitBranch || null };
      syncRightPane();
      void invoke("orca_popout_worktree_picked", { path: worktree.path, name: worktree.name, gitBranch: worktree.gitBranch }).catch(fail);
    },
    read: () => {},
    moved: () => {
      if (current?.content.kind === "file" || current?.content.kind === "group") refreshEditors();
      if (current?.content.kind === "diff" || current?.content.kind === "group") refreshDiffs();
    },
    watching: () => {},
    deleted: (here, deleted) => {
      if (current?.content.kind === "group") {
        for (const { relative, folder } of deleted) discardGroupFiles(here.target, here.project, here.path, relative, folder);
        if (deleted.length > 0) void invoke("orca_popout_files_deleted", { path: here.path, deleted }).catch(fail);
        return;
      }
      let closed = false;
      for (const { relative, folder } of deleted) closed = discardFiles(here.target, here.project, here.path, relative, folder) || closed;
      if (deleted.length > 0) void invoke("orca_popout_files_deleted", { path: here.path, deleted }).catch(fail);
      if (closed) void invoke("orca_popout_close").catch(fail);
    },
    moving: async (here, from) => {
      const release = await holdFiles(here.target, here.project, here.path, from);
      return (to) => {
        const changed = release(to);
        if (changed && to !== null && current?.content.kind === "file" && current.content.server === null && current.content.path === here.path && (current.content.relative === from || current.content.relative.startsWith(`${from}/`))) {
          const relative = to + current.content.relative.slice(from.length);
          const title = relative.split("/").pop() || relative;
          current = { ...current, title, content: { ...current.content, relative } };
          $("popout-name").textContent = title;
          document.title = title;
          syncRightPane();
        } else if (changed && current?.content.kind === "group") {
          redrawGroup();
        }
        if (to !== null) void invoke("orca_popout_file_moved", { path: here.path, from, to }).catch(fail);
      };
    },
  });
  initDefinition({
    open: (place) => {
      if (current?.content.kind === "group") return openGroupPlace(place);
      void invoke("orca_popout_place", { path: place.path, outside: place.outside, line: place.line, character: place.character }).catch(fail);
    },
  });
  const lost = (connection: string, error: string) => void invoke("orca_popout_lost", { connection, error }).catch(fail);
  initDatabaseTabs({ lost });
  onSchemaFailed(lost);
  setCsvReport({ saved: (text) => toast(text), failed: fail });
  setCopy(async (text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      fail(e);
    }
  });
  // In files mode, the clock refreshes only git change marks (`rereadChanges`) instead of re-listing every open folder; focus return reloads the tree.
  const reread = () => {
    if (document.hidden) return;
    refreshEditors();
    refreshDiffs();
    if (current?.content.kind === "group") refreshGroup();
    if (treeWatch() !== null) rereadChanges();
    else refreshFiles(true);
  };
  window.setInterval(reread, periodMs("orcaClock", 10_000));
  document.addEventListener("visibilitychange", () => {
    reread();
    if (!document.hidden && hasRightPane(current) && orcaTodoShown()) void loadPopoutTodo(true);
  });
  window.addEventListener("focus", () => refreshFiles());
  const pin = $<HTMLButtonElement>("popout-pin");
  pin.onclick = () => {
    const pinned = pin.getAttribute("aria-pressed") !== "true";
    pin.setAttribute("aria-pressed", String(pinned));
    invoke("orca_popout_pin", { pinned }).catch((e) => {
      pin.setAttribute("aria-pressed", String(!pinned));
      fail(e);
    });
  };
  try {
    pin.setAttribute("aria-pressed", String(await invoke("orca_popout_pinned")));
  } catch (e) {
    fail(e);
  }
  $("popout-restore").onclick = () => void restore();
  $("popout-title").ondblclick = editGroupTitle;
  $("popout-title").oncontextmenu = (e) => {
    if (current?.content.kind !== "group") return;
    e.preventDefault();
    openMenu($("popout-title"), [{ label: "グループを編集", color: "var(--accent)", icon: EDIT_SVG, current: false, pick: editGroupTitle }], { at: { x: e.clientX, y: e.clientY } });
  };
  const channel = new window.__TAURI__.core.Channel<PopoutPage>();
  channel.onmessage = (page) => {
    if (page.kind === "close") {
      void closeWindow();
      return;
    }
    if (page.kind === "reloadPreview") {
      if (current?.content.kind === "file") {
        current = { ...current, content: { ...current.content, replyTerminal: page.replyTerminal ?? undefined } };
        setPreviewReplyTarget(current.tab, page.replyTerminal);
        reloadPreview(current.tab);
      }
      return;
    }
    // A right pane that shows Todo reads only while the window is seen: the visibilitychange below reads when it is seen again (T-11, A-49).
    if (page.kind === "todoRead") {
      if (current?.content.kind === "todo") rereadTodo();
      else if (!document.hidden && hasRightPane(current) && orcaTodoShown()) void loadPopoutTodo(true);
      return;
    }
    if (JSON.stringify(page.tab) === JSON.stringify(current)) return;
    draw(page.tab);
    if (!document.hidden && hasRightPane(current) && orcaTodoShown()) void loadPopoutTodo(true);
  };
  await invoke("side_menu_settings").then(
    (settings) => applyMenu(settings.items),
    () => applyMenu(everyScreenOn()),
  );
  try {
    await drawLook();
  } catch (e) {
    fail(e);
  }
  try {
    draw(await invoke("orca_popout_attach", { channel }));
  } catch (e) {
    fail(e);
  }
}

void init();
