// A-65: the menu of a bot, the same items as Orca's own: the right click of its row and the dots of its panel.
import type { OrcaBot } from "./bindings/OrcaBot";
import { composing, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { confirmDeleteBot } from "./hint.js";
import { CHECK_SVG, CLOSE_SVG, COPY_PATH_SVG, EDIT_SVG, PAUSE_SVG, PLAY_SVG, SETTINGS_SVG, TRASH_SVG } from "./icons.js";
import { invoke, type OrcaBotUpdates } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";
import { copyText } from "./view.js";

export const NAME_MAX = 40;

// What the screen that holds the bot gives the menu: whether it is paused, the absolute path of its folder (null when the list of Orca does not hold it), and what each item does there.
export interface BotMenuHost {
  paused: boolean;
  path: string | null;
  settings: () => void;
  changed: () => void;
  remove: () => void;
}

async function update(bot: OrcaBot, updates: OrcaBotUpdates, host: BotMenuHost) {
  try {
    await invoke("orca_bot_update", { environment: bot.environment, botId: bot.id, updates });
  } catch (e) {
    showFailure("bot:screen", e);
    return;
  }
  host.changed();
}

async function markRead(bot: OrcaBot, host: BotMenuHost) {
  try {
    await invoke("orca_bot_mark_read", { environment: bot.environment, botId: bot.id });
  } catch (e) {
    showFailure("bot:screen", e);
    return;
  }
  host.changed();
}

let closeRename: (() => void) | null = null;

function openRename(opener: Element, bot: OrcaBot, save: (name: string) => void) {
  if (closeRename !== null) return;
  const scrim = tag("div", "orca-bot-scrim");
  scrim.id = "orca-bot-rename-modal";
  scrim.setAttribute("role", "dialog");
  scrim.setAttribute("aria-modal", "true");
  scrim.setAttribute("aria-label", "名前を変更");
  const box = tag("div", "orca-bot-box");
  const head = tag("header", "orca-bot-head");
  const close = tag("button", "icon-btn");
  close.id = "orca-bot-rename-close";
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  head.append(tag("h3", "", "名前を変更"), close);
  const input = tag("input", "orca-bot-input");
  input.id = "orca-bot-rename-input";
  input.type = "text";
  input.maxLength = NAME_MAX;
  input.autocomplete = "off";
  input.value = bot.name;
  input.setAttribute("aria-label", "名前");
  const ok = tag("button", "text-btn primary", "変更");
  ok.id = "orca-bot-rename-ok";
  ok.type = "button";
  const actions = tag("div", "orca-bot-actions");
  actions.append(ok);
  const form = tag("div", "orca-bot-form");
  form.append(input, actions);
  box.append(head, form);
  scrim.append(box);

  const sync = () => {
    const next = input.value.trim();
    ok.disabled = next === "" || next === bot.name;
  };
  const end = () => {
    document.removeEventListener("keydown", onKey, true);
    scrim.remove();
    closeRename = null;
    if (opener.isConnected) (opener as HTMLElement).focus({ preventScroll: true });
  };
  const submit = () => {
    if (ok.disabled) return;
    const next = input.value.trim();
    end();
    save(next);
  };
  function onKey(e: KeyboardEvent) {
    if (composing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      end();
    } else if (e.key === "Enter" && document.activeElement === input) {
      e.preventDefault();
      submit();
    } else if (e.key === "Tab") {
      const stops = [...scrim.querySelectorAll<HTMLElement>("input, button")].filter((n) => !(n as HTMLButtonElement).disabled);
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      if (!scrim.contains(at) || (e.shiftKey && at === first) || (!e.shiftKey && at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
  }
  close.onclick = end;
  ok.onclick = submit;
  input.oninput = sync;
  // A press that starts inside the box and ends on the backdrop (a selection of text) does not close it.
  let pressedOnScrim = false;
  scrim.addEventListener("mousedown", (e) => {
    pressedOnScrim = e.target === scrim;
  });
  scrim.addEventListener("click", (e) => {
    if (e.target === scrim && pressedOnScrim) end();
  });
  document.addEventListener("keydown", onKey, true);
  closeRename = end;
  sync();
  document.body.append(scrim);
  input.focus();
  input.select();
}

const item = (label: string, icon: string, pick: () => unknown, more: Partial<MenuItem> = {}): MenuItem => ({ label, color: "", icon, current: false, pick, ...more });

export function openBotMenu(anchor: Element, bot: OrcaBot, host: BotMenuHost, at?: { x: number; y: number }) {
  const path = host.path;
  openMenu(
    anchor,
    [
      item("名前を変更", EDIT_SVG, () => openRename(anchor, bot, (name) => void update(bot, { name }, host))),
      item("ボットの設定…", SETTINGS_SVG, host.settings),
      host.paused ? item("ボットを再開", PLAY_SVG, () => void update(bot, { paused: false }, host)) : item("ボットを一時停止", PAUSE_SVG, () => void update(bot, { paused: true }, host)),
      // The copy is made straight from the click: nothing is awaited before it (`copyText`).
      item("パスのコピー", COPY_PATH_SVG, () => path !== null && void copyText(path, "パスをコピーしました"), { divider: true, disabled: path === null }),
      item("既読マークを付ける", CHECK_SVG, () => void markRead(bot, host)),
      item("ボットを削除", TRASH_SVG, () => confirmDeleteBot(anchor, bot.name, host.remove), { divider: true, danger: true }),
    ],
    at === undefined ? {} : { at },
  );
}
