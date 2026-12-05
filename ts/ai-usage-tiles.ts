// The AI weekly usage list at the bottom of the Orca list pane (#orca-dock > #ai-usage) and the popup of an account (A-48, #1763, #1810).
// Rust answers the usage merged by account across the machines (#1762); this module reads it every 60 seconds while the window is shown and the development screen is on screen, and at once when that screen comes on screen, draws a compact row for each Claude account and for Antigravity, and a press on a row opens its popup. The popup stands in the frame of #account-popup.
import type { AiUsageAll } from "./bindings/AiUsageAll";
import type { DayBudget } from "./bindings/DayBudget";
import type { MergedAntigravity } from "./bindings/MergedAntigravity";
import type { MergedClaudeAccount } from "./bindings/MergedClaudeAccount";
import type { SessionUsage } from "./bindings/SessionUsage";
import { getClaude } from "./claude.js";
import { $, el, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { AGENT_SVG, CLAUDE_SVG, GAUGE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { setScreen } from "./nav.js";

const AI_USAGE_MS = 60_000;
// A Week or a 5hour at or over this is drawn in orange, and its account row is coloured.
const HOT = 80;
const NONE = "—";

// The last answer; null until the first one is back.
let all: AiUsageAll | null = null;
let reading = false;
// Who has the popup open: "claude:{accountUuid}" or "antigravity"; null while it is closed.
let openKey: string | null = null;
// What the tiles were last drawn from, so that a read with nothing new leaves the buttons (and the focus on one) alone.
let drawnKey = "";
// What the open popup was last drawn from, so that a read with nothing new leaves its nodes (and the focus in it) alone.
let popupDrawnKey = "";
// Whether the list under the heading is shown, and the Claude accounts whose lines are shown (by key). Kept for the redraws; not saved, so the app starts with the list open and every account closed.
let usageOpen = true;
const openAccounts = new Set<string>();

const pad2 = (n: number) => String(n).padStart(2, "0");

// Local `MM/DD HH:MM` from Unix seconds.
function formatReset(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Local `HH:MM` from Unix seconds.
function formatTime(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Whether the development screen, the one place that draws the tiles (`#orca-dock`) and the machine rows (`#orca-footer`), is on screen.
export const orcaShown = () => !$("orca").hidden;

// Runs `run` each time the development screen comes on screen (`show("orca")` takes `hidden` off `#orca`, from whichever screen and by whichever way).
export function onOrcaShown(run: () => void) {
  new MutationObserver(() => {
    if (orcaShown()) run();
  }).observe($("orca"), { attributes: true, attributeFilter: ["hidden"] });
}

// Reads `ai_usage_all` and draws it; a failure leaves what was drawn. Nothing is read while the window is hidden or the read before is not back.
// The period and the screen's coming on screen read it only for the development screen; the settings card asks for it by its own switch (A-48).
export async function refreshAiUsage() {
  if (document.hidden || reading) return;
  reading = true;
  try {
    all = await invoke("ai_usage_all");
    drawUsage();
  } catch {
    // Nothing to draw again.
  } finally {
    reading = false;
  }
}

// What a tile or a popup shows of one account.
interface Shown {
  key: string;
  kind: "claude" | "antigravity";
  // The tile's name: the address of a Claude account, and "Antigravity".
  name: string;
  email: string;
  plan: string | null;
  profiles: string[];
  machines: string[];
  usedPercent: number;
  resetsAt: number;
  session: SessionUsage | null;
  dayBudget: DayBudget | null;
}

const claudeShown = (a: MergedClaudeAccount): Shown => ({
  ...a,
  key: `claude:${a.accountUuid}`,
  kind: "claude",
  name: a.email,
  session: a.session ?? null,
  dayBudget: a.dayBudget ?? null,
});
const antigravityShown = (a: MergedAntigravity): Shown => ({
  ...a,
  key: "antigravity",
  kind: "antigravity",
  name: "Antigravity",
  email: "",
  plan: null,
  profiles: [],
  session: null,
  dayBudget: null,
});

// The tiles in order: every Claude account, then Antigravity. An account that is gone (or expired, which Rust leaves out) has no tile.
const shownAll = (): Shown[] => (all ? [...all.claudeAccounts.map(claudeShown), ...(all.antigravity ? [antigravityShown(all.antigravity)] : [])] : []);

// The address `claude_status` names: the account the app itself uses. Empty with an API key, and while Claude cannot be used (A-4), so no tile is logged in then.
function loggedInEmail(): string {
  const claude = getClaude();
  return claude?.state === "ready" ? claude.email.toLowerCase() : "";
}

const isLoggedIn = (s: Shown) => s.kind === "claude" && loggedInEmail() !== "" && s.email.toLowerCase() === loggedInEmail();

const hot = (pct: number) => (pct >= HOT ? " hot" : "");

// Hides #orca-dock when every section inside it is hidden, and shows it as soon as one is shown.
export function syncOrcaDock() {
  const dock = $("orca-dock");
  dock.hidden = ![...dock.children].some((child) => !(child as HTMLElement).hidden);
}

// A line under the address: the label, the date or time (empty for none), and the percentage (`pctClass` starts with a space).
function subOf(label: string, when: string, pct: string, pctClass: string) {
  const sub = el("ai-sub");
  sub.append(span("ai-sub-label", label), span("ai-reset", when), span(`ai-pct${pctClass}`, pct));
  return sub;
}

// The Today (while it is above 0) or else the Budget (when there is a reserve) at the right end of the row, with a small label; none when the account has neither.
function statOf(s: Shown): HTMLElement | null {
  const b = s.dayBudget;
  if (!b) return null;
  let label: string;
  let pct: number;
  let level: string | null;
  if (b.today > 0) {
    [label, pct, level] = ["Today", b.today, b.todayLevel];
  } else if (b.reserve != null) {
    [label, pct, level] = ["Budget", b.reserve, b.reserveLevel ?? null];
  } else {
    return null;
  }
  const stat = span("ai-stat", "");
  stat.append(span("ai-stat-label", label), span(`ai-pct${level ? ` ai-level-${level}` : ""}`, `${pct}%`));
  return stat;
}

// The button of the row: it opens the popup of the account.
function tileOf(s: Shown) {
  const tile = tag("button", "ai-tile");
  const login = isLoggedIn(s);
  tile.type = "button";
  tile.dataset.key = s.key;
  tile.dataset.kind = s.kind;
  tile.dataset.focus = `tile:${s.key}`;
  tile.setAttribute("aria-label", `${s.kind === "claude" ? "Claude" : "Antigravity"}: ${s.name}${login ? "（ログイン中）" : ""}`);
  tile.setAttribute("aria-haspopup", "dialog");
  tile.setAttribute("aria-controls", "account-popup");
  tile.setAttribute("aria-expanded", String(s.key === openKey));
  const icon = span("ai-icon", "");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = s.kind === "claude" ? CLAUDE_SVG : AGENT_SVG;
  const name = span("ai-name", "");
  name.append(span("ai-name-text", s.name));
  if (login) name.append(tag("i", "ai-login"));
  const row = el("ai-row");
  row.append(icon, name);
  // Antigravity has the Week alone, so it stays one line in the columns of the lines under a Claude row (date, then percentage).
  if (s.kind === "antigravity") row.append(span("ai-reset", formatReset(s.resetsAt)), span(`ai-pct${hot(s.usedPercent)}`, `${s.usedPercent}%`));
  else {
    const stat = statOf(s);
    if (stat) row.append(stat);
  }
  tile.append(row);
  tile.onclick = () => (openKey === s.key ? closeUsagePopup() : openPopup(s.key));
  return tile;
}

// What a Claude account shows when it is opened: the profile chips, the Week and the 5hour.
function detailOf(s: Shown) {
  const detail = el("ai-detail");
  if (s.profiles.length) {
    const chips = el("ai-profiles");
    chips.append(...s.profiles.map((p) => span("ai-profile", p)));
    detail.append(chips);
  }
  detail.append(subOf("Week", formatReset(s.resetsAt), `${s.usedPercent}%`, hot(s.usedPercent)));
  if (s.session) detail.append(subOf("5hour", formatTime(s.session.resetsAt), `${s.session.usedPercent}%`, hot(s.session.usedPercent)));
  return detail;
}

// A Week or a 5hour at or over HOT colours the whole account row.
const isHot = (s: Shown) => s.usedPercent >= HOT || (s.session?.usedPercent ?? 0) >= HOT;

// A Claude account: the opening button, the row that opens the popup (two buttons side by side, never one inside the other), and, when opened, its lines. Antigravity has the row alone.
function accountOf(s: Shown) {
  const box = el(`ai-account${isHot(s) ? " hot" : ""}`);
  box.dataset.account = s.key;
  const head = el("ai-head");
  if (s.kind === "claude") {
    const open = openAccounts.has(s.key);
    const toggle = tag("button", "ai-toggle");
    toggle.type = "button";
    toggle.dataset.focus = `toggle:${s.key}`;
    toggle.setAttribute("aria-label", `${s.name} の詳細`);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.onclick = () => {
      if (open) openAccounts.delete(s.key);
      else openAccounts.add(s.key);
      drawUsage();
    };
    head.append(toggle);
  }
  head.append(tileOf(s));
  box.append(head);
  if (s.kind === "claude" && openAccounts.has(s.key)) box.append(detailOf(s));
  return box;
}

function drawTiles(shown: Shown[]) {
  const box = $("ai-usage");
  box.hidden = shown.length === 0;
  if (shown.length === 0) {
    box.replaceChildren();
    syncOrcaDock();
    return;
  }
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && box.contains(active) ? active.dataset.focus : undefined;
  const head = tag("h2", "orca-dock-head");
  const toggle = tag("button", "ai-head-toggle");
  toggle.type = "button";
  toggle.dataset.focus = "head";
  toggle.setAttribute("aria-expanded", String(usageOpen));
  toggle.innerHTML = GAUGE_SVG;
  toggle.append(span("ai-head-label", "AI 使用量"));
  toggle.onclick = () => {
    usageOpen = !usageOpen;
    // The rows go, so the popup of one of them goes too.
    if (!usageOpen) openKey = null;
    drawUsage();
  };
  head.append(toggle);
  box.replaceChildren(head, ...(usageOpen ? shown.map(accountOf) : []));
  // A redraw replaces the buttons, so the focus is put back on the one that had it.
  if (focus) [...box.querySelectorAll<HTMLElement>("[data-focus]")].find((n) => n.dataset.focus === focus)?.focus();
  syncOrcaDock();
}

// A row of the popup: the key and its value (as text).
const kv = (key: string, value: Node | string) => {
  const row = el("popup-kv-row");
  row.append(span("popup-kv-key", key), typeof value === "string" ? span("popup-kv-val", value) : value);
  return row;
};

function popupOf(s: Shown) {
  const avatar = el(`avatar ${s.kind}`);
  avatar.innerHTML = s.kind === "claude" ? CLAUDE_SVG : AGENT_SVG;
  const head: Node[] = [avatar, el("popup-email", s.kind === "claude" ? s.email : s.name)];
  if (s.kind === "claude") {
    head.push(el("popup-plan", s.plan ? `Claude ・ ${s.plan} プラン` : "Claude"));
    head.push(isLoggedIn(s) ? tag("span", "status ok", "ログイン中") : tag("span", "status off", "未使用"));
  }
  const sessionRow = s.session
    ? (() => {
        const val = span("popup-kv-val", "");
        val.append(tag("b", hot(s.session.usedPercent).trim(), `${s.session.usedPercent}%`), span("popup-kv-reset", `${formatTime(s.session.resetsAt)} まで`));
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
    setScreen("settings", s.kind);
  };
  return [...head, rows, open];
}

// Puts the popup right of the Orca list pane at the tile's height, clamped inside the window.
function placePopup() {
  const tile = document.querySelector<HTMLElement>('.ai-tile[aria-expanded="true"]');
  if (!tile) return;
  const popup = $("account-popup");
  const desiredLeft = $("orca-list").getBoundingClientRect().right + 8;
  popup.style.left = `${Math.max(8, Math.min(desiredLeft, innerWidth - popup.offsetWidth - 8))}px`;
  popup.style.top = `${Math.max(8, Math.min(tile.getBoundingClientRect().top, innerHeight - popup.offsetHeight - 8))}px`;
}

// Marks the tile of the open popup (the buttons are not drawn again for it).
function markOpen() {
  for (const tile of document.querySelectorAll<HTMLElement>(".ai-tile")) tile.setAttribute("aria-expanded", String(tile.dataset.key === openKey));
}

function drawPopup(shown: Shown[]) {
  const s = openKey === null ? undefined : shown.find((x) => x.key === openKey);
  // The account of an open popup left the answer: the popup goes with it.
  if (!s) {
    openKey = null;
    popupDrawnKey = "";
  }
  markOpen();
  $("account-popup").hidden = !s;
  if (!s) return;
  const key = JSON.stringify([s, isLoggedIn(s)]);
  if (key !== popupDrawnKey) {
    popupDrawnKey = key;
    $("account-popup").replaceChildren(...popupOf(s));
  }
  placePopup();
}

// Draws the tiles and the open popup from the last answer and the usable state of Claude. Each is drawn again only when what it shows changed.
export function drawUsage() {
  const shown = shownAll();
  const key = JSON.stringify([shown, loggedInEmail(), usageOpen, [...openAccounts]]);
  if (key !== drawnKey) {
    drawnKey = key;
    drawTiles(shown);
  }
  drawPopup(shown);
}

function openPopup(key: string) {
  openKey = key;
  drawUsage();
}

export function closeUsagePopup() {
  if (openKey === null) return;
  openKey = null;
  drawUsage();
}

// Whether the popup of a tile is open.
export const usagePopupOpen = () => openKey !== null;

export function initAiUsageTiles() {
  document.addEventListener("pointerdown", (e) => {
    if (openKey !== null && !(e.target as Element).closest("#account-popup, .ai-tile")) closeUsagePopup();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || openKey === null) return;
    const inside = $("account-popup").contains(document.activeElement);
    const tile = document.querySelector<HTMLElement>('.ai-tile[aria-expanded="true"]');
    closeUsagePopup();
    if (inside) tile?.focus();
  });
  window.addEventListener("resize", placePopup);
  onOrcaShown(refreshAiUsage);
  setInterval(() => {
    if (orcaShown()) refreshAiUsage();
  }, periodMs("aiUsage", AI_USAGE_MS));
}
