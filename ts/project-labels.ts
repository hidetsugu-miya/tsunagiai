// The labels of the projects (A-56, #1899, #1901): a short text and one of six colors that the owner puts next to a project's name in the development screen's list, so that projects with the same folder name can be told apart.
// A project is told by its place (the name of the saved environment, null for this machine) and its key in Orca's list, as `project-labels.json` keys it (`project_labels.rs`). The labels of a saved environment's projects are saved on this machine and edited here; nothing is read from or written to the environment.
// Only the main window reads them (`loadProjectLabels`, at the start of the Orca screen); a window of a tab of its own draws none.
// The list of the projects draws `labelNode` after the name and `labelEditButton` beside the row. The rows of the work and the choice of the project when handing over to Orca (#1902) take `labelNode` (the menu: `labelOf`) and `onProjectLabelsChange` as they are, and put `labelKeyOf` into what decides that a row is drawn again.
import type { ProjectLabel } from "./bindings/ProjectLabel";
import { composing, onEnter, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { TAG_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

// The six colors that Rust takes (`COLORS` of `project_labels.rs`), with the name that the screen reads out for each. The first is the color of a new label.
const COLORS = [
  ["green", "緑"],
  ["blue", "青"],
  ["orange", "橙"],
  ["purple", "紫"],
  ["red", "赤"],
  ["gray", "灰"],
] as const;
type Color = (typeof COLORS)[number][0];
// A color that is not one of the six (a file edited by hand) is drawn gray.
const colorOf = (color: string): Color => COLORS.find(([name]) => name === color)?.[0] ?? "gray";
// The longest text, as Rust counts it (characters); the field counts UTF-16 units, which is the same or stricter.
const MAX_TEXT = 20;

// All the labels, as the last read or the last save answered. A change of them is told to `listeners`.
let labels: ProjectLabel[] = [];
// Raised by a save, so that a read that was on its way before it does not put the older labels back.
let version = 0;
const listeners: (() => void)[] = [];

// Calls `listener` after the labels changed: the first read, and a save.
export function onProjectLabelsChange(listener: () => void) {
  listeners.push(listener);
}

const notify = () => {
  for (const listener of listeners) listener();
};

const find = (environment: string | null, project: string) => labels.find((l) => l.environment === environment && l.project === project);

// What a row of a project draws of its label (null: none), for the key that decides whether the list is drawn again.
export function labelKeyOf(environment: string | null, project: string): [string, string] | null {
  const label = find(environment, project);
  return label === undefined ? null : [label.text, label.color];
}

// The text and the color (one of the six) of a project's label, or null when it has none: for a place that draws the tag in another form (the tag of a row of a menu).
export function labelOf(environment: string | null, project: string): { text: string; color: string } | null {
  const label = find(environment, project);
  return label === undefined ? null : { text: label.text, color: colorOf(label.color) };
}

// The label of a project as a tag (text only, never markup), or null when it has none.
export function labelNode(environment: string | null, project: string) {
  const label = labelOf(environment, project);
  if (label === null) return null;
  const node = tag("span", "project-label", label.text);
  node.dataset.color = label.color;
  node.title = label.text;
  return node;
}

// Reads the labels, once. A file that cannot be read is written to the log and no label is drawn.
export async function loadProjectLabels() {
  const at = version;
  try {
    const read = await invoke("project_labels");
    if (at !== version) return;
    labels = read;
  } catch (e) {
    logError("orca", e);
    return;
  }
  notify();
}

type Edit = { environment: string | null; project: string; pop: HTMLElement; anchor: HTMLElement; close: () => void };
let edit: Edit | null = null;

const isEditing = (environment: string | null, project: string) => edit?.environment === environment && edit.project === project;

// The edit button that the list draws now for a project (the list is drawn again while its popup is open).
const buttonOf = (environment: string | null, project: string) =>
  [...document.querySelectorAll<HTMLElement>(".orca-label-edit")].find((b) => b.dataset.labelProject === project && (b.dataset.labelEnvironment ?? null) === environment);

export function closeLabelEdit() {
  edit?.close();
}

// Under `anchor`, with its right edge on the anchor's, and inside the window.
function placeEdit(pop: HTMLElement, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8))}px`;
}

// Called before the list is drawn again: when the focus is on a project's edit button, the function it returns puts the focus on that project's new button (A-56). The new button is hidden until it has the focus, so it is shown for the moment of the call.
export function keepLabelEditFocus() {
  const active = document.activeElement as HTMLElement | null;
  if (active === null || !active.classList.contains("orca-label-edit")) return () => {};
  const environment = active.dataset.labelEnvironment ?? null;
  const project = active.dataset.labelProject ?? "";
  return () => {
    const button = buttonOf(environment, project);
    if (button === undefined) return;
    button.style.visibility = "visible";
    button.focus({ preventScroll: true });
    button.style.removeProperty("visibility");
  };
}

// Called after the list was drawn again: the popup stays (with what was typed in it) under its project's new button, and goes when the project's row is gone.
export function syncLabelEdit() {
  if (edit === null) return;
  const button = buttonOf(edit.environment, edit.project);
  if (button === undefined) return edit.close();
  edit.anchor = button;
  button.setAttribute("aria-expanded", "true");
  placeEdit(edit.pop, button);
}

// The popup of a project's label: a field, the six colors, 「消す」 and 「保存」. Enter saves, Escape and a press elsewhere close it, and a failed save is a card and leaves it open.
function openEdit(anchor: HTMLElement, environment: string | null, project: string) {
  closeLabelEdit();
  const current = find(environment, project);
  let color = colorOf(current?.color ?? COLORS[0][0]);
  const pop = tag("div", "pop project-label-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "ラベル");
  const input = tag("input", "project-label-input");
  input.type = "text";
  input.maxLength = MAX_TEXT;
  input.value = current?.text ?? "";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "ラベル");
  const swatches = COLORS.map(([name, read]) => {
    const swatch = tag("button", "project-label-swatch");
    swatch.type = "button";
    swatch.dataset.color = name;
    swatch.setAttribute("aria-label", read);
    swatch.setAttribute("aria-pressed", String(name === color));
    swatch.onclick = () => {
      color = name;
      for (const s of swatches) s.setAttribute("aria-pressed", String(s === swatch));
      input.focus();
    };
    return swatch;
  });
  const colors = tag("div", "project-label-colors");
  colors.append(...swatches);
  const clear = tag("button", "text-btn danger", "消す");
  clear.type = "button";
  clear.disabled = current === undefined;
  const save = tag("button", "text-btn primary", "保存");
  save.type = "button";
  const actions = tag("div", "project-label-actions");
  actions.append(clear, save);
  pop.append(input, colors, actions);

  const onPress = (e: PointerEvent) => {
    const target = e.target as Element;
    // The button of this project toggles it (its own click).
    if (!pop.contains(target) && target.closest(".orca-label-edit") !== edit?.anchor) closeEdit();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || composing(e)) return;
    const back = edit?.anchor;
    closeEdit();
    back?.focus();
  };
  const closeEdit = () => {
    if (edit?.pop !== pop) return;
    pop.remove();
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("keydown", onKey);
    edit.anchor.setAttribute("aria-expanded", "false");
    edit = null;
  };

  let busy = false;
  const submit = async (text: string) => {
    if (busy) return;
    busy = true;
    save.disabled = true;
    clear.disabled = true;
    let saved: ProjectLabel[];
    try {
      saved = await invoke("project_label_set", { environment, project, text, color });
    } catch (e) {
      showFailure("orca", e);
      busy = false;
      save.disabled = false;
      clear.disabled = current === undefined;
      return;
    }
    version++;
    labels = saved;
    closeEdit();
    notify();
  };
  onEnter(input, () => void submit(input.value));
  save.onclick = () => void submit(input.value);
  clear.onclick = () => void submit("");

  edit = { environment, project, pop, anchor, close: closeEdit };
  anchor.setAttribute("aria-expanded", "true");
  document.body.append(pop);
  placeEdit(pop, anchor);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onKey);
  input.focus();
  input.select();
}

// The button at the side of a project's row, which opens the popup of its label (it shows while the pointer is on the row or the focus is in it). It is not in the row's button, so a press on it never selects the project.
export function labelEditButton(environment: string | null, project: string) {
  const button = tag("button", "icon-btn orca-label-edit");
  button.type = "button";
  button.setAttribute("aria-label", "ラベルを編集");
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", String(isEditing(environment, project)));
  button.dataset.labelProject = project;
  if (environment !== null) button.dataset.labelEnvironment = environment;
  button.innerHTML = TAG_SVG;
  button.onclick = () => (isEditing(environment, project) ? closeLabelEdit() : openEdit(button, environment, project));
  return button;
}
