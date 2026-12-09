import type { ThreadDetail } from "./bindings/ThreadDetail";
import { $ } from "./dom.js";
import { logError } from "./error-card.js";
import { invoke } from "./ipc.js";
import { frameObserver } from "./mail-frame.js";
import { knownSenders, resetImageBars, type ThreadCtx } from "./mail-images.js";
import { loadingMessage, type OpenThread, renderMessage } from "./mail-message.js";
import { bindReply, initReply, resetReply, type ReplyTarget } from "./mail-reply.js";
import { clearSummary, initSummary, renderSummary, summaryPressed } from "./mail-summary.js";

export interface MailWindowPage {
  fail: (e: unknown) => void;
  named: (name: string) => void;
  gone: () => void;
  // The thread was marked read by the open (A-57: the window of the mail tab draws a list too).
  read?: (account: string, id: string) => void;
}

const ACTIONS = ["thread-summary", "trash", "archive"];

let page: MailWindowPage | null = null;
let currentKey: string | null = null;
let opened: OpenThread | null = null;
let openCount = 0;
let drawCount = 0;
let removing = false;

function draw(t: ThreadDetail, account: string, id: string, seq: number) {
  const drawn = ++drawCount;
  $("thread").removeAttribute("aria-busy");
  const subject = t.subject || "(件名なし)";
  const thread: OpenThread = opened && opened.id === id && opened.account === account ? Object.assign(opened, { messages: t.messages, subject: t.subject }) : { id, account, li: null, messages: t.messages, subject: t.subject };
  opened = thread;
  $("thread-subject").textContent = subject;
  page?.named(subject);
  const cids = t.pendingImages?.length
    ? invoke("thread_images", { account, id, images: t.pendingImages }).catch(() => ({}))
    : Promise.resolve({});
  const froms = [...new Set(t.messages.filter((m) => m.html && m.authenticated).map((m) => m.from))];
  const ctx: ThreadCtx = { cids, froms, senders: knownSenders(froms), stale: () => seq !== openCount || drawn !== drawCount };
  frameObserver.disconnect();
  resetImageBars();
  const several = t.messages.length > 1;
  $("messages").replaceChildren(
    ...[...t.messages].reverse().map((m, i) => renderMessage(m, ctx, several && i > 0, several, i === 0)),
  );
  for (const button of ACTIONS) {
    const el = $<HTMLButtonElement>(button);
    if (button === "trash" || button === "archive") el.disabled = removing;
    else el.disabled = false;
  }
  renderSummary(thread);
  bindReply({ id, account, subject: t.subject }, t.reply);
}

async function markRead(account: string, id: string) {
  try {
    await invoke("set_read", { account, id, read: true });
    page?.read?.(account, id);
  } catch (e) {
    logError("mail-window", e);
  }
}

async function refresh(account: string, id: string, stamp: number, seq: number) {
  try {
    const r = await invoke("thread_refresh", { account, id, stamp });
    if (seq !== openCount) return;
    if (r === null) {
      page?.fail("再ログインが必要です");
      return;
    }
    if (r.thread) draw(r.thread, account, id, seq);
    if (r.unread) void markRead(account, id);
  } catch (e) {
    if (seq !== openCount) return;
    logError("mail-window", e);
  }
}

async function reloadSent({ id, account }: ReplyTarget) {
  const seq = openCount;
  const t = await invoke("thread", { account, id });
  if (seq !== openCount) return;
  if (t === null) {
    page?.fail("再ログインが必要です");
    return;
  }
  draw(t, account, id, seq);
}

async function remove(command: "trash" | "archive") {
  const current = opened;
  if (!current || removing) return;
  removing = true;
  $<HTMLButtonElement>("trash").disabled = true;
  $<HTMLButtonElement>("archive").disabled = true;
  try {
    const done = await invoke(command, { account: current.account, id: current.id });
    if (done === null) {
      page?.fail("再ログインが必要です");
      return;
    }
    page?.gone();
  } catch (e) {
    page?.fail(e);
  } finally {
    removing = false;
    if (opened === current) {
      $<HTMLButtonElement>("trash").disabled = false;
      $<HTMLButtonElement>("archive").disabled = false;
    }
  }
}

function start(shown: MailWindowPage) {
  page = shown;
  initSummary();
  initReply(reloadSent, () => page?.fail("再ログインが必要です"));
  $("thread-summary").onclick = () => {
    if (opened) summaryPressed(opened);
  };
  $("trash").onclick = () => void remove("trash");
  $("archive").onclick = () => void remove("archive");
  invoke("claude_status").then(
    (status) => {
      $("thread-summary").hidden = status.state !== "ready";
    },
    () => {
      $("thread-summary").hidden = true;
    },
  );
}

async function load(account: string, id: string, title: string) {
  const seq = ++openCount;
  opened = null;
  clearSummary();
  resetReply();
  $("thread-subject").textContent = title || "(件名なし)";
  $("messages").replaceChildren();
  $("thread").parentElement!.scrollTop = 0;
  $("thread").setAttribute("aria-busy", "true");
  for (const button of ACTIONS) $<HTMLButtonElement>(button).disabled = true;
  $("trash").hidden = $("archive").hidden = $("thread-label").hidden = false;
  const held = await invoke("thread_held", { account, id }).catch(() => null);
  if (seq !== openCount) return;
  if (held) {
    draw(held.thread, account, id, seq);
    return refresh(account, id, held.stamp, seq);
  }
  const { article, body } = loadingMessage();
  $("messages").replaceChildren(article);
  try {
    const t = await invoke("thread", { account, id });
    if (seq !== openCount) return;
    if (t === null) {
      $("thread").removeAttribute("aria-busy");
      if (body.isConnected) $("messages").replaceChildren();
      page?.fail("再ログインが必要です");
      return;
    }
    draw(t, account, id, seq);
    if (t.unread) void markRead(account, id);
  } catch (e) {
    if (seq !== openCount) return;
    $("thread").removeAttribute("aria-busy");
    if (body.isConnected) $("messages").replaceChildren();
    page?.fail(e);
  }
}

// The window of the mail tab (A-57) shows another thread, or none, in the same pane: the next `showMail` of the same thread draws it again.
export function clearMail() {
  openCount++;
  currentKey = null;
  opened = null;
  clearSummary();
  resetReply();
}

export function showMail(account: string, id: string, title: string, shown: MailWindowPage) {
  if (page === null) start(shown);
  const key = `${account}/${id}`;
  if (currentKey === key) return;
  currentKey = key;
  void load(account, id, title);
}
