// A-46, A-57: Todo feature tab shown in a popout window of its own, matching the main Todo screen (#todo-nav and #todo-nav-split included).
// Like `ts/todo-window.ts`, Todoist is called on open and after writes made here (`todoist_load`), while periodic reads come from the main window (`orca_popout_todo_read` -> `todoist_cached`).
import { $ } from "./dom.js";
import { initSplit } from "./split.js";
import { ownTodo, renderTodoModal, selectTodoTab } from "./todo.js";
import { initTodoAdd } from "./todo-add.js";
import { projectOf, pruneTabs, searching, todoState } from "./todo-data.js";
import { renderList, renderProjects } from "./todo-list.js";
import { initTodoSearch, searchTodo } from "./todo-search.js";
import { loadTodoWindow } from "./todo-window.js";
import { todoWindowHtml } from "./views/todo.js";

export interface TodoFeaturePage {
  fail: (e: unknown) => void;
}

let page: TodoFeaturePage | null = null;
let mounted = false;

function render() {
  todoState.undrawn = false;
  if (!todoState.todo) return;
  if (!projectOf(todoState.view) && todoState.view !== "today" && todoState.view !== "inbox" && todoState.view !== "completed") todoState.view = "today";
  pruneTabs();
  renderProjects();
  renderList();
  renderTodoModal();
}

const load = (quiet: boolean, withDone: boolean, cached = false) =>
  loadTodoWindow(
    () => (searching() ? searchTodo() : render()),
    (e) => page?.fail(e),
    quiet,
    withDone,
    cached,
  );

function mount(shown: TodoFeaturePage) {
  page = shown;
  mounted = true;
  // Remove #popout-todo's #todo-detail before inserting todoWindowHtml so #todo-detail stays unique.
  $("todo-detail")?.remove();
  $("popout-feature").innerHTML = todoWindowHtml;
  initSplit($("todo"), $("todo-nav-split"), { side: "left", min: 0.15, max: 0.4, initial: 0.2, property: "--side-w" });
  initTodoSearch();
  initTodoAdd();
  ownTodo({
    render,
    load: (quiet, withDone) => load(quiet, withDone),
    open: (id) => {
      selectTodoTab(id);
      render();
    },
  });
}

export function rereadTodoFeature() {
  if (mounted) void load(true, false, true);
}

export function showTodoFeature(shown: TodoFeaturePage) {
  const first = !mounted;
  if (first) mount(shown);
  else page = shown;
  if (first) void load(false, true);
  else void load(true, false, true);
}
