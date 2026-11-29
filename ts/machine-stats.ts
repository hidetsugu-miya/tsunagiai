// The load of the machines and the AI weekly usage in the footer (A-48): at the left (`#footer-stats`), CPU and memory of this Mac and each saved environment; before the bell (`#footer-ai`), Claude's and Antigravity's weekly usage and reset times; pressed, either opens the pane "リソース" from the right with all of them.
// Rust reads Orca (`machine_resources` every 5 seconds) and `~/.local/share/tsunagiai/ai-usage.json` (`ai_usage` every 60 seconds); this module only reads those commands and draws, as text. A read does not start while the window is hidden or while the one before it is not back, and the machines drawn are always the last answer, so a saved environment that left the list is not drawn or read again.
import type { AiUsage } from "./bindings/AiUsage";
import type { AiUsageEntry } from "./bindings/AiUsageEntry";
import type { MachineResources } from "./bindings/MachineResources";
import { $, el, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { closeOtherPanes, registerPane } from "./footer.js";
import { invoke } from "./ipc.js";

const RESOURCES_MS = 5_000;
const AI_USAGE_MS = 60_000;
// A number at or over this is drawn in orange.
const HOT = 80;
const NONE = "—";

// The last answers; null until the first one is back.
let resources: MachineResources[] | null = null;
let readingResources = false;
let aiUsage: AiUsage | null = null;
let readingAi = false;

const isOpen = () => !$("resource-pane").hidden;

const pad2 = (n: number) => String(n).padStart(2, "0");

// Local `MM/DD HH:MM` from Unix seconds.
function formatReset(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Active (unexpired) AI usage entry, or null when missing or expired.
function activeEntry(entry: AiUsageEntry | null | undefined): AiUsageEntry | null {
  return entry != null && entry.resetsAt * 1000 > Date.now() ? entry : null;
}

const num = (value: number | null) => {
  const node = tag("b", "stat-num", value === null ? NONE : `${value}%`);
  node.classList.toggle("hot", value !== null && value >= HOT);
  return node;
};

const stat = (label: string, value: number | null) => {
  const node = span("stat", "");
  node.append(`${label} `, num(value));
  return node;
};

function machineChip(m: MachineResources) {
  const chip = span("stat-machine", "");
  const ok = m.error === null;
  chip.append(tag("b", "stat-name", m.name), stat("CPU", ok ? m.cpuPercent : null), stat("メモリ", ok ? m.memoryPercent : null));
  return chip;
}

function drawFooter() {
  const button = $("footer-stats");
  if (!resources || resources.length === 0) {
    button.hidden = true;
    button.replaceChildren();
    return;
  }
  button.hidden = false;
  // A separator stands between two machines.
  button.replaceChildren(...resources.flatMap((m, i): Node[] => (i === 0 ? [machineChip(m)] : [tag("i", "stat-sep"), machineChip(m)])));
}

function aiGroup(dotClass: string, label: string, entry: AiUsageEntry | null) {
  const group = span("stat-group", "");
  group.append(tag("i", `dot-ai ${dotClass}`), stat(label, entry ? entry.usedPercent : null), span("stat-limit", entry ? formatReset(entry.resetsAt) : NONE));
  return group;
}

function drawAiFooter() {
  const button = $("footer-ai");
  if (aiUsage === null) {
    button.hidden = true;
    button.replaceChildren();
    return;
  }
  const claude = activeEntry(aiUsage.claude);
  const ag = activeEntry(aiUsage.antigravity);
  button.hidden = false;
  button.replaceChildren(aiGroup("dot-claude", "Claude", claude), tag("i", "stat-sep"), aiGroup("dot-ag", "AG", ag));
}

// A line of the pane: the key, the number, and under them the small text (the load and the cores, the bytes, the reset) when there is one.
function row(label: string, value: number | null, sub = "") {
  const node = el("res-row");
  node.append(span("res-key", label), num(value));
  if (sub) node.append(span("res-sub", sub));
  return node;
}

const gb = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(1));

function aiRow(label: string, entry: AiUsageEntry | null) {
  const sub = entry ? `リセット ${formatReset(entry.resetsAt)}（残り ${Math.max(0, 100 - entry.usedPercent)}%）` : "";
  return row(label, entry ? entry.usedPercent : null, sub);
}

function aiSection() {
  const section = tag("section", "res-machine res-ai");
  section.append(tag("h3", "", "AI 使用量（週次）"), aiRow("Claude", activeEntry(aiUsage?.claude)), aiRow("Antigravity", activeEntry(aiUsage?.antigravity)));
  return section;
}

function machineSection(m: MachineResources) {
  const section = tag("section", "res-machine");
  section.append(tag("h3", "", m.name));
  const ok = m.error === null;
  const load = ok && m.loadAverage !== null && m.cores !== null ? `${m.loadAverage.toFixed(2)} / ${m.cores} コア` : "";
  const bytes = ok && m.usedBytes !== null && m.totalBytes !== null ? `${gb(m.usedBytes)} / ${gb(m.totalBytes)} GB` : "";
  section.append(row("CPU", ok ? m.cpuPercent : null, load), row("メモリ", ok ? m.memoryPercent : null, bytes));
  return section;
}

function drawPane() {
  if (!isOpen()) return;
  $("resource-pane-list").replaceChildren(aiSection(), ...(resources ?? []).map(machineSection));
}

const draw = () => {
  drawFooter();
  drawAiFooter();
  drawPane();
};

// A read that fails leaves what was read (Rust answers every machine, with its error, so a rejection is the call itself failing).
async function readResources() {
  if (document.hidden || readingResources) return;
  readingResources = true;
  try {
    resources = await invoke("machine_resources");
    draw();
  } catch {
    // Nothing to draw again.
  } finally {
    readingResources = false;
  }
}

// Reads the AI weekly usage snapshot; a failure leaves what was drawn.
export async function refreshAiUsage() {
  if (document.hidden || readingAi) return;
  readingAi = true;
  try {
    aiUsage = await invoke("ai_usage");
    draw();
  } catch {
    // Nothing to draw again.
  } finally {
    readingAi = false;
  }
}

function setExpanded(open: boolean) {
  const value = String(open);
  $("footer-stats").setAttribute("aria-expanded", value);
  $("footer-ai").setAttribute("aria-expanded", value);
}

function close() {
  $("resource-pane").hidden = true;
  setExpanded(false);
}

function toggle() {
  if (isOpen()) return close();
  closeOtherPanes("resources");
  $("resource-pane").hidden = false;
  setExpanded(true);
  drawPane();
  readResources();
  refreshAiUsage();
}

export function initMachineStats() {
  registerPane("resources", close);
  $("footer-stats").onclick = toggle;
  $("footer-ai").onclick = toggle;
  $("resource-pane-close").onclick = close;
  // A press outside the pane (the footer's own buttons excepted, which toggle it) closes it.
  document.addEventListener("mousedown", (e) => {
    const target = e.target as Element;
    if (isOpen() && !$("resource-pane").contains(target) && !$("footer-stats").contains(target) && !$("footer-ai").contains(target)) close();
  });
  readResources();
  refreshAiUsage();
  setInterval(readResources, periodMs("machineResources", RESOURCES_MS));
  setInterval(refreshAiUsage, periodMs("aiUsage", AI_USAGE_MS));
}
