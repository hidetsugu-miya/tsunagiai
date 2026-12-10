import { composing, tag } from "./dom.js";
import { CLOSE_SVG, DOWN_SVG, MORE_SVG, UP_SVG } from "./icons.js";
import { closeMenu, type MenuItem, openMenu } from "./menu.js";

export interface DetailModalNav {
  prev: (() => void) | null;
  next: (() => void) | null;
}

export interface DetailModalOptions {
  body: HTMLElement;
  context: string | Node | Node[];
  ariaLabel?: string;
  className?: string;
  actions?: HTMLElement[];
  nav?: DetailModalNav;
  more?: MenuItem[] | (() => MenuItem[]);
  dismissable?: boolean;
  closeDisabled?: boolean;
  resetScroll?: boolean;
  onClose: () => void;
}

interface ActiveModal {
  scrim: HTMLElement;
  dialog: HTMLElement;
  contextEl: HTMLElement;
  toolsEl: HTMLElement;
  actionsEl: HTMLElement;
  sepEl: HTMLElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  moreBtn: HTMLButtonElement;
  closeBtn: HTMLButtonElement;
  bodyEl: HTMLElement;
  options: DetailModalOptions;
  menuWasOpenOnEsc: boolean;
  menuWasOpenOnDown: boolean;
  downInsideDialog: boolean;
  onKeyCapture: (e: KeyboardEvent) => void;
  onKeyBubble: (e: KeyboardEvent) => void;
  onDocPointerDown: (e: PointerEvent) => void;
}

let active: ActiveModal | null = null;

function hasOpenOverlay() {
  return document.querySelector(".menu:not([hidden]), .pop:not([hidden]), .menu-scrim:not([hidden])") !== null;
}

function requestClose() {
  if (!active || active.options.closeDisabled) return;
  closeMenu();
  active.options.onClose();
}

function createModal(options: DetailModalOptions): ActiveModal {
  const scrim = tag("div", "detail-modal-scrim");
  const dialog = tag("div", "detail-modal");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const head = tag("header", "detail-modal-head");
  const contextEl = tag("div", "detail-modal-context");
  const toolsEl = tag("div", "detail-modal-tools");
  const actionsEl = tag("div", "detail-modal-actions");
  const sepEl = tag("span", "detail-modal-sep");
  sepEl.setAttribute("role", "separator");
  sepEl.setAttribute("aria-orientation", "vertical");

  const prevBtn = tag("button", "icon-btn detail-modal-prev");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "前へ");
  prevBtn.innerHTML = UP_SVG;
  prevBtn.onclick = () => active?.options.nav?.prev?.();

  const nextBtn = tag("button", "icon-btn detail-modal-next");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "次へ");
  nextBtn.innerHTML = DOWN_SVG;
  nextBtn.onclick = () => active?.options.nav?.next?.();

  const moreBtn = tag("button", "icon-btn detail-modal-more");
  moreBtn.type = "button";
  moreBtn.setAttribute("aria-label", "その他の操作");
  moreBtn.innerHTML = MORE_SVG;
  moreBtn.onclick = () => {
    const more = active?.options.more;
    if (!more) return;
    const items = typeof more === "function" ? more() : more;
    if (items.length > 0) openMenu(moreBtn, items);
  };

  const closeBtn = tag("button", "icon-btn detail-modal-close");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "閉じる");
  closeBtn.innerHTML = CLOSE_SVG;
  closeBtn.onclick = () => requestClose();

  head.append(contextEl, toolsEl);
  const bodyEl = tag("div", "detail-modal-body");
  dialog.append(head, bodyEl);
  scrim.append(dialog);

  const onKeyCapture = (e: KeyboardEvent) => {
    if (!active || e.key !== "Escape") return;
    active.menuWasOpenOnEsc = hasOpenOverlay();
  };
  const onKeyBubble = (e: KeyboardEvent) => {
    if (!active || e.key !== "Escape" || composing(e) || e.defaultPrevented) return;
    if (active.menuWasOpenOnEsc) {
      active.menuWasOpenOnEsc = false;
      return;
    }
    if (active.options.dismissable === false) return;
    e.preventDefault();
    requestClose();
  };
  const onDocPointerDown = (e: PointerEvent) => {
    if (!active) return;
    active.menuWasOpenOnDown = hasOpenOverlay();
    active.downInsideDialog = active.dialog.contains(e.target as Node);
  };

  scrim.addEventListener("click", (e) => {
    if (!active) return;
    const fromInside = active.downInsideDialog;
    const hadMenu = active.menuWasOpenOnDown;
    active.downInsideDialog = false;
    active.menuWasOpenOnDown = false;
    if (e.target !== scrim || fromInside || hadMenu) return;
    if (active.options.dismissable === false) return;
    requestClose();
  });

  document.addEventListener("keydown", onKeyCapture, true);
  document.addEventListener("keydown", onKeyBubble);
  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.body.append(scrim);

  return {
    scrim,
    dialog,
    contextEl,
    toolsEl,
    actionsEl,
    sepEl,
    prevBtn,
    nextBtn,
    moreBtn,
    closeBtn,
    bodyEl,
    options,
    menuWasOpenOnEsc: false,
    menuWasOpenOnDown: false,
    downInsideDialog: false,
    onKeyCapture,
    onKeyBubble,
    onDocPointerDown,
  };
}

function syncToolOrder(modal: ActiveModal, nodes: HTMLElement[]) {
  const { toolsEl } = modal;
  const same = toolsEl.childElementCount === nodes.length && nodes.every((n, i) => toolsEl.children[i] === n);
  if (!same) toolsEl.replaceChildren(...nodes);
}

export function openDetailModal(options: DetailModalOptions) {
  if (!active) active = createModal(options);
  else active.options = options;

  active.scrim.className = options.className ? `detail-modal-scrim ${options.className}` : "detail-modal-scrim";

  if (typeof options.context === "string") active.contextEl.textContent = options.context;
  else if (Array.isArray(options.context)) active.contextEl.replaceChildren(...options.context);
  else active.contextEl.replaceChildren(options.context);

  active.dialog.setAttribute("aria-label", options.ariaLabel ?? (active.contextEl.textContent?.trim() || "詳細"));

  const tools: HTMLElement[] = [];
  if (options.actions && options.actions.length > 0) {
    active.actionsEl.replaceChildren(...options.actions);
    tools.push(active.actionsEl, active.sepEl);
  }
  if (options.nav) {
    active.prevBtn.disabled = options.nav.prev === null;
    active.nextBtn.disabled = options.nav.next === null;
    tools.push(active.prevBtn, active.nextBtn);
  }
  const hasMore = typeof options.more === "function" || (Array.isArray(options.more) && options.more.length > 0);
  if (hasMore) tools.push(active.moreBtn);
  active.closeBtn.disabled = options.closeDisabled === true;
  tools.push(active.closeBtn);
  syncToolOrder(active, tools);

  if (active.bodyEl.childElementCount !== 1 || active.bodyEl.firstElementChild !== options.body) {
    active.bodyEl.replaceChildren(options.body);
    active.bodyEl.scrollTop = 0;
  } else if (options.resetScroll) {
    active.bodyEl.scrollTop = 0;
  }
}

export function setDetailModalCloseDisabled(disabled: boolean) {
  if (!active) return;
  active.options.closeDisabled = disabled;
  active.closeBtn.disabled = disabled;
}

export function closeDetailModal(ownerClass?: string) {
  if (!active) return;
  if (ownerClass && !active.scrim.classList.contains(ownerClass)) return;
  closeMenu();
  document.removeEventListener("keydown", active.onKeyCapture, true);
  document.removeEventListener("keydown", active.onKeyBubble);
  document.removeEventListener("pointerdown", active.onDocPointerDown, true);
  active.scrim.remove();
  active = null;
}

export function isDetailModalOpen() {
  return active !== null;
}
