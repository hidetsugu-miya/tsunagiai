// The load of the machines in the development screen's bottom dock (A-48, #1700, #1811): inside `#orca-dock > #orca-resources`, CPU and memory of this Mac and each saved environment; pressed, opens the pane "リソース" from the right with them and their details.
// Rust reads Orca (`machine_resources` every 5 seconds); this module only reads `machine_resources` and draws, as text. A read by the period does not start while the window is hidden, while neither the development screen nor the pane is on screen, or while the one before it is not back; one starts at once when the development screen comes on screen, and the machines drawn are always the last answer, so a saved environment that left the list is not drawn or read again.
import { onOrcaShown, orcaShown, syncOrcaDock } from "./ai-usage-tiles.js";
import type { MachineResources } from "./bindings/MachineResources";
import { $, el, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { ACTIVITY_SVG, MONITOR_SVG, SERVER_PC_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

const RESOURCES_MS = 5_000;
// A number at or over this is drawn in orange.
const HOT = 80;
const NONE = "—";

// The last answers; null until the first one is back.
let resources: MachineResources[] | null = null;
let readingResources = false;

const isOpen = () => !$("resource-pane").hidden;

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

function machineRow(m: MachineResources, index: number) {
  const button = tag("button", "res-row");
  button.type = "button";
  button.setAttribute("aria-expanded", String(isOpen()));
  button.setAttribute("aria-controls", "resource-pane");
  const icon = span("res-icon", "");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = index === 0 ? MONITOR_SVG : SERVER_PC_SVG;
  const ok = m.error === null;
  button.append(icon, span("res-name", m.name), stat("CPU", ok ? m.cpuPercent : null), stat("メモリ", ok ? m.memoryPercent : null));
  button.onclick = toggle;
  return button;
}

let dockKey = "";

function dockKeyOf(list: MachineResources[] | null): string {
  if (!list || list.length === 0) return "";
  return JSON.stringify(list.map((m) => [m.name, m.error === null, m.cpuPercent, m.memoryPercent]));
}

function drawDock() {
  const key = dockKeyOf(resources);
  if (key === dockKey) return;
  dockKey = key;
  const box = $("orca-resources");
  if (!resources || resources.length === 0) {
    box.hidden = true;
    box.replaceChildren();
    syncOrcaDock();
    return;
  }
  box.hidden = false;
  const head = tag("h2", "orca-dock-head");
  head.innerHTML = ACTIVITY_SVG;
  head.append("リソース");
  box.replaceChildren(head, ...resources.map(machineRow));
  syncOrcaDock();
}

// A line of the pane: the key, the number, and under them the small text (the load and the cores, the bytes) when there is one.
function row(label: string, value: number | null, sub = "") {
  const node = el("res-row");
  node.append(span("res-key", label), num(value));
  if (sub) node.append(span("res-sub", sub));
  return node;
}

const gb = (bytes: number) => Number((bytes / 1024 ** 3).toFixed(1));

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
  $("resource-pane-list").replaceChildren(...(resources ?? []).map(machineSection));
}

const draw = () => {
  drawDock();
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

function setExpanded(open: boolean) {
  for (const button of $("orca-resources").querySelectorAll<HTMLElement>("button.res-row")) {
    button.setAttribute("aria-expanded", String(open));
  }
}

function close() {
  $("resource-pane").hidden = true;
  setExpanded(false);
}

function toggle() {
  if (isOpen()) return close();
  $("resource-pane").hidden = false;
  setExpanded(true);
  drawPane();
  readResources();
}

export function initMachineStats() {
  $("resource-pane-close").onclick = close;
  // A press outside the pane (the dock's own rows excepted, which toggle it) closes it.
  document.addEventListener("mousedown", (e) => {
    const target = e.target as Element;
    if (isOpen() && !$("resource-pane").contains(target) && !$("orca-resources").contains(target)) close();
  });
  onOrcaShown(readResources);
  setInterval(() => {
    // The pane can stay open on another screen; it is drawn from the same answer.
    if (orcaShown() || isOpen()) readResources();
  }, periodMs("machineResources", RESOURCES_MS));
}
