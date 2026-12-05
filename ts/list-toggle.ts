import { tag } from "./dom.js";
import { SIDEBAR_SVG } from "./icons.js";

export function listToggle(label: string, onclick: () => void): HTMLButtonElement {
  const button = tag("button", "icon-btn list-toggle");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.innerHTML = SIDEBAR_SVG;
  button.onclick = onclick;
  return button;
}

export function drawListToggle(button: HTMLElement, open: boolean) {
  button.setAttribute("aria-expanded", String(open));
}
