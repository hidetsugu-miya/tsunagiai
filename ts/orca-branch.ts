import type { OrcaGitWorktree } from "./bindings/OrcaGitWorktree";
import type { OrcaRemoteBranch } from "./bindings/OrcaRemoteBranch";
import { tag } from "./dom.js";
import { BRANCH_SVG, CHECK_SVG, CLOUD_SVG, DOWN_SVG, FOLDER_SVG } from "./icons.js";
import { periodMs } from "./e2e-timers.js";
import { invoke } from "./ipc.js";
import { closeMenu, showMenu } from "./menu.js";
import { toast } from "./toast.js";
import { showFailure } from "./error-card.js";

export interface BranchContext {
  target: string | null;
  path: string;
  repo: string;
  branch: string;
}

const SEARCH_MS = 250;

// Rust puts the ones picked last first in the answer to an empty text (`orca_branch_used`), so these are the first of the answer as it comes.
const REMOTE_FIRST = 5;

const WORKTREES_MS = 10_000;

// There is no timer: an entry out of its time is dropped when a list opens, and a switch drops its own.
const worktreeReads = new Map<string, { at: number; read: Promise<OrcaGitWorktree[]> }>();
const worktreesKey = (here: BranchSource) => JSON.stringify([here.target, here.repo]);

function heldWorktrees(here: BranchSource) {
  const limit = periodMs("orcaClock", WORKTREES_MS);
  const now = Date.now();
  for (const [key, held] of worktreeReads) {
    if (now - held.at >= limit) worktreeReads.delete(key);
  }
  return worktreeReads.get(worktreesKey(here));
}

function readWorktrees(here: BranchSource, told: (worktrees: OrcaGitWorktree[]) => void) {
  const held = heldWorktrees(here);
  if (held !== undefined) return held.read;
  const key = worktreesKey(here);
  const read = invoke("orca_git_worktrees", { repo: here.repo, environment: here.target }).then((worktrees) => {
    told(worktrees);
    return worktrees;
  });
  const entry = { at: Date.now(), read };
  worktreeReads.set(key, entry);
  read.catch(() => {
    if (worktreeReads.get(key) === entry) worktreeReads.delete(key);
  });
  return read;
}

async function switchTo(here: BranchContext, kind: "local" | "remote", name: string, switched: (branch: string) => void) {
  let branch: string;
  try {
    const done = await invoke("orca_switch_branch", { path: here.path, kind, name, environment: here.target });
    if (done.warning !== null) toast(`${done.branch} に切り替えました: ${done.warning}`);
    branch = done.branch;
  } catch (e) {
    showFailure("orca-branch", e);
    return;
  }
  switched(branch);
}

let openPop: HTMLElement | null = null;

export interface BranchSource {
  target: string | null;
  path: string;
  repo: string;
}

export interface PickedBranch {
  kind: "local" | "remote";
  name: string;
  localName: string;
}

export interface BranchListOptions {
  current: (kind: "local" | "remote", name: string, checkedOut: boolean) => boolean;
  // A branch another worktree has checked out cannot be picked (git cannot check it out twice).
  refuseInUse: boolean;
  // The local branch the folder being read has checked out cannot be picked either (a new worktree cannot check it out beside that folder).
  refuseCurrent?: boolean;
  top?: { label: string; current: boolean; pick: () => void };
  pickCurrent: boolean;
  pick: (branch: PickedBranch) => void;
  worktrees?: { current: string; pick: (worktree: OrcaGitWorktree) => void; read: (worktrees: OrcaGitWorktree[]) => void };
}

export function closeBranchDialog() {
  if (openPop?.isConnected) closeMenu();
}

export function openBranchDialog(anchor: Element, here: BranchContext, switched: (branch: string) => void, pickWorktree: (worktree: OrcaGitWorktree) => void, worktreesRead: (worktrees: OrcaGitWorktree[]) => void) {
  openBranchList(anchor, here, {
    current: (_kind, _name, checkedOut) => checkedOut,
    refuseInUse: true,
    pickCurrent: false,
    pick: (b) =>
      void switchTo(here, b.kind, b.name, (branch) => {
        // The branch of the worktree changed, so the worktrees held are stale.
        worktreeReads.delete(worktreesKey(here));
        switched(branch);
      }),
    worktrees: { current: here.path, pick: pickWorktree, read: worktreesRead },
  });
}

export function openBranchList(anchor: Element, here: BranchSource, options: BranchListOptions) {
  const pop = tag("div", "menu orca-dest-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "ブランチ");
  const filter = tag("input");
  filter.setAttribute("aria-label", "ブランチを絞り込む");
  filter.placeholder = "ブランチを絞り込む";
  filter.autocomplete = "off";
  const list = tag("div", "orca-dest-list");
  // A section keeps its rows between the typing: the filter only hides them, and a row is made again only when its answer comes.
  const makeSection = (title: string, icon: string, limit: number | null, none = "該当するブランチがありません") => {
    const mark = tag("span", "orca-dest-icon");
    mark.innerHTML = icon;
    const count = tag("span", "orca-dest-count");
    count.hidden = true;
    const head = tag("p", "orca-dest-sec");
    head.append(mark, tag("span", "orca-dest-name", title), count);
    const box = tag("div");
    const section = tag("div", "orca-dest-section");
    section.append(head, box);
    const label = tag("span");
    const chevron = tag("span", "orca-dest-chev");
    chevron.innerHTML = DOWN_SVG;
    const toggle = tag("button", "orca-dest-more-btn");
    toggle.type = "button";
    toggle.append(label, chevron);
    const more = tag("div", "orca-dest-more");
    more.hidden = true;
    more.append(toggle);
    const s = { section, box, count, more, toggle, label, limit, expanded: false, rows: [] as HTMLElement[], none: tag("p", "empty", none), answered: false, failed: false };
    toggle.onclick = () => {
      s.expanded = !s.expanded;
      narrow();
    };
    return s;
  };
  if (options.top) {
    const top = tag("button", "orca-branch-row", options.top.label);
    top.type = "button";
    top.setAttribute("aria-current", String(options.top.current));
    top.onclick = () => {
      closeMenu();
      options.top?.pick();
    };
    list.prepend(top);
  }
  const localSection = makeSection("ローカル", BRANCH_SVG, null);
  const remoteSection = makeSection("リモート", CLOUD_SVG, REMOTE_FIRST);
  list.append(localSection.section, remoteSection.section);
  // The worktrees are above the branches, and the section is put in the list when its answer has a worktree or failed, so that a project with none draws no heading.
  const worktreeSection = makeSection("worktree", FOLDER_SVG, null, "該当する worktree がありません");
  const sections = options.worktrees ? [worktreeSection, localSection, remoteSection] : [localSection, remoteSection];

  const row = (kind: "local" | "remote", name: string, localName: string, current: boolean, inUse: boolean) => {
    const b = tag("button", "orca-branch-row");
    b.type = "button";
    b.dataset.kind = kind;
    b.dataset.name = name;
    b.setAttribute("aria-current", String(current));
    b.disabled = options.refuseInUse && inUse;
    b.append(tag("span", "", name));
    if (current) {
      const mark = tag("span", "orca-branch-mark");
      mark.innerHTML = CHECK_SVG;
      b.append(mark);
    }
    b.onclick = () => {
      closeMenu();
      if (current && !options.pickCurrent) return;
      // Remembered for the order of the remote rows (the first five are the ones picked last). It changes nothing but that order, so a failure neither stops the pick nor is shown.
      if (kind === "remote") invoke("orca_branch_used", { repo: here.repo, name, environment: here.target }).catch(() => {});
      options.pick({ kind, name, localName });
    };
    return b;
  };
  const worktreeRow = (w: OrcaGitWorktree) => {
    const current = w.path.replace(/\/+$/, "") === (options.worktrees?.current ?? "").replace(/\/+$/, "");
    const b = tag("button", "orca-branch-row");
    b.type = "button";
    b.dataset.kind = "worktree";
    b.dataset.name = w.name;
    b.dataset.path = w.path;
    b.dataset.search = `${w.name} ${w.gitBranch}`;
    b.setAttribute("aria-current", String(current));
    const tail = tag("span", "orca-wt-tail");
    if (w.gitBranch !== "") tail.append(tag("span", "orca-wt-branch", w.gitBranch));
    if (w.gitOnly) tail.append(tag("span", "chip orca-wt-git", "git"));
    if (current) {
      const mark = tag("span", "orca-branch-mark");
      mark.innerHTML = CHECK_SVG;
      tail.append(mark);
    }
    b.append(tag("span", "", w.name), tail);
    b.onclick = () => {
      closeMenu();
      if (!current) options.worktrees?.pick(w);
    };
    return b;
  };
  const narrow = () => {
    const q = filter.value.trim().toLowerCase();
    for (const s of sections) {
      if (q !== "") s.expanded = false;
      const limit = s.limit ?? Infinity;
      const cap = q === "" && !s.expanded ? limit : Infinity;
      let matched = 0;
      let shown = 0;
      for (const r of s.rows) {
        const hit = (r.dataset.search ?? r.dataset.name ?? "").toLowerCase().includes(q);
        if (hit) matched++;
        r.hidden = !hit || matched > cap;
        if (!r.hidden) shown++;
      }
      const listed = s.answered && !s.failed;
      s.count.hidden = !listed;
      s.count.textContent = String(matched);
      s.none.hidden = !(listed && shown === 0);
      s.more.hidden = !(listed && q === "" && matched > limit);
      s.toggle.setAttribute("aria-expanded", String(s.expanded));
      s.label.textContent = s.expanded ? "たたむ" : `ほか ${matched - limit} 件を表示`;
    }
  };
  const fill = (s: typeof localSection, rows: HTMLElement[], error: string | null) => {
    s.rows = rows;
    s.answered = true;
    s.failed = error !== null;
    if (error !== null) showFailure("orca-branch", error);
    s.box.replaceChildren(...(error !== null ? [] : [...rows, ...(s.limit === null ? [] : [s.more]), s.none]));
    if (s === worktreeSection && !s.section.isConnected && (error !== null || rows.length > 0)) list.prepend(s.section);
    narrow();
  };

  // The remote branches are asked for one text at a time: a text typed while one is asked for waits, and only the last of them is asked for.
  let asking = false;
  let again = false;
  const searchRemote = async () => {
    if (asking) {
      again = true;
      return;
    }
    asking = true;
    do {
      again = false;
      let next: OrcaRemoteBranch[] = [];
      let error: string | null = null;
      try {
        next = await invoke("orca_remote_branches", { path: here.path, repo: here.repo, query: filter.value.trim(), environment: here.target });
      } catch (e) {
        error = String(e);
      }
      if (!pop.isConnected) break;
      if (!again) fill(remoteSection, next.map((b) => row("remote", b.name, b.localName, options.current("remote", b.name, false), false)), error);
    } while (again);
    asking = false;
  };
  let timer = 0;
  filter.oninput = () => {
    narrow();
    clearTimeout(timer);
    timer = window.setTimeout(() => pop.isConnected && void searchRemote(), SEARCH_MS);
  };

  pop.append(filter, list);
  showMenu(anchor, pop);
  openPop = pop;
  filter.focus();
  void searchRemote();
  // The branches are drawn first: the worktrees are asked for when the local branches have answered, so that the read of them (a process and a call to Orca) does not hold the rows back. A read held is drawn at once.
  const local = invoke("orca_local_branches", { path: here.path, environment: here.target }).then(
    (read) => pop.isConnected && fill(localSection, read.map((b) => row("local", b.name, b.name, options.current("local", b.name, b.current), b.inUse || (options.refuseCurrent === true && b.current))), null),
    (e) => pop.isConnected && fill(localSection, [], String(e)),
  );
  const worktrees = options.worktrees;
  if (worktrees) {
    const showWorktrees = () => {
      if (!pop.isConnected) return;
      readWorktrees(here, worktrees.read).then(
        (read) => pop.isConnected && fill(worktreeSection, read.map(worktreeRow), null),
        (e) => pop.isConnected && fill(worktreeSection, [], String(e)),
      );
    };
    if (heldWorktrees(here) !== undefined) showWorktrees();
    else void local.then(showWorktrees);
  }
}
