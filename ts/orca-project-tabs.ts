import type { OrcaStatus } from "./bindings/OrcaStatus";
import type { PopoutFeatureKind } from "./bindings/PopoutFeatureKind";
import { composing, onEnter, tag } from "./dom.js";
import { showFailure } from "./error-card.js";
import type { BotColor } from "./orca-bots.js";
import type { StatusCounts } from "./orca-status.js";
import { GROUP_COLORS, type GroupColor, nextGroupColor } from "./project-groups.js";

// Matches `MAX_NAME` of `project_groups.rs`.
const MAX_NAME = 64;

export interface GroupTabProject {
  key: string;
  environment: string | null;
  path: string | null;
  // Set when the tab is the group of one worktree of the project, not of its main worktree (A-58).
  worktree: string | null;
  name: string;
  status: OrcaStatus;
}

export type FeatureTabKind = "mail" | "calendar" | "todo" | "slack" | "database" | "jira";

export const FEATURE_TAB_NAMES: Record<FeatureTabKind, string> = {
  mail: "メール",
  calendar: "カレンダー",
  todo: "Todo",
  slack: "Slack",
  database: "データベース",
  jira: "Jira",
};

export const featureTabId = (kind: FeatureTabKind) => `feat:${kind}`;

const POPOUT_FEATURES = new Set<PopoutFeatureKind>(["mail", "calendar", "todo", "slack", "database", "jira"]);
export const isPopoutFeature = (kind: string | undefined): kind is PopoutFeatureKind => kind !== undefined && POPOUT_FEATURES.has(kind as PopoutFeatureKind);

export interface GroupTabBot {
  id: string;
  environment: string | null;
  color: BotColor;
  avatar: string | null;
}

export interface GroupTab {
  id: string;
  groupName: string | null;
  name: string;
  color: GroupColor | null;
  bot?: GroupTabBot;
  status: OrcaStatus;
  statusCounts?: StatusCounts;
  selected: boolean;
  projects: GroupTabProject[];
  feature?: FeatureTabKind;
}

// What the edit reads of a tab: the window of a group (A-46) has no more than this of it.
export type GroupEditTab = Pick<GroupTab, "id" | "name" | "color">;

type GroupEdit = { id: string | null; inStrip: boolean; inFeed: boolean; feedAnchor: string | null; pop: HTMLElement; anchor: HTMLElement; close: () => void };
let edit: GroupEdit | null = null;

export function closeGroupEdit(stripOnly = false) {
  if (edit !== null && (!stripOnly || edit.inStrip)) edit.close();
}

function placeEdit(pop: HTMLElement, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 8))}px`;
}

export function syncGroupEdit(root?: ParentNode) {
  if (edit === null) return;
  if (edit.inFeed && edit.id !== null) {
    const feed = document.getElementById("orca-feed");
    const box = feed === null ? undefined : [...feed.querySelectorAll<HTMLElement>("[data-group-box]")].find((el) => el.dataset.groupBox === edit!.id);
    const anchor = box?.querySelector<HTMLElement>(edit.feedAnchor ?? ".orca-active-group-edit") ?? box?.querySelector<HTMLElement>(".orca-active-group-head") ?? null;
    if (anchor === null) return edit.close();
    edit.anchor = anchor;
    placeEdit(edit.pop, anchor);
    return;
  }
  if (!edit.inStrip) {
    if (!edit.anchor.isConnected) return edit.close();
    placeEdit(edit.pop, edit.anchor);
    return;
  }
  if (root === undefined) return;
  const anchor = [...root.querySelectorAll<HTMLElement>(".orca-ptab")].find((el) => el.dataset.groupTab === edit!.id);
  if (anchor === undefined) return edit.close();
  edit.anchor = anchor;
  placeEdit(edit.pop, anchor);
}

interface GroupPopupOptions {
  id: string | null;
  ariaLabel: string;
  submitLabel: string;
  initialName: string;
  initialColor: GroupColor;
  anchor: HTMLElement;
  onSave: (name: string, color: GroupColor) => Promise<void>;
}

function openGroupPopup(opts: GroupPopupOptions) {
  closeGroupEdit();
  let color: GroupColor = opts.initialColor;
  const pop = tag("div", "pop project-group-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", opts.ariaLabel);

  const input = tag("input", "project-group-input");
  input.type = "text";
  input.maxLength = MAX_NAME;
  input.value = opts.initialName;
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

  const save = tag("button", "text-btn primary", opts.submitLabel);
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
    const back = edit?.anchor.querySelector<HTMLElement>(".orca-ptab-btn") ?? (edit?.anchor.isConnected ? edit.anchor : null);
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
      await opts.onSave(input.value, color);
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

  const inStrip = opts.id !== null && opts.anchor.closest(".orca-ptab") !== null;
  const inFeed = opts.id !== null && opts.anchor.closest("#orca-feed") !== null;
  const feedAnchor = !inFeed ? null : opts.anchor.classList.contains("orca-active-group-edit") ? ".orca-active-group-edit" : ".orca-active-group-head";
  edit = { id: opts.id, inStrip, inFeed, feedAnchor, pop, anchor: opts.anchor, close };
  document.body.append(pop);
  placeEdit(pop, opts.anchor);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("keydown", onKey);
  input.focus();
  input.select();
}

export function openGroupCreate(anchor: HTMLElement, onSave: (name: string, color: GroupColor) => Promise<void>) {
  openGroupPopup({
    id: null,
    ariaLabel: "グループを追加",
    submitLabel: "追加",
    initialName: "",
    initialColor: nextGroupColor(),
    anchor,
    onSave,
  });
}

export function openGroupEdit<T extends GroupEditTab>(tab: T, anchor: HTMLElement, onSave: (tab: T, name: string, color: GroupColor) => Promise<void>) {
  openGroupPopup({
    id: tab.id,
    ariaLabel: "グループを編集",
    submitLabel: "保存",
    initialName: tab.name,
    initialColor: tab.color ?? nextGroupColor(),
    anchor,
    onSave: (name, color) => onSave(tab, name, color),
  });
}
