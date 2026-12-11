// A-46: a page of its own, since `index.html` would start every screen again and answer the questions of the screen bridge twice.
// It loads only what draws a terminal, and the window has no permission of its own: what it does goes through the commands `orca_popout_*`.
// The red button is not handled here: Rust stops it and asks the Orca screen to close the tab, except for a file, whose text and save this page holds, and a group, which asks the owner here first (end, return to the screen, or stay).
// A file is read from the disk again: nothing of the editor it left (the undo history, the scroll, the caret) comes with it. Its disk is read by the clock, because the watch of the disk belongs to the Orca screen.
// A place that a definition tab opens (A-34) is shown by the Orca screen in its own pane (`orca_popout_definition`).
import type { PopoutPage } from "./bindings/PopoutPage";
import type { PopoutTab } from "./bindings/PopoutTab";
import { closeCalendarClaude } from "./calendar-claude.js";
import { closeMailClaude } from "./mail-claude.js";
import { closeAllDatabaseTerminals } from "./database-terminal.js";
import type { OrcaBot } from "./bindings/OrcaBot";
import { $ } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { logError, showFailure } from "./error-card.js";
import { applyFontSettings } from "./font-settings.js";
import { initHint } from "./hint.js";
import { EDIT_SVG, fillIcons } from "./icons.js";
import { invoke } from "./ipc.js";
import { initMenu, openMenu } from "./menu.js";
import { confirmCloseDatabase } from "./nav.js";
import { applyMenu, everyScreenOn } from "./menu-state.js";
import { GROUP_COLORS } from "./project-groups.js";
import { initScreenBridge } from "./screen-bridge.js";
import { closeThreadClaude } from "./slack-thread.js";
import { initToast } from "./toast.js";
import { initTooltip } from "./tooltip.js";
import { closeFile, discardFiles, holdFiles, initOrcaEditor, openFile, refreshEditors, reloadPreview, renameFile, resolveServers, saveFile, setAutosaveMs, setPreviewReplyTarget, showEditors } from "./orca-editor.js";
import { initFileDrops } from "./orca-attach.js";
import { closeDefinition, initDefinition, openDefinition, showDefinitions } from "./orca-definition.js";
import { closeDiff, openDiff, refreshDiffs, showDiffs } from "./orca-diff.js";
import { onScreenChanged } from "./screen-bridge.js";
import { type FilesContext, filesShown, initOrcaFiles, initOrcaFileSplits, moveRailMode, projectOptionId, refreshFiles, rereadChanges, syncFiles, toggleFiles, toggleRailMode, treeWatch } from "./orca-files.js";
import { openGroupEdit } from "./orca-project-tabs.js";
import { botOfHome, initBotPanel, onBotsStale, setBots, syncBotPanel } from "./orca-bot-panel.js";
import { folderWorktree } from "./orca-folder.js";
import { focusRail, initOrcaRail, setRailLayout, syncRailPressed } from "./orca-rail.js";
import { renderPaneSessionBar, syncSessionPolling } from "./orca-sessions.js";
import { initLsp } from "./orca-lsp.js";
import { showMail } from "./mail-window.js";
import { askEndGroup, cleanupGroup, discardGroupFiles, groupActiveTabId, groupFilesContext, groupHomeProject, groupFilesOptions, groupOpenFiles, groupOpenFilesIn, groupProjects, groupSelectedContext, openGroupDefinition, openGroupDiff, openGroupFile, openGroupPlace, openGroupPreview, redrawGroup, refreshGroup, showGroup } from "./popout-group.js";
import { mountCalendarEvent, rereadCalendarEvent, showCalendarEvent } from "./popout-calendar-event.js";
import { showCalendarFeature } from "./popout-calendar-feature.js";
import { showDatabaseFeature } from "./popout-database-feature.js";
import { showJiraFeature } from "./popout-jira-feature.js";
import { showMailFeature } from "./popout-mail-feature.js";
import { showSlackFeature } from "./popout-slack-feature.js";
import { rereadTodoFeature, showTodoFeature } from "./popout-todo-feature.js";
import { rereadTodo, showTodo } from "./todo-window.js";
import { applyTerminalTheme, hideTerminals, initOrcaTerminal, showTerminals } from "./orca-terminal.js";
import { openTerminalLink, openTerminalPath, popoutTabIcon } from "./orca-work-tab.js";
import { threadHtml } from "./views/mail.js";
import { orcaBotPanelHtml, orcaFilesHtml, orcaSessionModalHtml } from "./views/orca.js";
import { todoDetailHtml } from "./views/todo.js";

const OWNER = "orca-popout";

let current: PopoutTab | null = null;
const pickedWorktrees = new Map<string, { tab: string; ctx: FilesContext }>();

const activeTabKey = () => (current?.content.kind === "group" ? (groupActiveTabId() ?? "") : (current?.tab ?? ""));

function activePickedWorktrees(): Map<string, FilesContext> {
  const tabKey = activeTabKey();
  const out = new Map<string, FilesContext>();
  for (const [id, entry] of pickedWorktrees) {
    if (entry.tab === tabKey) out.set(id, entry.ctx);
    else pickedWorktrees.delete(id);
  }
  return out;
}

// A-65: the window of a single project's home closes with its bot, unless another bot's home is in the same project; a group's window stays, as the group's tab does on the screen.
function closeBotHome(bot: OrcaBot, others: OrcaBot[]) {
  if (current?.content.kind !== "group" || current.content.groupName !== null) return;
  const project = groupHomeProject(bot);
  if (project === undefined || others.some((o) => o.environment === bot.environment && groupHomeProject(o) === project)) return;
  void closeWindow();
}

const fail = (e: unknown) => showFailure("orca-popout", e);

// A-65: the bots of the list, which the group window of a bot's home draws its panel from. A read of the background: a failure is in the log only (A-28).
async function loadBots() {
  try {
    setBots(await invoke("orca_bots_list"));
  } catch (e) {
    logError("orca-popout", e);
  }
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
  calendarEvent: (tab) => {
    showBody("calendarEvent");
    // The event has no tab in a pane to put back.
    $("popout-restore").hidden = true;
    showCalendarEvent(tab.content, {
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
      syncRightPane: () => syncRightPane(),
    });
  },
  feature: (tab) => {
    const { feature } = tab.content;
    showBody("feature");
    if (feature === "todo") showTodoFeature({ fail });
    else if (feature === "mail") showMailFeature({ fail });
    else if (feature === "calendar") showCalendarFeature();
    else if (feature === "slack") showSlackFeature();
    else if (feature === "database") showDatabaseFeature();
    else showJiraFeature();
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

function showBody(shown: "term" | "file" | "todo" | "mail" | "calendarEvent" | "group" | "feature") {
  $("popout-term").hidden = shown !== "term";
  if (shown !== "term") renderPaneSessionBar($("popout-sbar"), null);
  $("popout-file").hidden = shown !== "file";
  $("popout-todo").hidden = shown !== "todo";
  $("popout-mail").hidden = shown !== "mail";
  $("popout-calendar-event").hidden = shown !== "calendarEvent";
  $("popout-group").hidden = shown !== "group";
  $("popout-feature").hidden = shown !== "feature";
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
  renderPaneSessionBar($("popout-sbar"), handle);
}

const terminalOpenHandlers = {
  openFile: (path: string, relative: string) => invoke("orca_popout_open_file", { path, relative }),
};

const hasRightPane = (tab: PopoutTab | null) => tab !== null && tab.content.kind !== "todo" && tab.content.kind !== "mail" && tab.content.kind !== "calendarEvent" && tab.content.kind !== "feature";

const needsSessionPolling = () => current !== null && (current.content.kind === "claude" || current.content.kind === "terminal" || current.content.kind === "group");

// A-65: the home of a bot that the window shows, whatever kind of tab it holds. The list of bots is read by this page too, and the bot is the one whose home is the worktree of the tab (every bot's home is in the same project).
// A group window has a worktree only once its layout selects a tab: before that the first tab stands in, and a bot read for it would be the wrong one.
function windowBot(tab: PopoutTab | null): { bot: OrcaBot; ctx: FilesContext } | null {
  if (tab === null || !hasRightPane(tab)) return null;
  const here =
    tab.content.kind === "group"
      ? groupSelectedContext()
      : tab.files === null
        ? null
        : { target: tab.environment, path: tab.files.path, project: tab.project };
  const bot = here === null ? null : botOfHome(here.target, here.path, here.project);
  const ctx = bot === null || here === null ? null : botFiles(bot, here.project);
  return bot === null || ctx === null ? null : { bot, ctx };
}

// The file pane of a bot's folder reads the folder workspace, which is no path of this disk (`ts/orca-folder.ts`).
const botFiles = (bot: OrcaBot, project: string): FilesContext | null =>
  bot.folderWorkspaceId === null ? null : { target: bot.environment, path: folderWorktree(bot.folderWorkspaceId), label: bot.name, project, branch: null };

function filesContextOf(tab: PopoutTab | null): FilesContext | null {
  if (!hasRightPane(tab)) return null;
  const pickedMap = activePickedWorktrees();
  const held = windowBot(tab);
  if (held !== null) return held.ctx;
  if (tab!.content.kind === "group") {
    const ctx = groupFilesContext();
    if (ctx === null) return null;
    return pickedMap.get(projectOptionId(ctx.target, ctx.project)) ?? ctx;
  }
  const picked = pickedMap.get(projectOptionId(tab!.environment, tab!.project));
  if (picked !== undefined) return picked;
  if (tab!.files === null) return null;
  return { target: tab!.environment, path: tab!.files.path, label: tab!.files.label, project: tab!.project, branch: tab!.files.branch };
}

function syncRightPane() {
  const show = hasRightPane(current);
  const held = windowBot(current);
  // The panel takes the place of the file pane and the rail, as in the window of the screen.
  syncBotPanel(held?.bot ?? null);
  $("orca-rail").hidden = !show || held !== null;
  if (!show && filesShown()) toggleFiles();
  const ctx = filesContextOf(current);
  const open =
    current?.content.kind === "group"
      ? held !== null
        ? groupOpenFilesIn(ctx)
        : groupOpenFiles()
      : current?.content.kind === "file" && current.content.server === null && ctx !== null && current.content.path === ctx.path
        ? new Set([current.content.relative])
        : new Set<string>();
  const options = current?.content.kind === "group" ? groupFilesOptions(ctx, activePickedWorktrees()) : [];
  syncFiles(ctx, open, options);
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
  syncSessionPolling(!document.hidden && needsSessionPolling());
  drawGroupDot(tab);
  $("popout-icon").replaceChildren(popoutTabIcon(tab));
  $("popout-name").textContent = tab.title;
  document.title = tab.title;
  $("popout-restore").hidden = false;
  (shows[tab.content.kind] as (tab: PopoutTab) => void)(tab);
  syncRightPane();
}

async function drawLook() {
  const [themes, fonts, editor] = await Promise.all([invoke("terminal_themes"), invoke("font_settings"), invoke("editor_settings")]);
  setAutosaveMs(editor.autosaveMs);
  applyFontSettings(fonts);
  const colorsOf = (name: string) => themes.themes.find((t) => t.name === name)?.colors;
  const [light, dark] = [colorsOf(themes.selection.light), colorsOf(themes.selection.dark)];
  applyTerminalTheme(light && dark ? { light, dark, appearance: themes.selection.appearance } : null);
}

// The records tab of the database gathers changes that are not sent (D-10), and only the window of the database tab holds any: the page asks before it goes, as the screen asks before it leaves them (A-46).
const askDatabase = (anchor: string, go: () => void) => confirmCloseDatabase($(anchor), go);

async function closeWindow() {
  if (askDatabase("popout-title", () => void closeWindow())) return;
  if (current?.content.kind === "file" && !(await closeFile(current.tab))) return;
  if (current?.content.kind === "group") {
    const answer = await askEndGroup();
    if (answer === "cancel") return;
    if (answer === "restore") return restore();
    if (!(await cleanupGroup())) return;
  }
  if (current?.content.kind === "feature" && current.content.feature === "database") closeAllDatabaseTerminals();
  if (current?.content.kind === "feature" && current.content.feature === "calendar") closeCalendarClaude();
  if (current?.content.kind === "feature" && current.content.feature === "slack") closeThreadClaude();
  if (current?.content.kind === "feature" && current.content.feature === "mail") closeMailClaude();
  invoke("orca_popout_close").catch(fail);
}

async function restore() {
  if (askDatabase("popout-restore", () => void restore())) return;
  const tab = current;
  if (tab?.content.kind === "group") {
    if (!(await cleanupGroup())) return;
    invoke("orca_popout_restore").catch(fail);
    return;
  }
  if (tab?.content.kind !== "file") {
    // The terminal stops here first, so the keys not sent yet go before the screen shows it again.
    hideTerminals(OWNER);
    if (tab?.content.kind === "feature" && tab.content.feature === "database") closeAllDatabaseTerminals();
    if (tab?.content.kind === "feature" && tab.content.feature === "calendar") closeCalendarClaude();
    if (tab?.content.kind === "feature" && tab.content.feature === "slack") closeThreadClaude();
    if (tab?.content.kind === "feature" && tab.content.feature === "mail") closeMailClaude();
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
  $("popout-todo").insertAdjacentHTML("beforeend", todoDetailHtml);
  $("popout-mail").insertAdjacentHTML("beforeend", threadHtml);
  mountCalendarEvent();
  $("popout-body").insertAdjacentHTML("beforeend", orcaFilesHtml);
  $("popout-body").insertAdjacentHTML("beforeend", orcaBotPanelHtml);
  document.body.insertAdjacentHTML("beforeend", orcaSessionModalHtml);
  fillIcons();
  initToast();
  initTooltip();
  initMenu();
  initHint();
  initScreenBridge();
  initFileDrops();
  initOrcaFileSplits($("popout-body"));
  initBotPanel({
    redraw: () => {
      if (current !== null) syncRightPane();
    },
    pathOf: () => null,
    openFile: (_bot, relative) => {
      const held = windowBot(current);
      if (held === null) return;
      if (current?.content.kind === "group") openGroupFile(held.ctx.path, relative, held.ctx);
      else if (current?.files) void invoke("orca_popout_open_file", { path: current.files.path, relative }).catch(fail);
    },
    closeHome: closeBotHome,
    projects: groupProjects,
  });
  onBotsStale(() => void loadBots());
  onScreenChanged("bots", () => void loadBots());
  initOrcaTerminal(
    fail,
    (source, uri) => void openTerminalLink(source, uri, terminalOpenHandlers).catch(fail),
    (source, target, action) => void openTerminalPath(source, target, action, terminalOpenHandlers).catch(fail),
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
  initOrcaFiles({
    open: (relative, here) => {
      const ctx = here ?? filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupFile(ctx.path, relative, ctx);
      void invoke("orca_popout_open_file", { path: ctx.path, relative }).catch(fail);
    },
    diff: (relative, here) => {
      const ctx = here ?? filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupDiff(ctx.path, relative, null, ctx);
      void invoke("orca_popout_open_diff", { path: ctx.path, relative, commit: null }).catch(fail);
    },
    commitDiff: (relative, commit, here) => {
      const ctx = here ?? filesContextOf(current);
      if (ctx === null) return;
      if (current?.content.kind === "group") return openGroupDiff(ctx.path, relative, commit, ctx);
      void invoke("orca_popout_open_diff", { path: ctx.path, relative, commit }).catch(fail);
    },
    switched: (here, branch) => {
      const key = projectOptionId(here.target, here.project);
      const existing = pickedWorktrees.get(key);
      if (existing !== undefined && existing.tab === activeTabKey() && existing.ctx.path === here.path) {
        const end = here.branch === null ? "" : ` ・ ${here.branch}`;
        const repo = end !== "" && here.label.endsWith(end) ? here.label.slice(0, here.label.length - end.length) : here.label.split(" ・ ")[0];
        pickedWorktrees.set(key, { tab: existing.tab, ctx: { ...existing.ctx, label: `${repo} ・ ${branch}`, branch } });
        syncRightPane();
      }
      void invoke("orca_popout_branch_switched", { path: here.path, branch }).catch(fail);
    },
    picked: (here, worktree) => {
      const end = here.branch === null ? "" : ` ・ ${here.branch}`;
      const repo = end !== "" && here.label.endsWith(end) ? here.label.slice(0, here.label.length - end.length) : here.label.split(" ・ ")[0];
      const label = worktree.name ? `${repo} ・ ${worktree.name}` : repo;
      pickedWorktrees.set(projectOptionId(here.target, here.project), { tab: activeTabKey(), ctx: { target: here.target, path: worktree.path, label, project: here.project, branch: worktree.gitBranch || null } });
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
    onModesChange: syncRailPressed,
  });
  initOrcaRail({
    press: (zone, mode) => {
      toggleRailMode(zone, mode);
      focusRail(mode);
    },
    reorder: (layout, moved) => {
      if (moved) moveRailMode(moved.mode, moved.from, moved.to);
      void invoke("orca_popout_rail_set", { top: layout.top, bottom: layout.bottom }).catch(fail);
    },
  });
  initDefinition({
    open: (place) => {
      if (current?.content.kind === "group") return openGroupPlace(place);
      void invoke("orca_popout_place", { path: place.path, outside: place.outside, line: place.line, character: place.character }).catch(fail);
    },
  });
  // In files mode, the clock refreshes only git change marks (`rereadChanges`) instead of re-listing every open folder; focus return reloads the tree.
  const reread = () => {
    if (document.hidden) return;
    refreshEditors();
    refreshDiffs();
    if (current?.content.kind === "group") {
      refreshGroup();
    }
    // The list is read by the clock only while a bot's home is shown: every read logs a failed place.
    if (windowBot(current) !== null) void loadBots();
    if (treeWatch() !== null) rereadChanges();
    else refreshFiles(true);
  };
  window.setInterval(reread, periodMs("orcaClock", 10_000));
  void loadBots();
  document.addEventListener("visibilitychange", () => {
    syncSessionPolling(!document.hidden && needsSessionPolling());
    reread();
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
    if (page.kind === "restore") {
      void restore();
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
    if (page.kind === "openPreview") {
      if (current?.content.kind === "group") {
        openGroupPreview(page.environment, page.project, page.path, page.relative, page.replyTerminal);
      }
      return;
    }
    if (page.kind === "todoRead") {
      if (current?.content.kind === "todo") rereadTodo();
      else if (current?.content.kind === "feature" && current.content.feature === "todo") rereadTodoFeature();
      return;
    }
    if (page.kind === "calendarRead") {
      if (current?.content.kind === "calendarEvent") rereadCalendarEvent();
      return;
    }
    if (JSON.stringify(page.tab) === JSON.stringify(current)) return;
    draw(page.tab);
  };
  await Promise.all([
    invoke("side_menu_settings").then(
      (settings) => applyMenu(settings.items),
      () => applyMenu(everyScreenOn()),
    ),
    invoke("orca_selection_get").then(
      (saved) => {
        if (saved !== null && ((saved.railTop?.length ?? 0) > 0 || (saved.railBottom?.length ?? 0) > 0)) {
          setRailLayout(saved.railTop, saved.railBottom);
        }
      },
      () => {},
    ),
  ]);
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
