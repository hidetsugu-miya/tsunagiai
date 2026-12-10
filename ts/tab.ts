import { tag } from "./dom.js";
import { CLOSE_SVG } from "./icons.js";

export interface TabClasses {
  wrap: string;
  button: string;
  title?: string;
  close: string;
}

export interface TabOptions {
  classes: TabClasses;
  title: string;
  selected: boolean;
  onSelect: () => void;
  onClose?: ((button: HTMLButtonElement) => void) | null;
  closeDisabled?: boolean;
  icon?: Node;
  content?: Node[];
}

export interface TabParts {
  wrap: HTMLDivElement;
  select: HTMLButtonElement;
  close: HTMLButtonElement | null;
}

// The close button is beside the tab, not in it, so that pressing it never selects the tab.
export function closableTab(options: TabOptions): TabParts {
  const { classes, title, selected, onSelect, onClose, closeDisabled = false, icon, content } = options;
  const wrap = tag("div", classes.wrap);
  wrap.setAttribute("role", "presentation");
  const select = tag("button", classes.button);
  select.type = "button";
  select.setAttribute("role", "tab");
  select.setAttribute("aria-selected", String(selected));
  if (content !== undefined) select.append(...content);
  else {
    if (icon !== undefined) select.append(icon);
    if (classes.title !== undefined) select.append(tag("span", classes.title, title));
  }
  select.onclick = onSelect;
  let close: HTMLButtonElement | null = null;
  if (onClose != null) {
    close = tag("button", `icon-btn ${classes.close}`);
    close.type = "button";
    close.setAttribute("aria-label", `${title}を閉じる`);
    close.innerHTML = CLOSE_SVG;
    close.disabled = closeDisabled;
    const closeBtn = close;
    close.onclick = () => onClose(closeBtn);
    wrap.append(select, close);
  } else {
    wrap.append(select);
  }
  return { wrap, select, close };
}
