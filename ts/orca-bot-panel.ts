// A-65: the panel at the right of the work pane while the home of a bot is open: the bot's home, its connectors, its chats, and its files (the file pane, in the bot's folder).
import type { OrcaBot } from "./bindings/OrcaBot";
import type { OrcaBotPanel } from "./bindings/OrcaBotPanel";
import { $, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { logError } from "./error-card.js";
import { formatDate } from "./format.js";
import { LOOK_AROUND_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { screenOn } from "./menu-state.js";
import { holdFilesOnly } from "./orca-files.js";

type PanelTab = "home" | "connectors" | "chats" | "files";

const TABS: [PanelTab, string][] = [
  ["home", "ホーム"],
  ["connectors", "コネクター"],
  ["chats", "チャット"],
  ["files", "ファイル"],
];
const READ_MS = 10000;
// How Orca names the project of a bot's folder workspace; the project that a press on the bot opened is remembered too, so this is only for the bot of a restored selection.
const FOLDER_PROJECT = "folder-workspace:";
const SCHEDULE_NAMES: Record<string, string> = { "every-4h": "4時間ごと", "every-2h": "2時間ごと", "twice-daily": "1日2回", mornings: "毎朝", night: "毎晩", week: "毎週" };
const ITEM_STATUS: Record<string, [string, string]> = {
  planned: ["予定", "off"],
  working: ["作業中", "ok"],
  waiting: ["待機中", "warn"],
  needs_you: ["確認待ち", "warn"],
  done: ["完了", "off"],
  canceled: ["取り消し", "off"],
};
const SERVICES: [string, string][] = [
  ["slack", "Slack"],
  ["google", "Google"],
  ["linear", "Linear"],
  ["github", "GitHub"],
];

let bots: OrcaBot[] = [];
const opened = new Map<string, string>();
let redraw: () => void = () => {};

let current: OrcaBot | null = null;
let panel: OrcaBotPanel | null = null;
let tab: PanelTab = "home";
let timer: number | null = null;
let readSeq = 0;
let readFailed = false;
let drawn = "";

const keyOf = (environment: string | null, id: string) => `${environment ?? ""}\0${id}`;

export function initBotPanel(on: () => void) {
  redraw = on;
}

// The list of bots is read again at a start and after a bot is made; the panel follows it, and a bot gone from it ends the panel.
export function setBots(next: OrcaBot[]) {
  bots = next;
  redraw();
}

export function rememberBotHome(bot: OrcaBot, projectKey: string) {
  opened.set(keyOf(bot.environment, projectKey), bot.id);
}

export function botOfProject(environment: string | null, projectKey: string): OrcaBot | null {
  const id = opened.get(keyOf(environment, projectKey));
  return bots.find((b) => b.environment === environment && b.folderWorkspaceId !== null && (b.id === id || `${FOLDER_PROJECT}${b.folderWorkspaceId}` === projectKey)) ?? null;
}

function status(text: string, kind: "ok" | "warn" | "off") {
  return tag("span", `status ${kind}`, text);
}

function row(...parts: HTMLElement[]) {
  const node = tag("div", "orca-bot-row");
  node.append(...parts);
  return node;
}

function section(title: string, ...rows: HTMLElement[]) {
  const node = tag("section", "orca-bot-section");
  node.append(tag("h4", "", title), ...rows);
  return node;
}

function scheduleRow(name: string, on: boolean, every: string, icon?: string) {
  const label = tag("span", "orca-bot-row-name");
  if (icon !== undefined) {
    const mark = tag("span", "orca-bot-row-icon");
    mark.innerHTML = icon;
    label.append(mark);
  }
  label.append(name);
  return row(label, tag("span", "orca-bot-row-note", SCHEDULE_NAMES[every] ?? every), on ? status("オン", "ok") : status("オフ", "off"));
}

function homeBody(read: OrcaBotPanel) {
  const items = read.items.length === 0 ? [tag("div", "orca-bot-empty", "項目はまだありません")] : read.items.map((item) => {
    const [label, kind] = ITEM_STATUS[item.status] ?? [item.status, "off"];
    return row(tag("span", "orca-bot-row-name", item.title), status(label, kind as "ok" | "warn" | "off"));
  });
  const automations = [...(read.tidyUp === null ? [] : [scheduleRow("メモリーを整理", read.tidyUp.on, read.tidyUp.every)]), scheduleRow("見回り", read.lookAround.on, read.lookAround.every, LOOK_AROUND_SVG)];
  return [section("項目", ...items), section("自動化", ...automations)];
}

function connectorsBody(read: OrcaBotPanel) {
  const signed = read.connectorStatus === null ? [] : [row(tag("span", "orca-bot-row-name", "サインイン"), read.connectorStatus === "signed-in" ? status("サインイン済み", "ok") : read.connectorStatus === "signed-out" ? status("未サインイン", "off") : status(read.connectorStatus, "off"))];
  const linked = new Map(read.connectors.map((c) => [c.source, c.linked]));
  return [section("コネクター", ...signed, ...SERVICES.map(([source, name]) => row(tag("span", "orca-bot-row-name", name), linked.get(source) === true ? status("連携済み", "ok") : status("未連携", "off"))))];
}

function chatsBody(read: OrcaBotPanel) {
  if (read.chats.length === 0) return [tag("div", "orca-bot-empty", "チャットはまだありません")];
  return read.chats.map((chat) => {
    const text = tag("span", "orca-bot-chat-text");
    text.append(tag("span", "orca-bot-row-name", chat.title), tag("span", "orca-bot-row-note", chat.preview));
    const node = row(text, tag("span", "orca-bot-row-note", chat.lastActiveAt === null ? "" : formatDate(chat.lastActiveAt)));
    if (chat.unread) node.dataset.unread = "true";
    return node;
  });
}

function drawHead(bot: OrcaBot, read: OrcaBotPanel | null) {
  const icon = bot.avatar !== null ? Object.assign(tag("img", "orca-bot-icon"), { src: bot.avatar, alt: "" }) : tag("span", "orca-bot-icon orca-bot-initial", [...bot.name][0] ?? "");
  const name = tag("div", "orca-bot-head-name", read?.name ?? bot.name);
  const text = tag("div", "orca-bot-head-text");
  text.append(name);
  if (bot.environment !== null) text.append(tag("div", "orca-bot-row-note", bot.environment));
  if (read?.lastSay != null) text.append(tag("div", "orca-bot-say", read.lastSay));
  $("orca-bot-head").replaceChildren(icon, text);
}

function drawTabs() {
  const strip = $("orca-bot-tabs");
  if (strip.children.length === 0) {
    for (const [id, label] of TABS) {
      const button = tag("button", "orca-bot-tab", label);
      button.type = "button";
      button.id = `orca-bot-tab-${id}`;
      button.setAttribute("role", "tab");
      button.onclick = () => {
        tab = id;
        drawPanel();
      };
      strip.append(button);
    }
  }
  for (const [id] of TABS) $(`orca-bot-tab-${id}`).setAttribute("aria-selected", String(tab === id));
}

function drawPanel() {
  if (current === null) return;
  const bot = current;
  drawTabs();
  $("orca-bot-files").hidden = tab !== "files";
  $("orca-bot-body").hidden = tab === "files";
  const key = JSON.stringify([bot.id, bot.name, bot.avatar, bot.environment, tab, panel]);
  if (key === drawn) return;
  drawn = key;
  drawHead(bot, panel);
  const body = tab === "home" ? (panel === null ? [] : homeBody(panel)) : tab === "connectors" ? (panel === null ? [] : connectorsBody(panel)) : tab === "chats" ? (panel === null ? [] : chatsBody(panel)) : [];
  $("orca-bot-body").replaceChildren(...body);
}

async function read() {
  const bot = current;
  if (bot === null) return;
  const mine = ++readSeq;
  try {
    const answer = await invoke("orca_bot_panel", { environment: bot.environment, botId: bot.id });
    if (mine !== readSeq || current?.id !== bot.id) return;
    readFailed = false;
    panel = answer;
    drawPanel();
  } catch (e) {
    // A read of the background: a failure is in the log only (A-28), once until it reads again.
    if (mine === readSeq && !readFailed) logError("orca-bots", e);
    if (mine === readSeq) readFailed = true;
  }
}

function begin(bot: OrcaBot) {
  const files = $("orca-files");
  const holder = $("orca-bot-files");
  // The panel takes the place of the file pane, and the file pane moves into it.
  if (files.parentElement !== null && files.parentElement !== holder) files.parentElement.insertBefore($("orca-bot-panel"), files);
  holder.append(files);
  holdFilesOnly(true);
  current = bot;
  panel = null;
  tab = "home";
  drawn = "";
  readFailed = false;
  void read();
  timer = window.setInterval(() => {
    if (screenOn("orca")) void read();
  }, periodMs("orcaClock", READ_MS));
}

function end() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  readSeq++;
  current = null;
  panel = null;
  const files = $("orca-files");
  if (files.parentElement === $("orca-bot-files")) $("orca-bot-panel").before(files);
  $("orca-bot-panel").hidden = true;
  holdFilesOnly(false);
}

// Called at every draw of the development screen with the bot whose home is open, or null; the reads of the panel run only while it is not null.
export function syncBotPanel(bot: OrcaBot | null) {
  if (bot === null) {
    if (current !== null) end();
    return;
  }
  if (current !== null && (current.id !== bot.id || current.environment !== bot.environment)) end();
  if (current === null) begin(bot);
  else current = bot;
  $("orca-bot-panel").hidden = false;
  // The rail's modes are the project's tools; a bot's folder has the file tree only.
  $("orca-rail").hidden = true;
  drawPanel();
}
