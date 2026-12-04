// The group tab data model and edit popup (A-57, A-58): double-clicking a group tab or choosing 「グループを編集」 from its context menu opens a small popup (in the style of `project-labels.ts`) to edit its name and color.
// The group tab strips and split panes themselves are rendered by `orca-group-tree.ts`.
import type { OrcaStatus } from "./bindings/OrcaStatus";
import { composing, onEnter, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import { GROUP_COLORS, type GroupColor, nextGroupColor } from "./project-groups.js";

// The longest name of a group, matching `MAX_NAME` of `project_groups.rs`.
const MAX_NAME = 64;

export interface GroupTabProject {
  key: string;
  environment: string | null;
  path: string | null;
  name: string;
  status: OrcaStatus;
}

// A group tab to draw in Row 1 of a group pane: either a persisted group (with `groupName` and `color`) or a single ungrouped project (`groupName` and `color` are null).
export interface GroupTab {
  id: string;
  groupName: string | null;
  name: string;
  color: GroupColor | null;
  status: OrcaStatus;
  selected: boolean;
  projects: GroupTabProject[];
}

type GroupEdit = { id: string; pop: HTMLElement; anchor: HTMLElement; close: () => void };
let edit: GroupEdit | null = null;

export function closeGroupEdit() {
  edit?.close();
}

function placeEdit(pop: HTMLElement, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8))}px`;
}

export function syncGroupEdit(root: ParentNode) {
  if (edit === null) return;
  const anchor = [...root.querySelectorAll<HTMLElement>(".orca-ptab")].find((el) => el.dataset.groupTab === edit!.id);
  if (anchor === undefined) return edit.close();
  edit.anchor = anchor;
  placeEdit(edit.pop, anchor);
}

export function openGroupEdit(tab: GroupTab, anchor: HTMLElement, onSave: (tab: GroupTab, name: string, color: GroupColor) => Promise<void>) {
  closeGroupEdit();
  let color: GroupColor = tab.color ?? nextGroupColor();
  const pop = tag("div", "pop project-group-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "グループを編集");

  const input = tag("input", "project-group-input");
  input.type = "text";
  input.maxLength = MAX_NAME;
  input.value = tab.name;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "グループ名");

  const swatches = GROUP_COLORS.map(([name, read]) => {
    const swatch = tag("button", "project-group-swatch");
    swatch.type = "button";
    swatch.dataset.groupColor = name;
    swatch.setAttribute("aria-label", read);
    swatch.setAttribute("aria-pressed", String(name === color));
    swatch.onclick = () => {
      color = name;
      for (const s of swatches) s.setAttribute("aria-pressed", String(s === swatch));
      input.focus();
    };
    return swatch;
  });
  const colors = tag("div", "project-group-colors");
  colors.append(...swatches);

  const save = tag("button", "text-btn primary", "保存");
  save.type = "button";
  const actions = tag("div", "project-group-actions");
  actions.append(save);

  pop.append(input, colors, actions);

  const onPress = (e: PointerEvent) => {
    const target = e.target as Element;
    if (!pop.contains(target)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || composing(e)) return;
    e.preventDefault();
    const back = edit?.anchor.querySelector<HTMLElement>(".orca-ptab-btn");
    close();
    back?.focus();
  };
  const close = () => {
    if (edit?.pop !== pop) return;
    pop.remove();
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("keydown", onKey);
    edit = null;
  };

  let busy = false;
  const submit = async () => {
    if (busy) return;
    busy = true;
    save.disabled = true;
    try {
      await onSave(tab, input.value, color);
    } catch (e) {
      showFailure("orca", e);
      busy = false;
      save.disabled = false;
      return;
    }
    close();
  };
  onEnter(input, () => void submit());
  save.onclick = () => void submit();

  edit = { id: tab.id, pop, anchor, close };
  document.body.append(pop);
  placeEdit(pop, anchor);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onKey);
  input.focus();
  input.select();
}
