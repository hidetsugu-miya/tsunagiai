import type { SessionDetail } from "./bindings/SessionDetail";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { SessionEventKind } from "./bindings/SessionEventKind";
import type { SessionLink } from "./bindings/SessionLink";
import { $, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { CLOSE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

export type ModalMode = "stats" | "links";
type ModalTab = "files" | "commands" | "external" | "reject" | "timeline" | "links";
type TimelineFilter = "all" | "file" | "command" | "external" | "reject";
type LinksTab = "mentioned" | "referenced" | "failed";
type LinksKindFilter = "all" | "pr" | "other";

let initialized = false;
let currentDetail: SessionDetail | null = null;
let activeTab: ModalTab = "files";
let timelineFilter: TimelineFilter = "all";
let linksTab: LinksTab = "mentioned";
let linksKind: LinksKindFilter = "all";

function initModalOnce() {
  if (initialized) return;
  initialized = true;
  const closeBtn = $("orca-session-modal-close");
  closeBtn.innerHTML = CLOSE_SVG;
  closeBtn.addEventListener("click", closeSessionModal);
  $("orca-session-modal").addEventListener("click", (e) => {
    if (e.target === $("orca-session-modal")) closeSessionModal();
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

export async function openSessionModal(sessionId: string, initialMode: ModalMode) {
  initModalOnce();
  activeTab = initialMode === "links" ? "links" : "files";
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

function relativePath(fullPath: string, cwd: string): string {
  if (!cwd) return fullPath;
  const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
  if (fullPath.startsWith(prefix)) return fullPath.slice(prefix.length);
  return fullPath;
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

  const totalRej = detail.session.nHookReject + detail.session.nUserReject;
  const tabs: Array<{ key: ModalTab; label: string; count: number; danger?: boolean }> = [
    { key: "files", label: "ファイル", count: detail.files.length },
    { key: "commands", label: "コマンド", count: detail.commands.length },
    { key: "external", label: "外部", count: detail.domains.length },
    { key: "reject", label: "拒否", count: totalRej, danger: totalRej > 0 },
    { key: "timeline", label: "タイムライン", count: detail.timeline.length },
    { key: "links", label: "リンク", count: detail.links.length },
  ];

  const tabsEl = $("orca-session-modal-tabs");
  tabsEl.innerHTML = "";
  for (const t of tabs) {
    const btn = tag("button", `orca-smodal-tab${activeTab === t.key ? " active" : ""}`);
    btn.type = "button";
    btn.dataset.tab = t.key;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(activeTab === t.key));
    const lbl = tag("span", "orca-smodal-tab-label");
    lbl.textContent = t.label;
    const cnt = tag("span", `orca-smodal-cnt${t.danger ? " danger" : ""}`);
    cnt.textContent = String(t.count);
    btn.append(lbl, cnt);
    btn.addEventListener("click", () => {
      activeTab = t.key;
      drawModal();
    });
    tabsEl.append(btn);
  }

  const body = $("orca-session-modal-body");
  body.innerHTML = "";
  switch (activeTab) {
    case "files":
      body.append(buildFiles(detail));
      break;
    case "commands":
      body.append(buildCommands(detail));
      break;
    case "external":
      body.append(buildExternal(detail));
      break;
    case "reject":
      body.append(buildRejections(detail));
      break;
    case "timeline":
      body.append(buildTimeline(detail));
      break;
    case "links":
      body.append(buildLinks(detail));
      break;
  }
}

function buildFiles(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-smodal-pane");
  const sub = tag("div", "orca-smodal-subbar");
  sub.textContent = `${detail.files.length} ファイル · 読込 ${detail.session.nRead} · 編集 ${detail.session.nEdit}`;
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list");
  if (detail.files.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "ファイル操作はありません";
    list.append(empty);
  } else {
    for (const f of detail.files) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = relativePath(f.path, detail.session.cwd);
      p.title = f.path;
      const v = tag("span", "orca-ssum-val");
      v.textContent = `読込 ${f.reads} · 編集 ${f.edits}`;
      row.append(p, v);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}

function buildCommands(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-smodal-pane");
  const sub = tag("div", "orca-smodal-subbar");
  sub.textContent = `${detail.commands.length} コマンド · 実行 ${detail.session.nCmd} · 失敗 ${detail.session.nCmdFail}`;
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list");
  if (detail.commands.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "コマンド実行はありません";
    list.append(empty);
  } else {
    for (const c of detail.commands) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = c.command;
      p.title = c.command;
      const v = tag("span", "orca-ssum-val");
      v.textContent = c.failures > 0 ? `実行 ${c.runs} · 失敗 ${c.failures}` : `実行 ${c.runs}`;
      if (c.failures > 0) v.classList.add("has-fail");
      row.append(p, v);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}

function buildExternal(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-smodal-pane");
  const sub = tag("div", "orca-smodal-subbar");
  sub.textContent = `${detail.domains.length} ドメイン · アクセス ${detail.session.nExternal}`;
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list");
  if (detail.domains.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "外部アクセスはありません";
    list.append(empty);
  } else {
    for (const d of detail.domains) {
      const row = tag("div", "orca-ssum-row");
      const p = tag("span", "orca-ssum-path");
      p.textContent = d.domain;
      const v = tag("span", "orca-ssum-val");
      v.textContent = `${d.count} 回`;
      row.append(p, v);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}

function buildRejections(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-smodal-pane");
  const totalRej = detail.session.nHookReject + detail.session.nUserReject;
  const sub = tag("div", "orca-smodal-subbar");
  sub.textContent = `拒否 ${totalRej} 件`;
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list");
  if (detail.denials.length === 0) {
    const empty = tag("div", "orca-ssum-empty");
    empty.textContent = "拒否はありません";
    list.append(empty);
  } else {
    for (const d of detail.denials) {
      const row = tag("div", "orca-ssum-row blocked");
      const p = tag("span", "orca-ssum-path");
      p.textContent = d.target;
      p.title = d.target;
      const v = tag("span", "orca-ssum-val has-fail");
      v.textContent = `${d.reason} · ${d.count}`;
      row.append(p, v);
      list.append(row);
    }
  }
  wrap.append(list);
  return wrap;
}

function buildTimeline(detail: SessionDetail): HTMLElement {
  const wrap = tag("div", "orca-smodal-pane");
  const sub = tag("div", "orca-smodal-subbar");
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
  sub.append(bar);
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list orca-stl-list");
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
      const rawText = ev.summary || ev.name;
      text.textContent =
        ev.kind === "fileRead" || ev.kind === "fileEdit" ? relativePath(rawText, detail.session.cwd) : rawText;
      text.title = rawText;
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
  const wrap = tag("div", "orca-smodal-pane");
  const sub = tag("div", "orca-smodal-subbar orca-slinks-subbar");
  const tabBar = tag("div", "orca-stl-filters");
  const cMentioned = detail.links.filter((l) => l.origin === "mentioned").length;
  const cReferenced = detail.links.filter((l) => l.origin === "referenced").length;
  const cFailed = detail.links.filter((l) => l.failed).length;
  for (const [k, label] of [
    ["mentioned", `会話に出たもの ${cMentioned}`],
    ["referenced", `AI が参照したもの ${cReferenced}`],
    ["failed", `失敗したもの ${cFailed}`],
  ] as const) {
    const b = tag("button", `orca-stl-chip${linksTab === k ? " active" : ""}`);
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => {
      linksTab = k;
      drawModal();
    });
    tabBar.append(b);
  }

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
  sub.append(tabBar, kindBar);
  wrap.append(sub);

  const list = tag("div", "orca-smodal-list orca-slinks-list");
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
