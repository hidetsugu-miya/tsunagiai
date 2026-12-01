// The AI weekly usage tiles of the sidebar and the popup of an account (A-48, #1763), and the one read of `ai_usage_all` that the footer shares.
// Rust answers the usage of each machine and the same merged by account (#1762); this module reads it every 60 seconds while the window is shown, draws a tile for each Claude account (CLAUDE) and for Antigravity (AG), and a press on a tile opens its popup. The popup stands in the frame of #account-popup.
import type { AiUsageAll } from "./bindings/AiUsageAll";
import type { AiUsageEntry } from "./bindings/AiUsageEntry";
import type { MergedAntigravity } from "./bindings/MergedAntigravity";
import type { MergedClaudeAccount } from "./bindings/MergedClaudeAccount";
import { getClaude } from "./claude.js";
import { $, el, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { AGENT_SVG, CLAUDE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { setScreen } from "./nav.js";

const AI_USAGE_MS = 60_000;
// A Week at or over this is drawn in orange.
const HOT = 80;
const NONE = "—";

// The last answer; null until the first one is back.
let all: AiUsageAll | null = null;
let reading = false;
// Who has the popup open: "claude:{accountUuid}" or "antigravity"; null while it is closed.
let openKey: string | null = null;
// What the tiles were last drawn from, so that a read with nothing new leaves the buttons (and the focus on one) alone.
let drawnKey = "";
// Who else wants the answer (the footer, until it stops drawing AI usage).
const listeners: ((answer: AiUsageAll) => void)[] = [];

const pad2 = (n: number) => String(n).padStart(2, "0");

// Local `MM/DD HH:MM` from Unix seconds.
export function formatReset(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Active (unexpired) AI usage entry, or null when missing or expired.
export function activeEntry(entry: AiUsageEntry | null | undefined): AiUsageEntry | null {
  return entry != null && entry.resetsAt * 1000 > Date.now() ? entry : null;
}

// Calls `listener` with each answer, and at once with the last one when there is one.
export function onAiUsage(listener: (answer: AiUsageAll) => void) {
  listeners.push(listener);
  if (all) listener(all);
}

// Reads `ai_usage_all` and draws it; a failure leaves what was drawn. Nothing is read while the window is hidden or the read before is not back.
export async function refreshAiUsage() {
  if (document.hidden || reading) return;
  reading = true;
  try {
    all = await invoke("ai_usage_all");
    drawUsage();
    for (const listener of listeners) listener(all);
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
  // The tile's name: the profiles, else the address (an account that only `~/.claude` holds has no profile name), and "Antigravity".
  name: string;
  email: string;
  plan: string | null;
  profiles: string[];
  machines: string[];
  usedPercent: number;
  resetsAt: number;
}

const claudeShown = (a: MergedClaudeAccount): Shown => ({ ...a, key: `claude:${a.accountUuid}`, kind: "claude", name: a.profiles.length ? a.profiles.join("・") : a.email });
const antigravityShown = (a: MergedAntigravity): Shown => ({ ...a, key: "antigravity", kind: "antigravity", name: "Antigravity", email: "", plan: null, profiles: [] });

// The tiles in order: every Claude account, then Antigravity. An account that is gone (or expired, which Rust leaves out) has no tile.
const shownAll = (): Shown[] => (all ? [...all.claudeAccounts.map(claudeShown), ...(all.antigravity ? [antigravityShown(all.antigravity)] : [])] : []);

// The address `claude_status` names: the account the app itself uses. Empty with an API key, and while Claude cannot be used (A-4), so no tile is logged in then.
function loggedInEmail(): string {
  const claude = getClaude();
  return claude?.state === "ready" ? claude.email.toLowerCase() : "";
}

const isLoggedIn = (s: Shown) => s.kind === "claude" && loggedInEmail() !== "" && s.email.toLowerCase() === loggedInEmail();

const hot = (s: Shown) => (s.usedPercent >= HOT ? " hot" : "");

function tileOf(s: Shown) {
  const tile = tag("button", "ai-tile");
  const login = isLoggedIn(s);
  tile.type = "button";
  tile.dataset.key = s.key;
  tile.dataset.kind = s.kind;
  tile.setAttribute("aria-label", `${s.kind === "claude" ? "Claude" : "Antigravity"}: ${s.name}${login ? "（ログイン中）" : ""}`);
  tile.setAttribute("aria-haspopup", "dialog");
  tile.setAttribute("aria-controls", "account-popup");
  tile.setAttribute("aria-expanded", String(s.key === openKey));
  const name = span("ai-name", "");
  name.append(tag("i", `dot-ai ${s.kind === "claude" ? "dot-claude" : "dot-ag"}`), span("ai-name-text", s.name));
  if (login) name.append(tag("i", "ai-login"));
  tile.append(name, span(`ai-pct${hot(s)}`, `${s.usedPercent}%`), span("ai-reset", formatReset(s.resetsAt)));
  tile.onclick = () => (openKey === s.key ? closeUsagePopup() : openPopup(s.key));
  return tile;
}

function drawTiles(shown: Shown[]) {
  const box = $("ai-usage");
  box.hidden = shown.length === 0;
  const nodes: Node[] = [];
  for (const [kind, label] of [["claude", "CLAUDE"], ["antigravity", "AG"]] as const) {
    const tiles = shown.filter((s) => s.kind === kind).map(tileOf);
    if (tiles.length) nodes.push(el("ai-group", label), ...tiles);
  }
  box.replaceChildren(...nodes);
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
  const week = span("popup-kv-val", "");
  week.append(tag("b", hot(s).trim(), `${s.usedPercent}%`));
  const rows = el("popup-kv");
  rows.append(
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

// Puts the popup right of the sidebar at the tile's height, inside the window.
function placePopup() {
  const tile = document.querySelector<HTMLElement>('.ai-tile[aria-expanded="true"]');
  if (!tile) return;
  const popup = $("account-popup");
  popup.style.left = `${$("sidebar").getBoundingClientRect().right + 8}px`;
  popup.style.top = `${Math.max(8, Math.min(tile.getBoundingClientRect().top, innerHeight - popup.offsetHeight - 8))}px`;
}

// Marks the tile of the open popup (the buttons are not drawn again for it).
function markOpen() {
  for (const tile of document.querySelectorAll<HTMLElement>(".ai-tile")) tile.setAttribute("aria-expanded", String(tile.dataset.key === openKey));
}

function drawPopup(shown: Shown[]) {
  const s = openKey === null ? undefined : shown.find((x) => x.key === openKey);
  // The account of an open popup left the answer: the popup goes with it.
  if (!s) openKey = null;
  markOpen();
  $("account-popup").hidden = !s;
  if (!s) return;
  $("account-popup").replaceChildren(...popupOf(s));
  placePopup();
}

// Draws the tiles and the open popup from the last answer and the usable state of Claude. The tiles are drawn again only when what they show changed.
export function drawUsage() {
  const shown = shownAll();
  const key = JSON.stringify([shown, loggedInEmail()]);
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
  refreshAiUsage();
  setInterval(refreshAiUsage, periodMs("aiUsage", AI_USAGE_MS));
}
