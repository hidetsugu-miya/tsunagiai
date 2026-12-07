import { invoke, type Commands } from "./ipc.js";
import { loadTodo, renderTodo } from "./todo.js";
import { addLabelLocal, addReminderLocal, closedChain, deleteReminderLocal, dropProjectLocal, editingField, moveLocal, moveProjectLocal, moveUnderLocal, patchTask, placeLocal, renameProjectLocal, setTodoCount, settleLocal, todoState, type TaskFields } from "./todo-data.js";
import { showFailure } from "./error-card.js";

// Completed tasks are fetched again only when asked for by one of the changes.
let todoReloadTimer = 0;
let todoReloadDone = false;

export function cancelTodoReload() {
  clearTimeout(todoReloadTimer);
}

export function scheduleTodoReload(withDone: boolean) {
  todoReloadDone ||= withDone;
  clearTimeout(todoReloadTimer);
  todoReloadTimer = setTimeout(() => {
    // The end of the last change in flight schedules it again.
    if (todoState.writes) return;
    const done = todoReloadDone;
    todoReloadDone = false;
    loadTodo(false, done);
  }, 300);
}

type Write = "todoist_add" | "todoist_add_task" | "todoist_add_subtask" | "todoist_set_done" | "todoist_update" | "todoist_create_label" | "todoist_move" | "todoist_move_under" | "todoist_place" | "todoist_delete" | "todoist_archive_project" | "todoist_delete_project" | "todoist_move_project" | "todoist_add_project" | "todoist_update_project" | "todoist_add_reminder" | "todoist_delete_reminder";
const send = invoke as (command: Write, args: unknown) => Promise<unknown>;

// `apply` first changes `todo` and draws it, so the screen does not wait for Todoist; a failed call is undone by the reload, as a removed mail row comes back.
// A load sent before a change started or ended is dropped (todoSeq): it could hold the state from before the change.
// A null answer (a token is needed) shows up in that reload.
// `redraw` false (a name saved on blur) keeps the screen: a redraw there would drop the click or focus move that ended the edit.
// `fail` takes a failed call's error in place of the failure card (the card of the Claude pane shows its own).
export async function todoCall<C extends Write>(
  command: C,
  args: Commands[C]["args"],
  control?: HTMLInputElement | HTMLButtonElement | null,
  apply?: () => void,
  redraw = true,
  fail: (e: unknown) => void = (e) => showFailure("todo-write", e),
) {
  if (control) control.disabled = true;
  todoState.writes++;
  todoState.seq++;
  let answer = null as Commands[C]["result"];
  try {
    if (apply) {
      apply();
      todoState.taskById = new Map(todoState.todo!.tasks.map((t) => [t.id, t]));
      setTodoCount(todoState.todo!.tasks);
      // The screen no longer matches the last load, so a quiet reload must not skip drawing as unchanged.
      todoState.text = null;
      // Like a load: a field being typed in keeps what was typed, and the redraw waits.
      if (!redraw || editingField()) todoState.undrawn = true;
      else renderTodo();
    }
    answer = (await send(command, args)) as Commands[C]["result"];
  } catch (e) {
    fail(e);
  } finally {
    todoState.writes--;
    todoState.seq++;
  }
  if (control) control.disabled = false;
  // Only completing or reopening a task changes the completed ones.
  scheduleTodoReload(command === "todoist_set_done");
  return answer;
}

// A due text is put on the task as Rust reads it (`todoist_picked_due`, which asks Todoist nothing), before the change starts; the other fields need no wait. If that read fails, the task is not changed at once, and the change still goes to Todoist.
export async function saveTask(id: string, fields: TaskFields, redraw = !("content" in fields)) {
  const picked = fields.dueString === undefined ? null : await invoke("todoist_picked_due", { text: fields.dueString }).catch(() => null);
  return todoCall("todoist_update", { id, ...fields }, null, () => patchTask(id, fields, picked), redraw);
}
export const createLabel = (id: string, name: string, labels: string[]) =>
  todoCall("todoist_create_label", { id, name, labels }, null, () => addLabelLocal(id, name));
export const moveTask = (id: string, projectId: string) => todoCall("todoist_move", { id, projectId }, null, () => moveLocal(id, projectId));
export async function moveUnder(id: string, parentId: string) {
  // The local move opens the parent so the moved row shows: a failed call closes it again if it was closed.
  const wasOpen = todoState.openTasks.has(parentId);
  const answer = await todoCall("todoist_move_under", { id, parentId }, null, () => moveUnderLocal(id, parentId));
  if (answer === null && !wasOpen) todoState.openTasks.delete(parentId);
  return answer;
}
// The local move opens the parent so the moved row shows: a failed call closes it again if it was closed.
export async function placeTask(id: string, parentId: string | null, projectId: string | null, beforeId: string | null) {
  const wasOpen = parentId !== null && todoState.openTasks.has(parentId);
  const answer = await todoCall("todoist_place", { id, parentId, projectId, beforeId }, null, () => placeLocal(id, parentId, projectId, beforeId));
  if (answer === null && parentId !== null && !wasOpen) todoState.openTasks.delete(parentId);
  return answer;
}
// T-8: nothing changes on the screen first: the answer is the new project, and the reload that the caller makes brings it into the list. `control` (the name field) is held while the call runs.
export const addProject = (name: string, parentId: string | null, control: HTMLInputElement, fail: (e: unknown) => void) =>
  todoCall("todoist_add_project", { name, parentId }, control, undefined, true, fail);
export const renameProject = (id: string, name: string, redraw = true) => todoCall("todoist_update_project", { id, name }, null, () => renameProjectLocal(id, name), redraw);
// T-8: the project and what is nested under it go from the list at once; the reload brings them back if Todoist refused.
export const archiveProject = (id: string) => todoCall("todoist_archive_project", { id }, null, () => dropProjectLocal(id));
export const deleteProject = (id: string) => todoCall("todoist_delete_project", { id }, null, () => dropProjectLocal(id));
// T-8: the project and what is nested under it move at once to the end of the new parent's sub-projects (null: the top level); the reload undoes it if Todoist refused.
export async function moveProject(id: string, parentId: string | null) {
  // The local move opens the parent and the projects above it so the moved row shows: a failed call closes again those that were closed.
  const wasClosed = parentId === null ? [] : closedChain(parentId);
  const answer = await todoCall("todoist_move_project", { id, parentId }, null, () => moveProjectLocal(id, parentId));
  if (answer === null) for (const closed of wasClosed) todoState.closedProjects.add(closed);
  return answer;
}
export const setTaskDone = (id: string, done: boolean, box: HTMLInputElement) =>
  todoCall("todoist_set_done", { id, done }, box, () => settleLocal(id, done));
// T-1: optimistic; a failure is undone by the reload.
export function addReminder(
  itemId: string,
  params: { kind: "relative"; minuteOffset: number } | { kind: "absolute"; dueDate: string; dueTime: string | null },
) {
  const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (params.kind === "relative") {
    return todoCall(
      "todoist_add_reminder",
      { itemId, kind: "relative", minuteOffset: params.minuteOffset, dueDate: null },
      null,
      () => addReminderLocal(itemId, { id: tempId, kind: "relative", minuteOffset: params.minuteOffset, dueDate: null, dueTime: null }),
    );
  }
  const dueDate = params.dueTime ? `${params.dueDate}T${params.dueTime}:00` : params.dueDate;
  return todoCall(
    "todoist_add_reminder",
    { itemId, kind: "absolute", minuteOffset: null, dueDate },
    null,
    () => addReminderLocal(itemId, { id: tempId, kind: "absolute", minuteOffset: null, dueDate: params.dueDate, dueTime: params.dueTime }),
  );
}
export const deleteReminder = (itemId: string, id: string) =>
  todoCall("todoist_delete_reminder", { id }, null, () => deleteReminderLocal(itemId, id));
