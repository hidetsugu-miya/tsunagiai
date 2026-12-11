import { renderGoogleCard } from "./accounts.js";
import { closeUsagePopup } from "./ai-usage-tiles.js";
import type { MenuEntry } from "./bindings/MenuEntry";
import type { MenuScreen } from "./bindings/MenuScreen";
import { $, composing, isMac } from "./dom.js";
import { showCalendar } from "./calendar.js";
import { hideCalendarClaude, syncCalendarClaude } from "./calendar-claude.js";
import { closeCreate } from "./calendar-create.js";
import { closeDetail } from "./calendar-detail.js";
import { databaseChanges, discardDatabaseChanges, showDatabase } from "./database.js";
import { closeDatabaseForm } from "./database-form.js";
import { logError } from "./error-card.js";
import { closeHint, confirmDiscardChanges } from "./hint.js";
import { hasNoAccount } from "./inbox.js";
import { POPOUT_RESTORE_SVG, POPOUT_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { hideJira, showJira } from "./jira.js";
import { openMenu } from "./menu.js";
import { pauseLsp } from "./orca-lsp.js";
import { focusPopout, isFeatureAway, restoreFeaturePopout } from "./orca-popout.js";
import { featureTabId } from "./orca-project-tabs.js";
import { closeLabelEdit } from "./project-labels.js";
import { afterScreenShown, isDatabaseMounted, isDevPaneVisible, popOutFeatureTab, showOrca, syncAppListToggle, syncWorkspaceScreen, watchFiles } from "./orca.js";
import { applyMenu, everyScreenOn } from "./menu-state.js";
import { loadSettings, selectSettingsTab, type SettingsTab } from "./settings.js";
import { showSlackList } from "./slack-list.js";
import { hideThreadClaude, syncThreadClaude } from "./slack-thread.js";
import { hideMailClaude, syncMailClaude } from "./mail-claude.js";
import { clearTodoNotices, loadTodo, renderTodo } from "./todo.js";
import { fetchOpenComments } from "./todo-comments.js";
import { hidePromptClaude } from "./todo-prompt.js";
import { todoState } from "./todo-data.js";
import { show } from "./view.js";

export type Screen = "mail" | "calendar" | "todo" | "slack" | "orca" | "database" | "jira" | "settings";

let screen: Screen | "new-mail" = "orca";
export const currentScreen = () => screen;

function markNav(name: Screen) {
  for (const [id, target] of [["nav-mail", "mail"], ["nav-calendar", "calendar"], ["nav-todo", "todo"], ["nav-slack", "slack"], ["nav-orca", "orca"], ["nav-database", "database"], ["nav-jira", "jira"], ["nav-settings", "settings"]]) {
    if (target === name) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
}

// The sidebar stays on the settings, and so does `currentScreen()`, so background work does not draw another screen under it.
export function showPromptScreen() {
  screen = "settings";
  markNav("settings");
  syncAppListToggle();
  closeUsagePopup(); // the popup of a usage tile closes with the screen
  closeHint();
  show("prompt");
  syncWorkspaceScreen("settings");
}

// The sidebar stays on the inbox, but `currentScreen()` is not "mail", so a list load or a sync does not draw the list over it.
export function showNewMailScreen() {
  screen = "new-mail";
  markNav("mail");
  syncAppListToggle();
  closeUsagePopup();
  closeHint();
  show("new-mail");
  syncWorkspaceScreen("new-mail");
}

export function restoreFeatureView(kind: "mail" | "calendar" | "todo" | "slack" | "database" | "jira") {
  if (kind === "calendar") {
    syncCalendarClaude();
  } else if (kind === "mail") {
    syncMailClaude();
  } else if (kind === "slack") {
    syncThreadClaude();
  } else if (kind === "database" && currentScreen() !== "database") {
    showDatabase();
  } else if (kind === "jira" && currentScreen() !== "jira") {
    showJira();
  }
}

export function cleanupFeature(kind: "mail" | "calendar" | "todo" | "slack" | "database" | "jira") {
  if (kind === "mail") {
    hideMailClaude();
  } else if (kind === "calendar") {
    closeDetail();
    closeCreate();
    hideCalendarClaude();
  } else if (kind === "todo") {
    clearTodoNotices();
  } else if (kind === "database") {
    closeDatabaseForm();
  } else if (kind === "jira") {
    hideJira();
  } else if (kind === "slack") {
    hideThreadClaude();
  }
}

export function confirmCloseDatabase(anchor: HTMLElement, onDiscard: () => void): boolean {
  const gathered = databaseChanges();
  if (gathered <= 0) return false;
  confirmDiscardChanges(anchor, gathered, () => {
    discardDatabaseChanges();
    onDiscard();
  });
  return true;
}

// Lightweight focus sync when switching between already-visible split panes: updates current screen & nav highlight without resetting sub-views (e.g. #new-mail, #slack-thread) or prompting DB discard.
export function focusScreen(name: Screen) {
  screen = name === "mail" && !$("new-mail").hidden ? "new-mail" : name;
  markNav(name);
  syncAppListToggle();
}

export function setScreen(name: Screen, tab?: SettingsTab, onDone?: () => void, preserveSubView = false) {
  if (name !== "orca" && name !== "settings" && focusPopout(featureTabId(name))) return;
  // The changes that the records tab gathered and did not send go when the database screen is actually hidden, so it asks first (D-10).
  const callerGuarded = name === "orca" && onDone !== undefined;
  const dbStaysVisible = name !== "settings" && isDatabaseMounted(name);
  const gathered = !callerGuarded && !$("database").hidden && name !== "database" && !dbStaysVisible ? databaseChanges() : 0;
  if (gathered > 0) {
    confirmDiscardChanges($(`nav-${name}`), gathered, () => {
      discardDatabaseChanges();
      setScreen(name, tab, onDone, preserveSubView);
    });
    return;
  }
  const keepMailCompose = preserveSubView && name === "mail" && !$("new-mail").hidden;
  screen = keepMailCompose ? "new-mail" : name;
  closeHint();
  hidePromptClaude();
  markNav(name);
  syncAppListToggle();
  closeUsagePopup();
  syncWorkspaceScreen(screen, callerGuarded);
  if (name !== "orca" && !isDevPaneVisible()) {
    // The popup of a project's label (A-56) closes with the screen, also when no press came (the keys moved to the sidebar).
    closeLabelEdit();
    pauseLsp();
    watchFiles();
  }
  if (name === "calendar") {
    showCalendar();
    syncCalendarClaude();
  } else if (name === "todo") {
    show("todo");
    if (todoState.kept) renderTodo();
    fetchOpenComments();
    // The backend keeps the completed tasks of the last load; they are fetched again only while `doneStale` is set (until a load has fetched from Todoist).
    loadTodo(false, todoState.todo === null || todoState.kept);
  } else if (name === "slack") {
    if (preserveSubView && (!$("slack-thread").hidden || !$("slack-channel").hidden)) {
      show(!$("slack-thread").hidden ? "slack-thread" : "slack-channel");
    } else {
      showSlackList();
    }
  } else if (name === "orca") {
    showOrca();
  } else if (name === "database") {
    showDatabase();
  } else if (name === "jira") {
    showJira();
  } else if (name === "settings") {
    show("settings");
    selectSettingsTab(tab ?? "google");
    renderGoogleCard();
    loadSettings();
  } else if (keepMailCompose) {
    show("new-mail");
  } else {
    show(hasNoAccount() ? "login" : "list");
  }
  afterScreenShown();
  onDone?.();
}

const MENU_BUTTONS: Record<MenuScreen, string> = {
  mail: "nav-mail",
  calendar: "nav-calendar",
  todo: "nav-todo",
  slack: "nav-slack",
  orca: "nav-orca",
  database: "nav-database",
  jira: "nav-jira",
};

let shown: MenuScreen[] = ["orca", "mail", "calendar", "todo", "slack", "database", "jira"];

// Only the development section folds; the other five show their rows under the heading only when they have some (A-5).
function setFeatFolded(sec: HTMLElement, btn: HTMLButtonElement, folded: boolean) {
  sec.classList.toggle("folded", folded);
  btn.setAttribute("aria-expanded", String(!folded));
  btn.setAttribute("aria-label", folded ? "開発を開く" : "開発を折りたたむ");
}

export function drawMenu(items: MenuEntry[]) {
  applyMenu(items);
  shown = items.filter((entry) => entry.enabled).map((entry) => entry.screen);
  const nav = $("left-nav");
  for (const { screen, enabled } of items) {
    const section = nav.querySelector<HTMLElement>(`.feat-toggle[data-screen="${screen}"]`);
    if (section) {
      nav.append(section);
      section.classList.toggle("menu-off", !enabled);
    }
    const button = $(MENU_BUTTONS[screen]);
    if (enabled) button.dataset.shortcut = `${isMac ? "⌘" : "Ctrl+"}${shown.indexOf(screen) + 1}`;
    else delete button.dataset.shortcut;
  }
  if (currentScreen() === "orca" && !shown.includes("orca")) setScreen("mail");
}

// It is caught before the focused part sees it, so a terminal does not take it.
function initMenuKeys() {
  document.addEventListener(
    "keydown",
    (e) => {
      if (!(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey || composing(e) || !/^[1-7]$/.test(e.key)) return;
      const target = shown[Number(e.key) - 1];
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      $(MENU_BUTTONS[target]).click();
    },
    true,
  );
}

export function initNav() {
  $("nav-mail").onclick = () => setScreen("mail");
  $("nav-calendar").onclick = () => setScreen("calendar");
  $("nav-todo").onclick = () => setScreen("todo");
  $("nav-slack").onclick = () => setScreen("slack");
  $("nav-orca").onclick = () => setScreen("orca");
  $("nav-database").onclick = () => setScreen("database");
  $("nav-jira").onclick = () => setScreen("jira");
  for (const kind of ["mail", "calendar", "todo", "slack", "database", "jira"] as const) {
    const btn = $<HTMLButtonElement>(`nav-${kind}`);
    const head = btn.closest<HTMLElement>(".feat-head") ?? btn;
    head.oncontextmenu = (e) => {
      if (btn.disabled) return;
      e.preventDefault();
      const away = isFeatureAway(kind);
      openMenu(
        btn,
        [
          away
            ? { label: "元のウィンドウに戻す", color: "var(--accent)", icon: POPOUT_RESTORE_SVG, current: false, pick: () => void restoreFeaturePopout(kind) }
            : { label: "別ウィンドウで開く", color: "var(--accent)", icon: POPOUT_SVG, current: false, pick: () => void popOutFeatureTab(kind) },
        ],
        { at: { x: e.clientX, y: e.clientY } },
      );
    };
  }
  for (const btn of $("left-nav").querySelectorAll<HTMLButtonElement>(".feat-fold")) {
    btn.onclick = () => {
      const sec = btn.closest<HTMLElement>(".feat-toggle");
      if (!sec) return;
      setFeatFolded(sec, btn, !sec.classList.contains("folded"));
    };
  }
  closeUsagePopup();
  $("nav-settings").onclick = () => setScreen("settings");
  initMenuKeys();
  // A list that cannot be read leaves every screen on, as the first values are, so no screen's work waits for it.
  invoke("side_menu_settings").then(
    (settings) => drawMenu(settings.items),
    (e) => {
      logError("side-menu", e);
      drawMenu(everyScreenOn());
    },
  );
}
