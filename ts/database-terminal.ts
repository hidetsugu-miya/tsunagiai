// The tick shows only the selected terminal and lets the others go (`hideTerminals`: their streams or reads end), as it lets all go when the pane is closed, the screen is left or the window is hidden (D-7).
import type { OrcaOverview } from "./bindings/OrcaOverview";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import { closeClaudeCode, hideClaudeCode, isClaudeCodeShowing, showClaudeCode } from "./claude-code.js";
import { $, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { showFailure } from "./error-card.js";
import { CLOSE_SVG, PLUS_SVG, TERMINAL_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { heldOrca, noticeOf, readDestination, refreshOrca, streamsEnvironment, worktreeLabel } from "./orca.js";
import { openWorktreeDialog } from "./orca-start-menu.js";
import { hideTerminals, isShowing, type Placement, releaseTerminal, showTerminals } from "./orca-terminal.js";
import { initSplit } from "./split.js";

const OWNER = "database-terminal";
// Rust names the process of Claude Code by this id (A-36).
const CLAUDE_ID = "database-claude";
const CLAUDE_OWNER = "database-claude";
const TICK_MS = 1000;
const LIST_MS = 10_000;
const WAIT_MS = 30_000;

interface Held {
  handle: string;
  environment: string | null;
  path: string;
  title: string;
  since: number;
  listed: boolean;
  readAt: number;
}

const terminals: Held[] = [];
let selected: string | null = null;
let claude = false;
let claudeHost: HTMLElement | null = null;
const closing = new Set<string>();
let host: HTMLElement | null = null;
let timer: number | null = null;
let busy = false;
let checking = false;
// A tick that changes nothing must not draw the strip again under the pointer.
let drawn = "";

const body = () => $("database-terminal-body");
const plus = () => $("database-terminal-plus") as HTMLButtonElement;
const selectedTerminal = () => terminals.find((t) => t.handle === selected) ?? null;

// The close button is beside the tab, not in it, so that pressing it never selects the tab.
function makeTab(title: string, key: string, onSelect: () => void, onClose: () => void, closeOff: boolean) {
  const wrap = tag("div", "database-terminal-tab");
  wrap.setAttribute("role", "presentation");
  const select = tag("button", "database-terminal-tab-btn");
  select.type = "button";
  select.setAttribute("role", "tab");
  select.setAttribute("aria-selected", String(key === selected));
  select.append(tag("span", "database-terminal-tab-title", title));
  select.onclick = onSelect;
  const close = tag("button", "icon-btn database-terminal-tab-close");
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  close.disabled = closeOff;
  close.onclick = onClose;
  wrap.append(select, close);
  return { wrap, select };
}

const tabOf = (terminal: Held) => makeTab(terminal.title, terminal.handle, () => choose(terminal.handle), () => void closeTab(terminal), closing.has(terminal.handle)).wrap;

function claudeTabOf() {
  const { wrap, select } = makeTab("Claude", CLAUDE_ID, () => choose(CLAUDE_ID), closeClaude, false);
  select.id = "database-claude-tab";
  return wrap;
}

function draw() {
  plus().disabled = busy;
  if (host) host.hidden = selected === CLAUDE_ID;
  if (claudeHost) claudeHost.hidden = selected !== CLAUDE_ID;
  const key = [claude ? `claude\n${selected === CLAUDE_ID}` : "", ...terminals.map((t) => `${t.handle}\n${t.title}\n${t.handle === selected}\n${closing.has(t.handle)}`)].join("\n\n");
  if (key === drawn) return;
  drawn = key;
  $("database-terminal-tabs").replaceChildren(...(claude ? [claudeTabOf()] : []), ...terminals.map(tabOf));
}

function stopWatch() {
  if (timer !== null) clearInterval(timer);
  timer = null;
}

function startWatch() {
  if (timer === null) timer = window.setInterval(() => void tick(), periodMs("orcaMirror", TICK_MS));
}

function choose(handle: string) {
  if (selected === handle) return;
  selected = handle;
  draw();
  void tick();
}

// The terminal itself stays in Orca unless it was closed there.
function forget(handle: string) {
  const at = terminals.findIndex((t) => t.handle === handle);
  if (at < 0) return;
  terminals.splice(at, 1);
  closing.delete(handle);
  releaseTerminal(handle, OWNER);
  if (selected === handle) selected = (terminals[at] ?? terminals[at - 1])?.handle ?? (claude ? CLAUDE_ID : null);
  if (terminals.length === 0) {
    if (!claude) stopWatch();
    host?.remove();
    host = null;
  }
  draw();
  // Letting a terminal go hides the shown one with it, so the one that stays is shown again at once.
  void tick();
}

const listOf = (environment: string | null): Promise<OrcaOverview | null> => (heldOrca()?.target === environment ? refreshOrca(false) : readDestination(environment, false));

async function check() {
  if (checking) return;
  const due = terminals.filter((t) => !t.listed || Date.now() - t.readAt >= periodMs("orcaClock", LIST_MS));
  if (due.length === 0) return;
  checking = true;
  try {
    for (const environment of new Set(due.map((t) => t.environment))) {
      const list = await listOf(environment);
      const now = Date.now();
      for (const terminal of terminals.filter((t) => t.environment === environment)) {
        terminal.readAt = now;
        if (list?.state !== "ready") continue;
        if (list.terminals.some((t) => t.handle === terminal.handle) || list.rows.some((r) => r.handle === terminal.handle)) terminal.listed = true;
        else if (terminal.listed) forget(terminal.handle);
        else if (now - terminal.since > WAIT_MS) {
          forget(terminal.handle);
          showFailure("database-terminal", "ターミナルが Orca の一覧に現れませんでした");
        }
      }
    }
  } finally {
    checking = false;
    draw();
  }
}

function showClaude() {
  if (claudeHost === null || isClaudeCodeShowing(claudeHost, CLAUDE_ID, CLAUDE_OWNER)) return;
  showClaudeCode(claudeHost, { id: CLAUDE_ID, builtinTools: true, onEnd: closeClaude }, CLAUDE_OWNER);
}

async function tick() {
  if (terminals.length === 0 && !claude) return stopWatch();
  // A pane that is not in view (closed, another screen, a hidden window) reads and streams nothing; the process of Claude Code goes on.
  if (document.hidden || body().getClientRects().length === 0) {
    hideTerminals(OWNER);
    hideClaudeCode(CLAUDE_OWNER);
    return;
  }
  if (selected === CLAUDE_ID) {
    hideTerminals(OWNER);
    showClaude();
    return void (await check());
  }
  hideClaudeCode(CLAUDE_OWNER);
  await check();
  const terminal = selectedTerminal();
  if (terminal === null || !terminal.listed || host === null) return hideTerminals(OWNER);
  const placement: Placement = {
    id: terminal.handle,
    source: { kind: streamsEnvironment(terminal.environment) ? "stream" : "mirror", handle: terminal.handle, path: terminal.path, environment: terminal.environment },
    host,
  };
  if (!isShowing(placement, OWNER)) showTerminals([placement], terminal.handle, OWNER);
}

// A failure keeps the tab and reads the list again, so that a terminal Orca no longer holds goes at once.
async function closeTab(terminal: Held) {
  if (closing.has(terminal.handle)) return;
  closing.add(terminal.handle);
  draw();
  try {
    await invoke("orca_close", { handle: terminal.handle, environment: terminal.environment });
  } catch (e) {
    closing.delete(terminal.handle);
    showFailure("database-terminal", e);
    draw();
    terminal.readAt = 0;
    void check();
    return;
  }
  forget(terminal.handle);
}

async function open(worktree: OrcaWorktree) {
  if (busy) return;
  busy = true;
  draw();
  try {
    const environment = worktree.environment ?? null;
    const launched = await invoke("orca_terminal_create", { path: worktree.path, environment });
    if (launched.handle === null) return showFailure("database-terminal", "Orca がターミナルの名前を返しませんでした");
    const handle = launched.handle;
    if (!terminals.some((t) => t.handle === handle)) terminals.push({ handle, environment, path: worktree.path, title: worktreeLabel(worktree), since: Date.now(), listed: false, readAt: 0 });
    selected = handle;
    if (host === null) {
      host = tag("div", "database-terminal-term");
      body().append(host);
    }
    // The pane may have been closed while the terminal was opened: it reads nothing then, and the next opening starts the tick.
    if (isDatabaseTerminalOpen()) {
      startWatch();
      void tick();
    }
  } catch (e) {
    showFailure("database-terminal", e);
  } finally {
    busy = false;
    draw();
  }
}

async function readPopoutOverview(): Promise<OrcaOverview> {
  try {
    return await invoke("orca_overview", { scope: "full", target: null });
  } catch (e) {
    return { state: "failed", message: String(e), target: null, environments: [], rows: [], worktrees: [], projects: [], terminals: [], known: false };
  }
}

async function press() {
  if (busy) return;
  busy = true;
  draw();
  try {
    const list = document.body.id === "popout" ? await readPopoutOverview() : await refreshOrca(true);
    const text = noticeOf(list);
    if (text !== null || list === null) return showFailure("database-terminal", text ?? "読み込めませんでした");
    openWorktreeDialog(plus(), list.worktrees, null, (worktree) => void open(worktree));
  } finally {
    busy = false;
    draw();
  }
}

export const isDatabaseTerminalOpen = () => $("database-terminal-toggle").getAttribute("aria-pressed") === "true";

function startClaude() {
  claude = true;
  selected = CLAUDE_ID;
  claudeHost = tag("div");
  claudeHost.id = "database-claude-term";
  body().append(claudeHost);
  draw();
}

function closeClaude() {
  if (!claude) return;
  claude = false;
  closeClaudeCode(CLAUDE_ID, CLAUDE_OWNER);
  claudeHost?.remove();
  claudeHost = null;
  if (selected === CLAUDE_ID) selected = terminals[0]?.handle ?? null;
  // The strip is drawn before the pane closes, or the tab that went would stay in it.
  draw();
  if (terminals.length === 0) return setDatabaseTerminalOpen(false);
  void tick();
}

function setDatabaseTerminalOpen(open: boolean) {
  for (const id of ["database-terminal-toggle", "database-edit-terminal"]) document.getElementById(id)?.setAttribute("aria-pressed", String(open));
  $("database-terminal").hidden = !open;
  $("database-terminal-split").hidden = !open;
  if (!open) {
    stopWatch();
    hideTerminals(OWNER);
    hideClaudeCode(CLAUDE_OWNER);
    return;
  }
  if (!claude) startClaude();
  startWatch();
  void tick();
}

export const toggleDatabaseTerminal = () => setDatabaseTerminalOpen(!isDatabaseTerminalOpen());

// Ends the Claude Code process and releases every terminal stream/mirror when a popout window closes (D-7, A-57).
export function closeAllDatabaseTerminals() {
  stopWatch();
  if (claude) {
    claude = false;
    closeClaudeCode(CLAUDE_ID, CLAUDE_OWNER);
    claudeHost?.remove();
    claudeHost = null;
  } else {
    hideClaudeCode(CLAUDE_OWNER);
  }
  for (const terminal of terminals) releaseTerminal(terminal.handle, OWNER);
  terminals.length = 0;
  closing.clear();
  selected = null;
  host?.remove();
  host = null;
  hideTerminals(OWNER);
}

export function initDatabaseTerminal() {
  const toggle = $("database-terminal-toggle");
  toggle.innerHTML = TERMINAL_SVG;
  toggle.onclick = toggleDatabaseTerminal;
  plus().innerHTML = PLUS_SVG;
  plus().onclick = () => void press();
  initSplit($("database"), $("database-terminal-split"), { min: 0.25, max: 0.5, initial: 0.35, property: "--terminal-w" });
}
