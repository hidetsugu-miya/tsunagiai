// The rows of a project and the field of the search of the list pane (A-8, A-19), and the popup of the plus of the upper row of project tabs (A-57), which draws the same rows and the same field.
// The list pane (ts/orca.ts) and the popup both take the row from `projectButton`, so that a change of a row is one change.
import { composing, partMatcher, tag } from "./dom.js";
import { CLOSE_SVG, FOLDER_PLUS_SVG, SEARCH_SVG } from "./icons.js";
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

// The popup under the plus of the upper row (A-57): the field of the list pane's search (the magnifier, the text, the button that clears it) over the rows of `projects`, narrowed by the text, and a footer button to add a new project (A-38). ↓ and ↑ move the row the keys are on, Enter picks it, and Escape and a press elsewhere close the popup (`menu.ts`). A pick closes it and calls `pick`.
export function openProjectPicker(anchor: Element, projects: ProjectRow[], pick: (project: ProjectRow) => void, addProject?: () => void) {
  const pop = tag("div", "project-picker");
  pop.setAttribute("role", "menu");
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
  pop.append(field, list);
  if (addProject !== undefined) {
    const foot = tag("div", "project-picker-foot");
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
    pop.append(foot);
  }
  // The rows the text leaves, and the one the keys are on (the first, until a key moves it; a change of the text puts it on the first again).
  let shown = projects;
  let at = 0;
  const buttons = () => [...list.querySelectorAll<HTMLElement>(".orca-project")];
  const mark = (scroll: boolean) => {
    buttons().forEach((b, i) => {
      if (i === at) {
        b.dataset.cursor = "true";
        if (scroll) b.scrollIntoView({ block: "nearest" });
      } else delete b.dataset.cursor;
    });
  };
  const take = (project: ProjectRow) => {
    closeMenu();
    pick(project);
  };
  const draw = () => {
    const re = partMatcher(input.value);
    shown = re === null ? projects : projects.filter((p) => re.test(p.name));
    clear.hidden = input.value === "";
    if (shown.length === 0) {
      list.replaceChildren(tag("div", "feed-empty", re === null ? "プロジェクトがありません" : "一致するプロジェクトがありません"));
      return;
    }
    list.replaceChildren(
      ...shown.map((project) => {
        const row = projectButton(project, re);
        row.setAttribute("role", "menuitem");
        row.onclick = () => take(project);
        return row;
      }),
    );
    mark(false);
  };
  input.oninput = () => {
    at = 0;
    draw();
  };
  input.onkeydown = (e) => {
    if (composing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      at = Math.min(shown.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
      mark(true);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = shown[at];
      if (hit !== undefined) take(hit);
    }
  };
  clear.onclick = () => {
    input.value = "";
    at = 0;
    draw();
    input.focus();
  };
  draw();
  showMenu(anchor, pop);
  input.focus();
}
