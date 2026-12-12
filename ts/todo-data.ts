import type { ParentRef } from "./bindings/ParentRef";
import type { PickedDue } from "./bindings/PickedDue";
import type { ProjectItem } from "./bindings/ProjectItem";
import type { ReminderItem } from "./bindings/ReminderItem";
import type { TaskItem } from "./bindings/TaskItem";
import type { TaskHit } from "./bindings/TaskHit";
import type { Todo } from "./bindings/Todo";
import { $ } from "./dom.js";
import { isoDate, pad2 } from "./format.js";
import { dropComments } from "./todo-comments.js";
import { setNavCount } from "./view.js";

// Todoist's default label color (charcoal), until the reload brings the label's own.
const NEW_LABEL_COLOR = "#808080";

// A row does not know its comment count, so it shows none until the reload that follows a move.
const subtaskOf = (t: TaskItem): TaskItem["subtasks"][number] => ({
  id: t.id,
  content: t.content,
  done: false,
  due: t.due,
  description: t.description,
  labels: t.labels,
  commentCount: 0,
  subDone: t.subDone,
  subTotal: t.subTotal,
});

export const todoState = {
  todo: null as Todo | null,
  // While set, `todo` is only the content the last run kept (drawn at startup), so the first load still takes the completed tasks.
  kept: false,
  view: "today",
  // In memory only.
  tabs: [] as string[],
  selected: null as string | null,
  // Only the latest of overlapping loads may draw.
  seq: 0,
  // The subtasks being created are shown until a load that began after their creation is drawn.
  loaded: 0,
  // Changes in flight (todoCall's writes). While any is, a load draws nothing: it could hold the state from before the change and put it back.
  writes: 0,
  // Held so the timed refresh does not redraw the list under a drag.
  dragging: false,
  // Set when a load updated `todo` without drawing it (a field was being typed in), so the next quiet refresh draws it even if nothing else changed.
  undrawn: false,
  // The data of the last quiet load as text, to tell a refresh that changed nothing; null after any other load, since the screen may differ from it then.
  text: null as string | null,
  projectById: new Map<string, ProjectItem>(),
  taskById: new Map<string, TaskItem>(),
  // Set when the count fetch finds no usable token: it stops reading the keychain until a load on the Todo screen succeeds.
  countOff: false,
  // True until a load has fetched from Todoist since the start or a disconnect; an answer from the cache (`offline`) leaves it as it is.
  // Every load asks for the completed tasks (`withDone`) while it is set, so the detail, the counts and the cache the backend saves keep the done subtasks once Todoist answers.
  doneStale: true,
  // The descriptions being edited, by the task's ID (the text typed). They outlive a redraw and another task's detail, so a refresh keeps the mode and the text; the textarea's own caret is restored by renderDetail. A task's goes when its tab closes.
  descEdit: new Map<string, string>(),
  // In memory only.
  closedProjects: new Set<string>(),
  // A text with no word is no search: the list shows.
  query: "",
  hits: [] as TaskHit[],
  // Only the latest of overlapping searches may draw.
  searchSeq: 0,
  // The tasks whose subtasks the list shows (all are hidden at first). Kept in memory only, so a redraw after a load keeps them.
  openTasks: new Set<string>(),
  // Project filter in the completed view (T-12): "all" or a project ID.
  completedFilter: "all",
};

export const PRIORITY_COLORS: Record<number, string> = { 1: "var(--priority-1)", 2: "var(--priority-2)", 3: "var(--priority-3)", 4: "var(--priority-4)" };
export const TODO_GROUPS = [["overdue", "期限切れ"], ["today", "今日"], ["upcoming", "明日以降"], ["none", "期限なし"]] as const;

// What a task change sends to Todoist: `dueString` is a text Todoist reads ("明日 15時"), or `YYYY-MM-DD` from the calendar.
export interface TaskFields {
  content?: string;
  description?: string;
  dueString?: string;
  labels?: string[];
  // 1 (most urgent, P1) to 4 (natural, P4).
  priority?: number;
}

// Todoist task IDs never start with it (S-2).
export const DRAFT_TAB_PREFIX = "draft:";
export const isDraftTab = (id: string) => id.startsWith(DRAFT_TAB_PREFIX);

export function openTab(id: string) {
  if (!todoState.tabs.includes(id)) todoState.tabs.push(id);
  todoState.selected = id;
}

export function closeTab(id: string) {
  const i = todoState.tabs.indexOf(id);
  if (i < 0) return;
  todoState.tabs.splice(i, 1);
  todoState.descEdit.delete(id);
  dropComments(id);
  if (todoState.selected === id) todoState.selected = todoState.tabs[i] ?? todoState.tabs[i - 1] ?? null;
}

export function pruneTabs() {
  for (const id of [...todoState.tabs]) if (!isDraftTab(id) && !todoState.taskById.has(id)) closeTab(id);
}

export const searching = () => todoState.query.trim() !== "";

export const isDueToday = (t: TaskItem) => t.bucket === "overdue" || t.bucket === "today";

// Kept so the count and the global left pane can be made again as time passes without a fetch.
let counted: TaskItem[] = [];
let afterRecount: (() => void) | null = null;

export function onTodoRecount(fn: () => void) {
  afterRecount = fn;
}

export function duePassedTodayTasks(now = Date.now()) {
  return counted.filter((t) => isDueToday(t) && t.dueAt !== null && t.dueAt <= now);
}

export function recountTodo() {
  const now = Date.now();
  let passed = 0;
  const upcoming: number[] = [];
  for (const t of counted) {
    const at = t.dueAt;
    if (at === null) continue;
    if (at <= now) passed++;
    else upcoming.push(at);
  }
  setNavCount("nav-todo", passed, "Todo", "期限到来", upcoming);
  afterRecount?.();
}

// The window of a task (T-11) holds one task's detail only: the count of the side menu and of the Dock is the main page's, and the rows that open another tab, a mail or a drag have nowhere to go.
let taskWindow = false;
export const isTaskWindow = () => taskWindow;
export const useTaskWindow = () => {
  taskWindow = true;
};

export function setTodoCount(tasks: TaskItem[]) {
  if (taskWindow || !$("nav-todo")) return;
  counted = tasks;
  recountTodo();
}

export const inboxOf = () => todoState.todo!.projects.find((p) => p.inbox);
export const projectOf = (id: string) => todoState.projectById.get(id);
export const projectName = (p: ProjectItem | undefined) => (p?.inbox ? "インボックス" : p?.name ?? "");
export const viewProjectId = (view: string) => (view === "completed" || view === "today" ? undefined : view === "inbox" ? inboxOf()?.id : view);

export const subRows = (t: TaskItem) => t.subtasks.flatMap((s) => (s.done ? [] : todoState.taskById.get(s.id) ?? []));

export function viewTasks(view: string) {
  const { tasks } = todoState.todo!;
  if (view === "today") return tasks.filter(isDueToday);
  const id = viewProjectId(view);
  return tasks.filter((t) => t.projectId === id && !t.parent);
}

export function dueLabel(due: { date: string; time: string | null }) {
  const today = isoDate(new Date());
  if (due.date === today) return due.time ?? "今日";
  const [y, m, d] = due.date.split("-");
  const day = `${m}月${d}日`;
  const date = y === today.slice(0, 4) ? day : `${y}年${day}`;
  return due.time ? `${date} ${due.time}` : date;
}

export function reminderLabel(r: ReminderItem) {
  if (r.kind === "relative" && r.minuteOffset !== null) {
    if (r.minuteOffset === 0) return "予定時刻";
    if (r.minuteOffset % 1440 === 0) return `${r.minuteOffset / 1440}日前`;
    if (r.minuteOffset % 60 === 0) return `${r.minuteOffset / 60}時間前`;
    return `${r.minuteOffset}分前`;
  }
  if (r.dueDate) return dueLabel({ date: r.dueDate, time: r.dueTime });
  return "";
}

// Whether a text field holds what the user is typing (a field of the open task, or a name being edited in the list); a redraw would replace it with Todoist's older value.
// The subtask field and the comment field count only while they have text: the first is emptied on Enter, and the redraw must show the subtask just added; the second is emptied once its comment is sent.
export function editingField() {
  if (todoState.dragging) return true;
  const a = document.activeElement as HTMLElement | null;
  if (!a) return false;
  // The name of a project being made or renamed (T-8) is in the left menu, which a refresh draws again.
  if (a.matches(".proj-new-input, .proj-rename-input")) return true;
  // The window of a task (T-11) has no list.
  if ($("todo-list")?.contains(a)) return a.matches(".row-edit");
  return !!a.closest("#todo-detail") && a.matches("textarea, input:not([type=checkbox])") && ((a.dataset.field !== "sub" && a.dataset.field !== "comment") || (a as HTMLInputElement).value !== "");
}

// Only http(s) links stay: a relative link would resolve to the app's own origin, which Rust's on_navigation allows, and replace the screen.
// An http(s) link navigates this page and on_navigation opens it in the default browser, as a plain-text mail body's links do.
// No form controls or styles: they could draw a fake field over the screen. No id or name: they could shadow the screen's own elements for $().
// No svg or math: the transparent link area of an SVG could be spread over the screen. No label, for or class: a comment from another collaborator could style `<label for="trash" class="scrim">` over the whole screen, so that any click presses a hidden button of the mail detail by its id, or `<a class="scrim">` so that any click opens an outside site. No data-*: the screen reads them as its own state (`data-field`, `data-id`). The `.md` styles are element selectors and need none of them.
const MARKDOWN_SANITIZE = {
  ALLOWED_URI_REGEXP: /^https?:/i,
  FORBID_TAGS: ["form", "input", "button", "textarea", "select", "style", "label", "svg", "math"],
  FORBID_ATTR: ["style", "id", "name", "class", "for"],
  ALLOW_DATA_ATTR: false,
};

// The HTML of a description or a comment, which Todoist keeps as Markdown. breaks: a single newline is a line break, as they are written line by line.
export const markdownHtml = (markdown: string) => DOMPurify.sanitize(marked.parse(markdown, { breaks: true }), MARKDOWN_SANITIZE);

// One line of a description in a list row (T-1, T-9): inline Markdown, with the marks of a search hit. Only emphasis and code stay; a link is unwrapped to its text, because the row opens the task when it is pressed, and an image is dropped.
// The hit ranges are UTF-16 positions in the raw line, so they go in as private-use characters before the parse, and become <mark> after the sanitizer: written as <mark> first, a hit next to `**` would stop the emphasis from closing.
const INLINE_SANITIZE = { ALLOWED_TAGS: ["strong", "em", "del", "code"], ALLOWED_ATTR: [] };
const HIT_OPEN = String.fromCodePoint(0xe000);
const HIT_CLOSE = String.fromCodePoint(0xe001);
export function inlineMarkdownHtml(line: string, hits: { start: number; end: number }[] = []) {
  let src = "";
  let at = 0;
  for (const { start, end } of hits) {
    src += line.slice(at, start) + HIT_OPEN + line.slice(start, end) + HIT_CLOSE;
    at = end;
  }
  src += line.slice(at);
  return DOMPurify.sanitize(marked.parseInline(src), INLINE_SANITIZE).replaceAll(HIT_OPEN, "<mark>").replaceAll(HIT_CLOSE, "</mark>");
}

export function addLabelLocal(id: string, name: string) {
  const t = todoState.taskById.get(id);
  if (t && !t.labels.includes(name)) t.labels = [...t.labels, name];
  const { labels } = todoState.todo!;
  if (!labels.some((l) => l.name === name)) labels.push({ name, color: NEW_LABEL_COLOR });
}

export function addReminderLocal(itemId: string, reminder: ReminderItem) {
  const t = todoState.taskById.get(itemId);
  if (t) t.reminders = [...t.reminders, reminder];
}

export function deleteReminderLocal(itemId: string, reminderId: string) {
  const t = todoState.taskById.get(itemId);
  if (t) t.reminders = t.reminders.filter((r) => r.id !== reminderId);
}

// `picked` is Rust's reading of the due text (`todoist_picked_due`); null for other text, which Todoist reads, so the task stays as it is until the reload.
// shortcut: the list is not re-sorted after a due date change; the next reload fixes it.
export function patchTask(id: string, { dueString: _, ...fields }: TaskFields, picked: PickedDue | null = null) {
  const t = todoState.taskById.get(id);
  if (!t) return;
  Object.assign(t, fields);
  if (picked) Object.assign(t, picked);
}

function isUnder(t: TaskItem, id: string) {
  for (let p: ParentRef | null | undefined = t.parent; p; p = todoState.taskById.get(p.id)?.parent) if (p.id === id) return true;
  return false;
}

export function canMoveUnder(t: TaskItem, id: string) {
  const target = todoState.taskById.get(id);
  return !!target && id !== t.id && id !== t.parent?.id && !isUnder(target, t.id);
}

const recount = (p: TaskItem) => {
  p.subDone = p.subtasks.filter((s) => s.done).length;
  p.subTotal = p.subtasks.length;
};

function leaveParent(t: TaskItem) {
  const old = t.parent && todoState.taskById.get(t.parent.id);
  t.parent = null;
  if (!old) return;
  old.subtasks = old.subtasks.filter((s) => s.id !== t.id);
  recount(old);
}

// The task becomes a top-level task there, a subtask too: moving it into its own project makes it stand alone.
export function moveLocal(id: string, projectId: string) {
  const t = todoState.taskById.get(id);
  if (t) leaveParent(t);
  for (const x of todoState.todo!.tasks) if (x.id === id || isUnder(x, id)) x.projectId = projectId;
}

export function moveUnderLocal(id: string, parentId: string) {
  const t = todoState.taskById.get(id);
  const parent = todoState.taskById.get(parentId);
  if (!t || !parent) return;
  leaveParent(t);
  t.parent = { id: parent.id, content: parent.content };
  parent.subtasks.push(subtaskOf(t));
  parent.subtasks.sort((a, b) => Number(a.done) - Number(b.done));
  recount(parent);
  for (const x of todoState.todo!.tasks) if (x.id === id || isUnder(x, id)) x.projectId = parent.projectId;
  todoState.openTasks.add(parentId);
}

export interface Place {
  parentId: string | null;
  beforeId: string | null;
  depth: number;
}

// How Rust orders the top-level tasks of a list: by due date, then time (none first), a task with no due date last (`build_todo`); tasks of the same moment keep Todoist's order.
const dueKey = (t: TaskItem) => (t.due ? `${t.due.date} ${t.due.time ?? ""}` : null);
function byDue(a: TaskItem, b: TaskItem) {
  const [x, y] = [dueKey(a), dueKey(b)];
  if (x === y) return 0;
  return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
}

// The places the task `t` may be dropped at, in the gap before `rows[gap]` (the IDs of the rows of the open list of a project, top to bottom; `rows.length` is the gap after the last), by depth, the shallowest first (T-2).
// The rows of `t` and of its subtasks are left out, as they leave when it moves: the row above the gap and the row below it are the ones that remain, so a place under `t` itself or under one of its subtasks is never offered.
// `root` is the task of an open detail, whose subtasks are the rows (T-6): they stand in the place of the top level (depth 0 is a subtask of `root`), and the subtasks of a row are not shown, so the task goes last under a row.
// Between the row above (A) and the row below (B) the depths run from B's to one more than A's: at each the task is a sibling of A or of one of its parents, after it, or at the deepest a child of A.
// Not offered: the place `t` has now, and, at the top level, a place that the list's order by due moment would not keep.
export function placesAt(rows: string[], gap: number, t: TaskItem, root?: TaskItem): Place[] {
  const shown = (id: string) => {
    const x = todoState.taskById.get(id);
    return !!x && id !== t.id && !isUnder(x, t.id);
  };
  let above: string | undefined;
  for (const id of rows.slice(0, gap)) if (shown(id)) above = id;
  const below = rows.slice(gap).find(shown);
  const ancestry = (id: string) => {
    const chain: TaskItem[] = [];
    for (let x = todoState.taskById.get(id); x && x.id !== root?.id; x = x.parent ? todoState.taskById.get(x.parent.id) : undefined) chain.unshift(x);
    return chain;
  };
  const chain = above ? ancestry(above) : [];
  const kidsShown = (p: TaskItem | null) => (root ? p?.id === root.id : !p || todoState.openTasks.has(p.id));
  const siblings = (parent: TaskItem | null) => (parent ? subRows(parent) : viewTasks(todoState.view)).filter((s) => s.id !== t.id);
  const nextOf = (list: TaskItem[], x: TaskItem) => list[list.findIndex((s) => s.id === x.id) + 1]?.id ?? null;
  const now = t.parent ? todoState.taskById.get(t.parent.id) ?? null : null;
  const own = now ? subRows(now) : viewTasks(todoState.view);
  const nowBefore = own[own.findIndex((s) => s.id === t.id) + 1]?.id ?? null;
  const places: Place[] = [];
  for (let depth = below ? ancestry(below).length - 1 : 0; depth <= chain.length; depth++) {
    const parent = depth > 0 ? chain[depth - 1] : root ?? null;
    // Under the row above: before its first subtask when they are shown, else last. Elsewhere: before the sibling that follows the row above or its parent at this depth.
    const beforeId = depth < chain.length ? nextOf(siblings(parent), chain[depth]) : kidsShown(parent) ? siblings(parent)[0]?.id ?? null : null;
    if ((parent?.id ?? null) === (t.parent?.id ?? null) && beforeId === nowBefore) continue;
    if (!parent) {
      const next = beforeId === null ? undefined : todoState.taskById.get(beforeId);
      if ((chain[0] && byDue(chain[0], t) > 0) || (next && byDue(t, next) > 0)) continue;
    }
    places.push({ parentId: parent?.id ?? null, beforeId, depth });
  }
  return places;
}

// Puts a task, with its subtasks, under the task `parentId` or at the top level of the project `projectId` (null: where it is), before the sibling `beforeId` (null: last) (T-2).
export function placeLocal(id: string, parentId: string | null, projectId: string | null, beforeId: string | null) {
  const todo = todoState.todo!;
  const t = todoState.taskById.get(id);
  const parent = parentId === null ? null : todoState.taskById.get(parentId);
  if (!t || parent === undefined) return;
  leaveParent(t);
  const project = parent?.projectId ?? projectId ?? t.projectId;
  for (const x of todo.tasks) if (x.id === id || isUnder(x, id)) x.projectId = project;
  if (parent) {
    t.parent = { id: parent.id, content: parent.content };
    const at = parent.subtasks.findIndex((s) => s.id === beforeId);
    // Active subtasks first, then the completed ones: last among the active ones.
    const end = parent.subtasks.findIndex((s) => s.done);
    parent.subtasks.splice(at >= 0 ? at : end >= 0 ? end : parent.subtasks.length, 0, subtaskOf(t));
    recount(parent);
    todoState.openTasks.add(parent.id);
    return;
  }
  const tasks = todo.tasks;
  tasks.splice(tasks.indexOf(t), 1);
  let at = tasks.findIndex((x) => x.id === beforeId);
  if (at < 0) {
    at = 0;
    tasks.forEach((x, i) => {
      if (!x.parent && x.projectId === project) at = i + 1;
    });
  }
  tasks.splice(at, 0, t);
}

function projectTreeIds(id: string) {
  const ids = new Set([id]);
  // Todoist lists a project after the one it is nested in, so one pass finds them all.
  for (const p of todoState.todo!.projects) if (p.parentId && ids.has(p.parentId)) ids.add(p.id);
  return ids;
}

// The inbox is no target: it has no sub-projects.
export function moveTargets(p: ProjectItem) {
  const tree = projectTreeIds(p.id);
  return todoState.todo!.projects.filter((x) => !x.inbox && !tree.has(x.id) && x.id !== p.parentId);
}

export function closedChain(id: string) {
  const ids: string[] = [];
  for (let p = todoState.projectById.get(id); p; p = p.parentId ? todoState.projectById.get(p.parentId) : undefined) {
    if (todoState.closedProjects.has(p.id)) ids.push(p.id);
  }
  return ids;
}

// The list is in tree order and each project has its depth, so the block moves as a whole and its depths shift. The new parent and the projects above it are opened so the moved row shows.
export function moveProjectLocal(id: string, parentId: string | null) {
  const projects = todoState.todo!.projects;
  const from = projects.findIndex((p) => p.id === id);
  if (from < 0) return;
  const root = projects[from];
  let end = from + 1;
  while (end < projects.length && projects[end].depth > root.depth) end++;
  const block = projects.splice(from, end - from);
  let at = projects.length;
  let depth = 0;
  if (parentId !== null) {
    const parentAt = projects.findIndex((p) => p.id === parentId);
    if (parentAt < 0) {
      projects.splice(from, 0, ...block);
      return;
    }
    const parent = projects[parentAt];
    at = parentAt + 1;
    while (at < projects.length && projects[at].depth > parent.depth) at++;
    depth = parent.depth + 1;
    for (const closed of closedChain(parentId)) todoState.closedProjects.delete(closed);
  }
  // Read before the loop: the first project of the block is `root`, and its depth changes first.
  const shift = depth - root.depth;
  for (const p of block) p.depth += shift;
  root.parentId = parentId;
  projects.splice(at, 0, ...block);
}

export function renameProjectLocal(id: string, name: string) {
  const p = todoState.projectById.get(id) ?? todoState.todo!.projects.find((x) => x.id === id);
  if (p) p.name = name;
}

// Todoist archives or deletes the projects nested under a project together with it (T-8).
export function dropProjectLocal(id: string) {
  const todo = todoState.todo!;
  const gone = projectTreeIds(id);
  for (const tab of [...todoState.tabs]) if (!isDraftTab(tab) && gone.has(todoState.taskById.get(tab)?.projectId ?? "")) closeTab(tab);
  if (gone.has(todoState.view)) todoState.view = "today";
  if (gone.has(todoState.completedFilter)) todoState.completedFilter = "all";
  todo.projects = todo.projects.filter((p) => !gone.has(p.id));
  todo.tasks = todo.tasks.filter((t) => !gone.has(t.projectId));
  todo.completed = todo.completed.filter((c) => !gone.has(c.projectId));
  todoState.projectById = new Map(todo.projects.map((p) => [p.id, p]));
}

export function settleLocal(id: string, done: boolean | null) {
  const todo = todoState.todo!;
  const target = todoState.taskById.get(id);
  for (const p of todo.tasks) {
    const s = p.subtasks.find((s) => s.id === id);
    if (!s) continue;
    if (done === null) p.subtasks = p.subtasks.filter((x) => x !== s);
    else s.done = done;
    p.subtasks.sort((a, b) => Number(a.done) - Number(b.done));
    recount(p);
  }
  if (done === true && target) {
    const now = new Date();
    todo.completed = [
      {
        id: target.id,
        content: target.content,
        description: target.description,
        projectId: target.projectId,
        priority: target.priority,
        completedDate: isoDate(now),
        completedTime: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
      },
      ...todo.completed.filter((c) => c.id !== id),
    ];
  } else if (done === false || done === null) {
    todo.completed = todo.completed.filter((c) => c.id !== id);
  }
  // shortcut: a reopened subtask keeps its place among the done ones, and has no row; the next reload fixes it.
  if (done !== false) todo.tasks = todo.tasks.filter((t) => t.id !== id && !isUnder(t, id));
}
