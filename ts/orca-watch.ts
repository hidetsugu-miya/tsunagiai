// A watch that is ready takes the place of the clock for the files and the tree of its worktree, except under `node_modules` and `.git`, which Orca does not watch. The differences and the marks of the tree (A-39) stay on the clock, because a commit moves HEAD with no word of Orca's.
import type { OrcaFilesEvent } from "./bindings/OrcaFilesEvent";
import { periodMs } from "./e2e-timers.js";
import { invoke } from "./ipc.js";
import { diffWorktrees, rereadDiffs } from "./orca-diff.js";
import { editorWorktrees, rereadEditors } from "./orca-editor.js";
import { rereadTree, treeWatch } from "./orca-files.js";

interface Watch {
  target: string | null;
  path: string;
  generation: number;
  ready: boolean;
  at: number;
  paths: Set<string>;
  directories: Set<string>;
  timer: number | null;
}

// The shortest time between two reads that the changes of a worktree ask for: a build writes without a pause.
const EVERY_MS = 1000;

const watches = new Map<string, Watch>();
let lastGeneration = 0;
let held = "";

const keyOf = (target: string | null, path: string) => `${target ?? ""}\n${path}`;

export const watchReady = (target: string | null, path: string) => watches.get(keyOf(target, path))?.ready === true;

// Orca does not watch `.git` or `node_modules` (A-12), so the clock reads them even while the watch is ready.
export const unwatched = (relative: string) => /(^|\/)(\.git|node_modules)(\/|$)/.test(relative);

function reread(target: string | null, path: string, touched: (absolute: string) => boolean, changed: string[] | null) {
  rereadEditors(target, path, touched);
  rereadDiffs(target, path, touched);
  const tree = treeWatch();
  if (tree === null || tree.target !== target || tree.path !== path) return;
  const base = path.replace(/\/+$/, "");
  // A path outside the worktree cannot be placed in the tree, so then all of it is read.
  rereadTree(changed?.every((p) => p.startsWith(`${base}/`)) ? changed.map((p) => p.slice(base.length + 1)) : null);
}

function stop(watch: Watch) {
  if (watch.timer !== null) clearTimeout(watch.timer);
  watch.timer = null;
  watch.paths.clear();
  watch.directories.clear();
}

function flush(watch: Watch) {
  const paths = [...watch.paths];
  const directories = [...watch.directories];
  stop(watch);
  watch.at = Date.now();
  reread(watch.target, watch.path, touching(watch.path, paths, directories), paths);
}

// A deleted path may have been a folder, so everything under it matches. A path outside the worktree (Orca names the real path of a link) cannot be matched, so every file of the worktree is read.
export function touching(root: string, paths: string[], directories: string[]): (absolute: string) => boolean {
  const base = root.replace(/\/+$/, "");
  if (paths.some((p) => !p.startsWith(`${base}/`))) return () => true;
  const named = new Set(paths);
  return (absolute) => named.has(absolute) || directories.some((d) => absolute.startsWith(`${d}/`));
}

function open(target: string | null, path: string) {
  const watch: Watch = { target, path, generation: ++lastGeneration, ready: false, at: 0, paths: new Set(), directories: new Set(), timer: null };
  watches.set(keyOf(target, path), watch);
  const channel = new window.__TAURI__.core.Channel<OrcaFilesEvent>();
  channel.onmessage = (event) => {
    if (watches.get(keyOf(target, path)) !== watch) return;
    if (event.kind === "ready") {
      watch.ready = true;
      stop(watch);
      // What changed before the watch was set is not told: everything is read once.
      reread(target, path, () => true, null);
    } else if (event.kind === "changed") {
      for (const p of event.paths) watch.paths.add(p);
      for (const d of event.directories) watch.directories.add(d);
      if (watch.timer !== null) return;
      const wait = watch.at + periodMs("orcaWatch", EVERY_MS) - Date.now();
      if (wait <= 0) flush(watch);
      else
        watch.timer = window.setTimeout(() => {
          if (watches.get(keyOf(target, path)) === watch) flush(watch);
        }, wait);
    } else {
      watch.ready = false;
      stop(watch);
    }
  };
  invoke("orca_stream_files", { environment: target, path, generation: watch.generation, channel }).catch(() => {
    if (watches.get(keyOf(target, path)) === watch) watch.ready = false;
  });
}

export function syncFileWatches(visible: boolean, streams: (target: string | null) => boolean) {
  const tree = treeWatch();
  const shown = visible ? [...editorWorktrees(), ...diffWorktrees(), ...(tree === null ? [] : [tree])].filter((w) => streams(w.target)) : [];
  const needed = shown.map((w) => keyOf(w.target, w.path)).join("\0");
  if (needed === held) return;
  held = needed;
  const wanted = new Map(shown.map((w) => [keyOf(w.target, w.path), w]));
  for (const [key, watch] of [...watches]) {
    if (wanted.has(key)) continue;
    stop(watch);
    watches.delete(key);
    invoke("orca_stream_files_close", { environment: watch.target, path: watch.path, generation: watch.generation }).catch(() => {});
  }
  for (const [key, w] of wanted) if (!watches.has(key)) open(w.target, w.path);
}
