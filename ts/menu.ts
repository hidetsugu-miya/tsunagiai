import { composing, partMatcher, tag } from "./dom.js";

let menuEl: HTMLElement | null = null;
let menuAnchor: Element | null = null;
let menuOnOutside: (() => void) | null = null;
let menuOnClose: (() => void) | null = null;
let menuScrim: HTMLElement | null = null;

export function closeMenu() {
  const onClose = menuOnClose;
  menuEl?.remove();
  menuScrim?.remove();
  menuEl = null;
  menuScrim = null;
  menuOnOutside = null;
  menuOnClose = null;
  menuAnchor?.removeAttribute("aria-expanded");
  menuAnchor = null;
  onClose?.();
}

export function showMenu(anchor: Element, node: HTMLElement, onOutside?: () => void, point?: { x: number; y: number }, modal = false, onClose?: () => void) {
  closeMenu();
  menuEl = node;
  menuOnOutside = onOutside ?? null;
  menuOnClose = onClose ?? null;
  menuAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  if (modal) {
    menuScrim = tag("div", "menu-scrim");
    menuScrim.append(node);
    document.body.append(menuScrim);
    return;
  }
  document.body.append(node);
  const r = anchor.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(point?.x ?? r.left, innerWidth - node.offsetWidth - 8))}px`;
  const footer = document.getElementById("orca-footer");
  const footerRect = footer && !footer.hidden ? footer.getBoundingClientRect() : null;
  const bottomEdge = (footerRect && footerRect.height > 0 ? footerRect.top : innerHeight) - 8;
  const foot = anchor.closest("#todo-draft")?.querySelector(".draft-foot") ?? null;
  const limitBottom = foot ? Math.min(bottomEdge, foot.getBoundingClientRect().top - 4) : bottomEdge;
  const want = point?.y ?? r.bottom + 4;
  const above = r.top - 4 - 8;
  const below = limitBottom - want;
  const flip = !point && want + node.offsetHeight > limitBottom && (above >= node.offsetHeight || (foot !== null && above > below));
  const top = flip ? Math.max(8, r.top - node.offsetHeight - 4) : Math.max(8, Math.min(want, bottomEdge - node.offsetHeight));
  node.style.top = `${top}px`;
  // The top stays where it is when the menu grows later (the channel list), so the growth stops at the window's edge.
  const maxBottom = foot !== null && flip ? r.top - 4 : bottomEdge;
  node.style.maxHeight = `${Math.max(0, maxBottom - top)}px`;
}

export interface MenuItem {
  label: string;
  color: string;
  // A constant of icons.ts, never text from outside.
  icon?: string;
  current: boolean;
  depth?: number;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  tag?: string;
  tagColor?: string;
  sub?: string;
  pick: () => unknown;
}

export interface IconItem {
  label: string;
  // A constant of icons.ts, never text from outside.
  icon: string;
  pick: () => unknown;
}

export interface MenuOptions {
  header?: HTMLElement;
  icons?: IconItem[];
  search?: { label: string; empty: string };
  at?: { x: number; y: number };
}

export function openMenu(anchor: Element, items: MenuItem[], options: MenuOptions = {}) {
  const menu = tag("div", "menu");
  menu.setAttribute("role", "menu");
  const list = options.search ? tag("div", "menu-list") : menu;
  if (options.header) {
    list.append(options.header);
    if (options.icons || items.length > 0) {
      const line = tag("div", "menu-sep");
      line.setAttribute("role", "separator");
      list.append(line);
    }
  }
  if (options.icons) {
    const row = tag("div", "menu-icons");
    for (const item of options.icons) {
      const b = tag("button");
      b.setAttribute("role", "menuitem");
      b.setAttribute("aria-label", item.label);
      b.innerHTML = item.icon;
      b.onclick = () => {
        closeMenu();
        item.pick();
      };
      row.append(b);
    }
    list.append(row);
    if (items.length > 0) {
      const line = tag("div", "menu-sep");
      line.setAttribute("role", "separator");
      list.append(line);
    }
  }
  const rows = items.map((item) => {
    if (item.divider) {
      const line = tag("div", "menu-sep");
      line.setAttribute("role", "separator");
      list.append(line);
    }
    const b = tag("button");
    b.setAttribute("role", "menuitem");
    b.setAttribute("aria-current", String(item.current));
    if (item.danger) b.classList.add("danger");
    b.disabled = item.disabled === true;
    if (item.icon) b.innerHTML = item.icon;
    else {
      const dot = tag("span", "pdot");
      dot.style.background = item.color;
      b.append(dot);
    }
    if (item.depth) b.style.paddingLeft = `${10 + item.depth * 16}px`;
    if (item.sub) {
      b.classList.add("menu-two-line");
      const text = tag("span", "menu-text");
      text.append(tag("span", "menu-main", item.label), tag("span", "menu-sub", item.sub));
      b.append(text);
    } else b.append(item.label);
    if (item.tag) {
      const mark = tag("span", item.tagColor === undefined ? "tag" : "tag project-label", item.tag);
      if (item.tagColor !== undefined) mark.dataset.color = item.tagColor;
      b.append(mark);
    }
    b.onclick = () => {
      closeMenu();
      item.pick();
    };
    list.append(b);
    return { item, b };
  });
  if (!options.search) {
    showMenu(anchor, menu, undefined, options.at);
    menu.querySelector("button")!.focus();
    return;
  }
  const input = tag("input", "menu-search");
  input.type = "text";
  input.placeholder = "検索";
  input.setAttribute("aria-label", options.search.label);
  input.autocomplete = "off";
  input.spellcheck = false;
  const none = tag("div", "menu-empty", options.search.empty);
  none.hidden = true;
  list.append(none);
  menu.classList.add("menu-searchable");
  menu.append(input, list);
  let shown = rows;
  let at = 0;
  const mark = (scroll: boolean) => {
    for (const r of rows) delete r.b.dataset.cursor;
    const on = shown[at];
    if (!on) return;
    on.b.dataset.cursor = "true";
    if (scroll) on.b.scrollIntoView({ block: "nearest" });
  };
  input.oninput = () => {
    const re = partMatcher(input.value);
    for (const r of rows) r.b.hidden = re !== null && !re.test(r.item.label) && !(r.item.sub !== undefined && re.test(r.item.sub));
    shown = rows.filter((r) => !r.b.hidden);
    none.hidden = shown.length > 0;
    at = 0;
    mark(true);
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      at = Math.min(shown.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
      mark(true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      shown[at]?.b.click();
    }
  };
  showMenu(anchor, menu);
  // The width stays while the rows shrink, so that the menu does not jump under the pointer.
  menu.style.minWidth = `${menu.offsetWidth}px`;
  mark(false);
  input.focus();
}

export function initMenu() {
  document.addEventListener("pointerdown", (e) => {
    // `.project-picker`: the modal of the plus of the Orca screen (ts/orca-project-picker.ts), which is shown with `showMenu` and is not a `.menu`; a press on the dimmed screen around it (`.menu-scrim`) closes it. `.project-label-pop` is opened from inside `.project-picker` (A-56).
    if (!menuEl || (e.target as Element).closest(".menu, .project-picker, .project-label-pop")) return;
    const onOutside = menuOnOutside;
    closeMenu();
    onOutside?.();
  });
  // An Escape that cancels IME conversion is the field's, not the menu's; while `.project-label-pop` is open, Escape closes only the label popup first.
  document.addEventListener("keydown", (e) => e.key === "Escape" && !composing(e) && !document.querySelector(".project-label-pop") && closeMenu());
}
