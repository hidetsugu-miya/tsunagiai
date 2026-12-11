// The windows that Rust made again at the start are taken from the first `orca_popout_main` of a run (#1895).
// A diff and a definition tab (A-24, A-34) stay in the memory of the screen: what the window changes after that is not taken back by a restore.
// A file in a window (A-18, A-29) is held by the page of its window: it is saved and closed there before the tab leaves its pane, so this module keeps only its entry.
// The tab of a task (T-11) is held here too, by the Todo screen (`TodoPopoutHost`); `syncPopouts` leaves it out of the Orca screen.
import type { OrcaDeleteEntry } from "./bindings/OrcaDeleteEntry";
import type { OrcaStarted } from "./bindings/OrcaStarted";
import type { PopoutAction } from "./bindings/PopoutAction";
import type { PopoutFeatureKind } from "./bindings/PopoutFeatureKind";
import type { PopoutPosition } from "./bindings/PopoutPosition";
import type { PopoutTab } from "./bindings/PopoutTab";
import { invoke } from "./ipc.js";
import type { DefinitionOpen, DefinitionQuery } from "./orca-definition.js";
import type { DiffCommit } from "./orca-diff.js";
import { reserveId } from "./orca-editor.js";

export interface PopoutHost {
  changed: () => void;
  close: (project: string, tab: string) => Promise<boolean>;
  reopen: (entry: PopoutTab) => void;
  returnGroup?: (entry: PopoutTab, select: boolean) => void;
  endGroup?: (entry: PopoutTab) => void;
  returnFeature?: (entry: PopoutTab) => void;
  definition: (query: DefinitionQuery) => void;
  place: (place: DefinitionOpen) => void;
  openFile: (entry: PopoutTab, path: string, relative: string) => void;
  openDiff: (entry: PopoutTab, path: string, relative: string, commit: DiffCommit | null) => void;
  branchSwitched: (entry: PopoutTab, path: string, branch: string) => void;
  worktreePicked: (entry: PopoutTab, path: string, name: string, gitBranch: string) => void;
  filesDeleted: (entry: PopoutTab, path: string, deleted: OrcaDeleteEntry[]) => void;
  fileMoved: (entry: PopoutTab, path: string, from: string, to: string) => void;
  groupEdit: (entry: PopoutTab, name: string, color: string) => void;
  railSet: (top: string[], bottom: string[]) => void;
  lspChanged: (place: { target: string | null; project: string }) => void;
  lspStarted: (launched: OrcaStarted, target: string | null) => void;
  failed: (e: unknown) => void;
}

export interface TodoPopoutHost {
  restore: (id: string) => void;
  closed: (id: string) => void;
  failed: (e: unknown) => void;
}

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
  openFile: () => {},
  openDiff: () => {},
  branchSwitched: () => {},
  worktreePicked: () => {},
  filesDeleted: () => {},
  fileMoved: () => {},
  groupEdit: () => {},
  railSet: () => {},
  lspChanged: () => {},
  lspStarted: () => {},
  failed: () => {},
};

export const popoutsAnswered = () => answered;

export const isAway = (tab: string) => windows.has(tab);

export const isGroupAway = (groupId: string) => windows.get(groupId)?.content.kind === "group";

export const isFeatureAway = (feature: PopoutFeatureKind) => windows.get(`feat:${feature}`)?.content.kind === "feature";

export const awayGroupIds = () => [...windows.values()].filter((w) => w.content.kind === "group").map((w) => w.tab);

export const awayGroupForProject = (environment: string | null, projectKey: string): string | null => {
  for (const w of windows.values()) {
    if (w.content.kind !== "group") continue;
    if (w.content.projects.some((p) => p.environment === environment && p.projectKey === projectKey)) return w.tab;
  }
  return null;
};

let todoHost: TodoPopoutHost = { restore: () => {}, closed: () => {}, failed: () => {} };
let mailHost: MailPopoutHost = { restore: () => {}, closed: () => {}, failed: () => {} };

export const awayIn = (project: string, live: string[]) => [...windows.values()].filter((w) => w.project === project && (w.content.kind === "file" || live.includes(w.tab))).map((w) => w.tab);

export const awayFile = (target: string | null, project: string, path: string, relative: string, outside: boolean) =>
  [...windows.values()].find((w) => w.project === project && w.environment === target && w.content.kind === "file" && w.content.path === path && w.content.relative === relative && (w.content.server !== null) === outside)?.tab;

// Whether a window holds a file of the worktree at `path` of `target`: its language server is still wanted (A-34).
export const awayFileIn = (target: string | null, path: string) => [...windows.values()].some((w) => w.environment === target && w.content.kind === "file" && w.content.path === path);

export async function popOut(tab: PopoutTab, at: PopoutPosition | null = null) {
  if (windows.has(tab.tab)) return;
  windows.set(tab.tab, tab);
  const task = tab.content.kind === "todo" ? tab.content.id : null;
  const mail = tab.content.kind === "mail" ? tab.content : null;
  // The window of an event has no tab in a pane, so the screens have nothing to redraw for it.
  const event = tab.content.kind === "calendarEvent";
  if (task === null && mail === null && !event) host.changed();
  try {
    await invoke("orca_popout_open", at === null ? { tab } : { tab, position: at });
  } catch (e) {
    if (windows.get(tab.tab) === tab) {
      windows.delete(tab.tab);
      if (task !== null) {
        todoHost.restore(task);
      } else if (mail !== null) {
        mailHost.restore(mail.account, mail.id, tab.title);
      } else if (event) {
        // The event was never in a pane: the failure card is all there is to show.
      } else if (tab.content.kind === "group") {
        host.returnGroup?.(tab, true);
        host.changed();
      } else if (tab.content.kind === "feature") {
        host.returnFeature?.(tab);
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

export function focusPopout(tab: string) {
  const entry = windows.get(tab);
  if (!entry) return false;
  const fail = entry.content.kind === "mail" ? mailHost.failed : entry.content.kind === "todo" ? todoHost.failed : host.failed;
  invoke("orca_popout_focus", { tab }).catch(fail);
  return true;
}

export async function restoreFeaturePopout(feature: PopoutFeatureKind) {
  const tab = `feat:${feature}`;
  const entry = windows.get(tab);
  if (entry?.content.kind !== "feature") return;
  try {
    if (await invoke("orca_popout_request_restore", { tab })) return;
  } catch (e) {
    host.failed(e);
    return;
  }
  windows.delete(tab);
  try {
    await invoke("orca_popout_end", { tab });
  } catch (e) {
    windows.set(tab, entry);
    host.failed(e);
    return;
  }
  host.returnFeature?.(entry);
  host.changed();
}

export function reloadPopoutPreview(tab: string, replyTerminal: string | null) {
  const entry = windows.get(tab);
  if (entry?.content.kind !== "file") return false;
  windows.set(tab, { ...entry, content: { ...entry.content, replyTerminal } });
  invoke("orca_popout_reload_preview", { tab, replyTerminal }).catch(host.failed);
  invoke("orca_popout_focus", { tab }).catch(host.failed);
  return true;
}

// The page of a file window closed the file before it asked for the close or the restore, so only the restore has something to do for it: the file opens again in its pane. A diff and a definition tab are kept by the screen, so the restore only shows them again.
async function act(action: PopoutAction) {
  const entry = windows.get(action.tab);
  if (action.kind === "groupEdit") {
    if (entry?.content.kind === "group") host.groupEdit(entry, action.name, action.color);
    return;
  }
  if (entry?.content.kind === "todo") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    const { id } = entry.content;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(todoHost.failed);
    if (action.kind === "restore") todoHost.restore(id);
    else todoHost.closed(id);
    return;
  }
  if (entry?.content.kind === "mail") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    const { account, id } = entry.content;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(mailHost.failed);
    if (action.kind === "restore") mailHost.restore(account, id, entry.title);
    else mailHost.closed(account, id);
    return;
  }
  // The event has no tab to put back, so the red button and the restore both end the window.
  if (entry?.content.kind === "calendarEvent") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(host.failed);
    return;
  }
  if (entry?.content.kind === "group") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(host.failed);
    // The window's page asked the owner first (A-46): the red button ends the group, and only the restore returns its tab.
    if (action.kind === "close") host.endGroup?.(entry);
    else host.returnGroup?.(entry, true);
    host.changed();
    return;
  }
  if (entry?.content.kind === "feature") {
    if (action.kind !== "close" && action.kind !== "restore") return;
    windows.delete(action.tab);
    await invoke("orca_popout_end", { tab: action.tab }).catch(host.failed);
    if (action.kind === "restore") host.returnFeature?.(entry);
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
  if (action.kind === "lspChanged") {
    if (entry !== undefined) host.lspChanged({ target: action.target, project: action.project });
    return;
  }
  if (action.kind === "lspStarted") {
    if (entry !== undefined) host.lspStarted(action.launched, action.target);
    return;
  }
  if (action.kind === "railSet") {
    if (entry !== undefined) host.railSet(action.top, action.bottom);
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

export const syncPopouts = (look: (entry: PopoutTab) => PopoutTab | null | undefined) => sync(false, look);

export const syncTodoPopouts = (look: (entry: PopoutTab) => PopoutTab | null | undefined) => sync(true, look);

export const hasTodoPopouts = () => [...windows.values()].some((entry) => entry.content.kind === "todo" || (entry.content.kind === "feature" && entry.content.feature === "todo"));

// Keeps `windows` and Rust's `slot.tab` in sync, so that later `orca_popout_update`, `restore` and `awayFile` use the new path.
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

// One call that sends no tab, made only when a window that shows Todo exists (`hasTodoPopouts`, as Rust's `reads_todo`): a page that shows Todo reads `todoist_cached` and asks Todoist nothing, so the calls to Todoist stay one a period whatever the number of windows.
// Not "any window but a mail one": a window of the development screen or of an event shows no Todo, so the call would reach no page.
export function noticeTodoPopouts() {
  if (!hasTodoPopouts()) return;
  invoke("orca_popout_todo_read").catch(todoHost.failed);
}

// One call that sends no tab, made only when a window of an event exists: the page reads the week from what the screen's read kept (`calendar_week` with no refresh), so Google is called once a period whatever the number of windows.
export function noticeCalendarPopouts() {
  if (![...windows.values()].some((entry) => entry.content.kind === "calendarEvent")) return;
  invoke("orca_popout_calendar_read").catch(host.failed);
}

export function endMailPopout(account: string, id: string) {
  if (answering) {
    afterAnswer.push(() => endMailPopout(account, id));
    return;
  }
  const tab = `mail:${account}/${id}`;
  if (!windows.delete(tab)) return;
  invoke("orca_popout_end", { tab }).catch(mailHost.failed);
}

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
    if (entry.content.kind === "mail" || entry.content.kind === "calendarEvent") continue;
    if ((entry.content.kind === "todo") !== todo) continue;
    const now = look(entry);
    if (now === undefined) continue;
    if (now === null) {
      windows.delete(id);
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

// The window of a group that was saved under another name or color: its tab takes the group's id, title and color. Rust finds its slot by `was`, as `sync` does for a window whose tab got another id.
export function retitleGroupPopout(was: string, name: string, color: string) {
  const entry = windows.get(was);
  if (entry?.content.kind !== "group" || entry.content.groupName === null) return;
  const id = `group:${name}`;
  const next: PopoutTab = { ...entry, tab: id, project: id, title: name, content: { ...entry.content, groupId: id, groupName: name, color } };
  windows.delete(was);
  windows.set(id, next);
  invoke("orca_popout_update", { was, tab: next }).catch(host.failed);
  host.changed();
}

export function initTodoPopout(screen: TodoPopoutHost) {
  todoHost = screen;
}

export function initMailPopout(screen: MailPopoutHost) {
  mailHost = screen;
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
