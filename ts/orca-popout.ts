// The tabs of the Orca screen that are shown in a window of their own (A-46; Rust: `orca_popout.rs`, the page of the window: `ts/popout.ts`).
// A tab in a window is away from its pane: `orca_panes` keeps its place in the saved layout and leaves it out of the answer, so it is drawn nowhere on this screen, and its terminal is stopped here before the window shows it.
// The windows are held here by the id of their tab, as they were last given to Rust. What the owner does in a window (the red button closes the tab as the × of its pane does, the button at the right end puts it back) comes by the channel of `orca_popout_main`,
// and this module carries it out through the screen (`PopoutHost`) and then ends the window. A window whose tab left the list ends with it, and what the list says of a tab (its name, its status, where its terminal comes from) is given to its window at each draw.
// A window that is open when the page is loaded again (the screen holds nothing of it) is taken back from Rust, and so is a window that Rust made again when the app started (#1895: the first `orca_popout_main` of a run makes the windows of the last run).
// A diff, a definition and a database tab (A-24, A-34, A-43) stay in the memory of the screen, away from their pane: the window reads them again from the conditions it was given (`orca_popout_open`), and what it changes after that (the page of the records, the text of the SQL) is not taken back by a restore.
// A file in a window (A-18, A-29) is held by the page of its window, not here: it is saved and closed there before the tab leaves its pane, so this module keeps only its entry; the tab stays in the layout (it is away whether the list holds it or not), and coming back opens the file again in its pane with the id it had.
// What the editor of a file window opens next (the definition of a name, A-34) comes from the window by the same channel, and the screen shows it in its own pane.
// The tab of a task of the Todo screen (T-11) is held here the same way, by its id `todo:{id}`, with a second owner: the Todo screen (`TodoPopoutHost`). The Orca screen never sees it (`syncPopouts` leaves it out), and the Todo screen sees only its own.
// A task's tab of the Orca work pane (A-49) can be put in the same window; the window then goes back to where it came from (`home`): the button at the right end opens the tab in the work pane again, in the Todo screen's own windows the strip of the Todo screen.
import type { OrcaDeleteEntry } from "./bindings/OrcaDeleteEntry";
import type { OrcaStarted } from "./bindings/OrcaStarted";
import type { PopoutAction } from "./bindings/PopoutAction";
import type { PopoutTab } from "./bindings/PopoutTab";
import { invoke } from "./ipc.js";
import type { DefinitionOpen, DefinitionQuery } from "./orca-definition.js";
import type { DiffCommit } from "./orca-diff.js";
import { reserveId } from "./orca-editor.js";

// What the screen does for the windows: draws itself again, closes a tab as its pane's × does (and says whether it was closed), opens a file again in its pane (the window of a file was put back), shows the definition that the editor of a window asked for,
// opens a place that the definition tab of a window asked for, drops a connection that the database tab of a window found lost, handles actions from the window's right pane (open file / diff, branch switch, worktree pick, file delete / move), and shows a failure.
export interface PopoutHost {
  changed: () => void;
  close: (project: string, tab: string) => Promise<boolean>;
  reopen: (entry: PopoutTab) => void;
  returnGroup?: (entry: PopoutTab, select: boolean) => void;
  definition: (query: DefinitionQuery) => void;
  place: (place: DefinitionOpen) => void;
  lost: (connection: string, error: string) => void;
  openFile: (entry: PopoutTab, path: string, relative: string) => void;
  openDiff: (entry: PopoutTab, path: string, relative: string, commit: DiffCommit | null) => void;
  branchSwitched: (entry: PopoutTab, path: string, branch: string) => void;
  worktreePicked: (entry: PopoutTab, path: string, name: string, gitBranch: string) => void;
  filesDeleted: (entry: PopoutTab, path: string, deleted: OrcaDeleteEntry[]) => void;
  fileMoved: (entry: PopoutTab, path: string, from: string, to: string) => void;
  openDatabaseTable: (entry: PopoutTab, connection: string, name: string, database: string, table: string) => void;
  openDatabaseQuery: (entry: PopoutTab, connection: string, name: string, database: string) => void;
  databaseGone: (connection: string) => void;
  openJira: (entry: PopoutTab, key: string, boardId: number) => void;
  openJiraNew: (entry: PopoutTab, boardId: number, sprintId: number | null) => void;
  openTodo: (entry: PopoutTab, id: string) => void;
  lspChanged: (place: { target: string | null; project: string }) => void;
  lspStarted: (launched: OrcaStarted, target: string | null) => void;
  failed: (e: unknown) => void;
}

// What the Todo screen does for its windows (T-11): puts the tab of a task back in its strip, selected (the window's button at the right end, and a window that could not be made), drops what belongs to a tab that was closed (the red button), and shows a failure.
export interface TodoPopoutHost {
  restore: (id: string) => void;
  closed: (id: string) => void;
  failed: (e: unknown) => void;
}

// What the Mail screen does for its windows (M-15): puts the tab of a thread back in its strip, selected, drops what belongs to a closed tab, and shows a failure.
export interface MailPopoutHost {
  restore: (account: string, id: string, title: string) => void;
  closed: (account: string, id: string) => void;
  failed: (e: unknown) => void;
}

const windows = new Map<string, PopoutTab>();
// The answer of the first `orca_popout_main` (the windows Rust made again at the start, #1895) is not here yet while `answering`. Until it comes the screen holds none of them, so what it would do to them waits: the layout is not asked for (`popoutsAnswered`, else a restored window would be left out of the saved layout's `away`),
// and the end of a mail window is kept in `afterAnswer` and done when the windows are taken (else the window of an account that was removed in between stays).
let answered: Promise<void> = Promise.resolve();
let answering = false;
const afterAnswer: (() => void)[] = [];
let host: PopoutHost = {
  changed: () => {},
  close: async () => false,
  reopen: () => {},
  definition: () => {},
  place: () => {},
  lost: () => {},
  openFile: () => {},
  openDiff: () => {},
  branchSwitched: () => {},
  worktreePicked: () => {},
  filesDeleted: () => {},
  fileMoved: () => {},
  openDatabaseTable: () => {},
  openDatabaseQuery: () => {},
  databaseGone: () => {},
  openJira: () => {},
  openJiraNew: () => {},
  openTodo: () => {},
  lspChanged: () => {},
  lspStarted: () => {},
  failed: () => {},
};

// Resolves when the windows that Rust holds were taken (also when the call failed), at once when the screen asks for none.
export const popoutsAnswered = () => answered;

// Whether the tab `tab` is in a window.
export const isAway = (tab: string) => windows.has(tab);

// Whether the group tab `groupId` is currently open in a popout window.
export const isGroupAway = (groupId: string) => windows.get(groupId)?.content.kind === "group";

// The ids of all group tabs currently open in popout windows.
export const awayGroupIds = () => [...windows.values()].filter((w) => w.content.kind === "group").map((w) => w.tab);

// The group popout id holding `(environment, projectKey)`, or null if none.
export const awayGroupForProject = (environment: string | null, projectKey: string): string | null => {
  for (const w of windows.values()) {
    if (w.content.kind !== "group") continue;
    if (w.content.projects.some((p) => p.environment === environment && p.projectKey === projectKey)) return w.tab;
  }
  return null;
};

// The ids of the tabs of the project `project` that are in a window: a terminal while `live` (the tabs the list holds) has it, a file always (the window holds it).
let todoHost: TodoPopoutHost = { restore: () => {}, closed: () => {}, failed: () => {} };
let mailHost: MailPopoutHost = { restore: () => {}, closed: () => {}, failed: () => {} };
// The windows of tasks that came from the work pane of the Orca screen, by the id of the window, and what puts such a tab back there.
const workHomes = new Set<string>();
let workRestore: (id: string) => void = () => {};

export const awayIn = (project: string, live: string[]) => [...windows.values()].filter((w) => w.project === project && (w.content.kind === "file" || live.includes(w.tab))).map((w) => w.tab);

// The id of the tab that holds the file `relative` of the worktree at `path` in a window (`outside`: the file that a definition named outside the worktree), none when no window holds it: the file is not opened a second time.
export const awayFile = (target: string | null, project: string, path: string, relative: string, outside: boolean) =>
  [...windows.values()].find((w) => w.project === project && w.environment === target && w.content.kind === "file" && w.content.path === path && w.content.relative === relative && (w.content.server !== null) === outside)?.tab;

// Whether a window holds a file of the worktree at `path` of `target`: its language server is still wanted (A-34).
export const awayFileIn = (target: string | null, path: string) => [...windows.values()].some((w) => w.environment === target && w.content.kind === "file" && w.content.path === path);

// Puts the tab in a window: it leaves its pane at once (the draw stops its terminal here), and comes back when the window could not be made. The tab of a task has left the strip of the Todo screen (or, with `fromWork`, the work pane of the Orca screen) before it is given, and the tab of a mail thread has left the strip of the Mail screen.
export async function popOut(tab: PopoutTab, fromWork = false) {
  if (windows.has(tab.tab)) return;
  windows.set(tab.tab, tab);
  if (fromWork) workHomes.add(tab.tab);
  const task = tab.content.kind === "todo" ? tab.content.id : null;
  const mail = tab.content.kind === "mail" ? tab.content : null;
  if (task === null && mail === null) host.changed();
  try {
    await invoke("orca_popout_open", { tab });
  } catch (e) {
    if (windows.get(tab.tab) === tab) {
      windows.delete(tab.tab);
      if (task !== null) {
        const home = workHomes.delete(tab.tab) ? workRestore : todoHost.restore;
        home(task);
      } else if (mail !== null) {
        mailHost.restore(mail.account, mail.id, tab.title);
      } else if (tab.content.kind === "group") {
        host.returnGroup?.(tab, true);
        host.changed();
      } else {
        // A file left the editor of this page to be saved and opened in the window: it is opened here again.
        host.reopen(tab);
        host.changed();
      }
    }
    (mail !== null ? mailHost : task !== null ? todoHost : host).failed(e);
  }
}

// Brings the window of the tab `tab` to the front; false when it has none.
export function focusPopout(tab: string) {
  const entry = windows.get(tab);
  if (!entry) return false;
  const fail = entry.content.kind === "mail" ? mailHost.failed : entry.content.kind === "todo" ? todoHost.failed : host.failed;
  invoke("orca_popout_focus", { tab }).catch(fail);
  return true;
}

// Updates a popped-out file tab's reply terminal, reloads its preview and focuses its window; false when no window holds it (A-45, A-46).
export function reloadPopoutPreview(tab: string, replyTerminal: string | null) {
  const entry = windows.get(tab);
  if (entry?.content.kind !== "file") return false;
  windows.set(tab, { ...entry, content: { ...entry.content, replyTerminal } });
  invoke("orca_popout_reload_preview", { tab, replyTerminal }).catch(host.failed);
  invoke("orca_popout_focus", { tab }).catch(host.failed);
  return true;
}

// Carries out what the owner did in a window. A close that did not close the tab keeps the window; the tab that is not held any more only has its window ended.
// The page of a file window closed the file before it asked for the close or the restore, so only the restore has something to do for it: the file opens again in its pane. A diff, a definition and a database tab are kept by the screen, so the restore only shows them again.
async function act(action: PopoutAction) {
  const entry = windows.get(action.tab);
  // The window of a task (T-11): the red button closes its tab, which is in no strip, so only the window ends; the button at the right end puts the tab back in the strip of the Todo screen.
  if (entry?.content.kind === "todo") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    const { id } = entry.content;
    windows.delete(action.tab);
    const home = workHomes.delete(action.tab) ? workRestore : todoHost.restore;
    await invoke("orca_popout_end", { tab: action.tab }).catch(todoHost.failed);
    if (action.kind === "restore") home(id);
    else todoHost.closed(id);
    return;
  }
  // The window of a mail thread (M-15): the red button closes its tab, and the button at the right end puts the tab back in the strip of the Mail screen.
  if (entry?.content.kind === "mail") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    const { account, id } = entry.content;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(mailHost.failed);
    if (action.kind === "restore") mailHost.restore(account, id, entry.title);
    else mailHost.closed(account, id);
    return;
  }
  // The window of a group tab (A-46, A-57, A-58): closing or restoring ends the window and returns the group tab to the main window (selecting it on restore).
  if (entry?.content.kind === "group") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(host.failed);
    host.returnGroup?.(entry, action.kind === "restore");
    host.changed();
    return;
  }
  if (action.kind === "definition") {
    if (entry !== undefined) host.definition({ ...action.query, tab: action.tab });
    return;
  }
  // The definition tab of a window opens a place in a pane of the screen, whose question is the tab's (the window's tab is in no pane, so the place opens beside the first pane that is not the definition's).
  if (action.kind === "place") {
    if (entry !== undefined) host.place({ definition: action.tab, query: { ...action.query, tab: action.tab }, path: action.path, outside: action.outside, line: action.line, character: action.character });
    return;
  }
  if (action.kind === "lost") {
    if (entry !== undefined) host.lost(action.connection, action.error);
    return;
  }
  if (action.kind === "openFile") {
    if (entry !== undefined) host.openFile(entry, action.path, action.relative);
    return;
  }
  if (action.kind === "openDiff") {
    if (entry !== undefined) host.openDiff(entry, action.path, action.relative, action.commit);
    return;
  }
  if (action.kind === "branchSwitched") {
    if (entry !== undefined) host.branchSwitched(entry, action.path, action.branch);
    return;
  }
  if (action.kind === "worktreePicked") {
    if (entry !== undefined) host.worktreePicked(entry, action.path, action.name, action.gitBranch);
    return;
  }
  if (action.kind === "filesDeleted") {
    if (entry !== undefined) host.filesDeleted(entry, action.path, action.deleted);
    return;
  }
  if (action.kind === "fileMoved") {
    if (entry !== undefined) {
      movePopoutFiles(entry.environment, entry.project, action.path, action.from, action.to);
      host.fileMoved(entry, action.path, action.from, action.to);
    }
    return;
  }
  if (action.kind === "openDatabaseTable") {
    if (entry !== undefined) host.openDatabaseTable(entry, action.connection, action.name, action.database, action.table);
    return;
  }
  if (action.kind === "openDatabaseQuery") {
    if (entry !== undefined) host.openDatabaseQuery(entry, action.connection, action.name, action.database);
    return;
  }
  if (action.kind === "databaseGone") {
    if (entry !== undefined) host.databaseGone(action.connection);
    return;
  }
  if (action.kind === "openJira") {
    if (entry !== undefined) host.openJira(entry, action.key, action.boardId);
    return;
  }
  if (action.kind === "openJiraNew") {
    if (entry !== undefined) host.openJiraNew(entry, action.boardId, action.sprintId);
    return;
  }
  if (action.kind === "openTodo") {
    if (entry !== undefined) host.openTodo(entry, action.id);
    return;
  }
  if (action.kind === "lspChanged") {
    if (entry !== undefined) host.lspChanged({ target: action.target, project: action.project });
    return;
  }
  if (action.kind === "lspStarted") {
    if (entry !== undefined) host.lspStarted(action.launched, action.target);
    return;
  }
  if (entry !== undefined && action.kind === "close" && entry.content.kind !== "file" && !(await host.close(entry.project, entry.tab))) return;
  // A tab that the close removed from the screen has ended its window already (the draw that followed it).
  if (windows.delete(action.tab) || entry === undefined) await invoke("orca_popout_end", { tab: action.tab }).catch(host.failed);
  if (entry !== undefined && action.kind === "restore") host.reopen(entry);
  host.changed();
}

// Whether two values of JSON are equal, compared in place: a definition tab holds the text of its file (up to 1 MiB), which is no string to make at each draw.
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((k) => same(x[k], y[k]));
};

// Gives each window what the list says of its tab now: `look` answers the tab as it is (its id may have changed, a plain terminal where Claude starts), null when the list no longer has it (its window ends), and undefined when the list cannot say (it is not read, or not on the screen).
export const syncPopouts = (look: (entry: PopoutTab) => PopoutTab | null | undefined) => sync(false, look);

// The same for the windows of the tasks (T-11), which the Todo screen gives as it has the data: a task that is gone (completed, deleted, its project archived) ends its window, and a new name is given to it.
export const syncTodoPopouts = (look: (entry: PopoutTab) => PopoutTab | null | undefined) => sync(true, look);

// Whether a task has a window now (T-11): the Todo screen then keeps reading the tasks while it is hidden or another screen is shown, for the windows.
export const hasTodoPopouts = () => [...windows.values()].some((entry) => entry.content.kind === "todo");

// Updates any open file popout windows whose path is `from` or under folder `from` after a move to `to`, keeping `windows` and Rust's `slot.tab` in sync so later `orca_popout_update`, `restore` and `awayFile` use the new path.
export function movePopoutFiles(environment: string | null, project: string, path: string, from: string, to: string) {
  for (const [id, w] of windows) {
    if (w.environment !== environment || w.project !== project || w.content.kind !== "file" || w.content.server !== null || w.content.path !== path) continue;
    if (w.content.relative !== from && !w.content.relative.startsWith(`${from}/`)) continue;
    const relative = to + w.content.relative.slice(from.length);
    const title = relative.split("/").pop() || relative;
    const next: PopoutTab = { ...w, title, content: { ...w.content, relative } };
    windows.set(id, next);
    invoke("orca_popout_update", { was: id, tab: next }).catch(host.failed);
  }
}

// Tells the windows (a task window for T-11, or an Orca tab window whose right pane may show Todo for A-49) that the screen has read the tasks, by one call that sends no tab and is made only when a window that can show Todo exists: a page that shows Todo reads what the read kept (`todoist_cached`) and asks Todoist nothing, so the calls to Todoist stay one a period whatever the number of windows.
export function noticeTodoPopouts() {
  if ([...windows.values()].every((entry) => entry.content.kind === "mail")) return;
  invoke("orca_popout_todo_read").catch(todoHost.failed);
}

// Closes the popout window of a mail thread (when trashed or archived on the main screen, M-15).
export function endMailPopout(account: string, id: string) {
  if (answering) {
    afterAnswer.push(() => endMailPopout(account, id));
    return;
  }
  const tab = `mail:${account}/${id}`;
  if (!windows.delete(tab)) return;
  invoke("orca_popout_end", { tab }).catch(mailHost.failed);
}

// Closes every mail popout window belonging to `account` (when the account is unlinked or needs login, M-15).
export function endAccountMailPopouts(account: string) {
  if (answering) {
    afterAnswer.push(() => endAccountMailPopouts(account));
    return;
  }
  for (const [tab, entry] of [...windows]) {
    if (entry.content.kind !== "mail" || entry.content.account !== account) continue;
    windows.delete(tab);
    invoke("orca_popout_end", { tab }).catch(mailHost.failed);
  }
}

function sync(todo: boolean, look: (entry: PopoutTab) => PopoutTab | null | undefined) {
  for (const [id, entry] of [...windows]) {
    if (entry.content.kind === "mail") continue;
    if ((entry.content.kind === "todo") !== todo) continue;
    const now = look(entry);
    if (now === undefined) continue;
    if (now === null) {
      windows.delete(id);
      workHomes.delete(id);
      invoke("orca_popout_end", { tab: id }).catch(host.failed);
    } else if (!same(now, entry)) {
      windows.delete(id);
      windows.set(now.tab, now);
      invoke("orca_popout_update", { was: id, tab: now }).catch(host.failed);
      // A window whose tab got another id (a single project's window that became a group's, #2069) has its new tab hidden from the strip by the redraw.
      if (now.tab !== id) host.changed();
    }
  }
}

export function initTodoPopout(screen: TodoPopoutHost) {
  todoHost = screen;
}

export function initMailPopout(screen: MailPopoutHost) {
  mailHost = screen;
}

// What puts the tab of a task back in the work pane of the Orca screen (A-49), for a window that came from there.
export function initWorkTodoPopout(restore: (id: string) => void) {
  workRestore = restore;
}

export function initPopout(screen: PopoutHost) {
  host = screen;
  const channel = new window.__TAURI__.core.Channel<PopoutAction>();
  channel.onmessage = (action) => void act(action);
  answering = true;
  answered = new Promise<void>((done) => {
    invoke("orca_popout_main", { channel }).then(
      (tabs) => {
        for (const tab of tabs) {
          windows.set(tab.tab, tab);
          // The counter of the file ids passes a file that a window holds, so no file opened now takes its id.
          if (tab.content.kind === "file") reserveId(tab.tab);
        }
        answering = false;
        for (const end of afterAnswer.splice(0)) end();
        done();
        if (tabs.length > 0) host.changed();
      },
      (e) => {
        answering = false;
        afterAnswer.length = 0;
        done();
        screen.failed(e);
      },
    );
  });
}
