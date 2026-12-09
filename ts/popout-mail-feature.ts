// A-46, A-57: the mail tab shown in a window of its own: the inbox at the left and, once a row is pressed, the thread with its reply at the right, with no left sidebar.
// The ids and classes are those of the mail screen, so that its CSS draws this too. The thread is drawn by `mail-window.ts`, which the window of a mail thread (M-15) uses, and `#thread` is taken from that window's host into the pane at the right.
// Like the screen, it reads the inbox once and then syncs each account from the position it was left at (`sync`), and it does not call `inbox.ts`, which draws the screen's own list and badge.
import type { Sync } from "./bindings/Sync";
import type { ThreadItem } from "./bindings/ThreadItem";
import { $, span, tag } from "./dom.js";
import { setNotice } from "./error-card.js";
import { avatarColor, formatDate, initials, unescapeHtml } from "./format.js";
import { DOT_SVG, EYE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { clearMail, type MailWindowPage, showMail } from "./mail-window.js";
import { initSplit, type SplitHandle } from "./split.js";

export interface MailFeaturePage {
  fail: (e: unknown) => void;
}

const mailFeatureHtml = `<div id="mail-screen" class="split-main side-off">
  <div id="mail-col">
    <header id="inbox-header"><h1>受信トレイ</h1></header>
    <div id="mail-area">
      <main id="main">
        <div id="inbox-state" hidden></div>
        <div id="threads" hidden>
          <h2 id="unread-heading" hidden>${DOT_SVG}<span>未読</span><span id="unread-count"></span></h2>
          <ul id="unread-threads"></ul>
          <h2 id="read-heading">${EYE_SVG}既読</h2>
          <ul id="read-threads"></ul>
        </div>
      </main>
    </div>
  </div>
  <div id="mail-split" class="split-bar" role="separator" aria-orientation="vertical" aria-label="詳細の幅" aria-valuemin="35" aria-valuemax="65" aria-valuenow="55" tabindex="0" hidden><span></span></div>
  <div id="mail-side" hidden>
    <div id="mail-pane"></div>
  </div>
</div>`;

// The same sizes as `thread.ts`: under the list's least width the thread goes below the list.
const LIST_MIN = 380;
const SIDE_INITIAL = 0.55;
const SYNC_MS = 10000;
const RELOAD_MS = 60000;

const rows = new Map<string, { t: ThreadItem; li: HTMLLIElement }>();
const historyIds = new Map<string, string>();
const keyOf = (t: { account: string; id: string }) => `${t.account}/${t.id}`;

let page: MailFeaturePage | null = null;
let mounted = false;
let split: SplitHandle | undefined;
let below = false;
let selected: string | null = null;
let loadSeq = 0;
let loading = 0;
let loaded = false;
let loadFailure: string | null = null;
let noAccount = false;
let nextReload: number | null = null;
let syncing = false;

function drawState() {
  setNotice(
    "popout-mail:load",
    loadFailure === null
      ? null
      : {
          text: `読み込めませんでした: ${loadFailure}。自動でも読み直します`,
          actions: [
            {
              label: "再読み込み",
              run: (button) => {
                button.disabled = true;
                void load().finally(() => {
                  button.disabled = false;
                });
              },
            },
          ],
        },
  );
  const box = $("inbox-state");
  const hasRows = rows.size > 0;
  if (hasRows || loadFailure !== null) box.replaceChildren();
  else if (!loaded) {
    const pending = tag("div", "pending");
    pending.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
    box.replaceChildren(pending);
  } else {
    box.replaceChildren(tag("div", "feed-empty", noAccount ? "メールのアカウントがありません" : "受信トレイにスレッドはありません"));
  }
  box.hidden = box.childElementCount === 0;
  $("threads").hidden = !hasRows;
}

function drawCount() {
  const unread = [...rows.values()].filter((r) => r.t.unread).length;
  $("unread-heading").hidden = unread === 0;
  $("unread-count").textContent = String(unread);
}

function place(li: HTMLLIElement, unread: boolean) {
  const list = $(unread ? "unread-threads" : "read-threads");
  const next = [...list.children].find((c) => Number((c as HTMLElement).dataset.dateMs) < Number(li.dataset.dateMs));
  list.insertBefore(li, next || null);
}

function setReadState(t: ThreadItem, li: HTMLLIElement, read: boolean) {
  const moves = li.isConnected && li.classList.contains("unread") === read;
  t.unread = !read;
  li.classList.toggle("unread", !read);
  if (moves) place(li, !read);
  const box = li.querySelector<HTMLInputElement>(".read-box")!;
  box.checked = read;
  box.setAttribute("aria-label", read ? "未読にする" : "既読にする");
  drawCount();
}

async function sendRead(t: ThreadItem, li: HTMLLIElement, read: boolean, box: HTMLInputElement) {
  const focused = document.activeElement === box;
  box.disabled = true;
  try {
    const done = await invoke("set_read", { account: t.account, id: t.id, read });
    if (done === null) return void load();
    setReadState(t, li, read);
  } catch (e) {
    setReadState(t, li, !t.unread);
    page?.fail(e);
  } finally {
    box.disabled = false;
    if (focused && box.isConnected) box.focus();
  }
}

function row(t: ThreadItem) {
  const li = document.createElement("li");
  li.dataset.dateMs = String(t.dateMs);
  const subject = span("subject", t.subject || "(件名なし)");
  subject.append(span("snippet", ` — ${unescapeHtml(t.snippet)}`));
  li.onclick = () => openThread(t);
  const name = t.fromName || t.fromAddress;
  const avatar = span("avatar", initials(name));
  avatar.style.background = avatarColor(name);
  const dot = span("account-dot", "");
  dot.style.background = avatarColor(t.account);
  dot.title = t.account;
  avatar.append(dot);
  const trail = span("trail", "");
  trail.append(span("date", formatDate(t.dateMs)));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "read-box";
  box.onclick = (e) => e.stopPropagation();
  box.onchange = () => void sendRead(t, li, box.checked, box);
  li.append(box, span("unread-dot", ""), avatar, span("from", name), subject, trail);
  setReadState(t, li, !t.unread);
  li.classList.toggle("selected", keyOf(t) === selected);
  return li;
}

function drawRows(threads: ThreadItem[]) {
  rows.clear();
  for (const t of threads) rows.set(keyOf(t), { t, li: row(t) });
  const all = [...rows.values()];
  $("unread-threads").replaceChildren(...all.filter((r) => r.t.unread).map((r) => r.li));
  $("read-threads").replaceChildren(...all.filter((r) => !r.t.unread).map((r) => r.li));
  drawCount();
}

function setBelow(on: boolean) {
  if (on === below) return;
  below = on;
  $("mail-screen").classList.toggle("below", on);
  split?.lie(on);
  $("mail-split").setAttribute("aria-label", on ? "詳細の高さ" : "詳細の幅");
}

function layout() {
  const width = $("mail-screen").getBoundingClientRect().width;
  if (width === 0 || $("mail-side").hidden) return;
  setBelow((width - 1) * (1 - SIDE_INITIAL) < LIST_MIN);
}

function showSide(on: boolean) {
  $("mail-side").hidden = !on;
  $("mail-split").hidden = !on;
  $("mail-screen").classList.toggle("side-off", !on);
  if (on) layout();
}

function markSelected() {
  for (const [key, r] of rows) r.li.classList.toggle("selected", key === selected);
}

function closeThread() {
  selected = null;
  markSelected();
  clearMail();
  $("messages").replaceChildren();
  showSide(false);
}

const threadPage: MailWindowPage = {
  fail: (e) => page?.fail(e),
  named: () => {},
  gone: () => {
    if (selected === null) return;
    const r = rows.get(selected);
    rows.delete(selected);
    r?.li.remove();
    drawCount();
    closeThread();
    drawState();
  },
  read: (account, id) => {
    const r = rows.get(keyOf({ account, id }));
    if (r?.t.unread) setReadState(r.t, r.li, true);
  },
};

function openThread(t: ThreadItem) {
  selected = keyOf(t);
  markSelected();
  showSide(true);
  showMail(t.account, t.id, t.subject, threadPage);
}

// The wait doubles in `inbox.ts`; here a failed load is read again at the next round of 60 seconds.
export async function load() {
  const seq = ++loadSeq;
  loading++;
  let failed: boolean | null = null;
  drawState();
  try {
    const inbox = await invoke("inbox");
    if (seq !== loadSeq) return;
    // `inbox.accounts` holds the Google accounts only (M-13).
    const empty = inbox.accounts.length === 0 && (await invoke("icloud_accounts")).length === 0;
    if (seq !== loadSeq) return;
    noAccount = empty;
    failed = Object.keys(inbox.failed).length > 0;
    loadFailure = failed
      ? Object.entries(inbox.failed)
          .map(([a, m]) => `${a}: ${m}`)
          .join("、")
      : null;
    loaded = true;
    historyIds.clear();
    for (const [account, id] of Object.entries(inbox.historyIds)) historyIds.set(account, id);
    drawRows(inbox.threads);
  } catch (e) {
    if (seq === loadSeq) {
      failed = true;
      loadFailure = String(e);
    }
  } finally {
    loading--;
    if (failed !== null) nextReload = failed ? Date.now() + RELOAD_MS : null;
    drawState();
  }
}

function upsert(t: ThreadItem) {
  const key = keyOf(t);
  const old = rows.get(key);
  if (old && (["from", "subject", "snippet", "dateMs", "unread"] as const).every((k) => old.t[k] === t[k])) return;
  // A row whose read box is waiting for its answer keeps the state it shows.
  if (old?.li.querySelector<HTMLInputElement>(".read-box")?.disabled) return;
  const li = row(t);
  rows.set(key, { t, li });
  if (old) old.li.remove();
  place(li, t.unread);
}

function applySync(account: string, r: Sync) {
  if (r.kind === "changed") {
    for (const id of r.removed) {
      const key = `${account}/${id}`;
      rows.get(key)?.li.remove();
      rows.delete(key);
    }
    r.threads.forEach(upsert);
  } else if (r.kind === "reloaded") {
    const keep = new Set(r.threads.map(keyOf));
    for (const key of [...rows.keys()]) {
      if (!key.startsWith(`${account}/`) || keep.has(key)) continue;
      rows.get(key)?.li.remove();
      rows.delete(key);
    }
    r.threads.forEach(upsert);
  } else if (r.kind === "needsLogin") {
    historyIds.delete(account);
    nextReload = 0;
    return;
  } else {
    return;
  }
  historyIds.set(account, r.historyId);
  drawCount();
  drawState();
}

async function syncAll() {
  if (loading || document.hidden) return;
  if (nextReload !== null && Date.now() >= nextReload) return load();
  if (syncing || historyIds.size === 0) return;
  syncing = true;
  const seq = loadSeq;
  try {
    const accounts = [...historyIds];
    const results = await Promise.allSettled(accounts.map(([account, startHistoryId]) => invoke("sync", { account, startHistoryId })));
    for (const [i, result] of results.entries()) {
      if (result.status === "rejected") continue;
      // A load that began meanwhile draws everything from a newer state.
      if (seq !== loadSeq || loading) return;
      applySync(accounts[i][0], result.value);
    }
  } finally {
    syncing = false;
  }
}

function mount(shown: MailFeaturePage) {
  page = shown;
  mounted = true;
  $("popout-feature").innerHTML = mailFeatureHtml;
  $("mail-pane").append($("thread"));
  split = initSplit($("mail-screen"), $("mail-split"), { min: 0.35, max: 0.65, initial: SIDE_INITIAL, plain: true, lying: { min: 0.35, max: 0.65, initial: 0.5 } });
  new ResizeObserver(layout).observe($("mail-screen"));
  setInterval(() => void syncAll(), SYNC_MS);
  document.addEventListener("visibilitychange", () => void syncAll());
}

export function showMailFeature(shown: MailFeaturePage) {
  if (mounted) {
    page = shown;
    return;
  }
  mount(shown);
  void load();
}
