// A-65: the panel at the right of the work pane while the home of a bot is open: the bot's home, its connectors, its chats, and its files (the file pane, in the bot's folder).
import type { OrcaBot } from "./bindings/OrcaBot";
import type { OrcaBotPanel } from "./bindings/OrcaBotPanel";
import { $, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { logError, showFailure } from "./error-card.js";
import { formatDate } from "./format.js";
import { confirmDeleteBot } from "./hint.js";
import { COMMENT_SVG, FOLDER_SVG, HOME_SVG, LOOK_AROUND_SVG, MORE_SVG, PLUG_SVG } from "./icons.js";
import { invoke, type OrcaBotUpdates } from "./ipc.js";
import { screenOn } from "./menu-state.js";
import { type BotMenuHost, openBotMenu } from "./orca-bot-menu.js";
import { holdFilesOnly } from "./orca-files.js";
import { folderWorktree } from "./orca-folder.js";
import { switchButton } from "./settings-ui.js";

type PanelTab = "home" | "connectors" | "chats" | "files";

const TABS: [PanelTab, string, string][] = [
  ["home", "ホーム", HOME_SVG],
  ["connectors", "コネクター", PLUG_SVG],
  ["chats", "チャット", COMMENT_SVG],
  ["files", "ファイル", FOLDER_SVG],
];
const READ_MS = 10000;
// Orca gives every bot's home the repoId of its project group (`folderWorkspaceRepoId(projectGroupId)`, src/shared/folder-workspaces/folder-workspace-worktree.ts:18-20 and :95 of Orca), shared by all bots, so a project says nothing of which bot it is.
// Orca finds a bot by its home: the workspace id `folder:{folderWorkspaceId}` (`botByHome`, src/main/bots/bot-workspace-place.ts:86-88 and :138-141), whose folder is `{botsRoot}/{bot.folder}` (src/main/bots/bot-home.ts:119-124; `bot.folder` is a name, never a path, src/shared/bots/bot-record-schemas.ts:159).
// The tabs of this app carry the folder path but not the workspace id, so the path stands for it.
const FOLDER_PROJECT = "folder-workspace:";
// `botsRoot` is `~/.orca/bots`, or `{userData}/bots` for a data folder that is not a real setup (src/main/bots/bot-home.ts:89-94).
const BOTS_DIR = "/bots/";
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

// What the panel asks of the screen that holds it: a redraw, a file of the bot's folder in the editor, the end of the bot's home, the projects of a place for the bound project, and the absolute path of a bot's folder.
interface BotPanelHost {
  redraw: () => void;
  pathOf: (bot: OrcaBot) => string | null;
  openFile: (bot: OrcaBot, relative: string) => void;
  closeHome: (bot: OrcaBot, others: OrcaBot[]) => void;
  projects: (environment: string | null) => { key: string; name: string }[];
}

let bots: OrcaBot[] = [];
const opened = new Map<string, string>();
let host: BotPanelHost = { redraw: () => {}, pathOf: () => null, openFile: () => {}, closeHome: () => {}, projects: () => [] };
let reloadBots: () => void = () => {};
let openBot: (bot: OrcaBot, settings: boolean) => void = () => {};
// The bot whose settings the next start of its panel shows: the menu of a row that is not the open bot's asks for them.
let settingsOnOpen: string | null = null;

let current: OrcaBot | null = null;
let panel: OrcaBotPanel | null = null;
let tab: PanelTab = "home";
let timer: number | null = null;
let readSeq = 0;
let readFailed = false;
let drawn = "";
let drawnHead = "";
let settings = false;
let deleting = false;

const keyOf = (environment: string | null, id: string) => `${environment ?? ""}\0${id}`;

export function initBotPanel(on: BotPanelHost) {
  host = on;
}

// The list of bots is read again after a bot is deleted.
export function onBotsStale(reload: () => void) {
  reloadBots = reload;
}

// The press of a bot's row, which the list of bots holds: the menu opens the bot with it.
export function onBotOpen(open: (bot: OrcaBot, settings: boolean) => void) {
  openBot = open;
}

export function showSettingsOnOpen(bot: OrcaBot | null) {
  settingsOnOpen = bot === null ? null : keyOf(bot.environment, bot.id);
}

// The list of bots is read again at a start and after a bot is made; the panel follows it, and a bot gone from it ends the panel.
export function setBots(next: OrcaBot[]) {
  bots = next;
  host.redraw();
}

// The worktree that a press on the bot opened: the path of its home, which is also the path of the tabs of its terminal.
export function rememberBotHome(bot: OrcaBot, path: string) {
  opened.set(keyOf(bot.environment, path), bot.id);
}

// `path` is the worktree of a tab: the folder of the bot's home (`~/.orca/bots/{folder}`), or `folder:{id}` for a file of the file pane of the panel.
// A folder named like a bot's under another `bots` folder (`~/work/bots/reviewer`) is a checkout, so the shape of the path alone does not make a home: it is under `.orca/bots` (the `botsRoot` of a real data folder), or the project of the worktree is a folder workspace group (`userData/bots` of the other data folders, bot-home.ts:89-94).
export function isBotHome(bot: OrcaBot, path: string, project: string): boolean {
  if (bot.folderWorkspaceId !== null && path === folderWorktree(bot.folderWorkspaceId)) return true;
  if (bot.folder === null) return false;
  const home = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const root = home.slice(0, home.length - bot.folder.length);
  if (!home.endsWith(`${BOTS_DIR}${bot.folder}`)) return false;
  return root.endsWith(`/.orca${BOTS_DIR}`) || project.startsWith(FOLDER_PROJECT);
}

// `project` is the project key of the tab's worktree. The home that a press opened is known by its path, whatever the path looks like.
export function botOfHome(environment: string | null, path: string, project: string): OrcaBot | null {
  const id = opened.get(keyOf(environment, path));
  return bots.find((b) => b.environment === environment && b.folderWorkspaceId !== null && (b.id === id || isBotHome(b, path, project))) ?? null;
}

// Identifies a bot for an upper-row tab, including bots whose `folderWorkspaceId` is not yet populated.
export function botTabOfHome(environment: string | null, path: string, project: string): OrcaBot | null {
  const id = opened.get(keyOf(environment, path));
  return bots.find((b) => b.environment === environment && (b.id === id || isBotHome(b, path, project))) ?? null;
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
  if (title !== "") node.append(tag("h4", "", title));
  node.append(...rows);
  return node;
}

function rowLabel(name: string, icon?: string) {
  const label = tag("span", "orca-bot-row-name");
  if (icon !== undefined) {
    const mark = tag("span", "orca-bot-row-icon");
    mark.innerHTML = icon;
    label.append(mark);
  }
  label.append(name);
  return label;
}

function scheduleRow(name: string, on: boolean, every: string, icon?: string) {
  return row(rowLabel(name, icon), tag("span", "orca-bot-row-note", SCHEDULE_NAMES[every] ?? every), on ? status("オン", "ok") : status("オフ", "off"));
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

const PERMISSIONS: [string, string][] = [
  ["", "チャットと同じ"],
  ["ask", "毎回確認"],
  ["accept-edits", "編集を許可"],
  ["auto", "自動"],
  ["full-access", "フルアクセス"],
];
const STALE_DAYS: [string, string][] = [
  ["3", "3日"],
  ["5", "5日"],
  ["7", "7日"],
  ["14", "14日"],
  ["never", "しない"],
];
const LOOK_AROUND_CHOICES: [string, string][] = ["every-4h", "every-2h", "twice-daily", "mornings"].map((every) => [every, SCHEDULE_NAMES[every]]);
const TIDY_UP_CHOICES: [string, string][] = ["night", "week"].map((every) => [every, SCHEDULE_NAMES[every]]);
const AGENT_NAMES: Record<string, string> = { claude: "Claude Code", antigravity: "Antigravity" };
// A project of a bot's folder, or of an SSH host, is no project to bind a bot to.
const NOT_BINDABLE = [FOLDER_PROJECT, "ssh:"];

async function change(updates: OrcaBotUpdates) {
  const bot = current;
  if (bot === null) return;
  try {
    await invoke("orca_bot_update", { environment: bot.environment, botId: bot.id, updates });
  } catch (e) {
    showFailure("bot:screen", e);
    // The control shows the choice that Orca did not take: it is drawn again from what was read.
    drawn = "";
    drawnHead = "";
    drawPanel();
    return;
  }
  // The list of 「ボット」 holds `paused` and the name too.
  reloadBots();
  if (current?.id === bot.id) await read();
}

const isCurrent = (bot: OrcaBot) => current?.id === bot.id && current.environment === bot.environment;

function showSettings(bot: OrcaBot) {
  if (!isCurrent(bot)) {
    openBot(bot, true);
    return;
  }
  settings = true;
  drawPanel();
}

// The menu of a bot, from the right click of its row (`at`) or from the dots of its panel.
export function openBotMenuOf(anchor: Element, bot: OrcaBot, at?: { x: number; y: number }) {
  const host_: BotMenuHost = {
    // The panel's own read is newer than the list's, when it is the open bot's.
    paused: (isCurrent(bot) ? panel?.paused : undefined) ?? bot.paused,
    path: host.pathOf(bot),
    settings: () => showSettings(bot),
    changed: () => {
      reloadBots();
      if (isCurrent(bot)) void read();
    },
    remove: () => void remove(bot),
  };
  openBotMenu(anchor, bot, host_, at);
}

async function remove(bot: OrcaBot) {
  if (deleting) return;
  deleting = true;
  try {
    await invoke("orca_bot_delete", { environment: bot.environment, botId: bot.id, deleteFolder: false });
  } catch (e) {
    showFailure("bot:screen", e);
    deleting = false;
    return;
  }
  deleting = false;
  host.closeHome(bot, bots.filter((b) => b.id !== bot.id || b.environment !== bot.environment));
  reloadBots();
}

function settingsCrumb(bot: OrcaBot, read: OrcaBotPanel | null) {
  const back = tag("button", "orca-bot-crumb-back", `‹ ${read?.name ?? bot.name}`);
  back.id = "orca-bot-settings-back";
  back.type = "button";
  back.onclick = () => {
    settings = false;
    drawPanel();
  };
  const node = tag("div", "orca-bot-crumb");
  node.append(back, " / ", tag("b", "", "設定"));
  return node;
}

function withCurrent(options: [string, string][], value: string): [string, string][] {
  return options.some(([v]) => v === value) ? options : [...options, [value, value]];
}

function selectNode(id: string, label: string, options: [string, string][], value: string, pick: (value: string) => void) {
  const node = tag("select", "orca-bot-select");
  node.id = id;
  node.setAttribute("aria-label", label);
  for (const [v, text] of withCurrent(options, value)) {
    const option = tag("option", "", text);
    option.value = v;
    node.append(option);
  }
  node.value = value;
  node.onchange = () => pick(node.value);
  return node;
}

function switchNode(id: string, label: string, checked: boolean, toggle: (on: boolean) => void) {
  const node = switchButton({ checked, label, onClick: () => toggle(!checked) });
  node.id = id;
  return node;
}

const selectRow = (id: string, label: string, options: [string, string][], value: string, pick: (value: string) => void) => row(rowLabel(label), selectNode(id, label, options, value, pick));

const switchRow = (id: string, label: string, checked: boolean, toggle: (on: boolean) => void) => row(rowLabel(label), switchNode(id, label, checked, toggle));

const noteRow = (label: string, note: string) => row(rowLabel(label), tag("span", "orca-bot-row-note", note));

function scheduleSetting(prefix: string, label: string, choices: [string, string][], setting: { on: boolean; every: string }, key: "lookAround" | "tidyUp", icon?: string) {
  return row(
    rowLabel(label, icon),
    selectNode(`orca-bot-set-${prefix}-every`, `${label}の間隔`, choices, setting.every, (every) => void change({ [key]: { every } })),
    switchNode(`orca-bot-set-${prefix}-on`, label, setting.on, (on) => void change({ [key]: { on } })),
  );
}

function settingsBody(bot: OrcaBot, read: OrcaBotPanel) {
  const agents: [string, string][] = read.agents.map((agent) => [agent, AGENT_NAMES[agent] ?? agent]);
  const projects: [string, string][] = [["", "なし"], ...host.projects(bot.environment).filter((p) => !NOT_BINDABLE.some((prefix) => p.key.startsWith(prefix))).map((p): [string, string] => [p.key, p.name])];
  const linked = read.connectors.filter((c) => c.linked).map((c) => SERVICES.find(([source]) => source === c.source)?.[1] ?? c.source);
  const notify = (key: keyof OrcaBotPanel["notifications"]) => (on: boolean) => void change({ notifications: { ...read.notifications, [key]: on } });
  const soul = tag("button", "orca-bot-row orca-bot-row-button");
  soul.id = "orca-bot-soul";
  soul.type = "button";
  soul.append(rowLabel("ソウル"), tag("span", "orca-bot-row-note", "›"));
  soul.onclick = () => host.openFile(bot, "SOUL.md");
  const del = tag("button", "text-btn danger orca-bot-delete", "ボットを削除…");
  del.id = "orca-bot-delete";
  del.type = "button";
  del.onclick = () => confirmDeleteBot(del, read.name, () => void remove(bot));
  return [
    section(
      "Agent",
      selectRow("orca-bot-set-agent", "Agent", agents, read.agent ?? "", (agent) => void change({ agent })),
      selectRow("orca-bot-set-permission", "権限", PERMISSIONS, read.permissionMode ?? "", (mode) => void change({ permissionMode: mode === "" ? null : mode })),
      noteRow("コンピュータ", bot.environment ?? "この Mac"),
      switchRow("orca-bot-set-active", "アクティブ", !read.paused, (on) => void change({ paused: !on })),
    ),
    section("プロジェクト", selectRow("orca-bot-set-project", "プロジェクト", projects, read.projectId ?? "", (id) => void change({ projectId: id === "" ? null : id }))),
    section("スケジュール", scheduleSetting("look", "見回り", LOOK_AROUND_CHOICES, read.lookAround, "lookAround", LOOK_AROUND_SVG), ...(read.tidyUp === null ? [] : [scheduleSetting("tidy", "メモリーのメンテナンス", TIDY_UP_CHOICES, read.tidyUp, "tidyUp")])),
    section("項目", selectRow("orca-bot-set-stale", "停滞とみなすまで", STALE_DAYS, read.itemsStale, (days) => void change({ itemsStale: days === "never" ? "never" : Number(days) }))),
    section("ソウルとメモリー", soul, noteRow("メモリー", `${read.memoryFiles} ファイル`)),
    section("アクセス", noteRow("コネクター", linked.length === 0 ? "なし" : linked.join("、")), noteRow("質問できる人", read.members === 0 ? "自分のみ" : `${read.members} 人`), noteRow("ツール", String(read.tools)), noteRow("スキル", String(read.skills))),
    section(
      "通知",
      switchRow("orca-bot-set-notify-permission", "許可が必要", read.notifications.needsPermission, notify("needsPermission")),
      switchRow("orca-bot-set-notify-done", "タスク完了", read.notifications.taskComplete, notify("taskComplete")),
      switchRow("orca-bot-set-notify-failed", "完了できませんでした", read.notifications.couldNotFinish, notify("couldNotFinish")),
    ),
    section("", del),
  ];
}

function drawHead(bot: OrcaBot, read: OrcaBotPanel | null) {
  const icon = bot.avatar !== null ? Object.assign(tag("img", "orca-bot-icon"), { src: bot.avatar, alt: "" }) : tag("span", "orca-bot-icon orca-bot-initial", [...bot.name][0] ?? "");
  const name = tag("div", "orca-bot-head-name", read?.name ?? bot.name);
  const text = tag("div", "orca-bot-head-text");
  text.append(name);
  if (bot.environment !== null) text.append(tag("div", "orca-bot-row-note", bot.environment));
  const more = tag("button", "icon-btn orca-bot-more");
  more.id = "orca-bot-more";
  more.type = "button";
  more.setAttribute("aria-label", "メニュー");
  more.setAttribute("aria-haspopup", "menu");
  more.innerHTML = MORE_SVG;
  more.onclick = () => openBotMenuOf(more, bot);
  $("orca-bot-head").replaceChildren(icon, text, more);
}

function drawTabs() {
  const strip = $("orca-bot-tabs");
  if (strip.children.length === 0) {
    for (const [id, label, svg] of TABS) {
      const button = tag("button", "orca-bot-tab");
      button.type = "button";
      button.id = `orca-bot-tab-${id}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-label", label);
      button.innerHTML = svg;
      button.onclick = () => {
        tab = id;
        drawPanel();
      };
      strip.append(button);
    }
  }
  for (const [id] of TABS) $(`orca-bot-tab-${id}`).setAttribute("aria-selected", String(tab === id));
}

const settingsOf = (read: OrcaBotPanel | null) =>
  read === null
    ? null
    : [read.name, read.agent, read.agents, read.paused, read.permissionMode, read.projectId, read.lookAround, read.tidyUp, read.itemsStale, read.notifications, read.members, read.memoryFiles, read.tools, read.skills, read.connectors];

function drawPanel() {
  if (current === null) return;
  const bot = current;
  drawTabs();
  $("orca-bot-tabs").hidden = settings;
  $("orca-bot-files").hidden = settings || tab !== "files";
  $("orca-bot-body").hidden = !settings && tab === "files";
  const key = JSON.stringify([bot.id, bot.name, bot.avatar, bot.environment, tab, settings, panel]);
  if (key !== drawnHead) {
    drawnHead = key;
    drawHead(bot, panel);
  }
  // The settings are drawn from the values they show only: the rest of a read (the chats, the items, the last words) changes every few seconds while a bot works, and would close a select that is open.
  const bodyKey = settings ? JSON.stringify(["settings", bot.id, bot.name, bot.environment, settingsOf(panel)]) : key;
  if (bodyKey === drawn) return;
  // Only a select: a switch that was pressed may keep the focus, and it has to show the state that was read after the press.
  if (settings && drawn !== "" && document.activeElement instanceof HTMLSelectElement && $("orca-bot-body").contains(document.activeElement)) return;
  drawn = bodyKey;
  if (settings) {
    $("orca-bot-body").replaceChildren(settingsCrumb(bot, panel), ...(panel === null ? [] : settingsBody(bot, panel)));
    return;
  }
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
    if (mine === readSeq && !readFailed) logError("bot:screen", e);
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
  settings = settingsOnOpen === keyOf(bot.environment, bot.id);
  settingsOnOpen = null;
  drawn = "";
  drawnHead = "";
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
  settings = false;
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
