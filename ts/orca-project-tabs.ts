// The upper row of the Orca screen's right side (A-57): one tab for each project that is open, the plus at its end that picks a project to open, and the close button of each tab.
// This module only draws and takes the user's operations; which projects are open, which is selected and what a pick or a close does are decided in `orca.ts`.
// A tab is drawn again only when what it shows changed, so the focus and the scroll of the strip stay while the list is read.
// The tabs of a group (A-58) are drawn together after the label of the group, in the color of the group; pressing the label folds them into it, and a press on it again (or the selection of a project of the group, `expandGroup`) opens them. Which groups are folded is held in memory only.
import type { OrcaStatus } from "./bindings/OrcaStatus";
import { tag } from "./dom.js";
import { CLOSE_SVG, PLUS_SVG } from "./icons.js";
import { statusIcon } from "./orca-status.js";
import type { GroupOf } from "./project-groups.js";

// A tab to draw: the project's key and place (null: this machine), its name, the status of its icon, and whether it is the project selected.
export interface ProjectTab {
  key: string;
  environment: string | null;
  name: string;
  status: OrcaStatus;
  selected: boolean;
  // The group of the project (A-58), or null.
  group: GroupOf | null;
}

export interface ProjectTabHandlers {
  // The tab was pressed.
  select: (tab: ProjectTab) => void;
  // The close button of the tab was pressed.
  close: (tab: ProjectTab) => void;
  // The plus was pressed.
  plus: (anchor: Element) => void;
}

let strip: HTMLElement;
let handlers: ProjectTabHandlers;
// What was drawn last, so that a drawing of the same tabs changes nothing.
let drawn = "";
// The groups that are folded, by name, and the tabs drawn last (a press on the label of a group draws them again).
const folded = new Set<string>();
let lastTabs: ProjectTab[] = [];

function tabNode(t: ProjectTab): HTMLElement {
  const wrap = tag("div", "orca-ptab");
  wrap.dataset.project = t.key;
  wrap.setAttribute("role", "presentation");
  const select = tag("button", "orca-ptab-btn");
  select.type = "button";
  select.setAttribute("role", "tab");
  select.setAttribute("aria-selected", String(t.selected));
  select.append(statusIcon(t.status), tag("span", "orca-ptab-title", t.name));
  if (t.environment !== null) select.title = t.environment;
  select.onclick = () => handlers.select(t);
  // The close button is beside the tab, not in it, so that pressing it never selects the tab.
  const close = tag("button", "icon-btn orca-ptab-close");
  close.type = "button";
  close.setAttribute("aria-label", `${t.name}を閉じる`);
  close.innerHTML = CLOSE_SVG;
  close.onclick = () => handlers.close(t);
  wrap.append(select, close);
  return wrap;
}

// Opens the group `name` when it is folded (the selection of a project of it does). It is drawn by the next `drawProjectTabs`.
export function expandGroup(name: string) {
  folded.delete(name);
}

// The label of a group: its name, and the number of its tabs while they are folded.
function pillNode(group: GroupOf, count: number) {
  const open = !folded.has(group.name);
  const pill = tag("button", "orca-ptab-pill");
  pill.type = "button";
  pill.setAttribute("aria-expanded", String(open));
  pill.append(tag("span", "orca-ptab-pill-name", group.name));
  if (!open) pill.append(tag("span", "orca-ptab-pill-count", String(count)));
  pill.onclick = () => {
    if (open) folded.add(group.name);
    else folded.delete(group.name);
    drawProjectTabs(lastTabs);
  };
  return pill;
}

// The tabs in the order the strip draws them: the tabs of a group together at the place of the first of them (A-57, A-58).
export function groupedOrder(tabs: ProjectTab[]): ProjectTab[] {
  const done = new Set<string>();
  return tabs.flatMap((t) => {
    if (t.group === null) return [t];
    if (done.has(t.group.name)) return [];
    done.add(t.group.name);
    return tabs.filter((m) => m.group?.name === t.group!.name);
  });
}

// The strip's children: a tab that is in no group as it is, and at the place of the first tab of a group the group's box with its label and all its tabs (none while it is folded).
function stripNodes(tabs: ProjectTab[]): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  const made = new Set<string>();
  for (const t of tabs) {
    if (t.group === null) {
      nodes.push(tabNode(t));
      continue;
    }
    if (made.has(t.group.name)) continue;
    made.add(t.group.name);
    const members = tabs.filter((m) => m.group?.name === t.group!.name);
    const box = tag("div", "orca-ptab-group");
    box.dataset.group = t.group.name;
    box.dataset.groupColor = t.group.color;
    box.setAttribute("role", "presentation");
    box.append(pillNode(t.group, members.length));
    if (!folded.has(t.group.name)) box.append(...members.map(tabNode));
    nodes.push(box);
  }
  return nodes;
}

// Draws the tabs, keeping the focus on the tab it was on.
export function drawProjectTabs(tabs: ProjectTab[]) {
  lastTabs = tabs;
  const next = JSON.stringify([tabs, [...folded]]);
  if (next === drawn) return;
  drawn = next;
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.project;
  const pilled = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab-pill")?.parentElement?.dataset.group;
  strip.replaceChildren(...stripNodes(tabs));
  if (focused) strip.querySelector<HTMLElement>(`[data-project="${CSS.escape(focused)}"] .orca-ptab-btn`)?.focus({ preventScroll: true });
  else if (pilled !== undefined) strip.querySelector<HTMLElement>(`[data-group="${CSS.escape(pilled)}"] .orca-ptab-pill`)?.focus({ preventScroll: true });
  strip.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// `bar` is the row, `tabs` the strip of tabs in it.
export function initProjectTabs(bar: HTMLElement, tabs: HTMLElement, on: ProjectTabHandlers) {
  strip = tabs;
  handlers = on;
  const plus = tag("button", "icon-btn orca-pplus");
  plus.type = "button";
  plus.setAttribute("aria-label", "プロジェクトを開く");
  plus.setAttribute("aria-haspopup", "menu");
  plus.innerHTML = PLUS_SVG;
  plus.onclick = () => handlers.plus(plus);
  bar.append(plus);
}
