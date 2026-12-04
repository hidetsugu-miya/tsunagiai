// The upper row of the Orca screen's right side (A-57): one tab for each project that is open, the plus at its end that picks a project to open, and the close button of each tab.
// This module only draws and takes the user's operations; which projects are open, which is selected and what a pick or a close does are decided in `orca.ts`.
// A tab is drawn again only when what it shows changed, so the focus and the scroll of the strip stay while the list is read.
import type { OrcaStatus } from "./bindings/OrcaStatus";
import { tag } from "./dom.js";
import { CLOSE_SVG, PLUS_SVG } from "./icons.js";
import { statusIcon } from "./orca-status.js";

// A tab to draw: the project's key and place (null: this machine), its name, the status of its icon, and whether it is the project selected.
export interface ProjectTab {
  key: string;
  environment: string | null;
  name: string;
  status: OrcaStatus;
  selected: boolean;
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

// Draws the tabs, keeping the focus on the tab it was on.
export function drawProjectTabs(tabs: ProjectTab[]) {
  const next = JSON.stringify(tabs);
  if (next === drawn) return;
  drawn = next;
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".orca-ptab")?.dataset.project;
  strip.replaceChildren(...tabs.map(tabNode));
  if (focused) strip.querySelector<HTMLElement>(`[data-project="${CSS.escape(focused)}"] .orca-ptab-btn`)?.focus({ preventScroll: true });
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
