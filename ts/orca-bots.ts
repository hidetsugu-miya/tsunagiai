// A-64: the Orca bots that the app made, in the left list of the development screen, and the modal that makes one.
import type { OrcaBot } from "./bindings/OrcaBot";
import type { OrcaBotChat } from "./bindings/OrcaBotChat";
import { $, composing, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { CHEVRON_SVG, CLOSE_SVG, COMMENT_SVG, HOME_SVG, MONITOR_SVG, SERVER_PC_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { screenOn, whileOn } from "./menu-state.js";
import { openBotChat as showBotChat } from "./orca.js";
import { NAME_MAX } from "./orca-bot-menu.js";
import { onBotOpen, onBotsStale, openBotMenuOf, rememberBotHome, setBots, showSettingsOnOpen } from "./orca-bot-panel.js";
import { onScreenChanged } from "./screen-bridge.js";

const DATA_URL = "data:image/png;base64,";
const PURPOSE_MAX = 500;
const PROMPT_MAX = 300;

// Bot-only palette (6 hues distinct from the 6 project group colors in `project-groups.ts`).
export const BOT_COLORS = ["rose", "amber", "lime", "cyan", "fuchsia", "slate"] as const;
export type BotColor = (typeof BOT_COLORS)[number];

let loadSeq = 0;
// `orca_bot_create` is never run twice, so a second modal cannot start one while the first is still making its bot.
let creating = false;
let closeOpenModal: (() => void) | null = null;
// A press while the one before is on its way opens no second tab.
let opening = false;
// The row that was pressed last is marked, with the chat it opened (null for the Home Chat); a bot has the same id on no other place, so the id and the environment tell it.
let pressedBot: { id: string; environment: string | null; chatId: string | null } | null = null;
let currentBots: OrcaBot[] = [];
const botColors = new Map<string, BotColor>();
const foldedBots = new Set<string>();

const botKeyOf = (bot: Pick<OrcaBot, "id" | "environment">) => `${bot.environment ?? ""}\0${bot.id}`;

export const botColorOf = (bot: Pick<OrcaBot, "id" | "environment">): BotColor => botColors.get(botKeyOf(bot)) ?? BOT_COLORS[0];

export const listedBots = (): readonly OrcaBot[] => currentBots;

const isPressed = (bot: OrcaBot) => pressedBot?.id === bot.id && pressedBot.environment === bot.environment;
const isChatPressed = (bot: OrcaBot, chatId: string | null) => isPressed(bot) && pressedBot?.chatId === chatId;

function markPressed() {
  const pressed = pressedBot;
  const onRow = (row: HTMLElement, id: string | undefined) => pressed !== null && pressed.id === id && pressed.environment === (row.dataset.environment ?? null);
  for (const row of document.querySelectorAll<HTMLElement>("#orca-bot-list .orca-bot")) {
    row.setAttribute("aria-pressed", String(onRow(row, row.dataset.botId)));
  }
  for (const row of document.querySelectorAll<HTMLElement>("#orca-bot-list .orca-bot-child")) {
    row.setAttribute("aria-pressed", String(onRow(row, row.dataset.ofBot) && pressed?.chatId === (row.dataset.chatId || null)));
  }
}

// A-66: the Home Chat of the bot (`chatId` null), or one of its chats, as a tab of the work pane.
export async function openBotChat(bot: OrcaBot, chatId: string | null, title?: string, settings = false) {
  if (opening) return;
  opening = true;
  try {
    const opened = await invoke("orca_bot_open", { environment: bot.environment, botId: bot.id });
    pressedBot = { id: bot.id, environment: bot.environment, chatId };
    markPressed();
    rememberBotHome(bot, opened.path);
    showSettingsOnOpen(settings ? bot : null);
    showBotChat(opened, bot, chatId, title);
  } catch (e) {
    showFailure("bot:screen", e);
  } finally {
    opening = false;
  }
}

function botIcon(bot: OrcaBot) {
  if (bot.avatar !== null) {
    const icon = tag("img", "orca-bot-icon");
    icon.src = bot.avatar;
    icon.alt = "";
    return icon;
  }
  const initial = tag("span", "orca-bot-icon orca-bot-initial", [...bot.name][0] ?? "");
  initial.setAttribute("aria-hidden", "true");
  return initial;
}

// A-66: Orca's row of a bot: the avatar with its place badge, the name and BOT badge, and under the name the last words of its Home Chat.
function botRow(bot: OrcaBot) {
  const row = tag("button", "orca-bot");
  row.type = "button";
  row.setAttribute("aria-pressed", String(isPressed(bot)));
  row.onclick = () => void openBotChat(bot, null);
  row.oncontextmenu = (e) => {
    e.preventDefault();
    openBotMenuOf(row, bot, { x: e.clientX, y: e.clientY });
  };
  row.dataset.botId = bot.id;
  row.title = bot.environment === null ? bot.name : `${bot.name}（${bot.environment}）`;
  if (bot.environment !== null) row.dataset.environment = bot.environment;
  const avatarWrap = tag("span", "orca-bot-avatar-wrap");
  const place = tag("span", "orca-bot-place");
  place.setAttribute("aria-hidden", "true");
  place.innerHTML = bot.environment === null ? MONITOR_SVG : SERVER_PC_SVG;
  avatarWrap.append(botIcon(bot), place);
  const first = tag("span", "orca-bot-line1", "");
  first.append(tag("span", "orca-bot-name", bot.name), tag("span", "orca-bot-badge", "BOT"));
  const second = tag("span", "orca-bot-line2", "");
  second.append(tag("span", "orca-bot-last", bot.lastSay ?? ""));
  const text = tag("span", "orca-bot-text", "");
  text.append(first, second);
  row.append(avatarWrap, text);
  return row;
}

function foldBotButton(bot: OrcaBot, folded: boolean) {
  const key = botKeyOf(bot);
  const btn = tag("button", "orca-bot-fold");
  btn.type = "button";
  btn.dataset.foldBot = key;
  btn.setAttribute("aria-expanded", String(!folded));
  btn.setAttribute("aria-label", folded ? `${bot.name} を開く` : `${bot.name} を折りたたむ`);
  btn.innerHTML = CHEVRON_SVG;
  btn.onclick = () => {
    if (!foldedBots.delete(key)) foldedBots.add(key);
    drawBots(currentBots);
    [...$("orca-bot-list").querySelectorAll<HTMLElement>(".orca-bot-fold")].find((el) => el.dataset.foldBot === key)?.focus({ preventScroll: true });
  };
  return btn;
}

// The Home Chat and a chat of the bot, each pressed to open its tab (`chat` is null for the Home Chat, whose row is there before the first chat is).
function childRow(bot: OrcaBot, chat: OrcaBotChat | null, home: OrcaBotChat | null) {
  const row = tag("button", "orca-bot-child");
  row.type = "button";
  row.setAttribute("aria-pressed", String(isChatPressed(bot, chat?.chatId ?? null)));
  row.dataset.ofBot = bot.id;
  row.dataset.chatId = chat?.chatId ?? "";
  if (bot.environment !== null) row.dataset.environment = bot.environment;
  const icon = tag("span", "orca-bot-child-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = chat === null ? HOME_SVG : COMMENT_SVG;
  const title = chat === null ? "Home Chat" : chat.title === "" ? "チャット" : chat.title;
  row.append(icon, tag("span", "orca-bot-child-name", title));
  const age = (chat ?? home)?.age ?? null;
  if (age !== null) row.append(tag("span", "orca-bot-child-age", age));
  row.onclick = () => void openBotChat(bot, chat?.chatId ?? null, chat === null ? undefined : title);
  return row;
}

function botGroup(bot: OrcaBot) {
  const home = bot.chats.find((chat) => chat.home) ?? null;
  const folded = foldedBots.has(botKeyOf(bot));
  const group = tag("div", folded ? "orca-bot-group folded" : "orca-bot-group");
  group.dataset.botColor = botColorOf(bot);
  const headRow = tag("div", "orca-bot-head-row");
  headRow.append(foldBotButton(bot, folded), botRow(bot));
  group.append(headRow, ...(folded ? [] : [childRow(bot, null, home), ...bot.chats.filter((chat) => !chat.home).map((chat) => childRow(bot, chat, home))]));
  return group;
}

function drawBots(bots: OrcaBot[]) {
  currentBots = bots;
  botColors.clear();
  bots.forEach((b, i) => {
    botColors.set(botKeyOf(b), BOT_COLORS[i % BOT_COLORS.length]);
  });
  $("orca-bot-list").replaceChildren(...bots.map(botGroup));
  setBots(bots);
}

// A read of the background: a failure is in the log only (A-28).
async function loadBots() {
  const seq = ++loadSeq;
  try {
    const bots = await invoke("orca_bots_list");
    if (seq === loadSeq) drawBots(bots);
  } catch (e) {
    if (seq === loadSeq) logError("bot:screen", e);
  }
}

function field(label: string, input: HTMLInputElement | HTMLTextAreaElement) {
  const wrap = tag("label", "orca-bot-field");
  wrap.append(tag("span", "", label), input);
  return wrap;
}

function textInput(id: string, max: number) {
  const input = tag("input", "orca-bot-input");
  input.id = id;
  input.type = "text";
  input.maxLength = max;
  input.autocomplete = "off";
  return input;
}

function openBotModal(opener: HTMLElement) {
  if (closeOpenModal !== null) return;
  let alive = true;
  let working = false;
  let image: string | null = null;

  const scrim = tag("div", "orca-bot-scrim");
  scrim.id = "orca-bot-modal";
  scrim.setAttribute("role", "dialog");
  scrim.setAttribute("aria-modal", "true");
  scrim.setAttribute("aria-label", "ボットを作る");
  const box = tag("div", "orca-bot-box");
  const head = tag("header", "orca-bot-head");
  const close = tag("button", "icon-btn");
  close.id = "orca-bot-close";
  close.type = "button";
  close.setAttribute("aria-label", "閉じる");
  close.innerHTML = CLOSE_SVG;
  head.append(tag("h3", "", "ボットを作る"), close);

  const name = textInput("orca-bot-name", NAME_MAX);
  const purpose = textInput("orca-bot-purpose", PURPOSE_MAX);
  const preview = tag("div", "orca-bot-preview");
  preview.id = "orca-bot-preview";
  const prompt = tag("textarea", "orca-bot-input");
  prompt.id = "orca-bot-prompt";
  prompt.maxLength = PROMPT_MAX;
  prompt.rows = 2;
  const make = tag("button", "text-btn");
  make.id = "orca-bot-make";
  make.type = "button";
  const create = tag("button", "text-btn primary", "作成");
  create.id = "orca-bot-create";
  create.type = "button";
  const actions = tag("div", "orca-bot-actions");
  actions.append(make, create);
  const form = tag("div", "orca-bot-form");
  form.append(field("名前", name), field("役割", purpose), preview, field("画像", prompt), actions);
  box.append(head, form);
  scrim.append(box);

  function sync() {
    make.replaceChildren();
    if (working) make.append(tag("span", "spin"));
    make.append(working ? "画像を作っています" : "画像を作る");
    make.setAttribute("aria-busy", String(working));
    make.disabled = working || prompt.value.trim() === "";
    create.disabled = working || creating || name.value.trim() === "";
  }
  function drawPreview() {
    if (image === null) {
      preview.replaceChildren();
      return;
    }
    const shown = tag("img", "orca-bot-preview-img");
    shown.src = DATA_URL + image;
    shown.alt = "";
    preview.replaceChildren(shown);
  }

  function end() {
    if (!alive) return;
    alive = false;
    document.removeEventListener("keydown", onKey, true);
    scrim.remove();
    closeOpenModal = null;
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape" && !composing(e)) {
      e.preventDefault();
      e.stopPropagation();
      end();
      return;
    }
    if (e.key !== "Tab") return;
    const stops = [...scrim.querySelectorAll<HTMLElement>("input, textarea, button")].filter((n) => !(n as HTMLButtonElement).disabled);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const at = document.activeElement;
    if (!scrim.contains(at) || (e.shiftKey && at === first) || (!e.shiftKey && at === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }

  make.onclick = async () => {
    const text = prompt.value.trim();
    if (working || text === "") return;
    working = true;
    sync();
    try {
      const png = await invoke("orca_bot_image", { prompt: text });
      // An image that arrives after the modal was closed is dropped.
      if (!alive) return;
      image = png;
      drawPreview();
    } catch (e) {
      if (alive) showFailure("bot:screen", e);
      else logError("bot:screen", e);
    } finally {
      if (alive) {
        working = false;
        sync();
      }
    }
  };

  create.onclick = async () => {
    const botName = name.value.trim();
    if (working || creating || botName === "") return;
    const png = image;
    creating = true;
    working = true;
    sync();
    let bot: OrcaBot;
    try {
      bot = await invoke("orca_bot_create", { name: botName, purpose: purpose.value.trim() });
    } catch (e) {
      showFailure("bot:screen", e);
      creating = false;
      if (alive) {
        working = false;
        sync();
      }
      return;
    }
    // The bot exists now, so a failure of its image never makes the bot again.
    try {
      if (png !== null) await invoke("orca_bot_avatar_upload", { botId: bot.id, png });
    } catch (e) {
      showFailure("bot:screen", e);
    }
    creating = false;
    await loadBots();
    end();
  };

  close.onclick = end;
  // A press that starts inside the box and ends on the backdrop (a selection of text) does not close it.
  let pressedOnScrim = false;
  scrim.addEventListener("mousedown", (e) => {
    pressedOnScrim = e.target === scrim;
  });
  scrim.addEventListener("click", (e) => {
    if (e.target === scrim && pressedOnScrim) end();
  });
  name.oninput = sync;
  prompt.oninput = sync;
  document.addEventListener("keydown", onKey, true);
  closeOpenModal = end;
  sync();
  document.body.append(scrim);
  name.focus();
}

export function openBotCreateModal(opener: HTMLElement) {
  openBotModal(opener);
}

export function initOrcaBots() {
  onBotsStale(() => void loadBots());
  onBotOpen((bot, settings) => void openBotChat(bot, null, undefined, settings));
  // A bot made through tsunagiai-mcp: a screen that is off reads the list when it is turned on.
  onScreenChanged("bots", () => {
    if (screenOn("orca")) void loadBots();
  });
  // The list is read when the development screen is turned on, and again after a bot is made; a screen turned off clears it.
  whileOn(
    "orca",
    () => void loadBots(),
    () => {
      loadSeq++;
      closeOpenModal?.();
      drawBots([]);
    },
  );
}
