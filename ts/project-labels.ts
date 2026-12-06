// A-56: the labels of a saved environment's projects are saved on this machine; nothing is read from or written to the environment.
// Only the main window reads them; a window of a tab of its own draws none.
import type { ProjectLabel } from "./bindings/ProjectLabel";
import { composing, onEnter, tag } from "./dom.js";
import { logError, showFailure } from "./error-card.js";
import { TAG_SVG } from "./icons.js";
import { invoke } from "./ipc.js";

// Must match `COLORS` of `project_labels.rs`. The first is the color of a new label.
const COLORS = [
  ["green", "緑"],
  ["blue", "青"],
  ["orange", "橙"],
  ["purple", "紫"],
  ["red", "赤"],
  ["gray", "灰"],
] as const;
type Color = (typeof COLORS)[number][0];
// A file edited by hand may hold another color: it is drawn gray.
const colorOf = (color: string): Color => COLORS.find(([name]) => name === color)?.[0] ?? "gray";
// The longest text, as Rust counts it (characters); the field counts UTF-16 units, which is the same or stricter.
const MAX_TEXT = 20;

let labels: ProjectLabel[] = [];
// Raised by a save, so that a read that was on its way before it does not put the older labels back.
let version = 0;
const listeners: (() => void)[] = [];

export function onProjectLabelsChange(listener: () => void) {
  listeners.push(listener);
  return () => {
    const i = listeners.indexOf(listener);
    if (i >= 0) listeners.splice(i, 1);
  };
}

const notify = () => {
  for (const listener of listeners) listener();
};

const find = (environment: string | null, project: string) => labels.find((l) => l.environment === environment && l.project === project);

export function labelKeyOf(environment: string | null, project: string): [string, string] | null {
  const label = find(environment, project);
  return label === undefined ? null : [label.text, label.color];
}

export function labelOf(environment: string | null, project: string): { text: string; color: string } | null {
  const label = find(environment, project);
  return label === undefined ? null : { text: label.text, color: colorOf(label.color) };
}

// Text only, never markup.
export function labelNode(environment: string | null, project: string) {
  const label = labelOf(environment, project);
  if (label === null) return null;
  const node = tag("span", "project-label", label.text);
  node.dataset.color = label.color;
  node.title = label.text;
  return node;
}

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

// Looked up each time: the list is drawn again while its popup is open.
const buttonOf = (environment: string | null, project: string) =>
  [...document.querySelectorAll<HTMLElement>(".orca-label-edit")].find((b) => b.dataset.labelProject === project && (b.dataset.labelEnvironment ?? null) === environment);

export function closeLabelEdit() {
  edit?.close();
}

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

export function syncLabelEdit() {
  if (edit === null) return;
  const button = buttonOf(edit.environment, edit.project);
  if (button === undefined) return edit.close();
  edit.anchor = button;
  button.setAttribute("aria-expanded", "true");
  placeEdit(edit.pop, button);
}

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

// Beside the row's button, not in it, so a press on it never selects the project.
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
