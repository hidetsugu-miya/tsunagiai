import { getClaude } from "./claude.js";
import type { Summary } from "./bindings/Summary";
import { $, composing, isMac, tag } from "./dom.js";
import { hostOf, isoDate } from "./format.js";
import { CLAUDE_SVG, DATE_SVG, FOLDER_SVG, SLACK_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { setScreen } from "./nav.js";
import { getSlackWorkspaces, loadSlackWorkspaces } from "./slack-workspaces.js";
import { toast } from "./toast.js";
import { dueLabel, inboxOf, projectName, projectOf, searching, todoState, viewProjectId, viewTasks } from "./todo-data.js";
import { openDueEditor, openProjectPicker } from "./todo-detail.js";
import { type DraftHooks, openDraft } from "./todo-draft.js";
import { renderList } from "./todo-list.js";
import { todoCall } from "./todo-write.js";
import { loadTodo } from "./todo.js";
import { setNotice, showFailure } from "./error-card.js";

// Rust checks the link again.
function slackMessageHost(text: string) {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const slack = url.hostname === "slack.com" || url.hostname.endsWith(".slack.com");
  return url.protocol === "https:" && slack && /^\/archives\/[A-Z0-9]+\/p\d{16}\/?$/.test(url.pathname) ? url.host : null;
}

function addMode() {
  const host = slackMessageHost($<HTMLInputElement>("todo-add-input").value);
  if (host === null) return { summarize: false, hint: "" };
  const workspaces = getSlackWorkspaces();
  if (workspaces === null) {
    loadSlackWorkspaces();
    return { summarize: false, hint: "" };
  }
  const claude = getClaude();
  if (claude === null) return { summarize: false, hint: "" };
  if (claude.state !== "ready") return { summarize: false, hint: "Claude に接続していません" };
  const workspace = workspaces.find((w) => hostOf(w.url) === host);
  if (!workspace) return { summarize: false, hint: "このリンクのワークスペースは Slack に接続されていません" };
  return { summarize: true, hint: `Slack のメッセージ（${workspace.team}）` };
}

let adding = false;

// The form under the list (a Todo is added there, and Slack's link is summarized there).
let formOpen = false;
// The chips: null is the inbox, and "" is no due date.
let addProject: string | null = null;
let addDue = "";

export const addFormOpen = () => formOpen;

// `available` is false where no add is made: the token form, a search, and the empty inbox's own button.
export function placeAdd(available: boolean) {
  $("todo-add").hidden = !(available && formOpen);
  $("todo-add-open").hidden = !available || formOpen;
  if (available && formOpen) drawAddChips();
}

function drawAddChips() {
  // The project may have been deleted since it was picked.
  if (addProject !== null && !projectOf(addProject)) addProject = null;
  const project = $("todo-add-project");
  project.replaceChildren();
  project.insertAdjacentHTML("beforeend", FOLDER_SVG);
  project.append(projectName(projectOf(addProject ?? inboxOf()?.id ?? "")));
  const picked = CARD_DUE.exec(addDue);
  drawDueChip($<HTMLButtonElement>("todo-add-due"), picked ? dueLabel({ date: picked[1], time: picked[2] ?? null }) : "日付", addDue, (text) => {
    // Only a plain date and time is sent, so typed words are left out.
    const due = text.trim();
    if (due !== "" && !CARD_DUE.test(due)) return;
    addDue = due;
    drawAddChips();
  });
}

export function openAddForm() {
  formOpen = true;
  addProject = todoState.view === "today" || todoState.view === "inbox" ? null : todoState.view;
  addDue = todoState.view === "today" ? isoDate(new Date()) : "";
  placeAdd(true);
  $("todo-add-input").focus();
}

export function closeAddForm() {
  formOpen = false;
  $<HTMLInputElement>("todo-add-input").value = "";
  updateAddMode();
  placeAdd(true);
  // The empty inbox draws its own centered button only while the form is closed, so the list is drawn again to bring it back.
  if (todoState.todo && !searching() && !$("todo-list").hidden && todoState.view === "inbox" && viewTasks("inbox").length === 0) renderList();
}

// The list's redraw calls updateAddMode every 10 seconds.
let shownAddMode: { summarize: boolean; hint: string; adding: boolean } | null = null;
export function updateAddMode() {
  const { summarize, hint } = addMode();
  if (shownAddMode?.summarize === summarize && shownAddMode.hint === hint && shownAddMode.adding === adding) return;
  shownAddMode = { summarize, hint, adding };
  const button = $<HTMLButtonElement>("todo-add-button");
  button.className = summarize ? "text-btn primary" : "text-btn";
  button.disabled = adding;
  if (adding) button.replaceChildren(tag("span", "spin"), "追加中");
  else if (summarize) button.innerHTML = `${CLAUDE_SVG}要約する`;
  else button.textContent = "追加";
  $("todo-add-input").classList.toggle("slack", summarize);
  const line = $("todo-add-hint");
  line.hidden = hint === "";
  line.replaceChildren();
  if (summarize) line.insertAdjacentHTML("beforeend", SLACK_SVG);
  line.append(hint);
}

export interface ReviewJob {
  url: string;
  host: string | null;
  projectId: string | null;
  recommended: string | null;
  today: boolean;
}

export interface ReviewHooks {
  remove: () => void;
  added: (name: string | null) => void;
}

export const addSlackTodo = (job: ReviewJob, content: string, description: string, due: string) =>
  invoke("todoist_add_from_slack", { url: job.url, content, description, due, projectId: job.projectId, today: job.today });

interface PendingAdd extends ReviewJob {
  el: HTMLElement | null;
}
const pendingAdds: PendingAdd[] = [];

function showPending(job: PendingAdd) {
  const row = busyRow(job);
  if (job.el) job.el.replaceWith(row);
  else $("todo-pending").append(row);
  job.el = row;
}

function removePending(job: PendingAdd) {
  const i = pendingAdds.indexOf(job);
  if (i >= 0) pendingAdds.splice(i, 1);
  job.el?.remove();
}

function busyRow(job: PendingAdd) {
  const row = tag("div", "pending");
  row.append(tag("span", "spin"), tag("span", "sp", "Claude が要約しています…"), tag("span", "pending-channel", job.host ?? ""));
  return row;
}

// How many summaries failed for want of a permission: each has a card of its own, so the × of one does not hide the next.
let deniedSummaries = 0;

// A token that cannot read the message is told by Rust's wording (slack.rs read_error).
function summaryFailed(e: unknown) {
  const text = `要約できませんでした: ${e}`;
  if (!text.includes("権限がありません")) return showFailure("todo-add", text);
  const actions = document.getElementById("settings") !== null ? [{ label: "設定を開く", run: () => setScreen("settings", "slack") }] : [];
  setNotice(`todo-add:summary-${++deniedSummaries}`, { text, warn: true, actions });
}

const draftHooks: DraftHooks = {
  added: (name) => {
    // null: a token is needed, and the load shows the token form.
    if (name !== null) toast(`「${name}」を追加しました`);
    loadTodo(false, false);
  },
};

function reviewField(label: string, control: HTMLElement) {
  const field = tag("label", "review-field");
  field.append(tag("span", "review-label", label), control);
  return field;
}

// It reads back the popover's own text and decides nothing about the task.
export const CARD_DUE = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/;

export function drawDueChip(chip: HTMLButtonElement, label: string, due: string, commit: (text: string) => void) {
  chip.replaceChildren();
  chip.insertAdjacentHTML("beforeend", DATE_SVG);
  chip.append(label);
  chip.onclick = () => {
    const picked = CARD_DUE.exec(due);
    openDueEditor(chip, {
      text: due,
      date: picked?.[1] ?? null,
      time: picked?.[2] ?? null,
      recurring: false,
      commit,
    });
  };
}

export function reviewCard(job: ReviewJob, summary: Summary, hooks: ReviewHooks) {
  const name = tag("input", "review-name");
  name.value = summary.content;
  const description = tag("textarea", "review-desc");
  description.value = [summary.description.trim(), job.url].filter(Boolean).join("\n\n");
  let dueText = summary.due ?? "";
  const dueChip = tag("button", "review-chip review-due");
  dueChip.type = "button";
  const showDue = () =>
    drawDueChip(dueChip, dueText || (job.today ? "空なら今日" : "期限なし"), dueText, (text) => {
      dueText = text.trim();
      showDue();
    });
  showDue();
  const project = tag("button", "review-chip review-project");
  project.type = "button";
  const showProject = () => {
    project.replaceChildren();
    project.insertAdjacentHTML("beforeend", FOLDER_SVG);
    const id = job.projectId ?? inboxOf()?.id ?? "";
    project.append(projectName(projectOf(id)));
    if (job.recommended !== null && id === job.recommended) project.append(tag("span", "tag", "推奨"));
  };
  showProject();
  project.onclick = () =>
    todoState.todo &&
    openProjectPicker(
      project,
      job.projectId ?? inboxOf()?.id,
      (id) => {
        job.projectId = id;
        showProject();
      },
      job.recommended,
    );
  const team = getSlackWorkspaces()?.find((w) => hostOf(w.url) === job.host)?.team ?? job.host ?? "";
  const source = tag("div", "review-src");
  source.title = job.url;
  source.insertAdjacentHTML("beforeend", SLACK_SVG);
  source.append(`${team} の Slack のメッセージ`);
  const omitted = summary.omitted > 0 ? [tag("div", "review-omitted", `${summary.omitted} 件のメッセージは要約に含まれていません`)] : [];
  const targetCut = summary.targetCut ? [tag("div", "review-target-cut", "対象のメッセージは長いため、先頭だけを要約しました")] : [];
  const drop = tag("button", "text-btn review-drop", "破棄");
  const add = tag("button", "text-btn primary review-add", "追加");
  const keys = tag("span", "review-keys");
  keys.append(tag("kbd", "", isMac ? "⌘" : "Ctrl"), tag("kbd", "", "Enter"), " で追加");
  const actions = tag("div", "review-actions");
  actions.append(keys, drop, add);
  const head = tag("div", "review-head");
  head.insertAdjacentHTML("beforeend", CLAUDE_SVG);
  head.append(tag("span", "review-head-text", "Claude の要約"));
  const chips = tag("div", "review-chips");
  chips.append(dueChip, project);
  const body = tag("div", "review-body");
  body.append(reviewField("名前", name), reviewField("説明", description), chips, source, ...omitted, ...targetCut, actions);
  const card = tag("div", "review");
  card.append(head, body);

  let saving = false;
  const commit = async () => {
    if (saving) return;
    if (!name.value.trim()) return name.focus();
    saving = true;
    drop.disabled = add.disabled = true;
    add.replaceChildren(tag("span", "spin"), "追加中");
    try {
      hooks.added(await addSlackTodo(job, name.value, description.value, dueText));
    } catch (e) {
      showFailure("todo-add", `追加できませんでした: ${e}`);
      saving = false;
      drop.disabled = add.disabled = false;
      add.textContent = "追加";
    }
  };
  add.onclick = commit;
  drop.onclick = hooks.remove;
  // Escape does nothing: it would lose a summary by accident.
  card.onkeydown = (e) => {
    if (e.key !== "Enter" || composing(e) || !(e.target === name || (isMac ? e.metaKey : e.ctrlKey))) return;
    e.preventDefault();
    commit();
  };
  // Focus without scrolling the list away from where the user is, and only when nothing is being typed (a summary takes seconds,
  // and taking the focus from a row's name would save the half-typed name on blur).
  setTimeout(() => {
    const active = document.activeElement;
    const idle = active === document.body || (active instanceof HTMLInputElement && active.id === "todo-add-input" && !active.value);
    if (name.isConnected && idle) name.focus({ preventScroll: true });
  });
  return card;
}

function addFromSlack(url: string) {
  const input = $<HTMLInputElement>("todo-add-input");
  const inToday = todoState.view === "today";
  input.value = "";
  updateAddMode();
  input.focus();
  const job: PendingAdd = { url, host: slackMessageHost(url), projectId: inToday ? null : (viewProjectId(todoState.view) ?? null), recommended: null, today: inToday, el: null };
  pendingAdds.push(job);
  showPending(job);
  invoke("todoist_summarize_slack", { url }).then(
    (summary) => {
      removePending(job);
      // null: a token is needed, and the load shows the token form. Todoist disconnected meanwhile: there is no project to add to.
      if (summary === null || todoState.todo === null) {
        loadTodo(false, false);
        return;
      }
      // Claude's project starts the draft, when the list has it (Rust checked it against the sync it last read).
      if (summary.projectId !== null && projectOf(summary.projectId)) job.projectId = job.recommended = summary.projectId;
      openDraft(job, summary, draftHooks);
    },
    (e) => {
      removePending(job);
      summaryFailed(e);
    },
  );
}

export function initTodoAdd() {
  $("todo-add-input").oninput = updateAddMode;
  $("todo-add-open").onclick = openAddForm;
  $("todo-add-cancel").onclick = closeAddForm;
  $("todo-add-project").onclick = () =>
    todoState.todo &&
    openProjectPicker($("todo-add-project"), addProject ?? inboxOf()?.id, (id) => {
      addProject = id === inboxOf()?.id ? null : id;
      drawAddChips();
    });
  $("todo-add").onkeydown = (e) => {
    if (e.key !== "Escape" || composing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    closeAddForm();
  };
  $("todo-add").onsubmit = async (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>("todo-add-input");
    const text = input.value.trim();
    if (!text) return;
    // Until Claude's state and the workspaces are known, a Slack link would go to Quick Add as plain text: wait for the next Enter.
    if (slackMessageHost(text) !== null && (getClaude() === null || getSlackWorkspaces() === null)) return;
    if (addMode().summarize) return addFromSlack(text);
    // The chip's inbox is sent as its id, so a #project in the text does not move the task out of the inbox.
    const projectId = addProject ?? inboxOf()?.id ?? null;
    const due = CARD_DUE.test(addDue) ? addDue : null;
    adding = true;
    updateAddMode();
    // A task Quick Add gave no date gets the chip's.
    const added = await todoCall("todoist_add", { text, projectId, due }, input);
    adding = false;
    if (added !== null) {
      input.value = "";
      // false: created, but the move into the project failed (it is in the inbox) or the due date could not be set.
      toast(
        added
          ? "タスクを追加しました"
          : due === null
            ? "タスクを追加しましたが、プロジェクトへ移せませんでした。インボックスにあります"
            : projectId === null
              ? "タスクを追加しましたが、期限を設定できませんでした"
              : "タスクを追加しましたが、プロジェクトへの移動か期限の設定ができませんでした",
      );
    }
    updateAddMode();
    input.focus();
  };
}
