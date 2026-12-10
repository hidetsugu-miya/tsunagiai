import type { SessionAgent } from "./bindings/SessionAgent";
import type { SessionItem } from "./bindings/SessionItem";
import type { SessionLiveBinding } from "./bindings/SessionLiveBinding";
import { $, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { DELETE_SVG, LINK_SVG, RELOAD_SVG, SESSION_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openSessionModal } from "./orca-session-modal.js";

type PanelTab = "live" | "history";
type AgentFilter = "all" | "claude" | "antigravity";

let initialized = false;
let panelOpen = false;
let devVisible = false;
let panelTab: PanelTab = "live";
let agentFilter: AgentFilter = "all";
let searchQuery = "";
let items: SessionItem[] = [];
let allItems: SessionItem[] = [];
let liveBindings: SessionLiveBinding[] = [];
let pollTimer: number | null = null;
let searchTimer: number | null = null;
let fetching = false;
let pendingFetch = false;

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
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
}

function syncTabButtons() {
  $("orca-sessions-tab-live").setAttribute("aria-selected", String(panelTab === "live"));
  $("orca-sessions-tab-history").setAttribute("aria-selected", String(panelTab === "history"));
}

async function deleteItem(item: SessionItem) {
  try {
    const ok = await invoke("session_delete", { sessionId: item.id });
    if (ok) {
      items = items.filter((x) => x.id !== item.id);
      allItems = allItems.filter((x) => x.id !== item.id);
      drawList();
      drawAllPaneBars();
    }
  } catch (err) {
    showFailure("orca", String(err));
  }
}

async function fetchList() {
  if (fetching) {
    pendingFetch = true;
    return;
  }
  fetching = true;
  const agent: SessionAgent | null =
    agentFilter === "claude" ? "claude" : agentFilter === "antigravity" ? "antigravity" : null;
  const hasFilter = Boolean(searchQuery) || agent !== null;
  try {
    const [list, bindings, unfiltered] = await Promise.all([
      invoke("session_list", {
        query: searchQuery || null,
        agent,
        environment: null,
        limit: 120,
      }),
      invoke("session_live_bindings"),
      hasFilter
        ? invoke("session_list", {
            query: null,
            agent: null,
            environment: null,
            limit: 120,
          })
        : Promise.resolve(null),
    ]);
    items = list;
    allItems = unfiltered ?? list;
    liveBindings = bindings;
    drawList();
    drawAllPaneBars();
  } catch (err) {
    showFailure("orca", String(err));
  } finally {
    fetching = false;
    if (pendingFetch) {
      pendingFetch = false;
      void fetchList();
    }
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
  if (devVisible) {
    if (fetchNow) void fetchList();
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        if (!devVisible || document.hidden) return;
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

function liveSessionIds(): Set<string> {
  const set = new Set<string>();
  for (const b of liveBindings) {
    if (b.sessionId) set.add(b.sessionId);
  }
  return set;
}

function findSessionForTerminal(terminal: string | null): SessionItem | null {
  if (!terminal) return null;
  const b = liveBindings.find((x) => x.terminal === terminal);
  if (b?.sessionId) {
    const hit = allItems.find((s) => s.id === b.sessionId);
    if (hit) return hit;
  }
  return allItems.find((s) => s.terminal === terminal) ?? null;
}

export function renderPaneSessionBar(bar: HTMLElement, terminal: string | null) {
  initSessions();
  bar.dataset.sessionTerminal = terminal ?? "";
  const s = findSessionForTerminal(terminal);
  if (!s) {
    bar.hidden = true;
    bar.dataset.sessionKey = "";
    return;
  }
  const key = `${s.id}:${s.nLinks}`;
  bar.hidden = false;
  if (bar.dataset.sessionKey === key) return;
  bar.dataset.sessionKey = key;

  bar.innerHTML = "";
  const actions = tag("div", "orca-sbar-actions");
  const linkBtn = tag("button", "orca-sbar-btn orca-sbar-links");
  linkBtn.type = "button";
  linkBtn.setAttribute("aria-label", "このセッションのリンク");
  linkBtn.innerHTML = `${LINK_SVG}<span>${s.nLinks}</span>`;
  linkBtn.addEventListener("click", () => void openSessionModal(s.id, "links"));

  const statsBtn = tag("button", "orca-sbar-btn orca-sbar-stats");
  statsBtn.type = "button";
  statsBtn.setAttribute("aria-label", "セッションの統計");
  statsBtn.innerHTML = `${SESSION_SVG}<span>統計</span>`;
  statsBtn.addEventListener("click", () => void openSessionModal(s.id, "stats"));

  actions.append(linkBtn, statsBtn);
  bar.append(actions);
}

function drawAllPaneBars() {
  for (const bar of document.querySelectorAll<HTMLElement>(".orca-pane-sbar")) {
    renderPaneSessionBar(bar, bar.dataset.sessionTerminal || null);
  }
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
    statsBtn.addEventListener("click", () => void openSessionModal(s.id, "stats"));

    const linksBtn = tag("button", "orca-session-act");
    linksBtn.type = "button";
    linksBtn.innerHTML = `${LINK_SVG}<span>${s.nLinks}</span>`;
    linksBtn.addEventListener("click", () => void openSessionModal(s.id, "links"));

    const delBtn = tag("button", "orca-session-act danger");
    delBtn.type = "button";
    delBtn.setAttribute("aria-label", "削除");
    delBtn.innerHTML = DELETE_SVG;
    delBtn.addEventListener("click", () => void deleteItem(s));

    acts.append(statsBtn, linksBtn, delBtn);
    card.append(top, meta, acts);
    listEl.append(card);
  }
}
