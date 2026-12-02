// The thread detail view (M-2, M-14, M-15): shown in the right pane (#mail-side) with a tab strip (#mail-tabbar / #mail-tabs), the messages of the selected thread, their folding, the row of its operations and the reply field (shown by the reply button of the latest message).
import type { PopoutTab } from "./bindings/PopoutTab";
import type { ThreadDetail } from "./bindings/ThreadDetail";
import { $, tag } from "./dom.js";
import { CLOSE_SVG, POPOUT_SVG } from "./icons.js";
import { applySync, load, removeRow } from "./inbox.js";
import { rows, setReadState, updateBadge } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { frameObserver } from "./mail-frame.js";
import { knownSenders, resetImageBars, type ThreadCtx } from "./mail-images.js";
import { loadingMessage, makeMailTodo, type OpenThread, renderMessage } from "./mail-message.js";
import { clearSummary, initSummary, renderSummary, summaryPressed } from "./mail-summary.js";
import { openMenu } from "./menu.js";
import { currentScreen } from "./nav.js";
import { bindReply, discardReplyDraft, initReply, resetReply, saveReplyDraft, type ReplyTarget } from "./mail-reply.js";
import { endAccountMailPopouts, focusPopout, initMailPopout, popOut } from "./orca-popout.js";
import { initSplit, type SplitHandle } from "./split.js";
import { logError, showFailure } from "./error-card.js";
import { syncSummaryButton } from "./view.js";

export type { OpenThread };
export const opened: { current: OpenThread | null } = { current: null };

// The thread the detail view is waiting for, or shows a failure for, in place of `opened` (which is empty until the thread arrives).
export const loading: { current: { id: string; account: string } | null } = { current: null };

// An open tab in the mail detail strip (M-14), held in memory only.
interface MailTab {
  key: string;
  id: string;
  account: string;
  subject?: string;
  fromName?: string;
  fromAddress?: string;
}

let tabs: MailTab[] = [];
let selectedKey: string | null = null;

// Where the right pane sits (M-14, matching T-10): on the right of the inbox list (35% to 65%, 55% at first), or, when the list column would be under 440px with the pane at its initial width (55%), under it (35% to 65% of the height, 50% at first).
const LIST_MIN = 440;
const SIDE_LEAST = 0.35;
const SIDE_MOST = 0.65;
const SIDE_INITIAL = 0.55;
const LYING_LEAST = 0.35;
const LYING_MOST = 0.65;
const LYING_INITIAL = 0.5;
const DIVIDER = 7;
let below = false;
let split: SplitHandle | undefined;

function setBelow(on: boolean) {
  if (on === below) return;
  below = on;
  $("mail-screen").classList.toggle("below", on);
  split?.lie(on);
  $("mail-split").setAttribute("aria-label", on ? "詳細の高さ" : "詳細の幅");
}

export function layoutMailSide() {
  if (currentScreen() === "new-mail") {
    setBelow(false);
    return;
  }
  const width = $("mail-screen").getBoundingClientRect().width;
  if (width === 0) return;
  setBelow((width - DIVIDER) * (1 - SIDE_INITIAL) < LIST_MIN);
}

// Bumped by every tab load: a result that arrives for an earlier tab sees the number has moved on and leaves the page alone.
let openCount = 0;

// Bumped by every draw of a thread: the frames of a held copy that Gmail's answer replaced see the number has moved on and leave the page alone.
let drawCount = 0;

export function applyTabClasses(li: HTMLLIElement, key: string) {
  li.classList.toggle("tabbed", tabs.some((t) => t.key === key));
  li.classList.toggle("selected", key === selectedKey);
}

function syncMailRowClasses() {
  for (const [key, r] of rows) applyTabClasses(r.li, key);
}

// Shows or hides the right pane (#mail-side, #mail-split) and its parts for the current mail view:
// "list" shows the tabbed detail when at least one tab is open, "new-mail" shows the Claude pane (keeping tabs in memory), and "other" hides all of them.
export function syncMailSide(mode: "list" | "new-mail" | "other") {
  const showTabs = mode === "list" && tabs.length > 0;
  const showSide = mode === "new-mail" || showTabs;
  $("mail-side").hidden = !showSide;
  $("mail-split").hidden = !showSide;
  $("mail-screen").classList.toggle("side-off", !showSide);
  $("mail-tabbar").hidden = !showTabs;
  $("mail-pane").hidden = !showTabs;
  $("thread").hidden = !showTabs;
  $("mail-tools").hidden = mode !== "new-mail";
  $("mail-claude").hidden = mode !== "new-mail";
  syncSummaryButton();
  if (mode === "new-mail") setBelow(false);
  else if (mode === "list") layoutMailSide();
  if (showTabs && opened.current) renderSummary(opened.current);
}

function drawTabs() {
  const focused = document.activeElement?.closest<HTMLElement>("#mail-tabs [data-tab]")?.dataset.tab;
  const nodes = tabs.map((tab) => {
    const wrap = tag("div", "orca-tab");
    wrap.dataset.tab = tab.key;
    wrap.setAttribute("role", "presentation");
    const select = tag("button", "orca-tab-btn");
    select.type = "button";
    select.setAttribute("role", "tab");
    select.setAttribute("aria-selected", String(tab.key === selectedKey));
    select.append(tag("span", "orca-tab-title", tab.subject === undefined ? "" : tab.subject || "(件名なし)"));
    select.onclick = () => selectTab(tab.key);
    const close = tag("button", "icon-btn orca-tab-close");
    close.type = "button";
    close.setAttribute("aria-label", "閉じる");
    close.innerHTML = CLOSE_SVG;
    close.onclick = () => closeMailTab(tab.key);
    wrap.append(select, close);
    wrap.oncontextmenu = (e) => {
      e.preventDefault();
      openMenu(select, [{ label: "別ウィンドウで開く", color: "var(--accent)", icon: POPOUT_SVG, current: false, pick: () => void popOutMailTab(tab.key) }]);
    };
    return wrap;
  });
  $("mail-tabs").replaceChildren(...nodes);
  if (focused) $("mail-tabs").querySelector<HTMLElement>(`[data-tab="${CSS.escape(focused)}"] .orca-tab-btn`)?.focus({ preventScroll: true });
  $("mail-tabs").querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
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

// Brings the popout window of `(account, id)` to the front if one exists; false otherwise (M-15).
export const focusMailPopout = (account: string, id: string) => focusPopout(windowOf(account, id));

// Takes the tab out of `#mail-tabs` (selecting its neighbor and dropping its reply draft) and opens it in a popout window (M-15).
async function popOutMailTab(key: string) {
  const tab = tabs.find((t) => t.key === key);
  if (!tab) return;
  const title = tab.subject || "(件名なし)";
  closeMailTab(key);
  await popOut(popoutOf(tab.account, tab.id, title));
}

// Marks a just-opened unread thread read in Gmail and in its row, if the list has one. A failure is shown, the row stays unread.
async function markRead(account: string, id: string) {
  try {
    const done = await invoke("set_read", { account, id, read: true });
    // The detail view stays, as for a sync; the list shows the re-login row at the next load.
    if (done === null) return applySync(account, { kind: "needsLogin" });
    const r = rows.get(`${account}/${id}`);
    if (done && r) {
      setReadState(r.t, r.li, true);
    }
  } catch (e) {
    logError("thread", e);
  } finally {
    updateBadge();
  }
}

// The buttons of the row above the subject (#thread-actions) that act on the loaded thread. They are disabled until it arrives.
const ACTIONS = ["thread-summary", "thread-todo", "trash", "archive"];

// The thread to draw and where it was opened from.
interface ThreadTarget {
  id: string;
  account: string;
  li: HTMLLIElement | null;
}

// Draws `t` as the open thread, in place of what the detail view holds: the note of a thread that had to be waited for, or the held copy that Gmail's answer differs from.
// `seq` is the `openCount` of the open it belongs to.
function draw(t: ThreadDetail, { id, account, li }: ThreadTarget, seq: number) {
  const drawn = ++drawCount;
  $("thread").removeAttribute("aria-busy");
  loading.current = null;
  // Gmail's answer for the thread already drawn keeps the object, so that what started from it still sees the same open thread.
  const shown = opened.current;
  const drawing = { li, messages: t.messages, subject: t.subject };
  const thread: OpenThread = shown && shown.id === id && shown.account === account ? Object.assign(shown, drawing) : { id, account, ...drawing };
  opened.current = thread;
  const tab = tabs.find((entry) => entry.key === `${account}/${id}`);
  if (tab && tab.subject !== t.subject) {
    tab.subject = t.subject;
    drawTabs();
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
  // Newest first. Only the latest message (the first) is open when the thread has several.
  const several = t.messages.length > 1;
  $("messages").replaceChildren(
    ...[...t.messages].reverse().map((m, i) => renderMessage(m, ctx, several && i > 0, several, i === 0)),
  );
  // A Todo still being made from the thread opened before keeps its button until it ends.
  for (const button of ACTIONS) {
    $<HTMLButtonElement>(button).disabled = button === "thread-todo" && $(button).classList.contains("busy");
  }
  renderSummary(thread);
  bindReply({ id, account, subject: t.subject }, t.reply);
}

// The answer null of Gmail: that account must log in again; its tabs close and the list reloads.
function needsLogin(account: string) {
  closeAccountTabs(account);
  return load();
}

// Asks Gmail again for a thread drawn from its held copy (`stamp` names that copy). The thread is drawn again only when Rust
// answers one, which it does when the answer differs from the copy; a failure leaves the copy on screen and goes to the log only.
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

// Reads the thread again once a reply went out, and draws it with the reply in it. Nothing is drawn when the thread was left meanwhile.
async function reloadSent({ id, account }: ReplyTarget) {
  const seq = openCount;
  const t = await invoke("thread", { account, id });
  if (seq !== openCount) return;
  if (t === null) return needsLogin(account);
  draw(t, { id, account, li: opened.current ? opened.current.li : null }, seq);
}

// Loads the currently selected tab into #thread.
async function loadSelectedTab() {
  const tab = tabs.find((entry) => entry.key === selectedKey);
  if (!tab) return;
  const { id, account, subject, fromName, fromAddress } = tab;
  const li = rows.get(tab.key)?.li ?? null;
  const seq = ++openCount;
  // Until the thread arrives nothing is open: no button acts on the thread that was open before.
  opened.current = null;
  loading.current = { id, account };
  clearSummary();
  resetReply();
  $("thread-subject").textContent = subject === undefined ? "" : subject || "(件名なし)";
  // Empty until Rust says whether it holds the thread (an answer from memory), so a held thread never shows the note.
  $("messages").replaceChildren();
  $("mail-pane").scrollTop = 0;
  drawTabs();
  syncMailRowClasses();
  if (currentScreen() === "mail") syncMailSide("list");
  $("thread").setAttribute("aria-busy", "true");
  for (const button of ACTIONS) $<HTMLButtonElement>(button).disabled = true;
  // A thread opened from Todo may be out of the list; with no row there is nothing to take out of it.
  $("trash").hidden = $("archive").hidden = $("thread-label").hidden = !li;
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
    // The loading note goes, and the failure shows as a card.
    if (body.isConnected) $("messages").replaceChildren();
    showFailure("thread", e);
  }
}

function selectTab(key: string) {
  if (key === selectedKey && (opened.current !== null || loading.current !== null)) return;
  if (selectedKey !== null) saveReplyDraft();
  selectedKey = key;
  void loadSelectedTab();
}

// Clears the detail pane when no tab remains open.
function clearDetailPane() {
  openCount++;
  opened.current = null;
  loading.current = null;
  clearSummary();
  resetReply();
  frameObserver.disconnect();
  resetImageBars();
  $("messages").replaceChildren();
  drawTabs();
  syncMailRowClasses();
  if (currentScreen() === "mail") syncMailSide("list");
}

// Opens a thread in a tab of the right pane (appending at the end, or selecting its existing tab without duplicating it); a thread already open in a popout window is focused instead (M-15).
export async function openThread(
  { id, account, subject, fromName, fromAddress }: { id: string; account: string; subject?: string; fromName?: string; fromAddress?: string },
  _li: HTMLLIElement | null = null,
) {
  if (focusPopout(windowOf(account, id))) return;
  const key = `${account}/${id}`;
  if (key === selectedKey && (opened.current !== null || loading.current !== null)) {
    if (currentScreen() === "mail") syncMailSide("list");
    drawTabs();
    return;
  }
  if (selectedKey !== null) saveReplyDraft();
  const existing = tabs.find((t) => t.key === key);
  if (!existing) tabs.push({ key, id, account, subject, fromName, fromAddress });
  else if (subject !== undefined && existing.subject === undefined) existing.subject = subject;
  selectedKey = key;
  await loadSelectedTab();
}

// Closes the tab of `key` (× button, archive, or trash): drops its reply draft and selects after -> before -> none.
export function closeMailTab(key: string) {
  const idx = tabs.findIndex((t) => t.key === key);
  if (idx === -1) return;
  tabs.splice(idx, 1);
  discardReplyDraft(key);
  if (key === selectedKey) {
    const next = tabs[idx] ?? tabs[idx - 1] ?? null;
    selectedKey = next ? next.key : null;
    if (next) void loadSelectedTab();
    else clearDetailPane();
  } else {
    drawTabs();
    syncMailRowClasses();
  }
}

// Closes every open tab and popout window belonging to `account` (when the account is removed or needs login), keeping the neighbor selection rule.
export function closeAccountTabs(account: string) {
  endAccountMailPopouts(account);
  const removed = tabs.filter((t) => t.account === account);
  if (removed.length === 0) return;
  for (const t of removed) discardReplyDraft(t.key);
  const oldIdx = selectedKey === null ? -1 : tabs.findIndex((t) => t.key === selectedKey);
  const selectedRemoved = oldIdx !== -1 && tabs[oldIdx].account === account;
  const keptBefore = selectedRemoved ? tabs.slice(0, oldIdx).filter((t) => t.account !== account).length : 0;
  tabs = tabs.filter((t) => t.account !== account);
  if (selectedRemoved) {
    const next = tabs[keptBefore] ?? tabs[keptBefore - 1] ?? null;
    selectedKey = next ? next.key : null;
    if (next) void loadSelectedTab();
    else clearDetailPane();
  } else {
    drawTabs();
    syncMailRowClasses();
  }
}

// Detail view "trash" / "archive": removeRow closes this tab and removes the row in the background.
function removeCurrent(command: "archive" | "trash") {
  const current = opened.current;
  if (!current?.li) return;
  removeRow(command, current.account, current.id, current.li);
}

export function initThread() {
  initSummary();
  initReply(reloadSent, (account) => applySync(account, { kind: "needsLogin" }));
  initMailPopout({
    restore: (account, id, title) => {
      const r = rows.get(`${account}/${id}`);
      void openThread(r?.t ?? { id, account, subject: title }, r?.li ?? null);
    },
    closed: (account, id) => {
      discardReplyDraft(`${account}/${id}`);
    },
    failed: (e) => showFailure("thread", e),
  });
  split = initSplit($("mail-screen"), $("mail-split"), {
    min: SIDE_LEAST,
    max: SIDE_MOST,
    initial: SIDE_INITIAL,
    plain: true,
    lying: { min: LYING_LEAST, max: LYING_MOST, initial: LYING_INITIAL },
  });
  new ResizeObserver(layoutMailSide).observe($("mail-screen"));
  $("thread-todo").onclick = () => {
    const current = opened.current;
    if (!current) return;
    makeMailTodo(current.account, current.id, $("thread-subject").textContent!, $<HTMLButtonElement>("thread-todo"));
  };
  $("thread-summary").onclick = () => summaryPressed(opened.current!);
  $("trash").onclick = () => removeCurrent("trash");
  $("archive").onclick = () => removeCurrent("archive");
}
