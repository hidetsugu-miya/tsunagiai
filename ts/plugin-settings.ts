// The Plugins tab of the settings screen (A-51): at the left the plugins of the owner (`~/.local/share/tsunagiai/plugins/` of this PC) with their skills as `plugin:skill`, and a plus that makes a new plugin;
// in the middle the tabs of the selected plugin, each a pane of Claude Code or Antigravity (A-36, A-51 #1643, `ts/claude-code.ts`) that runs in the plugin's folder in auto mode (Claude Code with its own tools, or `agy --mode auto`), and a plus that opens a menu to add a tab, and a file tab for each file opened from the tree (its path and a ✕; the editor is `ts/plugin-files.ts`, A-51, #1537); at the right (`plugin-files`) the file tree of the plugin's folder.
// Rust reads the folder and makes a plugin (`plugins_list`, `plugin_create`, `src-tauri/src/plugins.rs`) and starts the pane in the plugin's folder: the pane's id is `plugin:{folder}/{n}`, and Rust takes the folder out of it and checks it (`claude_code_start`); no path comes from here.
// The tabs belong to the plugin: another plugin shows its own tabs, and the processes of the others go on. The first pane of a plugin starts when the plugin is selected and the tab is in view.
// The terminal is hidden while the tab or the settings are left (the processes go on), and a plugin that left the folder takes its panes with it.
import type { ClaudeCodeAgent } from "./bindings/ClaudeCodeAgent";
import type { ClaudeCodeSession } from "./bindings/ClaudeCodeSession";
import type { Plugin } from "./bindings/Plugin";
import type { PluginAgents } from "./bindings/PluginAgents";
import { closeClaudeCode, hideClaudeCode, isClaudeCodeShowing, showClaudeCode } from "./claude-code.js";
import { $, onEnter, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { AGENT_SVG, CLAUDE_SVG, CLOSE_SVG, withClass } from "./icons.js";
import { invoke } from "./ipc.js";
import { closeMenu, type MenuItem, openMenu } from "./menu.js";
import { closeEditor, dropPlugin, initPluginFiles, isDirty, openEditor, rereadFiles, showEditor, showTree, watchFiles } from "./plugin-files.js";
import { initSplit } from "./split.js";

// A tab of Claude Code / Antigravity, or (`file`: the path from the plugin's folder) the editor of a file.
interface PaneTab {
  id: string;
  title: string;
  agent?: ClaudeCodeAgent;
  file?: string;
  startedAt?: number;
  reattach?: boolean;
  launch?: number;
}

export interface RunningPluginTab {
  id: string;
  label: string;
  agent: ClaudeCodeAgent;
  startedAt: number;
}

export interface RunningPlugin {
  folder: string;
  name: string;
  tabs: RunningPluginTab[];
}

// The tabs a plugin has open, the one shown, and how many it has opened (overall and per agent, for tab numbering).
interface Open {
  tabs: PaneTab[];
  active: string;
  count: number;
  claudeCount: number;
  agyCount: number;
}

// The owner of the terminals in ts/orca-terminal.ts.
const OWNER = "plugin-claude";

// The plugins as last read, the folder of the one selected, and what each plugin has open (by folder).
let plugins: Plugin[] = [];
let selected: string | null = null;
const open = new Map<string, Open>();
// Only the latest read may draw the list.
let listSeq = 0;
// A plugin is being made: another one waits.
let busy = false;
// Availability of CLIs on this Mac, refreshed each time the Plugins tab is shown.
let agentsCache: PluginAgents | null = null;
let agentsRead: Promise<PluginAgents> | null = null;
// Listeners notified when running agent tabs or active tab selection change.
const tabListeners = new Set<() => void>();
// List toggle button prepended to `.plugin-tabbar` while mounted in `#orca-plugin` (A-23).
let listToggleEl: HTMLButtonElement | null = null;
// Restoring persistent daemon PTY tabs runs once (idempotent after success, deduplicated while in flight).
let restored = false;
let restoring: Promise<void> | null = null;
const PLUGIN_TAB_ID = /^plugin:([^/]+)\/(\d+)$/;

export function setPluginListToggle(button: HTMLButtonElement) {
  listToggleEl = button;
  $("plugin-workspace").querySelector(".plugin-tabbar")?.prepend(button);
}

export function onPluginTabsChange(fn: () => void): () => void {
  tabListeners.add(fn);
  return () => tabListeners.delete(fn);
}

export function activePluginTab(folder: string): string | null {
  return open.get(folder)?.active ?? null;
}

function notifyTabsChange() {
  for (const fn of tabListeners) fn();
}

// Running agent tabs (`file === undefined`) grouped by plugin, for the development screen (A-8, A-51).
export function runningPluginTabs(): RunningPlugin[] {
  const result: RunningPlugin[] = [];
  for (const [folder, o] of open) {
    const tabs: RunningPluginTab[] = [];
    for (const t of o.tabs) {
      if (t.file !== undefined) continue;
      tabs.push({ id: t.id, label: t.title, agent: t.agent ?? "claude", startedAt: t.startedAt ?? 0 });
    }
    if (tabs.length === 0) continue;
    const name = plugins.find((p) => p.folder === folder)?.name ?? folder;
    result.push({ folder, name, tabs });
  }
  return result;
}

const paneId = (folder: string, n: number) => `plugin:${folder}/${n}`;

function readAgents(): Promise<PluginAgents> {
  const p = invoke("plugin_agents_available").then(
    (a) => {
      if (agentsRead === p) agentsCache = a;
      return a;
    },
    (e) => {
      logError("plugin-settings", e);
      return { claude: true, agy: false };
    },
  );
  agentsRead = p;
  return p;
}

function loadAgents(): Promise<PluginAgents> {
  if (agentsCache !== null) return Promise.resolve(agentsCache);
  return agentsRead ?? readAgents();
}

function nextTitle(o: Open, agent: ClaudeCodeAgent): string {
  if (agent === "agy") {
    const k = ++o.agyCount;
    return k === 1 ? "Antigravity" : `Antigravity ${k}`;
  }
  const k = ++o.claudeCount;
  return k === 1 ? "Claude Code" : `Claude Code ${k}`;
}

// Restores running `plugin:{folder}/{n}` PTY sessions held by the local PTY daemon into `open` (#1786).
export function restorePluginTabs(): Promise<void> {
  if (restored) return Promise.resolve();
  if (restoring !== null) return restoring;
  const p = invoke("claude_code_list")
    .then(
      (sessions) => {
        restored = true;
        const matched: { folder: string; n: number; session: ClaudeCodeSession }[] = [];
        for (const session of sessions) {
          const m = PLUGIN_TAB_ID.exec(session.id);
          if (!m) continue;
          const n = Number(m[2]);
          if (!Number.isSafeInteger(n) || n <= 0) continue;
          matched.push({ folder: m[1]!, n, session });
        }
        matched.sort((a, b) => a.n - b.n);
        let added = false;
        for (const { folder, n, session } of matched) {
          const o = open.get(folder) ?? { tabs: [], active: "", count: 0, claudeCount: 0, agyCount: 0 };
          if (n > o.count) o.count = n;
          if (o.tabs.some((t) => t.id === session.id)) {
            open.set(folder, o);
            continue;
          }
          const title = nextTitle(o, session.agent);
          o.tabs.push({ id: session.id, title, agent: session.agent, startedAt: session.startedAt, reattach: true, launch: session.launch });
          if (o.active === "") o.active = session.id;
          open.set(folder, o);
          added = true;
        }
        if (added) {
          if (selected !== null) {
            drawTabs();
            syncPane();
          }
          notifyTabsChange();
        }
      },
      (e) => {
        logError("plugin-settings", e);
      },
    )
    .finally(() => {
      if (restoring === p) restoring = null;
    });
  restoring = p;
  return p;
}

// Opens a new tab of `agent` (Claude Code or Antigravity) in the plugin `folder` and makes it the one shown. Nothing starts until `syncPane` shows it.
function openTab(folder: string, agent: ClaudeCodeAgent = "claude") {
  const o = open.get(folder) ?? { tabs: [], active: "", count: 0, claudeCount: 0, agyCount: 0 };
  const n = ++o.count;
  const id = paneId(folder, n);
  const title = nextTitle(o, agent);
  o.tabs.push({ id, title, agent, startedAt: Date.now() });
  o.active = id;
  open.set(folder, o);
  notifyTabsChange();
}

// Opens the file `relative` of the plugin `folder` in a tab of its own, or shows its tab when it is open.
function openFile(folder: string, relative: string) {
  const o = open.get(folder);
  if (!o) return;
  const id = `file:${relative}`;
  if (!o.tabs.some((t) => t.id === id)) o.tabs.push({ id, title: relative, file: relative });
  o.active = id;
  openEditor(folder, relative);
  if (folder === selected) drawTabs();
  syncPane();
  notifyTabsChange();
}

// Closes the terminal instance for an agent tab, or directly closes a restored daemon PTY that was never shown yet.
function closeAgentTab(tab: PaneTab) {
  if (!closeClaudeCode(tab.id, OWNER) && tab.launch !== undefined) {
    invoke("claude_code_close", { id: tab.id, launch: tab.launch }).catch(() => {});
  }
}

// Ends the pane `id` of the plugin `folder` (for a file, closes its editor, which saves the typing first and stays when that fails) and takes its tab away; the tab next to it is shown in its place.
async function closeTab(folder: string, id: string) {
  const tab = open.get(folder)?.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.file !== undefined) {
    if (!(await closeEditor(folder, tab.file))) return;
  } else {
    closeAgentTab(tab);
  }
  // The tabs may have changed while the editor saved.
  const o = open.get(folder);
  const at = o?.tabs.findIndex((t) => t.id === id) ?? -1;
  if (!o || at < 0) return;
  o.tabs.splice(at, 1);
  if (o.active === id) o.active = (o.tabs[at] ?? o.tabs[at - 1])?.id ?? "";
  if (folder === selected) drawTabs();
  syncPane();
  notifyTabsChange();
}

// Shows the editor of the file tab that is shown, or the terminal of the Claude Code tab that is shown, while the tab of the settings is in view, and hides them (the processes go on) while it is not: another tab or screen is shown, or the window is hidden. The first show of a pane starts Claude Code. The clock that reads the files again runs only while the tab is in view and a plugin is selected.
function syncPane() {
  const host = $("plugin-term");
  const folder = selected;
  const o = folder === null ? undefined : open.get(folder);
  const tab = o?.tabs.find((t) => t.id === o.active);
  const file = tab?.file;
  // The terminal gives its place to the editor of a file tab.
  host.hidden = file !== undefined;
  const inView = folder !== null && !document.hidden && $("plugin-files").getClientRects().length > 0;
  watchFiles(inView);
  showEditor(inView ? folder : null, file ?? null);
  if (folder === null || !o?.active || file !== undefined || !inView || host.getClientRects().length === 0) return hideClaudeCode(OWNER);
  const id = o.active;
  const agent = tab?.agent ?? "claude";
  if (!isClaudeCodeShowing(host, id, OWNER)) {
    showClaudeCode(
      host,
      {
        id,
        builtinTools: true,
        permissionMode: "auto",
        agent,
        reattach: tab?.reattach,
        onEnd: () => void closeTab(folder, id),
        attach: (name, data) => invoke("plugin_attach_file", { folder, name, data }),
        onError: (e) => showFailure("plugin-settings", e),
      },
      OWNER,
    );
  }
}

// The tabs of the plugin selected, marked as the tabs of the Orca work pane are, and the plus that adds one.
function drawTabs() {
  const o = selected === null ? undefined : open.get(selected);
  const folder = selected;
  $("plugin-tabs").replaceChildren(
    ...(o?.tabs ?? []).map((t) => {
      const wrap = tag("div", "plugin-tab");
      wrap.setAttribute("role", "presentation");
      const select = tag("button", "plugin-tab-btn");
      select.type = "button";
      select.setAttribute("role", "tab");
      select.setAttribute("aria-selected", String(t.id === o?.active));
      select.append(tag("span", "plugin-tab-title", t.title));
      if (folder !== null && t.file !== undefined && isDirty(folder, t.file)) select.append(tag("span", "plugin-tab-dirty"));
      select.onclick = () => {
        if (!o) return;
        o.active = t.id;
        drawTabs();
        syncPane();
        notifyTabsChange();
        // A tab shown again may hold what Claude Code of another tab wrote meanwhile.
        rereadFiles();
      };
      // The close button is beside the tab, not in it, so that pressing it never selects the tab.
      const close = tag("button", "icon-btn plugin-tab-close");
      close.type = "button";
      close.setAttribute("aria-label", "閉じる");
      close.innerHTML = CLOSE_SVG;
      close.onclick = () => folder !== null && void closeTab(folder, t.id);
      wrap.append(select, close);
      return wrap;
    }),
  );
  $<HTMLButtonElement>("plugin-tab-add").disabled = selected === null;
}

function drawList() {
  if (plugins.length === 0) return $("plugin-list").replaceChildren(tag("div", "item-meta plugin-empty", "プラグインはまだありません"));
  $("plugin-list").replaceChildren(
    ...plugins.map((p) => {
      const item = tag("div", "plugin-item");
      const row = tag("button", "plugin-row");
      row.type = "button";
      row.setAttribute("aria-current", String(p.folder === selected));
      row.append(tag("div", "item-name", p.name));
      row.onclick = () => selectPlugin(p.folder);
      item.append(row, ...p.skills.map((s) => tag("div", "item-meta plugin-skill", `${p.name}:${s}`)));
      return item;
    }),
  );
}

// Selects the plugin `folder`: its tabs are shown, and a plugin with none opens its first.
function selectPlugin(folder: string) {
  selected = folder;
  if (!open.get(folder)?.tabs.length) openTab(folder);
  drawList();
  drawTabs();
  showTree(plugins.find((p) => p.folder === folder) ?? { folder, name: folder, path: folder, skills: [] });
  syncPane();
}

// Mounts `#plugin-workspace` into `host`, selects `folder` (and `tabId` when given and open), and shows its active pane.
export function mountPluginWorkspace(host: HTMLElement, folder: string, tabId?: string) {
  const workspace = $("plugin-workspace");
  if (workspace.parentElement !== host) host.append(workspace);
  selected = folder;
  const o = open.get(folder);
  if (tabId !== undefined && o?.tabs.some((t) => t.id === tabId)) o.active = tabId;
  else if (!o?.tabs.length) openTab(folder);
  drawList();
  drawTabs();
  showTree(plugins.find((p) => p.folder === folder) ?? { folder, name: folder, path: folder, skills: [] });
  syncPane();
}

// Unmounts `#plugin-workspace` from an external host (such as `#orca-plugin`) back into `#settings-panel-plugins`, hiding its panes without stopping running processes or dropping unsaved editors.
export function unmountPluginWorkspace() {
  const workspace = $("plugin-workspace");
  const panel = $("settings-panel-plugins");
  if (workspace.parentElement !== panel) {
    hidePluginClaude();
    panel.append(workspace);
  }
  if (listToggleEl) listToggleEl.hidden = true;
}

async function loadPlugins() {
  const seq = ++listSeq;
  let list: Plugin[];
  try {
    [list] = await Promise.all([invoke("plugins_list"), restorePluginTabs()]);
  } catch (e) {
    return logError("plugin-settings", e);
  }
  if (seq !== listSeq) return;
  plugins = list;
  // A plugin that left the folder takes its panes (and their processes) with it.
  let dropped = false;
  for (const [folder, o] of [...open]) {
    if (list.some((p) => p.folder === folder)) continue;
    for (const t of o.tabs) if (t.file === undefined) closeAgentTab(t);
    open.delete(folder);
    dropPlugin(folder);
    if (selected === folder) selected = null;
    dropped = true;
  }
  drawList();
  drawTabs();
  showTree(plugins.find((p) => p.folder === selected) ?? null);
  syncPane();
  if (dropped || open.size > 0) notifyTabsChange();
}

// The tab was shown: `#plugin-workspace` is returned to `#settings-panel-plugins`, the plugins and available agents are read, and the pane of the plugin selected is shown.
export function showPluginsTab() {
  const panel = $("settings-panel-plugins");
  const workspace = $("plugin-workspace");
  if (workspace.parentElement !== panel) panel.append(workspace);
  if (listToggleEl) listToggleEl.hidden = true;
  agentsCache = null;
  void readAgents();
  void loadPlugins();
  syncPane();
}

// The tab or the screen is left.
export function hidePluginClaude() {
  closeMenu();
  hideClaudeCode(OWNER);
  showEditor(null, null);
  watchFiles(false);
}

// Opens the `+` popup menu (matching Orca's A-16 menu) to launch Claude (auto) or Antigravity (when installed).
async function openAddMenu(anchor: Element) {
  if (selected === null) return;
  const folder = selected;
  const agents = await loadAgents();
  if (selected !== folder || anchor.getClientRects().length === 0) return;
  const add = (agent: ClaudeCodeAgent) => {
    openTab(folder, agent);
    if (folder === selected) drawTabs();
    syncPane();
  };
  const rows: MenuItem[] = [
    { label: "Claude を起動（auto）", color: "var(--accent)", icon: withClass(CLAUDE_SVG, "orca-start-claude"), current: false, pick: () => add("claude") },
    ...(agents.agy ? [{ label: "Antigravity を起動", color: "var(--accent)", icon: AGENT_SVG, current: false, pick: () => add("agy") }] : []),
  ];
  openMenu(anchor, rows);
}

async function createPlugin() {
  const input = $<HTMLInputElement>("plugin-new-name");
  const name = input.value.trim();
  if (busy || name === "") return;
  busy = true;
  let made: Plugin;
  try {
    made = await invoke("plugin_create", { name });
  } catch (e) {
    return showFailure("plugin-settings", e);
  } finally {
    busy = false;
  }
  input.value = "";
  $("plugin-new-row").hidden = true;
  await loadPlugins();
  if (plugins.some((p) => p.folder === made.folder)) selectPlugin(made.folder);
}

export function initPluginSettings() {
  initSplit($("settings-panel-plugins"), $("plugin-side-split"), { side: "left", min: 0.15, max: 0.4, initial: 0.2, property: "--plugin-list-w" });
  initSplit($("plugin-workspace"), $("plugin-files-split"), { side: "right", min: 0.15, max: 0.4, initial: 0.22, property: "--plugin-files-w" });
  $("plugin-new").onclick = () => {
    const row = $("plugin-new-row");
    row.hidden = !row.hidden;
    if (!row.hidden) $("plugin-new-name").focus();
  };
  const input = $<HTMLInputElement>("plugin-new-name");
  onEnter(input, () => void createPlugin());
  const base = input.onkeydown;
  input.onkeydown = (e) => {
    if (e.key === "Escape") {
      input.value = "";
      $("plugin-new-row").hidden = true;
      return;
    }
    base?.call(input, e);
  };
  $("plugin-tab-add").onclick = () => void openAddMenu($("plugin-tab-add"));
  initPluginFiles({
    open: openFile,
    changed: () => drawTabs(),
    // A file that cannot be read is given back: its tab goes.
    failed: (folder, relative) => {
      const o = open.get(folder);
      const at = o?.tabs.findIndex((t) => t.file === relative) ?? -1;
      if (!o || at < 0) return;
      const [gone] = o.tabs.splice(at, 1);
      if (o.active === gone.id) o.active = (o.tabs[at] ?? o.tabs[at - 1])?.id ?? "";
      if (folder === selected) drawTabs();
      syncPane();
      notifyTabsChange();
    },
  });
  document.addEventListener("visibilitychange", syncPane);
  // Another screen leaves through `ts/nav.ts`, which this tab is not in: the host loses its size then, and gets it back when the settings are shown on this tab again.
  new ResizeObserver(syncPane).observe($("plugin-term"));
  // The terminal's host has no size while a file tab holds its place, so the tree's is watched too.
  new ResizeObserver(syncPane).observe($("plugin-files"));
  void restorePluginTabs();
}
