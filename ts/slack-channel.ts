// Nothing here reads a channel: the read position is set from the unread list only.
import type { ConversationKind } from "./bindings/ConversationKind";
import type { SideChannel } from "./bindings/SideChannel";
import type { TimelineMessage } from "./bindings/TimelineMessage";
import { $, tag } from "./dom.js";
import { formatDay } from "./format.js";
import { HASH_SVG, LOCK_SVG } from "./icons.js";
import { setNotice, showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { createRichEditor } from "./rich-editor.js";
import { historyItem, watchedKeys } from "./slack-list.js";
import { showSlack } from "./slack-show.js";
import { openSlackThread } from "./slack-thread.js";
import { applyReactionChange, decorateAvatar, loadIcons, onReactionChange, reactionImages, reactionsNode, slackMs } from "./slack-view.js";
import { toast } from "./toast.js";

interface Chosen {
  teamId: string;
  team: string;
  channel: string;
  name: string;
  private: boolean;
  kind?: ConversationKind;
  iconUrl?: string | null;
  memberCount?: number | null;
  selfDm?: boolean;
}
let chosen: Chosen | null = null;
let messages: TimelineMessage[] | null = null;
let error: string | null = null;
// Only the latest read may draw.
let readSeq = 0;
// The history is hidden while a thread is shown, which forgets the scroll position.
let drawn = "";
let scroll = 0;

const drafts = new Map<string, string>();
let posting: string | null = null;
let shownKey: string | null = null;
// True while the field holds an edit that `drafts` has not taken yet: typing only marks it, and the Markdown is taken (`syncDraft`) when it is needed.
let dirty = false;

function syncDraft() {
  if (!dirty) return;
  dirty = false;
  if (!shownKey || !editor.ready()) return;
  if (editor.blank()) drafts.delete(shownKey);
  else drafts.set(shownKey, editor.markdown());
}

const feed = () => $("sc-feed");
const editor = createRichEditor({
  prefix: "sc",
  label: "チャンネルに投稿",
  onChange: () => {
    const key = selectedChannel();
    if (!key) return;
    dirty = true;
    editor.setSendDisabled(posting !== null || editor.blank());
  },
  onSubmit: () => post(),
});

export const selectedChannel = () => (chosen ? `${chosen.teamId}/${chosen.channel}` : null);

export function closeSlackChannel() {
  chosen = null;
  messages = null;
  error = null;
  readSeq++;
  drawn = "";
  drawNotice();
}

function drawNotice() {
  const on = chosen !== null && error !== null && !$("slack-channel").hidden;
  setNotice("slack-channel:history", on ? { text: `読み込めませんでした: ${error}`, actions: [{ label: "再読み込み", run: () => read() }] } : null);
}

// A post is never sent twice, so the arrow is off while any post is on its way.
// The field is put right only when another channel's text is in it, or after a post emptied the draft; typing never rewrites it.
function drawReply() {
  syncDraft();
  const key = selectedChannel();
  const text = (key && drafts.get(key)) || "";
  if (editor.ready() && (shownKey !== key || (!text && !editor.blank()))) {
    editor.set(text);
    shownKey = key;
  }
  editor.setBusy(posting !== null && posting === key);
  editor.setSendDisabled(posting !== null || !text);
}

function loadReply() {
  editor.ensure().then(drawReply, (e) => showFailure("slack-channel", `エディターを読み込めませんでした: ${e}`));
}

async function post() {
  if (!chosen || posting !== null) return;
  const { teamId, channel, name, kind } = chosen;
  const label = kind ? name : `#${name}`;
  const key = `${teamId}/${channel}`;
  syncDraft();
  const text = drafts.get(key) ?? "";
  if (!text.trim()) return;
  posting = key;
  drawReply();
  const shown = () => selectedChannel() === key && !$("slack-channel").hidden;
  try {
    await invoke("slack_channel_post", { teamId, channel, text, markdown: true });
  } catch (e) {
    posting = null;
    drawReply();
    if (shown()) showFailure("slack-channel", `投稿できませんでした: ${e}`);
    else toast(`${label} に投稿できませんでした: ${e}`);
    return;
  }
  posting = null;
  drafts.delete(key);
  if (!shown()) toast(`${label} に投稿しました`);
  if (selectedChannel() === key) read(true);
  drawReply();
}

function openThread(m: TimelineMessage) {
  scroll = feed().scrollTop;
  openSlackThread(m);
}

function messageNodes(rows: TimelineMessage[]) {
  const today = Date.now();
  const nodes: Node[] = [];
  let day = "";
  for (const m of rows) {
    const label = formatDay(slackMs(m.ts), today);
    if (label !== day) {
      day = label;
      const sep = tag("div", "feed-day");
      sep.append(tag("span", "", label));
      nodes.push(sep);
    }
    const item = historyItem(m, `c/${m.ts}`, openThread);
    const reactions = reactionsNode(m, { teamId: m.teamId, channel: m.channel });
    item.querySelector(".feed-main > .feed-text")?.after(reactions);
    if (m.threadReply) item.querySelector(".feed-main > .feed-text")?.before(tag("div", "feed-thread-reply", m.threadReply.parent === null ? "スレッドに返信済み" : `スレッドに返信済み: ${m.threadReply.parent}`));
    nodes.push(item);
  }
  return nodes;
}

function stateNodes() {
  const nodes: Node[] = [];
  if (messages === null && error === null) {
    const row = tag("div", "pending");
    row.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    nodes.push(row);
  }
  return nodes;
}

function draw(end = false) {
  drawNotice();
  if (!chosen || $("slack-channel").hidden) return;
  const key = JSON.stringify([chosen, messages, error, watchedKeys(), new Date().toDateString()]);
  if (key === drawn && !end) return;
  drawn = key;
  const ic = $("sc-ic");
  if (chosen.kind === "mpim") {
    ic.replaceChildren(tag("span", "slack-dm-mpim", String(chosen.memberCount ?? 2)));
  } else if (chosen.kind === "im") {
    const av = tag("span", "avatar slack-dm-av");
    decorateAvatar(av, chosen.name, chosen.iconUrl ?? null);
    ic.replaceChildren(av);
    loadIcons([chosen.iconUrl ?? null]);
  } else {
    ic.innerHTML = chosen.private ? LOCK_SVG : HASH_SVG;
  }
  $("sc-name").textContent = chosen.selfDm ? `${chosen.name} (自分)` : chosen.name;
  $("sc-team").textContent = chosen.team;
  const box = feed();
  const top = box.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
  box.replaceChildren(...stateNodes(), ...messageNodes(messages ?? []));
  box.scrollTop = end ? box.scrollHeight : top;
  const target = focused ? box.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`) : null;
  if (target) {
    // The bookmark beside a row is `visibility: hidden` until the pointer or the focus is in its row, and a hidden element takes no focus: show it until it loses the focus.
    const item = target.classList.contains("feed-watch") ? target.closest(".feed-item") : null;
    if (item) {
      item.classList.add("feed-keep");
      target.addEventListener("blur", () => item.classList.remove("feed-keep"), { once: true });
    }
    target.focus({ preventScroll: true });
  }
  loadIcons((messages ?? []).flatMap((m) => [m.iconUrl, ...m.repliers.map((r) => r.iconUrl)]).concat(reactionImages(messages ?? [])));
}

// Only the latest read draws; a read that fails keeps the messages held.
async function read(toEnd = false) {
  if (!chosen) return;
  const { teamId, channel } = chosen;
  const seq = ++readSeq;
  const first = messages === null;
  error = null;
  draw();
  try {
    const got = await invoke("slack_channel_history", { teamId, channel });
    if (seq !== readSeq) return;
    messages = got;
  } catch (e) {
    if (seq !== readSeq) return;
    error = String(e);
  }
  draw((first || toEnd) && messages !== null);
}

export function openSlackChannel(teamId: string, team: string, c: Pick<SideChannel, "id" | "name" | "private" | "kind" | "iconUrl" | "memberCount" | "selfDm">) {
  if (selectedChannel() !== `${teamId}/${c.id}`) {
    messages = null;
    error = null;
    scroll = 0;
  }
  chosen = {
    teamId,
    team,
    channel: c.id,
    name: c.name,
    private: c.private,
    kind: c.kind,
    iconUrl: c.iconUrl,
    memberCount: c.memberCount,
    selfDm: c.selfDm,
  };
  showSlack("slack-channel");
  drawn = "";
  draw();
  drawReply();
  loadReply();
  feed().scrollTop = scroll;
  read();
}

export function revealSlackChannel() {
  showSlack("slack-channel");
  drawn = "";
  draw();
  drawReply();
  feed().scrollTop = scroll;
}

export function redrawSlackChannel() {
  draw();
}

export function initSlackChannel() {
  $("sc-reply").append(editor.el);
  new MutationObserver(drawNotice).observe($("slack-channel"), { attributes: true, attributeFilter: ["hidden"] });
  // A reaction changed on the message in a thread opened from here: the history shown when the thread is left holds it too (S-25).
  onReactionChange((target, ts, change, done) => {
    if (chosen?.teamId === target.teamId && chosen.channel === target.channel) applyReactionChange(messages ?? [], ts, change, done);
  });
  feed().addEventListener("scroll", () => {
    if (!$("slack-channel").hidden) scroll = feed().scrollTop;
  });
}
