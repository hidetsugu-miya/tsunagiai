// A-46, A-57: Todo feature tab shown in a popout window of its own without the left sidebar (#todo-nav).
// Like `ts/todo-window.ts`, Todoist is called on open and after writes made here (`todoist_load`), while periodic reads come from the main window (`orca_popout_todo_read` -> `todoist_cached`).
import { $ } from "./dom.js";
import { CLOSE_SVG, SEARCH_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { initTodoWorkSplit, ownTodo, renderTodoSide } from "./todo.js";
import { initTodoAdd } from "./todo-add.js";
import { editingField, openTab, projectOf, pruneTabs, searching, todoState } from "./todo-data.js";
import { renderList } from "./todo-list.js";
import { initTodoSearch, searchTodo } from "./todo-search.js";

export interface TodoFeaturePage {
  fail: (e: unknown) => void;
}

const todoFeatureHtml = `<section id="todo" class="split-main side-off">
  <div id="todo-work" class="split-main">
    <div id="todo-body">
      <header>
        <h1 id="todo-title">今日</h1>
        <div id="todo-search" role="search" hidden>
          ${SEARCH_SVG}
          <input id="todo-search-input" type="text" autocomplete="off" spellcheck="false" aria-label="タスクを検索">
          <button id="todo-search-clear" class="icon-btn" type="button" aria-label="検索を消す" hidden>
            ${CLOSE_SVG}
          </button>
        </div>
      </header>
      <div id="todo-main">
        <form id="todo-token" hidden>
          <div class="row">
            <input id="todo-custom-endpoint-input" type="url" autocomplete="off" aria-label="カスタム API のエンドポイント URL" hidden>
            <input id="todo-token-input" type="password" autocomplete="off" aria-label="Todoist の API トークン">
            <button class="text-btn">保存</button>
          </div>
        </form>
        <form id="todo-add">
          <input id="todo-add-input" aria-label="タスクを追加" autocomplete="off">
          <button id="todo-add-button" class="text-btn">追加</button>
          <p id="todo-add-hint" hidden></p>
        </form>
        <div id="todo-pending"></div>
        <div id="todo-list"></div>
      </div>
    </div>
    <div id="todo-split" class="split-bar" role="separator" aria-orientation="horizontal" aria-label="詳細の高さ" aria-valuemin="35" aria-valuemax="65" aria-valuenow="50" tabindex="0" hidden><span></span></div>
    <div id="todo-side" hidden>
      <div id="todo-tools">
        <div id="todo-tabs" role="tablist" aria-label="開いているタスク"></div>
      </div>
      <div id="todo-pane"></div>
    </div>
  </div>
</section>`;

let page: TodoFeaturePage | null = null;
let mounted = false;
let quietFails = 0;

function render() {
  todoState.undrawn = false;
  if (!todoState.todo) return;
  if (!projectOf(todoState.view) && todoState.view !== "today" && todoState.view !== "inbox") todoState.view = "today";
  pruneTabs();
  renderList();
  renderTodoSide();
}

async function load(quiet: boolean, withDone: boolean, cached = false) {
  if (quiet && (editingField() || todoState.writes)) return false;
  const seq = cached ? todoState.seq : ++todoState.seq;
  try {
    const data = await (cached ? invoke("todoist_cached") : invoke("todoist_load", { withDone: withDone || todoState.doneStale }));
    quietFails = 0;
    if (data && !data.offline && !cached) todoState.doneStale = false;
    if (seq !== todoState.seq || todoState.writes) return false;
    if (data === null) {
      if (cached) return false;
      page?.fail("Todoist のトークンがありません");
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
    if (editingField()) {
      todoState.undrawn = true;
      return false;
    }
    if (quiet && same && !todoState.undrawn) return false;
    if (searching()) await searchTodo();
    else render();
  } catch (e) {
    if (!quiet || ++quietFails === 3) page?.fail(e);
  }
  return false;
}

function mount(shown: TodoFeaturePage) {
  page = shown;
  mounted = true;
  const detail = $("todo-detail");
  $("popout-feature").innerHTML = todoFeatureHtml;
  detail.hidden = true;
  detail.replaceChildren();
  delete detail.dataset.task;
  $("todo-pane").append(detail);
  initTodoWorkSplit();
  initTodoSearch();
  initTodoAdd();
  ownTodo({
    render,
    load: (quiet, withDone) => load(quiet, withDone),
    open: (id) => {
      openTab(id);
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
