import type { SessionDetail } from "./bindings/SessionDetail";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { SessionEventKind } from "./bindings/SessionEventKind";
import type { SessionLink } from "./bindings/SessionLink";
import { $, tag } from "./dom.js";
import { CLOSE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { showFailure } from "./error-card.js";

type ModalMode = "stats" | "links";
type StatsTab = "summary" | "timeline";
type TimelineFilter = "all" | "file" | "command" | "external" | "reject";
type LinksTab = "mentioned" | "referenced" | "failed";
type LinksKindFilter = "all" | "pr" | "other";

let initialized = false;
let currentDetail: SessionDetail | null = null;
let mode: ModalMode = "stats";
let statsTab: StatsTab = "summary";
let timelineFilter: TimelineFilter = "all";
let linksTab: LinksTab = "mentioned";
let linksKind: LinksKindFilter = "all";
let onPinChange: ((sessionId: string, pinned: boolean) => void) | null = null;

function initModalOnce() {
  if (initialized) return;
  initialized = true;
  const closeBtn = $("orca-session-modal-close");
  closeBtn.innerHTML = CLOSE_SVG;
  closeBtn.addEventListener("click", closeSessionModal);
  $("orca-session-modal").addEventListener("click", (e) => {
    if (e.target === $("orca-session-modal")) closeSessionModal();
  });
  $("orca-session-modal-pin").addEventListener("click", () => {
    if (!currentDetail) return;
    const sid = currentDetail.session.id;
    const next = !currentDetail.session.pinned;
    void invoke("session_pin", { sessionId: sid, pinned: next })
      .then((ok) => {
        if (!ok || !currentDetail || currentDetail.session.id !== sid) return;
        currentDetail.session.pinned = next;
        drawModal();
        onPinChange?.(sid, next);
      })
      .catch((err) => showFailure("orca", String(err)));
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("orca-session-modal").hidden) {
      closeSessionModal();
    }
  });
}

export function closeSessionModal() {
  $("orca-session-modal").hidden = true;
  currentDetail = null;
}

export async function openSessionModal(
  sessionId: string,
  initialMode: ModalMode,
  pinCallback?: (sessionId: string, pinned: boolean) => void,
) {
  initModalOnce();
  onPinChange = pinCallback ?? null;
  mode = initialMode;
  statsTab = "summary";
  timelineFilter = "all";
  linksTab = "mentioned";
  linksKind = "all";
  try {
    const detail = await invoke("session_detail", { sessionId });
    if (!detail) return;
    currentDetail = detail;
    $("orca-session-modal").hidden = false;
    drawModal();
  } catch (err) {
    showFailure("orca", String(err));
  }
}

function formatTime(tsMs: number): string {
  if (!tsMs) return "--:--:--";
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDur(ms: number | null): string {
  if (ms === null || ms <= 0) return "";
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

function kindLabel(k: SessionEventKind): { label: string; cls: string } {
  switch (k) {
    case "prompt":
      return { label: "プロンプト", cls: "k-prompt" };
    case "fileRead":
      return { label: "読込", cls: "k-file" };
    case "fileEdit":
      return { label: "編集", cls: "k-file" };
    case "command":
      return { label: "コマンド", cls: "k-cmd" };
    case "subagent":
      return { label: "サブエージェント", cls: "k-sub" };
    case "external":
      return { label: "外部", cls: "k-ext" };
    case "reject":
      return { label: "拒否", cls: "k-reject" };
    default:
      return { label: "ツール", cls: "k-tool" };
  }
}

function matchesTimelineFilter(ev: SessionEvent, f: TimelineFilter): boolean {
  if (f === "all") return true;
  if (f === "file") return ev.kind === "fileRead" || ev.kind === "fileEdit";
  if (f === "command") return ev.kind === "command";
  if (f === "external") return ev.kind === "external";
  return ev.kind === "reject";
}

function drawModal() {
  const detail = currentDetail;
  if (!detail) return;
  const s = detail.session;
  const box = $("orca-session-modal-box");
  box.classList.toggle("narrow", mode === "links");

  $("orca-session-modal-title").textContent = mode === "stats" ? "セッションの統計" : "このセッションのリンク";
  const agentLabel = s.agent === "claude" ? "Claude" : "Antigravity";
  $("orca-session-modal-sub").textContent = `${s.title || s.nativeId} · ${agentLabel}${s.truncated ? "（切り捨てあり）" : ""}`;

  const pinBtn = $("orca-session-modal-pin");
  pinBtn.hidden = mode !== "stats";
  pinBtn.textContent = s.pinned ? "★ ピン留め済" : "☆ ピン留め";
  pinBtn.classList.toggle("pinned", s.pinned);

  const tabsEl = $("orca-session-modal-tabs");
  tabsEl.innerHTML = "";
  if (mode === "stats") {
    for (const [k, label] of [
      ["summary", "サマリー"],
      ["timeline", "タイムライン"],
    ] as const) {
      const btn = tag("button", `orca-smodal-tab${statsTab === k ? " active" : ""}`);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(statsTab === k));
      btn.textContent = label;
      btn.addEventListener("click", () => {
        statsTab = k;
        drawModal();
      });
      tabsEl.append(btn);
    }
  }

  const body = $("orca-session-modal-body");
  body.innerHTML = "";
  if (mode === "stats") {
    if (statsTab === "summary") {
      body.append(buildSummary(detail));
    } else {
      body.append(buildTimeline(detail));
    }
  } else {
    body.append(buildLinks(detail));
  }
}

function buildSummary(detail: SessionDetail): HTMLElement {
  const grid = tag("div", "orca-ssum-grid");

  // 1. Files
  const fCard = tag("section", "orca-ssum-card");
  const fHead = tag("div", "orca-ssum-head");
  fHead.textContent = `ファイル ${detail.files.length} ファイル・読込 ${detail.session.nRead}・編集 ${detail.session.nEdit}`;
  fCard.append(fHead);
  if (detail.files.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "なし";
    fCard.append(empty);
  } else {
    for (const f of detail.files.slice(0, 12)) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = f.path;
      const v = tag("span", "orca-ssum-val");
      v.textContent = `読込 ${f.reads} 編集 ${f.edits}`;
      row.append(p, v);
      fCard.append(row);
    }
  }
  grid.append(fCard);

  // 2. Commands
  const cCard = tag("section", "orca-ssum-card");
  const cHead = tag("div", "orca-ssum-head");
  cHead.textContent = `コマンド ${detail.commands.length} コマンド・実行 ${detail.session.nCmd}・失敗 ${detail.session.nCmdFail}`;
  cCard.append(cHead);
  if (detail.commands.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "なし";
    cCard.append(empty);
  } else {
    for (const c of detail.commands.slice(0, 12)) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = c.command;
      const v = tag("span", "orca-ssum-val");
      v.textContent = c.failures > 0 ? `実行 ${c.runs} 失敗 ${c.failures}` : `実行 ${c.runs}`;
      if (c.failures > 0) v.classList.add("has-fail");
      row.append(p, v);
      cCard.append(row);
    }
  }
  grid.append(cCard);

  // 3. External access
  const eCard = tag("section", "orca-ssum-card");
  const eHead = tag("div", "orca-ssum-head");
  eHead.textContent = `外部アクセス ${detail.domains.length} ドメイン・アクセス ${detail.session.nExternal}`;
  eCard.append(eHead);
  if (detail.domains.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "なし";
    eCard.append(empty);
  } else {
    for (const d of detail.domains.slice(0, 8)) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = d.domain;
      const v = tag("span", "orca-ssum-val");
      v.textContent = `${d.count}`;
      row.append(p, v);
      eCard.append(row);
    }
  }
  const allLinksBtn = tag("button", "orca-smodal-link-jump");
  allLinksBtn.type = "button";
  allLinksBtn.textContent = `すべてのリンク (${detail.links.length}) →`;
  allLinksBtn.addEventListener("click", () => {
    mode = "links";
    drawModal();
  });
  eCard.append(allLinksBtn);
  grid.append(eCard);

  // 4. Rejections
  const rCard = tag("section", "orca-ssum-card");
  const totalRej = detail.session.nHookReject + detail.session.nUserReject;
  const rHead = tag("div", "orca-ssum-head");
  rHead.textContent = `拒否 ${totalRej}`;
  rCard.append(rHead);
  if (detail.denials.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "なし";
    rCard.append(empty);
  } else {
    for (const d of detail.denials.slice(0, 10)) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = d.target;
      const v = tag("span", "orca-ssum-val has-fail");
      v.textContent = `${d.reason} · ${d.count}`;
      row.append(p, v);
      rCard.append(row);
    }
  }
  grid.append(rCard);

  return grid;
}

function buildTimeline(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-stl-wrap");
  const bar = tag("div", "orca-stl-filters");
  const counts: Record<TimelineFilter, number> = {
    all: detail.timeline.length,
    file: detail.timeline.filter((e) => e.kind === "fileRead" || e.kind === "fileEdit").length,
    command: detail.timeline.filter((e) => e.kind === "command").length,
    external: detail.timeline.filter((e) => e.kind === "external").length,
    reject: detail.timeline.filter((e) => e.kind === "reject").length,
  };
  for (const [k, label] of [
    ["all", `すべて ${counts.all}`],
    ["file", `ファイル ${counts.file}`],
    ["command", `コマンド ${counts.command}`],
    ["external", `外部 ${counts.external}`],
    ["reject", `拒否 ${counts.reject}`],
  ] as const) {
    const chip = tag("button", `orca-stl-chip${timelineFilter === k ? " active" : ""}`);
    chip.type = "button";
    chip.textContent = label;
    chip.addEventListener("click", () => {
      timelineFilter = k;
      drawModal();
    });
    bar.append(chip);
  }
  wrap.append(bar);

  const list = tag("div", "orca-stl-list");
  const rows = detail.timeline.filter((ev) => matchesTimelineFilter(ev, timelineFilter));
  if (rows.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "該当するイベントはありません";
    list.append(empty);
  } else {
    for (const ev of rows) {
      const row = tag("div", `orca-stl-row${ev.kind === "reject" ? " blocked" : ""}`);
      const time = tag("span", "orca-stl-time");
      time.textContent = formatTime(ev.ts);
      const km = kindLabel(ev.kind);
      const kind = tag("span", `orca-stl-kind ${km.cls}`);
      kind.textContent = km.label;
      const text = tag("span", "orca-stl-text");
      text.textContent = ev.summary || ev.name;
      const dur = tag("span", "orca-stl-dur");
      if (ev.kind === "reject") {
        const reason = ev.status === "hook_reject" ? "フックがブロック" : "あなたが拒否";
        const d = formatDur(ev.durMs);
        dur.textContent = d ? `${reason}・${d}` : reason;
      } else {
        dur.textContent = formatDur(ev.durMs);
      }
      row.append(time, kind, text, dur);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}

function filterLinks(links: SessionLink[], tab: LinksTab, kind: LinksKindFilter): SessionLink[] {
  return links.filter((l) => {
    if (tab === "failed") {
      if (!l.failed) return false;
    } else if (l.origin !== tab) {
      return false;
    }
    if (kind === "pr") return l.kind === "pr";
    if (kind === "other") return l.kind === "other";
    return true;
  });
}

function buildLinks(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-slinks-wrap");
  const tabBar = tag("div", "orca-slinks-tabs");
  const cMentioned = detail.links.filter((l) => l.origin === "mentioned").length;
  const cReferenced = detail.links.filter((l) => l.origin === "referenced").length;
  const cFailed = detail.links.filter((l) => l.failed).length;
  for (const [k, label] of [
    ["mentioned", `会話に出たもの ${cMentioned}`],
    ["referenced", `AI が参照したもの ${cReferenced}`],
    ["failed", `失敗したもの ${cFailed}`],
  ] as const) {
    const b = tag("button", `orca-slinks-tab${linksTab === k ? " active" : ""}`);
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => {
      linksTab = k;
      drawModal();
    });
    tabBar.append(b);
  }
  wrap.append(tabBar);

  const kindBar = tag("div", "orca-stl-filters");
  for (const [k, label] of [
    ["all", "すべて"],
    ["pr", "PR"],
    ["other", "その他"],
  ] as const) {
    const chip = tag("button", `orca-stl-chip${linksKind === k ? " active" : ""}`);
    chip.type = "button";
    chip.textContent = label;
    chip.addEventListener("click", () => {
      linksKind = k;
      drawModal();
    });
    kindBar.append(chip);
  }
  wrap.append(kindBar);

  const list = tag("div", "orca-slinks-list");
  const items = filterLinks(detail.links, linksTab, linksKind);
  const agentLabel = detail.session.agent === "claude" ? "Claude" : "Antigravity";
  if (items.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "リンクはありません";
    list.append(empty);
  } else {
    for (const item of items) {
      const row = tag("div", "orca-slinks-row");
      const info = tag("div", "orca-slinks-info");
      const title = tag("div", "orca-slinks-title");
      title.textContent = item.title || item.url;
      const url = tag("div", "orca-slinks-url");
      url.textContent = item.url;
      info.append(title, url);
      const badge = tag("span", "orca-slinks-agent");
      badge.textContent = agentLabel;
      row.append(info, badge);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}
