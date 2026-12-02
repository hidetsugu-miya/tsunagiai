// The orchestration of the development screen (A-37): a formation selected in the list (formation-list.ts, under its heading at the top of the Orca screen's list) takes the place of the work pane of a project with two panes, the tabs in the middle (the leader's terminal and the children's, formation-flow.ts) and the flow at the right, a column of cards. While a project or a session is selected, or nothing, the work pane of Orca is shown.
// A formation belongs to one PC. Its orchestrator runs in a terminal of the Orca of that PC, this Mac's or a saved environment's (#1579), which Rust makes (`formation_orchestrator`) and which is shown here as a child's terminal is: streamed when the Orca screen streams that environment, else mirrored.
import type { FormationOrchestrator } from "./bindings/FormationOrchestrator";
import { $ } from "./dom.js";
import { ensureConsent } from "./formation-consent.js";
import { forgetFormationView, hideSession, leaderPaneHost, onTabChange, showChild, startFlow, startList, stopFlow, switchFormation } from "./formation-flow.js";
import { currentFormation, drawNotices, formationEnvironment, initFormationList } from "./formation-list.js";
import { setNotice } from "./error-card.js";
import { invoke } from "./ipc.js";
import { currentPlugin, deselectPlugin, redrawOrca, streamsEnvironment } from "./orca.js";
import { hideTerminals, isShowing, releaseTerminal, showTerminals } from "./orca-terminal.js";

// The name of the owner of the leader's terminal: what `hideTerminals` is told when the formation is deselected or the screen is left.
const OWNER = "formation-screen";

// The environment of this Mac in `FormationEntry.environment` and `FormationOrchestrator.environment`; the terminal source calls it null, as the Orca screen's.
const LOCAL = "local";
// The orchestrators of the formations, by the name of the formation: the terminal once Rust has made it (in memory only; Rust finds the recorded one again), the starts on their way, and the words of the ones that failed.
const terminals = new Map<string, FormationOrchestrator>();
const starting = new Set<string>();
// The formations whose orchestrator's terminal has ended (it left its Orca's list: Claude Code ended and the terminal went with it). The last screen stays drawn; the handle is dropped at the next show of the formation, which asks Rust again (it makes a new terminal when none is listed).
const ended = new Set<string>();
const failures = new Map<string, string>();

// The card of a failure of the leader's terminal (A-28): it is there while the leader's tab of that formation is shown, and goes when the formation is pressed again (which tries again), when another tab or formation is shown and when the screen is left.
const NOTICE_TERM = "formation:terminal";

// Whether the development screen is shown (set by `showFormation` and `hideFormation`).
let onScreen = false;
// The leader terminal currently shown or parked under `OWNER` (null: none shown).
let shownLeader: { name: string; handle: string; host: HTMLElement } | null = null;
// A hidden host inside `#formation-orchestrator` where a streamed leader waits while another tab (a decision page or a child) covers it in the same formation, so its stream stays open and Orca does not resize its PTY twice (#1636).
let leaderParkingHost: HTMLElement | null = null;

function parkingHost(): HTMLElement {
  if (!leaderParkingHost) {
    leaderParkingHost = document.createElement("div");
    leaderParkingHost.hidden = true;
    $("formation-orchestrator").append(leaderParkingHost);
  }
  return leaderParkingHost;
}

function leaderPlacement(name: string, got: FormationOrchestrator, host: HTMLElement) {
  // The terminal is read and typed into in the Orca of the formation's environment.
  const environment = got.environment === LOCAL ? null : got.environment;
  const kind = streamsEnvironment(environment) ? "stream" : "mirror";
  // The leader runs in no worktree (no `path`): a file dropped on its terminal goes to its formation's own folder (A-37, A-10).
  const attach = (file: string, data: string) => invoke("formation_attach_file", { name, file, data });
  return { id: got.handle, source: { kind, handle: got.handle, path: "", environment, attach, onGone: () => gone(name, got.handle) } as const, host };
}

function hideLeader() {
  shownLeader = null;
  hideTerminals(OWNER);
}

// Hides the leader's terminal when another tab of the same formation covers it: a streamed leader that is already showing is parked in the hidden host so its stream stays open, while a mirror (or anything not yet showing) stops as usual.
function parkLeader(name: string) {
  const got = terminals.get(name);
  if (!got || ended.has(name) || document.hidden || shownLeader?.name !== name || shownLeader.handle !== got.handle) return hideLeader();
  const park = parkingHost();
  const placement = leaderPlacement(name, got, park);
  if (placement.source.kind !== "stream") return hideLeader();
  if (isShowing(placement, OWNER)) return;
  if (!isShowing(leaderPlacement(name, got, shownLeader.host), OWNER)) return hideLeader();
  showTerminals([placement], null, OWNER);
  shownLeader = { name, handle: got.handle, host: park };
}

// Shows the terminal of the orchestrator of the formation that is shown, and hides the one of another (its process goes on). The process starts with the first show of a formation, and a show of a running one starts nothing (A-36).
// Nothing is shown while the screen is left: a selection or a deletion that ends then (it was on its way when the owner left) must not take the hidden pane.
// While no formation is selected the middle pane is not shown, and no orchestrator is started.
function showPane(focus = true) {
  if (!onScreen) return;
  const name = currentFormation();
  if (name === null) {
    setNotice(NOTICE_TERM, null);
    return hideLeader();
  }
  const place = leaderPaneHost();
  const said = failures.get(name) ?? null;
  // The leader's terminal and its words are shown while a pane shows the leader's tab; when no pane shows it, the leader's process goes on in the background (and a streamed one stays connected in the hidden host while staying on the same formation).
  setNotice(NOTICE_TERM, said !== null && place !== null ? { text: said } : null);
  if (place === null) return parkLeader(name);
  showLeader(name, place.host, said, focus && place.focused);
}

// Shows the terminal of the orchestrator of a formation, and starts it when it has none and no failure is on the screen (a failure is tried again by pressing the formation again).
function showLeader(name: string, host: HTMLElement, failure: string | null, takeFocus: boolean) {
  if (ended.delete(name)) dropLeader(name);
  const got = terminals.get(name);
  if (!got) {
    hideLeader();
    if (failure === null) void startLeader(name);
    return;
  }
  host.classList.add("claude-code-pane");
  const placement = leaderPlacement(name, got, host);
  if (!isShowing(placement, OWNER) || takeFocus) {
    showTerminals([placement], takeFocus ? got.handle : null, OWNER);
    shownLeader = { name, handle: got.handle, host };
  }
}

// The screen forgets the terminal of the orchestrator of `name`.
function dropLeader(name: string) {
  const got = terminals.get(name);
  if (shownLeader?.name === name) shownLeader = null;
  if (got) releaseTerminal(got.handle, OWNER);
  terminals.delete(name);
}

// The terminal `handle` of `name` left the list of its Orca. The terminal stays as it was drawn; the next show of the formation drops it and asks Rust for the leader again. A terminal that this screen no longer holds for `name` is not the leader's end.
function gone(name: string, handle: string) {
  if (terminals.get(name)?.handle === handle) ended.add(name);
}

// Asks Rust for the terminal of the orchestrator of `name` (one start at a time for a formation), and shows it when that formation is still the one shown.
async function startLeader(name: string) {
  if (starting.has(name)) return;
  starting.add(name);
  failures.delete(name);
  try {
    // A formation made before the owner's consent for its PC (#893) asks for it first. When the owner declines nothing is started, and nothing is shown: pressing the formation again asks again.
    if (!(await ensureConsent($("formation-orchestrator"), formationEnvironment(name)))) {
      starting.delete(name);
      return;
    }
    terminals.set(name, await invoke("formation_orchestrator", { name, restart: false }));
  } catch (e) {
    failures.set(name, String(e));
  } finally {
    starting.delete(name);
  }
  if (currentFormation() === name) showPane();
}

// The panes of the formation take the place of the work pane of Orca while a formation is selected, and the plugin workspace does while a plugin is selected. The list is read while the screen is shown, and the children of the selected formation with it.
function syncPanes() {
  if (!onScreen) return;
  const formation = currentFormation() !== null;
  const plugin = !formation && currentPlugin() !== null;
  $("formation").hidden = !formation;
  $("orca-plugin").hidden = !plugin;
  $("orca-session").hidden = formation || plugin;
  if (formation) startFlow();
  else {
    startList();
    hidePanes();
  }
  showPane();
}

// The development screen is shown.
export function showFormation() {
  onScreen = true;
  syncPanes();
}

export function initFormation() {
  // The tab changes between the leader's and a child's: the leader's terminal is hidden or shown.
  onTabChange(showPane);
  // A hidden window stops every stream (orca-terminal.ts); release a parked leader too so returning to the leader's tab after the window is shown again starts its stream anew.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && onScreen && currentFormation() !== null && leaderPaneHost() === null) hideLeader();
  });
  // Another formation is selected in the list, or none (a project or a session is): the panes of the selection are shown, its flow is read in place of the last one's, and its orchestrator is shown in the middle.
  initFormationList(
    (name) => {
      // A formation that is pressed again tries again after a failure.
      if (name !== null) {
        failures.delete(name);
        deselectPlugin();
      }
      switchFormation();
      syncPanes();
      redrawOrca();
    },
    // A formation was deleted: Rust has closed its orchestrator's terminal, so the screen drops it. The release hides the shown terminal of this owner too, so the shown formation's is shown again.
    (name) => {
      forgetFormationView(name);
      dropLeader(name);
      ended.delete(name);
      failures.delete(name);
      showPane();
    },
    // The row of a child in the list was pressed, after its formation was selected: the child's tab is shown.
    showChild,
  );
}

// The screen is left: the terminals are hidden (the orchestrator's process goes on, the children's mirrors stop), and nothing is read.
export function hideFormation() {
  onScreen = false;
  setNotice(NOTICE_TERM, null);
  drawNotices();
  stopFlow();
  hidePanes();
}

// Only the terminals are hidden.
function hidePanes() {
  hideSession();
  hideLeader();
}
