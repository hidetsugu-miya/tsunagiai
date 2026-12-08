import type { PopoutPosition } from "./bindings/PopoutPosition";
import type { PopoutTab } from "./bindings/PopoutTab";
import type { ThreadDetail } from "./bindings/ThreadDetail";
import { $, tag } from "./dom.js";
import { CLOSE_SVG, POPOUT_SVG } from "./icons.js";
import { applySync, load, removeRow } from "./inbox.js";
import { rows, setReadState, updateBadge } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { frameObserver } from "./mail-frame.js";
import { knownSenders, resetImageBars, type ThreadCtx } from "./mail-images.js";
import { loadingMessage, type OpenThread, renderMessage } from "./mail-message.js";
import { clearSummary, initSummary, renderSummary, summaryPressed } from "./mail-summary.js";
import { openMenu } from "./menu.js";
import { bindReply, discardReplyDraft, initReply, resetReply, saveReplyDraft, type ReplyTarget } from "./mail-reply.js";
import { endAccountMailPopouts, focusPopout, initMailPopout, popOut } from "./orca-popout.js";
import { initSplit, type SplitHandle } from "./split.js";
import { logError, showFailure } from "./error-card.js";
import { syncSummaryButton } from "./view.js";

export type { OpenThread };
export const opened: { current: OpenThread | null } = { current: null };

export const loading: { current: { id: string; account: string } | null } = { current: null };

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

const LIST_MIN = 380;
const SIDE_LEAST = 0.35;
const SIDE_MOST = 0.65;
const SIDE_INITIAL = 0.55;
const LYING_LEAST = 0.35;
const LYING_MOST = 0.65;
const LYING_INITIAL = 0.5;
const DIVIDER = 1;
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
  if (!$("mail-screen").hidden && !$("new-mail").hidden) {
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

let lastPoppedMailKey: string | null = null;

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
  if (lastPoppedMailKey !== null) {
    const popped = $("mail-tabs").querySelector<HTMLElement>(`[data-tab="${CSS.escape(lastPoppedMailKey)}"]`);
    if (popped) {
      popped.classList.add("pop-in");
      popped.addEventListener("animationend", () => popped.classList.remove("pop-in"), { once: true });
    }
    lastPoppedMailKey = null;
  }
  if (focused) $("mail-tabs").querySelector<HTMLElement>(`[data-tab="${CSS.escape(focused)}"] .orca-tab-btn`)?.focus({ preventScroll: true });
  $("mail-tabs").querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function reorderMailTab(fromKey: string, beforeKey: string | null) {
  const fromIdx = tabs.findIndex((t) => t.key === fromKey);
  if (fromIdx < 0) return;
  const [moved] = tabs.splice(fromIdx, 1);
  const targetIdx = beforeKey === null ? tabs.length : tabs.findIndex((t) => t.key === beforeKey);
  tabs.splice(targetIdx < 0 ? tabs.length : targetIdx, 0, moved);
  lastPoppedMailKey = fromKey;
  drawTabs();
}

function initMailTabDrag() {
  const DRAG_PX = 5;
  let dropHint: HTMLElement | null = null;
  let ghost: HTMLElement | null = null;
  let shifted: HTMLElement | null = null;

  const clearShift = () => {
    shifted?.classList.remove("shift-right");
    shifted = null;
  };
  const outside = (e: PointerEvent) => e.clientX < 0 || e.clientX >= window.innerWidth || e.clientY < 0 || e.clientY >= window.innerHeight;
  const showHint = (rect: DOMRect | null) => {
    if (!rect) {
      dropHint?.remove();
      dropHint = null;
      return;
    }
    if (!dropHint) {
      dropHint = tag("div", "orca-drop orca-drop-line");
      document.body.append(dropHint);
    }
    Object.assign(dropHint.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  };
  const showGhost = (title: string | null, e?: PointerEvent) => {
    if (title === null || !e) {
      ghost?.remove();
      ghost = null;
      return;
    }
    if (!ghost) {
      ghost = tag("div", "orca-tab-ghost");
      ghost.append(tag("span", "orca-tab-ghost-icon"), tag("span", "orca-tab-ghost-title", title));
      document.body.append(ghost);
    }
    const out = outside(e);
    const ic = ghost.firstElementChild as HTMLElement;
    if (out && ic.innerHTML === "") ic.innerHTML = POPOUT_SVG;
    if (!out) ic.replaceChildren();
    ghost.dataset.out = String(out);
    const { width, height } = ghost.getBoundingClientRect();
    Object.assign(ghost.style, {
      left: `${Math.min(Math.max(e.clientX + 8, 0), Math.max(0, window.innerWidth - width))}px`,
      top: `${Math.min(Math.max(e.clientY + 8, 0), Math.max(0, window.innerHeight - height))}px`,
    });
  };
  const reorderAt = (x: number, y: number, fromKey: string) => {
    const bar = $("mail-tabbar").getBoundingClientRect();
    if (x < bar.left || x >= bar.right || y < bar.top || y >= bar.bottom) return null;
    const items = [...$("mail-tabs").querySelectorAll<HTMLElement>("[data-tab]")];
    const fromIdx = items.findIndex((el) => el.dataset.tab === fromKey);
    if (items.length < 2 || fromIdx < 0) return null;
    const rects = items.map((el) => el.getBoundingClientRect());
    let slot = items.length;
    for (let i = 0; i < rects.length; i++) {
      if (x < rects[i].left + rects[i].width / 2) {
        slot = i;
        break;
      }
    }
    if (slot === fromIdx || slot === fromIdx + 1) return null;
    const before = slot < items.length ? items[slot].dataset.tab! : null;
    const shiftEl = slot < items.length && items[slot].dataset.tab !== fromKey ? items[slot] : null;
    const ref = rects[Math.min(slot, rects.length - 1)];
    const lx = slot === 0 ? rects[0].left - 1 : slot === items.length ? rects[items.length - 1].right - 1 : (rects[slot - 1].right + rects[slot].left) / 2 - 1;
    return { before, shiftEl, rect: new DOMRect(lx, ref.top + 3, 3, Math.max(8, ref.height - 6)) };
  };

  $("mail-tabs").addEventListener("pointerdown", (down: PointerEvent) => {
    const wrap = (down.target as Element).closest<HTMLElement>("[data-tab]");
    if (down.button !== 0 || !wrap || (down.target as Element).closest(".orca-tab-close")) return;
    const fromKey = wrap.dataset.tab!;
    let dragging = false;
    const end = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", release);
      document.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
      document.body.classList.remove("orca-dragging");
      wrap.classList.remove("dragging");
      clearShift();
      showHint(null);
      showGhost(null);
    };
    const move = (e: PointerEvent) => {
      // macOS WebKit fills `buttons` from the hardware state when it converts the event, so a drag event queued before the release arrives with buttons 0 and the `pointerup` that follows finds no listener (#2366).
      if (dragging && (e.buttons & 1) === 0) return release(e);
      if (!dragging) {
        if (e.isTrusted && (e.buttons & 1) === 0) return end();
        if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < DRAG_PX) return;
        dragging = true;
        document.body.classList.add("orca-dragging");
        wrap.classList.add("dragging");
      }
      showGhost(wrap.querySelector(".orca-tab-title")?.textContent ?? "", e);
      clearShift();
      if (outside(e)) {
        showHint(null);
        return;
      }
      const target = reorderAt(e.clientX, e.clientY, fromKey);
      if (target?.shiftEl) {
        shifted = target.shiftEl;
        shifted.classList.add("shift-right");
      }
      showHint(target?.rect ?? null);
    };
    const release = (e: PointerEvent) => {
      end();
      if (!dragging) return;
      const swallow = (c: Event) => c.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (outside(e)) {
        void popOutMailTab(fromKey, { x: e.screenX, y: e.screenY });
        return;
      }
      const target = reorderAt(e.clientX, e.clientY, fromKey);
      if (target) reorderMailTab(fromKey, target.before);
    };
    const cancel = () => end();
    const key = (e: KeyboardEvent) => e.key === "Escape" && end();
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", release);
    document.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
  });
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

async function popOutMailTab(key: string, at: PopoutPosition | null = null) {
  const tab = tabs.find((t) => t.key === key);
  if (!tab) return;
  const title = tab.subject || "(件名なし)";
  closeMailTab(key);
  await popOut(popoutOf(tab.account, tab.id, title), at);
}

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

const ACTIONS = ["thread-summary", "trash", "archive"];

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
  if (!$("mail-screen").hidden && $("new-mail").hidden) syncMailSide("list");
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
  if (!$("mail-screen").hidden && $("new-mail").hidden) syncMailSide("list");
}

export async function openThread(
  { id, account, subject, fromName, fromAddress }: { id: string; account: string; subject?: string; fromName?: string; fromAddress?: string },
  _li: HTMLLIElement | null = null,
) {
  if (focusPopout(windowOf(account, id))) return;
  const key = `${account}/${id}`;
  if (key === selectedKey && (opened.current !== null || loading.current !== null)) {
    if (!$("mail-screen").hidden && $("new-mail").hidden) syncMailSide("list");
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
  $("thread-summary").onclick = () => summaryPressed(opened.current!);
  $("trash").onclick = () => removeCurrent("trash");
  $("archive").onclick = () => removeCurrent("archive");
  initMailTabDrag();
}
