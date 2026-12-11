import type { OrcaProjectRef } from "./bindings/OrcaProjectRef";
import type { OrcaStarted } from "./bindings/OrcaStarted";
import type { OrcaStatus } from "./bindings/OrcaStatus";
import type { OrcaTermPath } from "./bindings/OrcaTermPath";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import type { PopoutTab } from "./bindings/PopoutTab";
import { tag } from "./dom.js";
import { logError } from "./error-card.js";
import { COLUMNS_SVG, COPY_PATH_SVG, POPOUT_SVG, ROWS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { type MenuItem, openMenu } from "./menu.js";
import { openTermImage } from "./orca-image.js";
import { panesOf } from "./orca-panes.js";
import type { ProjectRow } from "./orca-project-picker.js";
import type { StartKind } from "./orca-start-menu.js";
import { botChatIcon, definitionIcon, diffIcon, featureIcon, fileIcon, lockIcon, mailIcon, statusIcon, todoIcon } from "./orca-status.js";
import { fileUriToHtmlPath, pathToFileUri, type TermPathAction, type TermSource } from "./orca-terminal.js";
import { closableTab } from "./tab.js";

export type WorkTabKind = "claude" | "plain" | "file" | "diff" | "definition" | "botChat";

export interface WorkTabItem {
  id: string;
  kind: WorkTabKind;
  status: OrcaStatus;
  label: string;
  title: string;
  handle: string | null;
  projectName: string;
  name?: string;
  outside?: boolean;
  gem?: boolean;
}

export const isWorkDocument = (t: Pick<WorkTabItem, "kind">) => t.kind === "file" || t.kind === "diff" || t.kind === "definition" || t.kind === "botChat";

export const workTabTitleBelow = (t: Pick<WorkTabItem, "kind" | "projectName">, showProject = true) => showProject && !isWorkDocument(t) && t.projectName !== "";

export function workTabIcon(t: Pick<WorkTabItem, "kind" | "status" | "label" | "outside">) {
  if (t.outside) return lockIcon();
  if (t.kind === "file") return fileIcon();
  if (t.kind === "diff") return diffIcon();
  if (t.kind === "definition") return definitionIcon();
  if (t.kind === "botChat") return botChatIcon();
  return statusIcon(t.status, t.label);
}

export function popoutTabIcon(tab: PopoutTab) {
  const { content } = tab;
  if (content.kind === "todo") return todoIcon();
  if (content.kind === "mail") return mailIcon();
  if (content.kind === "calendarEvent") return featureIcon("calendar");
  if (content.kind === "feature") return featureIcon(content.feature);
  return workTabIcon({
    kind: content.kind === "terminal" || content.kind === "group" ? "plain" : content.kind,
    status: tab.status,
    label: tab.label,
    outside: content.kind === "file" && content.server !== null,
  });
}

const ORCA_TAB_CLASSES = {
  wrap: "orca-tab",
  button: "orca-tab-btn",
  close: "orca-tab-close",
};

export interface WorkTabNodeOptions {
  selected: boolean;
  showProject?: boolean;
  dirty?: boolean;
  closing?: boolean;
  onSelect: () => void;
  onClose: () => void;
}

export function workTabNode(t: WorkTabItem, options: WorkTabNodeOptions): HTMLElement {
  const { selected, showProject = true, dirty = false, closing = false, onSelect, onClose } = options;
  const below = workTabTitleBelow(t, showProject);
  const content: Node[] = [workTabIcon(t)];
  if (below) {
    if (t.name === undefined) content.push(tag("span", "orca-tab-proj", t.projectName));
    else {
      const stack = tag("span", "orca-tab-stack");
      stack.append(tag("span", "orca-tab-name", t.name), tag("span", "orca-tab-sub", t.projectName));
      content.push(stack);
    }
  } else content.push(tag("span", "orca-tab-title", t.title));
  if (t.kind === "file") {
    if (t.outside && t.gem) content.push(tag("span", "orca-tab-gem", "gem"));
    if (dirty) {
      const unsaved = tag("span", "orca-tab-dirty");
      unsaved.setAttribute("role", "img");
      unsaved.setAttribute("aria-label", "未保存");
      content.push(unsaved);
    }
  }
  const { wrap, select } = closableTab({
    classes: ORCA_TAB_CLASSES,
    title: t.title,
    selected,
    content,
    onSelect,
    onClose,
    closeDisabled: (t.kind === "claude" && t.handle === null) || closing,
  });
  wrap.dataset.tab = t.id;
  if (below) {
    // The tab names the project only: the session's message is its tooltip and shows in the row under the strip (A-57, #2005).
    select.title = t.title;
    if (t.name !== undefined) wrap.dataset.named = "true";
  }
  if (t.kind === "definition") wrap.dataset.definition = "true";
  if (t.kind === "file") {
    wrap.dataset.file = "true";
    if (t.outside) wrap.dataset.outside = "true";
  }
  return wrap;
}

export interface WorkTabMenuOptions {
  root: PaneNode | null;
  tab: string;
  pane: string;
  onSplit: (op: PaneOp) => void;
  onPopout?: () => void;
  file?: { path: string; relative: string; outside: boolean };
  onCopyPath?: (text: string, done: string) => void;
}

export function openWorkTabMenu(anchor: Element, options: WorkTabMenuOptions) {
  const { root, tab, pane, onSplit, onPopout, file, onCopyPath } = options;
  const item = (label: string, icon: string, pick: () => unknown): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick });
  const split = (panesOf(root).find((p) => p.id === pane)?.tabs.length ?? 0) >= 2;
  const items: MenuItem[] = split
    ? [
        item("右に分割", COLUMNS_SVG, () => onSplit({ kind: "move", tab, pane, edge: "right" })),
        item("下に分割", ROWS_SVG, () => onSplit({ kind: "move", tab, pane, edge: "bottom" })),
      ]
    : [];
  if (onPopout !== undefined) items.push(item("別ウィンドウで開く", POPOUT_SVG, onPopout));
  if (file !== undefined && !file.outside && onCopyPath !== undefined) {
    const [path, from] = [`${file.path.replace(/\/+$/, "")}/${file.relative}`, file.relative];
    items.push(
      { ...item("パスのコピー", COPY_PATH_SVG, () => onCopyPath(path, "パスをコピーしました")), divider: items.length > 0 },
      item("相対パスをコピー", COPY_PATH_SVG, () => onCopyPath(from, "相対パスをコピーしました")),
    );
  }
  if (items.length > 0) openMenu(anchor, items);
}

const recentKey = (environment: string | null, projectKey: string) => `${environment ?? ""}\n${projectKey}`;
let recentProjects: OrcaProjectRef[] = [];
let recentLoaded = false;

export function loadRecentProjects(source: string, force = false) {
  if (!force && recentLoaded) return;
  recentLoaded = true;
  invoke("orca_project_recent_get")
    .then((refs) => {
      recentProjects = refs;
    })
    .catch((e) => logError(source, e));
}

export function recordRecentProject(environment: string | null, projectKey: string, source = "orca") {
  invoke("orca_project_recent_record", { environment, projectKey })
    .then((refs) => {
      recentProjects = refs;
    })
    .catch((e) => logError(source, e));
}

export function recentPickerRows(candidates: ProjectRow[]): ProjectRow[] {
  const byId = new Map(candidates.map((p) => [recentKey(p.environment, p.key), p]));
  const picked: ProjectRow[] = [];
  for (const ref of recentProjects) {
    const id = recentKey(ref.environment, ref.projectKey);
    const hit = byId.get(id);
    if (hit !== undefined) {
      picked.push(hit);
      byId.delete(id);
    }
    if (picked.length >= 5) break;
  }
  return picked;
}

export interface TerminalOpenHandlers {
  openFile: (path: string, relative: string, environment: string | null) => Promise<unknown>;
  openPreview?: (path: string, relative: string, environment: string | null) => Promise<unknown>;
}

// Outside the worktree, this machine opens via `orca_link_open`, and a saved environment opens only HTML links via `orca_remote_html_open` (local-first, then remote) and refuses the others (#1304, #1350, #1692, #1796).
export async function openTerminalLink(source: TermSource, uri: string, handlers: Pick<TerminalOpenHandlers, "openFile">) {
  const { path, environment } = source;
  let relative: string;
  try {
    relative = await invoke("orca_link_relative", { uri, path });
  } catch (e) {
    if (environment !== null) {
      const htmlPath = fileUriToHtmlPath(uri);
      if (htmlPath === null) throw e;
      await invoke("orca_remote_html_open", { path: htmlPath, environment });
      return;
    }
    await invoke("orca_link_open", { uri });
    return;
  }
  if (/\.html?$/i.test(relative)) await invoke("orca_file_open_in_browser", { path, relative, environment });
  else await handlers.openFile(path, relative, environment);
}

// Outside the worktree: `orca_remote_html_open` (HTML) or `orca_link_open` (non-HTML, this machine only) (#1759, #1796).
export async function openTerminalPath(source: TermSource, target: OrcaTermPath, action: TermPathAction, handlers: TerminalOpenHandlers) {
  if (action === "image") {
    await openTermImage(source, target);
    return;
  }
  if (target.kind === "outside") {
    if (target.html) await invoke("orca_remote_html_open", { path: target.path, environment: source.environment });
    else await invoke("orca_link_open", { uri: pathToFileUri(target.path) });
    return;
  }
  if (action === "browser" || (action === "preview" && handlers.openPreview === undefined)) {
    await invoke("orca_file_open_in_browser", { path: source.path, relative: target.path, environment: source.environment });
    return;
  }
  if (action === "preview") {
    await handlers.openPreview!(source.path, target.path, source.environment);
    return;
  }
  await handlers.openFile(source.path, target.path, source.environment);
}

export function launchWorktree(kind: StartKind, worktree: OrcaWorktree, agent?: string): Promise<OrcaStarted> {
  const { path } = worktree;
  const environment = worktree.environment ?? null;
  return kind === "agent"
    ? invoke("orca_agent_launch", { path, agent: agent!, environment })
    : invoke(kind === "claude" ? "orca_start" : "orca_terminal_create", { path, environment });
}

export interface WorkStartOptions {
  canStart: () => boolean;
  seq: () => number;
  setBusy: (busy: boolean) => void;
  clearFollow: () => void;
  draw: () => void;
  afterLaunch: (launched: OrcaStarted, kind: StartKind, worktree: OrcaWorktree, stillSelected: () => boolean) => Promise<void> | void;
  onError: (e: unknown) => void;
}

export async function startWorkSession(kind: StartKind, worktree: OrcaWorktree, agent: string | undefined, options: WorkStartOptions) {
  if (!options.canStart()) return;
  const seq = options.seq();
  options.setBusy(true);
  options.clearFollow();
  options.draw();
  try {
    const launched = await launchWorktree(kind, worktree, agent);
    await options.afterLaunch(launched, kind, worktree, () => options.seq() === seq);
  } catch (e) {
    options.onError(e);
  } finally {
    options.setBusy(false);
    options.draw();
  }
}
