// The list pane (ts/orca.ts) and the modal both take the row from `projectButton`, so that a change of a row is one change.
import { composing, partMatcher, tag } from "./dom.js";
import { AGENT_SVG, BOT_SVG, CHECK_SVG, CLAUDE_SVG, CLOSE_SVG, FOLDER_PLUS_SVG, SCRATCHPAD_SVG, SEARCH_SVG, TERMINAL_SVG, withClass } from "./icons.js";
import { closeMenu, showMenu } from "./menu.js";
import type { BotColor } from "./orca-bots.js";
import type { GroupOf } from "./project-groups.js";
import { closeLabelEdit, keepLabelEditFocus, labelEditButton, labelNode, onProjectLabelsChange, syncLabelEdit } from "./project-labels.js";

export function groupDot(group: GroupOf) {
  const dot = tag("span", "orca-group-dot");
  dot.dataset.groupColor = group.color;
  return dot;
}

function groupChip(group: GroupOf) {
  const chip = tag("span", "orca-group-chip", group.name);
  chip.dataset.groupColor = group.color;
  chip.title = group.name;
  return chip;
}

function environmentChip(environment: string) {
  const chip = tag("span", "orca-env", environment);
  chip.title = environment;
  return chip;
}

// `split` with a capture group puts the matches at the odd places.
function nameNodes(name: string, re: RegExp | null): (string | HTMLElement)[] {
  if (re === null) return [name];
  return name
    .split(re)
    .map((part, i) => (i % 2 ? tag("b", "", part) : part))
    .filter((part) => part !== "");
}

export interface ProjectRow {
  key: string;
  name: string;
  path?: string | null;
  environment: string | null;
  group: GroupOf | null;
  label: HTMLElement | null;
  open?: boolean;
}

export function shortProjectPath(path: string): string {
  return path.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[/\\])/, "~");
}

// The label is a sibling of the name, so that the name's own text stays the name.
export function projectButton(project: ProjectRow, re: RegExp | null) {
  const row = tag("button", "orca-project");
  row.type = "button";
  row.dataset.key = project.key;
  const main = tag("div", "orca-project-main");
  const name = tag("span", "orca-project-name");
  name.append(...nameNodes(project.name, re));
  main.append(name);
  if (project.label !== null) main.append(project.label);
  if (project.open === true) main.append(tag("span", "picker-open-mark", "開いている"));
  if (project.group !== null) {
    main.prepend(groupDot(project.group));
    main.append(groupChip(project.group));
  }
  if (project.environment !== null) main.append(environmentChip(project.environment));
  row.append(main);
  if (project.path != null && project.path !== "") {
    const pathEl = tag("div", "orca-project-path");
    pathEl.title = project.path;
    pathEl.append(...nameNodes(shortProjectPath(project.path), re));
    row.append(pathEl);
  }
  return row;
}

// `base` null is Orca's default branch.
export interface FreshWorktree {
  branch: string;
  base: string | null;
}

// `fresh` is set when the row asks for a worktree to be made, and then `worktree` is null: the worktree does not exist yet.
export interface PickedProject extends ProjectRow {
  kinds: string[];
  worktree: string | null;
  fresh: FreshWorktree | null;
}

export interface PickerAgent {
  id: string;
  name: string;
}
export interface PickerWorktree {
  path: string;
  label: string;
}

export const AGENT_KIND = "agent:";

interface Kind {
  id: string;
  label: string;
  icon: string;
}
const CLAUDE_KIND: Kind = { id: "claude", label: "Claude", icon: withClass(CLAUDE_SVG, "orca-start-claude") };
const TERMINAL_KIND: Kind = { id: "terminal", label: "ターミナル", icon: TERMINAL_SVG };
const SCRATCHPAD_KIND: Kind = { id: "scratchpad", label: "スクラッチパッド", icon: SCRATCHPAD_SVG };

function kindButton(kind: Kind) {
  const b = tag("button", "picker-kind");
  b.type = "button";
  b.dataset.kind = kind.id;
  b.setAttribute("aria-pressed", "false");
  b.innerHTML = kind.icon;
  b.append(tag("span", "", kind.label));
  return b;
}

export interface PickerBotRow {
  id: string;
  name: string;
  avatar: string | null;
  environment: string | null;
  color: BotColor;
}

export interface PickerOptions {
  multiple?: boolean;
  editableLabels?: boolean;
  recent?: ProjectRow[];
  groupName?: (first: string) => string;
  addProject?: () => void;
  bots?: PickerBotRow[];
  pickBot?: (bot: PickerBotRow) => void;
  addBot?: () => void;
  worktreesOf?: (project: ProjectRow) => PickerWorktree[];
  agentsOf?: (project: ProjectRow) => Promise<PickerAgent[]>;
}

const idOf = (p: ProjectRow) => `${p.environment ?? ""}\n${p.key}`;

export function openProjectPicker(anchor: Element, projects: ProjectRow[], pick: (picked: PickedProject[], groupName: string, popout: boolean) => void, options: PickerOptions = {}) {
  const multiple = options.multiple === true;
  const editableLabels = options.editableLabels === true;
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
  const bots = options.bots ?? [];
  const hasBotsSection = options.bots !== undefined;
  let filterMode: "all" | "projects" | "bots" = "all";
  const filterTabs = tag("div", "picker-filter-tabs");
  if (hasBotsSection) {
    filterTabs.setAttribute("role", "tablist");
    for (const [mode, label] of [["all", "すべて"], ["projects", "プロジェクト"], ["bots", "ボット"]] as const) {
      const tab = tag("button", "picker-filter-tab", label);
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.dataset.filter = mode;
      tab.setAttribute("aria-selected", String(mode === filterMode));
      tab.onclick = () => {
        filterMode = mode;
        for (const el of filterTabs.querySelectorAll<HTMLElement>(".picker-filter-tab")) {
          el.setAttribute("aria-selected", String(el.dataset.filter === filterMode));
        }
        at = 0;
        moved = false;
        draw();
      };
      filterTabs.append(tab);
    }
    left.append(field, filterTabs, list);
  } else {
    left.append(field, list);
  }
  const cols = tag("div", "picker-cols");
  cols.append(left);
  pop.append(cols);
  let chosen: ProjectRow[] = [];
  const chosenHead = tag("h3", "picker-chosen-head");
  const chosenList = tag("div", "picker-chosen-list");
  const allBar = tag("div", "picker-all");
  const allKinds = tag("div", "picker-kinds");
  allBar.append(tag("span", "picker-all-label", "すべて"), allKinds);
  const picks = new Map<string, Set<string>>();
  const trees = new Map<string, string>();
  const fresh = new Map<string, { branch: string; base: string }>();
  const agentsAt = new Map<string, PickerAgent[]>();
  const asked = new Set<string>();
  const group = tag("span", "picker-group");
  const popout = tag("button", "text-btn picker-popout", "別ウィンドウで開く");
  popout.type = "button";
  const open = tag("button", "text-btn primary picker-open", "開く");
  open.type = "button";
  if (multiple) {
    const right = tag("div", "picker-right");
    right.append(chosenHead, allBar, chosenList);
    cols.append(right);
  }
  if (multiple || options.addProject !== undefined || options.addBot !== undefined) {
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
    const addBot = options.addBot;
    if (addBot !== undefined) {
      const addBotBtn = tag("button", "project-picker-add-bot");
      addBotBtn.type = "button";
      addBotBtn.setAttribute("role", "menuitem");
      addBotBtn.innerHTML = BOT_SVG;
      addBotBtn.append(tag("span", "", "新しいボットを作る"));
      addBotBtn.onclick = () => {
        closeMenu();
        addBot();
      };
      foot.append(addBotBtn);
    }
    if (multiple) foot.append(group, popout, open);
    pop.append(foot);
  }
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
  // Set without drawing the rows again, so that the list keeps its scroll.
  const setChecked = (row: HTMLElement, on: boolean) => {
    row.setAttribute("aria-checked", String(on));
    const box = row.querySelector<HTMLElement>(".picker-check")!;
    box.dataset.checked = String(on);
    box.innerHTML = on ? CHECK_SVG : "";
  };
  const placeOf = (p: ProjectRow) => p.environment ?? "";
  const worktreesOf = (p: ProjectRow) => options.worktreesOf?.(p) ?? [];
  const kindsOf = (p: ProjectRow): Kind[] => {
    const agents = agentsAt.get(placeOf(p)) ?? [];
    return [
      ...(agents.some((a) => a.id === "claude") ? [CLAUDE_KIND] : []),
      ...agents.filter((a) => a.id !== "claude").map((a) => ({ id: AGENT_KIND + a.id, label: a.name, icon: AGENT_SVG })),
      TERMINAL_KIND,
      SCRATCHPAD_KIND,
    ];
  };
  const treeOf = (p: ProjectRow) => {
    const list = worktreesOf(p);
    const chose = trees.get(idOf(p));
    return list.find((w) => w.path === chose)?.path ?? list[0]?.path ?? null;
  };
  const on = (p: ProjectRow, kind: string) => picks.get(idOf(p))?.has(kind) === true;
  const offering = (kind: string) => chosen.filter((p) => (fresh.has(idOf(p)) || treeOf(p) !== null) && kindsOf(p).some((k) => k.id === kind));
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
  // A row that makes a worktree needs its branch, and is not opened without it.
  const syncOpen = () => {
    const named = (p: ProjectRow) => {
      const made = fresh.get(idOf(p));
      return made === undefined || made.branch.trim() !== "";
    };
    const ready = chosen.length > 0 && chosen.every(named);
    open.disabled = !ready;
    popout.disabled = !ready;
  };
  const rowOfChosen = (p: ProjectRow) => [...chosenList.querySelectorAll<HTMLElement>(".picker-chosen-row")].find((r) => r.dataset.key === p.key && r.dataset.place === placeOf(p));
  const setFresh = (p: ProjectRow, makes: boolean) => {
    if (makes === fresh.has(idOf(p))) return;
    if (makes) fresh.set(idOf(p), { branch: "", base: "" });
    else fresh.delete(idOf(p));
    drawChosen();
    if (makes) rowOfChosen(p)?.querySelector<HTMLInputElement>('.picker-field[data-field="branch"]')?.focus();
  };
  const modeSwitch = (project: ProjectRow) => {
    const bar = tag("div", "picker-kinds picker-mode");
    for (const [mode, label] of [["existing", "既存の worktree"], ["new", "新しい worktree"]] as const) {
      const b = tag("button", "picker-mode-btn", label);
      b.type = "button";
      b.dataset.mode = mode;
      b.setAttribute("aria-pressed", String((mode === "new") === fresh.has(idOf(project))));
      b.onclick = () => setFresh(project, mode === "new");
      bar.append(b);
    }
    return bar;
  };
  const freshField = (project: ProjectRow, name: "branch" | "base", label: string) => {
    const f = tag("input", "picker-worktree picker-field");
    f.type = "text";
    f.dataset.field = name;
    f.placeholder = label;
    f.autocomplete = "off";
    f.spellcheck = false;
    f.setAttribute("aria-label", label);
    f.value = fresh.get(idOf(project))![name];
    f.oninput = () => {
      fresh.get(idOf(project))![name] = f.value;
      syncOpen();
    };
    f.onkeydown = (e) => {
      if (composing(e) || e.key !== "Enter") return;
      e.preventDefault();
      open.click();
    };
    return f;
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
    if (project.path != null && project.path !== "") {
      const pathEl = tag("div", "picker-chosen-path", shortProjectPath(project.path));
      pathEl.title = project.path;
      item.append(pathEl);
    }
    const list = worktreesOf(project);
    const makes = fresh.has(idOf(project));
    if (list.length > 0) item.append(modeSwitch(project));
    if (makes) item.append(freshField(project, "branch", "ブランチ名"), freshField(project, "base", "元のブランチ"));
    const kinds = tag("div", "picker-kinds");
    for (const kind of kindsOf(project)) {
      const b = kindButton(kind);
      b.disabled = list.length === 0;
      b.onclick = () => pressKind(project, kind.id);
      kinds.append(b);
    }
    item.append(kinds);
    if (!makes && list.length >= 2) {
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
    // A worktree that is made is in no group, so it makes a group of its own even when it is the only one.
    const makesGroup = chosen.length >= 2 || chosen.some((p) => fresh.has(idOf(p)));
    group.hidden = !makesGroup;
    group.textContent = makesGroup ? `グループ「${groupNameOf(chosen[0])}」` : "";
    syncOpen();
  };
  const toggle = (project: ProjectRow) => {
    if (isChosen(project)) {
      chosen = chosen.filter((c) => idOf(c) !== idOf(project));
      picks.delete(idOf(project));
      trees.delete(idOf(project));
      fresh.delete(idOf(project));
    } else {
      chosen = [...chosen, project];
      askAgents(project);
    }
    drawChosen();
    input.focus();
  };
  const take = (picked: ProjectRow[], inWindow = false) => {
    closeMenu();
    const handed: PickedProject[] = picked.map((p) => {
      const made = multiple ? fresh.get(idOf(p)) : undefined;
      const worktree = multiple && made === undefined ? treeOf(p) : null;
      const startable = worktree !== null || made !== undefined;
      return {
        ...p,
        kinds: startable ? kindsOf(p).filter((k) => on(p, k.id)).map((k) => k.id) : [],
        worktree,
        fresh: made === undefined ? null : { branch: made.branch.trim(), base: made.base.trim() === "" ? null : made.base.trim() },
      };
    });
    pick(handed, handed.length === 1 && handed[0].fresh === null ? handed[0].name : groupNameOf(handed[0]), inWindow);
  };
  const recent = (options.recent ?? []).slice(0, 5);
  const matches = (p: ProjectRow, re: RegExp) => re.test(p.name) || (p.path != null && p.path !== "" && (re.test(shortProjectPath(p.path)) || re.test(p.path)));
  const matchesBot = (b: PickerBotRow, re: RegExp) => re.test(b.name) || (b.environment !== null && re.test(b.environment));
  const botButton = (b: PickerBotRow, re: RegExp | null) => {
    const row = tag("button", "picker-bot-row");
    row.type = "button";
    row.setAttribute("role", "menuitem");
    row.dataset.botId = b.id;
    row.dataset.botColor = b.color;
    if (b.environment !== null) row.dataset.environment = b.environment;
    if (b.avatar !== null) {
      const img = tag("img", "picker-bot-avatar");
      img.src = b.avatar;
      img.alt = "";
      row.append(img);
    } else {
      const init = tag("span", "picker-bot-avatar picker-bot-initial", [...b.name][0] ?? "");
      init.setAttribute("aria-hidden", "true");
      row.append(init);
    }
    const name = tag("span", "picker-bot-name");
    name.append(...nameNodes(b.name, re));
    row.append(name, tag("span", "orca-bot-badge", "BOT"));
    if (b.environment !== null) row.append(environmentChip(b.environment));
    row.onclick = () => {
      closeMenu();
      options.pickBot?.(b);
    };
    return row;
  };
  const draw = () => {
    const re = partMatcher(input.value);
    const showProjects = filterMode !== "bots";
    const showBots = hasBotsSection && filterMode !== "projects";
    const showingRecent = showProjects && re === null && recent.length > 0;
    shown = showProjects ? (re === null ? recent : projects.filter((p) => matches(p, re))) : [];
    const shownBots = showBots ? (re === null ? bots : bots.filter((b) => matchesBot(b, re))) : [];
    clear.hidden = input.value === "";
    const top = list.scrollTop;
    const restoreLabelEdit = editableLabels ? keepLabelEditFocus() : () => {};
    if (filterMode === "bots" && shownBots.length === 0) {
      list.replaceChildren(tag("div", "feed-empty", bots.length === 0 ? "ボットがありません" : "一致するボットがありません"));
      if (editableLabels) syncLabelEdit();
      return;
    }
    if (showProjects && (projects.length === 0 || re !== null) && shown.length === 0 && shownBots.length === 0) {
      list.replaceChildren(tag("div", "feed-empty", projects.length === 0 ? "プロジェクトがありません" : "一致するプロジェクトがありません"));
      if (editableLabels) syncLabelEdit();
      return;
    }
    const items: HTMLElement[] = [];
    if (shownBots.length > 0) {
      items.push(tag("div", "picker-sec-head", "ボット"), ...shownBots.map((b) => botButton(b, re)));
    }
    if (showProjects && shown.length > 0) {
      if (showingRecent) items.push(tag("div", "picker-sec-head", "最近よく使うプロジェクト"));
      else if (shownBots.length > 0) items.push(tag("div", "picker-sec-head", "プロジェクト"));
      items.push(
        ...shown.map((project) => {
          const item = editableLabels ? { ...project, label: labelNode(project.environment, project.key) } : project;
          const row = projectButton(item, re);
          if (multiple) {
            row.setAttribute("role", "menuitemcheckbox");
            row.querySelector(".orca-project-main")!.prepend(tag("span", "picker-check"));
            setChecked(row, isChosen(project));
            row.onclick = () => toggle(project);
          } else {
            row.setAttribute("role", "menuitem");
            row.onclick = () => take([project]);
          }
          if (!editableLabels) return row;
          const wrap = tag("div", "orca-proj");
          wrap.append(row, labelEditButton(project.environment, project.key));
          return wrap;
        }),
      );
    }
    list.replaceChildren(...items);
    list.scrollTop = top;
    mark(false);
    restoreLabelEdit();
    if (editableLabels) syncLabelEdit();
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
  popout.onclick = () => {
    if (chosen.length > 0) take(chosen, true);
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
  const stopLabels = editableLabels ? onProjectLabelsChange(() => draw()) : null;
  showMenu(anchor, pop, undefined, undefined, true, () => {
    stopLabels?.();
    if (editableLabels) closeLabelEdit();
  });
  input.focus();
}
