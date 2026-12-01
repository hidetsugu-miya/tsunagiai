// The comments of the task open in the Todo detail: the list with its authors and files, and the field that adds one, with a file if the user picked one.
// They are not part of the task load: they are fetched when a task's detail is opened, and the section draws itself in place when an answer arrives.
import type { Comment } from "./bindings/Comment";
import { composing, isMac, tag } from "./dom.js";
import { avatarColor, hostOf, initials } from "./format.js";
import { CHEVRON_SVG, CLIP_SVG, CLOSE_SVG, DELETE_SVG, FILE_SVG, MORE_SVG, SEND_SVG } from "./icons.js";
import { invoke, invokeRaw, type Upload } from "./ipc.js";
import { closeMenu, openMenu } from "./menu.js";
import { dueLabel, markdownHtml, todoState } from "./todo-data.js";
import { loadTodo } from "./todo.js";
import { setNotice, showFailure } from "./error-card.js";

const MAX_FILE_BYTES = 100 * 1024 * 1024;
// The header that carries the file's name to `todoist_upload`, percent-encoded (the body is the file's bytes alone).
const FILE_NAME_HEADER = "x-file-name";

// What was typed for a task, and the file picked for it, with the upload's answer once it succeeded (a retry after a failed add reuses it, as long as the file is the same).
interface Draft {
  text: string;
  file: File | null;
  uploaded: Upload | null;
}

// Per task, in memory only: what was fetched or added, what was typed, the failure of the last fetch, and the requests and the fold in progress.
const held = new Map<string, Comment[]>();
const drafts = new Map<string, Draft>();
const failures = new Map<string, string>();
const loading = new Set<string>();
const sending = new Set<string>();
const folded = new Set<string>();
// The comments whose delete is on its way: a fetch that answers meanwhile may still hold them, and does not bring them back.
const removing = new Set<string>();

// The comments of a task that are loaded (none when they were not fetched), for the content handed to Orca (A-9).
export const loadedComments = (taskId: string) => held.get(taskId);

function draftOf(taskId: string) {
  const draft = drafts.get(taskId) ?? { text: "", file: null, uploaded: null };
  drafts.set(taskId, draft);
  return draft;
}

// The parts of the section drawn last for each task, which an answer redraws: the detail of the Todo screen, the window of a task and a tab of the Orca work pane (A-49) each draw one, and a task drawn in two of them keeps the later.
interface View {
  taskId: string;
  projectId: string;
  count: HTMLElement;
  head: HTMLElement;
  list: HTMLElement;
  input: HTMLTextAreaElement;
  send: HTMLButtonElement;
  clip: HTMLButtonElement;
  chip: HTMLElement;
}
const views = new Map<string, View>();
// Forgets the section drawn last for `taskId`, when its tab is closed: a detail that is out of the page has nothing left to draw an answer into.
export function dropComments(taskId: string) {
  views.delete(taskId);
}

// The task whose 「ファイルを添付」 was pressed last: the file the picker gives is for it.
let pickedFor: string | null = null;

// The menu of a comment's 「…」: 「削除」 alone. Todoist cannot undo a delete, so it asks twice as the task's does: the first press opens the menu again with 「もう一度押すと削除」, and closing it starts the question again.
function openCommentMenu(anchor: Element, taskId: string, c: Comment, asked = false) {
  const pick = () => (asked ? removeComment(taskId, c) : openCommentMenu(anchor, taskId, c, true));
  openMenu(anchor, [{ label: asked ? "もう一度押すと削除" : "削除", color: "", icon: DELETE_SVG, current: false, danger: true, pick }]);
}

// Takes the comment off the screen at once and deletes it; a failure shows its error and fetches the comments again, which brings the comment back. A token that is needed takes the load that shows its form.
async function removeComment(taskId: string, c: Comment) {
  removing.add(c.id);
  held.set(taskId, (held.get(taskId) ?? []).filter((x) => x.id !== c.id));
  redraw(taskId);
  let refetch = true;
  let tokenNeeded = false;
  try {
    const done = await invoke("todoist_delete_comment", { id: c.id });
    if (done === null) tokenNeeded = true;
    else refetch = false;
  } catch (e) {
    showFailure("todo-comments", e);
  }
  removing.delete(c.id);
  if (tokenNeeded) loadTodo();
  else if (refetch) {
    const v = views.get(taskId);
    if (v) load(taskId, v.projectId);
  }
}

function commentRow(c: Comment, taskId: string) {
  const row = tag("div", "c-row");
  const avatar = tag("div", "avatar", initials(c.author));
  avatar.style.background = avatarColor(c.author);
  const main = tag("div", "c-main");
  const meta = tag("div", "c-meta");
  meta.append(tag("b", "c-author", c.author));
  if (c.posted) meta.append(tag("span", "c-date", dueLabel(c.posted)));
  main.append(meta);
  // A comment of only a file has the file's name as its text, which the file card says already.
  const text = c.content.trim();
  if (text && text !== c.attachment?.fileName) {
    const body = tag("div", "c-text md");
    body.innerHTML = markdownHtml(c.content);
    main.append(body);
  }
  if (c.attachment) {
    // A card with no address is not a link.
    const card = c.attachment.fileUrl ? tag("a", "c-file") : tag("div", "c-file");
    if (card instanceof HTMLAnchorElement) {
      card.href = c.attachment.fileUrl!;
      // The name is the sender's to write and can differ from where the card goes: the host shows where.
      card.title = hostOf(c.attachment.fileUrl!);
    }
    card.insertAdjacentHTML("beforeend", FILE_SVG);
    card.append(tag("span", "c-file-name", c.attachment.fileName));
    main.append(card);
  }
  const more = tag("button", "icon-btn c-more");
  more.type = "button";
  more.innerHTML = MORE_SVG;
  more.setAttribute("aria-label", "コメントの操作");
  // The document's pointerdown closes an open menu before the click, so whether this press found it open is read before that.
  let wasOpen = false;
  more.onpointerdown = () => (wasOpen = more.hasAttribute("aria-expanded"));
  more.onclick = () => {
    const was = wasOpen || more.hasAttribute("aria-expanded");
    wasOpen = false;
    if (was) closeMenu();
    else openCommentMenu(more, taskId, c);
  };
  row.append(avatar, main, more);
  return row;
}

// The card of a fetch that failed (A-28, `setNotice`, one key for each task): only the selected tab's task is drawn, and `renderTodo` takes it off when there is none or the side is left.
const noticeKey = (taskId: string) => `todo-comments:${taskId}`;

function drawFailureCard(openTaskId: string | null) {
  for (const [id, failure] of failures) setNotice(noticeKey(id), id === openTaskId ? { text: `コメントを読み込めませんでした: ${failure}` } : null);
}

export const clearCommentNotices = () => drawFailureCard(null);

function drawList(v: View) {
  const comments = held.get(v.taskId);
  const failure = failures.get(v.taskId);
  // Only a section that is in the page takes the card: a section that a redraw replaced leaves the card as it is.
  if (v.list.isConnected) drawFailureCard(v.taskId);
  const open = !folded.has(v.taskId);
  v.head.setAttribute("aria-expanded", String(open));
  v.count.textContent = comments?.length ? String(comments.length) : "";
  v.list.hidden = !open;
  const nodes: HTMLElement[] = (comments ?? []).map((c) => commentRow(c, v.taskId));
  if (!comments && loading.has(v.taskId)) {
    const note = tag("div", "c-note");
    note.append(tag("span", "spin"), "読み込み中…");
    nodes.push(note);
  }
  if (comments?.length === 0 && !failure) nodes.push(tag("div", "c-note", "コメントはまだありません"));
  v.list.replaceChildren(...nodes);
}

// The field's controls follow the draft: the send button needs text or a file and waits while a comment is on its way (the field stays, so it keeps its focus).
function drawComposer(v: View) {
  const draft = draftOf(v.taskId);
  const busy = sending.has(v.taskId);
  v.input.readOnly = busy;
  v.clip.disabled = busy;
  v.send.disabled = busy || (!draft.text.trim() && !draft.file);
  v.send.replaceChildren();
  if (busy) v.send.append(tag("span", "spin"));
  else v.send.insertAdjacentHTML("beforeend", SEND_SVG);
  v.chip.hidden = !draft.file;
  if (!draft.file) return v.chip.replaceChildren();
  const remove = tag("button", "icon-btn");
  remove.type = "button";
  remove.innerHTML = CLOSE_SVG;
  remove.setAttribute("aria-label", "ファイルを外す");
  remove.disabled = busy;
  remove.onclick = () => {
    draft.file = null;
    draft.uploaded = null;
    drawComposer(v);
  };
  v.chip.replaceChildren(tag("span", "c-chip-name", draft.file.name), remove);
}

// Draws what changed for `taskId`, the field's controls only when the comments did not change (the list is not drawn again under a selection or a press); nothing when no section was drawn for it.
function redraw(taskId: string, composerOnly = false) {
  const v = views.get(taskId);
  if (!v) return;
  if (!composerOnly) drawList(v);
  drawComposer(v);
}

// The field is one line high and grows with its text, up to 6 lines (the `max-height` of `.chat-input`; then it scrolls).
function growInput(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

// A detached field has no height to read, so the detail calls this once the section is in the page.
export function fitCommentInput() {
  for (const v of views.values()) if (v.input.isConnected) growInput(v.input);
}

// The one file picker, outside the detail, which a redraw replaces: a redraw while the panel is open would drop the chosen file.
function filePicker() {
  let input = document.getElementById("comment-file") as HTMLInputElement | null;
  if (input) return input;
  input = tag("input");
  input.id = "comment-file";
  input.type = "file";
  input.hidden = true;
  input.onchange = () => {
    const file = input!.files?.[0];
    // Emptied so that the same file can be picked again.
    input!.value = "";
    // The task whose clip was pressed; a file that arrives without a press goes to the open task.
    const taskId = pickedFor ?? todoState.selected;
    pickedFor = null;
    if (!file || !taskId) return;
    if (file.size > MAX_FILE_BYTES) return showFailure("todo-comments", "ファイルが大きすぎます（100 MB まで）");
    const draft = draftOf(taskId);
    draft.file = file;
    draft.uploaded = null;
    redraw(taskId, true);
  };
  document.body.append(input);
  return input;
}

async function load(taskId: string, projectId: string) {
  if (loading.has(taskId)) return;
  loading.add(taskId);
  failures.delete(taskId);
  setNotice(noticeKey(taskId), null);
  const before = new Set((held.get(taskId) ?? []).map((c) => c.id));
  redraw(taskId);
  let tokenNeeded = false;
  try {
    const answer = await invoke("todoist_comments", { taskId, projectId });
    if (answer === null) tokenNeeded = true;
    else {
      // A comment added while this was on its way is not in the answer, which may be older: it stays.
      const added = (held.get(taskId) ?? []).filter((c) => !before.has(c.id) && !answer.some((a) => a.id === c.id));
      held.set(taskId, [...answer.filter((a) => !removing.has(a.id)), ...added]);
    }
  } catch (e) {
    failures.set(taskId, String(e));
  }
  loading.delete(taskId);
  redraw(taskId);
  // A token is needed: the load of the Todo screen shows the form for it.
  if (tokenNeeded) loadTodo();
}

// The Todo screen shown again with a task's detail still open: its comments are fetched, as for a detail that was not showing.
export function fetchOpenComments() {
  const task = todoState.selected ? todoState.taskById.get(todoState.selected) : undefined;
  if (task) load(task.id, task.projectId);
}

// Uploads the picked file, if any, then adds the comment. A failure shows the error and keeps the draft; a token that is needed takes the load that shows its form.
async function send(taskId: string) {
  const draft = draftOf(taskId);
  if ((!draft.text.trim() && !draft.file) || sending.has(taskId)) return;
  sending.add(taskId);
  redraw(taskId, true);
  let tokenNeeded = false;
  try {
    let attachment: Upload | null = null;
    if (draft.file) {
      if (!draft.uploaded) {
        const bytes = new Uint8Array(await draft.file.arrayBuffer());
        draft.uploaded = await invokeRaw("todoist_upload", bytes, { [FILE_NAME_HEADER]: encodeURIComponent(draft.file.name) });
      }
      attachment = draft.uploaded;
    }
    const comment = draft.file && attachment === null ? null : await invoke("todoist_add_comment", { taskId, content: draft.text, attachment });
    if (comment === null) tokenNeeded = true;
    else {
      // A fetch that answered first may hold the comment already.
      held.set(taskId, [...(held.get(taskId) ?? []).filter((x) => x.id !== comment.id), comment]);
      draft.text = "";
      draft.file = null;
      draft.uploaded = null;
      // The redraw below puts the empty draft in the field; one already drawn is emptied here, since the field is not rebuilt by an answer.
      const v = views.get(taskId);
      if (v) v.input.value = "";
    }
  } catch (e) {
    showFailure("todo-comments", e);
  }
  sending.delete(taskId);
  redraw(taskId);
  const v = views.get(taskId);
  if (v) growInput(v.input);
  if (tokenNeeded) loadTodo();
}

// The section drawn in the detail of a task: the heading that folds the comments, the comments, and the field. `fresh` fetches them.
export function commentsSection(taskId: string, projectId: string, fresh: boolean) {
  const root = tag("section", "comments");
  const head = tag("button", "c-head");
  head.type = "button";
  const chevron = tag("span", "c-chevron");
  chevron.innerHTML = CHEVRON_SVG;
  const count = tag("span", "c-count");
  head.append(chevron, "コメント", count);
  head.onclick = () => {
    if (!folded.delete(taskId)) folded.add(taskId);
    redraw(taskId);
  };
  const list = tag("div", "c-list");

  const form = tag("form", "c-form");
  const box = tag("div", "c-box");
  const input = tag("textarea", "chat-input c-input");
  input.rows = 1;
  input.placeholder = "コメント";
  input.dataset.field = "comment";
  input.setAttribute("aria-label", "コメント");
  input.autocomplete = "off";
  input.value = draftOf(taskId).text;
  input.oninput = () => {
    draftOf(taskId).text = input.value;
    growInput(input);
    redraw(taskId, true);
  };
  // Enter is a line break; Cmd+Enter (Ctrl+Enter off macOS) sends, unless it only confirms an IME conversion.
  input.onkeydown = (e) => {
    if (e.key !== "Enter" || composing(e) || !(isMac ? e.metaKey : e.ctrlKey)) return;
    e.preventDefault();
    send(taskId);
  };
  const clip = tag("button", "icon-btn c-clip");
  clip.type = "button";
  clip.innerHTML = CLIP_SVG;
  clip.setAttribute("aria-label", "ファイルを添付");
  const picker = filePicker();
  clip.onclick = () => {
    pickedFor = taskId;
    picker.click();
  };
  const sendButton = tag("button", "icon-btn c-send");
  sendButton.type = "submit";
  sendButton.setAttribute("aria-label", isMac ? "送信（⌘↩）" : "送信（Ctrl+Enter）");
  box.append(input, clip, sendButton);
  const chip = tag("div", "c-chip");
  form.append(box, chip);
  form.onsubmit = (e) => {
    e.preventDefault();
    send(taskId);
  };

  root.append(head, list, form);
  const view: View = { taskId, projectId, count, head, list, input, send: sendButton, clip, chip };
  views.set(taskId, view);
  drawList(view);
  drawComposer(view);
  if (fresh) load(taskId, projectId);
  return root;
}
