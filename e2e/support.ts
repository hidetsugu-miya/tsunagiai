// Only example.com addresses and made-up names appear here: the repository is public.
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Channel } from "../ts/bindings/Channel";
import type { CalendarChoices } from "../ts/bindings/CalendarChoices";
import type { Checked } from "../ts/bindings/Checked";
import type { Claude } from "../ts/bindings/Claude";
import type { ClaudeConnection } from "../ts/bindings/ClaudeConnection";
import type { ClaudeSettings } from "../ts/bindings/ClaudeSettings";
import type { Comment } from "../ts/bindings/Comment";
import type { DatabaseProfileView } from "../ts/bindings/DatabaseProfileView";
import type { DatabaseCell } from "../ts/bindings/DatabaseCell";
import type { DatabaseColumn } from "../ts/bindings/DatabaseColumn";
import type { DatabaseRecords } from "../ts/bindings/DatabaseRecords";
import type { DatabaseSqlResult } from "../ts/bindings/DatabaseSqlResult";
import type { DatabaseSqlRun } from "../ts/bindings/DatabaseSqlRun";
import type { DatabaseSchema } from "../ts/bindings/DatabaseSchema";
import type { DatabaseSchemaTable } from "../ts/bindings/DatabaseSchemaTable";
import type { DatabaseStructure } from "../ts/bindings/DatabaseStructure";
import type { DatabaseTable } from "../ts/bindings/DatabaseTable";
import type { EmojiCatalog } from "../ts/bindings/EmojiCatalog";
import type { FontSettings } from "../ts/bindings/FontSettings";
import type { FormationConsent } from "../ts/bindings/FormationConsent";
import type { HandoffSummary } from "../ts/bindings/HandoffSummary";
import type { Inbox } from "../ts/bindings/Inbox";
import type { Info } from "../ts/bindings/Info";
import type { JiraBoard } from "../ts/bindings/JiraBoard";
import type { JiraIssue } from "../ts/bindings/JiraIssue";
import type { JiraIssueDetail } from "../ts/bindings/JiraIssueDetail";
import type { JiraIssues } from "../ts/bindings/JiraIssues";
import type { JiraIssueType } from "../ts/bindings/JiraIssueType";
import type { JiraProject } from "../ts/bindings/JiraProject";
import type { JiraSprint } from "../ts/bindings/JiraSprint";
import type { LogEntry } from "../ts/bindings/LogEntry";
import type { OrcaOverview } from "../ts/bindings/OrcaOverview";
import type { OrcaProject } from "../ts/bindings/OrcaProject";
import type { OrcaRow } from "../ts/bindings/OrcaRow";
import type { OrcaStatus } from "../ts/bindings/OrcaStatus";
import type { OrcaStreamEvent } from "../ts/bindings/OrcaStreamEvent";
import type { ClaudeCodeEvent } from "../ts/bindings/ClaudeCodeEvent";
import type { OrcaFilesEvent } from "../ts/bindings/OrcaFilesEvent";
import type { OrcaTermEvent } from "../ts/bindings/OrcaTermEvent";
import type { OrcaTerminal } from "../ts/bindings/OrcaTerminal";
import type { OrcaWorktree } from "../ts/bindings/OrcaWorktree";
import type { PopoutAction } from "../ts/bindings/PopoutAction";
import type { PopoutPage } from "../ts/bindings/PopoutPage";
import type { PopoutTab } from "../ts/bindings/PopoutTab";
import type { ScreenAnswer } from "../ts/bindings/ScreenAnswer";
import type { Reaction } from "../ts/bindings/Reaction";
import type { ReminderItem } from "../ts/bindings/ReminderItem";
import type { ResponseStatus } from "../ts/bindings/ResponseStatus";
import type { SlackLoad } from "../ts/bindings/SlackLoad";
import type { RichBlock } from "../ts/bindings/RichBlock";
import type { SlackThread } from "../ts/bindings/SlackThread";
import type { SocketState } from "../ts/bindings/SocketState";
import type { SocketStatus } from "../ts/bindings/SocketStatus";
import type { Span } from "../ts/bindings/Span";
import type { Summary } from "../ts/bindings/Summary";
import type { TaskHit } from "../ts/bindings/TaskHit";
import type { TaskItem } from "../ts/bindings/TaskItem";
import type { TerminalTheme } from "../ts/bindings/TerminalTheme";
import type { TerminalThemes } from "../ts/bindings/TerminalThemes";
import type { ThemeSelection } from "../ts/bindings/ThemeSelection";
import type { ThreadAttachment } from "../ts/bindings/ThreadAttachment";
import type { ThreadDetail } from "../ts/bindings/ThreadDetail";
import type { ThreadFile } from "../ts/bindings/ThreadFile";
import type { ThreadItem } from "../ts/bindings/ThreadItem";
import type { ThreadMessage } from "../ts/bindings/ThreadMessage";
import type { HiddenChannel } from "../ts/bindings/HiddenChannel";
import type { SideChannel } from "../ts/bindings/SideChannel";
import type { SideWorkspace } from "../ts/bindings/SideWorkspace";
import type { Timeline } from "../ts/bindings/Timeline";
import type { TimelineMessage } from "../ts/bindings/TimelineMessage";
import type { UnreadChannel } from "../ts/bindings/UnreadChannel";
import type { TimelineReply } from "../ts/bindings/TimelineReply";
import type { UnreadReplies } from "../ts/bindings/UnreadReplies";
import type { Todo } from "../ts/bindings/Todo";
import type { TodoConnectionState } from "../ts/bindings/TodoConnectionState";
import type { TodoPrompt } from "../ts/bindings/TodoPrompt";
import type { Week } from "../ts/bindings/Week";
import type { Workspace } from "../ts/bindings/Workspace";

declare global {
  interface Window {
    __e2e_once__(id: string): boolean;
    __e2e_set_dark__(dark: boolean): void;
    __e2e_editors__: { dom: HTMLElement; text(): string; edit(text: string): void; goTo(line: number, character: number): void; focus(): void }[];
  }
}

// When the result of `browser.execute` is lost, webdriver runs the same script again after the script timeout. The cause was found only for the script right after `refresh` (`boot`); CI also showed lost results of other commands.
// A script whose second run would change what the spec checks (a press, a key, a release) takes a fresh `onceId()` and returns at once when `window.__e2e_once__(id)` is false (e2e/fixtures.js).
// Any other script needs no id. An element's `.click()` can be run again the same way, and this guard does not cover it.
let onceCount = 0;
export const onceId = () => `once-${++onceCount}`;

// The fixture that shortens the timers a spec waits for (ts/e2e-timers.ts, e2e/fixtures.js), in milliseconds: `orcaClock` is the Orca list's read while the screen is shown (10 s in the app), `orcaMirror` the read of a terminal's screen (1 s) `databaseProfiles` the read of the connections that the database screen does while it is shown, and its edit pane (2 s) `lspSettings` the read of the language servers' settings while the language server part of the file pane is shown (2 s), `machineResources` the read of the load of the machines for the footer (5 s), `aiUsage` the read of the AI weekly usage for the tiles of the sidebar (60 s), `calendarNotice` the clock of the notice of an event (C-8, 60 s, and its read of the week is 5 times as long), `toast` the 4 seconds that a toast stays (ts/toast.ts), `orcaWatch` the shortest time between two reads of the changes of a watched worktree (1 s, ts/orca-watch.ts), `orcaHandoff` the clock of the hand-over panes (1 s, ts/orca-handoff.ts).
// A wait for a period to pass is that period times 1.2. Put it in the fixtures of `boot`: `boot({ ...timers({ orcaMirror: 250 }) })`.
export const timers = (periods: { orcaClock?: number; orcaMirror?: number; databaseProfiles?: number; lspSettings?: number; machineResources?: number; aiUsage?: number; calendarNotice?: number; toast?: number; orcaWatch?: number; orcaHandoff?: number }) => ({ e2e_timers: periods });

// Waits two animation frames and a macrotask turn so pending mock invokes, microtasks, and layout observers settle without a fixed 200-300 ms sleep (#1985).
export async function settle() {
  await browser.execute(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))));
}

const sanitizeLabel = (label: string) => label.replace(/[^A-Za-z0-9_-]/g, "_");

const readLoadToken = (label: string): string | null => {
  const port = (browser.options as { port?: number }).port ?? 4445;
  try {
    return readFileSync(join(tmpdir(), `tsunagiai-e2e-load-${port}-${sanitizeLabel(label)}`), "utf8");
  } catch {
    return null;
  }
};

// The app asks for its data while loading, before a spec can mock anything: hand it over through the fixture layer (e2e/fixtures.js) and reload.
// Mocks and recorded calls are page state, so a reload also clears them; call `mock` after `boot`.
export async function boot(fixtures: Record<string, unknown> = {}) {
  // `refresh` returns once the reload is issued, so the old document may still say "complete": mark it and wait for a page without the mark.
  const label = await browser.execute((data) => {
    // The answers a decision page keeps in the browser (A-41) are not the next spec's.
    for (const key of Object.keys(localStorage)) if (key.startsWith("fp-answers:")) localStorage.removeItem(key);
    sessionStorage.setItem("e2e-fixtures", JSON.stringify(data));
    (window as unknown as { __e2e_old_page__: boolean }).__e2e_old_page__ = true;
    return (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: string } } } }).__TAURI_INTERNALS__?.metadata?.currentWebview?.label ?? "main";
  }, fixtures);
  // A window opened a moment ago may not have had its first Finished written yet; a `before` read ahead of it would make that write look like the reload's and end the wait early.
  const firstLoadDeadline = Date.now() + 15_000;
  while (readLoadToken(label) === null) {
    if (Date.now() > firstLoadDeadline) break;
    await new Promise((done) => setTimeout(done, 5));
  }
  const before = readLoadToken(label);
  await browser.refresh();
  // Wait for WKWebView's PageLoadEvent::Finished via the E2E plugin's generation file instead of a fixed 200 ms sleep, avoiding JS execution during navigation teardown (#1965).
  const deadline = Date.now() + 15_000;
  while (readLoadToken(label) === before) {
    if (Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 5));
  }
  await browser.waitUntil(
    () => browser.execute(() => document.readyState === "complete" && !(window as unknown as { __e2e_old_page__?: boolean }).__e2e_old_page__),
    { timeoutMsg: "page did not load" },
  );
}

export async function mock(command: string, value: unknown = null) {
  await browser.execute(
    (c, v) => {
      const w = window as unknown as { __e2e_mocks__: Record<string, unknown>; __e2e_calls__: Record<string, unknown[]> };
      w.__e2e_mocks__[c] = v;
      w.__e2e_calls__[c] = [];
    },
    command,
    value,
  );
  return command;
}

export async function mocks<K extends string>(map: Record<K, unknown>): Promise<K[]> {
  await browser.execute((entries) => {
    const w = window as unknown as { __e2e_mocks__: Record<string, unknown>; __e2e_calls__: Record<string, unknown[]> };
    for (const [c, v] of entries) {
      w.__e2e_mocks__[c] = v;
      w.__e2e_calls__[c] = [];
    }
  }, Object.entries(map));
  return Object.keys(map) as K[];
}

export const rejects = (message: string) => ({ __e2e_reject__: message });

export const holds = { __e2e_hold__: true };

// Wait for the call first (`waitForCalls`).
export const release = (command: string, value: unknown) =>
  browser.execute(
    (id, c, v) => {
      if (!window.__e2e_once__(id)) return;
      (window as unknown as { __e2e_release__: Record<string, ((v: unknown) => void)[]> }).__e2e_release__[c].shift()!(v);
    },
    onceId(),
    command,
    value,
  );

export const callsOf = (command: string) =>
  browser.execute((c) => (window as unknown as { __e2e_calls__: Record<string, unknown[]> }).__e2e_calls__[c] ?? [], command);

export async function waitForCalls(command: string, times = 1) {
  await browser.waitUntil(async () => (await callsOf(command)).length >= times, { timeoutMsg: `${command} was not called ${times} time(s)` });
  return callsOf(command);
}

// `$$(selector).length` is typed as a promise; counting in the page is plain.
export const count = (selector: string) => browser.execute((s) => document.querySelectorAll(s).length, selector);

export const composerLayout = (prefix: string) =>
  browser.execute((p) => {
    const part = (name: string) => document.getElementById(`${p}-${name}`)!;
    const frame = document.querySelector(`#${p}-form > .composer`)!;
    const [input, model, send] = [part("input"), part("model"), part("send")];
    const box = (e: Element) => e.getBoundingClientRect();
    return {
      framed: [input, model, send].map((e) => e.closest(".composer") === frame),
      modelBelowInput: box(model).top >= box(input).bottom,
      sendRightOfModel: box(send).left >= box(model).right,
      sendInsideFrame: box(send).right <= box(frame).right && box(send).bottom <= box(frame).bottom,
      sendRadius: getComputedStyle(send).borderRadius,
      placeholder: input.getAttribute("placeholder"),
    };
  }, prefix);

// Hidden ones included: `getText` is empty for an element that is not displayed.
export const textsOf = (selector: string) =>
  browser.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent?.trim() ?? ""), selector);

export const waitForText = (selector: string, text: string) =>
  browser.waitUntil(async () => (await textsOf(selector)).some((t) => t.includes(text)), { timeoutMsg: `${selector} never showed "${text}"` });

// The failure cards at the bottom right (A-28, ts/error-card.ts): `CARD` matches the text of every card (the newest first: `$$(CARD)[0]`, as `$(CARD)` holds only while one card is drawn), and `CARDS` matches every card.
export const CARD = "#error-cards .error-card-text";
export const CARDS = "#error-cards .error-card";

// The cards that go on (`setNotice`) are drawn by the read of the screen, so a spec waits for them.
export const waitForCard = (text: string) => waitForText(CARD, text);

export const WARN_CARDS = `${CARDS}.warn-card`;

// A failure of a sync or a read is only here; a failure of something the user did is a card and a line here.
export const logged = async () => (await callsOf("log_write")) as { level: string; source: string; message: string }[];

export async function waitForLog(text: string) {
  await browser.waitUntil(async () => (await logged()).some((l) => l.message.includes(text)), { timeoutMsg: `the log never got "${text}"` });
  return (await logged()).find((l) => l.message.includes(text))!;
}

export const waitForCount = (selector: string, n: number) =>
  browser.waitUntil(async () => (await count(selector)) === n, { timeoutMsg: `expected ${n} of ${selector}` });

export async function openMail(fixtures: Record<string, unknown> = {}) {
  await boot(fixtures);
  await $("#nav-mail").click();
}

export async function expandFeat(screen: string) {
  await browser.execute((s) => {
    const sec = document.querySelector<HTMLElement>(`.feat-toggle[data-screen="${s}"]`);
    if (sec?.classList.contains("folded")) sec.querySelector<HTMLButtonElement>(".feat-fold")?.click();
  }, screen);
}

export async function openTodo(claude: unknown = claudeReady) {
  await boot({ inbox: inbox(), todoist_load: todoData(), slack_load: slackLoad, claude_status: claude });
  await $("#nav-todo").click();
  await expandFeat("todo");
  await waitForCount("#todo-list li.task", 1);
}

export const heightOf = (selector: string) => browser.execute((s) => document.querySelector(s)!.getBoundingClientRect().height, selector);

export const TOOLS = ["太字", "斜体", "取り消し線", "リンク", "番号付きリスト", "箇条書き", "引用", "コード", "コードブロック"];

// Keeps the text in the page, so a spec never touches the real clipboard. A reload undoes it.
export const stubClipboard = () =>
  browser.execute(() => {
    const w = window as unknown as { __e2e_copied__: string[] };
    w.__e2e_copied__ = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void w.__e2e_copied__.push(t) } });
  });

export const copiedTexts = () => browser.execute(() => (window as unknown as { __e2e_copied__: string[] }).__e2e_copied__);

export const pressUndo = () =>
  browser.execute((id) => {
    if (!window.__e2e_once__(id)) return;
    const mac = /Mac/.test(navigator.platform);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: mac, ctrlKey: !mac, bubbles: true }));
  }, onceId());

export const rowOf = (list: "unread-threads" | "read-threads", subject: string) =>
  $(`//ul[@id="${list}"]/li[contains(., "${subject}")]`);

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = isoDate(new Date());

export const account = "me@example.com";

export const thread = (id: string, subject: string, unread: boolean, owner = account): ThreadItem => ({
  id,
  account: owner,
  from: "Alice <alice@example.com>",
  fromName: "Alice",
  fromAddress: "alice@example.com",
  subject,
  snippet: `${subject} snippet`,
  dateMs: Date.now() - 60_000,
  unread,
});

export const inbox = (threads = [thread("t1", "First unread", true), thread("t2", "Second unread", true), thread("t3", "Already read", false)]): Inbox => ({
  accounts: [account],
  threads,
  needsLogin: [],
  failed: {},
  historyIds: { [account]: "100" },
});

export const icloudAccount = "me@icloud.com";

export const icloudInbox = (): Inbox => ({
  accounts: [],
  threads: [thread("i1", "First unread", true, icloudAccount), thread("i2", "Second unread", true, icloudAccount), thread("i3", "Already read", false, icloudAccount)],
  needsLogin: [],
  failed: {},
  historyIds: { [icloudAccount]: "1700:5" },
});

// Waits until the detail view holds its thread: before that it shows the row's subject and a note in the body's place.
export const threadLoaded = () =>
  browser.waitUntil(() => browser.execute(() => !document.getElementById("thread")!.hasAttribute("aria-busy")), { timeoutMsg: "the thread did not arrive" });

const alice = { label: "Alice", mailbox: "Alice <alice@example.com>" };

export const threadDetail = (subject: string, body: string, unread: boolean): ThreadDetail => ({
  subject,
  unread,
  messages: [
    {
      id: "m1",
      from: "Alice <alice@example.com>",
      fromName: "Alice",
      fromAddress: "alice@example.com",
      to: account,
      toLabel: `To 自分 <${account}>`,
      dateMs: Date.now() - 60_000,
      snippet: body,
      html: false,
      body,
      authenticated: false,
    },
  ],
  reply: {
    one: { to: [alice], cc: [] },
    all: { to: [alice, { label: "Bob", mailbox: "Bob <bob@example.com>" }], cc: [{ label: "Carol", mailbox: "carol@example.com" }] },
  },
});

export const meetUrl = "https://meet.google.com/abc-defg-hij";
export function weekOfToday(firstDay = 0): Week {
  const now = new Date();
  const day = (now.getDay() + 7 - firstDay) % 7;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day);
  const info = (summary: string, whenText: string, response: ResponseStatus = "unknown", detail: Partial<Info> = {}): Info => ({
    summary,
    eventId: "",
    calendarId: "",
    mine: true,
    editable: false,
    color: null,
    account,
    response,
    calendar: "Work",
    whenText,
    meetUrl: null,
    location: null,
    description: null,
    attendees: 0,
    accepted: 0,
    allDay: false,
    start: "",
    end: "",
    guests: [],
    ...detail,
  });
  const detail: Partial<Info> = {
    meetUrl,
    location: "Room B",
    description: "Review the plan.\nDocs: https://example.com/plan",
    attendees: 6,
    accepted: 4,
  };
  return {
    weekStart: isoDate(start),
    allDay: [{ day, ...info("Holiday", "11月3日（火）終日", "unknown", { calendar: "Holidays" }) }],
    timed: [
      { day, startMin: 600, endMin: 660, left: 0, width: 1000, layer: 0, ...info("Team sync", "11月2日（月）10:00 - 11:00", "accepted", detail) },
      { day, startMin: 720, endMin: 780, left: 0, width: 1000, layer: 0, ...info("Maybe lunch", "11月2日（月）12:00 - 13:00", "tentative") },
      { day, startMin: 840, endMin: 900, left: 0, width: 1000, layer: 0, ...info("Unanswered", "11月2日（月）14:00 - 15:00", "needsAction") },
    ],
    needsLogin: [],
    failed: {},
    calendarFailed: [],
  };
}

export const rfc = (date: string, time: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const offset = -new Date(y, m - 1, d, h, mi).getTimezoneOffset();
  const p = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return `${date}T${time}:00${offset < 0 ? "-" : "+"}${p(Math.floor(Math.abs(offset) / 60))}:${p(offset % 60)}`;
};

export const calendarChoices = (): CalendarChoices => ({
  accounts: [
    {
      account,
      calendars: [
        { id: "work", name: "Work", color: "#1e7b52", mine: true, shown: true },
        { id: "holidays", name: "Holidays", color: null, mine: false, shown: true },
      ],
    },
  ],
  needsLogin: [],
  failed: {},
});

export const ownedCalendars = (): CalendarChoices => ({
  accounts: [
    {
      account,
      calendars: [
        { id: "work", name: "Work", color: "#1e7b52", mine: true, shown: true },
        { id: account, name: "Me", color: null, mine: true, shown: true },
      ],
    },
  ],
  needsLogin: [],
  failed: {},
});

// Rust computes it in the app; a fixture only gives it a value that fits the task's due, and a spec reads it back from the task.
const fixtureDueAt = (day: number, time = "00:00") => {
  const [h, m] = time.split(":").map(Number);
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, h, m).getTime();
};

const dayFromToday = (n: number) => isoDate(new Date(fixtureDueAt(n)));

export const task = (id: string, content: string, projectId: string, bucket: "overdue" | "today" | "upcoming" | "none"): TaskItem => ({
  id,
  content,
  description: "",
  projectId,
  priority: 4,
  due: bucket === "none" ? null : { date: dayFromToday({ overdue: -1, today: 0, upcoming: 1 }[bucket]), time: null, string: bucket, recurring: false },
  bucket,
  dueAt: bucket === "none" ? null : fixtureDueAt({ overdue: -1, today: 0, upcoming: 1 }[bucket]),
  subtasks: [],
  subDone: 0,
  subTotal: 0,
  parent: null,
  url: `https://app.todoist.com/app/task/${id}`,
  labels: [],
  reminders: [],
});

export type { ReminderItem };

// Only the ID of the task goes; the screen has the task.
export const taskHit = (t: TaskItem, projectName: string, parts: Partial<Pick<TaskHit, "name" | "description" | "labels">> = {}): TaskHit => ({
  taskId: t.id,
  project: projectName,
  name: [],
  description: [],
  labels: t.labels.map(() => []),
  ...parts,
});

// The page's `Date` is replaced for `new Date()` and `Date.now()` only: the app is not told, so it notices the new time at its next count.
export const setClock = (at: string) =>
  browser.execute((time) => {
    const w = window as unknown as { __e2e_real_date__?: DateConstructor; __e2e_offset__: number; Date: DateConstructor };
    w.__e2e_real_date__ ??= w.Date;
    const Real = w.__e2e_real_date__;
    w.__e2e_offset__ = new Real(time).getTime() - Real.now();
    if (w.Date === Real)
      w.Date = new Proxy(Real, {
        construct: (target, args) => (args.length === 0 ? new target(Real.now() + w.__e2e_offset__) : new target(...(args as [number]))),
        get: (target, prop) => (prop === "now" ? () => Real.now() + w.__e2e_offset__ : Reflect.get(target, prop)),
      });
  }, at);

export const dueToday = (t: TaskItem, time: string | null): TaskItem => ({
  ...t,
  bucket: "today",
  due: { date: today, time, string: "today", recurring: false },
  dueAt: fixtureDueAt(0, time ?? "00:00"),
});

const under = (parent: TaskItem, t: TaskItem): TaskItem => {
  parent.subtasks.push({ id: t.id, content: t.content, done: false, due: t.due, description: t.description, labels: t.labels, commentCount: 0, subDone: t.subDone, subTotal: t.subTotal });
  parent.subTotal++;
  return { ...t, parent: { id: parent.id, content: parent.content } };
};

export const todoSettings = (over: Partial<TodoConnectionState> = {}): TodoConnectionState => ({
  provider: "todoist",
  todoistConnected: false,
  customConnected: false,
  customEndpoint: null,
  ...over,
});

export const todoData = (): Todo => {
  const trip = task("k2", "Plan trip", "p1", "none");
  const flights = under(trip, task("k3", "Book flights", "p1", "none"));
  const seat = under(flights, task("k4", "Pick seat", "p1", "none"));
  return {
    projects: [
      { id: "p0", name: "Inbox", color: "#808080", inbox: true, parentId: null, depth: 0 },
      { id: "p1", name: "Work", color: "#1e7b52", inbox: false, parentId: null, depth: 0 },
      { id: "p2", name: "Design", color: "#246fe0", inbox: false, parentId: "p1", depth: 1 },
      { id: "p3", name: "Sketch", color: "#eb8909", inbox: false, parentId: "p2", depth: 2 },
      { id: "p4", name: "Home", color: "#d1453b", inbox: false, parentId: null, depth: 0 },
    ],
    labels: [
      { name: "Errand", color: "#42A393" },
      { name: "Urgent", color: "#B8255F" },
    ],
    tasks: [task("k1", "Write report", "p1", "today"), trip, flights, seat],
  };
};

export const comment = (id: string, author: string, content: string, posted: Comment["posted"] = { date: "2000-01-02", time: "08:20" }, attachment: Comment["attachment"] = null): Comment => ({
  id,
  author,
  posted,
  content,
  attachment,
});

// The file goes into the hidden input and `change` follows: the panel itself is never opened.
// `size` makes the file report that size without holding that many bytes.
export const pickFile = (name: string, content: string, size?: number) =>
  browser.execute(
    (id, n, c, sz) => {
      if (!window.__e2e_once__(id)) return;
      const file = new File([c], n, { type: "text/plain" });
      if (sz !== undefined) Object.defineProperty(file, "size", { value: sz });
      const data = new DataTransfer();
      data.items.add(file);
      const input = document.getElementById("comment-file") as HTMLInputElement;
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    onceId(),
    name,
    content,
    size,
  );

export const workspace: Workspace = { teamId: "T1", team: "Example Team", user: "alice", url: "https://example-team.slack.com/" };
export const slackLoad: SlackLoad = { workspaces: [workspace] };
export const socketStatus = (state: SocketState, teamId = workspace.teamId): SocketStatus => ({ teamId, state });

export const emitEvent = (name: string, payload: unknown = null) =>
  browser.execute(
    (id, n, p) => {
      if (!window.__e2e_once__(id)) return;
      (window as unknown as { __TAURI__: { event: { emit(event: string, payload: unknown): Promise<void> } } }).__TAURI__.event.emit(n, p);
    },
    onceId(),
    name,
    payload,
  );

let screenAsks = 0;
export async function askScreen(op: "read" | "write" | "post", target: string, fields: Record<string, string> = {}) {
  const id = ++screenAsks;
  await emitEvent("screen-bridge-ask", { id, op, target, fields });
  let found: { id: number; answer: ScreenAnswer } | undefined;
  await browser.waitUntil(
    async () => {
      found = ((await callsOf("screen_bridge_answer")) as { id: number; answer: ScreenAnswer }[]).find((c) => c.id === id);
      return found !== undefined;
    },
    { timeoutMsg: `screen_bridge_answer was not called for the ask ${id}` },
  );
  return found!.answer;
}

export const slackMessageUrl = "https://example-team.slack.com/archives/C0123ABCD/p1700000000123456";

export const slackSummary: Summary = { content: "Reply to the vendor", description: "- Asked for a quote\n- Wants an answer by Friday", due: "2026-11-06", projectId: null, omitted: 0, targetCut: false, targetText: "Could you send us the quote for the new plan by Friday?" };

export const claudeSettings: ClaudeSettings = {
  slackSummary: { model: "sonnet", effort: "medium" },
  mailSummary: { model: "sonnet", effort: "medium" },
  orcaHandoff: { model: "sonnet", effort: "medium" },
};

export const logLine = (time: string, level: LogEntry["level"], source: string, message: string): LogEntry => ({ time, level, source, message });

export const todoPrompt: TodoPrompt = { body: "Default body", defaultBody: "Default body", fixed: "Fixed part\nToday is {today}.\n{projects}", fixedAfter: "Fixed tail", edited: false };

export const slackChannels: Channel[] = [{ id: "C0123ABCD", name: "general", private: false }];

// What `slack_check` answers; `missingScopes` null means Slack sent no scopes to judge by. `missingOptional` is the same for users:read, files:read, channels:write, groups:write, emoji:read and reactions:write.
export const checked = (missingScopes: string[] | null, missingOptional: string[] | null = []): Checked => ({ ...workspace, missingScopes, missingOptional });

// "Ago" counts from the second this module was loaded, read once: the same arguments give the same timestamp at every call, so a message made twice in a spec is one message (the timestamp is part of its key).
// `n` tells apart messages of the same minute.
const slackNow = Math.floor(Date.now() / 1000);
export const databaseProfile = (id: string, name: string, extra: Partial<DatabaseProfileView> = {}): DatabaseProfileView => ({
  id,
  name,
  username: "reader",
  script: "",
  dbHost: "db.example.com",
  dbPort: 3306,
  passwordSaved: false,
  ...extra,
});

export const jiraBoard = (id: number, name: string, type = "scrum"): JiraBoard => ({ id, name, type });
export const jiraSprint = (id: number, name: string, state = "active"): JiraSprint => ({ id, name, state, startDate: null, endDate: null });
export const jiraIssue = (key: string, summary: string, status: string, statusCategory = "new", extra: Partial<JiraIssue> = {}): JiraIssue => ({ key, summary, status, statusCategory, assignee: null, assigneeAccountId: null, ...extra });
export const jiraIssues = (issues: JiraIssue[], truncated = false): JiraIssues => ({ issues, truncated });
export const jiraProject = (id: string, key: string, name: string): JiraProject => ({ id, key, name });
export const jiraIssueType = (id: string, name: string): JiraIssueType => ({ id, name });
export const jiraDetail = (key: string, extra: Partial<JiraIssueDetail> = {}): JiraIssueDetail => ({ key, summary: `Summary of ${key}`, description: "", status: "To Do", statusCategory: "new", assignee: null, priority: null, sprint: null, labels: [], parent: null, comments: [], commentsTruncated: false, ...extra });

export const databaseTable = (name: string, extra: Partial<DatabaseTable> = {}): DatabaseTable => ({ name, engine: "InnoDB", rows: "1,200", size: "1.5 MB", ...extra });

export const databaseSchemaTable = (name: string, columns: [string, string][]): DatabaseSchemaTable => ({ name, columns: columns.map(([column, dataType]) => ({ name: column, dataType })) });
export const databaseSchema = (...tables: DatabaseSchemaTable[]): DatabaseSchema => ({ tables });

export const databaseCell = (text: string, kind: DatabaseCell["kind"] = "text"): DatabaseCell => ({ kind, text });
export const databaseNull = databaseCell("NULL", "null");

export const databaseRecords = (columns: string[], rows: DatabaseCell[][], extra: Partial<DatabaseRecords> = {}): DatabaseRecords => ({
  columns,
  rows,
  page: 0,
  hasMore: false,
  estimate: null,
  summary: rows.length === 0 ? "0 行" : `1–${rows.length} 行目`,
  lastPage: null,
  pages: "",
  tsv: "",
  key: [],
  edits: rows.map((row) => ({ canChange: false, cells: row.map(() => true) })),
  ...extra,
});

export const databaseColumn = (name: string, columnType: string, extra: Partial<DatabaseColumn> = {}): DatabaseColumn => ({ name, columnType, nullable: false, key: "", default: "", comment: "", ...extra });

export const databaseStructure = (columns: DatabaseColumn[], summary = `${columns.length} 列 / InnoDB / utf8mb4`, tsv = ""): DatabaseStructure => ({ columns, summary, tsv });

export const databaseSqlStatement = (columns: string[], rows: DatabaseCell[][], summary = `${rows.length} 行 / 3 ms`, tsv = "", label = `${rows.length} 行`): DatabaseSqlResult => ({ columns, rows, label, summary, tsv });

export const databaseSqlRun = (results: DatabaseSqlResult[], error: string | null = null): DatabaseSqlRun => ({ results, error });

export const databaseSqlResult = (columns: string[], rows: DatabaseCell[][], summary = `${rows.length} 行 / 3 ms`, tsv = "", label = `${rows.length} 行`): DatabaseSqlRun => databaseSqlRun([databaseSqlStatement(columns, rows, summary, tsv, label)]);

export const slackTs = (minutes: number, n = 0) => `${slackNow - minutes * 60}.${String(100 + n).padStart(6, "0")}`;

export const permalinkOf = (ts: string) => `${workspace.url}archives/C0123ABCD/p${ts.replace(".", "")}`;

export const timelineMessage = (ts: string, name: string, channelName: string, text: string, extra: Partial<TimelineMessage> = {}): TimelineMessage => ({
  teamId: workspace.teamId,
  team: workspace.team,
  workspaceUrl: workspace.url,
  channel: "C0123ABCD",
  channelName,
  ts,
  threadTs: null,
  user: "U1",
  name,
  iconUrl: null,
  text,
  rich: plain(text),
  blocks: [],
  showText: true,
  attachments: [],
  replyCount: 0,
  repliers: [],
  latestReply: null,
  permalink: permalinkOf(ts),
  slackLink: null,
  hasFiles: false,
  unread: false,
  watch: null,
  unreadReplies: null,
  reactions: [],
  threadReply: null,
  ...extra,
});

export const timelineReply = (ts: string, name: string, text: string, extra: Partial<TimelineReply> = {}): TimelineReply => ({ ts, name, iconUrl: null, text, rich: plain(text), blocks: [], showText: true, attachments: [], slackLink: null, hasFiles: false, ...extra });

export const unreadRepliesOf = (replies: TimelineReply[], extra: Partial<UnreadReplies> = {}): UnreadReplies => ({ count: replies.length, uncounted: false, share: replies.length, latestTs: replies[replies.length - 1]?.ts ?? "", replies, ...extra });

export const watchedMessage = (ts: string, name: string, channelName: string, text: string, newReplies = 0, extra: Partial<TimelineMessage> = {}): TimelineMessage => {
  const message = timelineMessage(ts, name, channelName, text, extra);
  return { ...message, watch: extra.watch ?? { newReplies, uncounted: false, status: "ok", unreadTo: message.unread ? message.ts : null } };
};

export const unreadChannelsOf = (messages: TimelineMessage[]): UnreadChannel[] => {
  const channels: UnreadChannel[] = [];
  for (const m of messages) {
    if (!m.unread && !m.unreadReplies) continue;
    let c = channels.find((x) => x.teamId === m.teamId && x.channel === m.channel);
    if (!c) {
      c = { teamId: m.teamId, channel: m.channel, messages: 0, to: null, threads: [] };
      channels.push(c);
    }
    if (m.unread) {
      c.messages += 1;
      if (c.to === null || Number(m.ts) > Number(c.to)) c.to = m.ts;
    }
    if (m.unreadReplies) c.threads.push({ ts: m.ts, latestTs: m.unreadReplies.latestTs });
  }
  return channels;
};

export const timeline = (messages: TimelineMessage[], extra: Partial<Timeline> = {}): Timeline => ({
  messages,
  watched: [],
  failed: [],
  missing: [],
  refreshSecs: 120,
  pendingChannels: 0,
  unreadTotal: messages.filter((m) => m.unread).length + messages.reduce((n, m) => n + (m.unreadReplies?.share ?? 0), 0),
  unreadChannels: unreadChannelsOf(messages),
  side: [],
  ...extra,
});

export const sideChannel = (channel: string, name: string, extra: Partial<SideChannel> = {}): SideChannel => ({ id: channel, name, private: false, unread: 0, ...extra });
// A workspace of the side menu with its channels in the order given (Rust sorts them by name).
export const sideWorkspace = (channels: SideChannel[], extra: Partial<SideWorkspace> = {}): SideWorkspace => ({ teamId: workspace.teamId, team: workspace.team, channels, ...extra });

export const hiddenChannel = (channel: string, name: string, extra: Partial<HiddenChannel> = {}): HiddenChannel => ({ teamId: workspace.teamId, team: workspace.team, channel, name, ...extra });

export const span = (text: string, style = ""): Span => ({ text, bold: style.includes("b"), italic: style.includes("i"), strike: style.includes("s"), code: style.includes("c"), link: null });
// Rust labels it "メッセージ" when the message unfurls that message.
export const linkSpan = (text: string, url: string): Span => ({ ...span(text), link: url });
export const para = (...spans: Span[]): RichBlock => ({ type: "paragraph", spans });
export const quote = (...spans: Span[]): RichBlock => ({ type: "quote", spans });
export const plain = (text: string): RichBlock[] => [para(span(text))];

export const threadMessage = (ts: string, name: string, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ ts, user: "U1", name, iconUrl: null, text, rich: plain(text), files: [], blocks: [], showText: true, attachments: [], slackLink: null, sentry: null, imageUrls: [], reactions: [], ...extra });

export const reaction = (name: string, emoji: string, count: number, image: string | null = null, mine = false): Reaction => ({ name, emoji, count, image, mine });

export const emojiCatalog = (standard: [string, string][], custom: [string, string][] = []): EmojiCatalog => ({
  standard: standard.map(([name, emoji]) => ({ name, emoji })),
  custom: custom.map(([name, image]) => ({ name, image })),
});

export const attachment = (extra: Partial<ThreadAttachment> = {}): ThreadAttachment => ({
  color: null, pretext: null, authorName: null, title: null, titleLink: null, text: null, textShort: null, fields: [], footer: null, actions: [], blocks: [], image: null, thumb: null, fallback: null, ...extra,
});

export const slackFile = (id: string, name: string, extra: Partial<ThreadFile> = {}): ThreadFile => ({ id, name, mimetype: "image/png", thumbUrl: null, permalink: `https://example-team.slack.com/files/U1/${id}/${name}`, ...extra });
export const thumbUrlOf = (id: string) => `https://files.slack.com/files-tmb/T1-${id}/thumb_360.png`;

export const slackThread = (messages: ThreadMessage[]): SlackThread => ({ teamId: workspace.teamId, channel: "C0123ABCD", ts: messages[0].ts, messages, truncated: false });


export const pngUri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export const claudeReady: Claude = { state: "ready", email: "claude@example.com", plan: "Max", version: "2.0.0", method: "subscription" };
export const claudeLoggedOut: Claude = { state: "loggedOut", version: "2.0.0" };
export const claudeMissing: Claude = { state: "missing" };
export const claudeKeyReady: Claude = { state: "ready", email: "", plan: "", version: "2.0.0", method: "apiKey" };

export const connection = (
  method: ClaudeConnection["method"],
  subscription: Claude,
  apiKey: ClaudeConnection["apiKey"],
  claude: Claude = method === "apiKey" ? claudeKeyReady : subscription,
): ClaudeConnection => ({ method, subscription, apiKey, claude });

const GROUP_STATUS: Record<OrcaRow["group"], OrcaStatus> = { waiting: "question", working: "working", done: "done" };
export const orcaRow = (repo: string, branch: string, line: string, extra: Partial<OrcaRow> & { minutes?: number } = {}): OrcaRow => {
  const { minutes = 2, ...rest } = extra;
  const group = rest.group ?? "working";
  return { agent: "claude", group, repo, branch, line, latest: null, promptLine: null, answerLine: null, subagents: 0, atMs: Date.now() - minutes * 60_000 - 5_000, handle: `term_${repo}`, paneKey: `tab_${repo}:leaf_1`, path: `/work/${repo}`, status: GROUP_STATUS[group], projectKey: `proj_${repo}`, ...rest };
};

export const orcaWorktree = (repo: string, branch: string, extra: Partial<OrcaWorktree> = {}): OrcaWorktree => ({ path: `/work/${repo}`, repo, branch, gitBranch: branch, projectKey: `proj_${repo}`, isMain: extra.path === undefined, status: "idle", archived: false, ...extra });

export const orcaTerminal = (repo: string, title: string, extra: Partial<OrcaTerminal> = {}): OrcaTerminal => ({ handle: `term_${repo}_${title}`, title, branch: "main", projectKey: `proj_${repo}`, path: `/work/${repo}`, ended: false, ...extra });

const STATUS_ORDER: OrcaStatus[] = ["question", "failed", "working", "monitoring", "interrupted", "done", "idle"];

function projectsOf(rows: OrcaRow[], worktrees: OrcaWorktree[], terminals: OrcaTerminal[]): OrcaProject[] {
  const keys = [...new Set([...rows.map((r) => r.projectKey), ...worktrees.map((w) => w.projectKey), ...terminals.map((t) => t.projectKey)])];
  return keys.map((key) => {
    const mine = rows.filter((r) => r.projectKey === key);
    const mineTerminals = terminals.filter((t) => t.projectKey === key);
    const statuses: OrcaStatus[] = [...mine.map((r) => r.status), ...mineTerminals.map((): OrcaStatus => "done"), "idle"];
    return { key, name: key.replace(/^proj_/, ""), status: statuses.sort((a, b) => STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b))[0], sessions: mine.length + mineTerminals.length, atMs: 0 };
  });
}

export const formationConsent = (environment: string, version = "1.2.3"): FormationConsent => ({ environment, version, mail: false });

export const orcaOverview = (rows: OrcaRow[], worktrees: OrcaWorktree[] = [], extra: Partial<OrcaOverview> = {}): OrcaOverview => ({
  state: "ready",
  message: "",
  target: null,
  environments: [],
  rows,
  worktrees,
  projects: projectsOf(rows, worktrees, extra.terminals ?? []),
  terminals: [],
  known: true,
  ...extra,
});

export const streamList = (rows: OrcaRow[], worktrees: OrcaWorktree[] = [], terminals: OrcaTerminal[] = []): OrcaStreamEvent => ({
  kind: "list",
  rows,
  worktrees,
  projects: projectsOf(rows, worktrees, terminals),
  terminals,
});

export const terminalTheme = (name: string, background: string, foreground: string, red: string): TerminalTheme => ({
  name,
  colors: {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: "#445566",
    selectionForeground: foreground,
    palette: Array.from({ length: 16 }, (_, index) => ({ index, color: index === 1 ? red : "#808080" })),
  },
});

export const terminalThemes = (selection: Partial<ThemeSelection> = {}): TerminalThemes => ({
  themes: [
    terminalTheme("Ghostty Default Style Dark", "#10203a", "#e0e0e0", "#cc0000"),
    terminalTheme("Builtin Tango Light", "#fafafa", "#202020", "#aa0000"),
    terminalTheme("Dracula", "#282a36", "#f8f8f2", "#ff5555"),
    terminalTheme("One Light", "#fdf6e3", "#657b83", "#dc322f"),
  ],
  selection: { light: "Builtin Tango Light", dark: "Ghostty Default Style Dark", appearance: "system", ...selection },
});

// Value, then `change`, as the user does: the real WebView's select popup is not driven.
export const chooseTheme = (slot: "light" | "dark", name: string) =>
  browser.execute(
    (id, s, n) => {
      if (!window.__e2e_once__(id)) return;
      const select = document.getElementById(`terminal-theme-${s}`) as HTMLSelectElement;
      select.value = n;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    },
    onceId(),
    slot,
    name,
  );

export const fontSettings = (parts: Partial<FontSettings> = {}): FontSettings => ({
  app: { family: null, size: 14 },
  mail: { family: null, size: 14 },
  calendar: { family: null, size: 14 },
  todoList: { family: null, size: 14 },
  todoWork: { family: null, size: 14 },
  slack: { family: null, size: 14 },
  orcaList: { family: null, size: 14 },
  orcaPane: { family: null, size: 14 },
  orcaWork: { family: null, size: 13 },
  editor: { family: null, size: 12.5 },
  mono: { family: null, size: 14 },
  ...parts,
});

// Value, then `change`, as the user does: the real WebView's select popup is not driven.
export const chooseOption = (id: string, value: string) =>
  browser.execute(
    (once, i, v) => {
      if (!window.__e2e_once__(once)) return;
      const select = document.getElementById(i) as HTMLSelectElement;
      select.value = v;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    },
    onceId(),
    id,
    value,
  );

export const chooseAppearance = (appearance: "system" | "light" | "dark") =>
  browser.execute(
    (id, a) => {
      if (!window.__e2e_once__(id)) return;
      const select = document.getElementById("terminal-theme-appearance") as HTMLSelectElement;
      select.value = a;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    },
    onceId(),
    appearance,
  );

export const setDark = (dark: boolean) =>
  browser.execute(
    (id, d) => {
      if (!window.__e2e_once__(id)) return;
      window.__e2e_set_dark__(d);
    },
    onceId(),
    dark,
  );

const deliver = (command: string, event: unknown, nth: number) =>
  browser.execute(
    (id, c, e, n) => {
      if (!window.__e2e_once__(id)) return;
      const calls = (window as unknown as { __e2e_calls__: Record<string, { channel: { onmessage: (event: unknown) => void } }[]> }).__e2e_calls__[c];
      calls.at(n)!.channel.onmessage(e);
    },
    onceId(),
    command,
    event,
    nth,
  );

export const sendStream = (event: OrcaStreamEvent, nth = -1) => deliver("orca_stream_open", event, nth);
export const sendTerm = (event: OrcaTermEvent, nth = -1) => deliver("orca_stream_terminal", event, nth);
export const sendPopout = (action: PopoutAction, nth = -1) => deliver("orca_popout_main", action, nth);
export const sendPopoutTab = (tab: PopoutTab, nth = -1) => deliver("orca_popout_attach", { kind: "tab", tab } satisfies PopoutPage, nth);
export const sendPopoutTodoRead = (nth = -1) => deliver("orca_popout_attach", { kind: "todoRead" } satisfies PopoutPage, nth);
export const sendPopoutClose = (nth = -1) => deliver("orca_popout_attach", { kind: "close" } satisfies PopoutPage, nth);
export const popoutTab = (tab: string, handle: string, title: string, extra: Partial<PopoutTab> = {}): PopoutTab => ({
  tab,
  project: "proj_example-app",
  title,
  status: "done",
  label: "起動中",
  environment: null,
  files: { path: "/work/example-app", label: "example-app ・ feat/a", branch: "feat/a" },
  content: { kind: "terminal", handle, path: "/work/example-app", stream: false, ended: false },
  ...extra,
});

export const sendFiles = (event: OrcaFilesEvent, nth = -1) => deliver("orca_stream_files", event, nth);
export const sendClaudeCode = (event: ClaudeCodeEvent, nth = -1) => deliver("claude_code_start", event, nth);

export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// `bytes` makes a file of that many zero bytes in the page, for a file too large to give as base64.
export type GivenFile = { name: string; type: string; base64: string; bytes?: number };
export const image = (name = "shot.png"): GivenFile => ({ name, type: "image/png", base64: PNG });
export const note: GivenFile = { name: "notes.txt", type: "text/plain", base64: btoa("hello") };
export const huge: GivenFile = { name: "big.bin", type: "application/octet-stream", base64: "", bytes: 20 * 1024 * 1024 + 1 };

// The event objects hold plain stand-ins for the clipboard and the transfer, which WKWebView builds only from a real gesture.
export const fire = (kind: "paste" | "dragover" | "drop", selector: string, files: GivenFile[]) =>
  browser.execute(
    (k, sel, given) => {
      const list = given.map((g) => new File([g.bytes === undefined ? Uint8Array.from(atob(g.base64), (c) => c.charCodeAt(0)) : new Uint8Array(g.bytes)], g.name, { type: g.type }));
      const event = new Event(k, { bubbles: true, cancelable: true });
      const transfer = { files: list, types: list.length ? ["Files"] : ["text/plain"], dropEffect: "none", getData: () => "" };
      Object.defineProperty(event, k === "paste" ? "clipboardData" : "dataTransfer", { value: transfer });
      const target = sel === "document" ? document.body : document.querySelector(sel)!;
      return !target.dispatchEvent(event);
    },
    kind,
    selector,
    files,
  );

export const handoffSummary = (points: string[]): HandoffSummary => ({ points });
