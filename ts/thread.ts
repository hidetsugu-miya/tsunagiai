// The thread detail view (M-2, M-14): shown in the right pane (#mail-side) with a tab strip (#mail-tabbar / #mail-tabs), the messages of the selected thread, their folding, the row of its operations and the reply field (shown by the reply button of the latest message).
import type { MessageDetail } from "./bindings/MessageDetail";
import type { ThreadDetail } from "./bindings/ThreadDetail";
import { $, span, tag } from "./dom.js";
import { avatarColor, formatDate, formatDetailDate, initials, unescapeHtml } from "./format.js";
import { CLOSE_SVG, PERSON_SVG, RETURN_SVG } from "./icons.js";
import { applySync, load, removeRow } from "./inbox.js";
import { rows, setReadState, updateBadge } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { autoFit, fitAfterImages, frameObserver, linkTextUrls, plainBody, routeLinks, withBodyCsp } from "./mail-frame.js";
import { externalImages, knownSenders, offerImages, resetImageBars, showCidImages, type ThreadCtx } from "./mail-images.js";
import { clearSummary, initSummary, renderSummary, summaryPressed } from "./mail-summary.js";
import { linkify } from "./mail-text.js";
import { currentScreen } from "./nav.js";
import { bindReply, discardReplyDraft, initReply, openReply, resetReply, saveReplyDraft, type ReplyTarget } from "./mail-reply.js";
import { initSplit, type SplitHandle } from "./split.js";
import { makeTodo } from "./todo-add.js";
import { logError, showFailure } from "./error-card.js";
import { syncSummaryButton } from "./view.js";

// The thread shown in the detail view and its list row (null for a thread opened from Todo that the list does not hold).
export interface OpenThread {
  id: string;
  account: string;
  li: HTMLLIElement | null;
  messages: MessageDetail[];
  subject: string;
}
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

// Where the right pane sits (M-14, matching T-10): on the right of the inbox list (35% to 65%, 55% at first), or, when the list column would be under 460px with the pane at its least (35%), under it (35% to 65% of the height, 50% at first).
const LIST_MIN = 460;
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
  setBelow((width - DIVIDER) * (1 - SIDE_LEAST) < LIST_MIN);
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
    return wrap;
  });
  $("mail-tabs").replaceChildren(...nodes);
  if (focused) $("mail-tabs").querySelector<HTMLElement>(`[data-tab="${CSS.escape(focused)}"] .orca-tab-btn`)?.focus({ preventScroll: true });
  $("mail-tabs").querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// The header of an open message: avatar, sender, recipients and date. A div, so the address can be selected;
// when the message can be folded it acts as a button (`message` adds the click).
// `replyable` puts the button that shows the reply field (M-10) at the right of the date.
function openHead(m: MessageDetail, foldable: boolean, replyable: boolean) {
  const head = document.createElement("div");
  head.className = "msg-head";
  if (foldable) {
    head.setAttribute("role", "button");
    head.tabIndex = 0;
  }
  const avatar = span("msg-avatar", "");
  avatar.innerHTML = PERSON_SVG;
  const who = span("who", "");
  who.append(span("name", m.fromName || m.fromAddress));
  if (m.fromName) who.append(" ", span("addr", `<${m.fromAddress}>`));
  if (m.toLabel) who.append(span("to", m.toLabel));
  const when = span("when", formatDetailDate(m.dateMs));
  if (!replyable) {
    head.append(avatar, who, when);
    return head;
  }
  const reply = document.createElement("button");
  reply.id = "mail-reply-open";
  reply.className = "icon-btn msg-reply";
  reply.type = "button";
  reply.setAttribute("aria-label", "返信");
  reply.innerHTML = RETURN_SVG;
  // The button is inside the head that folds the message: neither its click nor Enter and Space may reach it.
  reply.onclick = (e) => {
    e.stopPropagation();
    openReply();
  };
  reply.onkeydown = (e) => e.stopPropagation();
  const side = span("msg-side", "");
  side.append(when, reply);
  head.append(avatar, who, side);
  return head;
}

// The one line an earlier message of a thread is folded to: small avatar, sender, snippet and date.
function foldedHead(m: MessageDetail) {
  const name = m.fromName || m.fromAddress;
  const head = document.createElement("button");
  head.className = "msg-head folded";
  const avatar = span("avatar", initials(name));
  avatar.style.background = avatarColor(name);
  const snip = span("snip", "");
  snip.append(span("name", name), ` ${unescapeHtml(m.snippet)}`);
  head.append(avatar, snip, span("when", formatDate(m.dateMs)));
  return head;
}

// `ctx` is the open thread's.
// `folded` starts the message as one line; the head toggles it. A thread's only message has no toggle.
// `replyable` is the message the reply goes to: its head has the reply button.
function message(m: MessageDetail, ctx: ThreadCtx, folded: boolean, foldable: boolean, replyable: boolean) {
  const article = document.createElement("article");
  const open = openHead(m, foldable, replyable);
  const body = document.createElement("div");
  body.className = "msg-body";
  article.append(open, body);
  // A folded message is built when it is first opened, so its images are not fetched while it is out of sight.
  const build = () => {
    if (m.html) {
      // No allow-scripts: scripts do not run. allow-same-origin only lets this page read the document's height and rewrite its links.
      // allow-top-navigation-by-user-activation lets a click on a link navigate the top window, and only a click; Rust's on_navigation
      // always cancels that and opens the browser (see `routeLinks`).
      // Invariant: never add allow-scripts, allow-popups, allow-forms or allow-top-navigation, and never widen the sandbox beyond these two.
      // With the page's origin shared, the missing allow-scripts (backed by the CSP's script-src 'self') is the only guard.
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-same-origin allow-top-navigation-by-user-activation");
      frame.srcdoc = withBodyCsp(plainBody(m.body));
      autoFit(frame, (doc) => {
        linkTextUrls(doc);
        routeLinks(doc);
        ctx.cids.then((byMessage) => {
          if (ctx.stale()) return;
          if (!byMessage[m.id]) return;
          showCidImages(doc, byMessage[m.id]);
          fitAfterImages(frame);
        });
        const urls = externalImages(doc);
        if (urls.length) offerImages(m, frame, urls, ctx);
      });
      body.append(frame);
    } else {
      const text = document.createElement("div");
      text.className = "plain";
      text.append(...linkify(m.body));
      body.append(text);
    }
  };
  if (foldable) {
    const line = foldedHead(m);
    article.prepend(line);
    open.setAttribute("aria-expanded", "true");
    line.setAttribute("aria-expanded", "false");
    // A frame folded after it was fitted is 0 wide when the message reopens; `frameObserver` fits it again.
    const fold = (folded: boolean) => {
      article.classList.toggle("folded", folded);
      line.hidden = !folded;
      open.hidden = folded;
      body.hidden = folded;
      if (!folded && !body.firstChild) build();
    };
    // The head that was clicked goes away, so the focus moves to its counterpart.
    line.onclick = () => {
      fold(false);
      open.focus();
    };
    // Dragging over the address to copy it ends in a click; it must not fold the message.
    open.onclick = () => {
      if (getSelection()!.toString()) return;
      fold(true);
      line.focus();
    };
    open.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      fold(true);
      line.focus();
    };
    fold(folded);
  } else {
    build();
  }
  return article;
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

// What the detail view holds until the thread arrives: the sender the list row has (none for a thread opened from Todo with no row),
// and in the body's place a note and gray lines. The body is returned, so a failure can take its place.
function loadingMessage(fromName = "", fromAddress = "") {
  const article = document.createElement("article");
  const head = document.createElement("div");
  head.className = "msg-head";
  const avatar = span("msg-avatar", "");
  avatar.innerHTML = PERSON_SVG;
  const who = span("who", "");
  if (fromName || fromAddress) {
    who.append(span("name", fromName || fromAddress));
    if (fromName) who.append(" ", span("addr", `<${fromAddress}>`));
  }
  head.append(avatar, who);
  const body = document.createElement("div");
  body.className = "msg-body";
  body.setAttribute("role", "status");
  const note = document.createElement("div");
  note.className = "msg-loading";
  note.append(span("spin", ""), "読み込んでいます…");
  const bars = document.createElement("div");
  bars.className = "msg-bars";
  bars.append(span("", ""), span("", ""), span("", ""));
  body.append(note, bars);
  article.append(head, body);
  return { article, body };
}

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
    ...[...t.messages].reverse().map((m, i) => message(m, ctx, several && i > 0, several, i === 0)),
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
  if (key === selectedKey) return;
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

// Opens a thread in a tab of the right pane (appending at the end, or selecting its existing tab without duplicating it).
export async function openThread(
  { id, account, subject, fromName, fromAddress }: { id: string; account: string; subject?: string; fromName?: string; fromAddress?: string },
  _li: HTMLLIElement | null = null,
) {
  const key = `${account}/${id}`;
  if (key === selectedKey) {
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

// Closes every open tab belonging to `account` (when the account is removed or needs login), keeping the neighbor selection rule.
export function closeAccountTabs(account: string) {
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
  initReply(reloadSent);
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
    makeTodo(current.account, current.id, $("thread-subject").textContent!, $<HTMLButtonElement>("thread-todo"));
  };
  $("thread-summary").onclick = () => summaryPressed(opened.current!);
  $("trash").onclick = () => removeCurrent("trash");
  $("archive").onclick = () => removeCurrent("archive");
}
