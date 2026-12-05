// The data is the Todo screen's own (`todoState`, read by `loadTodo` of `todo.ts`): this module reads nothing itself.
// A tab writes through the same `todoist_*` commands, and the Todo screen and these tabs show a change only after the next read.
import type { TaskItem } from "./bindings/TaskItem";
import { $, span, tag } from "./dom.js";
import { screenOn, whileOn } from "./menu-state.js";
import { dueLabel, inboxOf, projectName, todoState, useOrcaTodo, viewTasks } from "./todo-data.js";
import { dropComments, fitCommentInput } from "./todo-comments.js";
import { renderDetail } from "./todo-detail.js";

export interface TodoTab {
  id: string;
  target: string | null;
  project: string;
  taskId: string;
  stamp: number;
  scroll: number;
  el: HTMLElement;
  body: HTMLElement;
}

let openTask: (id: string) => void = () => {};
let changed: () => void = () => {};
let active: () => boolean = () => true;
let load: (withDone: boolean) => void = () => {};

const tabs = new Map<string, TodoTab>();
let lastId = 0;
let on = false;
let pick = "today";
let drawnList = "";
let stamp = 0;

const TODAY = "today";
const INBOX = "inbox";

function options(): [string, string][] {
  const list: [string, string][] = [[TODAY, "今日"], [INBOX, "インボックス"]];
  for (const p of todoState.todo?.projects ?? []) if (!p.inbox) list.push([p.id, "　".repeat(p.depth) + projectName(p)]);
  return list;
}

const firstLine = (description: string) => description.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";

function row(t: TaskItem) {
  const li = tag("div", "orca-todo-row");
  li.dataset.id = t.id;
  li.onclick = () => openTask(t.id);
  li.append(span("orca-todo-name", t.content));
  const desc = firstLine(t.description);
  if (desc !== "") li.append(span("orca-todo-desc", desc));
  if (t.due) li.append(span(`orca-todo-due${t.bucket === "overdue" ? " over" : ""}`, dueLabel(t.due)));
  return li;
}

function drawList() {
  const select = $<HTMLSelectElement>("orca-todo-project");
  const choices = options();
  if (!choices.some(([v]) => v === pick)) pick = TODAY;
  const key = JSON.stringify(choices);
  if (select.dataset.options !== key) {
    select.dataset.options = key;
    select.replaceChildren(
      ...choices.map(([v, text]) => {
        const option = tag("option", "", text);
        option.value = v;
        return option;
      }),
    );
  }
  select.value = pick;
  const tasks = todoState.todo === null || (pick === INBOX && inboxOf() === undefined) ? [] : viewTasks(pick);
  const shown = JSON.stringify([pick, tasks.map((t) => [t.id, t.content, firstLine(t.description), t.due, t.bucket])]);
  if (shown === drawnList) return;
  drawnList = shown;
  $("orca-todo-list").replaceChildren(...tasks.map(row));
}

export const todoTitleOf = (t: TodoTab) => todoState.taskById.get(t.taskId)?.content ?? "Todo";

function pending() {
  const row = tag("div", "pending");
  row.append(tag("span", "spin"));
  return row;
}

function drawTab(t: TodoTab) {
  t.stamp = stamp;
  if (todoState.taskById.has(t.taskId)) renderDetail(t.body, t.taskId, { open: (id) => openTask(id), plain: true });
  else t.body.replaceChildren(pending());
}

let drawnTabs = "";

function drawFollow() {
  stamp++;
  drawList();
  if (tabs.size === 0) return;
  // Not before the data is read: a task that is not there yet is not a task that is gone (the content the last run kept is not a read of this one).
  if (todoState.todo !== null && !todoState.kept) for (const t of [...tabs.values()]) if (!todoState.taskById.has(t.taskId)) closeTodoTab(t.id);
  for (const t of tabs.values()) if (t.el.isConnected) drawTab(t);
  fitCommentInput();
  const key = JSON.stringify([...tabs.values()].map((t) => [t.id, todoTitleOf(t)]));
  if (key === drawnTabs) return;
  drawnTabs = key;
  changed();
}

export function syncOrcaTodo(shown: boolean) {
  const came = shown && !on;
  on = shown;
  drawList();
  if (came && active()) load(todoState.todo === null || todoState.kept);
}

export const drawOrcaTodoList = () => drawList();

export const orcaTodoShown = () => on;

export function openTodoTab(target: string | null, project: string, taskId: string) {
  const held = [...tabs.values()].find((t) => t.target === target && t.project === project && t.taskId === taskId);
  if (held) return held;
  const id = `task:${++lastId}`;
  const el = tag("div", "orca-todo-tab");
  el.dataset.todoTab = id;
  const body = tag("div", "orca-todo-detail");
  el.append(body);
  const tab: TodoTab = { id, target, project, taskId, stamp: -1, scroll: 0, el, body };
  el.onscroll = () => {
    tab.scroll = el.scrollTop;
  };
  tabs.set(id, tab);
  drawTab(tab);
  return tab;
}

export const todoTabsOf = (target: string | null, project: string) => [...tabs.values()].filter((t) => t.target === target && t.project === project);

export function closeTodoTab(id: string) {
  const t = tabs.get(id);
  if (!t) return;
  t.el.remove();
  tabs.delete(id);
  todoState.descEdit.delete(t.taskId);
  dropComments(t.taskId);
}

export function showTodoTabs(placements: { id: string; host: HTMLElement }[]) {
  const shown = new Set(placements.map((p) => p.id));
  for (const [id, t] of tabs) if (!shown.has(id)) t.el.remove();
  for (const { id, host } of placements) {
    const t = tabs.get(id);
    if (!t) continue;
    if (t.stamp !== stamp) drawTab(t);
    if (t.el.parentElement === host) continue;
    host.replaceChildren(t.el);
    t.el.scrollTop = t.scroll;
  }
  // The field of a comment has its height once it is in the page.
  fitCommentInput();
}

export function initOrcaTodo(screen: {
  open: (id: string) => void;
  changed: () => void;
  active?: () => boolean;
  load?: (withDone: boolean) => void;
}) {
  openTask = screen.open;
  changed = screen.changed;
  active = screen.active ?? (() => true);
  load = screen.load ?? (() => {});
  // The tabs of tasks show the data of the Todo screen, which is no longer read when Todo is off in the menu (A-50).
  useOrcaTodo({ wanted: () => screenOn("todo") && active() && (on || tabs.size > 0), draw: drawFollow });
  whileOn(
    "todo",
    () => {},
    () => {
      for (const id of [...tabs.keys()]) closeTodoTab(id);
      if (drawnTabs !== "") {
        drawnTabs = "";
        changed();
      }
    },
  );
  $<HTMLSelectElement>("orca-todo-project").onchange = (e) => {
    pick = (e.target as HTMLSelectElement).value;
    drawList();
  };
}
