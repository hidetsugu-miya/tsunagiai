// The field has no placeholder (`.agents/rules/frontend.md`).
import { tag } from "./dom.js";
import { ARROW_UP_SVG } from "./icons.js";

export interface ComposerOptions {
  prefix: string;
  label: string;
  model?: boolean;
}

export function createComposer({ prefix, label, model = true }: ComposerOptions) {
  const input = tag("textarea", "chat-input");
  input.id = `${prefix}-input`;
  input.rows = 1;
  input.setAttribute("aria-label", label);
  input.autocomplete = "off";
  const send = tag("button", "icon-btn chat-send chat-send-icon");
  send.id = `${prefix}-send`;
  send.setAttribute("aria-label", "送信");
  send.insertAdjacentHTML("beforeend", ARROW_UP_SVG);
  const foot = tag("div", "composer-foot composer-end");
  if (model) {
    const slot = tag("div", "chat-model");
    slot.id = `${prefix}-model`;
    foot.append(slot);
  }
  foot.append(send);
  const frame = tag("div", "composer");
  frame.append(input, foot);
  const form = tag("form", "chat-form");
  form.id = `${prefix}-form`;
  form.append(frame);
  return form;
}
