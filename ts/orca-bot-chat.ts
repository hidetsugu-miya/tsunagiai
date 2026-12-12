// A-66: the Home Chat of an Orca bot, and its other chats, as a tab of the work pane. The rows are Orca's agent session (`orca_bot_chat_open` streams them as `BotChatEvent`); nothing here is a terminal.
import type { BotChatCursor } from "./bindings/BotChatCursor";
import type { BotChatEvent } from "./bindings/BotChatEvent";
import type { BotChatItem } from "./bindings/BotChatItem";
import type { BotChatOptions } from "./bindings/BotChatOptions";
import type { BotChatQuestion } from "./bindings/BotChatQuestion";
import type { OrcaBot } from "./bindings/OrcaBot";
import { tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { createRichEditor, type RichEditor } from "./rich-editor.js";
import { markdownHtml } from "./todo-data.js";

const SOURCE = "bot:chat-screen";
const HOME_TITLE = "Home Chat";
const OTHER_TITLE = "チャット";
const HISTORY_LIMIT = 50;
// A distance from the top (or the end) of the list that counts as being at it.
const EDGE = 40;
const TOOL_STATES: Record<string, string> = { running: "実行中", completed: "完了", failed: "失敗" };

export interface BotChatTab {
  id: string;
  target: string | null;
  project: string;
  path: string;
  bot: OrcaBot;
  chatId: string | null;
  title: string;
  sessionId: string | null;
  streamId: string | null;
  // Counts the opens of the stream, so that an event or an answer of an older one is dropped.
  gen: number;
  phase: "loading" | "ready" | "failed";
  error: string | null;
  down: boolean;
  items: Map<string, BotChatItem>;
  hasOlder: boolean;
  cursor: BotChatCursor | null;
  reading: boolean;
  readFailed: boolean;
  working: boolean;
  actionable: Set<string> | null;
  options: BotChatOptions | null;
  sending: boolean;
  stopping: boolean;
  // The rows whose output is open, and the options picked in a question that is not answered yet.
  opened: Set<string>;
  picked: Map<string, Map<string, Set<string>>>;
  // Rows that were pressed and are on their way to Orca.
  answering: Set<string>;
  stick: boolean;
  scroll: number;
  seenAt: number;
  el: HTMLElement;
  list: HTMLElement;
  bar: HTMLElement;
  model: HTMLSelectElement;
  effort: HTMLSelectElement;
  stop: HTMLButtonElement;
  editor: RichEditor;
}

const tabs = new Map<string, BotChatTab>();
let lastEditor = 0;
let unloadSet = false;

export const botChatId = (target: string | null, botId: string, chatId: string | null) => `botchat:${target ?? ""}:${botId}:${chatId ?? "home"}`;

const sorted = (t: BotChatTab) => [...t.items.values()].sort((a, b) => a.sequence - b.sequence);

// A card waits for the owner while Orca has not resolved it, and, once Orca has said which rows wait, only if it is one of them.
const waiting = (t: BotChatTab, item: BotChatItem, resolved: boolean) => !resolved && (t.actionable === null || t.actionable.has(item.itemId));

const atEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < EDGE;

function messageNode(role: string, text: string) {
  const node = tag("div", `bc-msg ${role === "user" ? "me" : "bot"} md`);
  node.innerHTML = markdownHtml(text);
  return node;
}

function noticeNode(text: string) {
  return tag("div", "bc-notice", text);
}

function textButton(label: string, className: string, onclick: () => void, disabled = false) {
  const button = tag("button", `text-btn ${className}`, label);
  button.type = "button";
  button.disabled = disabled;
  button.onclick = onclick;
  return button;
}

function toolNode(t: BotChatTab, item: BotChatItem, name: string, state: string, input: string, output: string | null) {
  const head = [tag("span", "bc-tool-name", name), tag("span", "bc-tool-input", input), tag("span", `bc-tool-state ${state}`, TOOL_STATES[state] ?? state)];
  if (output === null) {
    const row = tag("div", "bc-tool");
    row.append(...head);
    return row;
  }
  const open = t.opened.has(item.itemId);
  const wrap = tag("div", "bc-tool-wrap");
  const row = tag("button", "bc-tool");
  row.type = "button";
  row.setAttribute("aria-expanded", String(open));
  row.append(tag("span", "bc-tool-caret", open ? "▾" : "▸"), ...head);
  row.onclick = () => {
    if (t.opened.has(item.itemId)) t.opened.delete(item.itemId);
    else t.opened.add(item.itemId);
    drawList(t);
  };
  wrap.append(row);
  if (open) wrap.append(tag("pre", "bc-tool-out", output));
  return wrap;
}

async function answer(t: BotChatTab, item: BotChatItem, run: (sessionId: string) => Promise<boolean>) {
  const { sessionId } = t;
  if (sessionId === null || t.answering.has(item.itemId)) return;
  t.answering.add(item.itemId);
  drawList(t);
  try {
    if (!(await run(sessionId))) showFailure(SOURCE, "Orca が答えを受け取りませんでした");
  } catch (e) {
    showFailure(SOURCE, e);
  } finally {
    t.answering.delete(item.itemId);
    if (tabs.get(t.id) === t) drawList(t);
  }
}

function approvalNode(t: BotChatTab, item: BotChatItem, title: string, options: { id: string; label: string }[], resolved: boolean) {
  const card = tag("div", "bc-card");
  card.append(tag("div", "bc-card-title", title));
  if (!waiting(t, item, resolved)) {
    card.classList.add("done");
    return card;
  }
  const row = tag("div", "bc-card-opts");
  const busy = t.answering.has(item.itemId);
  options.forEach((option, i) => {
    const button = textButton(option.label, `bc-opt${i === 0 ? " primary" : ""}`, () => void answer(t, item, (sessionId) => invoke("orca_bot_chat_approve", { environment: t.target, sessionId, itemId: item.itemId, revision: item.revision, optionId: option.id })), busy);
    button.dataset.option = option.id;
    row.append(button);
  });
  card.append(row);
  return card;
}

function pickOf(t: BotChatTab, itemId: string, questionId: string) {
  let byQuestion = t.picked.get(itemId);
  if (byQuestion === undefined) {
    byQuestion = new Map();
    t.picked.set(itemId, byQuestion);
  }
  let ids = byQuestion.get(questionId);
  if (ids === undefined) {
    ids = new Set();
    byQuestion.set(questionId, ids);
  }
  return ids;
}

function questionBlock(t: BotChatTab, item: BotChatItem, q: BotChatQuestion, immediate: boolean, busy: boolean) {
  const block = tag("div", "bc-question");
  if (q.text !== "") block.append(tag("div", "bc-card-title", q.text));
  const row = tag("div", "bc-card-opts");
  const chosen = pickOf(t, item.itemId, q.id);
  for (const option of q.options) {
    const button = tag("button", "text-btn bc-opt", option.label);
    button.type = "button";
    button.dataset.option = option.id;
    button.disabled = busy;
    if (immediate) {
      button.onclick = () => void answer(t, item, (sessionId) => invoke("orca_bot_chat_answer", { environment: t.target, sessionId, itemId: item.itemId, revision: item.revision, answers: [{ questionId: q.id, optionIds: [option.id] }] }));
    } else {
      button.setAttribute("aria-pressed", String(chosen.has(option.id)));
      button.onclick = () => {
        if (chosen.has(option.id)) chosen.delete(option.id);
        else {
          if (!q.multiple) chosen.clear();
          chosen.add(option.id);
        }
        drawList(t);
      };
    }
    row.append(button);
  }
  block.append(row);
  return block;
}

function questionNode(t: BotChatTab, item: BotChatItem, questions: BotChatQuestion[], resolved: boolean, single: boolean) {
  const card = tag("div", "bc-card");
  if (!waiting(t, item, resolved)) {
    card.classList.add("done");
    for (const q of questions) if (q.text !== "") card.append(tag("div", "bc-card-title", q.text));
    return card;
  }
  const busy = t.answering.has(item.itemId);
  // A row of one question that Orca answers by an option alone is answered by the press of the option.
  const immediate = single && questions.length === 1;
  for (const q of questions) card.append(questionBlock(t, item, q, immediate, busy));
  if (!immediate) {
    const ready = questions.every((q) => pickOf(t, item.itemId, q.id).size > 0);
    const submit = textButton("回答", "bc-opt bc-submit primary", () => {
      const answers = questions.map((q) => ({ questionId: q.id, optionIds: [...pickOf(t, item.itemId, q.id)] }));
      void answer(t, item, (sessionId) => invoke("orca_bot_chat_answer", { environment: t.target, sessionId, itemId: item.itemId, revision: item.revision, answers }));
    }, busy || !ready);
    card.append(submit);
  }
  return card;
}

function itemNode(t: BotChatTab, item: BotChatItem): HTMLElement | null {
  const { body } = item;
  switch (body.kind) {
    case "message":
      if (body.role === "user" && body.origin === "bot-created") return noticeNode("ボットが作られました");
      return body.text.trim() === "" ? null : messageNode(body.role, body.text);
    case "toolCall":
      return toolNode(t, item, body.name, body.state, body.input, body.output);
    case "diff": {
      const row = tag("div", "bc-tool");
      row.append(tag("span", "bc-tool-name", "diff"), tag("span", "bc-tool-input", body.path), tag("span", "bc-tool-state", body.summary));
      return row;
    }
    case "approval":
      return approvalNode(t, item, body.title, body.options, body.resolved);
    case "question":
      return questionNode(t, item, body.questions, body.resolved, body.single);
    case "status":
      return noticeNode(body.text);
    case "turn":
      return null;
    case "other":
      return noticeNode(body.orcaKind);
  }
}

function pending(text: string) {
  const row = tag("div", "pending");
  row.append(tag("span", "spin"), tag("span", "sp", text));
  return row;
}

function drawList(t: BotChatTab, keepFromEnd = false) {
  const box = t.list;
  const stick = t.stick;
  const top = box.scrollTop;
  const height = box.scrollHeight;
  const nodes: Node[] = [];
  if (t.hasOlder) {
    const older = textButton("さらに前を読む", "bc-older", () => {
      t.readFailed = false;
      void readOlder(t);
    }, t.reading);
    nodes.push(older);
  }
  for (const item of sorted(t)) {
    const node = itemNode(t, item);
    if (node !== null) nodes.push(node);
  }
  if (t.phase === "loading") nodes.push(pending("読み込んでいます…"));
  if (t.phase === "failed" && t.error !== null) nodes.push(tag("div", "bc-note", t.error));
  if (t.down && t.phase !== "failed") nodes.push(tag("div", "bc-note", t.error ?? "会話とのつながりが切れました"));
  if (t.working) nodes.push(pending("作業中"));
  box.replaceChildren(...nodes);
  box.scrollTop = stick ? box.scrollHeight : keepFromEnd ? top + (box.scrollHeight - height) : top;
  t.scroll = box.scrollTop;
  t.stop.hidden = !t.working;
  t.stop.disabled = t.stopping;
}

function fillSelect(select: HTMLSelectElement, label: string, choices: { id: string; label: string }[], current: string | null) {
  select.replaceChildren();
  if (current === null || !choices.some((c) => c.id === current)) {
    const blank = tag("option", "", "");
    blank.value = "";
    select.append(blank);
  }
  for (const choice of choices) {
    const option = tag("option", "", choice.label);
    option.value = choice.id;
    select.append(option);
  }
  select.value = current ?? "";
  select.hidden = choices.length === 0;
  select.setAttribute("aria-label", label);
}

function drawOptions(t: BotChatTab) {
  const o = t.options;
  fillSelect(t.model, "モデル", o?.models ?? [], o?.model ?? null);
  fillSelect(t.effort, "effort", o?.efforts ?? [], o?.effort ?? null);
}

async function readOptions(t: BotChatTab) {
  const { sessionId } = t;
  if (sessionId === null) return;
  const gen = t.gen;
  try {
    const options = await invoke("orca_bot_chat_options", { environment: t.target, sessionId });
    if (t.gen !== gen) return;
    t.options = options;
    drawOptions(t);
  } catch (e) {
    logError(SOURCE, e);
  }
}

async function setOption(t: BotChatTab, key: "model" | "effort", select: HTMLSelectElement) {
  const { sessionId } = t;
  if (sessionId === null || select.value === "") return;
  select.disabled = true;
  try {
    if (!(await invoke("orca_bot_chat_set_option", { environment: t.target, sessionId, key, value: select.value }))) showFailure(SOURCE, "Orca が設定を受け取りませんでした");
  } catch (e) {
    showFailure(SOURCE, e);
  } finally {
    select.disabled = false;
  }
  // The efforts belong to the model, and a refused value is put back.
  if (tabs.get(t.id) === t) await readOptions(t);
}

function markSeen(t: BotChatTab) {
  const { sessionId } = t;
  if (sessionId === null || !t.el.isConnected) return;
  const newest = Math.max(0, ...[...t.items.values()].map((i) => i.sequence));
  if (t.seenAt === newest && t.seenAt !== 0) return;
  t.seenAt = newest;
  invoke("orca_bot_chat_seen", { environment: t.target, sessionIds: [sessionId] }).catch((e) => logError(SOURCE, e));
}

function syncSend(t: BotChatTab) {
  t.editor.setSendDisabled(t.sessionId === null || t.sending || t.editor.blank());
}

function take(t: BotChatTab, items: BotChatItem[]) {
  for (const item of items) {
    const held = t.items.get(item.itemId);
    if (held === undefined || item.revision >= held.revision) t.items.set(item.itemId, item);
  }
}

function replaceAll(t: BotChatTab, items: BotChatItem[], hasOlder: boolean, cursor: BotChatCursor | null, working: boolean | null, actionable: string[] | null) {
  t.items = new Map();
  take(t, items);
  t.hasOlder = hasOlder;
  t.cursor = cursor;
  t.readFailed = false;
  if (working !== null) t.working = working;
  if (actionable !== null) t.actionable = new Set(actionable);
}

function onEvent(t: BotChatTab, event: BotChatEvent) {
  if (event.type === "snapshot" || event.type === "reset") {
    replaceAll(t, event.items, event.hasOlder, event.cursor, event.working, event.actionable);
    t.phase = "ready";
    t.down = false;
    t.error = null;
  } else if (event.type === "batch") {
    take(t, event.items);
    for (const id of event.removed) t.items.delete(id);
    if (event.working !== null) t.working = event.working;
    if (event.actionable !== null) t.actionable = new Set(event.actionable);
    t.phase = "ready";
    t.down = false;
    t.error = null;
  } else {
    t.down = true;
    t.error = event.type === "error" ? event.message : null;
    if (t.phase === "loading") t.phase = "ready";
  }
  drawList(t);
  if (event.type === "snapshot" || event.type === "batch") markSeen(t);
}

async function readOlder(t: BotChatTab) {
  const { sessionId, cursor } = t;
  if (sessionId === null || cursor === null || !t.hasOlder || t.reading || t.readFailed) return;
  const gen = t.gen;
  t.reading = true;
  drawList(t);
  try {
    const page = await invoke("orca_bot_chat_history", { environment: t.target, sessionId, before: cursor, limit: HISTORY_LIMIT });
    // A reset of the stream, or a close, came while it was read.
    if (t.gen !== gen || t.cursor !== cursor) return;
    take(t, page.items);
    t.hasOlder = page.hasOlder && page.cursor !== null;
    t.cursor = page.cursor ?? t.cursor;
  } catch (e) {
    if (t.gen === gen) {
      t.readFailed = true;
      showFailure(SOURCE, e);
    }
    return;
  } finally {
    if (t.gen === gen) {
      t.reading = false;
      drawList(t, true);
    }
  }
}

async function send(t: BotChatTab) {
  const { sessionId } = t;
  if (sessionId === null || t.sending || !t.editor.ready() || t.editor.blank()) return;
  const text = t.editor.markdown().trim();
  if (text === "") return;
  t.sending = true;
  t.editor.setBusy(true);
  syncSend(t);
  try {
    if (await invoke("orca_bot_chat_send", { environment: t.target, sessionId, text })) {
      t.editor.set("");
      t.stick = true;
    } else showFailure(SOURCE, "Orca がメッセージを受け取りませんでした");
  } catch (e) {
    showFailure(SOURCE, e);
  } finally {
    t.sending = false;
    t.editor.setBusy(false);
    syncSend(t);
    if (tabs.get(t.id) === t) t.editor.focus();
  }
}

async function cancel(t: BotChatTab) {
  const { sessionId } = t;
  if (sessionId === null || t.stopping) return;
  t.stopping = true;
  drawList(t);
  try {
    await invoke("orca_bot_chat_cancel", { environment: t.target, sessionId });
  } catch (e) {
    showFailure(SOURCE, e);
  } finally {
    t.stopping = false;
    if (tabs.get(t.id) === t) drawList(t);
  }
}

function start(t: BotChatTab) {
  const gen = ++t.gen;
  t.phase = "loading";
  t.error = null;
  t.down = false;
  const channel = new window.__TAURI__.core.Channel<BotChatEvent>();
  channel.onmessage = (event) => {
    if (t.gen === gen) onEvent(t, event);
  };
  invoke("orca_bot_chat_open", { environment: t.target, botId: t.bot.id, chatId: t.chatId, onEvent: channel })
    .then((opened) => {
      if (t.gen !== gen) {
        // The tab was closed while Orca opened it.
        invoke("orca_bot_chat_close", { id: opened.id }).catch((e) => logError(SOURCE, e));
        return;
      }
      t.streamId = opened.id;
      t.sessionId = opened.sessionId;
      syncSend(t);
      markSeen(t);
      void readOptions(t);
    })
    .catch((e) => {
      if (t.gen !== gen) return;
      t.phase = "failed";
      t.error = String(e);
      drawList(t);
    });
  drawList(t);
}

function create(id: string, target: string | null, project: string, path: string, bot: OrcaBot, chatId: string | null, title: string): BotChatTab {
  const el = tag("div", "orca-bchat");
  const list = tag("div", "bc-list");
  const bar = tag("div", "bc-bar");
  const model = tag("select", "bc-select bc-model");
  const effort = tag("select", "bc-select bc-effort");
  const stop = tag("button", "text-btn bc-stop", "止める");
  stop.type = "button";
  stop.hidden = true;
  model.hidden = true;
  effort.hidden = true;
  bar.append(model, effort, stop);
  const t: BotChatTab = {
    id,
    target,
    project,
    path,
    bot,
    chatId,
    title,
    sessionId: null,
    streamId: null,
    gen: 0,
    phase: "loading",
    error: null,
    down: false,
    items: new Map(),
    hasOlder: false,
    cursor: null,
    reading: false,
    readFailed: false,
    working: false,
    actionable: null,
    options: null,
    sending: false,
    stopping: false,
    opened: new Set(),
    picked: new Map(),
    answering: new Set(),
    stick: true,
    scroll: 0,
    seenAt: 0,
    el,
    list,
    bar,
    model,
    effort,
    stop,
    editor: createRichEditor({ prefix: `bc${++lastEditor}`, label: "メッセージ", onChange: () => syncSend(t), onSubmit: () => void send(t) }),
  };
  list.onscroll = () => {
    if (!el.isConnected) return;
    t.stick = atEnd(list);
    t.scroll = list.scrollTop;
    if (list.scrollTop < EDGE) void readOlder(t);
  };
  model.onchange = () => void setOption(t, "model", model);
  effort.onchange = () => void setOption(t, "effort", effort);
  stop.onclick = () => void cancel(t);
  el.append(list, bar, t.editor.el);
  return t;
}

export function openBotChatTab(target: string | null, project: string, path: string, bot: OrcaBot, chatId: string | null, title?: string) {
  const id = botChatId(target, bot.id, chatId);
  const held = tabs.get(id);
  if (held !== undefined) {
    if (title !== undefined) held.title = title;
    held.bot = bot;
    held.project = project;
    held.path = path;
    return { tab: held, created: false };
  }
  const t = create(id, target, project, path, bot, chatId, title ?? (chatId === null ? HOME_TITLE : OTHER_TITLE));
  tabs.set(id, t);
  if (!unloadSet) {
    unloadSet = true;
    window.addEventListener("pagehide", closeAllBotChats);
  }
  start(t);
  return { tab: t, created: true };
}

export const botChatsOf = (target: string | null, project: string) => [...tabs.values()].filter((t) => t.target === target && t.project === project);

function endStream(t: BotChatTab) {
  t.gen++;
  const id = t.streamId;
  t.streamId = null;
  t.sessionId = null;
  if (id !== null) invoke("orca_bot_chat_close", { id }).catch((e) => logError(SOURCE, e));
}

export function closeBotChat(id: string) {
  const t = tabs.get(id);
  if (t === undefined) return;
  endStream(t);
  t.el.remove();
  tabs.delete(id);
}

export function closeBotChatsOf(target: string | null, project: string, botId?: string) {
  for (const t of botChatsOf(target, project)) if (botId === undefined || t.bot.id === botId) closeBotChat(t.id);
}

export function closeAllBotChats() {
  for (const id of [...tabs.keys()]) closeBotChat(id);
}

export function showBotChats(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, t] of tabs) if (!shown.has(id)) t.el.remove();
  for (const { id, host } of placements) {
    const t = tabs.get(id);
    if (t === undefined || t.el.parentElement === host) continue;
    host.replaceChildren(t.el);
    t.list.scrollTop = t.stick ? t.list.scrollHeight : t.scroll;
    markSeen(t);
    void t.editor.ensure().then(() => syncSend(t)).catch((e) => logError(SOURCE, e));
  }
}

// The composer takes the focus when the tab is chosen by a press.
export function focusBotChat(id: string) {
  const t = tabs.get(id);
  if (t === undefined) return;
  void t.editor
    .ensure()
    .then(() => t.editor.focus())
    .catch((e) => logError(SOURCE, e));
}
