// `jira_set_description` gets the Markdown and the Markdown the editor started from, and puts it back into the ADF that Jira holds, so that what Markdown cannot say stays.
// The description and the comments are drawn through `markdownHtml`, which keeps only what a Todoist comment may keep.
// A ticket is read when its tab is opened and by 「読み直す」, never by the clock.
import type { JiraCreated } from "./bindings/JiraCreated";
import type { JiraIssue } from "./bindings/JiraIssue";
import type { JiraIssueDetail } from "./bindings/JiraIssueDetail";
import type { JiraIssueType } from "./bindings/JiraIssueType";
import type { JiraProject } from "./bindings/JiraProject";
import type { JiraSprint } from "./bindings/JiraSprint";
import { span, tag } from "./dom.js";
import { setNotice, showFailure } from "./error-card.js";
import { EDIT_SVG, RELOAD_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openMenu } from "./menu.js";
import { applyJiraChange, reloadJiraSections } from "./orca-jira.js";
import { createRichEditor, type RichEditor } from "./rich-editor.js";
import { markdownHtml } from "./todo-data.js";

interface NewTicket {
  projects: JiraProject[];
  types: JiraIssueType[];
  sprints: JiraSprint[];
  sprintNote: string | null;
  typing: boolean;
  projectId: string;
  typeId: string;
  sprintId: number | null;
  describe: RichEditor;
  form: HTMLElement;
  project: HTMLSelectElement;
  kind: HTMLSelectElement;
  sprint: HTMLSelectElement;
  summary: HTMLInputElement;
  submit: HTMLButtonElement;
}

export interface JiraTab {
  id: string;
  target: string | null;
  project: string;
  key: string;
  fresh: NewTicket | null;
  boardId: number;
  phase: "loading" | "ready" | "failed";
  issue: JiraIssueDetail | null;
  error: string | null;
  writing: boolean;
  // `base` is what `jira_set_description` checks Jira's description against.
  editing: boolean;
  base: string;
  describe: RichEditor | null;
  commenting: boolean;
  comment: RichEditor | null;
  commentSubmit: HTMLButtonElement | null;
  seq: number;
  scroll: number;
  el: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
  reload: HTMLButtonElement;
}

export interface JiraTabStoreOptions {
  noticePrefix?: string;
  editorPrefix?: string;
  onCreated?: (t: JiraTab) => void;
  onChange?: (key: string, patch: Partial<JiraIssue>) => void;
  onReloadSections?: () => void;
}

export const jiraTitleOf = (t: JiraTab) => (t.key === "" ? "新しいチケット" : t.key);

const at = (t: JiraTab) => ({ environment: t.target, project: t.project });

function pending() {
  const row = tag("div", "pending");
  row.append(tag("span", "spin"), tag("span", "sp", "読み込んでいます…"));
  return row;
}

function sideRow(name: string, value: Node | string | null, none: string, edit?: { enabled: boolean; open: (anchor: HTMLButtonElement) => void }) {
  const row = tag("div", "orca-jira-side-row");
  const text = edit ? tag("button", "orca-jira-side-value orca-jira-edit") : tag("div", "orca-jira-side-value");
  if (edit && text instanceof HTMLButtonElement) {
    text.type = "button";
    text.disabled = !edit.enabled;
    text.onclick = () => edit.open(text);
  }
  if (value === null || value === "") {
    text.classList.add("none");
    text.textContent = none;
  } else text.append(value);
  row.append(tag("div", "orca-jira-side-name", name), text);
  return row;
}

function markdownNode(markdown: string) {
  const node = tag("div", "md");
  node.innerHTML = markdownHtml(markdown);
  return node;
}

function textButton(label: string, className: string, onclick: () => void, disabled = false, primary = false) {
  const button = tag("button", `text-btn${primary ? " primary" : ""} ${className}`, label);
  button.type = "button";
  button.disabled = disabled;
  button.onclick = onclick;
  return button;
}

function field(name: string, control: HTMLElement) {
  const row = tag("label", "orca-jira-new-field");
  row.append(tag("span", "orca-jira-side-name", name), control);
  return row;
}

function select(label: string, onchange: (value: string) => void) {
  const node = tag("select", "orca-jira-new-select");
  node.setAttribute("aria-label", label);
  node.onchange = () => onchange(node.value);
  return node;
}

function fillSelect(node: HTMLSelectElement, options: [string, string][], value: string) {
  const key = JSON.stringify(options);
  if (node.dataset.options !== key) {
    node.dataset.options = key;
    node.replaceChildren(
      ...options.map(([v, text]) => {
        const option = tag("option", "", text);
        option.value = v;
        return option;
      }),
    );
  }
  node.value = value;
}

const CATEGORY_COLOR: Record<string, string> = { new: "var(--effort-low)", indeterminate: "var(--codex-fg)", done: "var(--accent-text)" };
const NONE_ITEM = { label: "選べるものがありません", color: "transparent", current: false, disabled: true, pick: () => {} };

export function createJiraTabStore(options: JiraTabStoreOptions = {}) {
  const noticePrefix = options.noticePrefix ?? "orca-jira";
  const editorPrefix = options.editorPrefix ?? "orca-jira";
  let onCreated = options.onCreated ?? (() => {});
  const onChange = options.onChange ?? (() => {});
  const onReloadSections = options.onReloadSections ?? (() => {});

  const tabs = new Map<string, JiraTab>();
  let lastId = 0;

  async function write(t: JiraTab, patch: Partial<JiraIssueDetail>, call: () => Promise<unknown>, after: () => unknown) {
    const before = t.issue;
    if (before === null || t.writing) return;
    t.issue = { ...before, ...patch };
    t.writing = true;
    draw(t);
    try {
      await call();
    } catch (e) {
      t.issue = before;
      t.writing = false;
      draw(t);
      return showFailure(noticePrefix, e);
    }
    t.writing = false;
    draw(t);
    after();
  }

  async function menuOf<T>(anchor: HTMLButtonElement, load: () => Promise<T[]>, item: (option: T) => { label: string; color: string; current: boolean; pick: () => unknown }, first: { label: string; current: boolean; pick: () => unknown }[] = [], search?: string) {
    anchor.disabled = true;
    let list: T[];
    try {
      list = await load();
    } catch (e) {
      return showFailure(noticePrefix, e);
    } finally {
      anchor.disabled = false;
    }
    if (!anchor.isConnected) return;
    const items = [...first.map((f) => ({ ...f, color: "var(--muted)" })), ...list.map(item)];
    openMenu(anchor, items.length === 0 ? [NONE_ITEM] : items, search === undefined ? {} : { search: { label: search, empty: "見つかりません" } });
  }

  function editStatus(t: JiraTab, issue: JiraIssueDetail, anchor: HTMLButtonElement) {
    void menuOf(
      anchor,
      async () => (await invoke("jira_transitions", { ...at(t), key: t.key })).filter((x) => x.status !== issue.status),
      (x) => ({ label: x.status, color: CATEGORY_COLOR[x.statusCategory] ?? "var(--muted)", current: false, pick: () => void write(t, { status: x.status, statusCategory: x.statusCategory }, () => invoke("jira_transition", { ...at(t), key: t.key, transitionId: x.id }), () => onChange(t.key, { status: x.status, statusCategory: x.statusCategory })) }),
    );
  }

  function editAssignee(t: JiraTab, issue: JiraIssueDetail, anchor: HTMLButtonElement) {
    const to = (accountId: string | null, name: string | null) => () => name === issue.assignee || void write(t, { assignee: name }, () => invoke("jira_assign", { ...at(t), key: t.key, accountId }), () => onChange(t.key, { assignee: name, assigneeAccountId: accountId }));
    void menuOf(
      anchor,
      () => invoke("jira_assignable", { ...at(t), key: t.key }),
      (p) => ({ label: p.displayName, color: "var(--muted)", current: p.displayName === issue.assignee, pick: to(p.accountId, p.displayName) }),
      [{ label: "未割り当て", current: issue.assignee === null, pick: to(null, null) }],
      "担当を探す",
    );
  }

  function editPriority(t: JiraTab, issue: JiraIssueDetail, anchor: HTMLButtonElement) {
    void menuOf(
      anchor,
      () => invoke("jira_priorities", { ...at(t), key: t.key }),
      (p) => ({ label: p.name, color: "var(--muted)", current: p.name === issue.priority, pick: () => p.name === issue.priority || void write(t, { priority: p.name }, () => invoke("jira_set_priority", { ...at(t), key: t.key, priorityId: p.id }), () => {}) }),
    );
  }

  function editSprint(t: JiraTab, issue: JiraIssueDetail, anchor: HTMLButtonElement) {
    const to = (sprintId: number | null, name: string | null) => () => name === issue.sprint || void write(t, { sprint: name }, () => invoke("jira_set_sprint", { ...at(t), key: t.key, sprintId }), () => void onReloadSections());
    void menuOf(
      anchor,
      () => invoke("jira_sprints", { ...at(t), boardId: t.boardId }),
      (s) => ({ label: s.name, color: "var(--muted)", current: s.name === issue.sprint, pick: to(s.id, s.name) }),
      [{ label: "バックログ", current: issue.sprint === null, pick: to(null, null) }],
    );
  }

  function sideNode(t: JiraTab, issue: JiraIssueDetail) {
    const side = tag("aside", "orca-jira-side");
    const enabled = t.phase !== "loading" && !t.writing;
    const status = span("orca-jira-pill", issue.status);
    status.dataset.category = issue.statusCategory;
    const labels = tag("div", "orca-jira-labels");
    labels.append(...issue.labels.map((l) => span("orca-jira-label", l)));
    let parent: HTMLElement | null = null;
    if (issue.parent !== null) {
      parent = tag("div", "orca-jira-parent");
      parent.append(span("orca-jira-key", issue.parent.key), span("orca-jira-parent-summary", issue.parent.summary));
    }
    const edit = (open: (t: JiraTab, issue: JiraIssueDetail, anchor: HTMLButtonElement) => void) => ({ enabled, open: (anchor: HTMLButtonElement) => open(t, issue, anchor) });
    side.append(sideRow("ステータス", issue.status === "" ? null : status, "なし", edit(editStatus)), sideRow("担当", issue.assignee, "未割り当て", edit(editAssignee)), sideRow("スプリント", issue.sprint, "なし", edit(editSprint)), sideRow("優先度", issue.priority, "なし", edit(editPriority)), sideRow("ラベル", issue.labels.length === 0 ? null : labels, "なし"), sideRow("親", parent, "なし"));
    return side;
  }

  function descriptionEditor(t: JiraTab) {
    t.describe ??= createRichEditor({ prefix: `${editorPrefix}-desc`, label: "説明", arrow: false, onChange: () => {}, onSubmit: () => void saveDescription(t) });
    return t.describe;
  }

  function commentEditor(t: JiraTab) {
    t.comment ??= createRichEditor({
      prefix: `${editorPrefix}-comment`,
      label: "コメント",
      arrow: false,
      onChange: () => {
        if (t.commentSubmit && t.comment) t.commentSubmit.disabled = t.writing || t.comment.blank();
      },
      onSubmit: () => void addComment(t),
    });
    return t.comment;
  }

  async function startEdit(t: JiraTab) {
    const issue = t.issue;
    if (issue === null || t.writing || t.editing) return;
    const editor = descriptionEditor(t);
    t.editing = true;
    t.base = issue.description;
    draw(t);
    try {
      await editor.ensure();
    } catch (e) {
      t.editing = false;
      draw(t);
      return showFailure(noticePrefix, e);
    }
    if (!t.editing) return;
    editor.set(t.base);
    draw(t);
    editor.focus();
  }

  // A read that is on its way started before a change that Jira has taken, so its answer would put the old ticket back. Drop it, and let the tab stand on the ticket it has.
  function dropRead(t: JiraTab) {
    t.seq++;
    if (t.phase === "loading") t.phase = "ready";
  }

  async function saveDescription(t: JiraTab) {
    const editor = t.describe;
    const issue = t.issue;
    if (editor === null || issue === null || !t.editing || t.writing || !editor.ready()) return;
    t.writing = true;
    editor.setBusy(true);
    draw(t);
    try {
      const description = await invoke("jira_set_description", { ...at(t), key: t.key, base: t.base, markdown: editor.markdown() });
      t.issue = { ...(t.issue ?? issue), description };
      t.editing = false;
      dropRead(t);
    } catch (e) {
      showFailure(noticePrefix, e);
    }
    t.writing = false;
    editor.setBusy(false);
    draw(t);
  }

  async function startComment(t: JiraTab) {
    if (t.issue === null || t.writing || t.commenting) return;
    const editor = commentEditor(t);
    t.commenting = true;
    draw(t);
    try {
      await editor.ensure();
    } catch (e) {
      t.commenting = false;
      draw(t);
      return showFailure(noticePrefix, e);
    }
    if (!t.commenting) return;
    draw(t);
    editor.focus();
  }

  async function addComment(t: JiraTab) {
    const editor = t.comment;
    const issue = t.issue;
    if (editor === null || issue === null || !t.commenting || t.writing || !editor.ready() || editor.blank()) return;
    t.writing = true;
    editor.setBusy(true);
    draw(t);
    try {
      const added = await invoke("jira_add_comment", { ...at(t), key: t.key, markdown: editor.markdown() });
      const now = t.issue ?? issue;
      t.issue = { ...now, comments: [...now.comments, added] };
      editor.set("");
      t.commenting = false;
      dropRead(t);
    } catch (e) {
      showFailure(noticePrefix, e);
    }
    t.writing = false;
    editor.setBusy(false);
    draw(t);
  }

  function descriptionNode(t: JiraTab, issue: JiraIssueDetail) {
    const box = tag("div", "orca-jira-desc");
    if (t.editing && t.describe !== null) {
      box.classList.add("editing");
      const bar = tag("div", "orca-jira-edit-bar");
      bar.append(textButton("保存", "orca-jira-save", () => void saveDescription(t), t.writing || !t.describe.ready(), true), textButton("キャンセル", "orca-jira-cancel", () => cancelEdit(t), t.writing));
      box.append(t.describe.el, bar);
      return box;
    }
    if (issue.description !== "") box.append(markdownNode(issue.description));
    const edit = tag("button", "icon-btn orca-jira-desc-edit");
    edit.type = "button";
    edit.setAttribute("aria-label", "説明を編集");
    edit.innerHTML = EDIT_SVG;
    edit.disabled = t.writing;
    edit.onclick = () => void startEdit(t);
    box.append(edit);
    return box;
  }

  function commentForm(t: JiraTab) {
    const form = tag("div", "orca-jira-comment-form");
    if (t.commenting && t.comment !== null) {
      const submit = textButton("追加", "orca-jira-comment-submit", () => void addComment(t), t.writing || t.comment.blank(), true);
      t.commentSubmit = submit;
      const bar = tag("div", "orca-jira-edit-bar");
      bar.append(submit, textButton("キャンセル", "orca-jira-comment-cancel", () => cancelComment(t), t.writing));
      form.append(t.comment.el, bar);
    } else {
      t.commentSubmit = null;
      form.append(textButton("コメントを追加", "orca-jira-comment-add", () => void startComment(t), t.writing));
    }
    return form;
  }

  function cancelEdit(t: JiraTab) {
    t.editing = false;
    draw(t);
  }

  function cancelComment(t: JiraTab) {
    t.commenting = false;
    t.comment?.set("");
    draw(t);
  }

  function mainNode(t: JiraTab, issue: JiraIssueDetail) {
    const main = tag("div", "orca-jira-main");
    const crumb = tag("div", "orca-jira-crumb");
    if (issue.parent !== null) {
      const parent = span("orca-jira-key orca-jira-crumb-parent", issue.parent.key);
      parent.title = issue.parent.summary;
      crumb.append(parent, span("orca-jira-crumb-sep", "/"));
    }
    crumb.append(span("orca-jira-key orca-jira-crumb-own", issue.key));
    main.append(crumb, tag("h2", "orca-jira-title", issue.summary));
    main.append(descriptionNode(t, issue));
    const comments = tag("section", "orca-jira-comments");
    comments.append(tag("div", "orca-jira-comments-head", `コメント ${issue.comments.length} 件`));
    for (const c of issue.comments) {
      const row = tag("div", "orca-jira-comment");
      const meta = tag("div", "orca-jira-comment-meta");
      meta.append(span("orca-jira-comment-author", c.author), span("orca-jira-comment-time", c.created));
      row.append(meta);
      if (c.body !== "") row.append(markdownNode(c.body));
      comments.append(row);
    }
    if (issue.commentsTruncated) comments.append(tag("p", "orca-file-note", `${issue.comments.length} 件で打ち切りました`));
    comments.append(commentForm(t));
    main.append(comments);
    return main;
  }

  const noticeKey = (t: JiraTab) => `${noticePrefix}:tab-${t.id}`;
  const drawFailure = (t: JiraTab) => setNotice(noticeKey(t), t.phase === "failed" && t.error !== null ? { text: t.error, actions: [{ label: "再読み込み", run: () => void read(t) }] } : null);

  function draw(t: JiraTab) {
    if (t.fresh !== null) return drawNew(t, t.fresh);
    setNotice(`${noticeKey(t)}:sprints`, null);
    t.head.replaceChildren(span("orca-edit-path", t.key), t.reload);
    t.reload.disabled = t.phase === "loading" || t.writing || t.editing;
    drawFailure(t);
    if (t.phase === "failed" && t.error !== null) return t.body.replaceChildren();
    if (t.issue === null) return t.body.replaceChildren(pending());
    t.body.replaceChildren(mainNode(t, t.issue), sideNode(t, t.issue));
    t.body.scrollTop = t.scroll;
  }

  async function read(t: JiraTab) {
    // A change that is on its way holds the values of the tab; a read after it shows what Jira has by then.
    if (t.writing) return;
    if (t.fresh !== null) return readOptions(t, t.fresh);
    const seq = ++t.seq;
    t.phase = "loading";
    draw(t);
    try {
      const issue = await invoke("jira_issue", { ...at(t), key: t.key });
      if (seq !== t.seq) return;
      t.issue = issue;
      t.phase = "ready";
      t.error = null;
    } catch (e) {
      if (seq !== t.seq) return;
      t.issue = null;
      t.phase = "failed";
      t.error = String(e);
    }
    draw(t);
  }

  function create(target: string | null, project: string, key: string, boardId: number): JiraTab {
    const id = `jira:${++lastId}`;
    const el = tag("div", "orca-jira-tab");
    el.dataset.jiraTab = id;
    const head = tag("div", "orca-edit-head orca-jira-tab-head");
    const body = tag("div", "orca-jira-tab-body");
    const reload = tag("button", "icon-btn");
    reload.type = "button";
    reload.setAttribute("aria-label", "読み直す");
    reload.innerHTML = RELOAD_SVG;
    el.append(head, body);
    const t: JiraTab = { id, target, project, key, fresh: null, boardId, phase: "loading", issue: null, error: null, writing: false, editing: false, base: "", describe: null, commenting: false, comment: null, commentSubmit: null, seq: 0, scroll: 0, el, head, body, reload };
    body.onscroll = () => {
      t.scroll = body.scrollTop;
    };
    reload.onclick = () => void read(t);
    if (key === "") t.fresh = newTicket(t);
    tabs.set(id, t);
    return t;
  }

  // The form of a new ticket: its fields are made once and kept by the tab, so what was typed survives a redraw.
  function newTicket(t: JiraTab): NewTicket {
    const summary = tag("input", "orca-jira-new-summary");
    summary.setAttribute("aria-label", "件名");
    summary.setAttribute("autocomplete", "off");
    summary.spellcheck = false;
    summary.oninput = () => syncNew(t);
    summary.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) void submitNew(t);
    };
    const submit = textButton("作る", "orca-jira-new-submit", () => void submitNew(t), true, true);
    const describe = createRichEditor({ prefix: `${editorPrefix}-new-desc`, label: "説明", arrow: false, onChange: () => {}, onSubmit: () => void submitNew(t) });
    const form = tag("div", "orca-jira-new");
    const f: NewTicket = {
      projects: [],
      types: [],
      sprints: [],
      sprintNote: null,
      typing: false,
      projectId: "",
      typeId: "",
      sprintId: null,
      describe,
      form,
      project: select("プロジェクト", (v) => {
        f.projectId = v;
        f.typeId = "";
        void readTypes(t, f);
      }),
      kind: select("種類", (v) => {
        f.typeId = v;
      }),
      sprint: select("スプリント", (v) => {
        f.sprintId = v === "" ? null : Number(v);
      }),
      summary,
      submit,
    };
    const bar = tag("div", "orca-jira-edit-bar");
    bar.append(submit);
    const picks = tag("div", "orca-jira-new-picks");
    picks.append(field("プロジェクト", f.project), field("種類", f.kind), field("スプリント", f.sprint));
    form.append(picks, field("件名", summary), field("説明", describe.el), bar);
    describe
      .ensure()
      .then(() => draw(t))
      .catch((e) => showFailure(noticePrefix, e));
    return f;
  }

  function syncNew(t: JiraTab) {
    const f = t.fresh;
    if (f === null) return;
    f.submit.disabled = t.writing || t.phase !== "ready" || f.typing || f.typeId === "" || f.summary.value.trim() === "" || !f.describe.ready();
  }

  function drawNew(t: JiraTab, f: NewTicket) {
    t.head.replaceChildren(span("orca-edit-path", jiraTitleOf(t)), t.reload);
    t.reload.disabled = t.phase === "loading" || t.writing;
    drawFailure(t);
    setNotice(`${noticeKey(t)}:sprints`, f.sprintNote === null ? null : { text: f.sprintNote, warn: true });
    if (t.phase === "failed" && t.error !== null) return t.body.replaceChildren();
    if (f.projects.length === 0) return t.body.replaceChildren(t.phase === "loading" ? pending() : tag("p", "orca-file-note", "作れるプロジェクトがありません"));
    fillSelect(f.project, f.projects.map((p): [string, string] => [p.id, `${p.name} (${p.key})`]), f.projectId);
    fillSelect(f.kind, f.types.map((x): [string, string] => [x.id, x.name]), f.typeId);
    fillSelect(f.sprint, [["", "バックログ"], ...f.sprints.map((s): [string, string] => [String(s.id), s.name])], f.sprintId === null ? "" : String(f.sprintId));
    f.project.disabled = t.writing || t.phase === "loading";
    f.kind.disabled = t.writing || f.typing;
    f.sprint.disabled = t.writing || f.sprintNote !== null;
    f.summary.disabled = t.writing;
    syncNew(t);
    t.body.replaceChildren(f.form);
  }

  async function readTypes(t: JiraTab, f: NewTicket) {
    const seq = ++t.seq;
    const projectId = f.projectId;
    f.types = [];
    f.typing = projectId !== "";
    draw(t);
    if (projectId === "") return;
    try {
      const types = await invoke("jira_issue_types", { ...at(t), projectId });
      if (seq !== t.seq) return;
      f.types = types;
      f.typeId = types.some((x) => x.id === f.typeId) ? f.typeId : (types[0]?.id ?? "");
    } catch (e) {
      if (seq !== t.seq) return;
      f.typeId = "";
      t.phase = "failed";
      t.error = String(e);
    }
    f.typing = false;
    draw(t);
  }

  async function readOptions(t: JiraTab, f: NewTicket) {
    const seq = ++t.seq;
    t.phase = "loading";
    t.error = null;
    draw(t);
    try {
      // The refusal of the sprints is not the failure of the form: a team-managed board with its sprints off has none, and a ticket is made with no sprint.
      const [projects, read] = await Promise.all([invoke("jira_projects", at(t)), invoke("jira_sprints", { ...at(t), boardId: t.boardId }).then((sprints) => ({ sprints, note: null }), (e) => ({ sprints: [] as JiraSprint[], note: String(e) }))]);
      if (seq !== t.seq) return;
      f.projects = projects;
      f.sprints = read.sprints;
      f.sprintNote = read.note;
      if (!projects.some((p) => p.id === f.projectId)) f.projectId = projects[0]?.id ?? "";
      if (f.sprintId !== null && !f.sprints.some((s) => s.id === f.sprintId)) f.sprintId = null;
      t.phase = "ready";
    } catch (e) {
      if (seq !== t.seq) return;
      f.projects = [];
      t.phase = "failed";
      t.error = String(e);
      return draw(t);
    }
    await readTypes(t, f);
  }

  async function submitNew(t: JiraTab) {
    const f = t.fresh;
    if (f === null || t.writing) return;
    syncNew(t);
    if (f.submit.disabled) return;
    t.writing = true;
    f.describe.setBusy(true);
    draw(t);
    let made: JiraCreated;
    try {
      made = await invoke("jira_create_issue", { ...at(t), projectId: f.projectId, issueTypeId: f.typeId, summary: f.summary.value, markdown: f.describe.markdown(), sprintId: f.sprintId });
    } catch (e) {
      t.writing = false;
      f.describe.setBusy(false);
      draw(t);
      return showFailure(noticePrefix, e);
    }
    t.writing = false;
    f.describe.setBusy(false);
    t.fresh = null;
    t.key = made.key;
    t.issue = null;
    onCreated(t);
    if (made.sprintError !== null) showFailure(noticePrefix, made.sprintError);
    void onReloadSections();
    void read(t);
  }

  function openTab(target: string | null, project: string, key: string, boardId: number) {
    const held = [...tabs.values()].find((t) => t.target === target && t.project === project && t.key === key);
    const t = held ?? create(target, project, key, boardId);
    t.boardId = boardId;
    void read(t);
    return { tab: t, created: held === undefined };
  }

  function openNewTab(target: string | null, project: string, boardId: number, sprintId: number | null) {
    const held = [...tabs.values()].find((t) => t.target === target && t.project === project && t.fresh !== null);
    const t = held ?? create(target, project, "", boardId);
    if (t.fresh !== null && (held === undefined || t.boardId !== boardId)) t.fresh.sprintId = sprintId;
    t.boardId = boardId;
    void read(t);
    return t;
  }

  const tabsOf = (target: string | null, project: string) => [...tabs.values()].filter((t) => t.target === target && t.project === project);

  function hasDraft(id: string) {
    const t = tabs.get(id);
    return t !== undefined && ((t.editing && t.describe !== null && !t.describe.blank()) || (t.commenting && t.comment !== null && !t.comment.blank()));
  }

  function closeTab(id: string) {
    const t = tabs.get(id);
    if (!t) return;
    t.seq++;
    setNotice(noticeKey(t), null);
    setNotice(`${noticeKey(t)}:sprints`, null);
    t.el.remove();
    tabs.delete(id);
  }

  function showTabs(placements: { id: string; host: HTMLElement }[]) {
    const shown = new Set(placements.map((p) => p.id));
    for (const [id, t] of tabs) if (!shown.has(id)) t.el.remove();
    for (const { id, host } of placements) {
      const t = tabs.get(id);
      if (!t || t.el.parentElement === host) continue;
      host.replaceChildren(t.el);
      t.body.scrollTop = t.scroll;
    }
  }

  function setOnCreated(cb: (t: JiraTab) => void) {
    onCreated = cb;
  }

  const getTab = (id: string) => tabs.get(id);

  return { setOnCreated, openTab, openNewTab, tabsOf, hasDraft, closeTab, showTabs, getTab };
}

const orcaStore = createJiraTabStore({
  noticePrefix: "orca-jira",
  editorPrefix: "orca-jira",
  onChange: applyJiraChange,
  onReloadSections: reloadJiraSections,
});

export function initJiraTab(on: { created: (t: JiraTab) => void }) {
  orcaStore.setOnCreated(on.created);
}
export const openJiraTab = orcaStore.openTab;
export const openNewJiraTab = orcaStore.openNewTab;
export const jiraTabsOf = orcaStore.tabsOf;
export const hasJiraDraft = orcaStore.hasDraft;
export const closeJiraTab = orcaStore.closeTab;
export const showJiraTabs = orcaStore.showTabs;
