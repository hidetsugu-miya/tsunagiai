// A read on another screen draws nothing of the list (it is drawn when the screen is shown) and never calls `show()`.
import type { SideChannel } from "./bindings/SideChannel";
import type { SideWorkspace } from "./bindings/SideWorkspace";
import type { Timeline } from "./bindings/Timeline";
import type { TimelineMessage } from "./bindings/TimelineMessage";
import type { TimelineReply } from "./bindings/TimelineReply";
import type { UnreadChannel } from "./bindings/UnreadChannel";
import type { Workspace } from "./bindings/Workspace";
import { $, tag } from "./dom.js";
import { formatDate, formatDay } from "./format.js";
import { BOOKMARK_SVG, CHECK_ALL_SVG, CHECK_SVG, CHEVRON_SVG, DOT_SVG, HASH_SVG, LOCK_SVG, MINUS_CIRCLE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { screenOn, whileOn } from "./menu-state.js";
import { setScreen } from "./nav.js";
import { closeSlackChannel, openSlackChannel, redrawSlackChannel, revealSlackChannel, selectedChannel } from "./slack-channel.js";
import { openNewDmMenu } from "./slack-dm-new.js";
import { drawSlackSide, type SlackSection } from "./slack-side.js";
import { attachmentNode, blocksNode, slackLinkNode } from "./slack-blocks.js";
import { richNodes } from "./slack-rich.js";
import { getSlackWorkspaces, setSlackWorkspaces, slackListVersion } from "./slack-workspaces.js";
import { openSlackThread } from "./slack-thread.js";
import { decorateAvatar, loadIcons, slackMs, workspaceColor } from "./slack-view.js";
import { toast } from "./toast.js";
import { type Notice, setNotice, showFailure } from "./error-card.js";
import { inSlackWindow, showSlack, slackTabAway } from "./slack-show.js";
import { setNavCount } from "./view.js";

let workspaces: Workspace[] | null = null;
let timeline: Timeline | null = null;
let loadError: string | null = null;
// Only the latest read may draw.
let loadSeq = 0;
// A count, not a flag: more than one may be on its way when the latest passed over an older one. A read from Rust's cache is not counted.
let fullReads = 0;
const isLoading = () => fullReads > 0;
let latestCached = false;
// Hide / put-back requests on their way: no answer is used meanwhile, so that an answer that began before the file changed cannot bring a hidden row back.
let changing = 0;
// A connection of Socket Mode was made while a read or a save was on its way: the full read it asks for is made once they are done.
let resyncPending = false;
function runPendingResync() {
  if (!resyncPending || isLoading() || changing > 0) return;
  resyncPending = false;
  load();
}
let lastTry = 0;
let seenVersion = 0;
let unreadCount = 0;
const BADGE_CAP = 20;
let noticeKeys = new Set<string>();
const drawn = new Map<string, { sig: string; node: HTMLElement }>();
let used = new Set<string>();
// The messages whose rows that pass made new: a row kept from the last pass has had its icons asked for already, and a URL that cannot be fetched is not asked for again.
let fresh = new Set<TimelineMessage>();
const closedThreads = new Set<string>();
// Where the list was scrolled to (it is hidden while a thread or another screen is shown, which forgets the position).
let listScroll = 0;
let section: SlackSection = "unread";
const foldedTeams = new Set<string>();

const feed = () => $("slack-feed");

const openSettings = () => setScreen("settings", "slack");

const everyFailed = () => timeline !== null && workspaces !== null && timeline.failed.length > 0 && timeline.failed.length >= workspaces.length;

const readFailed = () => loadError !== null || everyFailed();

function drawNotice() {
  const notices = new Map<string, Notice>();
  if (!$("slack-screen").hidden) {
    const settings = inSlackWindow() ? [] : [{ label: "設定を開く", run: openSettings }];
    const retry = { label: "再読み込み", run: () => load() };
    if (loadError !== null) notices.set("slack-list:load", { text: `読み込めませんでした: ${loadError}`, actions: [retry, ...settings] });
    for (const f of timeline?.failed ?? []) notices.set(`slack-list:failed/${f.teamId}`, { text: `${f.team} を読み込めませんでした: ${f.error}`, actions: everyFailed() ? [retry, ...settings] : settings });
    for (const m of timeline?.missing ?? []) notices.set(`slack-list:missing/${m.teamId}`, { text: `${m.team}: ${m.scopes.join("、")} の権限がありません`, warn: true, actions: settings });
  }
  for (const key of noticeKeys) if (!notices.has(key)) setNotice(key, null);
  for (const [key, notice] of notices) setNotice(key, notice);
  noticeKeys = new Set(notices.keys());
}

// It is a sibling of the row: a button is not put in a button.
function itemOf(m: TimelineMessage, key: string, grouped = false, open?: (m: TimelineMessage) => void) {
  const watched = open ? watchedKeys().includes(`${m.teamId}/${m.channel}/${m.threadTs ?? m.ts}`) : m.watch !== null;
  const item = tag("div", watched ? "feed-item watched" : "feed-item");
  const bookmark = tag("button", watched ? "icon-btn feed-watch on" : "icon-btn feed-watch");
  bookmark.type = "button";
  bookmark.setAttribute("aria-label", watched ? "ウォッチを外す" : "ウォッチする");
  bookmark.dataset.key = `${key}/watch`;
  bookmark.innerHTML = BOOKMARK_SVG;
  bookmark.onclick = () => (watched ? unwatchThread(m) : watchThread(m));
  item.append(rowOf(m, key, grouped, open), bookmark);
  return item;
}

export const historyItem = (m: TimelineMessage, key: string, open: (m: TimelineMessage) => void) => itemOf(m, key, true, open);

export const watchedKeys = () => (timeline?.watched ?? []).map(threadKeyOf);

const LEFT_SLACK_CAP = 5;

async function readLeftSlackCard(m: TimelineMessage) {
  const { mark, done } = readRow(m);
  draw();
  let markFailed = false;
  try {
    await mark;
  } catch {
    markFailed = true;
  }
  const anyFailed = (await done).some((r) => r.status === "rejected");
  if (markFailed) showFailure("slack-list", "既読を Slack に送れませんでした");
  else if (anyFailed) showFailure("slack-list", "既読にできませんでした");
  if (markFailed || anyFailed) load(true);
}

function drawLeftSlackCards() {
  const host = $("left-slack-cards");
  const unread = (timeline?.messages ?? []).filter((m) => m.unread || (m.unreadReplies?.count ?? 0) > 0).slice(0, LEFT_SLACK_CAP);
  if (!unread.length) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    ...unread.map((m) => {
      const card = tag("div", "left-item-card");
      const open = tag("button", "left-item-open");
      open.type = "button";
      const head = tag("span", "left-item-head");
      const title = tag("span", "left-item-title", m.channelName || m.name);
      const date = tag("span", "left-item-date", formatDate(slackMs(m.ts)));
      head.append(title, date);
      const sub = tag("span", "left-item-sub", `${m.name}: ${m.text}`);
      open.append(head, sub);
      open.onclick = () =>
        setScreen("slack", undefined, () => {
          readRow(m);
          openSlackThread(m);
        });
      const actions = tag("div", "left-item-actions");
      if ((m.unread && canWrite(m.teamId, m.channel)) || (m.unreadReplies?.count ?? 0) > 0) {
        const readBtn = tag("button", "left-item-act left-slack-read");
        readBtn.type = "button";
        readBtn.setAttribute("aria-label", "既読にする");
        readBtn.innerHTML = CHECK_SVG;
        readBtn.onclick = (e) => {
          e.stopPropagation();
          void readLeftSlackCard(m);
        };
        actions.append(readBtn);
      }
      const watchBtn = tag("button", "left-item-act left-slack-watch");
      watchBtn.type = "button";
      watchBtn.setAttribute("aria-label", "ウォッチする");
      watchBtn.innerHTML = BOOKMARK_SVG;
      watchBtn.onclick = (e) => {
        e.stopPropagation();
        void watchThread(m);
      };
      actions.append(watchBtn);
      card.append(open, actions);
      return card;
    }),
  );
}

function drawBadge() {
  // Not in the window of the Slack tab: it has neither the button nor the cards, and a count set there would replace the Dock's badge with the Slack count alone.
  if (!inSlackWindow()) {
    setNavCount("nav-slack", unreadCount, "Slack", "未読", undefined, BADGE_CAP);
    drawLeftSlackCards();
  }
  drawSide();
}

const dmFoldedTeams = new Set<string>();

function drawSide() {
  if ($("slack-screen").hidden) return;
  drawSlackSide(
    {
      section,
      unread: unreadCount,
      channel: selectedChannel(),
      workspaces: timeline?.side ?? [],
      folded: [...foldedTeams],
      dmFolded: [...dmFoldedTeams],
    },
    { choose: chooseSection, open: openChannel, hide: hideChannel, fold: foldWorkspace, foldDm, newDm },
  );
}

function foldDm(teamId: string) {
  if (!dmFoldedTeams.delete(teamId)) dmFoldedTeams.add(teamId);
  drawSide();
}

function newDm(teamId: string, team: string, anchor: HTMLElement) {
  openNewDmMenu(anchor, teamId, team, (dm: SideChannel) => {
    const ws = timeline?.side.find((w) => w.teamId === teamId);
    if (ws && !ws.channels.some((c) => c.id === dm.id)) {
      ws.channels.push(dm);
    }
    dmFoldedTeams.delete(teamId);
    openChannel(teamId, team, dm);
  });
}

// The saves go one after another, each with the set as it is when it is sent, so that the last press is what is kept. A press before the saved folds are read waits for them, so that the two do not mix.
function foldWorkspace(teamId: string) {
  foldsRead.then(() => {
    if (!foldedTeams.delete(teamId)) foldedTeams.add(teamId);
    drawSide();
    // A failed save leaves the fold as pressed: it only is not kept for the next start.
    foldsSaved = foldsSaved.then(() => invoke("slack_set_side_folded", { teamIds: [...foldedTeams] })).catch((e) => showFailure("slack-list", e));
  });
}
let foldsRead: Promise<void> = Promise.resolve();
let foldsSaved: Promise<unknown> = Promise.resolve();

async function loadFolded() {
  try {
    for (const teamId of await invoke("slack_side_folded")) foldedTeams.add(teamId);
  } catch {
    return;
  }
  drawSide();
}

// At once, since the next read of the cache has the number itself.
function lowerSide(teamId: string, channel: string, n: number) {
  const held = timeline?.side.find((w) => w.teamId === teamId)?.channels.find((c) => c.id === channel);
  if (held) held.unread = Math.max(0, held.unread - n);
}

function chooseSection(next: SlackSection) {
  closeSlackChannel();
  if (next === section && !$("slack-list").hidden) return;
  if (next !== section) listScroll = 0;
  section = next;
  revealSlackList();
}

function openChannel(teamId: string, team: string, c: SideWorkspace["channels"][number]) {
  openSlackChannel(teamId, team, c);
  drawSide();
  const held = timeline?.unreadChannels.find((x) => x.teamId === teamId && x.channel === c.id);
  if (held && readChanges(held)) readChannel(held);
}

const replyShare = (m: TimelineMessage) => m.unreadReplies?.share ?? 0;
const threadKeyOf = (m: TimelineMessage) => `${m.teamId}/${m.channel}/${m.ts}`;

function dropReplies(rows: TimelineMessage[]) {
  if (!timeline) return;
  for (const m of rows) lowerSide(m.teamId, m.channel, replyShare(m));
  unreadCount = Math.max(0, unreadCount - rows.reduce((n, m) => n + replyShare(m), 0));
}

function dropChannel(teamId: string, channel: string) {
  if (!timeline) return;
  const gone = (m: TimelineMessage) => m.teamId === teamId && m.channel === channel;
  unreadCount = Math.max(0, unreadCount - timeline.messages.filter((m) => gone(m) && m.unread).length);
  dropReplies(timeline.messages.filter(gone));
  timeline.messages = timeline.messages.filter((m) => !gone(m));
  timeline.unreadChannels = timeline.unreadChannels.filter((c) => !(c.teamId === teamId && c.channel === channel));
  for (const w of timeline.side) if (w.teamId === teamId) w.channels = w.channels.filter((c) => c.id !== channel);
  drawBadge();
  draw();
}

// Every request before it is passed over (`loadSeq`), and none is answered until it is done (`changing`).
async function saveHidden(command: "slack_hide_channel" | "slack_unhide_channel", teamId: string, channel: string) {
  changing++;
  loadSeq++;
  try {
    await invoke(command, { teamId, channel });
    return true;
  } catch (e) {
    showFailure("slack-list", e);
    return false;
  } finally {
    changing--;
    runPendingResync();
  }
}

async function hideChannel(teamId: string, channel: string, channelName: string, dm = false) {
  if (selectedChannel() === `${teamId}/${channel}`) {
    const shown = !$("slack-channel").hidden;
    closeSlackChannel();
    if (shown) revealSlackList();
  }
  dropChannel(teamId, channel);
  const label = dm ? channelName : `#${channelName}`;
  if (await saveHidden("slack_hide_channel", teamId, channel)) toast(`${label} を一覧に出さないようにしました`, { label: "元に戻す", run: () => unhideChannel(teamId, channel) });
  load(true);
}

async function unhideChannel(teamId: string, channel: string) {
  await saveHidden("slack_unhide_channel", teamId, channel);
  load(true);
}

// What a row and a reply under it draw. The images of blocks and attachments are never fetched in the list, and a row has no thumbnail of a file.
const NO_IMAGES = { shown: false, uris: new Map<string, string>() };
type Drawn = Pick<TimelineMessage, "text" | "rich" | "blocks" | "showText" | "attachments" | "slackLink" | "hasFiles">;

function bodyOf(m: Drawn) {
  const short = !m.blocks.length && !m.attachments.length && m.rich.every((b) => b.type === "paragraph");
  const box = tag("div", "feed-text");
  if (short && !m.text.trim()) {
    box.textContent = m.hasFiles ? "（添付ファイル）" : "";
    return box;
  }
  if (m.blocks.length) box.append(blocksNode(m.blocks, NO_IMAGES));
  if (m.showText) box.append(...richNodes(m.rich));
  box.append(...m.attachments.map((a) => attachmentNode(a, NO_IMAGES)));
  if (m.slackLink) box.append(slackLinkNode(m.slackLink));
  // Blocks that are only images (never fetched here) draw nothing: the plain text stands for them, else the files do.
  if (!box.textContent?.trim()) box.replaceChildren(m.text.trim() || "（添付ファイル）");
  return box;
}

function replyOf(r: TimelineReply) {
  const row = tag("div", "feed-reply");
  const avatar = tag("div", "avatar feed-reply-avatar");
  decorateAvatar(avatar, r.name, r.iconUrl);
  const meta = tag("div", "feed-reply-meta");
  meta.append(tag("b", "", r.name), tag("span", "", formatDate(slackMs(r.ts))));
  const main = tag("div", "feed-reply-main");
  main.append(meta, bodyOf(r));
  row.append(avatar, main);
  return row;
}

function repliesNodes(m: TimelineMessage, key: string) {
  const unread = m.unreadReplies;
  if (!unread) return [];
  const thread = threadKeyOf(m);
  const open = !closedThreads.has(thread);
  const toggle = tag("button", "feed-thread-toggle");
  toggle.type = "button";
  toggle.dataset.key = `${key}/toggle`;
  toggle.setAttribute("aria-expanded", String(open));
  toggle.innerHTML = CHEVRON_SVG;
  toggle.append(unread.uncounted ? "未読の返信あり" : `未読の返信 ${unread.count} 件`);
  toggle.onclick = () => {
    if (open) closedThreads.add(thread);
    else closedThreads.delete(thread);
    drawFeed();
  };
  if (!open) return [toggle];
  const box = tag("div", "feed-thread-replies");
  box.append(...unread.replies.map(replyOf));
  if (unread.uncounted || unread.replies.length < unread.count) box.append(tag("div", "feed-reply-rest", "ほかの返信はスレッドで見られます"));
  return [toggle, box];
}

// A row holds links and a toggle, so it is no button itself: one real button is stretched over it, and what is drawn above lets the press through to it (the CSS holds this), except links and the toggle.
function rowOf(m: TimelineMessage, key: string, grouped: boolean, open?: (m: TimelineMessage) => void) {
  const row = tag("div", "feed-row");
  row.classList.toggle("unread", m.unread);
  const avatar = tag("span", "avatar feed-avatar");
  decorateAvatar(avatar, m.name, m.iconUrl);
  const meta = tag("span", "feed-meta");
  if (grouped) {
    meta.append(tag("b", "", m.name), tag("span", "", clockOf(m)));
  } else {
    const dot = tag("i", "feed-ws");
    dot.style.background = workspaceColor(m.team);
    dot.title = m.team;
    avatar.append(dot);
    const channelLabel = m.channelKind ? m.channelName : `#${m.channelName}`;
    meta.append(tag("b", "", m.name), tag("span", "", channelLabel));
  }
  const main = tag("div", "feed-main");
  const status = m.watch?.status ?? "ok";
  const note = status === "unreadable" ? "このスレッドは読めません（削除されたか、チャンネルを抜けた可能性があります）" : status === "pending" ? "読み込んでいます…" : null;
  main.append(meta, note === null ? bodyOf(m) : tag("div", "feed-text muted", note));
  if (status === "ok" && m.replyCount > 0) main.append(threadLine(m, grouped ? threadButton(m, open) : tag("span", "feed-replies", `返信 ${m.replyCount} 件`)));
  if (m.watch && m.watch.newReplies > 0) main.append(tag("span", "feed-new", `新しい返信 ${m.watch.newReplies} 件`));
  // New replies that could not be counted (a thread longer than the page Rust reads): no number.
  else if (m.watch?.uncounted) main.append(tag("span", "feed-new", "新しい返信あり"));
  main.append(...repliesNodes(m, key));
  const press = tag("button", "feed-open");
  press.type = "button";
  press.dataset.key = key;
  const ariaChan = m.channelKind ? m.channelName : `#${m.channelName}`;
  press.setAttribute("aria-label", `${m.name} ${ariaChan} ${note ?? m.text.trim().slice(0, 80)}`);
  press.disabled = status === "unreadable";
  press.onclick = (e) => (open ? open(m) : openRow(m, e));
  row.append(press, avatar, main);
  if (!grouped) row.append(tag("span", "feed-date", formatDate(slackMs(m.ts))));
  return row;
}

// The second click of a double click on "既読にする" lands here when the row moved under the pointer: it opens nothing.
function openRow(m: TimelineMessage, e: MouseEvent) {
  if (e.detail > 1 && Date.now() - lastCheckAt < DOUBLE_CLICK_MS) return;
  listScroll = feed().scrollTop;
  readRow(m);
  openSlackThread(m);
}

// One of the things that take the press (the CSS holds this).
function threadButton(m: TimelineMessage, open?: (m: TimelineMessage) => void) {
  const button = tag("button", "feed-thread-open", `${m.replyCount} 件の返信`);
  button.type = "button";
  button.onclick = (e) => (open ? open(m) : openRow(m, e));
  return button;
}

// The line lets the press through, as the row does (the CSS holds this).
function threadLine(m: TimelineMessage, link: HTMLElement) {
  if (!m.repliers.length) return link;
  const icons = tag("span", "feed-repliers");
  for (const r of m.repliers) {
    const icon = tag("span", "avatar feed-replier");
    decorateAvatar(icon, r.name, r.iconUrl);
    icon.title = r.name;
    icon.setAttribute("role", "img");
    icon.setAttribute("aria-label", r.name);
    icons.append(icon);
  }
  const line = tag("div", "feed-thread-line");
  line.append(icons, link);
  if (m.latestReply) line.append(tag("span", "feed-last-reply", `最終返信 ${formatDate(slackMs(m.latestReply))}`));
  return line;
}

const clockOf = (m: TimelineMessage) => {
  const d = new Date(slackMs(m.ts));
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

// The latest `slack_mark_read` on its way: a list made from the cache before Rust has the new position would bring the rows back unread.
let marking: Promise<unknown> = Promise.resolve();
// When "既読にする" was last pressed, and how long after it a second click of a double click can come.
let lastCheckAt = 0;
const DOUBLE_CLICK_MS = 500;

function readRow(m: TimelineMessage) {
  const mark = markRead(m);
  const watch = m.watch ? seeWatched(m) : undefined;
  const replies = seeReplies(m);
  return { mark, done: Promise.allSettled([mark, watch, replies]) };
}

// Once every request is done, whatever it answered, the list is made again from Rust's cache, so that the counts are Rust's. The requests go through the same guard as S-9 (the latest request only, none answered while the press is on its way).
async function readChannel(c: UnreadChannel) {
  if (!timeline) return;
  const { teamId, channel, to, threads } = { ...c };
  changing++;
  loadSeq++;
  lastCheckAt = Date.now();
  let failed = false;
  let otherFailed = false;
  try {
    const mark = to ? moveRead(teamId, channel, to) : undefined;
    const seen = threads.length ? seeChannelReplies(teamId, channel, threads) : [];
    draw();
    try {
      await mark;
    } catch {
      failed = true;
    }
    otherFailed = (await Promise.allSettled([mark, ...seen])).some((r) => r.status === "rejected");
  } finally {
    changing--;
    runPendingResync();
  }
  if (failed) showFailure("slack-list", "既読を Slack に送れませんでした");
  else if (otherFailed) showFailure("slack-list", "既読にできませんでした");
  load(true);
}

const readChanges = (c: UnreadChannel) => (c.to !== null && canWrite(c.teamId, c.channel)) || c.threads.length > 0;

function seeChannelReplies(teamId: string, channel: string, threads: UnreadChannel["threads"]) {
  if (!timeline) return [];
  const rows = timeline.messages.filter((x) => x.teamId === teamId && x.channel === channel && x.unreadReplies);
  dropReplies(rows);
  for (const x of rows) x.unreadReplies = null;
  timeline.messages = timeline.messages.filter((x) => !(x.teamId === teamId && x.channel === channel) || x.unread);
  const held = timeline.unreadChannels.find((x) => x.teamId === teamId && x.channel === channel);
  if (held) held.threads = [];
  drawBadge();
  return threads.map((t) => seeThread(teamId, channel, t.ts, t.latestTs));
}

// Nothing changes when the row is read already, or when the token cannot write the position (the next read would show it unread again).
function markRead(m: TimelineMessage): Promise<unknown> | undefined {
  const to = m.watch ? m.watch.unreadTo : m.unread ? m.ts : null;
  if (!to) return undefined;
  const sent = moveRead(m.teamId, m.channel, to);
  if (sent) m.unread = false;
  return sent;
}

function moveRead(teamId: string, channel: string, to: string): Promise<unknown> | undefined {
  if (!timeline || !canWrite(teamId, channel)) return undefined;
  const moves = (x: TimelineMessage) => x.unread && x.teamId === teamId && x.channel === channel && notAfter(x.ts, to);
  const movedWatched = timeline.watched.filter(moves).length;
  const moved = timeline.messages.filter(moves).length + movedWatched;
  for (const x of timeline.watched) {
    if (x.teamId !== teamId || x.channel !== channel) continue;
    if (x.watch?.unreadTo && notAfter(x.watch.unreadTo, to)) x.watch.unreadTo = null;
    if (moves(x)) x.unread = false;
  }
  timeline.messages = timeline.messages.filter((x) => !moves(x) || x.unreadReplies);
  for (const x of timeline.messages) if (moves(x)) x.unread = false;
  // The channel's own count follows: all of it when the position reaches its newest unread message (Rust's number, which also has the messages past the rows listed, and the watched rows that moved), else what moved.
  const held = timeline.unreadChannels.find((c) => c.teamId === teamId && c.channel === channel);
  let fall = moved;
  if (held) {
    if (held.to === null || notAfter(held.to, to)) {
      fall = held.messages + movedWatched;
      [held.to, held.messages] = [null, 0];
    } else held.messages = Math.max(0, held.messages - moved);
  }
  unreadCount = Math.max(0, unreadCount - fall);
  lowerSide(teamId, channel, fall);
  drawBadge();
  // A read that is on its way may answer with the old position (the rows would be unread again): once Rust has the new one, the list is made again from its cache, without waiting for the next period.
  const during = isLoading();
  const sent = invoke("slack_mark_read", { teamId, channel, ts: to });
  marking = sent.then(
    () => {
      if (during || isLoading()) load(true);
    },
    () => {},
  );
  return sent;
}

const kindOf = (teamId: string, channel?: string, hint?: SideChannel["kind"]) =>
  hint ?? (channel ? timeline?.side.find((w) => w.teamId === teamId)?.channels.find((c) => c.id === channel)?.kind : undefined);
const lacksWriteFor = (x: { scopes: string[] }, kind: SideChannel["kind"]) => {
  if (kind === "im") return x.scopes.includes("im:write");
  if (kind === "mpim") return x.scopes.includes("mpim:write");
  return x.scopes.some((s) => s === "channels:write" || s === "groups:write");
};
const canWrite = (teamId: string, channel?: string, hint?: SideChannel["kind"]) =>
  !timeline?.missing.some((x) => x.teamId === teamId && lacksWriteFor(x, kindOf(teamId, channel, hint)));

// Compared as numbers (seconds, then microseconds), not as text.
function notAfter(a: string, b: string) {
  const [as = 0, am = 0] = a.split(".").map(Number);
  const [bs = 0, bm = 0] = b.split(".").map(Number);
  return as < bs || (as === bs && am <= bm);
}

// A failure is ignored: the next read shows the count again.
function seeWatched(m: TimelineMessage) {
  // The row the button was drawn with may be an older copy of the one held (a read of the same content does not draw it again): clear both.
  const held = timeline?.watched.find((x) => threadKeyOf(x) === threadKeyOf(m));
  for (const x of [m, held]) {
    if (!x?.watch) continue;
    x.watch.newReplies = 0;
    x.watch.uncounted = false;
  }
  // A read that is on its way may answer with the old count: once Rust has the new position, the list is made again from its cache (as `markRead` does).
  const during = isLoading();
  const sent = invoke("slack_watch_seen", { teamId: m.teamId, channel: m.channel, ts: m.ts });
  sent.then(
    () => {
      if (during || isLoading()) load(true);
    },
    () => {},
  );
  return sent;
}

function seeReplies(m: TimelineMessage) {
  if (!m.unreadReplies || !timeline) return undefined;
  const latestTs = m.unreadReplies.latestTs;
  const same = (x: TimelineMessage) => threadKeyOf(x) === threadKeyOf(m);
  dropReplies(timeline.messages.filter((x) => same(x) && x.unreadReplies));
  for (const x of timeline.messages) if (same(x)) x.unreadReplies = null;
  timeline.messages = timeline.messages.filter((x) => !same(x) || x.unread);
  drawBadge();
  return seeThread(m.teamId, m.channel, m.ts, latestTs);
}

// Rust keeps it, since Slack cannot be told (S-14), and asks Slack nothing. A failure is ignored: the next read shows the replies again.
export function seeThread(teamId: string, channel: string, ts: string, latestTs: string) {
  const during = isLoading();
  const sent = invoke("slack_thread_seen", { teamId, channel, ts, latestTs });
  sent.then(
    async (moved) => {
      await marking;
      if (moved || during || isLoading()) load(true);
    },
    () => {},
  );
  return sent;
}

// Runs a change of the watch list. Every request before it is passed over and none is answered until it is done (as for the channels kept off the list), so that an answer that began before cannot bring a row back.
async function guarded<T>(run: () => Promise<T>): Promise<{ value: T } | null> {
  changing++;
  loadSeq++;
  try {
    return { value: await run() };
  } catch (e) {
    showFailure("slack-list", e);
    return null;
  } finally {
    changing--;
    runPendingResync();
  }
}

async function watchThread(m: TimelineMessage) {
  if (!timeline) return;
  const ts = m.threadTs ?? m.ts;
  const same = (x: TimelineMessage) => x.teamId === m.teamId && x.channel === m.channel && (x.threadTs ?? x.ts) === ts;
  // The thread's unread messages still count in the badge (S-13, as Rust counts them), and only its unread replies go off it (S-14: "新しい返信" counts for a watched thread from here on).
  dropReplies(timeline.messages.filter(same));
  timeline.messages = timeline.messages.filter((x) => !same(x));
  timeline.watched = [{ ...m, ts, threadTs: null, watch: { newReplies: 0, uncounted: false, status: "ok", unreadTo: m.unread ? m.ts : null }, unreadReplies: null }, ...timeline.watched];
  drawBadge();
  draw();
  await guarded(() => invoke("slack_watch", { teamId: m.teamId, channel: m.channel, ts }));
  load(true);
}

async function unwatchThread(m: TimelineMessage) {
  if (!timeline) return;
  // A row of the history that is a reply also sent to the channel is the thread's: it lets the thread go (as `watchThread` watches it).
  const ts = m.threadTs ?? m.ts;
  timeline.watched = timeline.watched.filter((x) => !(x.teamId === m.teamId && x.channel === m.channel && x.ts === ts));
  draw();
  const done = await guarded(() => invoke("slack_unwatch", { teamId: m.teamId, channel: m.channel, ts }));
  if (done?.value) toast("ウォッチを外しました", { label: "元に戻す", run: () => rewatch(m, ts, done.value) });
  load(true);
}

async function rewatch(m: TimelineMessage, ts: string, seenTs: string | null) {
  await guarded(() => invoke("slack_watch", { teamId: m.teamId, channel: m.channel, ts, seenTs }));
  load(true);
}

function sectionHeading(label: string, svg: string) {
  const heading = tag("h2", "feed-heading");
  heading.innerHTML = svg;
  heading.append(label);
  return heading;
}

function emptyNode() {
  const loadingRow = () => {
    const row = tag("div", "pending");
    row.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    return row;
  };
  if (workspaces === null) return loadingRow();
  // With no workspace no timeline is ever read, so this must come before the wait for the timeline.
  if (workspaces.length === 0 && loadError === null) {
    const box = tag("div", "feed-empty", "Slack のワークスペースが接続されていません");
    if (!inSlackWindow()) {
      const open = tag("button", "text-btn", "設定を開く");
      open.onclick = openSettings;
      box.append(open);
    }
    return box;
  }
  if (timeline === null && loadError === null) return loadingRow();
  return tag("div", "feed-empty", "メッセージはありません");
}

// Each channel's messages go oldest first, so that the day separators go forward.
function groupsOf(messages: TimelineMessage[]) {
  const groups = new Map<string, TimelineMessage[]>();
  for (const m of messages) {
    const key = `${m.teamId}/${m.channel}`;
    const rows = groups.get(key);
    if (rows) rows.push(m);
    else groups.set(key, [m]);
  }
  return [...groups].map(([key, rows]) => ({ key, rows: rows.sort((a, b) => Number(a.ts) - Number(b.ts)) }));
}

// The button is drawn only where pressing it changes something: the token of the workspace may write the position and a message is unread, or a thread of the channel has unread replies (S-14, which need no scope).
// Pressing the button reads the channel's info held at that moment, so that a heading that is kept stays right.
function channelHead(first: TimelineMessage, info: UnreadChannel | undefined, priv: boolean) {
  const head = tag("div", "feed-chan");
  const mark = tag("span", "feed-chan-ic");
  if (first.channelKind === "mpim") {
    mark.append(tag("span", "slack-dm-mpim", String(first.channelMemberCount ?? 2)));
  } else if (first.channelKind === "im") {
    const av = tag("span", "avatar slack-dm-av");
    decorateAvatar(av, first.channelName, first.channelIconUrl ?? null);
    mark.append(av);
    loadIcons([first.channelIconUrl ?? null]);
  } else {
    mark.innerHTML = priv ? LOCK_SVG : HASH_SVG;
  }
  const dot = tag("i", "feed-ws feed-chan-ws");
  dot.style.background = workspaceColor(first.team);
  head.append(mark, tag("b", "feed-chan-name", first.channelName), dot, tag("span", "feed-chan-team", first.team));
  if (info && info.messages > 0) head.append(tag("span", "feed-chan-count", `${info.messages} 件のメッセージ`));
  if (info && readChanges(info)) {
    const read = tag("button", "icon-btn feed-chan-read");
    read.type = "button";
    read.setAttribute("aria-label", "既読にする");
    read.innerHTML = CHECK_ALL_SVG;
    read.dataset.key = `${first.teamId}/${first.channel}/read`;
    // A double click is two clicks (the second has `detail` 2): the first removes the group, so the second must not press the button of the group that moved under the pointer.
    read.onclick = (e) => {
      if (e.detail > 1) return;
      const held = timeline?.unreadChannels.find((x) => x.teamId === first.teamId && x.channel === first.channel);
      if (held) readChannel(held);
    };
    head.append(read);
  }
  return head;
}

function kept(key: string, sig: string, build: () => HTMLElement) {
  used.add(key);
  const held = drawn.get(key);
  if (held?.sig === sig) return held.node;
  const node = build();
  drawn.set(key, { sig, node });
  return node;
}

// A node that is in its place is not touched, so it keeps its focus.
function place(parent: HTMLElement, nodes: Node[]) {
  nodes.forEach((node, i) => {
    if (parent.childNodes[i] !== node) parent.insertBefore(node, parent.childNodes[i] ?? null);
  });
  while (parent.childNodes.length > nodes.length) parent.lastChild!.remove();
}

function keptItem(m: TimelineMessage, key: string, grouped: boolean, day: string) {
  const folded = !!m.unreadReplies && closedThreads.has(threadKeyOf(m));
  return kept(`i/${key}`, JSON.stringify([m, grouped, folded, day]), () => {
    fresh.add(m);
    return itemOf(m, key, grouped);
  });
}

function unreadNodes(messages: TimelineMessage[], privates: Set<string>, day0: string) {
  const today = Date.now();
  const infos = new Map((timeline?.unreadChannels ?? []).map((c) => [`${c.teamId}/${c.channel}`, c]));
  return groupsOf(messages).map(({ key, rows }) => {
    const first = rows[0];
    const info = infos.get(key);
    const priv = privates.has(key);
    const head = kept(`c/${key}`, JSON.stringify([first.team, first.channelName, first.channelKind, first.channelIconUrl, first.channelMemberCount, priv, info?.messages, info?.to, info?.threads.length, canWrite(first.teamId, first.channel)]), () => channelHead(first, info, priv));
    const nodes: HTMLElement[] = [head];
    let day = "";
    for (const m of rows) {
      const label = formatDay(slackMs(m.ts), today);
      if (label !== day) {
        day = label;
        nodes.push(
          kept(`d/${key}/${label}`, "", () => {
            const sep = tag("div", "feed-day");
            sep.append(tag("span", "", label));
            return sep;
          }),
        );
      }
      nodes.push(keptItem(m, threadKeyOf(m), true, day0));
    }
    const group = kept(`g/${key}`, "", () => tag("section", "feed-group"));
    place(group, nodes);
    return group;
  });
}

// The lock of a group's heading is all the unread section takes from the side menu.
const privateChannels = () => new Set((timeline?.side ?? []).flatMap((w) => w.channels.filter((c) => c.private).map((c) => `${w.teamId}/${c.id}`)));

function drawFeed() {
  const messages = section === "unread" ? (timeline?.messages ?? []) : [];
  const watched = section === "watch" ? (timeline?.watched ?? []) : [];
  const privates = section === "unread" ? privateChannels() : new Set<string>();
  forgetClosedThreads();
  const day = new Date().toDateString();
  const box = feed();
  const top = box.scrollTop;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.key;
  used = new Set();
  fresh = new Set();
  // The key of a watched row has a prefix: the same message may be in both sections for a moment.
  const watch = watched.map((m) => keptItem(m, `w/${threadKeyOf(m)}`, false, day));
  const heading = (label: string, svg: string) => kept(`h/${label}`, "", () => sectionHeading(label, svg));
  const emptySig = JSON.stringify([workspaces?.length ?? null, loadError, timeline === null, timeline?.failed.map((f) => [f.team, f.error]) ?? []]);
  place(
    box,
    messages.length || watched.length
      ? [...(messages.length ? [heading("未読", DOT_SVG), ...unreadNodes(messages, privates, day)] : []), ...(watch.length ? [heading("ウォッチ", BOOKMARK_SVG), ...watch] : [])]
      : readFailed()
        ? []
        : [kept("empty", emptySig, emptyNode)],
  );
  for (const key of drawn.keys()) if (!used.has(key)) drawn.delete(key);
  box.scrollTop = top;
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
  if (fresh.size) loadIcons([...messages, ...watched].filter((m) => fresh.has(m)).flatMap((m) => [m.iconUrl, ...m.repliers.map((r) => r.iconUrl), ...(m.unreadReplies?.replies ?? []).map((r) => r.iconUrl)]));
}

function forgetClosedThreads() {
  const shown = new Set((timeline?.messages ?? []).filter((m) => m.unreadReplies).map(threadKeyOf));
  for (const thread of closedThreads) if (!shown.has(thread)) closedThreads.delete(thread);
}

function drawPending() {
  const left = timeline?.pendingChannels ?? 0;
  const label = $("slack-pending");
  label.hidden = left === 0;
  label.textContent = left > 0 ? `残り ${left} チャンネルを読み込み中` : "";
}

function draw() {
  drawSide();
  redrawSlackChannel();
  drawNotice();
  if ($("slack-list").hidden) return;
  drawPending();
  drawFeed();
}

// Reads the list. `cached` asks Rust to make it again from what it holds, with no call to Slack (after a channel was hidden or put back): it is not a read of Slack, so it does not move `lastTry`.
// Only the latest request is used. A read of Slack that is passed over by a cached one still left what it read in Rust's cache, so one cached read follows it.
async function load(cached = false) {
  // A read that the clock or an event asks for becomes a cached one while the window of the Slack tab reads for both windows, but it still moves `lastTry`, so the clock keeps its period.
  const fromCache = cached || slackTabAway();
  const seq = ++loadSeq;
  latestCached = fromCache;
  if (!fromCache) fullReads++;
  if (!cached) lastTry = Date.now();
  let next: Timeline | null = null;
  let error = "";
  try {
    next = await invoke("slack_timeline", fromCache ? { cached: true } : undefined);
  } catch (e) {
    error = String(e);
  }
  if (!cached) lastTry = Date.now();
  if (!fromCache) fullReads--;
  const passedOver = seq !== loadSeq || changing > 0;
  if (passedOver) {
    if (!fromCache && latestCached && changing === 0) load(true);
    runPendingResync();
    return;
  }
  // A failed read keeps the list that was read before.
  if (next) {
    timeline = next;
    loadError = null;
    unreadCount = next.unreadTotal;
    forgetClosedThreads();
    drawBadge();
  } else {
    loadError = error;
  }
  draw();
  runPendingResync();
}

function adoptWorkspaces(list: Workspace[]) {
  const before = workspaces?.map((w) => w.teamId).join();
  workspaces = list;
  setSlackWorkspaces(list);
  if (!list.length) {
    timeline = null;
    loadError = null;
    unreadCount = 0;
    drawBadge();
  }
  if (before !== undefined && before !== list.map((w) => w.teamId).join()) lastTry = 0;
}

export function revealSlackList() {
  if (selectedChannel()) return revealSlackChannel();
  showSlack("slack-list");
  draw();
  feed().scrollTop = listScroll;
}

export async function showSlackList() {
  revealSlackList();
  try {
    adoptWorkspaces((await invoke("slack_load")).workspaces);
  } catch (e) {
    workspaces ??= [];
    loadError = String(e);
  }
  draw();
  if (!workspaces?.length) return;
  staleIfChanged();
  if (isLoading() || changing > 0 || (timeline !== null && Date.now() - lastTry < timeline.refreshSecs * 1000)) return;
  await load();
}

let sharedSeen: Workspace[] | null = null;

function refresh() {
  if (document.hidden || isLoading() || changing > 0) return;
  staleIfChanged();
  const shared = getSlackWorkspaces();
  // The ids are compared only for a list that settings made anew: the clock ticks every second on any screen and makes nothing otherwise.
  if (shared && shared !== workspaces && shared !== sharedSeen) {
    sharedSeen = shared;
    if (workspaces === null || shared.map((w) => w.teamId).join() !== workspaces.map((w) => w.teamId).join()) {
      adoptWorkspaces(shared);
      draw();
    }
  }
  if (!workspaces?.length) return;
  if (Date.now() - lastTry >= (timeline?.refreshSecs ?? 120) * 1000) load();
}

function staleIfChanged() {
  if (slackListVersion() === seenVersion) return;
  seenVersion = slackListVersion();
  if (workspaces?.length) load(true);
}

async function start() {
  try {
    adoptWorkspaces((await invoke("slack_load")).workspaces);
  } catch {
    return;
  }
  if (workspaces?.length && !isLoading()) await load();
}

export function initSlackList() {
  foldsRead = loadFolded();
  let clock: number | null = null;
  whileOn(
    "slack",
    () => {
      void start();
      clock = window.setInterval(refresh, 1000);
      document.addEventListener("visibilitychange", refresh);
    },
    () => {
      if (clock !== null) window.clearInterval(clock);
      clock = null;
      document.removeEventListener("visibilitychange", refresh);
      timeline = null;
      unreadCount = 0;
      lastTry = 0;
      sharedSeen = null;
      drawBadge();
    },
  );
  // A connection that was made reads the list in full (what came while there was none is not sent again); when a read or a save is on its way, once it is done.
  // A change of a connection makes the list again too, so that `refreshSecs` follows it (it is longer only while every workspace is connected).
  const { listen } = window.__TAURI__.event;
  listen("slack-timeline-dirty", () => screenOn("slack") && workspaces?.length && load(true));
  listen("slack-socket-resync", () => {
    if (!screenOn("slack") || !workspaces?.length) return;
    resyncPending = true;
    runPendingResync();
  });
  listen("slack-socket-status", () => screenOn("slack") && workspaces?.length && load(true));
  feed().addEventListener("scroll", () => {
    if (!$("slack-list").hidden) listScroll = feed().scrollTop;
  });
  new MutationObserver(drawNotice).observe($("slack-screen"), { attributes: true, attributeFilter: ["hidden"] });
  if (!inSlackWindow()) {
    $("slack-hidden-open").innerHTML = MINUS_CIRCLE_SVG;
    $("slack-hidden-open").onclick = openSettings;
  }
}
