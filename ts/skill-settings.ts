// The Skills tab of the settings screen (A-32, #1698): frameless full-bleed 3-pane workspace matching Plugins (A-51):
// at the left the skills of the owner (`~/.local/share/tsunagiai/skills/` of this PC) and a plus that makes a new skill;
// in the middle the tabs of the selected skill, each a pane of Claude Code or Antigravity (A-36, `ts/claude-code.ts`) running in the skill's folder in auto mode (Claude Code with its own tools, or `agy --mode auto`), a plus that opens a menu to add a tab, and a file tab for each file opened from the tree (`createWorkspaceFiles` in `ts/plugin-files.ts`);
// at the right the file tree of the skill's folder.
// Rust reads the folder and makes a skill (`skills_list`, `skill_create`, `src-tauri/src/skills.rs`) and starts the pane in the skill's folder: the pane's id is `skill:{folder}/{n}`, and Rust takes the folder out of it and checks it (`claude_code_start`); no path comes from here.
// Opening the tab starts no pane: the first pane of a skill starts when the skill is selected and the tab is in view.
// The terminal is hidden while the tab or the settings are left (the processes go on), and a skill that left the folder takes its panes and editors with it.
import type { ClaudeCodeAgent } from "./bindings/ClaudeCodeAgent";
import type { ClaudeCodeSession } from "./bindings/ClaudeCodeSession";
import type { PluginAgents } from "./bindings/PluginAgents";
import type { Skill } from "./bindings/Skill";
import { closeClaudeCode, hideClaudeCode, isClaudeCodeShowing, showClaudeCode } from "./claude-code.js";
import { $, onEnter, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { AGENT_SVG, CLAUDE_SVG, CLOSE_SVG, withClass } from "./icons.js";
import { invoke } from "./ipc.js";
import { closeMenu, type MenuItem, openMenu } from "./menu.js";
import { createWorkspaceFiles } from "./plugin-files.js";
import { initSplit } from "./split.js";

// A tab of Claude Code / Antigravity, or (`file`: the path from the skill's folder) the editor of a file.
interface PaneTab {
  id: string;
  title: string;
  agent?: ClaudeCodeAgent;
  file?: string;
  startedAt?: number;
  reattach?: boolean;
  launch?: number;
}

// The tabs a skill has open, the one shown, and how many it has opened (overall and per agent, for tab numbering).
interface Open {
  tabs: PaneTab[];
  active: string;
  count: number;
  claudeCount: number;
  agyCount: number;
}

// The owner of the terminals in ts/orca-terminal.ts.
const OWNER = "skill-claude";

const skillFiles = createWorkspaceFiles({
  source: "skill-files",
  ids: {
    files: "skill-files",
    headPath: "skill-files-path",
    reload: "skill-files-reload",
    tree: "skill-tree",
    term: "skill-term",
    editors: "skill-editors",
  },
  listFiles: (folder, dir) => invoke("skill_files", { folder, dir }),
  readFile: (folder, path, known) => (known === undefined ? invoke("skill_file_read", { folder, path }) : invoke("skill_file_read", { folder, path, known })),
  writeFile: (folder, path, content, crlf, signature) => invoke("skill_file_write", { folder, path, content, crlf, signature }),
});

// The skills as last read, the folder of the one selected, and what each skill has open (by folder).
let skills: Skill[] = [];
let selected: string | null = null;
const open = new Map<string, Open>();
// Only the latest read may draw the list.
let listSeq = 0;
// A skill is being made: another one waits.
let busy = false;
// Availability of CLIs on this Mac, refreshed each time the Skills tab is shown.
let agentsCache: PluginAgents | null = null;
let agentsRead: Promise<PluginAgents> | null = null;
// Restoring persistent daemon PTY tabs runs once (idempotent after success, deduplicated while in flight).
let restored = false;
let restoring: Promise<void> | null = null;
const SKILL_TAB_ID = /^skill:([^/]+)\/(\d+)$/;

const paneId = (folder: string, n: number) => `skill:${folder}/${n}`;

function readAgents(): Promise<PluginAgents> {
  const p = invoke("plugin_agents_available").then(
    (a) => {
      if (agentsRead === p) agentsCache = a;
      return a;
    },
    (e) => {
      logError("skill-settings", e);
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

// Restores running `skill:{folder}/{n}` PTY sessions held by the local PTY daemon into `open` (#1786).
export function restoreSkillTabs(): Promise<void> {
  if (restored) return Promise.resolve();
  if (restoring !== null) return restoring;
  const p = invoke("claude_code_list")
    .then(
      (sessions) => {
        restored = true;
        const matched: { folder: string; n: number; session: ClaudeCodeSession }[] = [];
        for (const session of sessions) {
          const m = SKILL_TAB_ID.exec(session.id);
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
        if (added && selected !== null) {
          drawTabs();
          syncPane();
        }
      },
      (e) => {
        logError("skill-settings", e);
      },
    )
    .finally(() => {
      if (restoring === p) restoring = null;
    });
  restoring = p;
  return p;
}

// Opens a new tab of `agent` (Claude Code or Antigravity) in the skill `folder` and makes it the one shown. Nothing starts until `syncPane` shows it.
function openTab(folder: string, agent: ClaudeCodeAgent = "claude") {
  const o = open.get(folder) ?? { tabs: [], active: "", count: 0, claudeCount: 0, agyCount: 0 };
  const n = ++o.count;
  const id = paneId(folder, n);
  const title = nextTitle(o, agent);
  o.tabs.push({ id, title, agent, startedAt: Date.now() });
  o.active = id;
  open.set(folder, o);
}

// Opens the file `relative` of the skill `folder` in a tab of its own, or shows its tab when it is open.
function openFile(folder: string, relative: string) {
  const o = open.get(folder);
  if (!o) return;
  const id = `file:${relative}`;
  if (!o.tabs.some((t) => t.id === id)) o.tabs.push({ id, title: relative, file: relative });
  o.active = id;
  skillFiles.openEditor(folder, relative);
  if (folder === selected) drawTabs();
  syncPane();
}

// Closes the terminal instance for an agent tab, or directly closes a restored daemon PTY that was never shown yet.
function closeAgentTab(tab: PaneTab) {
  if (!closeClaudeCode(tab.id, OWNER) && tab.launch !== undefined) {
    invoke("claude_code_close", { id: tab.id, launch: tab.launch }).catch(() => {});
  }
}

// Ends the pane `id` of the skill `folder` (for a file, closes its editor, which saves the typing first and stays when that fails) and takes its tab away; the tab next to it is shown in its place.
async function closeTab(folder: string, id: string) {
  const tab = open.get(folder)?.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.file !== undefined) {
    if (!(await skillFiles.closeEditor(folder, tab.file))) return;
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
}

// Shows the editor of the file tab that is shown, or the terminal of the agent tab that is shown, while the tab of the settings is in view, and hides them (the processes go on) while it is not. The first show of a pane starts Claude Code / Antigravity. The clock that reads the files again runs only while the tab is in view and a skill is selected.
function syncPane() {
  const host = $("skill-term");
  const folder = selected;
  const o = folder === null ? undefined : open.get(folder);
  const tab = o?.tabs.find((t) => t.id === o.active);
  const file = tab?.file;
  // The terminal gives its place to the editor of a file tab.
  host.hidden = file !== undefined;
  const inView = folder !== null && !document.hidden && $("skill-files").getClientRects().length > 0;
  skillFiles.watchFiles(inView);
  skillFiles.showEditor(inView ? folder : null, file ?? null);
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
        attach: (name, data) => invoke("skill_attach_file", { folder, name, data }),
        onError: (e) => showFailure("skill-settings", e),
      },
      OWNER,
    );
  }
}

// The tabs of the skill selected and the plus that adds one.
function drawTabs() {
  const o = selected === null ? undefined : open.get(selected);
  const folder = selected;
  $("skill-tabs").replaceChildren(
    ...(o?.tabs ?? []).map((t) => {
      const wrap = tag("div", "plugin-tab");
      wrap.setAttribute("role", "presentation");
      const select = tag("button", "plugin-tab-btn");
      select.type = "button";
      select.setAttribute("role", "tab");
      select.setAttribute("aria-selected", String(t.id === o?.active));
      select.append(tag("span", "plugin-tab-title", t.title));
      if (folder !== null && t.file !== undefined && skillFiles.isDirty(folder, t.file)) select.append(tag("span", "plugin-tab-dirty"));
      select.onclick = () => {
        if (!o) return;
        o.active = t.id;
        drawTabs();
        syncPane();
        // A tab shown again may hold what the agent of another tab wrote meanwhile.
        skillFiles.rereadFiles();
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
  $<HTMLButtonElement>("skill-tab-add").disabled = selected === null;
}

function drawList() {
  if (skills.length === 0) return $("skill-list").replaceChildren(tag("div", "item-meta plugin-empty", "スキルはまだありません"));
  $("skill-list").replaceChildren(
    ...skills.map((s) => {
      const item = tag("div", "plugin-item");
      const row = tag("button", "plugin-row");
      row.type = "button";
      row.setAttribute("aria-current", String(s.folder === selected));
      row.append(tag("div", "item-name", s.name));
      if (s.name !== s.folder) row.append(tag("div", "item-meta", s.folder));
      row.onclick = () => selectSkill(s.folder);
      item.append(row);
      return item;
    }),
  );
}

// Selects the skill `folder`: its tabs are shown, and a skill with none opens its first.
function selectSkill(folder: string) {
  selected = folder;
  if (!open.get(folder)?.tabs.length) openTab(folder);
  drawList();
  drawTabs();
  skillFiles.showTree(skills.find((s) => s.folder === folder) ?? null);
  syncPane();
}

async function loadSkills() {
  const seq = ++listSeq;
  let list: Skill[];
  try {
    [list] = await Promise.all([invoke("skills_list"), restoreSkillTabs()]);
  } catch (e) {
    return logError("skill-settings", e);
  }
  if (seq !== listSeq) return;
  skills = list;
  // A skill that left the folder takes its panes (and their processes) with it.
  for (const [folder, o] of [...open]) {
    if (list.some((s) => s.folder === folder)) continue;
    for (const t of o.tabs) if (t.file === undefined) closeAgentTab(t);
    open.delete(folder);
    skillFiles.dropItem(folder);
    if (selected === folder) selected = null;
  }
  drawList();
  drawTabs();
  skillFiles.showTree(skills.find((s) => s.folder === selected) ?? null);
  syncPane();
}

// The tab was shown: the skills and available agents are read, and the pane of the skill selected (if any) is shown.
export function showSkillTab() {
  agentsCache = null;
  void readAgents();
  void loadSkills();
  syncPane();
}

// The tab or the screen is left.
export function hideSkillClaude() {
  closeMenu();
  hideClaudeCode(OWNER);
  skillFiles.showEditor(null, null);
  skillFiles.watchFiles(false);
}

// Opens the `+` popup menu (matching Plugins A-51 / Orca A-16) to launch Claude (auto) or Antigravity (when installed).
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

async function createSkill() {
  const input = $<HTMLInputElement>("skill-new-name");
  const name = input.value.trim();
  if (busy || name === "") return;
  busy = true;
  let made: Skill;
  try {
    made = await invoke("skill_create", { name });
  } catch (e) {
    return showFailure("skill-settings", e);
  } finally {
    busy = false;
  }
  input.value = "";
  $("skill-new-row").hidden = true;
  await loadSkills();
  if (skills.some((s) => s.folder === made.folder)) selectSkill(made.folder);
}

export function initSkillSettings() {
  initSplit($("settings-panel-skill"), $("skill-side-split"), { side: "left", min: 0.15, max: 0.4, initial: 0.2, property: "--skill-list-w" });
  initSplit($("skill-workspace"), $("skill-files-split"), { side: "right", min: 0.15, max: 0.4, initial: 0.22, property: "--skill-files-w" });
  $("skill-new").onclick = () => {
    const row = $("skill-new-row");
    row.hidden = !row.hidden;
    if (!row.hidden) $("skill-new-name").focus();
  };
  const input = $<HTMLInputElement>("skill-new-name");
  onEnter(input, () => void createSkill());
  const base = input.onkeydown;
  input.onkeydown = (e) => {
    if (e.key === "Escape") {
      input.value = "";
      $("skill-new-row").hidden = true;
      return;
    }
    base?.call(input, e);
  };
  $("skill-tab-add").onclick = () => void openAddMenu($("skill-tab-add"));
  skillFiles.init({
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
    },
  });
  document.addEventListener("visibilitychange", syncPane);
  new ResizeObserver(syncPane).observe($("skill-term"));
  new ResizeObserver(syncPane).observe($("skill-files"));
  void restoreSkillTabs();
}
