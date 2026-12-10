import type { PopoutTab } from "./bindings/PopoutTab";
import type { ThreadDetail } from "./bindings/ThreadDetail";
import { closeDetailModal, openDetailModal } from "./detail-modal.js";
import { $ } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { POPOUT_SVG } from "./icons.js";
import { applySync, load, removeRow } from "./inbox.js";
import { rows, setReadState, updateBadge } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { frameObserver } from "./mail-frame.js";
import { knownSenders, resetImageBars, type ThreadCtx } from "./mail-images.js";
import { loadingMessage, type OpenThread, renderMessage } from "./mail-message.js";
import { bindReply, discardReplyDraft, initReply, resetReply, saveReplyDraft, type ReplyTarget } from "./mail-reply.js";
import { clearSummary, initSummary, renderSummary, summaryPressed } from "./mail-summary.js";
import { endAccountMailPopouts, focusPopout, initMailPopout, popOut } from "./orca-popout.js";
import { syncSummaryButton } from "./view.js";

export type { OpenThread };
export const opened: { current: OpenThread | null } = { current: null };

export const loading: { current: { id: string; account: string } | null } = { current: null };

interface OpenTarget {
  key: string;
  id: string;
  account: string;
  subject?: string;
  fromName?: string;
  fromAddress?: string;
}

let current: OpenTarget | null = null;
// Every thread key opened in this session, so account removal discards saved reply drafts even for threads whose modal is closed.
const openedKeys = new Set<string>();

// Bumped by every load: a result that arrives for an earlier open sees the number has moved on and leaves the page alone.
let openCount = 0;

// Bumped by every draw of a thread: the frames of a held copy that Gmail's answer replaced see the number has moved on and leave the page alone.
let drawCount = 0;

const ACTIONS = ["thread-summary", "trash", "archive"];

export function applySelectedClass(li: HTMLLIElement, key: string) {
  li.classList.toggle("selected", key === current?.key);
}

function syncMailRowClasses() {
  for (const [key, r] of rows) applySelectedClass(r.li, key);
}

function stashMailPane() {
  const actions = $("thread-actions");
  for (const id of ACTIONS) {
    const btn = $(id);
    if (btn.parentElement !== actions) actions.append(btn);
  }
  const pane = $("mail-pane");
  $("thread").hidden = true;
  pane.hidden = true;
  const screen = $("mail-screen");
  if (pane.parentElement !== screen) screen.append(pane);
  syncSummaryButton();
}

function closeThreadModal(discard: boolean) {
  if (current === null) return;
  const key = current.key;
  if (discard) {
    discardReplyDraft(key);
    openedKeys.delete(key);
  } else {
    saveReplyDraft();
  }
  current = null;
  openCount++;
  opened.current = null;
  loading.current = null;
  clearSummary();
  resetReply();
  frameObserver.disconnect();
  resetImageBars();
  $("messages").replaceChildren();
  stashMailPane();
  closeDetailModal("mail-detail-modal");
  syncMailRowClasses();
}

export function syncMailSide(mode: "list" | "new-mail" | "other") {
  const showSide = mode === "new-mail";
  $("mail-side").hidden = !showSide;
  $("mail-screen").classList.toggle("side-off", !showSide);
  $("mail-tools").hidden = !showSide;
  $("mail-claude").hidden = !showSide;
  if (mode !== "list" && current !== null) closeThreadModal(false);
  syncSummaryButton();
  if (mode === "list" && opened.current) renderSummary(opened.current);
}

const windowOf = (account: string, id: string) => `mail:${account}/${id}`;
const popoutOf = (account: string, id: string, title: string): PopoutTab => ({
  tab: windowOf(account, id),
  project: "mail",
  title,
  status: "done",
  label: "",
  environment: null,
  files: null,
  content: { kind: "mail", account, id },
});

// A thread opened from its row has no modal to come back to when the window cannot be made, so its restore opens none (the failure card still shows).
let restoreSkipped: string | null = null;

export async function popOutThread(account: string, id: string, subject: string | undefined) {
  if (focusPopout(windowOf(account, id))) return;
  const key = `${account}/${id}`;
  const modalShown = current?.key === key;
  if (modalShown) closeThreadModal(true);
  restoreSkipped = modalShown ? null : key;
  try {
    await popOut(popoutOf(account, id, subject || "(件名なし)"), null);
  } finally {
    restoreSkipped = null;
  }
}

function listedThreadKeys(): string[] {
  return [...document.querySelectorAll<HTMLLIElement>("#unread-threads > li, #read-threads > li")]
    .map((li) => li.dataset.key)
    .filter((k): k is string => k !== undefined);
}

export function renderMailModal(resetScroll = false) {
  if (!current) return;
  const { account, id, subject } = current;
  const keys = listedThreadKeys();
  const idx = keys.indexOf(current.key);
  const prevKey = idx > 0 ? keys[idx - 1] : null;
  const nextKey = idx >= 0 && idx < keys.length - 1 ? keys[idx + 1] : null;
  const openKey = (key: string) => {
    const r = rows.get(key);
    if (r) void openThread(r.t, r.li);
  };
  openDetailModal({
    body: $("mail-pane"),
    context: current.account,
    ariaLabel: current.subject || "(件名なし)",
    className: "mail-detail-modal",
    actions: ACTIONS.map((id) => $(id)),
    nav: {
      prev: prevKey ? () => openKey(prevKey) : null,
      next: nextKey ? () => openKey(nextKey) : null,
    },
    more: document.body.id === "popout" ? undefined : [{ label: "別ウィンドウで開く", color: "var(--accent)", icon: POPOUT_SVG, current: false, pick: () => void popOutThread(account, id, subject) }],
    resetScroll,
    onClose: () => closeThreadModal(false),
  });
}

async function markRead(account: string, id: string) {
  try {
    const done = await invoke("set_read", { account, id, read: true });
    // The detail view stays, as for a sync; the list shows the re-login row at the next load.
    if (done === null) return applySync(account, { kind: "needsLogin" });
    const r = rows.get(`${account}/${id}`);
    if (done && r) {
      setReadState(r.t, r.li, true);
      renderMailModal(false);
    }
  } catch (e) {
    logError("thread", e);
  } finally {
    updateBadge();
  }
}

interface ThreadTarget {
  id: string;
  account: string;
  li: HTMLLIElement | null;
}

function draw(t: ThreadDetail, { id, account, li }: ThreadTarget, seq: number) {
  const drawn = ++drawCount;
  $("thread").removeAttribute("aria-busy");
  loading.current = null;
  // Gmail's answer for the thread already drawn keeps the object, so that what started from it still sees the same open thread.
  const shown = opened.current;
  const drawing = { li, messages: t.messages, subject: t.subject };
  const thread: OpenThread = shown && shown.id === id && shown.account === account ? Object.assign(shown, drawing) : { id, account, ...drawing };
  opened.current = thread;
  if (current && current.key === `${account}/${id}` && current.subject !== t.subject) {
    current.subject = t.subject;
    renderMailModal(false);
  }
  $("thread-subject").textContent = t.subject || "(件名なし)";
  // The images that had to be fetched come separately, so the body is not held up by them.
  const cids = t.pendingImages?.length
    ? invoke("thread_images", { account, id, images: t.pendingImages }).catch(() => ({}))
    : Promise.resolve({});
  // Only a message Gmail vouches for can show its images by itself, so only its sender is asked about.
  const froms = [...new Set(t.messages.filter((m) => m.html && m.authenticated).map((m) => m.from))];
  const ctx: ThreadCtx = { cids, froms, senders: knownSenders(froms), stale: () => seq !== openCount || drawn !== drawCount };
  frameObserver.disconnect();
  resetImageBars();
  const several = t.messages.length > 1;
  $("messages").replaceChildren(
    ...[...t.messages].reverse().map((m, i) => renderMessage(m, ctx, several && i > 0, several, i === 0)),
  );
  for (const button of ACTIONS) {
    $<HTMLButtonElement>(button).disabled = false;
  }
  renderSummary(thread);
  bindReply({ id, account, subject: t.subject }, t.reply);
}

function needsLogin(account: string) {
  closeAccountTabs(account);
  return load();
}

async function refresh(target: ThreadTarget, stamp: number, seq: number) {
  const { account, id } = target;
  try {
    const r = await invoke("thread_refresh", { account, id, stamp });
    if (seq !== openCount) return;
    if (r === null) return needsLogin(account);
    // The list may have rebuilt the row since the open (`inbox.ts` keeps `opened.current.li` the row on screen).
    if (r.thread) draw(r.thread, { ...target, li: opened.current ? opened.current.li : target.li }, seq);
    // The held copy's own `unread` is from the earlier read, so only Gmail's answer says whether to mark the thread read.
    if (r.unread) markRead(account, id);
  } catch (e) {
    if (seq !== openCount) return;
    logError("thread", e);
  }
}

async function reloadSent({ id, account }: ReplyTarget) {
  const seq = openCount;
  const t = await invoke("thread", { account, id });
  if (seq !== openCount) return;
  if (t === null) return needsLogin(account);
  draw(t, { id, account, li: opened.current ? opened.current.li : null }, seq);
}

async function loadCurrent() {
  const entry = current;
  if (!entry) return;
  const { id, account, subject, fromName, fromAddress } = entry;
  const li = rows.get(entry.key)?.li ?? null;
  const seq = ++openCount;
  // Until the thread arrives nothing is open: no button acts on the thread that was open before.
  opened.current = null;
  loading.current = { id, account };
  clearSummary();
  resetReply();
  $("thread-subject").textContent = subject === undefined ? "" : subject || "(件名なし)";
  // Empty until Rust says whether it holds the thread (an answer from memory), so a held thread never shows the note.
  $("messages").replaceChildren();
  $("mail-pane").hidden = false;
  $("thread").hidden = false;
  $("thread").setAttribute("aria-busy", "true");
  for (const button of ACTIONS) $<HTMLButtonElement>(button).disabled = true;
  // A thread opened from Todo may be out of the list; with no row there is nothing to take out of it.
  $("trash").hidden = $("archive").hidden = $("thread-label").hidden = !li;
  syncSummaryButton();
  renderMailModal(true);
  $("mail-pane").scrollTop = 0;
  syncMailRowClasses();
  const target = { id, account, li };
  // A failure to read the held copy is no failure of the open: the thread is then waited for, as one that is not held.
  const held = await invoke("thread_held", { account, id }).catch(() => null);
  if (seq !== openCount) return;
  if (held) {
    draw(held.thread, target, seq);
    return refresh(target, held.stamp, seq);
  }
  const { article, body } = loadingMessage(fromName, fromAddress);
  $("messages").replaceChildren(article);
  try {
    const t = await invoke("thread", { account, id });
    if (seq !== openCount) return;
    if (t === null) {
      $("thread").removeAttribute("aria-busy");
      loading.current = null;
      return needsLogin(account);
    }
    draw(t, target, seq);
    if (t.unread) markRead(account, id);
  } catch (e) {
    if (seq !== openCount) return;
    $("thread").removeAttribute("aria-busy");
    loading.current = null;
    if (body.isConnected) $("messages").replaceChildren();
    showFailure("thread", e);
  }
}

export async function openThread(
  { id, account, subject, fromName, fromAddress }: { id: string; account: string; subject?: string; fromName?: string; fromAddress?: string },
  _li: HTMLLIElement | null = null,
) {
  if (focusPopout(windowOf(account, id))) return;
  const key = `${account}/${id}`;
  if (key === current?.key && (opened.current !== null || loading.current !== null)) {
    renderMailModal(false);
    return;
  }
  if (current !== null && current.key !== key) saveReplyDraft();
  openedKeys.add(key);
  current = { key, id, account, subject, fromName, fromAddress };
  await loadCurrent();
}

export function closeMailTab(key: string) {
  discardReplyDraft(key);
  openedKeys.delete(key);
  if (current?.key === key) closeThreadModal(true);
}

export function closeAccountTabs(account: string) {
  endAccountMailPopouts(account);
  for (const key of openedKeys) {
    if (key.startsWith(`${account}/`)) {
      discardReplyDraft(key);
      openedKeys.delete(key);
    }
  }
  if (current?.account === account) closeThreadModal(true);
}

function removeCurrent(command: "archive" | "trash") {
  const shown = opened.current;
  if (!shown?.li) return;
  removeRow(command, shown.account, shown.id, shown.li);
}

export function initThread() {
  initSummary();
  initReply(reloadSent, (account) => applySync(account, { kind: "needsLogin" }));
  initMailPopout({
    restore: (account, id, title) => {
      if (restoreSkipped === `${account}/${id}`) return;
      const r = rows.get(`${account}/${id}`);
      void openThread(r?.t ?? { id, account, subject: title }, r?.li ?? null);
    },
    closed: (account, id) => {
      const key = `${account}/${id}`;
      discardReplyDraft(key);
      openedKeys.delete(key);
    },
    failed: (e) => showFailure("thread", e),
  });
  $("thread-summary").onclick = () => summaryPressed(opened.current!);
  $("trash").onclick = () => removeCurrent("trash");
  $("archive").onclick = () => removeCurrent("archive");
}
