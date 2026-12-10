// The same event is told by its title, time text and account, so an event whose time or title changed is a different one and the popover closes.
import type { Info } from "./bindings/Info";
import { $, composing, tag } from "./dom.js";
import type { PopoutTab } from "./bindings/PopoutTab";
import { CHECK_SVG, CLOSE_SVG, COPY_SVG, EDIT_SVG, LINES_SVG, MEET_SVG, PEOPLE_SVG, PIN_SVG, POPOUT_SVG, TRASH_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { addDays, isoDate } from "./format.js";
import { htmlText, linkify } from "./mail-text.js";
import { openMenu } from "./menu.js";
import { focusPopout, popOut } from "./orca-popout.js";
import { closeCreate, eventChanged, openEdit, writeRelogin } from "./calendar-create.js";
import { consumeDragged } from "./calendar-drag.js";
import { showFailure } from "./error-card.js";

const GAP = 8;

// An unknown answer (not an attendee) shows none.
const RESPONSE_LABEL: Record<string, [string, string]> = {
  accepted: ["ok", "承諾"],
  tentative: ["warn", "未定"],
  needsAction: ["warn", "未回答"],
  declined: ["off", "辞退"],
};

interface Target {
  info: Info;
  color: string;
  node: HTMLElement;
  day: number;
  // A day of the week that holds the event: the window of the event reads that week (A-46).
  date: string;
}

let targets: Target[] = [];
// What it was built from, to skip a rebuild when a redraw changes nothing.
let open: { target: Target; pop: HTMLElement; built: string; scrollTop: number } | null = null;

const keyOf = (i: Info) => `${i.summary}\n${i.whenText}\n${i.account}`;
const builtOf = (t: Target) => JSON.stringify([t.info, t.color]);

export function startEvents() {
  targets = [];
}

export const eventWindowOf = (i: Pick<Info, "account" | "calendarId" | "eventId">) => `cal:${i.account}/${i.calendarId}/${i.eventId}`;

// An event that a cache of an older version kept has no ids, and a window could not find it again.
const hasIds = (i: Info) => i.calendarId !== "" && i.eventId !== "";

function popOutEvent({ info: i, date }: Target) {
  closeDetail();
  const tab = eventWindowOf(i);
  if (focusPopout(tab)) return;
  const entry: PopoutTab = { tab, project: "calendar", title: i.summary || "(件名なし)", status: "done", label: "", environment: null, files: null, content: { kind: "calendarEvent", account: i.account, calendarId: i.calendarId, eventId: i.eventId, date } };
  void popOut(entry);
}

export function bindEvent(node: HTMLElement, info: Info, color: string, day: number, weekStart: string) {
  const target = { info, color, node, day, date: isoDate(addDays(weekStart, day)) };
  targets.push(target);
  node.onclick = () => {
    if (consumeDragged()) return;
    open?.target.node === node ? closeDetail(true) : show(target);
  };
  // The windows are made from the main window's screens only (the windows of a tab have no table of windows).
  if (document.body.id === "popout" || !hasIds(info)) return;
  node.oncontextmenu = (e) => {
    e.preventDefault();
    closeDetail();
    openMenu(node, [{ label: "別ウィンドウで開く", color: "", icon: POPOUT_SVG, current: false, pick: () => popOutEvent(target) }], { at: { x: e.clientX, y: e.clientY } });
  };
}

export function eventTarget(account: string, calendarId: string, eventId: string) {
  return targets.find((t) => t.info.eventId === eventId && t.info.calendarId === calendarId && t.info.account === account);
}

export function eventNode(info: Info) {
  return targets.find((t) => t.info.eventId === info.eventId && t.info.calendarId === info.calendarId && t.info.account === info.account)?.node;
}

export function endEvents() {
  if (!open) return;
  const key = keyOf(open.target.info);
  // The item on the same day first: a multi-day event has an item per day with the same key.
  const same = targets.filter((t) => keyOf(t.info) === key);
  const target = same.find((t) => t.day === open?.target.day) ?? same[0];
  if (!target) return closeDetail();
  const built = builtOf(target);
  if (built !== open.built) {
    const focused = open.pop.contains(document.activeElement);
    const pop = build(target);
    open.pop.replaceWith(pop);
    open.pop = pop;
    open.built = built;
    if (focused) pop.focus({ preventScroll: true });
  }
  open.target = target;
  open.scrollTop = $("cal-scroll").scrollTop;
  target.node.classList.add("selected");
  place(open.pop, target.node);
}

export function closeDetail(restoreFocus = false) {
  if (!open) return;
  const { target, pop } = open;
  open = null;
  target.node.classList.remove("selected");
  pop.remove();
  if (restoreFocus && target.node.isConnected) target.node.focus({ preventScroll: true });
}

function show(target: Target) {
  closeDetail();
  closeCreate();
  const pop = build(target);
  open = { target, pop, built: builtOf(target), scrollTop: $("cal-scroll").scrollTop };
  target.node.classList.add("selected");
  place(pop, target.node);
  pop.focus({ preventScroll: true });
}

export function row(icon: string, content: Node) {
  const r = tag("div", "cal-pop-row");
  r.insertAdjacentHTML("beforeend", icon);
  r.append(content);
  return r;
}

export function calPop(opts: { className?: string; label: string; title: Node[]; onClose: () => void; bar?: HTMLElement }) {
  const pop = tag("div", opts.className ? `pop cal-pop ${opts.className}` : "pop cal-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", opts.label);
  pop.tabIndex = -1;
  const close = tag("button", "icon-btn");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  close.setAttribute("aria-label", "閉じる");
  close.onclick = opts.onClose;
  const title = tag("div", "cal-pop-title");
  title.append(...opts.title);
  const head = tag("div", "cal-pop-head");
  head.append(tag("span", "cal-pop-dot"), title);
  if (opts.bar) opts.bar.append(close);
  else head.append(close);
  const foot = tag("div", "cal-pop-foot");
  return { pop, head, foot, close };
}

function meetBlock(url: string) {
  const join = tag("a", "text-btn primary meet-join");
  join.href = url;
  join.insertAdjacentHTML("beforeend", MEET_SVG);
  join.append("Meet に参加");
  const copy = tag("button", "icon-btn");
  copy.type = "button";
  copy.innerHTML = COPY_SVG;
  copy.setAttribute("aria-label", "URL をコピー");
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      copy.innerHTML = CHECK_SVG;
      setTimeout(() => (copy.innerHTML = COPY_SVG), 2000);
    } catch (err) {
      showFailure("calendar-detail", err);
    }
  };
  const line = tag("div", "cal-pop-url");
  line.append(tag("span", "", url.replace(/^https:\/\//, "")), copy);
  const block = tag("div", "cal-pop-meet");
  block.append(join, line);
  return block;
}

// HTML goes through the mail summary's HTML-to-text, and nothing of it is inserted as markup.
function descriptionBlock(description: string) {
  const box = tag("div", "cal-pop-desc");
  // A plain-text "<https://example.com/a>" is a tag to the HTML parser and would vanish with its URL, so the brackets go first.
  box.append(...linkify(htmlText(description.replace(/<(https?:\/\/[^\s<>]+)>/g, "$1"), true)));
  return box;
}

function confirmDelete(pop: HTMLElement, i: Info) {
  // The trash is still in the head while the confirmation is shown: pressing it again changes nothing.
  if (pop.querySelector(".cal-pop-confirm")) return;
  const rows = [...pop.children].slice(1);
  const box = tag("div", "cal-pop-confirm");
  box.append(tag("p", "", `「${i.summary || "(件名なし)"}」を削除します。元に戻せません。`));
  if (i.guests.length > 0) box.append(tag("p", "", "ゲストに取り消しが届きます。"));
  const yes = tag("button", "text-btn danger", "削除");
  const no = tag("button", "text-btn", "キャンセル");
  yes.type = no.type = "button";
  no.onclick = () => {
    box.remove();
    pop.append(...rows);
    pop.focus({ preventScroll: true });
  };
  yes.onclick = async () => {
    yes.disabled = no.disabled = true;
    try {
      const gone = await invoke("calendar_delete_event", { account: i.account, calendarId: i.calendarId, eventId: i.eventId });
      if (gone === null) {
        // The account has not granted the permission to change events yet: log in again.
        writeRelogin(i.account, `${i.account} は予定を削除するため再ログインが必要です`);
        return;
      }
      // Another event's detail may be open by now: only this one is closed.
      if (pop.isConnected) closeDetail();
      eventChanged();
    } catch (e) {
      showFailure("calendar-delete", e);
    } finally {
      yes.disabled = no.disabled = false;
    }
  };
  const foot = tag("div", "cal-pop-foot");
  foot.append(no, yes);
  box.append(foot);
  for (const r of rows) r.remove();
  pop.append(box);
  no.focus({ preventScroll: true });
}

export function detailTitle(i: Info) {
  const nodes: Node[] = [tag("h2", "", i.summary || "(件名なし)")];
  if (i.whenText) nodes.push(tag("div", "cal-pop-when", i.whenText));
  return nodes;
}

// What the popover and the window of an event (C-2, A-46) show under the title: the Meet link, the place, the description, the guests, and the foot with the calendar and the answer.
export function detailRows(i: Info) {
  const rows: HTMLElement[] = [];
  if (i.meetUrl) rows.push(meetBlock(i.meetUrl));
  if (i.location) rows.push(row(PIN_SVG, tag("span", "", i.location)));
  if (i.description) rows.push(row(LINES_SVG, descriptionBlock(i.description)));
  if (i.attendees > 0) rows.push(row(PEOPLE_SVG, tag("div", "", `参加者 ${i.attendees}人（承諾 ${i.accepted}）`)));
  const foot = tag("div", "cal-pop-foot");
  foot.append(tag("span", "cal-pop-cal", [i.calendar, i.account].filter(Boolean).join(" ・ ")));
  const label = RESPONSE_LABEL[i.response];
  if (label) foot.append(tag("span", `status ${label[0]}`, label[1]));
  rows.push(foot);
  return rows;
}

function build({ info: i, color, node }: Target) {
  const { pop, head, close } = calPop({
    label: i.summary || "(件名なし)",
    title: detailTitle(i),
    onClose: () => closeDetail(true),
  });
  pop.style.setProperty("--c", color);
  if (i.editable) {
    const edit = tag("button", "icon-btn");
    edit.type = "button";
    edit.innerHTML = EDIT_SVG;
    edit.setAttribute("aria-label", "編集");
    edit.onclick = () => {
      // The week may have been drawn again since this popover was built: the event's node is the one of the draw now.
      const current = open?.target.node ?? node;
      closeDetail();
      openEdit(i, color, current);
    };
    const del = tag("button", "icon-btn");
    del.type = "button";
    del.innerHTML = TRASH_SVG;
    del.setAttribute("aria-label", "削除");
    del.onclick = () => confirmDelete(pop, i);
    close.before(edit, del);
  }
  pop.append(head, ...detailRows(i));
  return pop;
}

export function place(pop: HTMLElement, node: HTMLElement) {
  // Not appended again when it is already there: a move would drop the focus inside it.
  if (!pop.isConnected) document.body.append(pop);
  pop.style.maxHeight = `${innerHeight - 2 * GAP}px`;
  const r = node.getBoundingClientRect();
  const right = r.right + GAP;
  const left = right + pop.offsetWidth <= innerWidth - GAP ? right : Math.max(GAP, r.left - GAP - pop.offsetWidth);
  pop.style.left = `${left}px`;
  pop.style.top = `${Math.max(GAP, Math.min(r.top, innerHeight - pop.offsetHeight - GAP))}px`;
}

export function initCalendarDetail() {
  // A press on an event is the event's own (it switches or closes).
  document.addEventListener("pointerdown", (e) => {
    if (open && !(e.target as Element).closest(".cal-pop, .cal-event, .cal-chip")) closeDetail();
  });
  document.addEventListener("keydown", (e) => {
    if (open && e.key === "Escape" && !composing(e)) closeDetail(true);
  });
  // Only a real scroll: the browser scrolls the event into view before a press, and its scroll event can arrive after the popover opened.
  $("cal-scroll").addEventListener("scroll", () => {
    if (open && $("cal-scroll").scrollTop !== open.scrollTop) closeDetail();
  });
  window.addEventListener("resize", () => closeDetail());
}
