import { composing, tag } from "./dom.js";
import { invoke } from "./ipc.js";
import { closeMenu, showMenu } from "./menu.js";
import { showFailure } from "./error-card.js";

// What the field starts with: its text before the extension is selected, so that typing replaces the name and keeps the extension.
const START_NAME = "memo.md";
const PREFIX = ".orca/scratchpad/";

export function openScratchpad(anchor: Element, place: { path: string; environment: string | null }, opened: (file: string) => void) {
  const pop = tag("div", "menu orca-scratch-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "スクラッチパッド");
  const input = tag("input");
  input.type = "text";
  input.value = START_NAME;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "ファイル名");
  const field = tag("div", "orca-scratch-field");
  field.append(tag("span", "orca-scratch-prefix", PREFIX), input);
  const cancel = tag("button", "text-btn", "やめる");
  cancel.type = "button";
  const make = tag("button", "text-btn primary", "作って開く");
  make.type = "button";
  const actions = tag("div", "orca-scratch-actions");
  actions.append(cancel, make);
  pop.append(field, actions);

  let busy = false;
  const submit = async () => {
    const name = input.value.trim();
    if (busy || name === "") return;
    busy = true;
    make.disabled = true;
    try {
      const file = (await invoke("orca_scratchpad_create", { path: place.path, name, environment: place.environment })).relative;
      if (pop.isConnected) closeMenu();
      opened(file);
    } catch (e) {
      showFailure("orca-scratchpad", e);
      busy = false;
      make.disabled = false;
    }
  };
  cancel.onclick = () => closeMenu();
  make.onclick = () => void submit();
  input.onkeydown = (e) => {
    if (composing(e) || e.key !== "Enter") return;
    e.preventDefault();
    void submit();
  };

  showMenu(anchor, pop);
  input.focus();
  input.setSelectionRange(0, Math.max(0, input.value.lastIndexOf(".")));
}
