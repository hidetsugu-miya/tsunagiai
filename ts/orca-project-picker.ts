// The rows of a project and the field of the search of the list pane (A-8, A-19), and the modal of the plus of the upper row of project tabs (A-57), which draws the same rows and the same field.
// The list pane (ts/orca.ts) and the modal both take the row from `projectButton`, so that a change of a row is one change.
import { composing, partMatcher, tag } from "./dom.js";
import { CHECK_SVG, CLOSE_SVG, FOLDER_PLUS_SVG, SEARCH_SVG } from "./icons.js";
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

// What the modal takes besides the rows. `multiple`: the rows are checked and gather in the right column, and the button 「開く」 hands them all over (A-57); else the modal is the left column alone and a press on a row hands that one over and closes it (A-16). `groupName` gives the name the group of two or more will have, from the name of the first (the footer says it); `addProject` adds the footer button of A-38.
export interface PickerOptions {
  multiple?: boolean;
  groupName?: (first: string) => string;
  addProject?: () => void;
}

const idOf = (p: ProjectRow) => `${p.environment ?? ""}\n${p.key}`;

// The modal of the plus of the upper row (A-57), in the middle of the window (`showMenu` with `modal`): on the left the field of the list pane's search (the magnifier, the text, the button that clears it) and, only while a text is typed, the rows of `projects` that it matches; on the right the projects picked (`multiple`); at the bottom the footer with the button to add a new project (A-38), the name of the group and the button 「開く」. ↓ and ↑ move the row the keys are on, and Space (once a key moved it; before that it is a letter of the text) picks it or takes it off, Enter presses 「開く」, and Escape and a press on the dimmed screen close the modal (`menu.ts`). `pick` is called with the projects, in the order they were picked, and the name of the group they go in, after the modal closed.
export function openProjectPicker(anchor: Element, projects: ProjectRow[], pick: (picked: ProjectRow[], groupName: string) => void, options: PickerOptions = {}) {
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
  const group = tag("span", "picker-group");
  const open = tag("button", "text-btn primary picker-open", "開く");
  open.type = "button";
  if (multiple) {
    const right = tag("div", "picker-right");
    right.append(chosenHead, chosenList);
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
  const drawChosen = () => {
    if (!multiple) return;
    buttons().forEach((row, i) => {
      setChecked(row, isChosen(shown[i]));
    });
    chosenHead.textContent = `選んだプロジェクト（${chosen.length}）`;
    chosenList.replaceChildren(
      ...chosen.map((project) => {
        const item = tag("div", "picker-chosen-row");
        item.dataset.key = project.key;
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
        return item;
      }),
    );
    group.hidden = chosen.length < 2;
    group.textContent = chosen.length < 2 ? "" : `グループ「${groupNameOf(chosen[0])}」`;
    open.disabled = chosen.length === 0;
  };
  const toggle = (project: ProjectRow) => {
    chosen = isChosen(project) ? chosen.filter((c) => idOf(c) !== idOf(project)) : [...chosen, project];
    drawChosen();
    input.focus();
  };
  const take = (picked: ProjectRow[]) => {
    closeMenu();
    pick(picked, picked.length === 1 ? picked[0].name : groupNameOf(picked[0]));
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
