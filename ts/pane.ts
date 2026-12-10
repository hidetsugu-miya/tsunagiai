import { $, composing, tag } from "./dom.js";
import { closeHint } from "./hint.js";
import { CLOSE_SVG } from "./icons.js";

const BEHIND = "#orca-list, #content, #orca-footer";

export interface ModalOptions {
  scrim?: HTMLElement;
  scrimClass?: string;
  content?: Node;
  inert?: boolean;
  restoreFocus?: Element | (() => void) | null;
  onClose?: () => void;
}

export interface ModalHandle {
  scrim: HTMLElement;
  close: () => void;
}

export function openModal(options: ModalOptions): ModalHandle {
  const ownsScrim = options.scrim === undefined;
  const scrim = options.scrim ?? tag("div", options.scrimClass ? `scrim ${options.scrimClass}` : "scrim");
  if (ownsScrim && options.content !== undefined) scrim.append(options.content);
  const behind = options.inert === false ? [] : [...document.querySelectorAll<HTMLElement>(BEHIND)];
  const opener = options.restoreFocus === undefined ? (document.activeElement as HTMLElement | null) : options.restoreFocus;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    scrim.removeEventListener("pointerdown", onPointerDown);
    if (ownsScrim) scrim.remove();
    else scrim.hidden = true;
    for (const el of behind) el.inert = false;
    options.onClose?.();
    if (typeof opener === "function") opener();
    else if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };

  // On the dimmed part the default is cancelled, so the press does not move focus off the opener to the body.
  const onPointerDown = (e: PointerEvent) => {
    if (e.target !== scrim) return;
    e.preventDefault();
    close();
  };

  // Before a terminal or field sees the key: Esc is the modal's, except while cancelling an IME conversion.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || composing(e)) return;
    if (options.inert === false && e.target instanceof Node && !scrim.contains(e.target) && e.target !== document.body && e.target !== document.documentElement) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };

  for (const el of behind) el.inert = true;
  scrim.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("keydown", onKey, true);
  if (ownsScrim) document.body.append(scrim);
  else scrim.hidden = false;
  return { scrim, close };
}

export interface ConfirmButton<T> {
  label: string;
  className: string;
  value: T;
  focus?: boolean;
}

export interface ConfirmModalOptions<T> {
  ariaLabel: string;
  title: string;
  body: Node[];
  buttons: ConfirmButton<T>[];
  cancelValue: T;
  onCancelHandle?: (cancel: () => void) => void;
  onClose?: () => void;
}

export function openConfirmModal<T>(options: ConfirmModalOptions<T>): Promise<T> {
  return new Promise((resolve) => {
    const backdrop = tag("div", "preview-reply-modal");
    const pop = tag("div", "pop pop-confirm preview-reply-dialog");
    pop.setAttribute("role", "alertdialog");
    pop.setAttribute("aria-modal", "true");
    pop.setAttribute("aria-label", options.ariaLabel);

    let done = false;
    const finish = (value: T) => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey, true);
      backdrop.remove();
      options.onClose?.();
      resolve(value);
    };
    const cancel = () => finish(options.cancelValue);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || composing(e)) return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };

    const actions = tag("div", "popup-actions");
    let focused: HTMLButtonElement | null = null;
    for (const b of options.buttons) {
      const btn = tag("button", b.className, b.label);
      btn.type = "button";
      btn.onclick = () => finish(b.value);
      actions.append(btn);
      if (b.focus) focused = btn;
    }

    pop.append(tag("h3", "", options.title), ...options.body, actions);
    backdrop.append(pop);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) cancel();
    };
    options.onCancelHandle?.(cancel);
    document.addEventListener("keydown", onKey, true);
    document.body.append(backdrop);
    focused?.focus();
  });
}

let pane: ModalHandle | null = null;

export function closePane() {
  pane?.close();
}

export function openPane(title: string, ...body: Node[]) {
  closePane();
  closeHint();
  const opener = document.activeElement as HTMLElement | null;
  const close = tag("button", "icon-btn");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  close.setAttribute("aria-label", "閉じる");
  close.onclick = closePane;
  const head = tag("div", "pane-head");
  head.append(tag("h2", "", title), close);
  const node = tag("div", "pane");
  node.setAttribute("role", "dialog");
  node.setAttribute("aria-modal", "true");
  node.setAttribute("aria-label", title);
  node.tabIndex = -1;
  node.append(head, ...body);
  pane = openModal({
    content: node,
    restoreFocus: () => (opener?.isConnected ? opener : $("slack-token-input"))?.focus(),
    onClose: () => {
      pane = null;
    },
  });
  node.focus();
}
