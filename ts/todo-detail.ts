import type { TaskItem } from "./bindings/TaskItem";
import { composing, onEnter, tag } from "./dom.js";
import { addDays, isoDate, pad2, WEEKDAYS } from "./format.js";
import { BELL_SVG, CLOCK_SVG, CLOSE_SVG, COMMENT_SVG, COPY_SVG, DATE_SVG, DELETE_SVG, FLAG_SVG, FOLDER_SVG, LINK_SVG, OUTDENT_SVG, PLUS_SVG, RETURN_SVG, SUB_SVG, TAG_SVG, withClass } from "./icons.js";
import { rowButton } from "./inbox-rows.js";
import { closeMenu, openMenu, showMenu } from "./menu.js";
import { commentsSection, fitCommentInput } from "./todo-comments.js";
import { dueLabel, isTaskWindow, markdownHtml, PRIORITY_COLORS, projectName, projectOf, reminderLabel, settleLocal, todoState } from "./todo-data.js";
import { checkBox, descLine, gripOf, metaChip } from "./todo-list.js";
import { addReminder, createLabel, deleteReminder, moveTask, saveTask, setTaskDone, todoCall } from "./todo-write.js";
import { openTodoTab } from "./todo.js";
import { copyText } from "./view.js";

function monthPicker(shown: Date, current: string | null, pick: (iso: string) => void) {
  const box = tag("div", "dp");
  // The pressed arrow is replaced with the month, so the focus moves to the new one.
  const move = (n: number) => {
    const moved = monthPicker(new Date(shown.getFullYear(), shown.getMonth() + n, 1), current, pick);
    box.replaceWith(moved);
    moved.querySelectorAll<HTMLElement>(".dp-nav")[n < 0 ? 0 : 1].focus();
  };
  const head = tag("div", "dp-head");
  const prev = tag("button", "dp-nav", "‹");
  const next = tag("button", "dp-nav", "›");
  prev.setAttribute("aria-label", "前の月");
  next.setAttribute("aria-label", "次の月");
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  head.append(prev, `${shown.getFullYear()}年${shown.getMonth() + 1}月`, next);
  const grid = tag("div", "dp-grid");
  for (const w of WEEKDAYS) grid.append(tag("span", "dp-wd", w));
  const today = isoDate(new Date());
  const first = isoDate(shown);
  for (let i = -shown.getDay(); i < 42 - shown.getDay(); i++) {
    const day = addDays(first, i);
    const iso = isoDate(day);
    const b = tag("button", "dp-day", String(day.getDate()));
    if (day.getMonth() !== shown.getMonth()) b.classList.add("other");
    if (iso === today) b.classList.add("today");
    if (iso === current) b.classList.add("current");
    b.onclick = () => pick(iso);
    grid.append(b);
  }
  box.append(head, grid);
  return box;
}

// The whole text must be of this form: other words change what a number means ("夜8時"), so they are not read.
const TYPED_TIME = /^(?:(?:\d{4}-\d{2}-\d{2}|今日|明日|明後日)\s*)?(?:(午前|午後)\s*)?(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分)?)$/;
function typedTime(text: string): string | null {
  const m = TYPED_TIME.exec(text.trim());
  if (!m) return null;
  const hour = Number(m[2]);
  const minute = Number(m[3] ?? m[4] ?? 0);
  if (minute >= 60) return null;
  let h = hour;
  if (m[1]) {
    if (hour > 12) return null;
    h = (hour % 12) + (m[1] === "午後" ? 12 : 0);
  } else if (hour >= 24) return null;
  return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// A `recurring` due date gets the text field only, since a picked day would replace its repeat.
export interface DueEdit {
  text: string;
  date: string | null;
  time: string | null;
  recurring: boolean;
  // `outside`: a click elsewhere confirmed it, and that click has not ended yet.
  commit: (dueString: string, outside?: boolean) => void;
}

const TIME_SLOTS: readonly string[] = Array.from({ length: 48 }, (_, i) => `${pad2(Math.floor(i / 2))}:${i % 2 ? "30" : "00"}`);

function dueQuickRows(todayIso: string, pickDate: (iso: string) => void, clear: () => void) {
  const today = addDays(todayIso, 0);
  const tomorrow = addDays(todayIso, 1);
  // On Saturday itself, next week's Saturday, so it differs from 今日.
  const weekend = addDays(todayIso, (6 - today.getDay() + 7) % 7 || 7);
  const rows: { key: string; label: string; wd?: string; pick: () => void }[] = [
    { key: "today", label: "今日", wd: WEEKDAYS[today.getDay()], pick: () => pickDate(todayIso) },
    { key: "tomorrow", label: "明日", wd: WEEKDAYS[tomorrow.getDay()], pick: () => pickDate(isoDate(tomorrow)) },
    { key: "weekend", label: "今週末", wd: WEEKDAYS[weekend.getDay()], pick: () => pickDate(isoDate(weekend)) },
    { key: "none", label: "日付なし", pick: clear },
  ];
  const box = tag("div", "due-quick");
  for (const r of rows) {
    const b = tag("button", "due-quick-btn");
    b.type = "button";
    b.dataset.quick = r.key;
    b.append(tag("span", "due-quick-label", r.label));
    if (r.wd) b.append(tag("span", "due-quick-wd", r.wd));
    b.onclick = r.pick;
    box.append(b);
  }
  return box;
}

function dueTimeRow(current: string | null, onChange: (time: string) => void) {
  const row = tag("div", "due-time");
  row.insertAdjacentHTML("beforeend", CLOCK_SVG);
  const select = tag("select", "due-time-select");
  select.setAttribute("aria-label", "時刻");
  const none = tag("option", "", "時刻なし");
  none.value = "";
  select.append(none);
  for (const t of TIME_SLOTS) {
    const opt = tag("option", "", t);
    opt.value = t;
    select.append(opt);
  }
  // A time typed in the field can be off the 30-minute steps, and a select shows nothing for a value it has no option for.
  const show = (time: string | null) => {
    if (time && ![...select.options].some((o) => o.value === time)) {
      const opt = tag("option", "", time);
      opt.value = time;
      select.insertBefore(opt, [...select.options].find((o) => o.value > time) ?? null);
    }
    select.value = time ?? "";
  };
  show(current);
  select.onchange = () => onChange(select.value);
  row.append(select);
  return { row, show };
}

// A one-off due date is written "2026-11-02 12:00", which Todoist reads back as is.
// A click elsewhere that closes the popover confirms the text, so what was typed is not lost.
// A day, a quick row or a time confirms at once and the popover stays open, so `text` follows what was confirmed.
export function openDueEditor(anchor: Element, e: DueEdit) {
  const pop = tag("div", "menu due-pop");
  const input = tag("input", "chip-input");
  let text = e.text;
  input.value = text;
  input.setAttribute("aria-label", "期限（空欄で期限なし）");
  const confirmText = () => {
    if (input.value.trim() !== text) e.commit(input.value);
  };
  input.onkeydown = (ev) => {
    if (composing(ev)) return;
    if (ev.key !== "Enter") return;
    closeMenu();
    confirmText();
  };
  pop.append(input);
  if (!e.recurring) {
    const todayIso = isoDate(new Date());
    let date = e.date;
    const newCalendar = () => {
      const month = addDays(date ?? todayIso, 0);
      return monthPicker(new Date(month.getFullYear(), month.getMonth(), 1), date, pickDate);
    };
    // The calendar is drawn again and not marked in place, because it holds the month it shows in its closure.
    // The one in the popover is looked up each time: the arrows of the calendar replace it with another month's.
    const drawCalendar = () => {
      const old = pop.querySelector(".dp")!;
      const held = old.contains(document.activeElement);
      const next = newCalendar();
      old.replaceWith(next);
      if (held) (next.querySelector<HTMLElement>(".dp-day.current") ?? input).focus();
    };
    const confirm = (picked: string | null, time: string | null) => {
      date = picked;
      const value = picked ? (time ? `${picked} ${time}` : picked) : "";
      input.value = value;
      showTime(time);
      drawCalendar();
      if (value === text) return;
      text = value;
      e.commit(value);
    };
    const { row: timeRow, show: showTime } = dueTimeRow(e.time, (time) => {
      const picked = date ?? (time ? todayIso : null);
      if (!picked) return;
      confirm(picked, time || null);
    });
    const timeSelect = timeRow.querySelector<HTMLSelectElement>("select")!;
    function pickDate(iso: string) {
      confirm(iso, typedTime(input.value) ?? (timeSelect.value || null));
    }
    pop.append(dueQuickRows(todayIso, pickDate, () => confirm(null, null)), newCalendar(), timeRow);
  }
  // A click elsewhere is not a decision to lose a repeat, which clearing the date takes two presses for; Enter on the empty field still is.
  showMenu(anchor, pop, () => {
    if (e.recurring && !input.value.trim()) return;
    if (input.value.trim() !== text) e.commit(input.value, true);
  });
  input.focus();
  input.select();
}

// The popover stays open while days and times are picked, so the saves of one task go one after another: two in flight could land in the other order.
const dueSaves = new Map<string, Promise<unknown>>();

export function openDuePop(anchor: Element, t: TaskItem) {
  const due = t.due;
  openDueEditor(anchor, {
    text: !due ? "" : due.recurring ? due.string : due.time ? `${due.date} ${due.time}` : due.date,
    date: due?.date ?? null,
    time: due?.time ?? null,
    recurring: !!due?.recurring,
    // A click elsewhere is still on its way: a redraw now would drop it, so the reload draws the new date.
    commit: (dueString, outside) => {
      const save = (dueSaves.get(t.id) ?? Promise.resolve()).then(() => saveTask(t.id, { dueString }, !outside));
      dueSaves.set(t.id, save);
      void save.finally(() => dueSaves.get(t.id) === save && dueSaves.delete(t.id));
      return save;
    },
  });
}

export function openProjectPicker(anchor: Element, current: string | undefined, pick: (projectId: string) => unknown, recommended?: string | null) {
  openMenu(
    anchor,
    todoState.todo!.projects.map((p) => ({
      label: projectName(p),
      color: p.color,
      current: p.id === current,
      depth: p.depth,
      tag: p.id === recommended ? "推奨" : undefined,
      pick: () => pick(p.id),
    })),
  );
}

export function openProjectMenu(anchor: Element, t: TaskItem) {
  openProjectPicker(anchor, t.projectId, (id) => id !== t.projectId && moveTask(t.id, id));
}

export function field(label: string, value: HTMLElement) {
  const f = tag("div", "field");
  f.append(tag("div", "field-label", label), value);
  return f;
}

function projectField(t: TaskItem) {
  const p = projectOf(t.projectId);
  const b = tag("button", "field-value");
  const dot = tag("span", "pdot");
  dot.style.background = p?.color as string;
  b.append(dot, projectName(p));
  b.onclick = () => openProjectMenu(b, t);
  return field("プロジェクト", b);
}

function dueField(t: TaskItem) {
  const b = tag("button", `field-value${t.bucket === "overdue" ? " over" : ""}${t.due ? " clearable" : ""}`);
  b.insertAdjacentHTML("beforeend", DATE_SVG);
  b.append(t.due ? dueLabel(t.due) : "期限なし");
  b.onclick = () => openDuePop(b, t);
  const row = tag("div", "field-row");
  row.append(b);
  if (t.due) {
    const clear = tag("button", "icon-btn field-clear");
    clear.insertAdjacentHTML("beforeend", CLOSE_SVG);
    clear.setAttribute("aria-label", "日付をクリア");
    // A repeat is lost with the date, so it takes two presses: the first arms, and leaving the button or 4 seconds disarms.
    let armTimer = 0;
    const disarm = () => {
      clearTimeout(armTimer);
      clear.classList.remove("confirm", "danger");
      clear.innerHTML = CLOSE_SVG;
      clear.setAttribute("aria-label", "日付をクリア");
    };
    clear.onclick = () => {
      if (t.due?.recurring && !clear.classList.contains("confirm")) {
        clear.classList.add("confirm", "danger");
        clear.textContent = "もう一度押すとクリア";
        clear.setAttribute("aria-label", "もう一度押すと繰り返しごと日付をクリア");
        armTimer = setTimeout(disarm, 4000);
        return;
      }
      disarm();
      saveTask(t.id, { dueString: "" });
    };
    clear.onblur = disarm;
    row.append(clear);
  }
  return field("日付", row);
}

const PRIORITIES = [1, 2, 3, 4] as const;

function priorityField(t: TaskItem) {
  const b = tag("button", "field-value");
  b.insertAdjacentHTML("beforeend", withClass(FLAG_SVG, `priority-flag p${t.priority}`));
  b.append(`P${t.priority}`);
  b.onclick = () =>
    openMenu(
      b,
      PRIORITIES.map((p) => ({
        label: `P${p}`,
        color: PRIORITY_COLORS[p],
        icon: withClass(FLAG_SVG, `priority-flag p${p}`),
        current: p === t.priority,
        pick: () => p !== t.priority && saveTask(t.id, { priority: p }),
      })),
    );
  return field("優先度", b);
}

const labelColor = (name: string) => todoState.todo!.labels.find((l) => l.name === name)?.color ?? "var(--muted)";

// The task's labels are read when a row is pressed, not when the popover opened: a refresh may have changed them since.
function openLabelPicker(anchor: Element, id: string) {
  const pop = tag("div", "menu label-pop");
  const input = tag("input", "chip-input");
  input.placeholder = "ラベルを検索または作成";
  input.setAttribute("aria-label", "ラベルを検索または作成");
  const list = tag("div", "label-list");
  const toggle = (name: string) => {
    const now = todoState.taskById.get(id)?.labels;
    closeMenu();
    // A refresh may have taken the task out of the list: its labels are unknown, and the whole list would be overwritten.
    if (now) saveTask(id, { labels: now.includes(name) ? now.filter((n) => n !== name) : [...now, name] });
  };
  const create = (name: string) => {
    const now = todoState.taskById.get(id)?.labels;
    closeMenu();
    if (now) createLabel(id, name, [...now, name]);
  };
  const exact = () => todoState.todo!.labels.find((l) => l.name.toLowerCase() === input.value.trim().toLowerCase());
  const draw = () => {
    const text = input.value.trim();
    const on = todoState.taskById.get(id)?.labels ?? [];
    const rows = todoState.todo!.labels
      .filter((l) => l.name.toLowerCase().includes(text.toLowerCase()))
      .map((l) => {
        const b = tag("button");
        b.type = "button";
        b.setAttribute("aria-current", String(on.includes(l.name)));
        const dot = tag("span", "pdot");
        dot.style.background = l.color;
        // The name comes from Todoist, and may be a collaborator's: text only.
        b.append(dot, tag("span", "label-name", l.name));
        b.onclick = () => toggle(l.name);
        return b;
      });
    if (text && !exact()) {
      const b = tag("button", "label-create");
      b.type = "button";
      b.insertAdjacentHTML("beforeend", PLUS_SVG);
      b.append(`「${text}」を作成`);
      b.onclick = () => create(text);
      rows.push(b);
    }
    list.replaceChildren(...rows);
  };
  input.oninput = draw;
  input.onkeydown = (ev) => {
    if (composing(ev) || ev.key !== "Enter") return;
    const text = input.value.trim();
    if (!text) return;
    const same = exact();
    if (same) toggle(same.name);
    else create(text);
  };
  draw();
  pop.append(input, list);
  showMenu(anchor, pop);
  input.focus();
}

function labelsField(t: TaskItem) {
  const add = tag("button", "icon-btn field-add");
  add.insertAdjacentHTML("beforeend", PLUS_SVG);
  add.setAttribute("aria-label", "ラベルを追加");
  add.onclick = () => openLabelPicker(add, t.id);
  const head = tag("div", "field-head");
  head.append(tag("div", "field-label", "ラベル"), add);
  const f = tag("div", "field");
  f.append(head);
  if (t.labels.length) {
    const chips = tag("div", "label-chips");
    for (const name of t.labels) {
      const chip = tag("span", "label-chip");
      const dot = tag("span", "pdot");
      dot.style.background = labelColor(name);
      const x = tag("button", "icon-btn");
      x.insertAdjacentHTML("beforeend", CLOSE_SVG);
      x.setAttribute("aria-label", `ラベル「${name}」を外す`);
      x.onclick = () => saveTask(t.id, { labels: (todoState.taskById.get(t.id)?.labels ?? t.labels).filter((n) => n !== name) });
      chip.append(dot, tag("span", "label-name", name), x);
      chips.append(chip);
    }
    f.append(chips);
  }
  return f;
}

const RELATIVE_PRESETS: readonly [number, string][] = [
  [0, "予定時刻"],
  [10, "10分前"],
  [30, "30分前"],
  [60, "1時間前"],
  [1440, "1日前"],
];

function openReminderPicker(anchor: Element, t: TaskItem) {
  const pop = tag("div", "menu reminder-pop");
  if (t.due?.time) {
    const presets = tag("div", "reminder-presets");
    for (const [offset, label] of RELATIVE_PRESETS) {
      const b = tag("button", "reminder-preset");
      b.type = "button";
      b.dataset.offset = String(offset);
      b.insertAdjacentHTML("beforeend", BELL_SVG);
      b.append(label);
      b.onclick = () => {
        closeMenu();
        addReminder(t.id, { kind: "relative", minuteOffset: offset });
      };
      presets.append(b);
    }
    pop.append(presets);
  }
  const abs = tag("div", "reminder-abs");
  const dateInput = tag("input", "reminder-date");
  dateInput.type = "date";
  dateInput.value = t.due?.date ?? isoDate(new Date());
  dateInput.setAttribute("aria-label", "リマインダーの日付");
  const timeSelect = tag("select", "due-time-select reminder-time");
  timeSelect.setAttribute("aria-label", "リマインダーの時刻");
  const initialTime = t.due?.time ?? "09:00";
  const times = !TIME_SLOTS.includes(initialTime) ? [...TIME_SLOTS, initialTime].sort() : TIME_SLOTS;
  for (const slot of times) {
    const opt = tag("option", "", slot);
    opt.value = slot;
    timeSelect.append(opt);
  }
  timeSelect.value = initialTime;
  const submit = tag("button", "text-btn reminder-add-btn", "追加");
  submit.type = "button";
  submit.onclick = () => {
    const dueDate = dateInput.value.trim();
    if (!dueDate) return;
    const dueTime = timeSelect.value || null;
    closeMenu();
    addReminder(t.id, { kind: "absolute", dueDate, dueTime });
  };
  abs.append(dateInput, timeSelect, submit);
  pop.append(abs);
  showMenu(anchor, pop);
}

function remindersField(t: TaskItem) {
  const add = tag("button", "icon-btn field-add");
  add.insertAdjacentHTML("beforeend", PLUS_SVG);
  add.setAttribute("aria-label", "リマインダーを追加");
  add.onclick = () => openReminderPicker(add, t);
  const head = tag("div", "field-head");
  head.append(tag("div", "field-label", "リマインダー"), add);
  const f = tag("div", "field");
  f.append(head);
  if (t.reminders.length) {
    const list = tag("div", "reminder-list");
    for (const r of t.reminders) {
      const label = reminderLabel(r);
      const row = tag("div", "reminder-item");
      row.insertAdjacentHTML("beforeend", BELL_SVG);
      const x = tag("button", "icon-btn");
      x.insertAdjacentHTML("beforeend", CLOSE_SVG);
      x.setAttribute("aria-label", `リマインダー「${label}」を削除`);
      x.onclick = () => deleteReminder(t.id, r.id);
      row.append(tag("span", "reminder-text", label), x);
      list.append(row);
    }
    f.append(list);
  }
  return f;
}

// A row stays until the request fails, or, once it succeeded, until a load that began after it is drawn.
interface Creating {
  parentId: string;
  content: string;
  settled: number | null;
  el: HTMLElement | null;
}
const creating: Creating[] = [];

const FOLD_LINES = 10;
// Kept here so the redraws of the detail do not fold a description again.
const unfolded = new Set<string>();

function creatingRow(job: Creating) {
  const li = tag("li", "task single creating");
  const body = tag("div", "body");
  body.append(tag("div", "t", job.content));
  li.append(tag("span", "spin"), body, tag("span", "creating-label", "作成中"));
  job.el = li;
  return li;
}

// `plain` leaves out what needs the Todo screen: the linked mail and the grip of a subtask (T-10, T-11).
// The window of a task opens nothing (it has no strip); the tab of the Orca work pane opens a tab beside it.
export interface DetailHost {
  open: (id: string) => void;
  plain: boolean;
}
const SCREEN: DetailHost = { open: (id) => openTodoTab(id), get plain() { return isTaskWindow(); } };

function subtaskRow(s: TaskItem["subtasks"][number], { open, plain }: DetailHost, parent: TaskItem) {
  const li = tag("li", `task tall${s.done ? " done" : ""}`);
  const box = checkBox(PRIORITY_COLORS[4], s.done, s.done ? "未完了に戻す" : "完了にする");
  box.onchange = () => {
    li.classList.toggle("done", box.checked);
    setTaskDone(s.id, box.checked, box);
  };
  // A subtask has a row among the tasks, so it opens like one; a done one has none.
  const t = todoState.taskById.get(s.id);
  if (t) {
    li.dataset.id = s.id;
    li.onclick = () => open(s.id);
    box.onclick = (e) => e.stopPropagation();
  }
  const body = tag("div", "body");
  body.append(tag("div", "t", s.content));
  li.append(box, body);
  const first = s.done ? undefined : descLine(s.description, []);
  if (first) li.append(tag("div", `sub-desc${/^https?:\/\//.test(first.text) ? " url" : ""}`, first.text));
  const chips = tag("span", "chips");
  if (!s.done) {
    if (s.due) chips.append(metaChip(`due${t?.bucket === "overdue" ? " over" : ""}`, DATE_SVG, dueLabel(s.due)));
    if (s.commentCount) chips.append(metaChip("comments", COMMENT_SVG, String(s.commentCount)));
    for (const label of s.labels) chips.append(metaChip("label", TAG_SVG, label));
    if (s.subTotal) chips.append(metaChip("subcount", SUB_SVG, `${s.subDone}/${s.subTotal}`));
  }
  if (chips.childElementCount) {
    const meta = tag("div", "meta");
    meta.append(chips);
    li.append(meta);
  }
  if (t && !s.done) {
    const actions = tag("div", "row-actions");
    actions.append(
      rowButton("project-row", "プロジェクトを移動", FOLDER_SVG, (button) => openProjectMenu(button, t)),
      rowButton("unparent-row", "親タスクから外す", OUTDENT_SVG, () => moveTask(t.id, t.projectId)),
    );
    li.append(actions);
    // The grip drags onto a project of the list or to a line between the subtasks, which the window of a task has none of (T-11).
    if (!plain) li.append(gripOf(li, t, parent));
  }
  return li;
}

function growDesc(area: HTMLTextAreaElement) {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}

export const fitName = growDesc;

// A newline turns into a space: an `input` did this by itself, and the textarea of the name does not.
export const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ");

// A detached field has no height to read, so the observer fits it once it is in the page and again when its width changes.
export function nameField(value: string): HTMLTextAreaElement {
  const name = tag("textarea", "name");
  name.rows = 1;
  name.value = oneLine(value);
  name.setAttribute("aria-label", "タスクの名前");
  // A listener and not `oninput`: the draft sets its own `oninput` on the field.
  name.addEventListener("input", () => {
    if (/[\r\n]/.test(name.value)) {
      const caret = oneLine(name.value.slice(0, name.selectionStart)).length;
      name.value = oneLine(name.value);
      name.setSelectionRange(caret, caret);
    }
    fitName(name);
  });
  new ResizeObserver(() => fitName(name)).observe(name);
  return name;
}

// Text boxes that overlap vertically are one line, so a `code` in a line of other text counts once.
function drawnLines(view: HTMLElement): { top: number; bottom: number }[] {
  const lines: { top: number; bottom: number }[] = [];
  const rects: DOMRect[] = [];
  const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) rects.push(r);
  }
  rects.sort((x, y) => x.top - y.top);
  for (const r of rects) {
    const last = lines[lines.length - 1];
    if (last && r.top < last.bottom) last.bottom = Math.max(last.bottom, r.bottom);
    else lines.push({ top: r.top, bottom: r.bottom });
  }
  return lines;
}

function foldDesc(t: TaskItem, view: HTMLElement, wrap: HTMLElement) {
  const button = tag("button", "text-btn desc-fold");
  button.type = "button";
  button.hidden = true;
  wrap.append(button);
  const fit = () => {
    const lines = drawnLines(view);
    const long = lines.length > FOLD_LINES;
    const open = unfolded.has(t.id);
    view.classList.toggle("folded", long && !open);
    if (long && !open) {
      // The 10th line's bottom with the half-leading under its text, so that line shows whole and the 11th shows not at all.
      const tenth = lines[FOLD_LINES - 1];
      const leading = (parseFloat(getComputedStyle(view).lineHeight) - (tenth.bottom - tenth.top)) / 2;
      view.style.maxHeight = `${tenth.bottom + leading - view.getBoundingClientRect().top}px`;
    } else view.style.maxHeight = "";
    button.hidden = !long;
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "折りたたむ" : `… 続きを表示（残り ${lines.length - FOLD_LINES} 行）`;
  };
  button.onclick = () => {
    if (!unfolded.delete(t.id)) unfolded.add(t.id);
    fit();
  };
  const observer = new ResizeObserver(() => {
    // A redraw of the detail replaced the view: the old observer has nothing left to watch.
    if (!view.isConnected) return observer.disconnect();
    fit();
  });
  observer.observe(view);
}

function descParts(box: HTMLElement, t: TaskItem, at: DetailHost): HTMLElement[] {
  const redraw = () => renderDetail(box, t.id, at);
  const typed = todoState.descEdit.get(t.id);
  if (typed === undefined) {
    const view = tag("div", t.description ? "desc md" : "desc empty");
    if (t.description) view.innerHTML = markdownHtml(t.description);
    else view.textContent = "説明を追加";
    view.dataset.field = "desc";
    view.tabIndex = 0;
    view.setAttribute("role", "button");
    // Not aria-label: it would replace the description itself for a screen reader.
    view.setAttribute("aria-description", "押すと編集");
    const edit = () => {
      todoState.descEdit.set(t.id, t.description);
      redraw();
      const area = box.querySelector<HTMLTextAreaElement>(".desc-edit")!;
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    };
    const selectedIn = () => {
      const sel = getSelection();
      return !!sel && !sel.isCollapsed && view.contains(sel.anchorNode) && view.contains(sel.focusNode);
    };
    // A click on a link opens it, and one that ends a text selection in the description (to copy it) is not a press to edit.
    // The edit waits for a second click: a double or triple click selects a word or a paragraph, and its first click has no selection yet.
    // element.click() has `detail` 0 and counts as a press.
    let editTimer = 0;
    view.onclick = (e) => {
      if ((e.target as Element).closest("a")) return;
      clearTimeout(editTimer);
      if (e.detail > 1 || selectedIn()) return;
      editTimer = setTimeout(() => {
        // The task's tab was closed (the detail is hidden or out of the page), a redraw replaced the view, a screen change hid it (offsetParent is null), or the selection came after the press.
        if (view.isConnected && view.offsetParent !== null && !selectedIn()) edit();
      }, 250);
    };
    view.onkeydown = (e) => {
      if (e.key !== "Enter" || e.target !== view) return;
      // Without this the Enter reaches the textarea that edit() focuses, and adds a newline.
      e.preventDefault();
      edit();
    };
    // The button is beside the view, not in it: the view is a role="button" and may hold no other control.
    const wrap = tag("div", "desc-wrap");
    wrap.append(view);
    if (t.description) {
      wrap.classList.add("copyable");
      const copy = tag("button", "icon-btn desc-copy");
      copy.type = "button";
      copy.innerHTML = COPY_SVG;
      copy.setAttribute("aria-label", "説明をコピー");
      copy.onclick = () => void copyText(t.description, "説明をコピーしました");
      wrap.append(copy);
      foldDesc(t, view, wrap);
    }
    return [wrap];
  }
  const area = tag("textarea", "desc-edit");
  area.value = typed;
  area.placeholder = "説明を追加";
  area.dataset.field = "desc";
  area.setAttribute("aria-label", "説明");
  area.oninput = () => {
    todoState.descEdit.set(t.id, area.value);
    growDesc(area);
  };
  const close = () => {
    todoState.descEdit.delete(t.id);
    redraw();
  };
  const cancel = tag("button", "text-btn", "キャンセル");
  cancel.onclick = close;
  const save = tag("button", "text-btn", "保存");
  save.onclick = () => {
    const value = area.value;
    todoState.descEdit.delete(t.id);
    if (value === t.description) return redraw();
    // A failed save reopens the editor with what was typed, so a long description is not lost to the reload. Not when the box shows another task by then.
    saveTask(t.id, { description: value }).then((answer) => {
      if (answer !== null || box.dataset.task !== t.id || todoState.descEdit.has(t.id)) return;
      todoState.descEdit.set(t.id, value);
      redraw();
    });
  };
  const actions = tag("div", "desc-actions");
  actions.append(cancel, save);
  return [area, actions];
}

function parentDescPanel(parentId: string) {
  const text = tag("div", "parent-desc-text md");
  text.innerHTML = markdownHtml(todoState.taskById.get(parentId)?.description ?? "");
  const panel = tag("div", "parent-desc");
  panel.append(text);
  return panel;
}

// Todoist cannot undo a delete, so 削除 asks twice: the first press changes its label for 4 seconds, the second deletes.
let armedDelete: { id: string; box: HTMLElement; timer: number } | null = null;

function clearArmedDelete() {
  if (!armedDelete) return;
  clearTimeout(armedDelete.timer);
  const { id, box } = armedDelete;
  armedDelete = null;
  if (box.dataset.task === id) {
    const label = box.querySelector<HTMLElement>(".detail-actions button.danger span");
    if (label) label.textContent = "削除";
  }
}

function sideAction(icon: string, label: string) {
  const b = tag("button", "field-value");
  b.type = "button";
  b.insertAdjacentHTML("beforeend", icon);
  const text = tag("span", "", label);
  b.append(text);
  return { b, text };
}

function actionsField(box: HTMLElement, t: TaskItem) {
  const wrap = tag("div", "detail-actions");
  // An empty url (an old cache, an ID the backend refuses) has nothing to copy.
  if (t.url) {
    const copy = sideAction(LINK_SVG, "タスクのリンクをコピー");
    copy.b.onclick = () => void copyText(t.url, "リンクをコピーしました");
    wrap.append(copy.b);
  }
  if (t.description) {
    const copy = sideAction(COPY_SVG, "説明をコピー");
    copy.b.onclick = () => {
      const text = todoState.taskById.get(t.id)?.description;
      if (text) void copyText(text, "説明をコピーしました");
    };
    wrap.append(copy.b);
  }
  const armed = armedDelete?.id === t.id && armedDelete.box === box;
  const del = sideAction(DELETE_SVG, armed ? "もう一度押すと削除" : "削除");
  del.b.classList.add("danger");
  del.b.onclick = () => {
    if (armedDelete?.id !== t.id || armedDelete.box !== box) {
      clearArmedDelete();
      del.text.textContent = "もう一度押すと削除";
      armedDelete = {
        id: t.id,
        box,
        timer: window.setTimeout(() => clearArmedDelete(), 4000),
      };
      return;
    }
    clearArmedDelete();
    // Gone from the list at once, and its tab with it; the reload after the call brings it back if Todoist refused.
    todoCall("todoist_delete", { id: t.id }, null, () => settleLocal(t.id, null));
  };
  wrap.append(del.b);
  return wrap;
}

export function renderDetail(box: HTMLElement, id: string, at: DetailHost = SCREEN) {
  const t = todoState.taskById.get(id);
  if (!t) return;
  // A reload redraws the whole detail; the field being typed in keeps the focus and the caret.
  const active = document.activeElement as HTMLInputElement;
  const field = box.contains(active) ? active.dataset.field : null;
  const caret = active.selectionStart;
  // The comments are fetched when this task was not the one shown: another task, or no detail at all.
  const fresh = !!box.hidden || box.dataset.task !== t.id;
  if (fresh) clearArmedDelete();
  // What was typed into the subtask field of this task is not lost to the redraw.
  const typed = box.dataset.task === t.id ? box.querySelector<HTMLInputElement>('[data-field="sub"]')?.value ?? "" : "";
  box.hidden = false;

  const check = checkBox(PRIORITY_COLORS[t.priority], false, "完了にする");
  check.onchange = () => setTaskDone(t.id, true, check);
  const name = nameField(t.content);
  name.dataset.field = "name";
  // The name is saved by the change event (a click elsewhere) and by Enter itself: a blur does not fire the change event while the window is not the one with the focus. What was saved is not saved again when the blur that follows Enter fires the change event.
  let saved = t.content;
  const commitName = () => {
    if (name.value === saved) return;
    if (name.value.trim()) {
      saved = name.value;
      saveTask(t.id, { content: name.value });
    } else {
      name.value = t.content;
      fitName(name);
    }
  };
  name.onchange = commitName;
  name.onkeydown = (e) => {
    if (e.key !== "Enter" || composing(e)) return;
    e.preventDefault();
    commitName();
    name.blur();
  };
  const head = tag("div", "head");
  head.append(check, name);

  // The subtasks created since that load are in it now: their rows are drawn for real.
  for (let i = creating.length - 1; i >= 0; i--) if (creating[i].settled !== null && creating[i].settled! < todoState.loaded) creating.splice(i, 1);
  const parts: HTMLElement[] = [head, ...descParts(box, t, at)];
  const parent = t.parent && todoState.taskById.get(t.parent.id);
  // The checkbox is beside the button, not in it: a button may hold no other control. Completing the parent takes the open task out of the list with it, and its tab closes.
  if (parent) {
    const chip = tag("div", "parent-chip");
    const parentBox = checkBox(PRIORITY_COLORS[parent.priority], false, "親タスクを完了にする");
    parentBox.onchange = () => setTaskDone(parent.id, true, parentBox);
    const link = tag("button", "parent-link");
    link.insertAdjacentHTML("beforeend", RETURN_SVG);
    link.append(tag("span", "pl-label", "親タスク"));
    link.onclick = () => at.open(parent.id);
    // The name is plain text; the parent's description, when it has one, is always under the chip.
    const name = tag("span", "parent-name");
    name.append(tag("span", "pl-name", parent.content));
    chip.append(parentBox, link, name);
    const below: HTMLElement[] = [chip];
    if (parent.description) below.push(parentDescPanel(parent.id));
    parts.unshift(...below);
  }

  const title = tag("div", "section-title", t.subTotal ? `サブタスク ${t.subDone}/${t.subTotal}` : "サブタスク");
  if (t.subTotal) {
    const bar = tag("span", "bar");
    const fill = tag("i");
    fill.style.width = `${(t.subDone / t.subTotal) * 100}%`;
    bar.append(fill);
    title.append(bar);
  }
  const subs = tag("ul", "subs");
  subs.append(...t.subtasks.map((s) => subtaskRow(s, at, t)), ...creating.filter((c) => c.parentId === t.id).map(creatingRow));
  const add = tag("div", "add-sub");
  add.insertAdjacentHTML("beforeend", PLUS_SVG);
  const input = tag("input");
  input.placeholder = "サブタスクを追加";
  input.dataset.field = "sub";
  input.value = typed;
  input.setAttribute("aria-label", "サブタスクを追加");
  onEnter(input, () => {
    const content = input.value;
    if (!content.trim()) return;
    // Emptied before the call, or the redraw after it would restore the text.
    input.value = "";
    const job: Creating = { parentId: t.id, content, settled: null, el: null };
    creating.push(job);
    subs.append(creatingRow(job));
    // No control is passed: disabling the field would drop its focus, and the next subtask could not be typed at once.
    todoCall("todoist_add_subtask", { parentId: t.id, content }).then((answer) => {
      if (answer === null) {
        creating.splice(creating.indexOf(job), 1);
        job.el?.remove();
      } else {
        job.settled = todoState.seq;
        job.el = null;
      }
    });
  });
  add.append(input);
  parts.push(title, subs, add, commentsSection(t.id, t.projectId, fresh));

  const main = tag("div", "detail-main");
  main.append(...parts);
  const side = tag("aside", "detail-side");
  side.append(projectField(t), dueField(t), priorityField(t), labelsField(t), remindersField(t), actionsField(box, t));
  box.replaceChildren(main, side);
  box.dataset.task = t.id;
  const area = box.querySelector<HTMLTextAreaElement>(".desc-edit");
  if (area) growDesc(area);
  fitCommentInput();
  if (field) {
    const again = box.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
    again?.focus();
    if (caret != null) again?.setSelectionRange?.(caret, caret);
  }
}
