import type { TaskHit } from "./bindings/TaskHit";
import { $ } from "./dom.js";
import { showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { searching, todoState } from "./todo-data.js";
import { renderTodo } from "./todo.js";

const SEARCH_DELAY_MS = 120;
let timer = 0;

// A search that fails shows its card (only when it is the latest) and draws the screen again from the last answer, so the tasks of a new load still show.
export async function searchTodo() {
  const seq = ++todoState.searchSeq;
  let hits: TaskHit[] = [];
  if (searching()) {
    try {
      hits = await invoke("todoist_search", { query: todoState.query });
    } catch (e) {
      if (seq !== todoState.searchSeq) return;
      showFailure("todo-search", e);
      renderTodo();
      return;
    }
  }
  if (seq !== todoState.searchSeq) return;
  todoState.hits = hits;
  renderTodo();
}

// It draws nothing: the caller does.
export function clearSearch() {
  clearTimeout(timer);
  todoState.query = "";
  todoState.hits = [];
  todoState.searchSeq++;
  const input = $<HTMLInputElement>("todo-search-input");
  if (input) input.value = "";
  const clear = $("todo-search-clear");
  if (clear) clear.hidden = true;
}

export function initTodoSearch() {
  const input = $<HTMLInputElement>("todo-search-input");
  input.oninput = () => {
    todoState.query = input.value;
    $("todo-search-clear").hidden = input.value === "";
    clearTimeout(timer);
    if (searching()) timer = setTimeout(() => void searchTodo(), SEARCH_DELAY_MS);
    else void searchTodo();
  };
  $("todo-search-clear").onclick = () => {
    clearSearch();
    void searchTodo();
    input.focus();
  };
}
