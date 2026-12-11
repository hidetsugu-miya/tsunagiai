import type { AiUsageAll } from "./bindings/AiUsageAll";
import type { DayBudget } from "./bindings/DayBudget";
import type { MergedAntigravity } from "./bindings/MergedAntigravity";
import type { MergedClaudeAccount } from "./bindings/MergedClaudeAccount";
import type { MergedCodexAccount } from "./bindings/MergedCodexAccount";
import type { SessionUsage } from "./bindings/SessionUsage";
import { getClaude } from "./claude.js";
import { $, composing, el, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { showFailure } from "./error-card.js";
import { AGENT_SVG, CHEVRON_SVG, CLAUDE_SVG, CODEX_SVG, EDIT_SVG, GAUGE_SVG, RETURN_SVG, SETTINGS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";

const AI_USAGE_MS = 60_000;
const SESSION_WINDOW_SECS = 5 * 3600;
const NONE = "—";

let hotPercent = 80;
let sessionStepPercent = 10;
let accountNames: Record<string, string> = {};
let accountOrder: string[] = [];
let settingsOpen = false;
let onSettingsToggle: (() => void) | null = null;
let onSettingsOpenTab: ((tab: "usage" | "claude" | "antigravity") => void) | null = null;

export function setAiUsageThresholds(hot: number, step: number) {
  if (hotPercent === hot && sessionStepPercent === step) return;
  hotPercent = hot;
  sessionStepPercent = step;
  drawUsage();
}

export function setAiUsageAccountNames(names: Record<string, string>) {
  accountNames = { ...names };
  drawUsage();
}

export function setAiUsageAccountOrder(order: string[]) {
  accountOrder = [...order];
  drawUsage();
}

export function syncAiSettingsButton(open: boolean) {
  settingsOpen = open;
  document.getElementById("ai-usage-settings-btn")?.setAttribute("aria-expanded", String(open));
}

export function setAiSettingsHandlers(toggle: () => void, openTab: (tab: "usage" | "claude" | "antigravity") => void) {
  onSettingsToggle = toggle;
  onSettingsOpenTab = openTab;
}

let all: AiUsageAll | null = null;
let reading = false;
let openKey: string | null = null;
let renamingKey: string | null = null;
let popupEditingKey: string | null = null;
let draggingAccount = false;
let savingOrder = false;
let suppressNextTileClick = false;
// What the tiles were last drawn from, so that a read with nothing new leaves the buttons (and the focus on one) alone.
let drawnKey = "";
// What the open popup was last drawn from, so that a read with nothing new leaves its nodes (and the focus in it) alone.
let popupDrawnKey = "";
// Not saved, so the app starts with every account closed and the section open.
const openAccounts = new Set<string>();
let sectionFolded = false;

const pad2 = (n: number) => String(n).padStart(2, "0");

function formatReset(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatTime(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export const orcaShown = () => !$("orca").hidden && $("orca").dataset.devVisible === "true";

// `show("orca")` takes `hidden` off `#orca`, and `data-dev-visible` tracks whether a development group tab is shown.
export function onOrcaShown(run: () => void) {
  new MutationObserver(() => {
    if (orcaShown()) run();
  }).observe($("orca"), { attributes: true, attributeFilter: ["hidden", "data-dev-visible"] });
}

export async function refreshAiUsage() {
  if (document.hidden || reading) return;
  reading = true;
  try {
    all = await invoke("ai_usage_all");
    drawUsage();
  } catch {
    // A failure leaves what was drawn.
  } finally {
    reading = false;
  }
}

interface Shown {
  key: string;
  kind: "claude" | "codex" | "antigravity";
  name: string;
  defaultName: string;
  customName: string | null;
  email: string;
  plan: string | null;
  profiles: string[];
  machines: string[];
  usedPercent: number;
  resetsAt: number;
  session: SessionUsage | null;
  dayBudget: DayBudget | null;
}

function resolveName(key: string, defaultName: string): { name: string; defaultName: string; customName: string | null } {
  const custom = accountNames[key] || null;
  return { name: custom ?? defaultName, defaultName, customName: custom };
}

const claudeShown = (a: MergedClaudeAccount): Shown => {
  const key = `claude:${a.accountUuid}`;
  return {
    ...a,
    key,
    kind: "claude",
    ...resolveName(key, a.email),
    session: a.session ?? null,
    dayBudget: a.dayBudget ?? null,
  };
};
const codexShown = (a: MergedCodexAccount): Shown => {
  const key = `codex:${a.accountId || a.email.toLowerCase()}`;
  return {
    ...a,
    key,
    kind: "codex",
    ...resolveName(key, a.email || "Codex"),
    plan: a.planType || null,
    profiles: [],
    session: a.session ?? null,
    dayBudget: a.dayBudget ?? null,
  };
};
const antigravityShown = (a: MergedAntigravity): Shown => {
  const key = "antigravity";
  return {
    ...a,
    key,
    kind: "antigravity",
    ...resolveName(key, "Antigravity"),
    email: "",
    plan: null,
    profiles: [],
    session: a.session ?? null,
    dayBudget: a.dayBudget ?? null,
  };
};

const shownAll = (): Shown[] => {
  if (!all) return [];
  const defaults = [
    ...all.claudeAccounts.map(claudeShown),
    ...all.codexAccounts.map(codexShown),
    ...(all.antigravity ? [antigravityShown(all.antigravity)] : []),
  ];
  if (accountOrder.length === 0) return defaults;
  const byKey = new Map(defaults.map((s) => [s.key, s]));
  const ordered: Shown[] = [];
  for (const key of accountOrder) {
    const item = byKey.get(key);
    if (item) {
      ordered.push(item);
      byKey.delete(key);
    }
  }
  for (const item of defaults) {
    if (byKey.has(item.key)) ordered.push(item);
  }
  return ordered;
};

const iconOf = (kind: Shown["kind"]) => (kind === "claude" ? CLAUDE_SVG : kind === "codex" ? CODEX_SVG : AGENT_SVG);
const serviceLabelOf = (kind: Shown["kind"]) => (kind === "claude" ? "Claude" : kind === "codex" ? "Codex" : "Antigravity");

// Empty with an API key, and while Claude cannot be used (A-4), so no tile is logged in then.
function loggedInEmail(): string {
  const claude = getClaude();
  return claude?.state === "ready" ? claude.email.toLowerCase() : "";
}

const isLoggedIn = (s: Shown) => s.kind === "claude" && loggedInEmail() !== "" && s.email.toLowerCase() === loggedInEmail();

const hot = (pct: number) => (pct >= hotPercent ? " hot" : "");

type SessionLevel = "intact" | "cutting" | "low" | "out";

// 30-minute step pace alert for the 5-hour session window:
// red when used > max(step, floor(elapsedMin / 30) * step); 0% is blue; <= max(step, redOver - step) is green; otherwise orange.
function sessionLevel(session: SessionUsage, nowMs = Date.now()): SessionLevel {
  const pct = session.usedPercent;
  const step = sessionStepPercent;
  if (session.resetsAt == null) {
    if (pct === 0) return "intact";
    return pct >= hotPercent ? "out" : "cutting";
  }
  const remainingSecs = Math.max(0, session.resetsAt - Math.floor(nowMs / 1000));
  const elapsedMins = Math.max(0, Math.min(300, Math.floor((SESSION_WINDOW_SECS - remainingSecs) / 60)));
  const slot = Math.min(9, Math.floor(elapsedMins / 30));
  const redOver = Math.max(step, slot * step);
  if (pct > redOver) return "out";
  if (pct === 0) return "intact";
  if (pct <= Math.max(step, redOver - step)) return "cutting";
  return "low";
}

const sessionLevelClass = (session: SessionUsage, nowMs = Date.now()) => ` ai-level-${sessionLevel(session, nowMs)}`;

export function syncOrcaDock() {
  const dock = $("orca-dock");
  dock.hidden = ![...dock.children].some((child) => !(child as HTMLElement).hidden);
}

// `pctClass` starts with a space.
function subOf(label: string, when: string, pct: string, pctClass: string) {
  const sub = el("ai-sub");
  sub.append(span("ai-sub-label", label), span("ai-reset", when), span(`ai-pct${pctClass}`, pct));
  return sub;
}

function statOf(s: Shown): HTMLElement | null {
  const b = s.dayBudget;
  if (!b) return null;
  const [kind, label, pct, level]: ["today" | "budget", string, number, string | null] =
    b.today === 0 && b.reserve != null
      ? ["budget", "Budget", b.reserve, b.reserveLevel ?? null]
      : ["today", "Today", b.today, b.todayLevel];
  const stat = span("ai-stat", "");
  stat.append(span(`ai-stat-label ai-stat-${kind}`, label), span(`ai-pct${level ? ` ai-level-${level}` : ""}`, `${pct}%`));
  return stat;
}

function tileOf(s: Shown) {
  const tile = tag("button", "ai-tile");
  const login = isLoggedIn(s);
  tile.type = "button";
  tile.dataset.key = s.key;
  tile.dataset.kind = s.kind;
  tile.dataset.focus = `tile:${s.key}`;
  tile.setAttribute("aria-label", `${serviceLabelOf(s.kind)}: ${s.name}${login ? "（ログイン中）" : ""}`);
  tile.setAttribute("aria-haspopup", "dialog");
  tile.setAttribute("aria-controls", "account-popup");
  tile.setAttribute("aria-expanded", String(s.key === openKey));
  const icon = span("ai-icon", "");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconOf(s.kind);
  const name = span("ai-name", "");
  name.append(span("ai-name-text", s.name));
  if (login) name.append(tag("i", "ai-login"));
  const row = el("ai-row");
  row.append(icon, name);
  const stat = statOf(s);
  if (stat) row.append(stat);
  tile.append(row);
  tile.onclick = () => {
    if (suppressNextTileClick) {
      suppressNextTileClick = false;
      return;
    }
    if (openKey === s.key) closeUsagePopup();
    else openPopup(s.key);
  };
  return tile;
}

function detailOf(s: Shown, nowMs: number) {
  const detail = el("ai-detail");
  detail.append(subOf("Week", formatReset(s.resetsAt), `${s.usedPercent}%`, hot(s.usedPercent)));
  if (s.session) detail.append(subOf("5hour", s.session.resetsAt != null ? formatTime(s.session.resetsAt) : "", `${s.session.usedPercent}%`, sessionLevelClass(s.session, nowMs)));
  return detail;
}

const isHot = (s: Shown) => s.usedPercent >= hotPercent || (s.session?.usedPercent ?? 0) >= hotPercent;

async function saveAccountName(key: string, rawName: string) {
  const prev = { ...accountNames };
  const trimmed = rawName.trim();
  const next = { ...accountNames };
  if (trimmed === "") delete next[key];
  else next[key] = trimmed;
  accountNames = next;
  drawUsage();
  try {
    const stored = await invoke("ai_usage_account_name_set", { key, name: trimmed });
    accountNames = { ...stored };
    drawUsage();
  } catch (e) {
    accountNames = prev;
    drawUsage();
    showFailure("ai-usage", e);
  }
}

async function saveAccountOrder(nextOrder: string[]) {
  const prev = [...accountOrder];
  savingOrder = true;
  accountOrder = [...nextOrder];
  drawnKey = "";
  drawUsage();
  try {
    const stored = await invoke("ai_usage_account_order_set", { order: nextOrder });
    accountOrder = [...stored];
  } catch (e) {
    accountOrder = prev;
    showFailure("ai-usage", e);
  } finally {
    savingOrder = false;
    drawnKey = "";
    drawUsage();
  }
}

// By pointer events, not HTML5 drag and drop, which clashes with the window's file drop.
function pressDragAccount(e: PointerEvent, item: HTMLElement) {
  const pointer = e.pointerId;
  const list = $("ai-usage");
  const y0 = e.clientY;
  let started = false;
  const mine = (f: (e: PointerEvent) => void) => (e: PointerEvent) => e.pointerId === pointer && f(e);
  const accounts = () => [...list.querySelectorAll<HTMLElement>(":scope > .ai-account")];
  const middle = (r: Element) => {
    const box = r.getBoundingClientRect();
    return box.top + box.height / 2;
  };
  const move = mine((ev) => {
    if (!started) {
      if (Math.abs(ev.clientY - y0) < 4) return;
      started = true;
      draggingAccount = true;
      item.classList.add("dragging");
      closeUsagePopup();
    }
    ev.preventDefault();
    const before = accounts().find((r) => r !== item && middle(r) > ev.clientY) ?? null;
    if (item.nextElementSibling !== before) list.insertBefore(item, before);
  });
  const up = mine(() => end(true));
  const cancel = mine(() => end(false));
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    if (started) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    end(false);
  };
  const end = (release: boolean) => {
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
    document.removeEventListener("keydown", onKey, true);
    item.classList.remove("dragging");
    draggingAccount = false;
    if (!started) return;
    suppressNextTileClick = true;
    setTimeout(() => {
      suppressNextTileClick = false;
    }, 0);
    const visibleOrder = accounts()
      .map((r) => r.dataset.account)
      .filter((k): k is string => Boolean(k));
    const prevOrder = shownAll().map((s) => s.key);
    drawnKey = "";
    if (!release || (visibleOrder.length === prevOrder.length && visibleOrder.every((k, i) => k === prevOrder[i]))) {
      drawUsage();
    } else {
      const visible = new Set(visibleOrder);
      const nextOrder = [...visibleOrder, ...accountOrder.filter((k) => !visible.has(k))];
      void saveAccountOrder(nextOrder);
    }
  };
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  document.addEventListener("keydown", onKey, true);
}

function startInlineRename(s: Shown) {
  closeUsagePopup();
  const tile = document.querySelector<HTMLElement>(`#ai-usage .ai-tile[data-key="${CSS.escape(s.key)}"]`);
  if (!tile) return;
  renamingKey = s.key;
  const box = el("ai-rename-box");
  box.dataset.key = s.key;
  box.dataset.kind = s.kind;
  const icon = span("ai-icon", "");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconOf(s.kind);
  const input = tag("input", "ai-rename-input");
  input.type = "text";
  input.value = s.name;
  input.maxLength = 100;
  input.setAttribute("aria-label", `${s.defaultName} の表示名`);
  box.append(icon, input);
  let finished = false;
  const finish = (save: boolean) => {
    if (finished) return;
    finished = true;
    renamingKey = null;
    const next = input.value.trim();
    const currentCustom = accountNames[s.key] ?? "";
    const nextToSave = next === s.defaultName ? "" : next;
    drawnKey = "";
    if (save && nextToSave !== currentCustom) {
      void saveAccountName(s.key, nextToSave);
    } else {
      drawUsage();
    }
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };
  input.onblur = () => finish(true);
  tile.replaceWith(box);
  input.focus();
  input.select();
}

// The opening button and the row that opens the popup are two buttons side by side, never one inside the other.
function accountOf(s: Shown, nowMs: number) {
  const box = el(`ai-account${isHot(s) ? " hot" : ""}`);
  box.dataset.account = s.key;
  const head = el("ai-head");
  const open = openAccounts.has(s.key);
  const toggle = tag("button", "ai-toggle");
  toggle.type = "button";
  toggle.dataset.focus = `toggle:${s.key}`;
  toggle.setAttribute("aria-label", `${s.name} の詳細`);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.innerHTML = CHEVRON_SVG;
  toggle.onclick = () => {
    if (open) openAccounts.delete(s.key);
    else openAccounts.add(s.key);
    drawUsage();
  };
  const tile = tileOf(s);
  tile.onpointerdown = (e) => {
    if (e.button !== 0 || renamingKey !== null || savingOrder) return;
    pressDragAccount(e, box);
  };
  box.oncontextmenu = (e) => {
    if (renamingKey === s.key) return;
    e.preventDefault();
    const items: MenuItem[] = [
      {
        label: "名前を変更",
        color: "",
        icon: EDIT_SVG,
        current: false,
        pick: () => startInlineRename(s),
      },
    ];
    if (s.customName) {
      items.push({
        label: "元の名前に戻す",
        color: "",
        icon: RETURN_SVG,
        current: false,
        pick: () => void saveAccountName(s.key, ""),
      });
    }
    openMenu(tile, items, { at: { x: e.clientX, y: e.clientY } });
  };
  head.append(toggle, tile);
  box.append(head);
  if (open) box.append(detailOf(s, nowMs));
  return box;
}

function drawTiles(shown: Shown[], nowMs: number) {
  const box = $("ai-usage");
  box.hidden = false;
  box.classList.toggle("folded", sectionFolded || shown.length === 0);
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && box.contains(active) ? active.dataset.focus : undefined;
  const head = el("feat-head orca-dock-head");
  const fold = tag("button", "orca-dock-fold");
  fold.type = "button";
  fold.dataset.focus = "ai-usage-fold";
  fold.setAttribute("aria-expanded", String(!sectionFolded));
  const chevron = span("ai-fold-chevron", "");
  chevron.setAttribute("aria-hidden", "true");
  chevron.innerHTML = CHEVRON_SVG;
  fold.append(chevron);
  fold.insertAdjacentHTML("beforeend", GAUGE_SVG);
  fold.append(span("ai-head-label", "AI 使用量"));
  fold.onclick = () => {
    sectionFolded = !sectionFolded;
    if (sectionFolded && openKey !== null) openKey = null;
    drawUsage();
  };
  const gear = tag("button", "icon-btn feat-add");
  gear.id = "ai-usage-settings-btn";
  gear.type = "button";
  gear.dataset.focus = "ai-usage-settings";
  gear.setAttribute("aria-label", "AI 設定");
  gear.setAttribute("aria-controls", "ai-settings-pane");
  gear.setAttribute("aria-expanded", String(settingsOpen));
  gear.innerHTML = SETTINGS_SVG;
  gear.onclick = () => onSettingsToggle?.();
  head.append(fold, gear);
  box.replaceChildren(head, ...(sectionFolded ? [] : shown.map((s) => accountOf(s, nowMs))));
  // A redraw replaces the buttons, so the focus is put back on the one that had it.
  if (focus) [...box.querySelectorAll<HTMLElement>("[data-focus]")].find((n) => n.dataset.focus === focus)?.focus();
  syncOrcaDock();
}

const kv = (key: string, value: Node | string) => {
  const row = el("popup-kv-row");
  row.append(span("popup-kv-key", key), typeof value === "string" ? span("popup-kv-val", value) : value);
  return row;
};

function popupOf(s: Shown, nowMs: number) {
  const avatar = el(`avatar ${s.kind}`);
  avatar.innerHTML = iconOf(s.kind);
  const head: Node[] = [avatar];
  if (popupEditingKey === s.key) {
    const form = tag("form", "popup-edit-form");
    const input = tag("input", "ai-rename-input");
    input.type = "text";
    input.value = s.name;
    input.maxLength = 100;
    input.setAttribute("aria-label", `${s.defaultName} の表示名`);
    const actions = el("popup-edit-actions");
    const saveBtn = tag("button", "text-btn primary", "保存");
    saveBtn.type = "submit";
    const cancelBtn = tag("button", "text-btn", "キャンセル");
    cancelBtn.type = "button";
    const cancel = () => {
      popupEditingKey = null;
      popupDrawnKey = "";
      drawUsage();
    };
    const commit = () => {
      const next = input.value.trim();
      const currentCustom = accountNames[s.key] ?? "";
      const nextToSave = next === s.defaultName ? "" : next;
      popupEditingKey = null;
      popupDrawnKey = "";
      if (nextToSave !== currentCustom) {
        void saveAccountName(s.key, nextToSave);
      } else {
        drawUsage();
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      commit();
    };
    cancelBtn.onclick = cancel;
    input.onkeydown = (e) => {
      if (composing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    actions.append(saveBtn, cancelBtn);
    form.append(input, actions);
    head.push(form);
  } else {
    const titleRow = el("popup-title-row");
    const editBtn = tag("button", "icon-btn popup-edit-btn");
    editBtn.type = "button";
    editBtn.setAttribute("aria-label", "名前を変更");
    editBtn.innerHTML = EDIT_SVG;
    editBtn.onclick = () => {
      popupEditingKey = s.key;
      popupDrawnKey = "";
      drawUsage();
    };
    titleRow.append(el("popup-email", s.name), editBtn);
    head.push(titleRow);
  }
  if ((s.kind === "claude" || s.kind === "codex") && s.email && s.customName) {
    head.push(el("popup-sub-email", s.email));
  }
  if (s.kind === "claude") {
    head.push(el("popup-plan", s.plan ? `Claude ・ ${s.plan} プラン` : "Claude"));
    head.push(isLoggedIn(s) ? tag("span", "status ok", "ログイン中") : tag("span", "status off", "未使用"));
  } else if (s.kind === "codex") {
    head.push(el("popup-plan", s.plan ? `Codex ・ ${s.plan} プラン` : "Codex"));
  }
  const sessionRow = s.session
    ? (() => {
        const val = span("popup-kv-val", "");
        val.append(tag("b", sessionLevelClass(s.session, nowMs).trim(), `${s.session.usedPercent}%`));
        if (s.session.resetsAt != null) val.append(span("popup-kv-reset", `${formatTime(s.session.resetsAt)} まで`));
        return [kv("5hour", val)];
      })()
    : [];
  const dayBudgetRows = s.dayBudget
    ? (() => {
        const todayVal = span("popup-kv-val", "");
        todayVal.append(tag("b", `ai-level-${s.dayBudget.todayLevel}`, `${s.dayBudget.today}%`));
        const list = [kv("Today", todayVal)];
        if (s.dayBudget.reserve != null) {
          const reserveVal = span("popup-kv-val", "");
          reserveVal.append(tag("b", s.dayBudget.reserveLevel ? `ai-level-${s.dayBudget.reserveLevel}` : "", `${s.dayBudget.reserve}%`));
          list.push(kv("Budget", reserveVal));
        }
        return list;
      })()
    : [];
  const week = span("popup-kv-val", "");
  week.append(tag("b", hot(s.usedPercent).trim(), `${s.usedPercent}%`));
  const rows = el("popup-kv");
  rows.append(
    ...sessionRow,
    ...dayBudgetRows,
    kv("Week", week),
    kv("Limit", formatReset(s.resetsAt)),
    ...(s.kind === "claude" ? [kv("プロファイル", s.profiles.length ? s.profiles.join("・") : NONE)] : []),
    kv("PC", s.machines.join("、")),
  );
  const open = tag("button", "text-btn", "設定を開く");
  open.onclick = () => {
    closeUsagePopup();
    onSettingsOpenTab?.(s.kind === "codex" ? "usage" : s.kind);
  };
  return [...head, rows, open];
}

function placePopup() {
  const tile = document.querySelector<HTMLElement>('.ai-tile[aria-expanded="true"]');
  if (!tile) return;
  const popup = $("account-popup");
  const desiredLeft = $("orca-list").getBoundingClientRect().right + 8;
  popup.style.left = `${Math.max(8, Math.min(desiredLeft, innerWidth - popup.offsetWidth - 8))}px`;
  popup.style.top = `${Math.max(8, Math.min(tile.getBoundingClientRect().top, innerHeight - popup.offsetHeight - 8))}px`;
}

// The buttons are not drawn again for the open popup, so its tile is marked here.
function markOpen() {
  for (const tile of document.querySelectorAll<HTMLElement>(".ai-tile")) tile.setAttribute("aria-expanded", String(tile.dataset.key === openKey));
}

function drawPopup(shown: Shown[], nowMs: number) {
  const s = openKey === null || sectionFolded ? undefined : shown.find((x) => x.key === openKey);
  if (!s) {
    openKey = null;
    popupEditingKey = null;
    popupDrawnKey = "";
  }
  markOpen();
  $("account-popup").hidden = !s;
  if (!s) return;
  const editing = popupEditingKey === s.key;
  if (editing && $("account-popup").querySelector(".popup-edit-form")) {
    return;
  }
  const key = JSON.stringify([s, isLoggedIn(s), s.session ? sessionLevel(s.session, nowMs) : null, editing]);
  if (key !== popupDrawnKey) {
    popupDrawnKey = key;
    $("account-popup").replaceChildren(...popupOf(s, nowMs));
    if (editing) {
      const input = $("account-popup").querySelector<HTMLInputElement>(".popup-edit-form .ai-rename-input");
      input?.focus();
      input?.select();
    }
  }
  placePopup();
}

export function drawUsage() {
  const nowMs = Date.now();
  const shown = shownAll();
  if (renamingKey === null && !draggingAccount) {
    const levels = shown.map((s) => (s.session ? sessionLevel(s.session, nowMs) : null));
    const key = JSON.stringify([shown, loggedInEmail(), [...openAccounts], sectionFolded, levels, hotPercent, sessionStepPercent]);
    if (key !== drawnKey) {
      drawnKey = key;
      drawTiles(shown, nowMs);
    }
  }
  drawPopup(shown, nowMs);
}

function openPopup(key: string) {
  if (openKey !== key) popupEditingKey = null;
  openKey = key;
  drawUsage();
}

export function closeUsagePopup() {
  if (openKey === null) return;
  openKey = null;
  popupEditingKey = null;
  drawUsage();
}

export const usagePopupOpen = () => openKey !== null;

export function initAiUsageTiles() {
  document.addEventListener("pointerdown", (e) => {
    if (openKey !== null && !(e.target as Element).closest("#account-popup, .ai-tile")) closeUsagePopup();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || openKey === null || composing(e)) return;
    if (popupEditingKey !== null) {
      e.preventDefault();
      popupEditingKey = null;
      popupDrawnKey = "";
      drawUsage();
      return;
    }
    const inside = $("account-popup").contains(document.activeElement);
    const tile = document.querySelector<HTMLElement>('.ai-tile[aria-expanded="true"]');
    closeUsagePopup();
    if (inside) tile?.focus();
  });
  window.addEventListener("resize", placePopup);
  drawUsage();
  onOrcaShown(refreshAiUsage);
  setInterval(() => {
    if (orcaShown()) refreshAiUsage();
  }, periodMs("aiUsage", AI_USAGE_MS));
}
