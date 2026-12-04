// The layouts of the work pane of the Orca screen (A-17): for each project, kept under where the project's row is (`environment`: null for this machine, else the name of the saved environment), the panes with their tabs, as Rust holds and saves them (`orca_panes`).
// This module keeps what Rust answered, so the screen draws at once; it sends the tabs the screen shows (and, apart, the ones it has in a window of its own) with every call (Rust mends the saved layout against them), and an operation of the user.
// With the tabs it sends the Orca handle of each tab that has a terminal, and the handles of the tabs of the call before that worked: a terminal that changed kind (a plain one where Claude starts, or the other way round) has a new tab id and the same handle, and Rust keeps its place.
// The calls go one at a time, in the order they were made, and only the latest answer of a project is taken, so an older answer never replaces a newer one.
// Selecting a tab, pressing a pane or releasing a divider is also made here at once, before Rust's answer, so the screen follows the press and a divider does not go back while Rust answers.
import type { PaneLayout } from "./bindings/PaneLayout";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import { invoke } from "./ipc.js";
import { popoutsAnswered } from "./orca-popout.js";

// A pane with its tabs in order and the one selected, as the layout holds it.
export type PaneInfo = Extract<PaneNode, { kind: "pane" }>;

// The tabs a project shows: their ids, the ids of its tabs that are in a window of their own (they keep their place in the saved layout and are left out of the layout answered), and the Orca handle of each one that has a terminal.
export interface PaneTabs {
  ids: string[];
  away: string[];
  handles: Record<string, string>;
}

// The layouts answered, by environment and project; the tabs each project's layout was last asked for; the number of the latest call of each project.
const layouts = new Map<string, PaneLayout>();
const asked = new Map<string, string>();
// The handles of the tabs of each project's last call that worked.
const known = new Map<string, Record<string, string>>();
const latest = new Map<string, number>();
let issued = 0;
let chain: Promise<void> = Promise.resolve();

const keyOf = (environment: string | null, project: string) => JSON.stringify([environment, project]);

export const layoutOf = (environment: string | null, project: string) => layouts.get(keyOf(environment, project)) ?? null;

// The panes of a layout, left to right and top to bottom.
export function panesOf(node: PaneNode | null): PaneInfo[] {
  if (node === null) return [];
  return node.kind === "pane" ? [node] : node.children.flatMap(panesOf);
}

// The tab shown in the pane that has the focus, null with no panes.
export function focusedTab(layout: PaneLayout | null) {
  const panes = panesOf(layout?.root ?? null);
  return (panes.find((p) => p.id === layout?.focus) ?? panes[0])?.selected ?? null;
}

// The tab among `tabs` that a tab id of the layout means: the one with that id, else (a terminal that changed kind has a new tab id and the same handle, and Rust's answer with the new id has not come yet) the one with the handle the id had in the last call that worked, or the one a plain tab id carries (`orca:{handle}`).
export function findTab<T extends { id: string; handle: string | null }>(environment: string | null, project: string, tabs: T[], id: string): T | undefined {
  const exact = tabs.find((t) => t.id === id);
  if (exact) return exact;
  const handle = known.get(keyOf(environment, project))?.[id] ?? (id.startsWith("orca:") ? id.slice("orca:".length) : undefined);
  return handle === undefined ? undefined : tabs.find((t) => t.handle === handle);
}

// What a call was made with, to tell a later one that differs: the tabs, and which of them are in a window.
const askedWith = (ids: string[], away: string[]) => `${ids.join("\n")}\n\n${away.join("\n")}`;

// Whether the layout of the project was not asked for with exactly these tabs (and these in a window) yet.
export const needsSync = (environment: string | null, project: string, ids: string[], away: string[]) => asked.get(keyOf(environment, project)) !== askedWith(ids, away);

// The least share of its split that a divider leaves a node: `MIN_SHARE` of `orca_panes.rs`.
export const MIN_SHARE = 0.1;

// Sets the shares of the two nodes beside a divider, as `resize` of `orca_panes.rs` does: the node that holds the pane `before` and the next one, which holds `after`, in the deepest split that holds both. A divider that is not there changes nothing.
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

// Makes a press (a pane gets the focus, a tab is selected in its pane), a tab reorder within its pane, or the release of a divider (the two nodes beside it take their shares) on the layout held, as Rust will: nothing changes when the layout does not hold the tab, the pane or the divider.
export function applyLocal(environment: string | null, project: string, op: PaneOp) {
  const layout = layouts.get(keyOf(environment, project));
  if (!layout || op.kind === "move" || op.kind === "placeRight") return;
  if (op.kind === "resize") {
    resizeLocal(layout.root, op.before, op.after, op.share);
    return;
  }
  const panes = panesOf(layout.root);
  if (op.kind === "reorder") {
    if (op.before === op.tab) return;
    const pane = panes.find((p) => p.id === op.pane);
    if (!pane) return;
    const from = pane.tabs.indexOf(op.tab);
    if (from < 0) return;
    if (op.before !== null) {
      if (!pane.tabs.includes(op.before)) return;
      pane.tabs.splice(from, 1);
      pane.tabs.splice(pane.tabs.indexOf(op.before), 0, op.tab);
    } else {
      pane.tabs.splice(from, 1);
      pane.tabs.push(op.tab);
    }
    return;
  }
  const pane = op.kind === "focus" ? panes.find((p) => p.id === op.pane) : panes.find((p) => p.tabs.includes(op.tab));
  if (!pane) return;
  if (op.kind === "select") pane.selected = op.tab;
  layout.focus = pane.id;
}

// Reconciles the previous layout against `shown` when `orca_panes` fails: keeps the existing split structure and ratios (pruning tabs that left, collapsing empty panes, and appending new tabs to the focused pane), falling back to one pane `p1` only when there is no existing layout or none of its tabs remain.
function reconcileFallback(prev: PaneLayout | undefined, shown: string[]): PaneLayout {
  const first = shown[0];
  if (first === undefined) return { root: null, focus: null };
  const single = (): PaneLayout => ({ root: { kind: "pane", id: "p1", tabs: shown, selected: first }, focus: "p1" });
  if (!prev?.root) return single();
  const shownSet = new Set(shown);
  const seen = new Set<string>();
  const prune = (node: PaneNode): PaneNode | null => {
    if (node.kind === "pane") {
      const tabs = node.tabs.filter((t) => {
        if (!shownSet.has(t) || seen.has(t)) return false;
        seen.add(t);
        return true;
      });
      if (tabs.length === 0) return null;
      return { kind: "pane", id: node.id, tabs, selected: tabs.includes(node.selected) ? node.selected : tabs[0] };
    }
    const raw = node.sizes.length === node.children.length ? node.sizes : node.children.map(() => 1 / node.children.length);
    const flat: PaneNode[] = [];
    const flatSizes: number[] = [];
    node.children.forEach((child, i) => {
      const c = prune(child);
      if (c === null) return;
      if (c.kind === "split" && c.direction === node.direction) {
        flatSizes.push(...c.sizes.map((s) => s * raw[i]));
        flat.push(...c.children);
      } else {
        flat.push(c);
        flatSizes.push(raw[i]);
      }
    });
    if (flat.length === 0) return null;
    if (flat.length === 1) return flat[0];
    const sum = flatSizes.reduce((a, b) => a + b, 0);
    return { kind: "split", direction: node.direction, children: flat, sizes: sum > 0 ? flatSizes.map((s) => s / sum) : flat.map(() => 1 / flat.length) };
  };
  const root = prune(prev.root);
  if (root === null) return single();
  const panes = panesOf(root);
  const focus = panes.some((p) => p.id === prev.focus) ? prev.focus! : panes[0].id;
  const missing = shown.filter((t) => !seen.has(t));
  if (missing.length > 0) panes.find((p) => p.id === focus)?.tabs.push(...missing);
  return { root, focus };
}

// Asks Rust for the layout of the project with the tabs that `tabs` gives when the call is made (null: the screen no longer shows that project's tabs, so nothing is asked), after `op` when there is one.
// `done` runs once the layout held changed, and `fail` with the message of a call that failed (keeping any existing split layout reconciled against the live tabs, else falling back to one pane until the next call that works).
export function syncPanes(environment: string | null, project: string, tabs: () => PaneTabs | null, op: PaneOp | null, done: () => void, fail: (e: unknown) => void) {
  const key = keyOf(environment, project);
  const now = tabs();
  if (now === null) return;
  const mine = ++issued;
  latest.set(key, mine);
  asked.set(key, askedWith(now.ids, now.away));
  chain = chain.then(async () => {
    // The windows that Rust made again at the start are taken first, so the call says which tabs are away (`popoutsAnswered`).
    await popoutsAnswered();
    const next = tabs();
    if (next === null) return;
    const { ids, away, handles } = next;
    asked.set(key, askedWith(ids, away));
    try {
      const layout = await invoke("orca_panes", { environment, project, tabs: ids, away, handles, was: known.get(key) ?? {}, op });
      known.set(key, handles);
      if (latest.get(key) === mine) {
        layouts.set(key, layout);
        done();
      }
    } catch (e) {
      if (latest.get(key) === mine) {
        const shown = ids.filter((id) => !away.includes(id));
        layouts.set(key, reconcileFallback(layouts.get(key), shown));
        done();
      }
      fail(e);
    }
  });
}
