// Todoist is called only when the page opens and after a change of its own (`todoist_load`): the periodic read is the Todo screen's, which tells the windows after it (`orca_popout_todo_read`), and the page then reads what that read kept (`todoist_cached`), so Todoist is called once a period whatever the number of windows.
import { $ } from "./dom.js";
import { invoke } from "./ipc.js";
import { ownTodo } from "./todo.js";
import { editingField, todoState, useTaskWindow } from "./todo-data.js";
import { renderDetail } from "./todo-detail.js";

export interface TodoWindowPage {
  fail: (e: unknown) => void;
  named: (name: string) => void;
  gone: () => void;
}

let page: TodoWindowPage | null = null;
let taskId: string | null = null;
let ended = false;
// Consecutive timed reads that failed: the card comes at the third, as the screen's log line does.
let quietFails = 0;

function render() {
  todoState.undrawn = false;
  const task = taskId === null ? undefined : todoState.taskById.get(taskId);
  if (!task) {
    // Not before the data is read: a task that is not there yet is not a task that is gone.
    if (todoState.todo && !ended) {
      ended = true;
      page?.gone();
    }
    return;
  }
  page?.named(task.content);
  renderDetail($("todo-detail"), task.id);
}

// `cached` is the read after the screen's (the notice): it takes what the screen's read kept and asks Todoist nothing, and it never ends a read of the page's own that is on its way.
// `quiet` is that read too: it reads nothing while a field is typed in or a change is on its way, and draws nothing when nothing changed. True when a token is needed.
export async function loadTodoWindow(draw: () => void | Promise<void>, fail: (e: unknown) => void, quiet: boolean, withDone: boolean, cached = false): Promise<boolean> {
  if (quiet && (editingField() || todoState.writes)) return false;
  const seq = cached ? todoState.seq : ++todoState.seq;
  try {
    const data = await (cached ? invoke("todoist_cached") : invoke("todoist_load", { withDone: withDone || todoState.doneStale }));
    quietFails = 0;
    if (data && !data.offline && !cached) todoState.doneStale = false;
    // Not while a change is in flight: the read after the last one draws.
    if (seq !== todoState.seq || todoState.writes) return false;
    if (data === null) {
      // Nothing kept is no news; a missing token is.
      if (cached) return false;
      fail("Todoist のトークンがありません");
      return true;
    }
    const text = quiet ? JSON.stringify(data) : null;
    const same = text !== null && text === todoState.text;
    todoState.text = text;
    todoState.todo = data;
    todoState.loaded = seq;
    todoState.kept = false;
    todoState.projectById = new Map(data.projects.map((p) => [p.id, p]));
    todoState.taskById = new Map(data.tasks.map((t) => [t.id, t]));
    // A field being typed in keeps what was typed; the detail is drawn by the next read.
    if (editingField()) {
      todoState.undrawn = true;
      return false;
    }
    if (quiet && same && !todoState.undrawn) return false;
    await draw();
  } catch (e) {
    if (!quiet || ++quietFails === 3) fail(e);
  }
  return false;
}

const load = (quiet: boolean, withDone: boolean, cached = false) => loadTodoWindow(render, (e) => page?.fail(e), quiet, withDone, cached);

function start(shown: TodoWindowPage) {
  page = shown;
  useTaskWindow();
  // A window shows one task: the subtask rows and the parent chip of its detail open nothing.
  ownTodo({ render, load: (quiet, withDone) => load(quiet, withDone), open: () => {} });
}

export function rereadTodo() {
  if (page !== null && taskId !== null) void load(true, false, true);
}

// The screen gives the tab again when its name changes, and tells the page after each of its reads of the tasks (`rereadTodo`): the page then reads what that read kept.
export function showTodo(id: string, shown: TodoWindowPage) {
  const detail = $("todo-detail");
  if (detail.parentElement !== $("popout-todo")) $("popout-todo").append(detail);
  if (page === null) start(shown);
  const first = taskId !== id;
  taskId = id;
  if (first) void load(false, true);
  else void load(true, false, true);
}
