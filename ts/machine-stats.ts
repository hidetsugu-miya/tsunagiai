// The load of the machines and the AI weekly usage per PC in the footer (A-48, #1700): at the left (`#footer-stats`), CPU, memory, and Claude / Antigravity weekly usage of this Mac and each saved environment; pressed, opens the pane "リソース" from the right with all of them including reset times.
// Rust reads Orca (`machine_resources` every 5 seconds) and per-PC `ai-usage.json` (`ai_usage_all` every 60 seconds); this module only reads those commands and draws, as text. A read does not start while the window is hidden or while the one before it is not back, and the machines drawn are always the last answer, so a saved environment that left the list is not drawn or read again.
import type { AiUsage } from "./bindings/AiUsage";
import type { AiUsageEntry } from "./bindings/AiUsageEntry";
import type { MachineAiUsage } from "./bindings/MachineAiUsage";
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
let aiUsages: MachineAiUsage[] | null = null;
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

function usageFor(environment: string | null): AiUsage | null {
  return aiUsages?.find((u) => u.environment === environment)?.usage ?? null;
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

function aiGroup(dotClass: string, label: string, entry: AiUsageEntry | null) {
  const group = span("stat-group", "");
  group.append(tag("i", `dot-ai ${dotClass}`), stat(label, entry ? entry.usedPercent : null));
  return group;
}

function machineChip(m: MachineResources) {
  const chip = span("stat-machine", "");
  const ok = m.error === null;
  const usage = usageFor(m.environment);
  chip.append(
    tag("b", "stat-name", m.name),
    stat("CPU", ok ? m.cpuPercent : null),
    stat("メモリ", ok ? m.memoryPercent : null),
    aiGroup("dot-claude", "Claude", activeEntry(usage?.claudeAccounts[0])),
    aiGroup("dot-ag", "AG", activeEntry(usage?.antigravity)),
  );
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

// A line of the pane: the key, the number, and under them the small text (the load and the cores, the bytes) when there is one.
function row(label: string, value: number | null, sub = "") {
  const node = el("res-row");
  node.append(span("res-key", label), num(value));
  if (sub) node.append(span("res-sub", sub));
  return node;
}

const gb = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(1));

function aiRow(dotClass: string, label: string, entry: AiUsageEntry | null) {
  const node = el("res-row");
  const key = span("res-key", "");
  key.append(tag("i", `dot-ai ${dotClass}`), label);
  const val = span("res-val", "");
  val.append(num(entry ? entry.usedPercent : null));
  if (entry) val.append(span("stat-limit", ` ・ ${formatReset(entry.resetsAt)}`));
  node.append(key, val);
  return node;
}

function machineSection(m: MachineResources) {
  const section = tag("section", "res-machine");
  section.append(tag("h3", "", m.name));
  const ok = m.error === null;
  const load = ok && m.loadAverage !== null && m.cores !== null ? `${m.loadAverage.toFixed(2)} / ${m.cores} コア` : "";
  const bytes = ok && m.usedBytes !== null && m.totalBytes !== null ? `${gb(m.usedBytes)} / ${gb(m.totalBytes)} GB` : "";
  const usage = usageFor(m.environment);
  section.append(
    row("CPU", ok ? m.cpuPercent : null, load),
    row("メモリ", ok ? m.memoryPercent : null, bytes),
    aiRow("dot-claude", "Claude（週次）", activeEntry(usage?.claudeAccounts[0])),
    aiRow("dot-ag", "Antigravity（週次）", activeEntry(usage?.antigravity)),
  );
  return section;
}

function drawPane() {
  if (!isOpen()) return;
  $("resource-pane-list").replaceChildren(...(resources ?? []).map(machineSection));
}

const draw = () => {
  drawFooter();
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

// Reads the per-PC AI weekly usage snapshots; a failure leaves what was drawn.
export async function refreshAiUsage() {
  if (document.hidden || readingAi) return;
  readingAi = true;
  try {
    aiUsages = (await invoke("ai_usage_all")).machines;
    draw();
  } catch {
    // Nothing to draw again.
  } finally {
    readingAi = false;
  }
}

function setExpanded(open: boolean) {
  $("footer-stats").setAttribute("aria-expanded", String(open));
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
  $("resource-pane-close").onclick = close;
  // A press outside the pane (the footer's own button excepted, which toggles it) closes it.
  document.addEventListener("mousedown", (e) => {
    const target = e.target as Element;
    if (isOpen() && !$("resource-pane").contains(target) && !$("footer-stats").contains(target)) close();
  });
  readResources();
  refreshAiUsage();
  setInterval(readResources, periodMs("machineResources", RESOURCES_MS));
  setInterval(refreshAiUsage, periodMs("aiUsage", AI_USAGE_MS));
}
