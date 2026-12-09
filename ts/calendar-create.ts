// A scroll or a resize of the week moves the popover with the draft instead of closing it, so that what was written stays.
import type { Info } from "./bindings/Info";
import type { NewEvent } from "./bindings/NewEvent";
import { reloginAccount } from "./calendar-login.js";
import { closeDetail, eventNode, eventTarget, place, row } from "./calendar-detail.js";
import { $, composing, tag } from "./dom.js";
import { setNotice, showFailure } from "./error-card.js";
import { addDays, avatarColor, hhmm, isoDate, pad2, WEEKDAYS } from "./format.js";
import { CLOCK_SVG, CLOSE_SVG, DATE_SVG, GRIP_SVG, LINES_SVG, MEET_SVG, PEOPLE_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import type { Fields as BridgeFields } from "./screen-bridge.js";

// Keep in step with MIN_EVENT_MIN in calendar.ts.
const MIN_DRAFT_MIN = 20;
const TIME_STEP = 15;
const POP_GAP = 8;

interface Choice {
  account: string;
  id: string;
  name: string;
  color: string | null;
  shown: boolean;
}

interface Fields {
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  color: string;
}

interface Owned {
  list: Choice[];
  needsLogin: string[];
  failed: Record<string, string>;
}

let owned: Promise<Owned> | null = null;
// A login or a removal of an account makes the kept list stale, and the cards that ask for a login to write (`writeRelogin`) no longer hold.
export function forgetOwnedCalendars() {
  owned = null;
  for (const key of writeLogins) setNotice(key, null);
  writeLogins.clear();
}
function readOwned() {
  owned ??= invoke("calendar_owned")
    .then((read) => {
      const list = read.accounts.flatMap((a) => a.calendars.map((c) => ({ account: a.account, id: c.id, name: c.name, color: c.color, shown: c.shown })));
      if (list.length === 0) owned = null;
      return { list, needsLogin: read.needsLogin, failed: read.failed };
    })
    .catch((e) => {
      owned = null;
      throw e;
    });
  return owned;
}

// `form` is JSON (see `form_fields` in calendar.rs).
export const formNames = ["form", "description"] as const;

interface Wanted {
  eventId: string;
  account: string;
  calendarId: string;
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  guests: string[];
  meet: boolean;
}

function defaultChoice(list: Choice[]) {
  const pool = list.some((c) => c.shown) ? list.filter((c) => c.shown) : list;
  return pool.find((c) => c.account === pool[0].account && c.id === c.account) ?? pool[0];
}

const writeLogins = new Set<string>();

export function writeRelogin(account: string, text: string) {
  const key = `calendar-write:relogin:${account}`;
  writeLogins.add(key);
  setNotice(key, { text, warn: true, actions: [{ label: "再ログイン", run: (button) => reloginAccount(account, button) }] });
}

const colorOf = (c: Choice) => c.color || avatarColor(c.account);

interface Editing {
  info: Info;
  node: HTMLElement;
  color: string;
}
let open: { pop: HTMLElement; fields: () => Fields; edit: Editing | null; moved: boolean } | null = null;
let shownWeek = "";
let onChanged: () => void = () => {};

interface Initial {
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  guests: string[];
  meet: boolean;
  description: string;
}

export function eventChanged() {
  onChanged();
}

function parseTime(t: string) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return Number.NaN;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : Number.NaN;
}

function hhmm2(min: number) {
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}

function normalizeTime(raw: string) {
  const s = raw.trim();
  const compact = /^(\d{2})(\d{2})$/.exec(s);
  const candidate = compact ? `${compact[1]}:${compact[2]}` : s;
  const min = parseTime(candidate);
  return Number.isNaN(min) ? s : hhmm2(min);
}

// NaN for a date that is not one.
const dayOf = (date: string) => Math.round((addDays(date, 0).getTime() - addDays(shownWeek, 0).getTime()) / 86400000);

function formatSummaryDate(iso: string) {
  const d = addDays(iso, 0);
  if (Number.isNaN(d.getTime())) return iso;
  const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}年`;
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 (${WEEKDAYS[d.getDay()]})`;
}

function formatDuration(minutes: number) {
  if (minutes < 60) return `${minutes}分`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

// The week's draw drops it, so it is drawn again with the week.
function drawDraft() {
  for (const n of document.querySelectorAll(".cal-draft")) n.remove();
  if (!open || open.edit) return;
  const f = open.fields();
  const name = f.title || "(件名なし)";
  const first = dayOf(f.startDate);
  let anchor: HTMLElement | undefined;
  if (f.allDay) {
    const last = dayOf(f.endDate);
    for (let i = Math.max(0, first); i <= Math.min(6, last); i++) {
      const chip = tag("div", "cal-draft cal-draft-chip", name);
      chip.style.setProperty("--c", f.color);
      $("cal-allday").children[i + 1].append(chip);
      anchor ??= chip;
    }
  } else if (first >= 0 && first <= 6) {
    const start = parseTime(f.startTime);
    const end = f.endDate === f.startDate ? parseTime(f.endTime) : 1440;
    if (!Number.isNaN(start) && !Number.isNaN(end)) {
      const length = Math.max(end - start, MIN_DRAFT_MIN);
      const box = tag("div", "cal-draft");
      box.style.setProperty("--c", f.color);
      box.style.setProperty("--s", String(start));
      box.style.setProperty("--d", String(length));
      box.append(tag("div", "", name));
      if (length >= 45) box.append(tag("div", "cal-draft-time", `${hhmm(start)} - ${hhmm(start + length)}`));
      $("cal-body").children[first + 1].append(box);
      anchor = box;
    }
  }
  if (anchor && !open.moved) place(open.pop, anchor);
}

export function redrawDraft(weekStart: string) {
  shownWeek = weekStart;
  if (open?.edit) return followEdit(open.edit);
  drawDraft();
}

function followEdit(edit: Editing) {
  const node = eventNode(edit.info);
  if (!node) return closeCreate();
  edit.node = node;
  node.classList.add("selected");
  if (open && !open.moved) place(open.pop, node);
}

export function closeCreate() {
  if (!open) return;
  open.edit?.node.classList.remove("selected");
  open.pop.remove();
  open = null;
  for (const n of document.querySelectorAll(".cal-draft")) n.remove();
}

const dateField = (label: string, value: string) => {
  const input = tag("input", "cal-create-date");
  input.type = "date";
  input.value = value;
  input.setAttribute("aria-label", label);
  return input;
};
const timeField = (label: string, value: string) => {
  const input = tag("input", "cal-create-time");
  input.type = "text";
  input.value = value;
  input.autocomplete = "off";
  input.setAttribute("aria-label", label);
  return input;
};
const clock = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const moment = (date: string, time: string) => {
  const min = parseTime(time);
  if (Number.isNaN(min)) return new Date(Number.NaN);
  return new Date(`${date}T${hhmm2(min)}`);
};

// Rust reads RFC 3339 with the offset of that moment; a missing part is empty, which Rust answers with an error.
export function rfc3339(date: string, time: string) {
  const min = parseTime(time);
  if (Number.isNaN(min)) return "";
  const hh = hhmm2(min);
  const at = new Date(`${date}T${hh}`);
  if (Number.isNaN(at.getTime())) return "";
  const offset = -at.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  return `${date}T${hh}:00${sign}${pad2(Math.floor(Math.abs(offset) / 60))}:${pad2(Math.abs(offset) % 60)}`;
}

export function openCreate(weekStart: string, day: number, allDay: boolean, startMin: number, endMin?: number) {
  const date = isoDate(addDays(weekStart, day));
  const start = new Date(addDays(date, 0).getTime());
  start.setMinutes(startMin);
  const end = new Date(addDays(date, 0).getTime());
  end.setMinutes(endMin ?? startMin + 60);
  shownWeek = weekStart;
  openForm(
    {
      title: "",
      allDay,
      startDate: date,
      startTime: clock(start),
      endDate: allDay ? date : isoDate(end),
      endTime: clock(end),
      guests: [],
      meet: false,
      description: "",
    },
    null,
  );
}

// A timed event's RFC 3339 time is shown in this Mac's zone.
function whenOf(allDay: boolean, start: string, end: string) {
  const from = new Date(start);
  const to = new Date(end);
  return {
    allDay,
    startDate: allDay ? start : isoDate(from),
    startTime: allDay ? "00:00" : clock(from),
    endDate: allDay ? end : isoDate(to),
    endTime: allDay ? "00:00" : clock(to),
  };
}

// A `wanted` with no `description` keeps the event's description.
export function openEdit(info: Info, color: string, node: HTMLElement, wanted?: Wanted, description?: string) {
  openForm(
    wanted
      ? { title: wanted.title, ...whenOf(wanted.allDay, wanted.start, wanted.end), guests: wanted.guests, meet: wanted.meet, description: description ?? info.description ?? "" }
      : { title: info.summary, ...whenOf(info.allDay, info.start, info.end), guests: info.guests, meet: info.meetUrl !== null, description: info.description ?? "" },
    { info, node, color },
  );
}

// It saves nothing; a text it cannot take is a thrown error with a Japanese message (C-6).
export function writeForm(fields: BridgeFields) {
  let wanted: Wanted;
  try {
    wanted = JSON.parse(fields.form ?? "");
  } catch {
    throw new Error("欄 form は JSON の文にしてください");
  }
  const text = (v: unknown) => typeof v === "string";
  if (!wanted || ![wanted.eventId, wanted.account, wanted.calendarId, wanted.title, wanted.start, wanted.end].every(text) || typeof wanted.allDay !== "boolean" || typeof wanted.meet !== "boolean" || !Array.isArray(wanted.guests)) {
    throw new Error("欄 form に eventId、account、calendarId、title、allDay、start、end、guests、meet がそろっていません");
  }
  const description = fields.description;
  if (wanted.eventId === "") {
    openForm({ title: wanted.title, ...whenOf(wanted.allDay, wanted.start, wanted.end), guests: wanted.guests.map(String), meet: wanted.meet, description: description ?? "" }, null, { account: wanted.account, id: wanted.calendarId });
    return;
  }
  const target = eventTarget(wanted.account, wanted.calendarId, wanted.eventId);
  if (!target) throw new Error("その予定は、今カレンダーに出ている週にありません。予定のある週を出してから、もう一度試してください");
  openEdit(target.info, target.color, target.node, { ...wanted, guests: wanted.guests.map(String) }, description);
}

function bindPopDrag(bar: HTMLElement, pop: HTMLElement, onMoved: () => void) {
  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = pop.getBoundingClientRect();
    const onMove = (me: PointerEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      onMoved();
      const left = Math.max(POP_GAP, Math.min(rect.left + dx, innerWidth - pop.offsetWidth - POP_GAP));
      const top = Math.max(POP_GAP, Math.min(rect.top + dy, innerHeight - pop.offsetHeight - POP_GAP));
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

function openForm(init: Initial, edit: Editing | null, calendar: { account: string; id: string } | null = null) {
  closeDetail();
  closeCreate();

  const pop = tag("div", "pop cal-pop cal-create");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", edit ? "予定を編集" : "新しい予定");
  pop.tabIndex = -1;

  const grip = tag("span", "cal-create-grip");
  grip.innerHTML = GRIP_SVG;
  grip.setAttribute("aria-hidden", "true");
  const close = tag("button", "icon-btn");
  close.type = "button";
  close.innerHTML = CLOSE_SVG;
  close.setAttribute("aria-label", "閉じる");
  close.onclick = () => closeCreate();
  const bar = tag("div", "cal-create-bar");
  bar.append(grip, close);

  const title = tag("input", "cal-create-title");
  title.type = "text";
  title.value = init.title;
  title.placeholder = "タイトルを追加";
  title.setAttribute("aria-label", "タイトル");
  title.autocomplete = "off";
  const dot = tag("span", "cal-pop-dot");
  const titleBox = tag("div", "cal-pop-title");
  titleBox.append(title);
  const head = tag("div", "cal-pop-head");
  head.append(dot, titleBox);

  const startDate = dateField("開始日", init.startDate);
  const startTime = timeField("開始時刻", init.startTime);
  const endDate = dateField("終了日", init.endDate);
  const endTime = timeField("終了時刻", init.endTime);
  const startMenu = tag("div", "cal-create-time-menu");
  startMenu.setAttribute("role", "listbox");
  startMenu.hidden = true;
  const endMenu = tag("div", "cal-create-time-menu");
  endMenu.setAttribute("role", "listbox");
  endMenu.hidden = true;
  const startTimeWrap = tag("div", "cal-create-time-wrap");
  startTimeWrap.append(startTime, startMenu);
  const endTimeWrap = tag("div", "cal-create-time-wrap");
  endTimeWrap.append(endTime, endMenu);
  const dash = tag("span", "cal-create-dash", "–");

  const allDayBox = document.createElement("input");
  allDayBox.type = "checkbox";
  allDayBox.checked = init.allDay;
  const allDayLabel = tag("label", "cal-create-allday");
  allDayLabel.append(allDayBox, "終日");

  const whenSummary = tag("button", "cal-create-when-summary");
  whenSummary.type = "button";
  whenSummary.setAttribute("aria-label", "日時を変更");

  const startLine = tag("div", "cal-create-when");
  startLine.append(startDate, startTimeWrap, dash, endTimeWrap, endDate);
  const whenEdit = tag("div", "cal-create-when-edit");
  whenEdit.hidden = true;
  whenEdit.append(startLine, allDayLabel);

  const when = tag("div", "cal-create-col");
  when.append(whenSummary, whenEdit);

  const closeMenus = () => {
    startMenu.hidden = true;
    endMenu.hidden = true;
  };
  const openTimeMenu = (menu: HTMLElement, input: HTMLInputElement, isEnd: boolean) => {
    closeMenus();
    const sMin = parseTime(startTime.value);
    const sameDay = startDate.value === endDate.value && !Number.isNaN(sMin);
    const from = isEnd && sameDay ? sMin + TIME_STEP : 0;
    const current = normalizeTime(input.value);
    const buttons: HTMLButtonElement[] = [];
    for (let m = from; m < 24 * 60; m += TIME_STEP) {
      const label = hhmm2(m);
      const opt = tag("button", `cal-create-time-opt${label === current ? " selected" : ""}`);
      opt.type = "button";
      opt.setAttribute("role", "option");
      opt.append(tag("span", "", label));
      if (isEnd && sameDay) opt.append(tag("span", "cal-create-time-dur", `(${formatDuration(m - sMin)})`));
      opt.onpointerdown = (e) => {
        e.preventDefault();
        input.value = label;
        if (isEnd) endChanged();
        else startChanged();
        closeMenus();
      };
      buttons.push(opt);
    }
    if (buttons.length === 0) return;
    menu.replaceChildren(...buttons);
    menu.hidden = false;
    const active = menu.querySelector<HTMLElement>(".selected");
    if (active) active.scrollIntoView({ block: "nearest" });
  };
  startTime.onfocus = () => openTimeMenu(startMenu, startTime, false);
  startTime.onclick = () => openTimeMenu(startMenu, startTime, false);
  endTime.onfocus = () => openTimeMenu(endMenu, endTime, true);
  endTime.onclick = () => openTimeMenu(endMenu, endTime, true);
  startTime.onblur = () => {
    startTime.value = normalizeTime(startTime.value);
    startChanged();
    startMenu.hidden = true;
  };
  endTime.onblur = () => {
    endTime.value = normalizeTime(endTime.value);
    endChanged();
    endMenu.hidden = true;
  };
  const handleTimeKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && (!startMenu.hidden || !endMenu.hidden)) {
      e.stopPropagation();
      closeMenus();
    }
  };
  startTime.onkeydown = handleTimeKey;
  endTime.onkeydown = handleTimeKey;

  whenSummary.onclick = () => {
    whenSummary.hidden = true;
    whenEdit.hidden = false;
    (allDayBox.checked ? startDate : startTime).focus({ preventScroll: true });
  };

  // Rust checks the addresses when the event is saved.
  const guests = [...init.guests];
  const guestInput = tag("input", "");
  guestInput.type = "text";
  guestInput.placeholder = "ゲストを追加";
  guestInput.setAttribute("aria-label", "ゲスト");
  guestInput.autocomplete = "off";
  const guestField = tag("div", "cal-create-guests");
  guestField.append(guestInput);
  const drawGuests = () => {
    for (const chip of guestField.querySelectorAll(".mail-reply-chip")) chip.remove();
    for (const [i, address] of guests.entries()) {
      const chip = tag("span", "mail-reply-chip");
      chip.title = address;
      const remove = tag("button", "icon-btn mail-reply-chip-x");
      remove.type = "button";
      remove.setAttribute("aria-label", `${address} を外す`);
      remove.innerHTML = CLOSE_SVG;
      remove.onclick = () => {
        guests.splice(i, 1);
        drawGuests();
      };
      chip.append(tag("span", "", address), remove);
      guestField.insertBefore(chip, guestInput);
    }
  };
  const commitGuest = () => {
    const text = guestInput.value.replace(/[,;]+$/, "").trim();
    guestInput.value = "";
    if (!text || guests.some((g) => g.toLowerCase() === text.toLowerCase())) return;
    guests.push(text);
    drawGuests();
  };
  guestInput.onkeydown = (e) => {
    if (e.key === "Enter" && !composing(e)) {
      e.preventDefault();
      commitGuest();
    }
  };
  // A comma ends the address whichever way it came into the field (typed, pasted or inserted by an input method), so it is read from the text, not from the key.
  guestInput.oninput = (e) => {
    if (!(e as InputEvent).isComposing && guestInput.value.endsWith(",")) commitGuest();
  };
  guestInput.onblur = commitGuest;

  let meet = init.meet;
  const meetBox = tag("div", "cal-create-meet");
  const drawMeet = (focus: boolean) => {
    if (meet) {
      const card = tag("div", "cal-create-card");
      const remove = tag("button", "icon-btn");
      remove.type = "button";
      remove.innerHTML = CLOSE_SVG;
      remove.setAttribute("aria-label", "Meet を外す");
      remove.onclick = () => {
        meet = false;
        drawMeet(true);
      };
      card.append(tag("span", "", "Google Meet"), remove);
      meetBox.replaceChildren(card);
      if (focus) remove.focus({ preventScroll: true });
    } else {
      const add = tag("button", "text-btn cal-create-meet-add", "Google Meet のビデオ会議を追加");
      add.type = "button";
      add.onclick = () => {
        meet = true;
        drawMeet(true);
      };
      meetBox.replaceChildren(add);
      if (focus) add.focus({ preventScroll: true });
    }
  };
  drawMeet(false);

  const description = tag("textarea", "cal-create-desc");
  description.placeholder = "説明を追加";
  description.setAttribute("aria-label", "説明");
  description.value = init.description;
  description.rows = 3;

  let choices: Choice[] = [];
  const select = tag("select", "cal-create-calendar");
  select.setAttribute("aria-label", "カレンダー");
  select.disabled = true;
  const calDot = tag("span", "cal-create-cal-dot");
  const calWrap = tag("div", "cal-create-cal-wrap");
  calWrap.append(calDot, select);
  const chosen = () => choices[select.selectedIndex] as Choice | undefined;
  const color = () => {
    if (edit) return edit.color;
    const c = chosen();
    return c ? colorOf(c) : "var(--accent)";
  };
  const paint = () => {
    pop.style.setProperty("--c", color());
    drawDraft();
  };

  const save = tag("button", "text-btn primary", "保存");
  save.type = "button";
  save.disabled = true;
  const foot = tag("div", "cal-pop-foot");
  foot.append(save);

  const body = tag("div", "cal-create-body");
  body.append(
    head,
    row(CLOCK_SVG, when),
    row(PEOPLE_SVG, guestField),
    row(MEET_SVG, meetBox),
    row(LINES_SVG, description),
    row(DATE_SVG, calWrap),
  );
  pop.append(bar, body, foot);

  const fields = (): Fields => ({
    title: title.value,
    allDay: allDayBox.checked,
    startDate: startDate.value,
    startTime: startTime.value,
    endDate: endDate.value,
    endTime: endTime.value,
    color: color(),
  });
  const here = { pop, fields, edit, moved: false };
  open = here;
  bindPopDrag(bar, pop, () => {
    here.moved = true;
  });

  const syncSummary = () => {
    const sd = formatSummaryDate(startDate.value);
    const ed = formatSummaryDate(endDate.value);
    if (allDayBox.checked) {
      whenSummary.textContent = startDate.value === endDate.value ? `${sd}  終日` : `${sd} – ${ed}  終日`;
    } else if (startDate.value === endDate.value) {
      whenSummary.textContent = `${sd}  ${startTime.value} – ${endTime.value}`;
    } else {
      whenSummary.textContent = `${sd} ${startTime.value} – ${ed} ${endTime.value}`;
    }
  };

  const startAt = () => moment(startDate.value, allDayBox.checked ? "00:00" : startTime.value);
  const endAt = () => moment(endDate.value, allDayBox.checked ? "00:00" : endTime.value);
  let span = 0;
  const syncAllDay = () => {
    startTimeWrap.hidden = endTimeWrap.hidden = allDayBox.checked;
    dash.hidden = false;
    span = Math.max(endAt().getTime() - startAt().getTime(), 0);
    syncSummary();
  };
  function startChanged() {
    const at = startAt();
    if (!Number.isNaN(at.getTime())) {
      const next = new Date(at.getTime() + span);
      endDate.value = isoDate(next);
      endTime.value = clock(next);
    }
    syncSummary();
    drawDraft();
  }
  function endChanged() {
    const length = endAt().getTime() - startAt().getTime();
    if (!Number.isNaN(length)) span = Math.max(length, 0);
    syncSummary();
    drawDraft();
  }
  startDate.oninput = startTime.oninput = startChanged;
  endDate.oninput = endTime.oninput = endChanged;
  allDayBox.onchange = () => {
    closeMenus();
    syncAllDay();
    drawDraft();
  };
  title.oninput = drawDraft;
  title.onkeydown = (e) => {
    if (e.key === "Enter" && !composing(e) && !save.disabled) {
      e.preventDefault();
      save.click();
    }
  };
  pop.onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !composing(e) && !save.disabled) {
      e.preventDefault();
      save.click();
    }
  };
  select.onchange = paint;
  syncAllDay();

  let saving = false;
  const source = edit ? "calendar-edit" : "calendar-create";
  save.onclick = async () => {
    commitGuest();
    const c = edit ? { account: edit.info.account, id: edit.info.calendarId } : chosen();
    if (saving || !c) return;
    const f = fields();
    const event: NewEvent = {
      account: c.account,
      calendarId: c.id,
      title: f.title,
      allDay: f.allDay,
      start: f.allDay ? f.startDate : rfc3339(f.startDate, f.startTime),
      end: f.allDay ? f.endDate : rfc3339(f.endDate, f.endTime),
      guests: [...guests],
      meet,
      description: description.value,
    };
    saving = true;
    save.disabled = true;
    try {
      const saved = edit
        ? await invoke("calendar_update_event", { event: { ...event, eventId: edit.info.eventId } })
        : await invoke("calendar_create_event", { event });
      if (saved === null) {
        // The account has not granted the permission to create or change events yet: log in again, as the week asks for it.
        writeRelogin(c.account, `${c.account} は予定を${edit ? "書き換える" : "作る"}ため再ログインが必要です`);
        return;
      }
      if (open === here) closeCreate();
      onChanged();
    } catch (e) {
      showFailure(source, e);
    } finally {
      saving = false;
      save.disabled = !edit && chosen() === undefined;
    }
  };

  pop.style.setProperty("--c", color());
  drawGuests();
  if (edit) {
    select.replaceChildren(new Option([edit.info.calendar || edit.info.calendarId, edit.info.account].filter(Boolean).join(" ・ ")));
    save.disabled = false;
    edit.node.classList.add("selected");
    place(pop, edit.node);
    title.focus({ preventScroll: true });
    return;
  }
  drawDraft();
  // A date outside the week has no draft to stand beside.
  if (!pop.isConnected) document.body.append(pop);
  title.focus({ preventScroll: true });

  readOwned().then(
    ({ list, needsLogin, failed }) => {
      if (open !== here) return;
      if (list.length === 0) {
        for (const a of needsLogin) writeRelogin(a, `${a} はカレンダーを読むため再ログインが必要です`);
        for (const [a, message] of Object.entries(failed)) showFailure(source, `${a} のカレンダーの読み込みに失敗しました: ${message}`);
        return;
      }
      const named = calendar ? list.find((c) => c.account === calendar.account && c.id === calendar.id) : undefined;
      if (calendar && !named) {
        showFailure(source, "指定されたカレンダーには予定を作れません");
        return;
      }
      choices = list;
      const multiple = new Set(list.map((c) => c.account)).size > 1;
      select.replaceChildren(...list.map((c) => new Option(multiple ? `${c.name}（${c.account}）` : c.name)));
      select.selectedIndex = list.indexOf(named ?? defaultChoice(list));
      select.disabled = false;
      save.disabled = saving;
      paint();
    },
    (e) => {
      if (open === here) showFailure(source, e);
    },
  );
}

export function initCalendarCreate(changed: () => void) {
  onChanged = changed;
  // A press elsewhere closes it; the draft is part of it, and a press on an event or a chip is the detail's, which closes it too.
  document.addEventListener("pointerdown", (e) => {
    if (open && !(e.target as Element).closest(".cal-create, .cal-draft")) closeCreate();
  });
  document.addEventListener("keydown", (e) => {
    if (open && e.key === "Escape" && !composing(e)) closeCreate();
  });
  // The draft (or the event, for an edit) is already in the week, so the popover is only put beside it again; the draft is drawn again by a change of the form and by the week's draw.
  const follow = () => {
    if (!open || open.moved) return;
    const anchor = open.edit ? open.edit.node : document.querySelector<HTMLElement>(".cal-draft");
    if (anchor) place(open.pop, anchor);
  };
  $("cal-scroll").addEventListener("scroll", follow);
  window.addEventListener("resize", follow);
}
