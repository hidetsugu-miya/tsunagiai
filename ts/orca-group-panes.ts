// The split layout of the group tab panes on the Orca development screen (A-57, A-58), persisted in `orca-group-panes.json` via `orca_group_panes`.
// Mirrors `ts/orca-panes.ts` for the outer group-pane tree: serialized IPC calls (latest wins), optimistic local updates for focus / select / reorder / resize, and fallback reconciliation on error.
import type { PaneLayout } from "./bindings/PaneLayout";
import type { PaneNode } from "./bindings/PaneNode";
import type { PaneOp } from "./bindings/PaneOp";
import { invoke } from "./ipc.js";
import { focusedTab, MIN_SHARE, type PaneInfo, panesOf } from "./orca-panes.js";
import { popoutsAnswered } from "./orca-popout.js";

let layout: PaneLayout | null = null;
let asked: string | null = null;
let latest = 0;
let chain: Promise<void> = Promise.resolve();

export const groupLayout = () => layout;
export const groupPanesOf = (node: PaneNode | null): PaneInfo[] => panesOf(node);
export const focusedGroupTab = (l: PaneLayout | null = layout): string | null => focusedTab(l);

const askedWith = (ids: string[]) => ids.join("\n");
export const needsGroupSync = (ids: string[]) => asked !== askedWith(ids);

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

export function applyGroupLocal(op: PaneOp) {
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

function reconcileFallback(prev: PaneLayout | null, shown: string[]): PaneLayout {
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

export function syncGroupPanes(tabs: () => string[] | null, op: PaneOp | null, done: (next: PaneLayout) => void, fail: (e: unknown) => void) {
  const now = tabs();
  if (now === null) return;
  const mine = ++latest;
  asked = askedWith(now);
  chain = chain.then(async () => {
    await popoutsAnswered();
    const next = tabs();
    if (next === null) return;
    asked = askedWith(next);
    try {
      const answered = await invoke("orca_group_panes", { tabs: next, op });
      if (latest === mine) {
        layout = answered;
        done(answered);
      }
    } catch (e) {
      if (latest === mine) {
        layout = reconcileFallback(layout, next);
        done(layout);
      }
      fail(e);
    }
  });
}
