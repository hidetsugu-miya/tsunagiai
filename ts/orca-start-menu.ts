import type { OrcaAgent } from "./bindings/OrcaAgent";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import { tag } from "./dom.js";
import { AGENT_SVG, CHEVRON_SVG, CLAUDE_SVG, SCRATCHPAD_SVG, TERMINAL_SVG, withClass } from "./icons.js";
import { invoke } from "./ipc.js";
import { closeMenu, type MenuItem, openMenu, showMenu } from "./menu.js";
import { openProjectPicker, type ProjectRow } from "./orca-project-picker.js";

export type StartKind = "claude" | "terminal" | "agent";

export interface StartMenuHost {
  places(): (string | null)[];
  listShown(): boolean;
  selected(): string | null;
  active(): { key: string; environment: string | null } | null;
  projectName(key: string, environment: string | null): string;
  projects(): ProjectRow[];
  recent(projects: ProjectRow[]): ProjectRow[];
  recordRecent(environment: string | null, projectKey: string): void;
  worktrees(key: string, environment: string | null): OrcaWorktree[] | null;
  start(kind: StartKind, worktree: OrcaWorktree, agent?: string): unknown;
  scratchpad(anchor: Element, worktree: OrcaWorktree, targetKey: string): unknown;
  readFailed(place: string | null, error: unknown): void;
}

let host: StartMenuHost;

export function initStartMenu(on: StartMenuHost) {
  host = on;
}

export const worktreeLabel = (w: { repo: string; branch: string }) => `${w.repo} ・ ${w.branch}`;

const agentLists = new Map<string | null, OrcaAgent[] | null>();
const agentReadAt = new Map<string | null, number>();
const AGENTS_TRUST_MS = 60_000;
const agentReads = new Map<string | null, Promise<void>>();

export function readAgents(force: boolean) {
  const want = host.places();
  for (const place of [...agentLists.keys(), ...agentReads.keys()]) {
    if (want.includes(place)) continue;
    agentLists.delete(place);
    agentReadAt.delete(place);
    agentReads.delete(place);
  }
  if (!host.listShown()) return;
  const stale = (place: string | null) => agentLists.get(place) === null || Date.now() - agentReadAt.get(place)! >= AGENTS_TRUST_MS;
  for (const place of want) if (!agentReads.has(place) && (!agentLists.has(place) || (force && stale(place)))) readAgentsOf(place);
}

function readAgentsOf(place: string | null) {
  const take = (agents: OrcaAgent[] | null, error?: unknown) => {
    if (agentReads.get(place) !== read) return;
    agentReads.delete(place);
    if (!host.listShown()) return;
    agentLists.set(place, agents);
    agentReadAt.set(place, Date.now());
    if (agents === null) host.readFailed(place, error);
  };
  const read: Promise<void> = invoke("orca_agents_installed", { environment: place }).then(
    (agents) => take(agents),
    (e) => take(null, e),
  );
  agentReads.set(place, read);
}

export async function agentsOfPlace(place: string | null): Promise<OrcaAgent[]> {
  if (!agentLists.has(place) && !agentReads.has(place)) readAgentsOf(place);
  await agentReads.get(place);
  return agentLists.get(place) ?? [];
}

export async function openStartMenu(anchor: Element, chosen?: { key: string; environment: string | null }) {
  const from = host.selected();
  if (from === null) return;
  const target = chosen ?? host.active();
  if (target === null) return;
  const place = target.environment;
  if (!agentLists.has(place) && !agentReads.has(place)) {
    readAgents(false);
    if (!agentLists.has(place) && !agentReads.has(place)) readAgentsOf(place);
  }
  await agentReads.get(place);
  if (host.selected() !== from || !host.listShown()) return;
  const list = agentLists.get(place);
  if (list === undefined) return;
  const header = tag("button", "orca-start-project");
  header.type = "button";
  header.setAttribute("role", "menuitem");
  header.dataset.project = target.key;
  header.append(tag("span", "orca-start-project-name", host.projectName(target.key, place)));
  if (place !== null) {
    const env = tag("span", "orca-env", place);
    env.title = place;
    header.append(env);
  }
  const chevron = tag("span", "orca-start-project-chevron");
  chevron.setAttribute("aria-hidden", "true");
  chevron.innerHTML = CHEVRON_SVG;
  header.append(chevron);
  header.onclick = () => {
    const projects = host.projects();
    openProjectPicker(
      anchor,
      projects,
      ([picked]) => {
        host.recordRecent(picked.environment, picked.key);
        void openStartMenu(anchor, { key: picked.key, environment: picked.environment });
      },
      { recent: host.recent(projects) },
    );
  };
  const row = (label: string, icon: string, pick: (worktree: OrcaWorktree) => unknown): MenuItem => ({ label, color: "var(--accent)", icon, current: false, pick: () => chooseWorktree(anchor, target.key, place, pick) });
  const rows: MenuItem[] = [
    ...(list?.some((a) => a.id === "claude") ? [row("Claude を起動", withClass(CLAUDE_SVG, "orca-start-claude"), (w) => host.start("claude", w))] : []),
    ...(list ?? []).filter((a) => a.id !== "claude").map((a) => row(`${a.name} を起動`, AGENT_SVG, (w) => host.start("agent", w, a.id))),
  ];
  openMenu(anchor, rows, {
    header,
    icons: [
      { label: "ターミナルを開く", icon: TERMINAL_SVG, pick: () => chooseWorktree(anchor, target.key, place, (w) => host.start("terminal", w)) },
      { label: "スクラッチパッド", icon: SCRATCHPAD_SVG, pick: () => chooseWorktree(anchor, target.key, place, (w) => host.scratchpad(anchor, w, target.key)) },
    ],
  });
}

function chooseWorktree(anchor: Element, key: string, environment: string | null, act: (worktree: OrcaWorktree) => unknown) {
  const mine = host.worktrees(key, environment);
  if (mine === null) return;
  if (mine.length === 1) act(mine[0]);
  else openWorktreeDialog(anchor, mine, null, act);
}

export function openWorktreeDialog(anchor: Element, worktrees: OrcaWorktree[], chosen: string | null, pick: (worktree: OrcaWorktree) => unknown) {
  const pop = tag("div", "menu orca-dest-pop");
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "起動先の worktree");
  const filter = tag("input");
  filter.setAttribute("aria-label", "worktree を絞り込む");
  filter.placeholder = "worktree を絞り込む";
  filter.autocomplete = "off";
  const rows = tag("div", "orca-dest-list");
  const drawRows = () => {
    const q = filter.value.trim().toLowerCase();
    const hits = worktrees.filter((w) => worktreeLabel(w).toLowerCase().includes(q));
    rows.replaceChildren(
      ...(hits.length
        ? hits.map((w) => {
            const b = tag("button");
            b.type = "button";
            b.dataset.path = w.path;
            b.setAttribute("aria-current", String(w.path === chosen));
            b.append(tag("b", "", w.repo), tag("span", "", w.branch));
            b.onclick = () => {
              closeMenu();
              pick(w);
            };
            return b;
          })
        : [tag("p", "empty", "該当する worktree がありません")]),
    );
  };
  filter.oninput = drawRows;
  drawRows();
  pop.append(filter, rows);
  showMenu(anchor, pop);
  filter.focus();
}
