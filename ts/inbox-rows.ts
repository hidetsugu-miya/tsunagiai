import type { ThreadItem } from "./bindings/ThreadItem";
import { $, span, tag } from "./dom.js";
import { avatarColor, formatDate, initials, unescapeHtml } from "./format.js";
import { ARCHIVE_FLAT_SVG, CHECK_SVG, TRASH_SVG } from "./icons.js";
import { load, removeRow } from "./inbox.js";
import { invoke } from "./ipc.js";
import { setScreen } from "./nav.js";
import { applyTabClasses, openThread } from "./thread.js";
import { toast } from "./toast.js";
import { showFailure } from "./error-card.js";
import { setNavCount } from "./view.js";

// Threads being archived / trashed ("account/id"); a list reload or sync must not bring them back meanwhile.
export const pending = new Set<string>();

export const rows = new Map<string, { t: ThreadItem; li: HTMLLIElement }>();
export const rowKey = (t: { account: string; id: string }) => `${t.account}/${t.id}`;

const countUnread = (rows: Map<string, { t: ThreadItem }>, pending: Set<string>) =>
  [...rows].filter(([key, r]) => r.t.unread && !pending.has(key)).length;
const countRead = (rows: Map<string, { t: ThreadItem }>, pending: Set<string>) =>
  [...rows].filter(([key, r]) => !r.t.unread && !pending.has(key)).length;

const LEFT_MAIL_CAP = 5;

function leftCardAction(className: string, label: string, svg: string, run: (btn: HTMLButtonElement) => void) {
  const btn = tag("button", `left-item-act ${className}`);
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.innerHTML = svg;
  btn.onclick = (e) => {
    e.stopPropagation();
    run(btn);
  };
  return btn;
}

function drawLeftMailCards() {
  const host = $("left-mail-cards");
  const unread = [...rows]
    .filter(([key, r]) => r.t.unread && !pending.has(key))
    .map(([, r]) => r)
    .sort((a, b) => b.t.dateMs - a.t.dateMs)
    .slice(0, LEFT_MAIL_CAP);
  if (!unread.length) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    ...unread.map(({ t, li }) => {
      const card = tag("div", "left-item-card");
      const open = tag("button", "left-item-open");
      open.type = "button";
      const head = tag("span", "left-item-head");
      head.append(span("left-item-title", t.fromName || t.fromAddress), span("left-item-date", formatDate(t.dateMs)));
      open.append(head, span("left-item-sub", t.subject || "(件名なし)"));
      open.onclick = () => setScreen("mail", undefined, () => openThread(t, li));
      const actions = tag("div", "left-item-actions");
      actions.append(
        leftCardAction("left-mail-read", "既読にする", CHECK_SVG, (btn) => {
          const box = li.querySelector<HTMLInputElement>(".read-box")!;
          if (box.disabled) return;
          btn.disabled = true;
          void sendRead(t, li, true, box).finally(() => {
            btn.disabled = false;
          });
        }),
        leftCardAction("left-mail-archive", "アーカイブ", ARCHIVE_FLAT_SVG, () => removeRow("archive", t.account, t.id, li)),
        leftCardAction("left-mail-trash danger", "ゴミ箱へ移動", TRASH_SVG, () => removeRow("trash", t.account, t.id, li)),
      );
      card.append(open, actions);
      return card;
    }),
  );
}

let badge = 0;
let readBadge = 0;
export function updateBadge() {
  const count = countUnread(rows, pending);
  const read = countRead(rows, pending);
  drawLeftMailCards();
  if (count === badge && read === readBadge) return;
  const unreadChanged = count !== badge;
  badge = count;
  readBadge = read;
  if (unreadChanged) {
    setNavCount("nav-mail", count, "受信トレイ", "未読");
    syncMarkAll();
  }
  const readEl = $("nav-mail").querySelector<HTMLElement>(".nav-count-read")!;
  readEl.hidden = read === 0;
  readEl.textContent = read > 99 ? "99+" : String(read);
  const parts: string[] = [];
  if (count > 0) parts.push(`未読 ${count} 件`);
  if (read > 0) parts.push(`既読 ${read} 件`);
  $("nav-mail").setAttribute("aria-label", parts.length ? `受信トレイ（${parts.join("・")}）` : "受信トレイ");
}

let markAllBusy = false;
function syncMarkAll() {
  $("unread-heading").hidden = badge === 0;
  $("unread-count").textContent = String(badge);
  $<HTMLButtonElement>("mail-mark-all").disabled = markAllBusy;
}

let lastMarked: string[] = [];
const MARK_PARALLEL = 4;

async function pool<T>(items: T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// The rows change first; a row whose request fails goes back and the failures are reported once.
// The read box of a row stays disabled while its request is on its way, so that a sync leaves the row as it is (as for a single toggle).
async function markRows(list: { t: ThreadItem; li: HTMLLIElement }[], read: boolean) {
  const boxes = list.map(({ t, li }) => {
    const box = li.querySelector<HTMLInputElement>(".read-box")!;
    box.disabled = true;
    setReadState(t, li, read);
    return box;
  });
  updateBadge();
  const done: string[] = [];
  const failed: unknown[] = [];
  let relogin = false;
  await pool(
    list.map((r, i) => ({ ...r, box: boxes[i] })),
    MARK_PARALLEL,
    async ({ t, li, box }) => {
      try {
        const ok = await invoke("set_read", { account: t.account, id: t.id, read });
        if (ok === null) {
          relogin = true;
          setReadState(t, li, !read);
        } else {
          done.push(rowKey(t));
        }
      } catch (e) {
        setReadState(t, li, !read);
        failed.push(e);
      } finally {
        box.disabled = false;
      }
    },
  );
  updateBadge();
  if (failed.length) showFailure("inbox-rows", `${failed.length} 件を更新できませんでした: ${failed[0]}`);
  if (relogin) load();
  return done;
}

export async function markAllRead() {
  if (markAllBusy) return;
  const targets = [...rows]
    .filter(([key, r]) => r.t.unread && !pending.has(key) && !r.li.querySelector<HTMLInputElement>(".read-box")!.disabled)
    .map(([, r]) => r);
  if (!targets.length) return;
  markAllBusy = true;
  syncMarkAll();
  const done = await markRows(targets, true);
  markAllBusy = false;
  syncMarkAll();
  lastMarked = done;
  if (done.length) toast(`${done.length} 件を既読にしました`, { label: "元に戻す", run: undoMarkAll });
}

async function undoMarkAll() {
  const list = lastMarked.flatMap((key) => rows.get(key) ?? []);
  lastMarked = [];
  if (markAllBusy || !list.length) return;
  markAllBusy = true;
  syncMarkAll();
  const done = await markRows(list, false);
  markAllBusy = false;
  syncMarkAll();
  if (done.length) toast("元に戻しました");
}

export function place(li: HTMLLIElement, unread: boolean) {
  const list = $(unread ? "unread-threads" : "read-threads");
  const next = [...list.children].find((c) => Number((c as HTMLElement).dataset.dateMs) < Number(li.dataset.dateMs));
  list.insertBefore(li, next || null);
}

export function setReadState(t: ThreadItem, li: HTMLLIElement, read: boolean) {
  const moves = li.isConnected && li.classList.contains("unread") === read;
  t.unread = !read;
  li.classList.toggle("unread", !read);
  if (moves) place(li, !read);
  const box = li.querySelector<HTMLInputElement>(".read-box")!;
  box.checked = read;
  box.setAttribute("aria-label", read ? "未読にする" : "既読にする");
}

async function sendRead(t: ThreadItem, li: HTMLLIElement, read: boolean, control: HTMLInputElement) {
  // The row moves to the other section, which drops the focus; keyboard users keep it on the control.
  const focused = document.activeElement === control;
  control.disabled = true;
  try {
    const done = await invoke("set_read", { account: t.account, id: t.id, read });
    if (done === null) return load();
    setReadState(t, li, read);
  } catch (e) {
    setReadState(t, li, !t.unread);
    showFailure("inbox-rows", e);
  } finally {
    control.disabled = false;
    if (focused && control.isConnected) control.focus();
    updateBadge();
  }
}

function readBox(t: ThreadItem, li: HTMLLIElement) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "read-box";
  box.onclick = (e) => e.stopPropagation();
  box.onchange = () => sendRead(t, li, box.checked, box);
  return box;
}

// Shown in place of the date on hover; it must not open the thread. Also the row buttons of the Todo list.
export function rowButton(className: string, label: string, svg: string, action: (button: HTMLButtonElement) => void) {
  const button = document.createElement("button");
  button.className = `row-btn ${className}`;
  button.setAttribute("aria-label", label);
  button.innerHTML = svg;
  button.onclick = (e) => {
    e.stopPropagation();
    action(button);
  };
  return button;
}

export function row(t: ThreadItem) {
  const li = document.createElement("li");
  li.dataset.dateMs = String(t.dateMs);
  const subject = span("subject", t.subject || "(件名なし)");
  subject.append(span("snippet", ` — ${unescapeHtml(t.snippet)}`));
  li.onclick = () => openThread(t, li);
  const name = t.fromName || t.fromAddress;
  const avatar = span("avatar", initials(name));
  avatar.style.background = avatarColor(name);
  const dot = span("account-dot", "");
  dot.style.background = avatarColor(t.account);
  dot.title = t.account;
  avatar.append(dot);
  const trail = span("trail", "");
  const actions = span("row-actions", "");
  actions.append(
    rowButton("archive-row", "アーカイブ", CHECK_SVG, () => removeRow("archive", t.account, t.id, li)),
    rowButton("trash-row", "ゴミ箱へ移動", $("trash").innerHTML, () => removeRow("trash", t.account, t.id, li)),
  );
  trail.append(span("date", formatDate(t.dateMs)), actions);
  li.append(readBox(t, li), span("unread-dot", ""), avatar, span("from", name), subject, trail);
  setReadState(t, li, !t.unread);
  applyTabClasses(li, rowKey(t));
  return li;
}
