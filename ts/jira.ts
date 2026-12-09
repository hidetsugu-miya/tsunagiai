import type { OrcaProject } from "./bindings/OrcaProject";
import { $, tag } from "./dom.js";
import { logError } from "./error-card.js";
import { confirmCloseDraft } from "./hint.js";
import { CLOSE_SVG, TICKET_SVG } from "./icons.js";
import { invoke } from "./ipc.js";
import { screenOn, whileOn } from "./menu-state.js";
import { activeOrcaProject, listedProjectName, listedProjects } from "./orca.js";
import { createJiraListController, type JiraPlace } from "./orca-jira.js";
import { createJiraTabStore, jiraTitleOf } from "./orca-jira-tab.js";
import { initSplit } from "./split.js";
import { show } from "./view.js";

const THIS_MACHINE = "このマシン";

let projects: OrcaProject[] = [];
let currentPlace: JiraPlace | null = null;
let openTabIds: string[] = [];
let activeTabId: string | null = null;
let visible = false;
let loadSeq = 0;

const list = createJiraListController("jira");
const store = createJiraTabStore({
  noticePrefix: "jira",
  editorPrefix: "jira",
  onCreated: () => drawTabs(),
  onChange: (target, project, key, patch) => {
    if (samePlace(currentPlace, { environment: target, project })) list.applyChange(key, patch);
  },
  onReloadSections: (target, project) => {
    if (samePlace(currentPlace, { environment: target, project })) void list.reloadSections();
  },
});

const placeKey = (p: JiraPlace) => JSON.stringify([p.environment, p.project]);
const projectPlace = (p: OrcaProject): JiraPlace => ({ environment: p.environment ?? null, project: p.key });
const samePlace = (a: JiraPlace | null, b: JiraPlace | null) => a !== null && b !== null && a.environment === b.environment && a.project === b.project;

function drawProjectSelect() {
  const select = $<HTMLSelectElement>("jira-project");
  const options: [string, string][] = projects.map((p) => {
    const place = projectPlace(p);
    return [placeKey(place), p.environment ? `${p.name} (${p.environment})` : p.name];
  });
  const key = JSON.stringify(options);
  if (select.dataset.options !== key) {
    select.dataset.options = key;
    select.replaceChildren(
      ...options.map(([v, text]) => {
        const option = tag("option", "", text);
        option.value = v;
        return option;
      }),
    );
  }
  select.disabled = projects.length === 0;
  select.value = currentPlace !== null ? placeKey(currentPlace) : "";
  const env = $("jira-project-env");
  env.hidden = currentPlace === null;
  if (currentPlace !== null) env.textContent = currentPlace.environment ?? THIS_MACHINE;
}

function closeTabById(id: string) {
  const idx = openTabIds.indexOf(id);
  if (idx < 0) return;
  openTabIds = openTabIds.filter((x) => x !== id);
  store.closeTab(id);
  if (activeTabId === id) activeTabId = openTabIds[Math.min(idx, openTabIds.length - 1)] ?? null;
  drawTabs();
}

function drawTabs() {
  const strip = $("jira-tabs");
  const nodes: HTMLElement[] = [];
  for (const id of openTabIds) {
    const t = store.getTab(id);
    if (!t) continue;
    const title = jiraTitleOf(t);
    const wrap = tag("div", "jira-tab");
    wrap.setAttribute("role", "presentation");
    wrap.dataset.jiraTabId = id;
    const btn = tag("button", "jira-tab-btn");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(id === activeTabId));
    const ic = tag("span", "jira-tab-ic");
    ic.innerHTML = TICKET_SVG;
    btn.append(ic, tag("span", "jira-tab-title", title));
    btn.onclick = () => {
      activeTabId = id;
      drawTabs();
    };
    const close = tag("button", "icon-btn jira-tab-close");
    close.type = "button";
    close.setAttribute("aria-label", `${title}を閉じる`);
    close.innerHTML = CLOSE_SVG;
    close.onclick = () => {
      if (store.hasDraft(id)) confirmCloseDraft(close, () => closeTabById(id));
      else closeTabById(id);
    };
    wrap.append(btn, close);
    nodes.push(wrap);
  }
  strip.replaceChildren(...nodes);
  const body = $("jira-body");
  if (activeTabId === null) {
    store.showTabs([]);
    body.replaceChildren();
  } else {
    store.showTabs([{ id: activeTabId, host: body }]);
  }
}

function openTicket(key: string, boardId: number) {
  if (currentPlace === null) return;
  const { tab } = store.openTab(currentPlace.environment, currentPlace.project, key, boardId);
  if (!openTabIds.includes(tab.id)) openTabIds.push(tab.id);
  activeTabId = tab.id;
  drawTabs();
}

function openNewTicket(boardId: number, sprintId: number | null) {
  if (currentPlace === null) return;
  const tab = store.openNewTab(currentPlace.environment, currentPlace.project, boardId, sprintId);
  if (!openTabIds.includes(tab.id)) openTabIds.push(tab.id);
  activeTabId = tab.id;
  drawTabs();
}

async function pickInitialPlace(listProjects: OrcaProject[]): Promise<JiraPlace | null> {
  if (listProjects.length === 0) return null;
  const places = listProjects.map(projectPlace);
  if (currentPlace !== null && places.some((p) => samePlace(p, currentPlace))) return currentPlace;
  const active = activeOrcaProject();
  if (active !== null && places.some((p) => samePlace(p, active))) return active;
  try {
    const conns = await invoke("jira_connections");
    const connected = places.find((p) => conns.some((c) => c.environment === p.environment && c.project === p.project));
    if (connected) return connected;
  } catch (e) {
    logError("jira", e);
  }
  return places[0];
}

async function refreshProjects() {
  if (!screenOn("jira")) return;
  const seq = ++loadSeq;
  let nextProjects = listedProjects();
  if (nextProjects.length === 0) {
    try {
      const overview = await invoke("orca_overview", { scope: "screen", target: null });
      if (seq !== loadSeq || !visible || !screenOn("jira")) return;
      nextProjects = overview.projects;
    } catch (e) {
      if (seq !== loadSeq) return;
      logError("jira", e);
    }
  }
  projects = nextProjects;
  const picked = await pickInitialPlace(projects);
  if (seq !== loadSeq || !visible || !screenOn("jira")) return;
  currentPlace = picked;
  drawProjectSelect();
  list.sync(visible && screenOn("jira"), currentPlace);
}

export function showJira() {
  show("jira");
  visible = true;
  if (!screenOn("jira")) return;
  void refreshProjects();
}

export function hideJira() {
  visible = false;
  list.sync(false, currentPlace);
}

export function initJiraScreen() {
  initSplit($("jira"), $("jira-side-split"), { side: "left", min: 0.15, max: 0.45, initial: 0.28, property: "--side-w" });
  list.init({
    open: openTicket,
    create: openNewTicket,
    active: () => visible && screenOn("jira"),
    projectName: (env, proj) => projects.find((p) => (p.environment ?? null) === env && p.key === proj)?.name ?? listedProjectName(env, proj),
  });
  $<HTMLSelectElement>("jira-project").onchange = (e) => {
    const val = (e.target as HTMLSelectElement).value;
    const found = projects.find((p) => placeKey(projectPlace(p)) === val);
    currentPlace = found ? projectPlace(found) : null;
    drawProjectSelect();
    list.sync(visible && screenOn("jira"), currentPlace);
  };
  whileOn(
    "jira",
    () => {
      if (visible) void refreshProjects();
    },
    () => {
      list.sync(false, currentPlace);
    },
  );
  drawProjectSelect();
  drawTabs();
}
