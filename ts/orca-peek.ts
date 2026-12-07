// The terminal is shown through `showTerminals` with an owner of its own, so the work pane stays as it was: this module never touches it. A terminal is shown in one place at a time, so the Orca screen does not open it for the selected project (orca.ts).
import type { OrcaStatus } from "./bindings/OrcaStatus";
import { $, composing } from "./dom.js";
import { giveBackTerminal, isShowing, showTerminals, type TermSource } from "./orca-terminal.js";

const OWNER = "orca-peek";

export interface PeekView {
  status: OrcaStatus;
  label: string;
  project: string;
  title: string;
  environment: string | null;
  source: TermSource;
}

let target: { project: string; tab: string; opener: string } | null = null;
let held: string | null = null;
let drawn = "";
let icon: (status: OrcaStatus, label: string) => HTMLElement = () => document.createElement("span");
// The parts of the screen behind the modal, inert while it is open so that Tab stays inside.
let behind: HTMLElement[] = [];

export const peeking = () => (target === null ? null : { project: target.project, tab: target.tab });

export function openPeek(project: string, tab: string, opener: string) {
  closePeek();
  target = { project, tab, opener };
  drawn = "";
  behind = [...document.querySelectorAll<HTMLElement>("#orca-list, #content, #orca-footer")];
  for (const el of behind) el.inert = true;
  $("orca-peek").hidden = false;
}

export function drawPeek(view: PeekView | null) {
  if (target === null) return;
  if (view === null) return closePeek();
  const key = JSON.stringify([view.status, view.label, view.project, view.title, view.environment]);
  if (key !== drawn) {
    drawn = key;
    $("orca-peek-icon").replaceChildren(icon(view.status, view.label));
    $("orca-peek-project").textContent = view.project;
    $("orca-peek-title").textContent = view.title;
    const env = $("orca-peek-env");
    env.hidden = view.environment === null;
    env.textContent = view.environment ?? "";
    env.title = view.environment ?? "";
  }
  const placement = { id: view.source.handle, source: view.source, host: $("orca-peek-term") };
  if (held !== null && held !== placement.id) giveBackTerminal(held, OWNER);
  held = placement.id;
  if (!isShowing(placement, OWNER)) showTerminals([placement], placement.id, OWNER);
}

export function closePeek() {
  if (target === null) return;
  const { opener } = target;
  target = null;
  $("orca-peek").hidden = true;
  for (const el of behind) el.inert = false;
  behind = [];
  if (held !== null) giveBackTerminal(held, OWNER);
  held = null;
  document.querySelector<HTMLElement>(`#orca-feed [data-key="${CSS.escape(opener)}"]`)?.focus({ preventScroll: true });
}

export function initPeek(statusIcon: (status: OrcaStatus, label: string) => HTMLElement, select: (project: string, tab: string) => void) {
  icon = statusIcon;
  $("orca-peek-close").onclick = closePeek;
  $("orca-peek-open").onclick = () => {
    if (target === null) return;
    const { project, tab } = target;
    // Closed first, so that the terminal is the work pane's once the session is selected.
    closePeek();
    select(project, tab);
  };
  // Before the terminal sees the key: Esc is the modal's, so it is not sent to the session. An Escape that cancels IME conversion is the field's.
  document.addEventListener(
    "keydown",
    (e) => {
      if (target === null || e.key !== "Escape" || composing(e)) return;
      e.preventDefault();
      e.stopPropagation();
      closePeek();
    },
    true,
  );
}
