// The plus of the Orca work pane (A-16, A-29): its menu (the project switcher, the icons of the terminal and the scratchpad, the rows of the AI CLIs of the place), the AI CLIs each place can start and the dialog of the worktrees. What follows a start (the new tab followed, the group joined, the scratchpad's name asked for) is the screen's, handed over by `initStartMenu`.
import type { OrcaAgent } from "./bindings/OrcaAgent";
import type { OrcaWorktree } from "./bindings/OrcaWorktree";
import { tag } from "./dom.js";
import { AGENT_SVG, CHEVRON_SVG, CLAUDE_SVG, SCRATCHPAD_SVG, TERMINAL_SVG, withClass } from "./icons.js";
import { invoke } from "./ipc.js";
import { closeMenu, type MenuItem, openMenu, showMenu } from "./menu.js";
import { openProjectPicker, type ProjectRow } from "./orca-project-picker.js";

export type StartKind = "claude" | "terminal" | "agent";

export interface StartMenuHost {
  // The places whose AI CLI lists are held (null: this machine, else the name of a saved environment): none while the screen has no read or the command is missing.
  places(): (string | null)[];
  // The Orca screen is shown: nothing is read or kept otherwise.
  listShown(): boolean;
  // The key of the selected project, null when the screen has no read or no project is selected.
  selected(): string | null;
  // The project the plus acts on by default: the selected tab's, else the selected project's (of the group's).
  active(): { key: string; environment: string | null } | null;
  projectName(key: string, environment: string | null): string;
  // The rows of the project picker, in the order of the list.
  projects(): ProjectRow[];
  // The worktrees of a project, null when the screen has no read.
  worktrees(key: string, environment: string | null): OrcaWorktree[] | null;
  start(kind: StartKind, worktree: OrcaWorktree, agent?: string): unknown;
  scratchpad(anchor: Element, worktree: OrcaWorktree, targetKey: string): unknown;
  // The read of a place's AI CLI list failed: its card says so already, or the failure is shown.
  readFailed(place: string | null, error: unknown): void;
}

let host: StartMenuHost;

export function initStartMenu(on: StartMenuHost) {
  host = on;
}

export const worktreeLabel = (w: { repo: string; branch: string }) => `${w.repo} ・ ${w.branch}`;

// The AI CLIs that each place can start (A-16), by place (null: this machine, else the name of a saved environment): the list, or null when it could not be read. Held only for the places of the screen's lists, and read when the screen is shown (a list read less than a minute ago is trusted), not by the clock.
const agentLists = new Map<string | null, OrcaAgent[] | null>();
// When each list of `agentLists` was read, and how long a list that was read is trusted when the screen is shown again.
const agentReadAt = new Map<string | null, number>();
const AGENTS_TRUST_MS = 60_000;
// The reads on their way, by place: the plus waits for the one of its place when that place was never read, and a read that is not in this map any more (its place left the lists, or a newer read took its turn) is dropped when it ends.
const agentReads = new Map<string | null, Promise<void>>();

// Reads the AI CLIs of the places of the lists (A-16): this machine, and the target when it is a saved environment that is listed. A place that left the lists is forgotten and its read is dropped; nothing is read while another screen is shown, or the command is missing.
// A place that was read (well or not) is read again only by `force` (the screen being shown), never by the clock, and then only when its list could not be read or was read a minute ago or more.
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
    // Dropped: the place left the lists, or a newer read of it took its turn.
    if (agentReads.get(place) !== read) return;
    agentReads.delete(place);
    // The screen was left meanwhile: nothing is kept or shown.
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

// The AI CLIs a place can start (A-16): the list read for it, which is waited for when its read is on its way or was never made; none when it failed.
export async function agentsOfPlace(place: string | null): Promise<OrcaAgent[]> {
  if (!agentLists.has(place) && !agentReads.has(place)) readAgentsOf(place);
  await agentReads.get(place);
  return agentLists.get(place) ?? [];
}

// The plus (A-16, A-29): at the top a project switcher row (`.orca-start-project`) that defaults to the active tab's project (or the group's representative project), then a separator, then the row of the icons of "ターミナルを開く" and "スクラッチパッド" above a line and the rows of the AI CLIs that the target project's place can start ("Claude を起動" first, when it is listed).
// A place whose list was never read is waited for first.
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
  header.onclick = () => openProjectPicker(anchor, host.projects(), ([picked]) => void openStartMenu(anchor, { key: picked.key, environment: picked.environment }));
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

// A project with one worktree acts in it at once; with none or more than one, the dialog of the worktrees narrowed to the project's asks (a project with none says so there).
function chooseWorktree(anchor: Element, key: string, environment: string | null, act: (worktree: OrcaWorktree) => unknown) {
  const mine = host.worktrees(key, environment);
  if (mine === null) return;
  if (mine.length === 1) act(mine[0]);
  else openWorktreeDialog(anchor, mine, null, act);
}

// The dialog of the worktrees, narrowed by a filter on `{repo} ・ {branch}`, under the plus of the work pane and under the chip of the side pane of A-9. A pick closes it.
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
