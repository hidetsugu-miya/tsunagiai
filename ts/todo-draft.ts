// The draft tab that opens when Claude has summarised a Slack message (S-2), in `#todo-pane` beside the Todo list (T-10): the draft of the Todo shaped like the task detail (the name and the description, and beside them the project, the date and the labels),
// 破棄 at the bottom left and the add button at the bottom right. Nothing is created until the add button is pressed.
// The tab's × and 破棄 discard it; Escape does not, so a draft is never lost by accident.
import type { Summary } from "./bindings/Summary";
import { composing, isMac, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { hostOf } from "./format.js";
import { PLUS_SVG, SLACK_SVG } from "./icons.js";
import { currentScreen } from "./nav.js";
import { getSlackWorkspaces } from "./slack-workspaces.js";
import { addSlackTodo, drawDueChip, type ReviewJob } from "./todo-add.js";
import { closeTab, DRAFT_TAB_PREFIX, inboxOf, openTab, projectName, projectOf, todoState } from "./todo-data.js";
import { field, nameField, openProjectPicker } from "./todo-detail.js";
import { renderTodo } from "./todo.js";

// What the owner of the draft does when the task is added (`added` is its name; null when Todoist needs a token).
export interface DraftHooks {
  added: (name: string | null) => void;
}

interface DraftEntry {
  id: string;
  page: HTMLElement;
  name: HTMLTextAreaElement;
  saving: () => boolean;
  discard: () => void;
  syncProject: () => void;
}

let draftSeq = 0;
const drafts = new Map<string, DraftEntry>();

// Title shown on a draft tab in `#todo-tabs`.
export const draftTitle = (id: string) => {
  const entry = drafts.get(id);
  return entry ? `案: ${entry.name.value}` : "";
};

// Whether a draft tab is currently adding its task (its × and 破棄 are disabled meanwhile).
export const draftSaving = (id: string) => drafts.get(id)?.saving() ?? false;

// Discards the draft tab `id`, as 破棄 and the tab's × do (ignored while adding).
export const discardDraft = (id: string) => drafts.get(id)?.discard();

// Takes any mounted draft form out of `#todo-pane`, keeping its DOM and typed state in memory.
export function unmountDraft() {
  for (const d of drafts.values()) if (d.page.isConnected) d.page.remove();
}

// Shows the draft tab `id` in `pane`, keeping its existing DOM node when it is already mounted there.
export function mountDraft(pane: HTMLElement, id: string) {
  const entry = drafts.get(id);
  if (!entry) return unmountDraft();
  for (const d of drafts.values()) if (d !== entry && d.page.isConnected) d.page.remove();
  if (entry.page.parentElement !== pane) pane.append(entry.page);
  entry.syncProject();
}

// Drops every draft tab (when Todoist disconnects and the token form is shown).
export function clearDrafts() {
  unmountDraft();
  drafts.clear();
}

export function openDraft(job: ReviewJob, summary: Summary, hooks: DraftHooks) {
  const id = `${DRAFT_TAB_PREFIX}${++draftSeq}`;
  const name = nameField(summary.content);
  name.classList.add("draft-name");
  name.oninput = () => {
    const title = document.querySelector(`#todo-tabs [data-tab="${CSS.escape(id)}"] .orca-tab-title`);
    if (title) title.textContent = `案: ${name.value}`;
  };
  const description = tag("textarea", "draft-desc");
  description.value = summary.description;
  description.setAttribute("aria-label", "説明");

  // The due date is text Todoist reads (or empty); the field opens the same popover as a task's detail, which changes only this text.
  let dueText = summary.due ?? "";
  const dueButton = tag("button", "field-value draft-due");
  dueButton.type = "button";
  const showDue = () =>
    drawDueChip(dueButton, dueText || (job.today ? "空なら今日" : "期限なし"), dueText, (text) => {
      dueText = text.trim();
      showDue();
    });
  showDue();

  const add = tag("button", "draft-add");
  add.type = "button";
  const projectButton = tag("button", "field-value draft-project");
  projectButton.type = "button";
  const resolvedProjectId = () => (job.projectId && projectOf(job.projectId) ? job.projectId : null) ?? inboxOf()?.id ?? "";
  const showProject = () => {
    const pid = resolvedProjectId();
    const p = projectOf(pid);
    const dot = tag("span", "pdot");
    dot.style.background = p?.color as string;
    projectButton.replaceChildren(dot, projectName(p));
    // Choosing another project takes the tag off the chip; the menu keeps it on its row.
    if (job.recommended !== null && pid === job.recommended) projectButton.append(tag("span", "tag", "推奨"));
    add.setAttribute("aria-label", `${projectName(p)}に追加`);
  };
  const syncProject = () => {
    if (job.projectId !== null && !projectOf(job.projectId)) {
      job.projectId = null;
      showProject();
    }
  };
  showProject();
  projectButton.onclick = () =>
    todoState.todo &&
    openProjectPicker(
      projectButton,
      resolvedProjectId(),
      (pid) => {
        job.projectId = pid;
        showProject();
      },
      job.recommended,
    );
  // The labels are not sent: the add command takes none, so the field is only the frame of the task detail's.
  const labels = tag("div", "field");
  labels.append(tag("div", "field-label", "ラベル"));

  const team = getSlackWorkspaces()?.find((w) => hostOf(w.url) === job.host)?.team ?? job.host ?? "";
  // The workspace and the first line of the linked message (Rust cuts and flattens it); the line the header cannot hold is cut by the CSS.
  const source = tag("div", "draft-src");
  source.title = job.url;
  source.insertAdjacentHTML("beforeend", SLACK_SVG);
  source.append(tag("span", "draft-team", team));
  if (summary.targetText) source.append(tag("span", "draft-quote", summary.targetText));
  const openLink = tag("a", "link-btn draft-open", "Slack で開く");
  if (job.url.startsWith("https://")) openLink.setAttribute("href", job.url);
  const head = tag("div", "draft-head");
  head.append(source, openLink);

  // The link of the message is put at the end of the description by Rust; it is shown here as it will be, and cannot be edited.
  const link = tag("div", "draft-link", job.url);
  // Only when the summary leaves out some of the thread's messages (a long thread, or a part that Claude could not summarise).
  const omitted = summary.omitted > 0 ? [tag("div", "draft-omitted", `${summary.omitted} 件のメッセージは要約に含まれていません`)] : [];
  // Only when the linked message was long enough to be cut before it was summarised.
  const targetCut = summary.targetCut ? [tag("div", "draft-target-cut", "対象のメッセージは長いため、先頭だけを要約しました")] : [];
  const main = tag("div", "draft-main");
  main.append(name, description, link, ...omitted, ...targetCut);
  const side = tag("aside", "detail-side");
  side.append(field("プロジェクト", projectButton), field("日付", dueButton), labels);
  const body = tag("div", "draft-body");
  body.append(main, side);

  const drop = tag("button", "text-btn danger draft-drop", "破棄");
  drop.type = "button";
  add.innerHTML = PLUS_SVG;
  const foot = tag("div", "draft-foot");
  foot.append(drop, tag("span", "draft-grow"), add);
  const todo = tag("section", "draft-todo");
  todo.append(head, body, foot);

  const page = tag("section", "draft");
  page.id = "todo-draft";
  page.setAttribute("aria-label", "Todo の案");
  page.tabIndex = -1;
  page.append(todo);

  const setTabCloseDisabled = (disabled: boolean) => {
    const btn = document.querySelector<HTMLButtonElement>(`#todo-tabs [data-tab="${CSS.escape(id)}"] .orca-tab-close`);
    if (btn) btn.disabled = disabled;
  };

  const closeSelf = () => {
    drafts.delete(id);
    page.remove();
    closeTab(id);
    if (todoState.todo) renderTodo();
  };

  let saving = false;
  const commit = async () => {
    if (saving) return;
    if (!name.value.trim()) return name.focus();
    saving = true;
    drop.disabled = add.disabled = true;
    setTabCloseDisabled(true);
    add.replaceChildren(tag("span", "spin"));
    add.setAttribute("aria-label", "追加中");
    try {
      const added = await addSlackTodo(job, name.value, description.value, dueText);
      closeSelf();
      hooks.added(added);
    } catch (e) {
      // The draft stays as the user left it.
      showFailure("todo-draft", `追加できませんでした: ${e}`);
      saving = false;
      drop.disabled = add.disabled = false;
      setTabCloseDisabled(false);
      add.innerHTML = PLUS_SVG;
      showProject();
    }
  };
  add.onclick = commit;
  const discard = () => {
    if (saving) return;
    closeSelf();
  };
  drop.onclick = discard;
  // Enter in the name, or Cmd+Enter (Ctrl+Enter off macOS) anywhere in the draft, adds.
  page.onkeydown = (e) => {
    if (e.key !== "Enter" || composing(e) || !(e.target === name || (isMac ? e.metaKey : e.ctrlKey))) return;
    e.preventDefault();
    commit();
  };

  drafts.set(id, { id, page, name, saving: () => saving, discard, syncProject });
  openTab(id);
  if (todoState.todo) renderTodo();
  if (currentScreen() === "todo" && page.isConnected) page.focus();
}
