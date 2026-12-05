// The tickets belong to no worktree, so the part hides the heading of the pane, as the database part does (A-43).
// Nothing is read at an interval.
import type { JiraBoard } from "./bindings/JiraBoard";
import type { JiraConnection } from "./bindings/JiraConnection";
import type { JiraIssue } from "./bindings/JiraIssue";
import type { JiraSettings } from "./bindings/JiraSettings";
import type { JiraSprint } from "./bindings/JiraSprint";
import { $, span, tag } from "./dom.js";
import { logError, type Notice, setNotice, showFailure } from "./error-card.js";
import { PLUS_SVG, RELOAD_SVG, SETTINGS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

const THIS_MACHINE = "このマシン";

type Stage = "idle" | "loading" | "none" | "failed" | "ready";

interface Section {
  state: "loading" | "done" | "failed";
  issues: JiraIssue[];
  truncated: boolean;
  error: string | null;
}

let openIssue: (key: string, boardId: number) => void = () => {};
let newIssue: (boardId: number, sprintId: number | null) => void = () => {};
let active: () => boolean = () => true;
let projectName: (environment: string | null, project: string) => string | null | undefined = () => null;

export interface JiraPlace {
  environment: string | null;
  project: string;
}

const BACKLOG = "backlog";
const ALL = "all";

let stage: Stage = "idle";
let failure = "";
let place: JiraPlace | null = null;
// Never holds the token.
let conn: JiraSettings | null = null;
let formOpen = false;
let filledFor: string | null = null;
let connState: { kind: "ok" | "warn"; text: string; user: string } | null = null;
let copies: JiraConnection[] = [];
let drawnCopies: JiraConnection[] = [];
let busy = false;
const NO_COPIES: JiraConnection[] = [];
let boards: JiraBoard[] = [];
let boardId: number | null = null;
let sprints: JiraSprint[] = [];
let sprintNote: string | null = null;
const sections = new Map<string, Section>();
const OPEN = "::open::";
let sprintPick = "";
let statusPick = OPEN;
const NONE = "::none::";
let assigneePick: string | null = null;
let assigneeAuto = false;
const names = new Map<string, string>();
let seq = 0;
let on = false;

const sectionKey = (sprint: JiraSprint) => `s${sprint.id}`;

const registered = (s: JiraSettings | null) => s !== null && s.site !== "" && s.hasToken;
const formShown = () => stage === "none" || formOpen;
const keyOf = (p: JiraPlace) => JSON.stringify([p.environment, p.project]);
const input = (id: string) => $<HTMLInputElement>(id);

function wantedKeys(): string[] {
  if (boardId === null) return [];
  if (sprintPick === BACKLOG || sprints.length === 0) return [BACKLOG];
  return (sprintPick === ALL ? sprints : sprints.filter((s) => String(s.id) === sprintPick)).map(sectionKey);
}

function statuses(): string[] {
  const names = new Set<string>();
  for (const s of sections.values()) for (const i of s.issues) names.add(i.status);
  if (statusPick !== "" && statusPick !== OPEN) names.add(statusPick);
  return [...names];
}

const passesStatus = (i: JiraIssue) => statusPick === "" || (statusPick === OPEN ? i.statusCategory !== "done" : i.status === statusPick);

const passesAssignee = (i: JiraIssue) => assigneePick === null || assigneePick === "" || i.assigneeAccountId === (assigneePick === NONE ? null : assigneePick);

function people(): [string, string][] {
  const found = new Map<string, string>();
  for (const s of sections.values()) for (const i of s.issues) if (i.assigneeAccountId !== null && i.assignee !== null && !found.has(i.assigneeAccountId)) found.set(i.assigneeAccountId, i.assignee);
  if (assigneePick !== null && assigneePick !== "" && assigneePick !== NONE && !found.has(assigneePick)) found.set(assigneePick, names.get(assigneePick) ?? assigneePick);
  return [...found];
}

// Keeps the account of `jira_myself` as the start only when the first section that is read has a ticket of it; with none, every assignee is shown, so that the list does not start empty. Later sections and a choice of the owner change nothing.
function settleAssignee(issues: JiraIssue[]) {
  for (const i of issues) if (i.assigneeAccountId !== null && i.assignee !== null) names.set(i.assigneeAccountId, i.assignee);
  if (!assigneeAuto) return;
  assigneeAuto = false;
  if (!issues.some((i) => i.assigneeAccountId === assigneePick)) assigneePick = "";
}

// A select is not rebuilt while it is open.
function fill(select: HTMLSelectElement, options: [string, string][], value: string) {
  const key = JSON.stringify(options);
  if (select.dataset.options !== key) {
    select.dataset.options = key;
    select.replaceChildren(
      ...options.map(([v, text]) => {
        const option = tag("option", "", text);
        option.value = v;
        return option;
      }),
    );
  }
  select.value = value;
}

function drawBar() {
  $("orca-jira-bar").hidden = formShown();
  $("orca-jira-config").hidden = !registered(conn);
  const ready = stage === "ready";
  const withBoards = boards.length > 1 && (ready || stage === "loading");
  $("orca-jira-board").hidden = !withBoards;
  $("orca-jira-sprint").hidden = !ready || sprints.length === 0;
  $("orca-jira-status").hidden = !ready || statuses().length === 0;
  $("orca-jira-assignee").hidden = !ready || ![...sections.values()].some((s) => s.issues.length > 0);
  // The second line of the bar holds the two selects, and has no room of its own while both are hidden.
  $("orca-jira-filters").hidden = $("orca-jira-status").hidden && $("orca-jira-assignee").hidden;
  $("orca-jira-reload").hidden = stage === "idle";
  $("orca-jira-new").hidden = !ready || boardId === null;
  if (withBoards) fill($<HTMLSelectElement>("orca-jira-board"), boards.map((b) => [String(b.id), b.name]), String(boardId));
  if (ready && sprints.length > 0) fill($<HTMLSelectElement>("orca-jira-sprint"), [[ALL, "すべてのスプリント"], ...sprints.map((s): [string, string] => [String(s.id), s.name]), [BACKLOG, "バックログ"]], sprintPick);
  if (ready) fill($<HTMLSelectElement>("orca-jira-status"), [["", "すべてのステータス"], [OPEN, "未完了"], ...statuses().map((s): [string, string] => [s, s])], statusPick);
  if (ready) fill($<HTMLSelectElement>("orca-jira-assignee"), [["", "すべての担当者"], ...people(), [NONE, "未割り当て"]], assigneePick ?? "");
}

function pending(text: string) {
  const row = tag("div", "pending");
  row.append(tag("span", "spin"), tag("span", "sp", text));
  return row;
}

const NOTICE_READ = "orca-jira:read";
const NOTICE_SPRINTS = "orca-jira:sprints";
const NOTICE_SECTION = "orca-jira:section:";
let noticed = new Set<string>();

// Also called when another screen is shown (`watchFiles` of orca.ts), which takes the cards off: the part keeps `on` while its screen is left.
export function drawNotices() {
  const want = new Map<string, Notice>();
  if (on && active()) {
    if (stage === "failed") want.set(NOTICE_READ, { text: failure, actions: [{ label: "再読み込み", run: () => void read() }] });
    if (stage === "ready" && sprintNote !== null) want.set(NOTICE_SPRINTS, { text: sprintNote });
    if (stage === "ready") {
      for (const key of wantedKeys()) {
        const section = sections.get(key);
        if (section?.state === "failed") want.set(NOTICE_SECTION + key, { text: section.error ?? "", actions: [{ label: "再読み込み", run: () => void readSection(seq, key) }] });
      }
    }
  }
  for (const key of noticed) if (!want.has(key)) setNotice(key, null);
  for (const [key, notice] of want) setNotice(key, notice);
  noticed = new Set(want.keys());
}

function issueRow(issue: JiraIssue) {
  const row = tag("div", "orca-jira-issue");
  row.dataset.key = issue.key;
  row.dataset.category = issue.statusCategory;
  row.onclick = () => boardId !== null && openIssue(issue.key, boardId);
  const meta = tag("div", "orca-jira-meta");
  meta.append(span("orca-jira-key", issue.key), span("orca-jira-status", issue.status), span("orca-jira-assignee", issue.assignee ?? "未割り当て"));
  row.append(span("orca-jira-summary", issue.summary), meta);
  return row;
}

function sectionNode(key: string) {
  const node = tag("section", "orca-jira-section");
  node.dataset.key = key;
  const sprint = sprints.find((s) => sectionKey(s) === key);
  const name = sprint?.name ?? "バックログ";
  node.setAttribute("aria-label", name);
  const head = tag("div", "orca-jira-head");
  head.append(span("orca-jira-name", name));
  if (sprint) head.append(span("orca-jira-state", sprint.state === "active" ? "進行中" : "予定"));
  const section = sections.get(key);
  const rows = section?.issues.filter(passesStatus).filter(passesAssignee) ?? [];
  if (section?.state === "done") head.append(span("orca-jira-count", `${rows.length} 件`));
  node.append(head);
  if (section === undefined || section.state === "loading") node.append(pending("読み込んでいます…"));
  else if (section.state === "done") {
    node.append(...rows.map(issueRow));
    if (section.truncated) node.append(tag("p", "orca-file-note", `${section.issues.length} 件で打ち切りました`));
  }
  return node;
}

function drawList() {
  const list = $("orca-jira-list");
  if (stage === "idle") return list.replaceChildren();
  if (stage === "loading") return list.replaceChildren(pending("読み込んでいます…"));
  if (stage === "failed" || stage === "none") return list.replaceChildren();
  if (boardId === null) return list.replaceChildren(tag("div", "orca-jira-none", "スクラムボードがありません"));
  list.replaceChildren(...wantedKeys().map(sectionNode));
}

function drawForm() {
  const open = formShown();
  const saved = registered(conn);
  $("orca-jira-conn").hidden = !open;
  $("orca-jira-list").hidden = open;
  $("orca-jira-delete").hidden = !saved;
  $("orca-jira-close").hidden = !saved;
  $("orca-jira-conn-state").hidden = connState === null;
  if (connState === null) return;
  $("orca-jira-conn-status").className = `status ${connState.kind}`;
  $("orca-jira-conn-status").textContent = connState.text;
  $("orca-jira-conn-user").textContent = connState.user;
  $("orca-jira-conn-user").hidden = connState.user === "";
}

function drawCopies() {
  const want = stage === "none" ? copies : NO_COPIES;
  if (want === drawnCopies) return;
  drawnCopies = want;
  const box = $("orca-jira-copy");
  box.hidden = want.length === 0;
  if (box.hidden) return box.replaceChildren();
  box.replaceChildren(...want.map(copyRow), tag("div", "orca-jira-copy-sep", "新しく入力"));
}

function copyRow(from: JiraConnection) {
  const row = tag("div", "orca-jira-copy-row");
  const name = tag("div", "orca-jira-copy-name", projectName(from.environment, from.project) ?? from.project);
  name.append(span("orca-jira-copy-chip", from.environment ?? THIS_MACHINE));
  const text = tag("div", "orca-jira-copy-text");
  text.append(name, tag("div", "orca-jira-copy-meta", [from.site.replace(/^https:\/\//, ""), from.email].filter((s) => s !== "").join(" ・ ")));
  const use = tag("button", "text-btn", "使う");
  use.type = "button";
  use.disabled = busy;
  use.onclick = () => void copyFrom(from);
  row.append(text, use);
  return row;
}

const draw = () => {
  drawBar();
  drawForm();
  drawList();
  drawCopies();
  drawNotices();
};

// The token is never given, so its field stays empty.
function fillForm(here: JiraPlace, saved: JiraSettings | null) {
  filledFor = keyOf(here);
  input("orca-jira-site").value = saved?.site ?? "";
  input("orca-jira-email").value = saved?.email ?? "";
  input("orca-jira-token").value = "";
  connState = registered(saved) ? { kind: "ok", text: "保存済み", user: "" } : null;
}

function formBusy(on: boolean) {
  busy = on;
  for (const id of ["orca-jira-save", "orca-jira-test", "orca-jira-delete", "orca-jira-close"]) $<HTMLButtonElement>(id).disabled = on;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#orca-jira-copy .text-btn")) button.disabled = on;
}

// An empty token keeps the stored one.
async function save() {
  const here = place;
  if (here === null) return;
  const token = input("orca-jira-token");
  const values = { site: input("orca-jira-site").value, email: input("orca-jira-email").value, token: token.value };
  token.value = "";
  formBusy(true);
  let saved: JiraSettings;
  try {
    saved = await invoke("jira_save", { ...here, ...values });
  } catch (e) {
    showFailure("orca-jira", e);
    return formBusy(false);
  }
  formBusy(false);
  if (place !== here) return;
  conn = saved;
  formOpen = false;
  boardId = null;
  assigneePick = null;
  assigneeAuto = false;
  filledFor = null;
  connState = null;
  stage = "loading";
  draw();
  void load(++seq, here, saved);
}

async function readCopies(run: number, here: JiraPlace) {
  copies = [];
  try {
    const all = await invoke("jira_connections");
    if (run !== seq) return;
    copies = all.filter((c) => c.environment !== here.environment || c.project !== here.project);
  } catch (e) {
    if (run !== seq) return;
    logError("orca-jira", e);
  }
  drawCopies();
}

// The token stays in the keychain.
async function copyFrom(from: JiraConnection) {
  const here = place;
  if (here === null) return;
  formBusy(true);
  let saved: JiraSettings;
  try {
    saved = await invoke("jira_copy", { ...here, fromEnvironment: from.environment, fromProject: from.project });
  } catch (e) {
    showFailure("orca-jira", e);
    return formBusy(false);
  }
  formBusy(false);
  if (place !== here) return;
  conn = saved;
  formOpen = false;
  boardId = null;
  assigneePick = null;
  assigneeAuto = false;
  filledFor = null;
  connState = null;
  copies = [];
  stage = "loading";
  draw();
  void load(++seq, here, saved);
}

async function test() {
  const here = place;
  if (here === null) return;
  const token = input("orca-jira-token");
  const values = { site: input("orca-jira-site").value, email: input("orca-jira-email").value, token: token.value };
  formBusy(true);
  try {
    const user = await invoke("jira_test", { ...here, ...values });
    if (place !== here) return;
    connState = { kind: "ok", text: "接続できました", user: [user.displayName, user.emailAddress].filter((s) => s).join(" ・ ") };
  } catch (e) {
    if (place !== here) return;
    showFailure("orca-jira", e);
    connState = { kind: "warn", text: "接続できません", user: "" };
  } finally {
    formBusy(false);
  }
  drawForm();
}

async function remove() {
  const here = place;
  if (here === null) return;
  formBusy(true);
  try {
    await invoke("jira_delete", here);
    if (place !== here) return;
    seq++;
    conn = null;
    formOpen = false;
    boardId = null;
    boards = [];
    sprints = [];
    sprintNote = null;
    sections.clear();
    fillForm(here, null);
    stage = "none";
    draw();
    void readCopies(seq, here);
  } catch (e) {
    showFailure("orca-jira", e);
  } finally {
    formBusy(false);
  }
}

async function readSection(run: number, key: string) {
  const id = boardId;
  const here = place;
  if (id === null || here === null) return;
  sections.set(key, { state: "loading", issues: [], truncated: false, error: null });
  draw();
  try {
    const read = key === BACKLOG ? await invoke("jira_backlog", { ...here, boardId: id }) : await invoke("jira_sprint_issues", { ...here, sprintId: Number(key.slice(1)) });
    if (run !== seq) return;
    sections.set(key, { state: "done", issues: read.issues, truncated: read.truncated, error: null });
    settleAssignee(read.issues);
  } catch (e) {
    if (run !== seq) return;
    sections.set(key, { state: "failed", issues: [], truncated: false, error: String(e) });
  }
  draw();
}

async function readSections(run: number) {
  for (let key = wantedKeys().find((k) => !sections.has(k)); key !== undefined && run === seq; key = wantedKeys().find((k) => !sections.has(k))) await readSection(run, key);
}

async function readBoard(run: number) {
  sprints = [];
  sections.clear();
  if (boardId === null || place === null) {
    stage = "ready";
    return draw();
  }
  stage = "loading";
  sprintNote = null;
  draw();
  try {
    const read = await invoke("jira_sprints", { ...place, boardId });
    if (run !== seq) return;
    sprints = read;
  } catch (e) {
    if (run !== seq) return;
    // A team-managed board with its sprints off is Jira's refusal: its words stand in the place of the sprints, and the backlog is still read.
    if (boards.find((b) => b.id === boardId)?.type === "simple") sprintNote = String(e);
    else {
      failure = String(e);
      stage = "failed";
      return draw();
    }
  }
  if (sprintPick !== ALL && sprintPick !== BACKLOG && !sprints.some((s) => String(s.id) === sprintPick)) sprintPick = sprints.length > 0 ? String(sprints[0].id) : ALL;
  stage = "ready";
  draw();
  await readSections(run);
}

async function readMyself(run: number, here: JiraPlace) {
  let id: string | null = null;
  try {
    const user = await invoke("jira_myself", here);
    id = user.accountId;
    if (id !== null) names.set(id, user.displayName);
  } catch (e) {
    if (run !== seq) return;
    logError("orca-jira", e);
  }
  if (run !== seq) return;
  assigneePick = id ?? "";
  assigneeAuto = id !== null;
}

async function load(run: number, here: JiraPlace, settings: JiraSettings) {
  conn = settings;
  if (!registered(settings)) {
    stage = "none";
    if (filledFor !== keyOf(here)) fillForm(here, settings);
    draw();
    return void readCopies(run, here);
  }
  // The account is asked beside the boards, and the first section is read after both.
  const mine = assigneePick === null ? readMyself(run, here) : null;
  try {
    const all = await invoke("jira_boards", here);
    if (run !== seq) return;
    boards = all.filter((b) => b.type === "scrum" || b.type === "simple");
    if (!boards.some((b) => b.id === boardId)) boardId = boards.find((b) => b.id === settings.boardId)?.id ?? boards[0]?.id ?? null;
  } catch (e) {
    if (run !== seq) return;
    failure = String(e);
    stage = "failed";
    return draw();
  }
  await mine;
  if (run !== seq) return;
  await readBoard(run);
}

async function read() {
  const run = ++seq;
  sections.clear();
  const here = place;
  if (here === null) {
    stage = "idle";
    return draw();
  }
  stage = "loading";
  draw();
  let settings: JiraSettings;
  try {
    settings = await invoke("jira_settings", here);
  } catch (e) {
    if (run !== seq) return;
    failure = String(e);
    stage = "failed";
    return draw();
  }
  if (run !== seq) return;
  await load(run, here, settings);
}

export function syncOrcaJira(shown: boolean, next: JiraPlace | null) {
  const moved = next?.environment !== place?.environment || next?.project !== place?.project;
  if (moved) {
    place = next;
    conn = null;
    formOpen = false;
    filledFor = null;
    connState = null;
    copies = [];
    for (const id of ["orca-jira-site", "orca-jira-email", "orca-jira-token"]) input(id).value = "";
    boardId = null;
    sprintNote = null;
    sprintPick = "";
    statusPick = OPEN;
    assigneePick = null;
    assigneeAuto = false;
    names.clear();
    boards = [];
    sprints = [];
    sections.clear();
    seq++;
    stage = "idle";
    draw();
  }
  if (shown && (!on || moved)) void read();
  on = shown;
  drawNotices();
}

export function applyJiraChange(key: string, patch: Partial<JiraIssue>) {
  for (const s of sections.values()) for (const i of s.issues) if (i.key === key) Object.assign(i, patch);
  draw();
}

// Where a ticket stands is Jira's, so the sections that were read are read again.
export async function reloadJiraSections() {
  if (!on || stage !== "ready") return;
  const run = seq;
  for (const key of [...sections.keys()]) if (run === seq) await readSection(run, key);
}

export function refreshOrcaJira() {
  if (stage === "failed") void read();
}

export function initOrcaJira(on: {
  open: (key: string, boardId: number) => void;
  create: (boardId: number, sprintId: number | null) => void;
  active?: () => boolean;
  projectName?: (environment: string | null, project: string) => string | null | undefined;
}) {
  openIssue = on.open;
  newIssue = on.create;
  active = on.active ?? (() => true);
  projectName = on.projectName ?? (() => null);
  $("orca-jira-new").innerHTML = PLUS_SVG;
  $("orca-jira-new").onclick = () => boardId !== null && newIssue(boardId, sprints.some((s) => String(s.id) === sprintPick) ? Number(sprintPick) : null);
  $("orca-jira-reload").innerHTML = RELOAD_SVG;
  $("orca-jira-reload").onclick = () => void read();
  $<HTMLSelectElement>("orca-jira-board").onchange = (e) => {
    boardId = Number((e.target as HTMLSelectElement).value);
    sprintPick = "";
    void readBoard(++seq);
    const here = place;
    if (here === null) return;
    invoke("jira_set_board", { ...here, boardId }).then(
      (s) => {
        if (place === here) conn = s;
      },
      (err) => showFailure("orca-jira", err),
    );
  };
  $("orca-jira-config").innerHTML = SETTINGS_SVG;
  $("orca-jira-config").onclick = () => {
    if (place !== null) fillForm(place, conn);
    formOpen = true;
    draw();
  };
  $("orca-jira-close").onclick = () => {
    formOpen = false;
    draw();
  };
  $("orca-jira-conn").onsubmit = (e) => {
    e.preventDefault();
    void save();
  };
  $("orca-jira-test").onclick = () => void test();
  $("orca-jira-delete").onclick = () => void remove();
  $<HTMLSelectElement>("orca-jira-sprint").onchange = (e) => {
    sprintPick = (e.target as HTMLSelectElement).value;
    draw();
    void readSections(seq);
  };
  $<HTMLSelectElement>("orca-jira-status").onchange = (e) => {
    statusPick = (e.target as HTMLSelectElement).value;
    draw();
  };
  $<HTMLSelectElement>("orca-jira-assignee").onchange = (e) => {
    assigneePick = (e.target as HTMLSelectElement).value;
    assigneeAuto = false;
    draw();
  };
}
