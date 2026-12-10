import { $, tag } from "./dom.js";
import { closeHint } from "./hint.js";

export function createTabController<T extends string>({
  tabs,
  initial,
  tablistId,
  scrollId,
  orientation,
  tabId,
  panelId,
  onSelect,
}: {
  tabs: readonly T[];
  initial: T;
  tablistId: string;
  scrollId: string;
  orientation: "vertical" | "horizontal";
  tabId: (tab: T) => string;
  panelId: (tab: T) => string;
  onSelect: (tab: T) => void;
}) {
  let active = initial;
  const select = (name: T) => {
    active = name;
    for (const t of tabs) {
      const button = $(tabId(t));
      button.setAttribute("aria-selected", String(t === name));
      button.tabIndex = t === name ? 0 : -1;
      $(panelId(t)).hidden = t !== name;
    }
    closeHint();
    $(scrollId).scrollTop = 0;
    onSelect(name);
  };
  const bind = () => {
    for (const t of tabs) $(tabId(t)).onclick = () => select(t);
    const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
    const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    $(tablistId).onkeydown = (e) => {
      let next: T;
      if (e.key === nextKey || e.key === prevKey) {
        const step = e.key === nextKey ? 1 : -1;
        next = tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]!;
      } else if (e.key === "Home") {
        next = tabs[0]!;
      } else if (e.key === "End") {
        next = tabs[tabs.length - 1]!;
      } else {
        return;
      }
      e.preventDefault();
      select(next);
      $(tabId(next)).focus();
    };
  };
  return { current: () => active, select, bind };
}

export function switchButton({
  checked,
  label,
  disabled = false,
  onClick,
}: {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}): HTMLButtonElement {
  const button = tag("button", "switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", String(checked));
  button.setAttribute("aria-label", label);
  button.disabled = disabled;
  button.onclick = onClick;
  return button;
}
