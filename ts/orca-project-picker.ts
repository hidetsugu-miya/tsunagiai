// The rows of a project and the field of the search of the list pane (A-8, A-19), and the modal of the plus of the upper row of project tabs (A-57), which draws the same rows and the same field.
// The list pane (ts/orca.ts) and the modal both take the row from `projectButton`, so that a change of a row is one change.
import { composing, partMatcher, tag } from "./dom.js";
import { AGENT_SVG, CHECK_SVG, CLAUDE_SVG, CLOSE_SVG, FOLDER_PLUS_SVG, SCRATCHPAD_SVG, SEARCH_SVG, TERMINAL_SVG, withClass } from "./icons.js";
import { closeMenu, showMenu } from "./menu.js";
import type { GroupOf } from "./project-groups.js";

// The dot of a group (A-58), in its color.
export function groupDot(group: GroupOf) {
  const dot = tag("span", "orca-group-dot");
  dot.dataset.groupColor = group.color;
  return dot;
}

// The name of a group (A-58) as a chip in its color, for the row of a project of the list.
function groupChip(group: GroupOf) {
  const chip = tag("span", "orca-group-chip", group.name);
  chip.dataset.groupColor = group.color;
  chip.title = group.name;
  return chip;
}

// The name of the saved environment a row of the list is in (A-33): a project of a saved environment has it, and those of this machine have none. The sessions, the tabs and the terminals show no place.
function environmentChip(environment: string) {
  const chip = tag("span", "orca-env", environment);
  chip.title = environment;
  return chip;
}

// A name with the letters that match the search text in bold (`split` with a capture group puts the matches at the odd places).
function nameNodes(name: string, re: RegExp | null): (string | HTMLElement)[] {
  if (re === null) return [name];
  return name
    .split(re)
    .map((part, i) => (i % 2 ? tag("b", "", part) : part))
    .filter((part) => part !== "");
}

// What a row of a project draws: its name, the saved environment it is in (null: this machine), its group (A-58) and its label (A-56, the node `labelNode` of project-labels.ts made, or null).
export interface ProjectRow {
  key: string;
  name: string;
  environment: string | null;
  group: GroupOf | null;
  label: HTMLElement | null;
}

// A project's row: its name as a heading (the letters `re` matches in bold), then its label (a sibling of the name, so that the name's own text stays the name), the dot and the chip of its group (A-58) and, at the right end, the chip of its saved environment. It has no status: the rows of its worktrees do. The caller adds what a press does.
export function projectButton(project: ProjectRow, re: RegExp | null) {
  const row = tag("button", "orca-project");
  row.type = "button";
  row.dataset.key = project.key;
  const name = tag("span", "orca-project-name");
  name.append(...nameNodes(project.name, re));
  row.append(name);
  if (project.label !== null) row.append(project.label);
  if (project.group !== null) {
    row.prepend(groupDot(project.group));
    row.append(groupChip(project.group));
  }
  if (project.environment !== null) row.append(environmentChip(project.environment));
  return row;
}

// What a project picked hands over (A-57): the project's row, what to start in it (the ids of the kinds, in the order the row draws them: "claude", then `agent:{id}` of each other AI CLI, "terminal", "scratchpad"; none for a modal of one project) and the path of the worktree to start it in (null when the project has none).
export interface PickedProject extends ProjectRow {
  kinds: string[];
  worktree: string | null;
}

// An AI CLI a place can start (A-16) and a worktree of a project the row of the project picked can choose.
export interface PickerAgent {
  id: string;
  name: string;
}
export interface PickerWorktree {
  path: string;
  label: string;
}

// The id of the kind that starts the AI CLI `id` other than Claude.
export const AGENT_KIND = "agent:";

interface Kind {
  id: string;
  label: string;
  icon: string;
}
const CLAUDE_KIND: Kind = { id: "claude", label: "Claude", icon: withClass(CLAUDE_SVG, "orca-start-claude") };
const TERMINAL_KIND: Kind = { id: "terminal", label: "ターミナル", icon: TERMINAL_SVG };
const SCRATCHPAD_KIND: Kind = { id: "scratchpad", label: "スクラッチパッド", icon: SCRATCHPAD_SVG };

// The toggle of a kind: its icon and its name, pressed or not (`aria-pressed`).
function kindButton(kind: Kind) {
  const b = tag("button", "picker-kind");
  b.type = "button";
  b.dataset.kind = kind.id;
  b.setAttribute("aria-pressed", "false");
  b.innerHTML = kind.icon;
  b.append(tag("span", "", kind.label));
  return b;
}

// What the modal takes besides the rows. `multiple`: the rows are checked and gather in the right column, where each row chooses what to start and in which worktree, and the button 「開く」 hands them all over (A-57); else the modal is the left column alone and a press on a row hands that one over and closes it (A-16). `groupName` gives the name the group of two or more will have, from the name of the first (the footer says it); `addProject` adds the footer button of A-38. `worktreesOf` gives the worktrees of a project, in the order of Orca's list (a row with two or more has the choice, the first at first, and a project with none starts nothing); `agentsOf` gives the AI CLIs of the place of a project, asked once for each place when the first project of it is picked.
export interface PickerOptions {
  multiple?: boolean;
  groupName?: (first: string) => string;
  addProject?: () => void;
  worktreesOf?: (project: ProjectRow) => PickerWorktree[];
  agentsOf?: (project: ProjectRow) => Promise<PickerAgent[]>;
}

const idOf = (p: ProjectRow) => `${p.environment ?? ""}\n${p.key}`;

// The modal of the plus of the upper row (A-57), in the middle of the window (`showMenu` with `modal`): on the left the field of the list pane's search (the magnifier, the text, the button that clears it) and, only while a text is typed, the rows of `projects` that it matches; on the right the projects picked (`multiple`), each row with the toggles of what to start (Claude, the other AI CLIs of its place, the terminal, the scratchpad; none at first) and, with two or more worktrees, the choice of the worktree, under a row 「すべて」 whose toggle sets its kind on every row that has it; at the bottom the footer with the button to add a new project (A-38), the name of the group and the button 「開く」. ↓ and ↑ move the row the keys are on, and Space (once a key moved it; before that it is a letter of the text) picks it or takes it off, Enter presses 「開く」, and Escape and a press on the dimmed screen close the modal (`menu.ts`). `pick` is called with the projects, in the order they were picked, each with its kinds and worktree (`PickedProject`), and the name of the group they go in, after the modal closed.
export function openProjectPicker(anchor: Element, projects: ProjectRow[], pick: (picked: PickedProject[], groupName: string) => void, options: PickerOptions = {}) {
  const multiple = options.multiple === true;
  const groupNameOf = (first: ProjectRow) => options.groupName?.(first.name) ?? first.name;
  const pop = tag("div", "project-picker");
  pop.setAttribute("role", "menu");
  pop.dataset.multiple = String(multiple);
  const field = tag("div", "picker-search");
  field.setAttribute("role", "search");
  field.innerHTML = SEARCH_SVG;
  const input = tag("input");
  input.type = "text";
  input.placeholder = "検索";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "プロジェクトを絞り込む");
  const clear = tag("button", "icon-btn");
  clear.type = "button";
  clear.setAttribute("aria-label", "検索を消す");
  clear.innerHTML = CLOSE_SVG;
  clear.hidden = true;
  field.append(input, clear);
  const list = tag("div", "project-picker-list");
  const left = tag("div", "picker-left");
  left.append(field, list);
  const cols = tag("div", "picker-cols");
  cols.append(left);
  pop.append(cols);
  // The projects picked, in the order they were picked.
  let chosen: ProjectRow[] = [];
  const chosenHead = tag("h3", "picker-chosen-head");
  const chosenList = tag("div", "picker-chosen-list");
  // The row of 「すべて」 over the rows of the projects picked: a toggle of it sets its kind on every row that has it.
  const allBar = tag("div", "picker-all");
  const allKinds = tag("div", "picker-kinds");
  allBar.append(tag("span", "picker-all-label", "すべて"), allKinds);
  // What each project picked starts (the ids of the kinds) and the worktree it starts in, by `idOf`; the AI CLIs of each place once they were read, and the places asked.
  const picks = new Map<string, Set<string>>();
  const trees = new Map<string, string>();
  const agentsAt = new Map<string, PickerAgent[]>();
  const asked = new Set<string>();
  const group = tag("span", "picker-group");
  const open = tag("button", "text-btn primary picker-open", "開く");
  open.type = "button";
  if (multiple) {
    const right = tag("div", "picker-right");
    right.append(chosenHead, allBar, chosenList);
    cols.append(right);
  }
  if (multiple || options.addProject !== undefined) {
    const foot = tag("div", "project-picker-foot");
    const addProject = options.addProject;
    if (addProject !== undefined) {
      const addBtn = tag("button", "project-picker-add");
      addBtn.type = "button";
      addBtn.setAttribute("role", "menuitem");
      addBtn.innerHTML = FOLDER_PLUS_SVG;
      addBtn.append(tag("span", "", "新しいプロジェクトを追加"));
      addBtn.onclick = () => {
        closeMenu();
        addProject();
      };
      foot.append(addBtn);
    }
    if (multiple) foot.append(group, open);
    pop.append(foot);
  }
  // The rows the text leaves, and the one the keys are on (the first, until a key moves it; a change of the text puts it on the first again).
  let shown: ProjectRow[] = [];
  let at = 0;
  // Whether a key moved the row since the text last changed: only then Space picks the row.
  let moved = false;
  const buttons = () => [...list.querySelectorAll<HTMLElement>(".orca-project")];
  const mark = (scroll: boolean) => {
    buttons().forEach((b, i) => {
      if (i === at) {
        b.dataset.cursor = "true";
        if (scroll) b.scrollIntoView({ block: "nearest" });
      } else delete b.dataset.cursor;
    });
  };
  const isChosen = (project: ProjectRow) => chosen.some((c) => idOf(c) === idOf(project));
  // The check at the left of a row and its state, which a change of the picks sets without drawing the rows again (the list keeps its scroll).
  const setChecked = (row: HTMLElement, on: boolean) => {
    row.setAttribute("aria-checked", String(on));
    const box = row.querySelector<HTMLElement>(".picker-check")!;
    box.dataset.checked = String(on);
    box.innerHTML = on ? CHECK_SVG : "";
  };
  const placeOf = (p: ProjectRow) => p.environment ?? "";
  const worktreesOf = (p: ProjectRow) => options.worktreesOf?.(p) ?? [];
  // The kinds a project's row offers, in the order they start: Claude when its place lists it, the other AI CLIs of the place, the terminal and the scratchpad.
  const kindsOf = (p: ProjectRow): Kind[] => {
    const agents = agentsAt.get(placeOf(p)) ?? [];
    return [
      ...(agents.some((a) => a.id === "claude") ? [CLAUDE_KIND] : []),
      ...agents.filter((a) => a.id !== "claude").map((a) => ({ id: AGENT_KIND + a.id, label: a.name, icon: AGENT_SVG })),
      TERMINAL_KIND,
      SCRATCHPAD_KIND,
    ];
  };
  // The worktree a project starts in: the one its row chose, else the first of Orca's list (null: it has none, and starts nothing).
  const treeOf = (p: ProjectRow) => {
    const list = worktreesOf(p);
    const chose = trees.get(idOf(p));
    return list.find((w) => w.path === chose)?.path ?? list[0]?.path ?? null;
  };
  const on = (p: ProjectRow, kind: string) => picks.get(idOf(p))?.has(kind) === true;
  // The rows that can start `kind`: those with a worktree whose place has it.
  const offering = (kind: string) => chosen.filter((p) => treeOf(p) !== null && kindsOf(p).some((k) => k.id === kind));
  // The pressed state of every toggle, set in place so that a press keeps the focus.
  const syncKinds = () => {
    for (const row of chosenList.querySelectorAll<HTMLElement>(".picker-chosen-row")) {
      const project = chosen.find((p) => p.key === row.dataset.key && placeOf(p) === (row.dataset.place ?? ""));
      if (project === undefined) continue;
      for (const b of row.querySelectorAll<HTMLElement>(".picker-kind")) b.setAttribute("aria-pressed", String(on(project, b.dataset.kind!)));
    }
    for (const b of allKinds.querySelectorAll<HTMLButtonElement>(".picker-kind")) {
      const rows = offering(b.dataset.kind!);
      b.disabled = rows.length === 0;
      b.setAttribute("aria-pressed", String(rows.length > 0 && rows.every((p) => on(p, b.dataset.kind!))));
    }
  };
  const pressKind = (p: ProjectRow, kind: string) => {
    const set = picks.get(idOf(p)) ?? new Set<string>();
    if (!set.delete(kind)) set.add(kind);
    picks.set(idOf(p), set);
    syncKinds();
  };
  // A press on a toggle of 「すべて」: it is set on every row that has it, or taken off every one when all had it.
  const pressAll = (kind: string) => {
    const rows = offering(kind);
    const all = rows.every((p) => on(p, kind));
    for (const p of rows) {
      const set = picks.get(idOf(p)) ?? new Set<string>();
      if (all) set.delete(kind);
      else set.add(kind);
      picks.set(idOf(p), set);
    }
    syncKinds();
  };
  const chosenRow = (project: ProjectRow) => {
    const item = tag("div", "picker-chosen-row");
    item.dataset.key = project.key;
    item.dataset.place = placeOf(project);
    const name = tag("span", "picker-chosen-name", project.name);
    name.title = project.name;
    item.append(name);
    if (project.environment !== null) item.append(environmentChip(project.environment));
    const off = tag("button", "icon-btn");
    off.type = "button";
    off.setAttribute("aria-label", `${project.name} を外す`);
    off.innerHTML = CLOSE_SVG;
    off.onclick = () => toggle(project);
    item.append(off);
    const list = worktreesOf(project);
    const kinds = tag("div", "picker-kinds");
    for (const kind of kindsOf(project)) {
      const b = kindButton(kind);
      b.disabled = list.length === 0;
      b.onclick = () => pressKind(project, kind.id);
      kinds.append(b);
    }
    item.append(kinds);
    if (list.length >= 2) {
      const select = tag("select", "picker-worktree");
      select.setAttribute("aria-label", "ワークツリー");
      for (const w of list) {
        const option = tag("option", "", w.label);
        option.value = w.path;
        select.append(option);
      }
      select.value = treeOf(project)!;
      select.onchange = () => trees.set(idOf(project), select.value);
      item.append(select);
    }
    return item;
  };
  // The AI CLIs of a place are asked when the first project of it is picked, and its toggles are drawn when they come.
  const askAgents = (project: ProjectRow) => {
    if (options.agentsOf === undefined || asked.has(placeOf(project))) return;
    asked.add(placeOf(project));
    options.agentsOf(project).then(
      (agents) => {
        agentsAt.set(placeOf(project), agents);
        drawChosen();
      },
      () => {},
    );
  };
  const drawChosen = () => {
    if (!multiple) return;
    buttons().forEach((row, i) => {
      setChecked(row, isChosen(shown[i]));
    });
    chosenHead.textContent = `選んだプロジェクト（${chosen.length}）`;
    // 「すべて」 has Claude, the terminal and the scratchpad, and the other AI CLIs that a row picked has.
    const others = new Map<string, Kind>();
    for (const p of chosen) for (const k of kindsOf(p)) if (k.id.startsWith(AGENT_KIND)) others.set(k.id, k);
    allKinds.replaceChildren(
      ...[CLAUDE_KIND, ...others.values(), TERMINAL_KIND, SCRATCHPAD_KIND].map((kind) => {
        const b = kindButton(kind);
        b.onclick = () => pressAll(kind.id);
        return b;
      }),
    );
    chosenList.replaceChildren(...chosen.map(chosenRow));
    syncKinds();
    group.hidden = chosen.length < 2;
    group.textContent = chosen.length < 2 ? "" : `グループ「${groupNameOf(chosen[0])}」`;
    open.disabled = chosen.length === 0;
  };
  const toggle = (project: ProjectRow) => {
    if (isChosen(project)) {
      chosen = chosen.filter((c) => idOf(c) !== idOf(project));
      picks.delete(idOf(project));
      trees.delete(idOf(project));
    } else {
      chosen = [...chosen, project];
      askAgents(project);
    }
    drawChosen();
    input.focus();
  };
  const take = (picked: ProjectRow[]) => {
    closeMenu();
    const handed: PickedProject[] = picked.map((p) => {
      const worktree = multiple ? treeOf(p) : null;
      return { ...p, kinds: worktree === null ? [] : kindsOf(p).filter((k) => on(p, k.id)).map((k) => k.id), worktree };
    });
    pick(handed, handed.length === 1 ? handed[0].name : groupNameOf(handed[0]));
  };
  const draw = () => {
    const re = partMatcher(input.value);
    shown = re === null ? [] : projects.filter((p) => re.test(p.name));
    clear.hidden = input.value === "";
    if (projects.length === 0 || (re !== null && shown.length === 0)) {
      list.replaceChildren(tag("div", "feed-empty", projects.length === 0 ? "プロジェクトがありません" : "一致するプロジェクトがありません"));
      return;
    }
    list.replaceChildren(
      ...shown.map((project) => {
        const row = projectButton(project, re);
        if (multiple) {
          row.setAttribute("role", "menuitemcheckbox");
          row.prepend(tag("span", "picker-check"));
          setChecked(row, isChosen(project));
          row.onclick = () => toggle(project);
        } else {
          row.setAttribute("role", "menuitem");
          row.onclick = () => take([project]);
        }
        return row;
      }),
    );
    mark(false);
  };
  input.oninput = () => {
    at = 0;
    moved = false;
    draw();
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moved = true;
      at = Math.min(shown.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
      mark(true);
    } else if (e.key === " " && multiple && moved) {
      e.preventDefault();
      const hit = shown[at];
      if (hit !== undefined) toggle(hit);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (multiple) open.click();
      else if (shown[at] !== undefined) take([shown[at]]);
    }
  };
  open.onclick = () => {
    if (chosen.length > 0) take(chosen);
  };
  clear.onclick = () => {
    input.value = "";
    at = 0;
    moved = false;
    draw();
    input.focus();
  };
  draw();
  drawChosen();
  showMenu(anchor, pop, undefined, undefined, true);
  input.focus();
}
