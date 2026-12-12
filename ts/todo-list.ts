import type { CompletedTaskItem } from "./bindings/CompletedTaskItem";
import type { Due } from "./bindings/Due";
import type { HitSpan } from "./bindings/HitSpan";
import type { ProjectItem } from "./bindings/ProjectItem";
import type { TaskHit } from "./bindings/TaskHit";
import type { TaskItem } from "./bindings/TaskItem";
import { $, composing, tag } from "./dom.js";
import { isoDate } from "./format.js";
import { confirmDelete } from "./hint.js";
import { ARCHIVE_SVG, CHECK_CIRCLE_SVG, CHECK_SVG, CHEVRON_SVG, CLOCK_SVG, COMMENT_SVG, DATE_SVG, DAY_SVG, DELETE_SVG, EDIT_SVG, FOLDER_SVG, GRIP_SVG, INBOX_SVG, LINK_SVG, OPEN_SVG, OUTDENT_SVG, PLUS_SVG, RETURN_SVG, SUB_SVG, TAG_SVG } from "./icons.js";
import { rowButton } from "./inbox-rows.js";
import { invoke } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";
import { currentScreen, setScreen } from "./nav.js";
import { addFormOpen, closeAddForm, openAddForm, placeAdd, updateAddMode } from "./todo-add.js";
import { openDuePop, openProjectMenu } from "./todo-detail.js";
import { canMoveUnder, dueLabel, duePassedTodayTasks, editingField, inboxOf, inlineMarkdownHtml, isDueToday, isTaskWindow, moveTargets, type Place, placesAt, PRIORITY_COLORS, projectName, projectOf, searching, setTodoCount, subRows, TODO_GROUPS, todoState, viewProjectId, viewTasks } from "./todo-data.js";
import { clearSearch } from "./todo-search.js";
import { addProject, archiveProject, cancelTodoReload, deleteProject, moveProject, moveTask, moveUnder, placeTask, renameProject, saveTask, setTaskDone } from "./todo-write.js";
import { loadTodo, openTodoTab, renderTodo, todoMode } from "./todo.js";
import { copyText } from "./view.js";
import { showFailure } from "./error-card.js";

function openView(view: string) {
  const open = () => {
    todoState.view = view;
    closeAddForm();
    // The tabs stay (T-10).
    clearSearch();
    renderTodo();
  };
  // The list is in the Todo side pane, and may also be called after creating a project.
  if (!document.getElementById("nav-todo") || currentScreen() === "todo") open();
  else setScreen("todo", undefined, open);
}

function projectButton(view: string, icon: string, name: string, count: number) {
  const b = tag("button", "proj");
  b.setAttribute("aria-current", String(view === todoState.view));
  b.dataset.view = view;
  if (typeof icon === "string" && icon.startsWith("<")) b.innerHTML = icon;
  else {
    const dot = tag("span", "pdot");
    dot.style.background = icon;
    b.append(dot);
  }
  b.append(tag("span", "name", name), tag("span", "count", String(count)));
  b.onclick = () => openView(view);
  return b;
}

// T-8: the row that takes the name of the project to make, under `parentId` (null: at the end of the top level). One at a time.
// The row is kept across the redraws, which a refresh makes, so that the text and the focus stay.
interface ProjectDraft {
  parentId: string | null;
  row: HTMLElement;
  input: HTMLInputElement;
  add: HTMLButtonElement;
  busy: boolean;
}
let draft: ProjectDraft | null = null;

// Not while the project is being made: the answer closes the row or gives it back.
const pressedOutside = (e: PointerEvent) => {
  if (draft && !draft.busy && !draft.row.contains(e.target as Node)) closeDraft();
};

function closeDraft() {
  document.removeEventListener("pointerdown", pressedOutside, true);
  draft?.row.remove();
  draft = null;
}

// The list of the left menu is drawn from the data of the Todo screen, which is read again only while that screen is shown.
// The reload that the write schedules is cancelled, or it would drop this one.
async function showCreated(id: string) {
  const reload = async () => {
    cancelTodoReload();
    await loadTodo(false, false);
    if (projectOf(id)) openView(id);
  };
  // setScreen does not switch while the question of D-10 is shown, so the reload waits for its onDone.
  if (!document.getElementById("nav-todo") || currentScreen() === "todo") await reload();
  else setScreen("todo", undefined, () => void reload());
}

async function makeProject(d: ProjectDraft) {
  const name = d.input.value.trim();
  if (!name || d.busy) return;
  d.busy = true;
  d.add.disabled = true;
  let failed = false;
  const created = await addProject(name, d.parentId, d.input, (e) => {
    failed = true;
    showFailure("todo-write", e);
  });
  d.busy = false;
  if (draft !== d) return;
  if (failed) {
    d.add.disabled = !d.input.value.trim();
    d.input.focus();
    return;
  }
  closeDraft();
  if (created) await showCreated(created.id);
}

function openDraft(parentId: string | null) {
  if (draft?.parentId === parentId) {
    draft.input.focus();
    return;
  }
  closeDraft();
  // The parent opens first, so that the row shows.
  if (parentId !== null) todoState.closedProjects.delete(parentId);
  const input = tag("input", "proj-new-input");
  input.setAttribute("aria-label", "プロジェクトの名前");
  const add = tag("button", "icon-btn proj-new-save");
  add.setAttribute("aria-label", "追加");
  add.innerHTML = CHECK_SVG;
  add.disabled = true;
  const d: ProjectDraft = { parentId, row: tag("div", "proj-new"), input, add, busy: false };
  d.row.append(input, add);
  input.oninput = () => (add.disabled = d.busy || !input.value.trim());
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") void makeProject(d);
    else if (e.key === "Escape" && !d.busy) closeDraft();
  };
  add.onclick = () => void makeProject(d);
  draft = d;
  document.addEventListener("pointerdown", pressedOutside, true);
  renderProjects();
  input.focus();
}

// Puts the row of the draft in `lines`, after the last row under its parent. A parent that has no row (gone, or under a closed project) takes the draft with it.
function placeDraft(lines: HTMLElement[], under: Map<string, string>) {
  if (!draft) return;
  const { parentId, row } = draft;
  let at = lines.length - 1;
  if (parentId !== null) {
    const parent = todoState.projectById.get(parentId);
    at = -1;
    for (const [i, line] of lines.entries()) if (line.dataset.project === parentId || line.dataset.under?.split(" ").includes(parentId)) at = i;
    if (!parent || at < 0) return closeDraft();
    row.dataset.under = `${under.get(parentId) ?? ""} ${parentId}`.trim();
  } else row.dataset.under = "";
  row.style.paddingLeft = `${10 + (parentId === null ? 0 : todoState.projectById.get(parentId)!.depth + 1) * 16}px`;
  lines.splice(at + 1, 0, row);
}

function movePlaces(p: ProjectItem) {
  const places: MenuItem[] = moveTargets(p).map((x) => ({ label: x.name, color: x.color, current: false, depth: x.depth, pick: () => void moveProject(p.id, x.id) }));
  if (p.parentId !== null) places.unshift({ label: "一番上の階層", color: "", icon: FOLDER_SVG, current: false, pick: () => void moveProject(p.id, null) });
  return places;
}

function editProjectName(p: ProjectItem) {
  const button = document.querySelector<HTMLElement>(`#todo-projects .proj[data-view="${CSS.escape(p.id)}"]`);
  if (!button) return;
  closeDraft();
  const line = button.closest(".proj-line");
  line?.classList.add("renaming");
  const box = tag("div", "proj proj-renaming");
  const dot = tag("span", "pdot");
  dot.style.background = p.color;
  const input = tag("input", "proj-rename-input");
  input.value = p.name;
  input.setAttribute("aria-label", "プロジェクトの名前");
  box.append(dot, input);
  let finished = false;
  const finish = (save: boolean, fromBlur = false) => {
    if (finished) return;
    finished = true;
    line?.classList.remove("renaming");
    const next = input.value.trim();
    const changed = save && next !== "" && next !== p.name;
    if (changed) {
      button.querySelector(".name")!.textContent = next;
      if (fromBlur && todoState.view === p.id) $("todo-title").textContent = next;
    }
    box.replaceWith(button);
    if (changed) void renameProject(p.id, next, !fromBlur);
    else if (todoState.undrawn && todoState.todo) renderTodo();
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  };
  input.onblur = () => finish(true, true);
  button.replaceWith(box);
  input.focus();
  input.select();
}

function projectLinkMenuItem(p: ProjectItem): MenuItem {
  const name = p.inbox ? "インボックス" : p.name;
  return {
    label: `${name}のリンクをコピー`,
    color: "",
    icon: LINK_SVG,
    current: false,
    pick: () => void copyText(p.url, "リンクをコピーしました"),
  };
}

// 削除 asks first, as it cannot be undone.
function openProjectActions(row: HTMLElement, p: ProjectItem, e: MouseEvent) {
  if (p.inbox) {
    if (p.url === "") return;
    e.preventDefault();
    openMenu(row, [projectLinkMenuItem(p)], { at: { x: e.clientX, y: e.clientY } });
    return;
  }
  e.preventDefault();
  const at = { x: e.clientX, y: e.clientY };
  const places = movePlaces(p);
  const items: MenuItem[] = [];
  if (p.url !== "") items.push(projectLinkMenuItem(p));
  items.push(
    { label: "名前を変更", color: "", icon: EDIT_SVG, current: false, pick: () => editProjectName(p) },
    { label: "移動", color: "", icon: FOLDER_SVG, current: false, disabled: places.length === 0, pick: () => openMenu(row, places, { at }) },
    { label: "アーカイブ", color: "", icon: ARCHIVE_SVG, current: false, pick: () => void archiveProject(p.id) },
    { label: "削除", color: "", icon: DELETE_SVG, current: false, danger: true, pick: () => confirmDelete(document.querySelector<HTMLElement>(`#todo-projects .proj[data-view="${CSS.escape(p.id)}"]`) ?? row, p.name, () => void deleteProject(p.id)) },
  );
  openMenu(row, items, { at });
}

export function renderProjects() {
  if (!$("todo-projects")) return;
  const todo = todoState.todo!;
  const inbox = inboxOf();
  const counts = new Map<string, number>();
  let today = 0;
  for (const t of todo.tasks) {
    if (isDueToday(t)) today++;
    if (!t.parent) counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
  }
  setTodoCount(todo.tasks);
  const parents = new Set(todo.projects.map((p) => p.parentId));
  const hidden = new Set<string>();
  // The ids of the projects a project is nested under, for the toggle's animation.
  const under = new Map<string, string>();
  const lines: HTMLElement[] = [];
  for (const p of todo.projects) {
    if (p.parentId && (hidden.has(p.parentId) || todoState.closedProjects.has(p.parentId))) {
      hidden.add(p.id);
      continue;
    }
    under.set(p.id, p.parentId ? `${under.get(p.parentId) ?? ""} ${p.parentId}`.trim() : "");
    if (p === inbox) continue;
    const line = tag("div", "proj-line");
    line.dataset.under = under.get(p.id);
    line.dataset.project = p.id;
    line.style.paddingLeft = `${p.depth * 16}px`;
    const button = projectButton(p.id, p.color, p.name, counts.get(p.id) ?? 0);
    button.oncontextmenu = (e) => openProjectActions(button, p, e);
    projectDrag(button, line, p);
    line.append(button, addSub(p));
    if (parents.has(p.id)) {
      line.classList.add("parent");
      const closed = todoState.closedProjects.has(p.id);
      line.append(
        toggleButton(p.id, closed ? "サブプロジェクトを開く" : "サブプロジェクトを閉じる", !closed, () =>
          toggleNested(
            $("todo-projects"),
            p.id,
            closed,
            () => (closed ? todoState.closedProjects.delete(p.id) : todoState.closedProjects.add(p.id)),
            renderProjects,
          ),
        ),
      );
    }
    lines.push(line);
  }
  placeDraft(lines, under);
  const focused = draft?.row.contains(document.activeElement);
  const inboxBtn = projectButton("inbox", INBOX_SVG, "インボックス", counts.get(inbox?.id as string) ?? 0);
  if (inbox) inboxBtn.oncontextmenu = (e) => openProjectActions(inboxBtn, inbox, e);
  $("todo-projects").replaceChildren(
    inboxBtn,
    projectButton("today", DAY_SVG, "今日", today),
    projectButton("completed", CHECK_CIRCLE_SVG, "完了済み", todo.completed.length),
    tag("h3", "", "プロジェクト"),
    ...lines,
    addTop(),
  );
  if (focused) draft!.input.focus();
}

export function renderLeftTodoCards() {
  if (isTaskWindow()) return;
  const host = $("left-todo-cards");
  if (!host) return;
  const dueNow = duePassedTodayTasks();
  if (dueNow.length === 0) {
    host.replaceChildren();
    return;
  }
  const rows = dueNow.map((t) => {
    const card = tag("div", "left-todo-card");
    card.dataset.id = t.id;
    if (todoState.selected === t.id) card.classList.add("selected");
    const cb = tag("input", "check") as HTMLInputElement;
    cb.type = "checkbox";
    cb.style.setProperty("--p", PRIORITY_COLORS[t.priority] ?? PRIORITY_COLORS[4]);
    cb.setAttribute("aria-label", "完了");
    cb.onclick = (e) => e.stopPropagation();
    cb.onchange = () => void setTaskDone(t.id, cb.checked, cb);
    const body = tag("div", "left-todo-body");
    body.append(tag("div", "left-todo-title", t.content));
    const meta = tag("div", "left-todo-meta");
    if (t.due) {
      const due = tag("span", "left-todo-due");
      due.innerHTML = DATE_SVG;
      due.append(dueLabel(t.due));
      meta.append(due);
    }
    const p = projectOf(t.projectId);
    if (p && !p.inbox) {
      const proj = tag("span", "left-todo-proj");
      const dot = tag("span", "pdot");
      dot.style.background = p.color;
      proj.append(dot, tag("span", "pname", p.name));
      meta.append(proj);
    }
    if (meta.childNodes.length) body.append(meta);
    card.append(cb, body);
    card.onclick = () => {
      const open = () => openTodoTab(t.id);
      if (currentScreen() === "todo") open();
      else setScreen("todo", undefined, open);
    };
    return card;
  });
  host.replaceChildren(...rows);
}

// Shown while the pointer or the focus is on the row (the CSS); the inbox has no row to put it on.
function addSub(p: ProjectItem) {
  const b = tag("button", "icon-btn proj-add");
  b.setAttribute("aria-label", "サブプロジェクトを追加");
  b.innerHTML = PLUS_SVG;
  b.onclick = () => openDraft(p.id);
  return b;
}

function addTop() {
  const b = tag("button", "proj-add-top");
  b.innerHTML = PLUS_SVG;
  b.append(tag("span", "name", "プロジェクトを追加"));
  b.onclick = () => openDraft(null);
  return b;
}

// The chevron that opens or closes what is nested under a project or a task. It must not reach the row or button it sits on.
function toggleButton(id: string, label: string, expanded: boolean, toggle: () => void) {
  const b = tag("button", "icon-btn toggle");
  b.dataset.id = id;
  b.setAttribute("aria-label", label);
  b.setAttribute("aria-expanded", String(expanded));
  b.innerHTML = CHEVRON_SVG;
  b.onclick = (e) => {
    e.stopPropagation();
    toggle();
  };
  return b;
}

const INDENT = 28;
const SLIDE = { duration: 180, easing: "ease" };
// Clips the row to its shrinking height but not on the left, where a row's own toggle sits outside it (overflow: hidden would cut the toggle).
const CLIP = "inset(0 0 0 -30px)";
const SHRUNK = { height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0, marginTop: 0, marginBottom: 0, clipPath: CLIP };
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
// The toggles whose rows are sliding shut; a click on one meanwhile does nothing.
const closing = new Set<string>();

function fullSize(el: Element) {
  const s = getComputedStyle(el);
  return { height: s.height, opacity: s.opacity, paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, marginTop: s.marginTop, marginBottom: s.marginBottom, clipPath: CLIP };
}

function slide(box: HTMLElement, id: string, opening: boolean) {
  const key = CSS.escape(id);
  const rows = [...box.querySelectorAll(`[data-under~="${key}"]`)];
  for (const el of rows) for (const a of el.getAnimations()) a.cancel();
  const sizes = rows.map(fullSize);
  const turn = [{ transform: "rotate(0deg)" }, { transform: "rotate(90deg)" }];
  const fill = opening ? "none" : "forwards";
  for (const [i, el] of rows.entries()) el.animate(opening ? [SHRUNK, sizes[i]] : [sizes[i], SHRUNK], { ...SLIDE, fill });
  box.querySelector(`.toggle[data-id="${key}"] svg`)!.animate(opening ? turn : turn.reverse(), { ...SLIDE, fill });
}

// An open draws first and slides the new rows in; a close slides the rows shut first, since the redraw takes them away.
// A redraw from elsewhere meanwhile is harmless: the timer still ends the close, and the state is drawn once more.
// The timer draws what the screen shows by then (the detail opened, or the token form with no data), not `redraw`.
// A timer, not the animations' end: they do not run while the window is not painting.
function toggleNested(box: HTMLElement, id: string, opening: boolean, change: () => void, redraw: () => void) {
  const key = `${box.id}/${id}`;
  if (closing.has(key)) return;
  const quiet = still();
  if (opening) {
    change();
    redraw();
    if (!quiet) slide(box, id, true);
    return;
  }
  closing.add(key);
  if (!quiet) slide(box, id, false);
  setTimeout(() => {
    closing.delete(key);
    change();
    // Like a load: a name or a drag begun during the slide is kept, and drawn after it.
    if (editingField()) todoState.undrawn = true;
    else if (todoState.todo) renderTodo();
  }, quiet ? 0 : SLIDE.duration);
}

export function checkBox(color: string, checked: boolean, label: string) {
  const box = tag("input", "check");
  box.type = "checkbox";
  box.checked = checked;
  box.setAttribute("aria-label", label);
  box.style.setProperty("--p", color);
  return box;
}

function taskRows(t: TaskItem, showProject: boolean, under: string[] = []): HTMLElement[] {
  const li = taskRow(t, showProject);
  li.style.marginLeft = `${under.length * INDENT}px`;
  li.dataset.under = under.join(" ");
  const subs = showProject ? [] : subRows(t);
  if (subs.length === 0) return [li];
  const open = todoState.openTasks.has(t.id);
  li.append(
    toggleButton(t.id, open ? "サブタスクを閉じる" : "サブタスクを開く", open, () =>
      toggleNested($("todo-list"), t.id, !open, () => (open ? todoState.openTasks.delete(t.id) : todoState.openTasks.add(t.id)), renderList),
    ),
  );
  return open ? [li, ...subs.flatMap((s) => taskRows(s, showProject, [...under, t.id]))] : [li];
}

function metaChip(cls: string, icon: string, text: string | Node[]) {
  const chip = tag("span", cls);
  chip.innerHTML = icon;
  chip.append(...(typeof text === "string" ? [text] : text));
  return chip;
}

// `spans` are UTF-16 ranges, in order and apart from each other, as Rust gives them (T-9).
function marked(text: string, spans: HitSpan[] = []): Node[] {
  const nodes: Node[] = [];
  let at = 0;
  for (const { start, end } of spans) {
    if (start > at) nodes.push(document.createTextNode(text.slice(at, start)));
    nodes.push(tag("mark", "", text.slice(start, end)));
    at = end;
  }
  if (at < text.length || nodes.length === 0) nodes.push(document.createTextNode(text.slice(at)));
  return nodes;
}

// or, in a search, the first line a hit is in, so that the row shows why it was found.
function descLine(description: string, spans: HitSpan[]) {
  let first: { text: string; spans: HitSpan[] } | undefined;
  let at = 0;
  for (const line of description.split("\n")) {
    const start = at + line.length - line.trimStart().length;
    at += line.length + 1;
    const text = line.trim();
    if (!text) continue;
    const inLine = spans.filter((s) => s.start >= start && s.end <= start + text.length).map((s) => ({ start: s.start - start, end: s.end - start }));
    if (inLine.length) return { text, spans: inLine };
    first ??= { text, spans: [] };
  }
  return first;
}

export interface TodoRowSpec {
  id: string;
  content: string;
  description: string;
  due: Due | null;
  overdue: boolean;
  labels: string[];
  subDone: number;
  subTotal: number;
  commentCount?: number;
  done?: boolean;
  selected?: boolean;
  priorityColor: string;
  descClass?: string;
  hit?: TaskHit;
  parentName?: string;
  projectId?: string;
  task?: TaskItem;
  unparent?: boolean;
  onOpen?: () => void;
  beforeActions?: (name: HTMLElement) => HTMLElement[];
  afterActions?: HTMLElement[];
}

export function todoRow(spec: TodoRowSpec) {
  const done = !!spec.done;
  const li = tag("li", `task tall${done ? " done" : ""}`);
  if (spec.selected) li.classList.add("selected");
  if (spec.task) li.dataset.id = spec.id;
  const box = checkBox(spec.priorityColor, done, done ? "未完了に戻す" : "完了にする");
  if (spec.onOpen) {
    li.onclick = spec.onOpen;
    // The row opens the task on click; the checkbox must not.
    box.onclick = (e) => e.stopPropagation();
  }
  box.onchange = () => {
    li.classList.toggle("done", box.checked);
    setTaskDone(spec.id, box.checked, box);
  };
  const line = tag("div", "t");
  const name = tag("span", "tname");
  name.append(...marked(spec.content, spec.hit?.name));
  line.append(name);
  const body = tag("div", "body");
  body.append(line);
  li.append(box, body);
  if (!done) {
    // Underlined when it is an address, though it is not a link: the row opens the task.
    const first = descLine(spec.description, spec.hit?.description ?? []);
    if (first) {
      const desc = tag("div", `${spec.descClass ?? "desc"}${/^https?:\/\//.test(first.text) ? " url" : ""}`);
      desc.innerHTML = inlineMarkdownHtml(first.text, first.spans);
      li.append(desc);
    }
    const chips = tag("span", "chips");
    if (spec.due) chips.append(metaChip(`due${spec.overdue ? " over" : ""}`, DATE_SVG, dueLabel(spec.due)));
    if (spec.commentCount) chips.append(metaChip("comments", COMMENT_SVG, String(spec.commentCount)));
    for (const [i, label] of spec.labels.entries()) chips.append(metaChip("label", TAG_SVG, marked(label, spec.hit?.labels[i])));
    if (spec.subTotal) chips.append(metaChip("subcount", SUB_SVG, `${spec.subDone}/${spec.subTotal}`));
    if (spec.parentName) chips.append(tag("span", "parent", spec.parentName));
    if (chips.childElementCount || spec.projectId !== undefined) {
      const meta = tag("div", "meta");
      meta.append(chips);
      if (spec.projectId !== undefined) {
        const p = projectOf(spec.projectId);
        const tagEl = tag("div", "ptag");
        const dot = tag("span", "pdot");
        dot.style.background = p?.color as string;
        tagEl.append(dot, tag("span", "pname", projectName(p)));
        meta.append(tagEl);
      }
      li.append(meta);
    }
    if (spec.task) {
      const task = spec.task;
      const actions = tag("div", "row-actions");
      if (spec.beforeActions) actions.append(...spec.beforeActions(name));
      actions.append(rowButton("project-row", "プロジェクトを移動", FOLDER_SVG, (button) => openProjectMenu(button, task)));
      // A subtask stands alone in its own project, at the end of the top-level tasks.
      if (spec.unparent) actions.append(rowButton("unparent-row", "親タスクから外す", OUTDENT_SVG, () => moveTask(task.id, task.projectId)));
      if (spec.afterActions) actions.append(...spec.afterActions);
      li.append(actions);
    }
  }
  return li;
}

function taskRow(t: TaskItem, showProject: boolean, hit?: TaskHit) {
  const li = todoRow({
    id: t.id,
    content: t.content,
    description: t.description,
    due: t.due,
    overdue: t.bucket === "overdue",
    labels: t.labels,
    subDone: t.subDone,
    subTotal: t.subTotal,
    selected: todoState.selected === t.id,
    priorityColor: PRIORITY_COLORS[t.priority],
    hit,
    parentName: showProject ? t.parent?.content : undefined,
    projectId: showProject ? t.projectId : undefined,
    task: t,
    unparent: !!t.parent,
    onOpen: () => {
      // A drag that starts in the name field and ends elsewhere on the row clicks the row; the edit keeps it.
      if (li.querySelector(".row-edit")) return;
      openTodoTab(t.id);
    },
    beforeActions: (name) => [
      rowButton("edit-row", "名前を変更", EDIT_SVG, () => editRowName(name, t)),
      rowButton("due-row", "期限を変更", DATE_SVG, (button) => openDuePop(button, t)),
    ],
    afterActions: [rowButton("open-row", "Todoist で開く", OPEN_SVG, () => invoke("todoist_open", { id: t.id }).catch((e) => showFailure("todo-list", e)))],
  });
  // The whole row is a drag handle too (T-2), with no preventDefault so a press that moves less than 4px still opens the task.
  li.onpointerdown = (e) => {
    if (e.button !== 0) return;
    if ((e.target as Element | null)?.closest(".check, .row-actions, .row-edit, .toggle, .grip")) return;
    startTaskDrag(e, li, li, t);
  };
  li.append(gripOf(li, t));
  return li;
}

function projectTarget(el: Element | null | undefined, t: TaskItem, e?: PointerEvent) {
  let proj = el?.closest<HTMLElement>("#todo-projects .proj");
  if (!proj && e && el?.closest(".detail-modal-scrim") && !el.closest(".detail-modal")) {
    for (const hit of document.elementsFromPoint(e.clientX, e.clientY)) {
      proj = hit.closest<HTMLElement>("#todo-projects .proj");
      if (proj) break;
    }
  }
  if (!proj) return undefined;
  const targetId = viewProjectId(proj.dataset.view!);
  return targetId !== undefined && (targetId !== t.projectId || t.parent) ? proj : null;
}

function dropTarget(el: Element | null | undefined, t: TaskItem) {
  const proj = projectTarget(el, t);
  if (proj !== undefined) return proj;
  const row = el?.closest<HTMLElement>("#todo-list li.task");
  return row && canMoveUnder(t, row.dataset.id!) ? row : null;
}

const markDrop = (next: object | null, prev: object | null) => {
  (prev as HTMLElement | null)?.classList.remove("drop");
  (next as HTMLElement | null)?.classList.add("drop");
};

// Pointer events, not HTML5 drag and drop, which clashes with the window's file drop (T-2, T-8).
function pressDrag<T extends object>(
  e: PointerEvent,
  anchor: HTMLElement,
  label: string,
  row: HTMLElement,
  find: (el: Element | null | undefined, e: PointerEvent) => T | null,
  drop: (target: T | null) => void,
  show: (next: T | null, prev: T | null) => void = markDrop,
) {
  const pointer = e.pointerId;
  // Keeps the events coming outside the window; if a redraw takes the anchor out, they still reach the document.
  anchor.setPointerCapture(pointer);
  const [x0, y0] = [e.clientX, e.clientY];
  let ghost: HTMLElement | null = null;
  let over: T | null = null;
  // On the document, not the anchor: a redraw during the drag takes the anchor out, and its events would stop.
  const mine = (f: (e: PointerEvent) => void) => (e: PointerEvent) => e.pointerId === pointer && f(e);
  const move = mine((e) => {
    if (!ghost) {
      // A press that hardly moves is not a drag.
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < 4) return;
      todoState.dragging = true;
      ghost = tag("div", "drag-ghost", label);
      document.body.append(ghost);
      row.classList.add("dragging");
      document.body.classList.add("dragging-task");
    }
    // Read before the ghost moves, so the move does not force a style recalculation each time.
    const next = find(document.elementFromPoint(e.clientX, e.clientY), e);
    ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    if (next === over) return;
    show(next, over);
    over = next;
  });
  const up = mine(() => end(true));
  const cancel = mine(() => end(false));
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && end(false);
  const end = (release: boolean) => {
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
    document.removeEventListener("keydown", onKey);
    if (!ghost) return;
    const target = release ? over : null;
    (ghost as HTMLElement).remove();
    ghost = null;
    show(null, over);
    row.classList.remove("dragging");
    document.body.classList.remove("dragging-task");
    todoState.dragging = false;
    // The click that ends a drag may go to what is under the pointer (a project button); it must not act.
    const swallow = (e: Event) => e.stopPropagation();
    document.addEventListener("click", swallow, true);
    setTimeout(() => document.removeEventListener("click", swallow, true));
    drop(target);
  };
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  document.addEventListener("keydown", onKey);
}

type ListDrop = HTMLElement | (Place & { left: number; right: number; top: number });

function placeAt(el: Element | null | undefined, e: PointerEvent, t: TaskItem, root?: TaskItem): ListDrop | null {
  const [rowQuery, boxQuery] = root ? ["#todo-detail .subs li.task[data-id]:not(.done)", "#todo-detail .subs"] : ["#todo-list li.task", "#todo-list"];
  const rows = [...document.querySelectorAll<HTMLElement>(rowQuery)];
  // Over the indent left of a subtask row there is no row: the row at the pointer's height counts, so the pointer can go left to a shallower depth.
  const row = el?.closest<HTMLElement>(rowQuery) ?? (el?.closest(boxQuery) ? rows.find((r) => r.getBoundingClientRect().top <= e.clientY && e.clientY < r.getBoundingClientRect().bottom) : undefined);
  if (!row) return null;
  const box = row.getBoundingClientRect();
  const lower = e.clientY > box.top + box.height / 2;
  const places = placesAt(rows.map((r) => r.dataset.id!), rows.indexOf(row) + (lower ? 1 : 0), t, root);
  // The list's rows are indented by their own margin, so its left is the list's; the detail's rows are all at depth 0, so theirs is the row's.
  const list = (root ? row : row.parentElement!).getBoundingClientRect();
  const want = (e.clientX - list.left) / INDENT;
  let best: Place | undefined;
  for (const p of places) if (!best || Math.abs(p.depth - want) < Math.abs(best.depth - want)) best = p;
  return best ? { ...best, left: list.left + best.depth * INDENT, right: list.right, top: lower ? box.bottom : box.top } : null;
}

// The line of the place a drop would land at (T-2), in the page, not in the list, which a redraw would empty.
let dropLine: HTMLElement | null = null;

function showListDrop(next: ListDrop | null, prev: ListDrop | null) {
  if (prev instanceof HTMLElement) prev.classList.remove("drop");
  if (next instanceof HTMLElement) next.classList.add("drop");
  if (!next || next instanceof HTMLElement) {
    dropLine?.remove();
    dropLine = null;
    return;
  }
  dropLine ??= document.body.appendChild(tag("div", "drop-line"));
  dropLine.style.left = `${next.left}px`;
  dropLine.style.top = `${next.top - 1}px`;
  dropLine.style.width = `${next.right - next.left}px`;
}

function startTaskDrag(e: PointerEvent, anchor: HTMLElement, li: HTMLElement, t: TaskItem, root?: TaskItem) {
  if (root || (li.closest("#todo-list") && todoState.view !== "today" && !searching())) {
    let last: ListDrop | null = null;
    // The same place gives the same object, so a move that does not change it draws nothing.
    const find = (el: Element | null | undefined, ev: PointerEvent) => {
      const next: ListDrop | null = root
        ? (placeAt(el, ev, t, root) ?? projectTarget(el, t, ev) ?? null)
        : (projectTarget(el, t, ev) ?? placeAt(el, ev, t, root));
      const same = last && next && !(next instanceof HTMLElement) && !(last instanceof HTMLElement) && next.parentId === last.parentId && next.beforeId === last.beforeId && next.top === last.top && next.left === last.left;
      if (!same) last = next;
      return last;
    };
    pressDrag(e, anchor, t.content, li, find, (target) => {
      last = null;
      if (target instanceof HTMLElement) {
        const view = target.dataset.view!;
        const projectId = viewProjectId(view);
        if (projectId) {
          moveTask(t.id, projectId);
          openView(view);
        }
      } else if (target) void placeTask(t.id, target.parentId, target.parentId === null ? t.projectId : null, target.beforeId);
      // Only a redraw held back during the drag; the next refresh fetches.
      else if (todoState.undrawn) renderTodo();
    }, showListDrop);
    return;
  }
  pressDrag(e, anchor, t.content, li, (el) => dropTarget(el, t), (target) => {
    // A project of the side list has a `data-view`, a task's row a `data-id`.
    const view = target?.dataset.view;
    const projectId = view && viewProjectId(view);
    const parentId = target?.dataset.id;
    if (projectId) {
      moveTask(t.id, projectId);
      openView(view);
    } else if (parentId) moveUnder(t.id, parentId);
    // Only a redraw held back during the drag; the next refresh fetches.
    else if (todoState.undrawn) renderTodo();
  });
}

export function gripOf(li: HTMLElement, t: TaskItem, root?: TaskItem) {
  const grip = tag("span", "grip");
  grip.setAttribute("role", "img");
  grip.setAttribute("aria-label", "ドラッグしてプロジェクトまたは親タスクへ移動");
  grip.innerHTML = GRIP_SVG;
  // The row opens the task on click; the grip must not, nor the click that ends a drag.
  grip.onclick = (e) => e.stopPropagation();
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startTaskDrag(e, grip, li, t, root);
  };
  return grip;
}

function projectDropTarget(el: Element | null | undefined, p: ProjectItem, places: Set<string>) {
  const proj = el?.closest<HTMLElement>("#todo-projects .proj");
  if (proj) return places.has(proj.dataset.view!) ? proj : null;
  return p.parentId === null ? null : (el?.closest<HTMLElement>("#todo-projects h3") ?? null);
}

// The whole button is the handle, with no grip: the row has no room for one beside the name, the count and the toggle, and a press that moves less than 4px stays the click that opens the project.
// The press is not cancelled (no preventDefault), so the focus and that click are as before; the right press is not taken, and opens the menu as before.
function projectDrag(button: HTMLElement, line: HTMLElement, p: ProjectItem) {
  button.onpointerdown = (e) => {
    if (e.button !== 0) return;
    // Made when the drag starts (the first `find`), not at each press: a press that is only a click needs none.
    let places: Set<string> | null = null;
    const placesOf = () => {
      places ??= new Set(moveTargets(p).map((x) => x.id));
      return places;
    };
    pressDrag(e, button, p.name, line, (el) => projectDropTarget(el, p, placesOf()), (target) => {
      // A project button's `data-view` is its ID; the heading has none.
      if (target) void moveProject(p.id, target.dataset.view ?? null);
      // Only a redraw held back during the drag; the next refresh fetches.
      else if (todoState.undrawn) renderTodo();
    });
  };
}

function editRowName(name: HTMLElement, t: TaskItem) {
  const input = tag("input", "row-edit");
  input.value = t.content;
  input.setAttribute("aria-label", "タスクの名前");
  let finished = false;
  const finish = (save: boolean) => {
    if (finished) return;
    finished = true;
    if (save && input.value.trim() && input.value !== t.content) {
      name.textContent = input.value;
      saveTask(t.id, { content: input.value });
    }
    input.replaceWith(name);
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  };
  input.onblur = () => finish(true);
  // The row opens the task on click; the field must not.
  input.onclick = (e) => e.stopPropagation();
  name.replaceWith(input);
  input.focus();
  input.select();
}

// A row is drawn from the task as it is now, so a change made on the screen shows before the search is made again;
// a task that is no longer there (completed or deleted here) has no row, and is not counted.
function renderResults() {
  placeAdd(false);
  const list = tag("ul");
  const rows = todoState.hits.flatMap((h) => {
    const t = todoState.taskById.get(h.taskId);
    return t ? [taskRow(t, true, h)] : [];
  });
  list.append(...rows);
  $("todo-list").replaceChildren(tag("div", "group", `全プロジェクトで ${rows.length} 件`), ...(rows.length ? [list] : []));
}

function completedDayLabel(date: string | null) {
  if (!date) return "日時不明";
  const now = new Date();
  const today = isoDate(now);
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = isoDate(yesterdayDate);
  const [y, m, d] = date.split("-");
  const md = `${Number(m)}月${Number(d)}日`;
  if (date === today) return `今日（${md}）`;
  if (date === yesterday) return `昨日（${md}）`;
  return y === today.slice(0, 4) ? md : `${y}年${md}`;
}

function completedRow(c: CompletedTaskItem, showProject: boolean) {
  const li = tag("li", "task tall done");
  li.dataset.completedId = c.id;
  const box = checkBox(PRIORITY_COLORS[c.priority] ?? PRIORITY_COLORS[4], true, "未完了に戻す");
  box.onchange = () => {
    if (!box.checked) void setTaskDone(c.id, false, box);
  };
  const line = tag("div", "t");
  line.append(tag("span", "tname", c.content));
  const body = tag("div", "body");
  body.append(line);
  li.append(box, body);
  const first = descLine(c.description, []);
  if (first) {
    const desc = tag("div", `desc${/^https?:\/\//.test(first.text) ? " url" : ""}`);
    desc.innerHTML = inlineMarkdownHtml(first.text);
    li.append(desc);
  }
  const chips = tag("span", "chips");
  if (c.completedTime) chips.append(metaChip("done-at", CLOCK_SVG, `${c.completedTime} 完了`));
  const p = showProject ? projectOf(c.projectId) : undefined;
  if (chips.childElementCount || p) {
    const meta = tag("div", "meta");
    meta.append(chips);
    if (p) {
      const tagEl = tag("div", "ptag");
      const dot = tag("span", "pdot");
      dot.style.background = p.color;
      tagEl.append(dot, tag("span", "pname", projectName(p)));
      meta.append(tagEl);
    }
    li.append(meta);
  }
  const reopen = tag("button", "reopen-btn");
  reopen.type = "button";
  reopen.innerHTML = RETURN_SVG;
  reopen.append("未完に戻す");
  reopen.onclick = (e) => {
    e.stopPropagation();
    void setTaskDone(c.id, false, box);
  };
  const actions = tag("div", "row-actions");
  actions.append(reopen);
  li.append(actions);
  return li;
}

function renderCompletedList() {
  const todo = todoState.todo!;
  if (todoState.completedFilter !== "all" && !projectOf(todoState.completedFilter)) todoState.completedFilter = "all";
  const filters = $("todo-completed-filters");
  if (filters) {
    const makeChip = (id: string, label: string, color?: string) => {
      const btn = tag("button", "completed-filter-chip");
      btn.type = "button";
      btn.dataset.filter = id;
      btn.setAttribute("aria-pressed", String(todoState.completedFilter === id));
      if (color) {
        const dot = tag("span", "pdot");
        dot.style.background = color;
        btn.append(dot);
      }
      btn.append(label);
      btn.onclick = () => {
        todoState.completedFilter = id;
        renderList();
      };
      return btn;
    };
    const inbox = inboxOf();
    const chips: HTMLElement[] = [makeChip("all", "すべて")];
    if (inbox) chips.push(makeChip(inbox.id, "インボックス", inbox.color));
    for (const p of todo.projects) if (!p.inbox) chips.push(makeChip(p.id, p.name, p.color));
    filters.replaceChildren(...chips);
    filters.hidden = false;
  }
  const showProject = todoState.completedFilter === "all";
  const items = showProject ? todo.completed : todo.completed.filter((c) => c.projectId === todoState.completedFilter);
  if (items.length === 0) {
    $("todo-list").replaceChildren(tag("p", "todo-empty", "完了済みのタスクはありません"));
    return;
  }
  const byDay = new Map<string, CompletedTaskItem[]>();
  for (const c of items) {
    const key = c.completedDate ?? "";
    const list = byDay.get(key);
    if (list) list.push(c);
    else byDay.set(key, [c]);
  }
  const parts: HTMLElement[] = [];
  for (const [day, list] of byDay) {
    const ul = tag("ul");
    ul.append(...list.map((c) => completedRow(c, showProject)));
    parts.push(tag("div", "group", completedDayLabel(day || null)), ul);
  }
  $("todo-list").replaceChildren(...parts);
}

export function renderList() {
  todoMode("list");
  const view = todoState.view;
  const currentProject = view === "inbox" ? inboxOf() : view === "today" || view === "completed" ? undefined : projectOf(view);
  $("todo-title").textContent = view === "today" ? "今日" : view === "inbox" ? "インボックス" : view === "completed" ? "完了済み" : currentProject!.name;
  const more = $("todo-project-more");
  if (more) {
    const canCopy = currentProject !== undefined && currentProject.url !== "";
    more.hidden = !canCopy;
    more.onclick = canCopy ? () => openMenu(more, [projectLinkMenuItem(currentProject)]) : null;
  }
  const filters = $("todo-completed-filters");
  if (filters) filters.hidden = true;
  if (searching()) return renderResults();
  if (view === "completed") {
    placeAdd(false);
    renderCompletedList();
    return;
  }
  const showProject = view === "today";
  const tasks = viewTasks(view);
  updateAddMode();
  if (view === "inbox" && tasks.length === 0) {
    if (!addFormOpen()) {
      placeAdd(false);
      const box = tag("div", "inbox-empty-add");
      const icon = tag("div", "inbox-empty-icon");
      icon.innerHTML = INBOX_SVG;
      const btn = tag("button", "text-btn primary");
      btn.id = "todo-inbox-add-btn";
      btn.type = "button";
      btn.innerHTML = PLUS_SVG;
      btn.append("タスクを追加");
      btn.onclick = () => {
        openAddForm();
        renderList();
        $("todo-add-input").focus();
      };
      box.append(icon, btn);
      $("todo-list").replaceChildren(box);
      return;
    }
    $("todo-list").replaceChildren();
    return;
  }
  const parts: HTMLElement[] = [];
  for (const [bucket, label] of TODO_GROUPS) {
    const items = tasks.filter((t) => t.bucket === bucket);
    if (items.length === 0) continue;
    const list = tag("ul");
    list.append(...items.flatMap((t) => taskRows(t, showProject)));
    parts.push(tag("div", `group${bucket === "overdue" ? " overdue" : ""}`, label), list);
  }
  $("todo-list").replaceChildren(...(parts.length ? parts : [tag("p", "todo-empty", "タスクはありません")]));
}
