import type { MenuScreen } from "./bindings/MenuScreen";
import { $ } from "./dom.js";
import { showFailure } from "./error-card.js";
import { invoke } from "./ipc.js";
import { syncMailClaude } from "./mail-claude.js";
import { screenOn, whileOn } from "./menu-state.js";
import { syncMailSide } from "./thread.js";
import { toast } from "./toast.js";

let claudeReady = false;
export const syncSummaryButton = () => {
  $("thread-summary").hidden = $("thread").hidden || !claudeReady;
};
export function setClaudeReady(ready: boolean) {
  claudeReady = ready;
  syncSummaryButton();
}

export type View = "list" | "login" | "calendar" | "todo" | "settings" | "prompt" | "slack-list" | "slack-channel" | "slack-thread" | "orca" | "database" | "jira" | "new-mail";

// #main scrolls the inbox list and the new mail compose screen, so the list keeps its own position.
let listScroll = 0;

let visibleFeatures = new Set<string>();
let lastSlackView: "slack-list" | "slack-channel" | "slack-thread" = "slack-list";
export function setVisibleFeatures(features: Iterable<string>) {
  visibleFeatures = new Set(features);
}

export function restoreSlackSubView() {
  $("slack-list").hidden = lastSlackView !== "slack-list";
  $("slack-channel").hidden = lastSlackView !== "slack-channel";
  $("slack-thread").hidden = lastSlackView !== "slack-thread";
}

export function show(view: View) {
  if (!$("threads").hidden) listScroll = $("main").scrollTop;
  const isSettings = view === "settings" || view === "prompt";
  const isMail = view === "list" || view === "login" || view === "new-mail";
  const isSlack = view === "slack-list" || view === "slack-channel" || view === "slack-thread";
  if (isSlack) lastSlackView = view;
  const showMail = !isSettings && (isMail || visibleFeatures.has("mail"));
  const showCal = !isSettings && (view === "calendar" || visibleFeatures.has("calendar"));
  const showTodo = !isSettings && (view === "todo" || visibleFeatures.has("todo"));
  const showSlack = !isSettings && (isSlack || visibleFeatures.has("slack"));
  const showDb = !isSettings && (view === "database" || visibleFeatures.has("database"));
  const showJira = !isSettings && (view === "jira" || visibleFeatures.has("jira"));

  $("settings").hidden = view !== "settings";
  $("prompt").hidden = view !== "prompt";
  $("orca").hidden = isSettings;
  $("calendar").hidden = !showCal;
  $("todo").hidden = !showTodo;
  $("slack-screen").hidden = !showSlack;
  if (showSlack) {
    const activeSlack = isSlack ? view : lastSlackView;
    $("slack-list").hidden = activeSlack !== "slack-list";
    $("slack-channel").hidden = activeSlack !== "slack-channel";
    $("slack-thread").hidden = activeSlack !== "slack-thread";
  } else {
    $("slack-list").hidden = true;
    $("slack-channel").hidden = true;
    $("slack-thread").hidden = true;
  }
  $("database").hidden = !showDb;
  $("jira").hidden = !showJira;
  $("mail-screen").hidden = !showMail;
  if (isMail) {
    $("inbox-header").hidden = view !== "list";
    $("new-mail-header").hidden = view !== "new-mail";
    $("new-mail").hidden = view !== "new-mail";
    $("main").hidden = false;
    $("login").hidden = view !== "login";
    $("inbox-state").hidden = view !== "list";
    $("threads").hidden = view !== "list";
    syncMailSide(view === "list" ? "list" : view === "new-mail" ? "new-mail" : "other");
    $("main").scrollTop = view === "list" ? listScroll : 0;
    syncMailClaude();
  } else if (!showMail) {
    $("main").hidden = true;
    syncMailSide("other");
    syncMailClaude();
  } else {
    $("main").hidden = false;
    const mode = !$("new-mail").hidden ? "new-mail" : !$("threads").hidden ? "list" : "other";
    syncMailSide(mode);
    syncMailClaude();
  }
}

// Call it straight from the click: nothing may be awaited before writeText, or WKWebView refuses it.
export async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    showFailure("clipboard", e);
    return false;
  }
  toast(done);
  return true;
}

const navCounts: Record<string, number> = {};
let upcoming: number[] = [];
let sentToDock = "0:";

// The inbox is always on, so its count is not here.
const NAV_SCREEN: Record<string, MenuScreen> = { "nav-calendar": "calendar", "nav-todo": "todo", "nav-slack": "slack", "nav-orca": "orca", "nav-jira": "jira" };
// What each button's count was last set to, so that turning its screen off sets it to 0 with the same name.
const lastCounts = new Map<string, { count: number; name: string; kind: string; ahead?: number[]; cap: number }>();
for (const [id, screen] of Object.entries(NAV_SCREEN)) {
  whileOn(
    screen,
    () => {},
    () => {
      const last = lastCounts.get(id);
      if (last) setNavCount(id, 0, last.name, last.kind, id === "nav-todo" ? [] : undefined, last.cap);
    },
  );
}

// The label carries the count too: the tooltip shows the label, e.g. "受信トレイ（未読 3 件）".
// The Dock badge shows the sum of the buttons' counts (the numbers themselves, not what a button shows above its cap), and Rust adds the `upcoming` moments as the clock passes them (they are the Todo button's; the mail button leaves them as they are).
export function setNavCount(id: string, count: number, name: string, kind: string, ahead?: number[], cap = 99) {
  lastCounts.set(id, { count, name, kind, ahead, cap });
  // The count of a screen that is off is 0, whoever sets it (#680): the Dock badge adds up the counts of the screens that are on only.
  const screen = NAV_SCREEN[id];
  if (screen !== undefined && !screenOn(screen)) {
    count = 0;
    if (ahead) ahead = [];
  }
  navCounts[id] = count;
  if (ahead) upcoming = ahead.sort((a, b) => a - b);
  const sum = Object.values(navCounts).reduce((a, b) => a + b, 0);
  const sent = `${sum}:${upcoming.join(",")}`;
  if (sent !== sentToDock) {
    sentToDock = sent;
    invoke("set_badge", { count: sum, upcoming }).catch(() => {});
  }
  const b = $(id);
  const badge = b.querySelector<HTMLElement>(".nav-count")!;
  badge.hidden = count === 0;
  badge.textContent = count > cap ? `${cap}+` : String(count);
  b.setAttribute("aria-label", count === 0 ? name : `${name}（${kind} ${count} 件）`);
}
