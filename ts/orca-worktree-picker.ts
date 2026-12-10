import { tag } from "./dom.js";
import { CHECK_SVG } from "./icons.js";
import { closeMenu, showMenu } from "./menu.js";

export const EMPTY_WORKTREES_TEXT = "該当する worktree がありません";

export interface DestPopup {
  pop: HTMLDivElement;
  filter: HTMLInputElement;
  list: HTMLDivElement;
  show(anchor: Element): void;
}

export function createDestPopup(label: string, filterLabel: string): DestPopup {
  const pop = tag("div", "menu orca-dest-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", label);
  const filter = tag("input");
  filter.setAttribute("aria-label", filterLabel);
  filter.placeholder = filterLabel;
  filter.autocomplete = "off";
  const list = tag("div", "orca-dest-list");
  pop.append(filter, list);
  return {
    pop,
    filter,
    list,
    show(anchor: Element) {
      showMenu(anchor, pop);
      filter.focus();
    },
  };
}

export interface WorktreeRowItem {
  path: string;
  name: string;
  branch: string;
  gitOnly?: boolean;
  search?: string;
}

export interface WorktreeRowOptions {
  current?: string | null;
  pickCurrent?: boolean;
  pick: () => void;
}

const samePath = (a: string, b: string | null | undefined) => b != null && b !== "" && a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

export function worktreeRow(item: WorktreeRowItem, options: WorktreeRowOptions): HTMLButtonElement {
  const current = samePath(item.path, options.current);
  const b = tag("button", "orca-branch-row");
  b.type = "button";
  b.dataset.kind = "worktree";
  b.dataset.name = item.name;
  b.dataset.path = item.path;
  b.dataset.search = item.search ?? `${item.name} ${item.branch}`;
  b.setAttribute("aria-current", String(current));
  const tail = tag("span", "orca-wt-tail");
  if (item.branch !== "") tail.append(tag("span", "orca-wt-branch", item.branch));
  if (item.gitOnly) tail.append(tag("span", "chip orca-wt-git", "git"));
  if (current) {
    const mark = tag("span", "orca-branch-mark");
    mark.innerHTML = CHECK_SVG;
    tail.append(mark);
  }
  b.append(tag("span", "", item.name), tail);
  b.onclick = () => {
    closeMenu();
    if (!current || options.pickCurrent) options.pick();
  };
  return b;
}
