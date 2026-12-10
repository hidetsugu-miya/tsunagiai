import type { ConversationKind } from "./bindings/ConversationKind";
import { tag } from "./dom.js";
import { HASH_SVG, LOCK_SVG } from "./icons.js";
import { decorateAvatar } from "./slack-view.js";

export interface ChannelIconInfo {
  kind?: ConversationKind | null;
  private?: boolean;
  name: string;
  iconUrl?: string | null;
  memberCount?: number | null;
}

export function channelIcon(info: ChannelIconInfo, target?: HTMLElement | string): HTMLElement {
  if (info.kind === "mpim") {
    const el = tag("span", "slack-dm-mpim", String(info.memberCount ?? 2));
    if (target instanceof HTMLElement) {
      target.replaceChildren(el);
      return target;
    }
    return el;
  }
  if (info.kind === "im") {
    const av = tag("span", "avatar slack-dm-av");
    decorateAvatar(av, info.name, info.iconUrl ?? null);
    if (target instanceof HTMLElement) {
      target.replaceChildren(av);
      return target;
    }
    return av;
  }
  const el = target instanceof HTMLElement ? target : tag("span", target ?? "");
  el.innerHTML = info.private ? LOCK_SVG : HASH_SVG;
  return el;
}

export function setChannelName(el: HTMLElement, name: string, self?: boolean) {
  el.replaceChildren(name, ...(self ? [tag("span", "slack-dm-self", "(自分)")] : []));
  return el;
}

export function daySeparator(label: string) {
  const sep = tag("div", "feed-day");
  sep.append(tag("span", "", label));
  return sep;
}

export function focusedKey() {
  return (document.activeElement as HTMLElement | null)?.dataset?.key;
}

export function restoreFocus(
  box: HTMLElement,
  focused: string | undefined,
  hidden = { buttonClass: "feed-watch", rowSelector: ".feed-item", keepClass: "feed-keep" },
) {
  const target = focused ? box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`) : null;
  if (!target) return;
  // A button beside a row is `visibility: hidden` until the pointer or the focus is in its row, and a hidden element takes no focus: show it until it loses the focus.
  const item = target.classList.contains(hidden.buttonClass) ? target.closest(hidden.rowSelector) : null;
  if (item) {
    item.classList.add(hidden.keepClass);
    target.addEventListener("blur", () => item.classList.remove(hidden.keepClass), { once: true });
  }
  target.focus({ preventScroll: true });
}
