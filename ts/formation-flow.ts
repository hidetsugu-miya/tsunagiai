// The tabs and the right pane of the orchestration (A-37). The tabs are in the header of the middle pane: the leader's first, which is always there, then the tabs of the children and of their decision pages that the owner has opened. A tab opens only when the owner presses a row of the list of the formations (formation-list.ts) or a card of the right pane, never by itself; its × only hides it (the child, its worktree and its card stay), and a child is deleted from the right pane alone (the menu of its card, and the × of a done child's card). The children's tabs are in the order of the cards, which is the order `formation_children` gives inside each state. The tab that is selected shows its terminal under the strip: the leader's (formation.ts) or the child's, a terminal of the Orca of the child's environment, streamed when the Orca screen streams that environment (A-12), else mirrored (A-8), as the Orca screen's terminals are.
// The right pane, "流れ", is a column of cards: the decision pages that wait, the leader's card, and under it the children's cards: 作業中 first and 承認待ち after it, and then the planned ones. A card is a tab's twin: pressing it opens and selects that tab. The cards of the done children are left out until the chip 「完了 N」 of the heading is pressed (#1113).
// A decision page that waits (`pendingPage`, A-41) has a card of its own at the top of the column, apart from the children's, under the line 「判断待ち N」: 「判断: {title}」, the child's name and 「開く」, and a line under the group. Pressing the card (or its orb in the compact view) opens the page's tab, 「判断: {title}」, and shows the page in place of a terminal; the page is read when it is first shown and again when its mark's time changes, and the tab closes when the mark is gone.
// The children of the formation that the list has selected (formation-list.ts) are read every few seconds while it is selected, and the list is read on the same clock; no other formation's children are read. While no formation is selected, only the list is read, at the Orca list's period.
// The standard view reads the messages between the leader and the children (`formation_messages`, on the clock of the children) and draws the talk (#1085): the child whose latest message with the leader is newer than `TALK_MS` has its branch drawn as an arrow in the direction of that message, and its card pulses and says who talks to whom; the others, once they have talked, keep the last line and its time. The compact view reads `formation_instructed` instead.
// The pane has two views, 「標準」 (the cards above) and 「コンパクト」 (78px wide: the pages that wait as orbs, the leader as one orb, one arrow under it, and each child as one orb with its name under it; the card's content comes in a tip while the pointer or the focus is on an orb), switched by the button `#formation-flow-size` of the heading. The one chosen is kept in the page's `localStorage`, so it stays when the app starts again. The compact view also reads `formation_instructed` with each read of the children (#1087): the children that the leader told something and that have not answered are colored and go up under the leader's orb, sliding there.
// The middle pane stays on the leader's tab when a formation is opened, where the owner types. The terminals have an owner of their own, so that the Orca screen's terminals and these do not take each other.
import type { FormationChild } from "./bindings/FormationChild";
import type { FormationCloseAnswer } from "./bindings/FormationCloseAnswer";
import type { FormationMessage } from "./bindings/FormationMessage";
import type { FormationState } from "./bindings/FormationState";
import type { PageAnswer } from "./bindings/PageAnswer";
import type { PageVerdict } from "./bindings/PageVerdict";
import type { PaneLayout } from "./bindings/PaneLayout";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import { $, span, tag } from "./dom.js";
import { periodMs } from "./e2e-timers.js";
import { setNotice, showFailure } from "./error-card.js";
import { currentFormation, leaderWaiting, readList, STANDBY_LABEL, STATE_LABELS } from "./formation-list.js";
import { drawPage } from "./formation-page.js";
import { drawFormationTree, type FormationTreeModel, initFormationPaneTree } from "./formation-pane-tree.js";
import { pad2 } from "./format.js";
import { confirmChildDelete, confirmChildForce } from "./hint.js";
import { COLUMNS_SVG, DELETE_SVG, ROWS_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { openMenu } from "./menu.js";
import { drawBadge, elapsed, shownMs, streamsEnvironment } from "./orca.js";
import { focusedTab, MIN_SHARE, panesOf } from "./orca-panes.js";
import { hideTerminals, isShowing, type Placement, releaseTerminal, showTerminals } from "./orca-terminal.js";

const READ_MS = 3000;
// How long an orb takes to slide to its new place in the compact view.
const GLIDE_MS = 450;
// How long after its latest message a child is still talking with the leader: the card of a child whose latest message with the leader is newer than this is pulsing (#1085).
const TALK_MS = 60_000;
// Where the view of the pane is kept: "1" is the compact one, anything else the standard one.
const COMPACT_KEY = "formation-flow-compact";
// The name of the owner of the terminals: what `showTerminals` and `hideTerminals` are told.
const OWNER = "formation-session";
// The environment of this Mac in `FormationChild.environment`; the terminal source calls it null, as the Orca screen's.
const LOCAL = "local";
// Tab ids in the formation pane layout (A-37).
const LEADER_TAB = "leader";
const childTabId = (name: string) => `child:${name}`;
const pageTabId = (name: string) => `page:${name}`;
const childOfTab = (id: string) => (id.startsWith("child:") ? id.slice("child:".length) : null);
const pageOfTab = (id: string) => (id.startsWith("page:") ? id.slice("page:".length) : null);
const initialLayout = (): PaneLayout => ({ root: { kind: "pane", id: "p1", tabs: [LEADER_TAB], selected: LEADER_TAB }, focus: "p1" });

// The last read; a read that failed keeps it and says why in `failure`, which is a card while a formation is shown (A-28).
let children: FormationChild[] = [];
let failure: string | null = null;
// The children that the leader told something and that have not answered (the last read of `formation_instructed`, newest first, #1087). Read only while the compact view is shown; the standard view has none.
let instructed: string[] = [];
// The messages between the leader and the children (the last read of `formation_messages`, oldest first, #1085). Read only while the standard view is shown; the compact view has `instructed`.
let messages: FormationMessage[] = [];
// What a close told that is no failure: the branch that Orca kept for the commits no remote has (a warning card). It stays until the next close, another formation, or leaving the screen, which a read of the children does not clear.
let notice: string | null = null;
const NOTICE_READ = "formation-flow:read";
const NOTICE_KEPT = "formation-flow:kept";

// The cards of the flow pane (A-28): the read of the children that failed, and the branch that a close kept. They are there while a formation is shown (`watching` is "flow") and go with it; the kept-branch notice is cleared when the screen is left.
function drawNotices() {
  const on = watching === "flow";
  if (!on) notice = null;
  setNotice(NOTICE_READ, on && failure !== null ? { text: failure } : null);
  setNotice(NOTICE_KEPT, on && notice !== null ? { text: notice, warn: true } : null);
}
// The children that have a terminal (the last read).
let terms: FormationChild[] = [];
// Whether `children` has been read for the currently selected formation.
let childrenLoaded = false;
// Per-formation view state kept in memory so leaving a formation and returning preserves its pane splits and open tabs (A-37, #1797).
interface FormationViewState {
  layout: PaneLayout;
  openTabs: Set<string>;
  openPages: Set<string>;
  lastAskedTabs: string;
}
const views = new Map<string, FormationViewState>();
// The formation whose view state is currently loaded in `layout`, `openTabs`, `openPages`, `lastAskedTabs`.
let activeFormation: string | null = null;
// The pane layout of the middle area (in memory only, kept per formation).
let layout: PaneLayout = initialLayout();
let termHosts = new Map<string, HTMLElement>();
let pageHosts = new Map<string, HTMLElement>();
let paneChain: Promise<void> = Promise.resolve();
let paneIssued = 0;
let paneEpoch = 0;
let paneSettled = true;
let lastAskedTabs = JSON.stringify([LEADER_TAB]);
// The tabs that the owner opened, by the child's name: the child's own and its decision page's (in memory only, kept per formation). A child's entry stays while the child is in the record (even if a poll drops its handle) and goes only when the child is closed, leaves the record, or is hidden by its ×; a page's goes when its mark is gone.
let openTabs = new Set<string>();
let openPages = new Set<string>();
// The formations whose done children's cards are shown (in memory only, kept apart from the list's, #1113); they are left out until the chip 「完了 N」 of the heading is pressed.
const doneShown = new Set<string>();
// The child whose row in the list of the formations was pressed (A-37): its tab is opened and selected by the next read that lists it with a terminal, and a read that does not drops it.
let wanted: string | null = null;
// The pages that were read, by the child: the mark's time they were read for, and their element (null while the read is on its way, and after a read that failed, which says why in `error`). A page is read only while its tab is shown in a pane.
interface PageState {
  atMs: number;
  el: HTMLElement | null;
  error: string | null;
}
const pages = new Map<string, PageState>();
// What the middle pane does when the leader's pane visibility or focus may have changed: formation.ts shows or hides the leader's terminal.
let onTab: (focus: boolean) => void = () => {};
// The host element where the leader's terminal was last shown (null: hidden, undefined: not yet notified), so periodic reads do not re-trigger `onTab`.
let shownLeaderHost: HTMLElement | null | undefined;
// The child handles currently shown in the panes, to avoid redundant `showTerminals` calls on periodic reads.
let shownChildKey = "";
// The handles whose terminals were shown, to forget the ones of children that are gone.
const held = new Set<string>();
// The children whose close is on its way, by the formation and the name (`closingKey`); a second close of one is not started meanwhile.
const closing = new Set<string>();
const closingKey = (formation: string, name: string) => `${formation}\n${name}`;
// The clock of the reads and what the reads are for (the pane, or the list only), and whether one is on its way (the next tick waits for it).
let timer: number | null = null;
let watching: "flow" | "list" | null = null;
let reading = false;
// Counts the switches of the formation, so that a read that was on its way when the formation changed is dropped.
let epoch = 0;
// What the cards show now; drawn again only when its key changes.
let treeKey = "";
// Whether the compact view is shown (read from `localStorage` when the screen starts, `initFormationFlow`).
let compact = false;
// The selection whose card and tab were last brought into view (the selection that moved is shown, the one that stays is not scrolled to again).
let scrolledTo: string | null | undefined;

async function read() {
  // A hidden window reads nothing, as the Orca list does; it reads once when it is shown again (initFormationFlow).
  if (document.hidden) return;
  // The list of the formations is read on this clock too, whichever pane is shown.
  void readList();
  if (watching !== "flow" || reading) return;
  reading = true;
  const mine = epoch;
  let picked: string | null = null;
  try {
    const name = currentFormation();
    // No formation is selected: there is no child to read.
    const got = name === null ? [] : await invoke("formation_children", { name });
    // The compact view shows who was told something, and the standard view who talks with whom; a read of either that fails leaves the children read and says why.
    let told: string[] = [];
    let talked: FormationMessage[] = [];
    let sideFailure: string | null = null;
    if (name !== null) {
      try {
        if (compact) told = await invoke("formation_instructed", { name });
        else talked = await invoke("formation_messages", { name });
      } catch (e) {
        sideFailure = String(e);
      }
    }
    if (mine === epoch) {
      children = got;
      childrenLoaded = true;
      instructed = told;
      messages = talked;
      failure = sideFailure;
      picked = takeWanted();
    }
  } catch (e) {
    if (mine === epoch) failure = String(e);
  } finally {
    reading = false;
  }
  // The formation changed while this read ran: its answer is dropped, and the new formation is read now (one read at a time, so a repeated switch never runs the reads side by side).
  if (mine !== epoch) {
    if (watching === "flow") void read();
    return;
  }
  if (picked !== null) syncPaneLayout({ kind: "select", tab: childTabId(picked) }, true);
  else draw();
}

// Opens the tab of the child that the list asked for when `children` has it with a terminal, and forgets the request either way: a read that does not list it, or lists it with no terminal (a done child whose terminal is gone), leaves the selection as it is. Returns the child's name if picked.
function takeWanted(): string | null {
  const name = wanted;
  wanted = null;
  if (name === null || !children.some((c) => c.name === name && c.handle !== null)) return null;
  openTabs.add(name);
  return name;
}

// A child's row of the list of the formations was pressed, after its formation was selected: its tab is shown, at once when the children of that formation are read already, else with the read that lists them.
export function showChild(name: string) {
  wanted = name;
  if (watching !== "flow" || children.length === 0) return;
  const picked = takeWanted();
  if (picked !== null) syncPaneLayout({ kind: "select", tab: childTabId(picked) }, true);
}

// Reads now and then by the clock, for `next`; one clock at a time, so the two ways never read together.
function watch(next: "flow" | "list", ms: number) {
  if (watching === next) return;
  stopFlow();
  watching = next;
  draw();
  void read();
  timer = window.setInterval(() => void read(), ms);
}

// Another formation (or none) is selected: the previous formation's pane layout and opened tabs are saved in memory, the new formation's saved view is restored (or initialized on first visit), and the children of the new one are read at once.
export function switchFormation() {
  if (activeFormation !== null) {
    views.set(activeFormation, {
      layout,
      openTabs,
      openPages,
      lastAskedTabs: paneSettled ? lastAskedTabs : "",
    });
  }
  const next = currentFormation();
  activeFormation = next;
  const saved = next !== null ? views.get(next) : undefined;
  epoch++;
  paneEpoch++;
  paneSettled = true;
  children = [];
  childrenLoaded = false;
  instructed = [];
  messages = [];
  failure = null;
  notice = null;
  terms = [];
  if (saved) {
    layout = saved.layout;
    openTabs = saved.openTabs;
    openPages = saved.openPages;
    lastAskedTabs = saved.lastAskedTabs;
  } else {
    layout = initialLayout();
    openTabs = new Set();
    openPages = new Set();
    lastAskedTabs = JSON.stringify([LEADER_TAB]);
  }
  wanted = null;
  for (const [, state] of pages) state.el?.remove();
  pages.clear();
  shownLeaderHost = undefined;
  shownChildKey = "";
  treeKey = "";
  scrolledTo = undefined;
  for (const handle of held) releaseTerminal(handle, OWNER);
  held.clear();
  hideTerminals(OWNER);
  hideTip();
  drawRoot();
  draw();
  if (watching === "flow") void read();
}

// A formation was deleted: its saved pane layout and opened tabs are forgotten.
export function forgetFormationView(name: string) {
  views.delete(name);
  if (activeFormation === name) activeFormation = null;
}

// The leader's card of the tree has the name of the formation that is shown.
function drawRoot() {
  $("formation-flow-root").querySelector(".formation-card-name")!.textContent = currentFormation() ?? "";
}

// A formation is selected on the development screen.
export const startFlow = () => watch("flow", periodMs("formationFlow", READ_MS));

// No formation is selected on the development screen: only the list is read, at the period of the Orca list's read.
export const startList = () => watch("list", shownMs());

// The screen is left: nothing is read until it is shown again.
export function stopFlow() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  watching = null;
  drawNotices();
}

// ---- pane layout ----

function liveTabs(): string[] {
  const shown = flowOrder(children.filter((c) => (openTabs.has(c.name) && c.handle !== null) || (openPages.has(c.name) && c.pendingPage !== null)));
  return [
    LEADER_TAB,
    ...shown.flatMap((c) => [
      ...(openTabs.has(c.name) && c.handle !== null ? [childTabId(c.name)] : []),
      ...(openPages.has(c.name) && c.pendingPage !== null ? [pageTabId(c.name)] : []),
    ]),
  ];
}

function resizeLocal(node: PaneNode | null, before: string, after: string, share: number) {
  if (node === null || node.kind !== "split") return;
  const holds = (pane: string) => node.children.findIndex((c) => panesOf(c).some((p) => p.id === pane));
  const i = holds(before);
  const j = holds(after);
  if (i < 0 || j < 0) return;
  if (i === j) {
    resizeLocal(node.children[i], before, after, share);
  } else if (j === i + 1 && node.sizes.length === node.children.length && Number.isFinite(share)) {
    const both = node.sizes[i] + node.sizes[j];
    const least = Math.min(MIN_SHARE, both / 2);
    node.sizes[i] = Math.min(both - least, Math.max(least, share * both));
    node.sizes[j] = both - node.sizes[i];
  }
}

function applyLocalOp(op: PaneOp) {
  if (op.kind === "move" || op.kind === "placeRight") return;
  if (op.kind === "resize") {
    resizeLocal(layout.root, op.before, op.after, op.share);
    return;
  }
  const panes = panesOf(layout.root);
  const pane = op.kind === "focus" ? panes.find((p) => p.id === op.pane) : panes.find((p) => p.tabs.includes(op.tab));
  if (!pane) return;
  if (op.kind === "select") pane.selected = op.tab;
  layout.focus = pane.id;
}

function syncPaneLayout(op: PaneOp | null, focus: boolean) {
  const myEpoch = paneEpoch;
  const mine = ++paneIssued;
  paneSettled = false;
  const tabsNow = liveTabs();
  lastAskedTabs = JSON.stringify(tabsNow);
  if (op !== null && op.kind !== "move" && op.kind !== "placeRight") {
    applyLocalOp(op);
    draw(focus);
  }
  paneChain = paneChain.then(async () => {
    if (myEpoch !== paneEpoch) return;
    const tabs = liveTabs();
    lastAskedTabs = JSON.stringify(tabs);
    try {
      const answer = await invoke("formation_panes", { layout, tabs, op });
      if (myEpoch !== paneEpoch) return;
      layout = answer;
      if (mine === paneIssued) {
        paneSettled = true;
        draw(focus);
      }
    } catch (e) {
      if (myEpoch !== paneEpoch) return;
      const first = tabs[0] ?? LEADER_TAB;
      layout = { root: { kind: "pane", id: "p1", tabs, selected: first }, focus: "p1" };
      showFailure("formation-flow", e);
      if (mine === paneIssued) {
        paneSettled = true;
        draw(focus);
      }
    }
  });
}

function openTabMenu(anchor: Element, tabId: string, paneId: string) {
  const pane = panesOf(layout.root).find((p) => p.id === paneId);
  if (!pane || pane.tabs.length < 2) return;
  openMenu(anchor, [
    { label: "右に分割", color: "", icon: COLUMNS_SVG, current: false, pick: () => syncPaneLayout({ kind: "move", tab: tabId, pane: paneId, edge: "right" }, true) },
    { label: "下に分割", color: "", icon: ROWS_SVG, current: false, pick: () => syncPaneLayout({ kind: "move", tab: tabId, pane: paneId, edge: "bottom" }, true) },
  ]);
}

function placementOf(child: FormationChild, host: HTMLElement): Placement {
  const handle = child.handle!;
  // The terminal is read and typed into in the Orca of the child's environment.
  const environment = child.environment === LOCAL ? null : child.environment;
  // A saved environment that the Orca screen streams (A-12) streams the terminal, with its colors and the size of the pane; this Mac's Orca cannot stream, and a saved environment that is not streamed is mirrored, as the Orca screen's are.
  const kind = streamsEnvironment(environment) ? "stream" : "mirror";
  // `path` is the folder the child works in: a file dropped on its terminal is put there (A-10, A-37).
  return { id: handle, source: { kind, handle, path: child.path, environment }, host };
}

// Shows the terminals of every pane that shows a child, and notifies formation.ts for the leader's pane. `focus` gives the focused pane's terminal the keyboard.
function showVisibleTerminals(focus: boolean) {
  const panes = panesOf(layout.root);
  const placements: Placement[] = [];
  let focusHandle: string | null = null;
  for (const pane of panes) {
    const childName = childOfTab(pane.selected);
    if (childName === null) continue;
    const child = terms.find((c) => c.name === childName);
    const host = termHosts.get(pane.id);
    if (!child || !host) continue;
    const placement = placementOf(child, host);
    placements.push(placement);
    held.add(placement.id);
    if (focus && pane.id === layout.focus) focusHandle = placement.id;
  }
  const leader = leaderPaneHost();
  const leaderHost = leader?.host ?? null;
  const leaderChanged = leaderHost !== shownLeaderHost;
  shownLeaderHost = leaderHost;
  // When the leader's tab is hidden (covered by a child or a decision page), park or hide it before mounting a child terminal into the same pane host so the two never share the host and the child keeps focus.
  if (leaderHost === null && leaderChanged) onTab(true);
  const key = placements.map((p) => `${p.id}@${p.source.kind}`).join(",");
  if (placements.length === 0) {
    if (shownChildKey !== "") {
      shownChildKey = "";
      hideTerminals(OWNER);
    }
  } else if (focus || key !== shownChildKey || placements.some((p) => !isShowing(p, OWNER))) {
    shownChildKey = key;
    showTerminals(placements, focusHandle, OWNER);
  }
  if (leaderHost !== null && (leaderChanged || (focus && leader?.focused))) onTab(focus || leaderChanged);
}

const hasPage = (name: string) => children.some((c) => c.name === name && c.pendingPage !== null);

// Reads the page of `name` for the mark of the time `atMs` and places it in its pane when drawn (`syncPages`); a read that failed shows the violations or the reason as a failure card (A-28).
async function loadPage(formation: string, name: string, atMs: number) {
  const state: PageState = { atMs, el: null, error: null };
  pages.set(name, state);
  try {
    const page = await invoke("formation_page_read", { name: formation, child: name });
    if (pages.get(name) !== state) return;
    state.el = drawPage(page, formation, name, atMs, (answers, verdict, revision) => answerPage(formation, name, atMs, answers, verdict, revision));
  } catch (e) {
    if (pages.get(name) !== state) return;
    state.error = String(e);
    showFailure("formation-flow", e);
  }
  draw();
}

// Sends the answers of the page of `name` (drawn for the mark's time `atMs`) to the leader (#923). A failure goes back to the page, which stays. After a send that went through the mark is gone from the child at once (the tab closes, the card is as it was), and a read that began before the send, which still has the mark, is dropped.
async function answerPage(formation: string, name: string, atMs: number, answers: PageAnswer[], verdict: PageVerdict | null, revision: string) {
  await invoke("formation_page_answer", { name: formation, child: name, atMs, answers, verdict, revision });
  // Another formation is shown now: its children are read when it is shown again.
  if (currentFormation() !== formation) return;
  children = children.map((c) => (c.name === name ? { ...c, pendingPage: null } : c));
  epoch++;
  draw();
  if (watching === "flow") void read();
}

// The pages follow the marks: a page whose mark is gone or whose time changed is forgotten, and each page shown in a pane is read when it is not held and placed in that pane's page host.
function syncPages() {
  for (const [name, state] of [...pages]) {
    if (state.atMs !== children.find((c) => c.name === name)?.pendingPage?.atMs) dropPage(name);
  }
  const shown = new Map<string, HTMLElement>();
  const formation = currentFormation();
  for (const pane of panesOf(layout.root)) {
    const name = pageOfTab(pane.selected);
    if (name === null) continue;
    const host = pageHosts.get(pane.id);
    if (!host) continue;
    const mark = children.find((c) => c.name === name)?.pendingPage ?? null;
    if (mark !== null && formation !== null && !pages.has(name)) void loadPage(formation, name, mark.atMs);
    shown.set(name, host);
  }
  for (const [name, state] of pages) {
    if (!state.el) continue;
    const host = shown.get(name);
    if (host) {
      if (state.el.parentElement !== host) host.append(state.el);
      state.el.hidden = false;
    } else {
      state.el.hidden = true;
    }
  }
}

// The children whose terminals are shown in any pane now, with the PC each runs in (null: this Mac). The Orca list finds each child's row by them, so that a notice of its stop goes while it is shown (A-6).
export function shownChildren(): { handle: string; environment: string | null }[] {
  if (watching !== "flow") return [];
  const out: { handle: string; environment: string | null }[] = [];
  for (const pane of panesOf(layout.root)) {
    const name = childOfTab(pane.selected);
    if (name === null) continue;
    const child = terms.find((c) => c.name === name);
    if (child) out.push({ handle: child.handle!, environment: child.environment === LOCAL ? null : child.environment });
  }
  return out;
}

// The host element of the pane that shows the leader's tab, and whether that pane has the focus (null: no pane shows the leader's tab).
export function leaderPaneHost(): { host: HTMLElement; focused: boolean } | null {
  const pane = panesOf(layout.root).find((p) => p.selected === LEADER_TAB);
  if (!pane) return null;
  const host = termHosts.get(pane.id);
  return host ? { host, focused: pane.id === layout.focus } : null;
}

// formation.ts tells what to do when the leader's pane visibility or focus may have changed.
export function onTabChange(fn: (focus: boolean) => void) {
  onTab = fn;
}

// The children of a read: the terminals follow them, and the tabs of the children that are gone from the record, and of the pages whose mark is gone, are closed; a child that lost its handle in a poll stays in `openTabs` so its tab returns when its handle does.
function syncSelection() {
  if (!childrenLoaded) return;
  terms = children.filter((c) => c.handle !== null);
  for (const name of [...openTabs]) if (!children.some((c) => c.name === name)) openTabs.delete(name);
  for (const name of [...openPages]) if (!hasPage(name)) openPages.delete(name);
  const handles = new Set(terms.map((c) => c.handle));
  for (const handle of held) {
    if (handles.has(handle)) continue;
    held.delete(handle);
    releaseTerminal(handle, OWNER);
  }
  const tabsKey = JSON.stringify(liveTabs());
  if (tabsKey !== lastAskedTabs) syncPaneLayout(null, false);
}

// Asks before the child is closed: the same confirmation for the menu of a card (「停止」, `stop` true) and for the × of a done child's card (「削除」); it is anchored on the name, which a redraw does not touch while it is open.
function askClose(c: FormationChild, anchor: Element, stop: boolean) {
  const formation = currentFormation();
  if (formation === null || closing.has(closingKey(formation, c.name))) return;
  confirmChildDelete(anchor, c.name, c.created, stop, () => void closeChild(formation, c.name, false, null));
}

// The menu of a right press on a card: 「停止」 alone.
function openCardMenu(c: FormationChild, anchor: Element, e: MouseEvent) {
  e.preventDefault();
  const formation = currentFormation();
  if (formation === null || closing.has(closingKey(formation, c.name))) return;
  openMenu(anchor, [{ label: "停止", color: "", icon: DELETE_SVG, current: false, danger: true, pick: () => askClose(c, anchor, true) }], { at: { x: e.clientX, y: e.clientY } });
}

// Closes the child `name` of `formation` (A-37). Without `force` a worktree that has something to lose is kept, and the answer asks the owner to force it; with it (`path`: where the worktree was shown to be) the worktree goes all the same, and only when Rust finds the child at that path. An error is a card of its failure, and the branch that Orca kept (`notice`) is a warning card.
async function closeChild(formation: string, name: string, force: boolean, path: string | null) {
  const key = closingKey(formation, name);
  if (closing.has(key)) return;
  closing.add(key);
  draw();
  let error: string | null = null;
  let kept: FormationCloseAnswer | null = null;
  let closed = false;
  let preserved: string | null = null;
  try {
    const answer = await invoke("formation_close_child", { formation, name, force, path });
    closed = answer.closed;
    if (!closed) kept = answer;
    preserved = answer.preservedBranch;
  } catch (e) {
    error = String(e);
  } finally {
    closing.delete(key);
  }
  // Another formation is shown now: what this one answered is not drawn (its children are read when it is shown again).
  if (currentFormation() !== formation) return draw();
  if (error !== null) showFailure("formation-flow", error);
  notice = closed && preserved !== null ? `「${name}」のブランチは、どのリモートにもないコミットがあるので、ローカルに残しました（${preserved}）。` : null;
  if (closed) {
    // The child is gone from the tabs and from the cards at once (its terminal is let go), and a read that began before the close, which still lists it, is dropped.
    children = children.filter((c) => c.name !== name);
    openTabs.delete(name);
    failure = null;
    epoch++;
  }
  draw();
  if (closed && watching === "flow") void read();
  if (kept) {
    const anchor = $("formation-flow-list").querySelector(`[data-name="${CSS.escape(name)}"] .formation-card-name`) ?? $("formation-flow-list");
    confirmChildForce(anchor, name, kept, () => void closeChild(formation, name, true, kept.path));
  }
}

// A press of the user on a tab or a card opens the tab of that child and selects it. A child with no terminal is not selected.
function selectChild(name: string) {
  if (!terms.some((c) => c.name === name)) return;
  openTabs.add(name);
  syncPaneLayout({ kind: "select", tab: childTabId(name) }, true);
}

// A press of the user on a page's tab or card: its tab is opened, and the page of that child is shown in its pane. A page whose read failed is read again.
function selectPage(name: string) {
  if (!children.some((c) => c.name === name && c.pendingPage !== null)) return;
  if (pages.get(name)?.error) dropPage(name);
  openPages.add(name);
  syncPaneLayout({ kind: "select", tab: pageTabId(name) }, true);
}

// The × of a child's tab: the tab is hidden, and nothing else is touched (the child, its worktree and its card stay).
function hideTab(name: string) {
  openTabs.delete(name);
  syncPaneLayout(null, false);
}

// The × of a page's tab: the tab is hidden, and the page's mark and card stay.
function hidePage(name: string) {
  openPages.delete(name);
  syncPaneLayout(null, false);
}

// What a page held is forgotten: its element goes out of the pane.
function dropPage(name: string) {
  pages.get(name)?.el?.remove();
  pages.delete(name);
}

// A press of the user on the leader's tab or card: the leader's terminal is shown (and takes the keyboard).
function selectLeader() {
  syncPaneLayout({ kind: "select", tab: LEADER_TAB }, true);
}

// The formation is deselected or the screen is left: the child's terminal is hidden and its reads stop, and the next show places the tab's terminal anew.
export function hideSession() {
  hideTerminals(OWNER);
  shownLeaderHost = undefined;
  shownChildKey = "";
}

// What the heading of the cards of the decision pages that wait says, with their number (the list words it the same, formation-list.ts).
const PAGE_LABEL = "判断待ち";
// Whether the focused pane shows the child's terminal or its decision page.
const viewing = (name: string) => focusedTab(layout) === childTabId(name);
const viewingPage = (name: string) => focusedTab(layout) === pageTabId(name);

// The attribute selector of the control that has the focus, to give it the focus again after a redraw.
function focusSelector(el: HTMLElement | null): string | undefined {
  for (const key of ["child", "page", "pageCard", "pageOrb", "hide", "hidePage", "orb"]) {
    const value = el?.dataset[key];
    if (value) return `[data-${key}="${CSS.escape(value)}"]`;
  }
  return undefined;
}

const MARKS: Record<FormationState, string> = { working: "◐", waiting: "●", done: "✓", planned: "○" };
const STANDBY_MARK = "○";
// A done child that still has its terminal is waiting for the next instruction: drawn as 停止 and kept visible below active children without pressing 「完了 N」 (#1629, #1638).
const isStandby = (c: FormationChild) => c.state === "done" && c.handle !== null;
const viewState = (c: FormationChild) => (isStandby(c) ? "standby" : c.state);

// What a card says of a child, in its two rows: the name (with the agent of a Codex one and the time) and the state (with the last words). The tip of an orb of the compact view says the same.
function cardRows(c: FormationChild, now: number) {
  const planned = c.state === "planned";
  const standby = isStandby(c);
  const row = span("formation-card-row", "");
  const name = span("formation-card-name", c.name);
  row.append(name);
  if (c.agent === "codex") row.append(span("formation-card-agent", c.agent));
  const time = planned ? "" : elapsed(c.atMs, now, c.state === "done");
  if (time !== "") row.append(tag("time", "formation-card-time", time));
  const line = span("formation-card-row", "");
  const label = span("formation-card-state", standby ? STANDBY_LABEL : STATE_LABELS[c.state]);
  label.prepend(tag("i", "formation-dot"));
  line.append(label);
  if (!planned && c.reply) line.append(span("formation-card-msg", c.reply));
  return { row, line, name };
}

// What the record says of a child's talk with the leader (#1085): the direction of its latest message with the leader (`out` is the leader's, `in` is the child's), whether that message is newer than `TALK_MS` (the child is talking now), and its first line and time. A message between two children is not counted. Null while there is none.
interface Talk {
  dir: "out" | "in";
  live: boolean;
  line: string;
  atMs: number;
}
function talkOf(c: FormationChild, formation: string, now: number): Talk | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const out = m.from === formation && m.to === c.name;
    if (!out && !(m.from === c.name && m.to === formation)) continue;
    return { dir: out ? "out" : "in", live: now - m.atMs <= TALK_MS, line: m.line, atMs: m.atMs };
  }
  return null;
}

// The third row of a card that has a talk: while it is live, who talks to whom with three dots that blink; after it stopped, the last line (data from the sender, drawn as text) and its time.
function talkRow(c: FormationChild, talk: Talk): HTMLElement {
  const row = span("formation-card-row formation-card-talk", "");
  row.dataset.dir = talk.dir;
  if (talk.live) {
    row.append(span("formation-talk-label", talk.dir === "out" ? `リーダー → ${c.name}` : `${c.name} → リーダー`));
    const dots = span("formation-talk-dots", "");
    dots.append(tag("i", "", "・"), tag("i", "", "・"), tag("i", "", "・"));
    row.append(dots);
    return row;
  }
  row.classList.add("formation-card-last");
  const at = new Date(talk.atMs);
  row.append(span("formation-card-last-line", talk.line), tag("time", "formation-card-time", `${pad2(at.getHours())}:${pad2(at.getMinutes())}`));
  return row;
}

function card(c: FormationChild, now: number): HTMLLIElement {
  const li = tag("li");
  const state = viewState(c);
  li.dataset.state = state;
  li.dataset.name = c.name;
  const planned = c.state === "planned";
  const node = planned ? tag("div", "formation-card") : tag("button", "formation-card");
  node.dataset.state = state;
  const { row, line, name } = cardRows(c, now);
  node.append(row, line);
  if (c.agent === "codex") {
    li.dataset.agent = c.agent;
    node.dataset.agent = c.agent;
  }
  const talk = talkOf(c, currentFormation() ?? "", now);
  if (talk) {
    node.append(talkRow(c, talk));
    if (talk.live) {
      // The branch from the trunk becomes the arrow, and the frame pulses.
      li.dataset.talk = talk.dir;
      node.dataset.talk = talk.dir;
      li.append(tag("span", "formation-talk"));
    }
  }
  // The menu and its confirmation are anchored on the name, which a redraw of the card does not touch while they are open.
  node.oncontextmenu = (e) => openCardMenu(c, name, e);
  if (closing.has(closingKey(currentFormation() ?? "", c.name))) node.setAttribute("aria-busy", "true");
  if (node instanceof HTMLButtonElement) {
    node.type = "button";
    node.dataset.child = c.name;
    node.setAttribute("aria-pressed", String(viewing(c.name)));
    node.onclick = () => selectChild(c.name);
  }
  li.append(node);
  if (c.state === "done") li.append(closeButton(c, name));
  return li;
}

// The rows of the card of a decision page that waits (A-41): 「判断: {title}」, and under it the child's name and 「開く」. The tip of its orb says the same, without 「開く」.
function pageRows(c: FormationChild, open: boolean) {
  const row = span("formation-card-row", "");
  row.append(span("formation-card-title", `判断: ${c.pendingPage!.title}`));
  const line = span("formation-card-row", "");
  line.append(span("formation-card-name", c.name));
  if (open) line.append(span("formation-card-open", "開く"));
  return { row, line };
}

// The card of a decision page that waits: a button; pressing it opens the page's tab and shows the page.
function pageCard(c: FormationChild): HTMLLIElement {
  const li = tag("li");
  li.dataset.pageOf = c.name;
  const node = tag("button", "formation-card");
  node.type = "button";
  node.dataset.state = "waiting";
  node.dataset.pageCard = c.name;
  node.setAttribute("aria-pressed", String(viewingPage(c.name)));
  node.onclick = () => selectPage(c.name);
  const { row, line } = pageRows(c, true);
  node.append(row, line);
  li.append(node);
  return li;
}

// The children that are told something and have not answered (and are not done): the orbs that are colored and that go up.
const isInstructed = (c: FormationChild) => c.state !== "done" && instructed.includes(c.name);

// The order of the orbs of the compact view; the one place that decides it: the children that were told something first, the newest instruction first (the order of `instructed`), and under them the others in the order of the cards (`flowOrder`).
const compactOrder = (list: FormationChild[]): FormationChild[] => {
  const told = instructed.flatMap((name) => list.filter((c) => c.name === name && isInstructed(c)));
  return [...told, ...flowOrder(list.filter((c) => !told.includes(c)))];
};

// The orb of a child in the compact view: a circle with the first letter of its name, framed in the color of its state (a Codex child's has the blue ground and the tag 「cx」), and its name under it. It selects the child as its card does, and the card's content is its tip.
function orb(c: FormationChild): HTMLLIElement {
  const li = tag("li");
  const planned = c.state === "planned";
  const node = planned ? tag("div", "formation-orb") : tag("button", "formation-orb");
  node.dataset.state = viewState(c);
  node.dataset.orb = c.name;
  if (isInstructed(c)) node.dataset.instructed = "true";
  const codex = c.agent === "codex";
  if (codex) node.dataset.agent = c.agent;
  node.setAttribute("aria-label", codex ? `${c.name} (${c.agent})` : c.name);
  const dot = span("formation-orb-dot", [...c.name][0]?.toUpperCase() ?? "");
  if (codex) dot.append(span("formation-orb-cx", "cx"));
  const name = span("formation-orb-name", c.name);
  node.append(dot, name);
  node.oncontextmenu = (e) => openCardMenu(c, name, e);
  node.onmouseenter = () => showChildTip(c, node);
  node.onmouseleave = hideTip;
  if (closing.has(closingKey(currentFormation() ?? "", c.name))) node.setAttribute("aria-busy", "true");
  if (node instanceof HTMLButtonElement) {
    node.type = "button";
    node.setAttribute("aria-pressed", String(viewing(c.name)));
    node.onclick = () => selectChild(c.name);
    node.onfocus = () => showChildTip(c, node);
    node.onblur = hideTip;
  }
  li.append(node);
  return li;
}

// The orb of a decision page that waits in the compact view: a circle with the mark 「判」 framed in the color of a child that waits, and the child's name under it. It opens the page as its card does, and the card's content is its tip.
function pageOrb(c: FormationChild): HTMLLIElement {
  const li = tag("li");
  const node = tag("button", "formation-orb");
  node.type = "button";
  node.dataset.state = "waiting";
  node.dataset.pageOrb = c.name;
  node.setAttribute("aria-label", `判断: ${c.pendingPage!.title}`);
  node.setAttribute("aria-pressed", String(viewingPage(c.name)));
  node.append(span("formation-orb-dot", "判"), span("formation-orb-name", c.name));
  node.onclick = () => selectPage(c.name);
  node.onmouseenter = () => showPageTip(c, node);
  node.onmouseleave = hideTip;
  node.onfocus = () => showPageTip(c, node);
  node.onblur = hideTip;
  li.append(node);
  return li;
}

// The tip of an orb: the card's two rows in a card, beside the orb. It is one element outside the scrolling body, so that the body does not cut it.
function showTip(content: HTMLElement, anchor: Element) {
  const tip = $("formation-flow-tip");
  tip.replaceChildren(content);
  tip.hidden = false;
  const at = anchor.getBoundingClientRect();
  const high = tip.offsetHeight;
  tip.style.right = `${window.innerWidth - at.left + 8}px`;
  tip.style.top = `${Math.max(8, Math.min(window.innerHeight - high - 8, at.top + at.height / 2 - high / 2))}px`;
}

function hideTip() {
  const tip = $("formation-flow-tip");
  tip.hidden = true;
  tip.replaceChildren();
}

function showChildTip(c: FormationChild, anchor: Element) {
  const shown = tag("div", "formation-card");
  shown.dataset.state = viewState(c);
  const { row, line } = cardRows(c, Date.now());
  shown.append(row, line);
  showTip(shown, anchor);
}

// The tip of the orb of a page: the rows of its card.
function showPageTip(c: FormationChild, anchor: Element) {
  const shown = tag("div", "formation-card");
  shown.dataset.state = "waiting";
  const { row, line } = pageRows(c, false);
  shown.append(row, line);
  showTip(shown, anchor);
}

// The tip of the leader's orb: its card, with the name of the formation and the tag 「リーダー」.
function showLeaderTip() {
  const shown = tag("div", "formation-card");
  const row = span("formation-card-row", "");
  row.append(span("formation-card-name", currentFormation() ?? ""), span("formation-card-role", "リーダー"));
  shown.append(row);
  showTip(shown, $("formation-flow-leader"));
}

// The × of a done child's card: the same close as 「削除」 of the menu of its card.
function closeButton(c: FormationChild, anchor: Element): HTMLButtonElement {
  const button = tag("button", "formation-card-close", "×");
  button.type = "button";
  button.dataset.close = c.name;
  button.setAttribute("aria-label", `${c.name} を閉じる`);
  button.onclick = () => askClose(c, anchor, false);
  return button;
}

// The × of a tab: it only hides the tab.
function hideButton(label: string, attribute: string, name: string, hide: () => void): HTMLButtonElement {
  const button = tag("button", "formation-tab-close", "×");
  button.type = "button";
  button.dataset[attribute] = name;
  button.setAttribute("aria-label", label);
  button.onclick = hide;
  return button;
}

// The tab of the leader: always open, never closable, carrying the waiting mark when the formation's leader waits.
function leaderTab(isSelected: boolean): HTMLSpanElement {
  const waiting = leaderWaiting();
  const wrap = tag("span", "formation-tab");
  wrap.id = "formation-tab-leader";
  wrap.dataset.tab = LEADER_TAB;
  wrap.dataset.state = waiting ? "waiting" : "";
  const main = tag("button", "formation-tab-main");
  main.id = "formation-tab-leader-main";
  main.type = "button";
  main.setAttribute("role", "tab");
  main.setAttribute("aria-selected", String(isSelected));
  main.onclick = selectLeader;
  const mark = span("formation-tab-mark", "●");
  mark.id = "formation-tab-leader-mark";
  mark.hidden = !waiting;
  main.append(mark, span("formation-tab-name", "リーダー"));
  wrap.append(main);
  return wrap;
}

// The tab of a child: the mark of its state and its name, the tag 「codex」 for a Codex child, and a × that hides the tab.
function tab(c: FormationChild, isSelected: boolean): HTMLSpanElement {
  const wrap = tag("span", "formation-tab");
  const standby = isStandby(c);
  wrap.dataset.tab = childTabId(c.name);
  wrap.dataset.state = viewState(c);
  wrap.dataset.name = c.name;
  const mark = span("formation-tab-mark", standby ? STANDBY_MARK : MARKS[c.state]);
  mark.setAttribute("aria-hidden", "true");
  const main = tag("button", "formation-tab-main");
  main.type = "button";
  main.setAttribute("role", "tab");
  main.setAttribute("aria-selected", String(isSelected));
  main.dataset.child = c.name;
  main.onclick = () => selectChild(c.name);
  main.append(mark, span("formation-tab-name", c.name));
  if (c.agent === "codex") main.append(span("formation-tab-effort", c.agent));
  wrap.append(main);
  if (closing.has(closingKey(currentFormation() ?? "", c.name))) wrap.setAttribute("aria-busy", "true");
  wrap.append(hideButton(`${c.name} のタブを閉じる`, "hide", c.name, () => hideTab(c.name)));
  return wrap;
}

// The tab of the decision page of a child: the mark that waits and 「判断: {title}」, and a × that hides the tab.
function pageTab(c: FormationChild, isSelected: boolean): HTMLSpanElement {
  const wrap = tag("span", "formation-tab formation-tab-page");
  wrap.dataset.tab = pageTabId(c.name);
  wrap.dataset.state = "waiting";
  wrap.dataset.pageOf = c.name;
  const main = tag("button", "formation-tab-main");
  main.type = "button";
  main.setAttribute("role", "tab");
  main.setAttribute("aria-selected", String(isSelected));
  main.dataset.page = c.name;
  main.onclick = () => selectPage(c.name);
  const mark = span("formation-tab-mark", MARKS.waiting);
  mark.setAttribute("aria-hidden", "true");
  main.append(mark, span("formation-tab-name", `判断: ${c.pendingPage!.title}`));
  wrap.append(main, hideButton(`判断: ${c.pendingPage!.title} のタブを閉じる`, "hidePage", c.name, () => hidePage(c.name)));
  return wrap;
}

function tabEl(id: string, isSelected: boolean): HTMLElement | null {
  if (id === LEADER_TAB) return leaderTab(isSelected);
  const childName = childOfTab(id);
  if (childName !== null) {
    const c = children.find((x) => x.name === childName);
    return c ? tab(c, isSelected) : null;
  }
  const pageName = pageOfTab(id);
  if (pageName !== null) {
    const c = children.find((x) => x.name === pageName && x.pendingPage !== null);
    return c ? pageTab(c, isSelected) : null;
  }
  return null;
}

function tabKey(id: string, isSelected: boolean): unknown {
  if (id === LEADER_TAB) return [id, isSelected, leaderWaiting()];
  const childName = childOfTab(id);
  if (childName !== null) {
    const c = children.find((x) => x.name === childName);
    return [id, isSelected, c ? viewState(c) : null, c?.agent ?? null, closing.has(closingKey(currentFormation() ?? "", childName))];
  }
  const pageName = pageOfTab(id);
  if (pageName !== null) {
    const c = children.find((x) => x.name === pageName);
    return [id, isSelected, c?.pendingPage?.title ?? null];
  }
  return [id, isSelected];
}

function buildTreeModel(node: PaneNode): FormationTreeModel {
  if (node.kind === "split") {
    return { kind: "split", direction: node.direction, children: node.children.map(buildTreeModel), sizes: node.sizes };
  }
  const isPage = pageOfTab(node.selected) !== null;
  return {
    kind: "pane",
    pane: {
      id: node.id,
      key: JSON.stringify(node.tabs.map((id) => tabKey(id, id === node.selected))),
      tabs: () => node.tabs.flatMap((id) => tabEl(id, id === node.selected) ?? []),
      focused: node.id === layout.focus,
      terminal: !isPage,
      page: isPage,
    },
  };
}

function drawPanes() {
  const rootNode = layout.root ?? { kind: "pane" as const, id: "p1", tabs: [LEADER_TAB], selected: LEADER_TAB };
  const drawn = drawFormationTree(buildTreeModel(rootNode));
  termHosts = drawn.termHosts;
  pageHosts = drawn.pageHosts;
}

const showDone = () => doneShown.has(currentFormation() ?? "");

// The order of the cards, the orbs and the tabs, the one place that decides it: 作業中 first, then 承認待ち, then 予定, then 停止 (standby: done with handle), then the stopped done ones that are shown; the order of the read stays inside each.
const flowRank = (c: FormationChild) => (c.state === "working" ? 0 : c.state === "waiting" ? 1 : c.state === "planned" ? 2 : isStandby(c) ? 3 : 4);
function flowOrder(list: FormationChild[]): FormationChild[] {
  return list.map((c, i) => ({ c, i })).sort((a, b) => flowRank(a.c) - flowRank(b.c) || a.i - b.i).map(({ c }) => c);
}

// Whether the card of `c` is drawn: active, planned and standby children are always shown; a stopped done child's (no handle) only while the chip 「完了 N」 is pressed.
const isShown = (c: FormationChild) => c.state !== "done" || isStandby(c) || showDone();

// The chip 「完了 N」 in the heading: counts the stopped done children (hidden until pressed); none while there are none; pressed, their cards are shown.
function drawDoneChip() {
  const chip = $("formation-flow-done");
  const done = children.filter((c) => c.state === "done" && !isStandby(c)).length;
  chip.hidden = done === 0;
  // The compact view has the room of a short chip: the mark and the number, with the words as its name.
  chip.textContent = compact ? `✓${done}` : `完了 ${done}`;
  if (compact) chip.setAttribute("aria-label", `完了 ${done}`);
  else chip.removeAttribute("aria-label");
  chip.setAttribute("aria-pressed", String(showDone()));
}

// What of a child's talk the card draws, for the key that decides whether the cards are drawn again.
function talkKey(c: FormationChild, now: number) {
  const talk = talkOf(c, currentFormation() ?? "", now);
  return talk === null ? [] : [talk.dir, talk.live, talk.line, talk.atMs];
}

function draw(focus = false) {
  const now = Date.now();
  drawNotices();
  if (watching === "list") return;
  // The selection first: a read may close a tab and so move it, and the tabs and the cards mark it.
  if (watching === "flow") syncSelection();
  drawPanes();
  syncPages();
  if (watching === "flow") showVisibleTerminals(focus);
  // The tab that is shown may be a child's: the count of the sidebar button follows it.
  drawBadge();
  const active = focusedTab(layout) ?? LEADER_TAB;
  const isLeader = active === LEADER_TAB;
  $("formation-flow-root").setAttribute("aria-pressed", String(isLeader));
  $("formation-flow-leader").setAttribute("aria-pressed", String(isLeader));
  $("formation-flow").dataset.compact = String(compact);
  $("formation-flow-size").setAttribute("aria-pressed", String(compact));
  const waiting = children.filter((c) => c.pendingPage !== null);
  $("formation-flow-root").hidden = compact;
  $("formation-flow-list").hidden = compact;
  $("formation-flow-pages").hidden = compact || waiting.length === 0;
  $("formation-flow-compact").hidden = !compact;
  drawDoneChip();
  const key = JSON.stringify([compact, active, [...closing], showDone(), children.map((c) => [c.name, viewState(c), c.state === "planned" ? "" : elapsed(c.atMs, now, c.state === "done"), c.reply, c.pendingPage?.title ?? null, ...talkKey(c, now)]), instructed]);
  if (key === treeKey) return;
  treeKey = key;
  // The cards are drawn again in place: the scroll and the focus stay where they were.
  const body = $("formation-flow-body");
  const top = body.scrollTop;
  const list = $("formation-flow-list");
  const orbs = $("formation-flow-orbs");
  const box = compact ? orbs : list;
  const pageBox = $(compact ? "formation-flow-page-orbs" : "formation-flow-page-list");
  const focused = focusSelector(body.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null);
  const shown = children.filter(isShown);
  const before = compact ? orbTops() : new Map<string, number>();
  hideTip();
  if (compact) {
    list.replaceChildren();
    $("formation-flow-page-list").replaceChildren();
    pageBox.replaceChildren(...waiting.map(pageOrb));
    orbs.replaceChildren(...compactOrder(shown).map(orb));
  } else {
    orbs.replaceChildren();
    pageBox.replaceChildren(...waiting.map(pageCard));
    $("formation-flow-page-orbs").replaceChildren();
    $("formation-flow-pages-title").textContent = `${PAGE_LABEL} ${waiting.length}`;
    list.replaceChildren(...flowOrder(shown).map((c) => card(c, now)));
  }
  $("formation-flow-arrow").toggleAttribute("hidden", shown.length === 0);
  body.scrollTop = top;
  if (compact) glide(before);
  if (focused) (box.querySelector<HTMLElement>(focused) ?? pageBox.querySelector<HTMLElement>(focused))?.focus({ preventScroll: true });
  // A selection that moved is brought into the view of the cards and the tabs; the focus stays where it was.
  if (active !== scrolledTo) {
    scrolledTo = active;
    (pageOfTab(active) === null ? box : pageBox).querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    $("formation-panes").querySelector<HTMLElement>(`.formation-pane[data-focused="true"] [aria-selected="true"]`)?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
}

// Where each orb of the compact view is now (the top of its `li`, by the child's name), to slide the orbs from there when they are drawn again in another order.
function orbTops(): Map<string, number> {
  const tops = new Map<string, number>();
  for (const orb of $("formation-flow-orbs").querySelectorAll<HTMLElement>("[data-orb]")) tops.set(orb.dataset.orb!, orb.parentElement!.getBoundingClientRect().top);
  return tops;
}

// The orbs that moved slide from where they were to where they are (FLIP); an orb that is new, or that did not move, does not. The slide is left out while the system asks for less motion.
function glide(before: Map<string, number>) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const orb of $("formation-flow-orbs").querySelectorAll<HTMLElement>("[data-orb]")) {
    const from = before.get(orb.dataset.orb!);
    if (from === undefined) continue;
    const li = orb.parentElement!;
    const moved = from - li.getBoundingClientRect().top;
    if (moved !== 0) li.animate([{ transform: `translateY(${moved}px)` }, { transform: "translateY(0)" }], { duration: GLIDE_MS, easing: "ease-out" });
  }
}

// Whether the compact view was chosen last time; a storage that cannot be read gives the standard view.
function readCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

function saveCompact() {
  try {
    localStorage.setItem(COMPACT_KEY, compact ? "1" : "0");
  } catch {
    // The view stays as chosen until the app ends.
  }
}

export function initFormationFlow() {
  compact = readCompact();
  initFormationPaneTree($("formation-panes"), {
    focus: (pane) => {
      if (layout.focus !== pane) syncPaneLayout({ kind: "focus", pane }, true);
    },
    move: (tabId, pane, edge) => syncPaneLayout({ kind: "move", tab: tabId, pane, edge }, true),
    resize: (before, after, share) => syncPaneLayout({ kind: "resize", before, after, share }, false),
    menu: openTabMenu,
  });
  $("formation-flow-root").onclick = selectLeader;
  const leader = $("formation-flow-leader");
  leader.onclick = selectLeader;
  leader.onmouseenter = showLeaderTip;
  leader.onmouseleave = hideTip;
  leader.onfocus = showLeaderTip;
  leader.onblur = hideTip;
  $("formation-flow-size").onclick = () => {
    compact = !compact;
    saveCompact();
    // The compact view reads who was told something and the standard view the messages, and each forgets what the other read.
    if (!compact) instructed = [];
    else messages = [];
    draw();
    if (watching === "flow") void read();
  };
  $("formation-flow-done").onclick = () => {
    const formation = currentFormation() ?? "";
    if (!doneShown.delete(formation)) doneShown.add(formation);
    draw();
  };
  drawRoot();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && watching !== null) void read();
  });
  draw();
}
