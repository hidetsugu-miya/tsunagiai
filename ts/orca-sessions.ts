import type { SessionAgent } from "./bindings/SessionAgent";
import type { SessionItem } from "./bindings/SessionItem";
import type { SessionLiveBinding } from "./bindings/SessionLiveBinding";
import { $, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { DELETE_SVG, LINK_SVG, RELOAD_SVG, SESSION_SVG, STAR_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openSessionModal } from "./orca-session-modal.js";

type PanelTab = "live" | "history";
type AgentFilter = "all" | "claude" | "antigravity" | "pinned";

let initialized = false;
let panelOpen = false;
let devVisible = false;
let panelTab: PanelTab = "live";
let agentFilter: AgentFilter = "all";
let searchQuery = "";
let items: SessionItem[] = [];
let liveBindings: SessionLiveBinding[] = [];
let activeTerminal: string | null = null;
let pollTimer: number | null = null;
let searchTimer: number | null = null;
let fetching = false;

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "0s";
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function elapsedOf(s: SessionItem): number {
  if (s.activeMs > 0) return s.activeMs;
  if (s.endedAt > s.startedAt && s.startedAt > 0) return s.endedAt - s.startedAt;
  return 0;
}

export function initSessions() {
  if (initialized) return;
  if (!document.getElementById("orca-sessions")) return;
  initialized = true;

  const reloadBtn = $("orca-sessions-reload");
  reloadBtn.innerHTML = RELOAD_SVG;
  reloadBtn.addEventListener("click", () => {
    void refreshSessions(true);
  });

  $("orca-sessions-tab-live").addEventListener("click", () => {
    panelTab = "live";
    syncTabButtons();
    drawList();
  });
  $("orca-sessions-tab-history").addEventListener("click", () => {
    panelTab = "history";
    syncTabButtons();
    drawList();
  });

  const searchInput = $("orca-sessions-search") as HTMLInputElement;
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim();
    if (searchTimer !== null) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = null;
      void fetchList();
    }, 200);
  });

  const filterMap: Array<[string, AgentFilter]> = [
    ["orca-sessions-f-all", "all"],
    ["orca-sessions-f-claude", "claude"],
    ["orca-sessions-f-agy", "antigravity"],
    ["orca-sessions-f-pinned", "pinned"],
  ];
  for (const [id, f] of filterMap) {
    $(id).addEventListener("click", () => {
      agentFilter = f;
      for (const [oid, of] of filterMap) {
        $(oid).classList.toggle("active", of === agentFilter);
      }
      void fetchList();
    });
  }

  const barLinks = document.getElementById("orca-session-bar-links");
  const barStats = document.getElementById("orca-session-bar-stats");
  const barPin = document.getElementById("orca-session-bar-pin");
  barLinks?.addEventListener("click", () => {
    const s = currentBarSession();
    if (s) void openSessionModal(s.id, "links", handlePinChanged);
  });
  barStats?.addEventListener("click", () => {
    const s = currentBarSession();
    if (s) void openSessionModal(s.id, "stats", handlePinChanged);
  });
  barPin?.addEventListener("click", () => {
    const s = currentBarSession();
    if (!s) return;
    void togglePin(s);
  });
}

function syncTabButtons() {
  $("orca-sessions-tab-live").setAttribute("aria-selected", String(panelTab === "live"));
  $("orca-sessions-tab-history").setAttribute("aria-selected", String(panelTab === "history"));
}

function handlePinChanged(sessionId: string, pinned: boolean) {
  const hit = items.find((x) => x.id === sessionId);
  if (hit) hit.pinned = pinned;
  drawList();
  drawStatusBar();
}

async function togglePin(item: SessionItem) {
  const next = !item.pinned;
  try {
    const ok = await invoke("session_pin", { sessionId: item.id, pinned: next });
    if (ok) handlePinChanged(item.id, next);
  } catch (err) {
    showFailure("orca", String(err));
  }
}

async function deleteItem(item: SessionItem) {
  try {
    const ok = await invoke("session_delete", { sessionId: item.id });
    if (ok) {
      items = items.filter((x) => x.id !== item.id);
      drawList();
      drawStatusBar();
    }
  } catch (err) {
    showFailure("orca", String(err));
  }
}

async function fetchList() {
  if (fetching) return;
  fetching = true;
  const agent: SessionAgent | null =
    agentFilter === "claude" ? "claude" : agentFilter === "antigravity" ? "antigravity" : null;
  const pinnedOnly = agentFilter === "pinned";
  try {
    const [list, bindings] = await Promise.all([
      invoke("session_list", {
        query: searchQuery || null,
        agent,
        pinnedOnly,
        environment: null,
        limit: 120,
      }),
      invoke("session_live_bindings"),
    ]);
    items = list;
    liveBindings = bindings;
    drawList();
    drawStatusBar();
  } catch (err) {
    showFailure("orca", String(err));
  } finally {
    fetching = false;
  }
}

export async function refreshSessions(syncFirst = false) {
  if (syncFirst) {
    try {
      await invoke("session_sync_now");
    } catch (err) {
      showFailure("orca", String(err));
    }
  }
  await fetchList();
}

function updatePolling(fetchNow: boolean) {
  const active = panelOpen || devVisible;
  if (active) {
    if (fetchNow) void fetchList();
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        if ((!panelOpen && !devVisible) || document.hidden) return;
        void fetchList();
      }, 5000);
    }
  } else if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function syncSessions(open: boolean) {
  initSessions();
  const changed = panelOpen !== open;
  panelOpen = open;
  updatePolling(open && changed);
}

export function syncSessionPolling(visible: boolean) {
  initSessions();
  const becameVisible = visible && !devVisible;
  devVisible = visible;
  updatePolling(becameVisible);
}

export function setActiveSessionTerminal(terminal: string | null) {
  initSessions();
  activeTerminal = terminal;
  if (terminal !== null && items.length === 0) {
    void fetchList();
  } else {
    drawStatusBar();
  }
}

function liveSessionIds(): Set<string> {
  const set = new Set<string>();
  for (const b of liveBindings) {
    if (b.sessionId) set.add(b.sessionId);
  }
  return set;
}

function currentBarSession(): SessionItem | null {
  if (activeTerminal) {
    const b = liveBindings.find((x) => x.terminal === activeTerminal);
    if (b?.sessionId) {
      const hit = items.find((s) => s.id === b.sessionId);
      if (hit) return hit;
    }
    const byTerm = items.find((s) => s.terminal === activeTerminal);
    if (byTerm) return byTerm;
  }
  return items[0] ?? null;
}

function drawStatusBar() {
  const bar = document.getElementById("orca-session-bar");
  if (!bar) return;
  const s = currentBarSession();
  if (!s) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const metrics = $("orca-session-bar-metrics");
  metrics.innerHTML = "";
  const agent = tag("span", `orca-sbar-agent ${s.agent}`);
  agent.textContent = s.agent === "claude" ? "Claude" : "Antigravity";
  const mainTok = s.tokIn + s.tokOut + s.tokCacheRead + s.tokCacheWrite;
  const tokSpan = tag("span", "orca-sbar-tok");
  tokSpan.textContent =
    s.subTokTotal > 0
      ? `${formatTokens(mainTok)} セッション · ${formatTokens(s.subTokTotal)} エージェント`
      : `${formatTokens(mainTok)} セッション`;
  const durSpan = tag("span", "orca-sbar-dur");
  durSpan.textContent = formatDuration(elapsedOf(s));
  const syncSpan = tag("span", "orca-sbar-sync");
  syncSpan.textContent = "自動保存済";
  metrics.append(agent, tokSpan, durSpan, syncSpan);

  const linkBtn = $("orca-session-bar-links");
  linkBtn.innerHTML = `${LINK_SVG}<span>${s.nLinks}</span>`;
  const statsBtn = $("orca-session-bar-stats");
  statsBtn.innerHTML = `${SESSION_SVG}<span>統計</span>`;
  const pinBtn = $("orca-session-bar-pin");
  pinBtn.innerHTML = STAR_SVG;
  pinBtn.classList.toggle("pinned", s.pinned);
}

function drawList() {
  const listEl = document.getElementById("orca-sessions-list");
  if (!listEl) return;
  listEl.innerHTML = "";
  const liveIds = liveSessionIds();
  const visible = panelTab === "live" ? items.filter((s) => liveIds.has(s.id)) : items;

  if (visible.length === 0) {
    const empty = tag("div", "orca-sessions-empty");
    empty.textContent = panelTab === "live" ? "実行中のセッションはありません" : "セッション履歴はありません";
    listEl.append(empty);
    return;
  }

  for (const s of visible) {
    const card = tag("div", "orca-session-card");
    const top = tag("div", "orca-session-card-top");
    const title = tag("span", "orca-session-card-title");
    title.textContent = s.title || s.nativeId;
    const badge = tag("span", `orca-session-badge ${s.agent}`);
    badge.textContent = s.agent === "claude" ? "Claude" : "Antigravity";
    top.append(title, badge);

    const meta = tag("div", "orca-session-card-meta");
    const envName = s.environment ?? "このマシン";
    const folder = s.cwd ? s.cwd.split("/").filter(Boolean).pop() ?? s.cwd : "";
    const tok = formatTokens(s.tokIn + s.tokOut + s.tokCacheRead + s.tokCacheWrite);
    meta.textContent = [folder, envName, tok].filter(Boolean).join(" · ");

    const acts = tag("div", "orca-session-card-acts");
    const statsBtn = tag("button", "orca-session-act orca-session-act-stats");
    statsBtn.type = "button";
    statsBtn.innerHTML = `${SESSION_SVG}<span>統計</span>`;
    statsBtn.addEventListener("click", () => void openSessionModal(s.id, "stats", handlePinChanged));

    const linksBtn = tag("button", "orca-session-act");
    linksBtn.type = "button";
    linksBtn.innerHTML = `${LINK_SVG}<span>${s.nLinks}</span>`;
    linksBtn.addEventListener("click", () => void openSessionModal(s.id, "links", handlePinChanged));

    const pinBtn = tag("button", `orca-session-act${s.pinned ? " pinned" : ""}`);
    pinBtn.type = "button";
    pinBtn.setAttribute("aria-label", s.pinned ? "ピン留めを外す" : "ピン留め");
    pinBtn.innerHTML = STAR_SVG;
    pinBtn.addEventListener("click", () => void togglePin(s));

    const delBtn = tag("button", "orca-session-act danger");
    delBtn.type = "button";
    delBtn.setAttribute("aria-label", "削除");
    delBtn.innerHTML = DELETE_SVG;
    delBtn.addEventListener("click", () => void deleteItem(s));

    acts.append(statsBtn, linksBtn, pinBtn, delBtn);
    card.append(top, meta, acts);
    listEl.append(card);
  }
}
