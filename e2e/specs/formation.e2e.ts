import { boot, callsOf, count, fire as fireFiles, formationChild, formationConsent, formationEntry, formationEnvironments, formationList, formationMessage, holds, image, inbox, listedChild, mock, note, onceId, orcaOverview, orcaRow, orcaTerminal, orcaWorktree, PNG, rejects, release, sendStream, sendTerm, streamList, textsOf, timers, waitForCalls, waitForCard, waitForCount, CARDS, CARD, WARN_CARDS } from "../support";
import { pickItem } from "../orca-support";

import type { FormationList } from "../../ts/bindings/FormationList";
import type { FormationListChild } from "../../ts/bindings/FormationListChild";

// The text of each element as it is, with the spaces that `textsOf` trims (a line of git's status starts with one).
const rawTextsOf = (selector: string) => browser.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent ?? ""), selector);

// A-37: the orchestration of the development screen: the formations in the list of the Orca screen, and the leader and the flow in place of the work pane. The leader is a terminal of the Orca of the formation's PC, this Mac's too (#1579), which Rust makes (`formation_orchestrator`, answered by `e2e/fixtures.js`) and the screen mirrors or streams as a child's.
const visible = (selector: string) => browser.execute((s) => document.querySelector(s)?.getClientRects().length !== 0 && !document.querySelector<HTMLElement>(s)!.hidden, selector);
const pressed = (selector: string) => browser.execute((s) => document.querySelector(s)!.getAttribute("aria-pressed"), selector);
const ground = (selector: string) => browser.execute((s) => getComputedStyle(document.querySelector(s)!).backgroundColor, selector);
// How many times the screen asked Rust for the terminal of the leader of the formation `name` (`formation_orchestrator`).
const starts = async (name = "formation") => (await callsOf("formation_orchestrator")).filter((c) => (c as { name: string }).name === name).length;
const waitForStarts = (n: number, name = "formation") => browser.waitUntil(async () => (await starts(name)) === n, { timeoutMsg: `formation_orchestrator was not called ${n} times for ${name}` });
// The text of the leader's terminal that is shown.
const leaderText = () => $(".formation-term .orca-term-box:not([hidden]) .xterm-rows").getText();
// What Orca answers for a terminal that left its list (`NOT_LISTED` of ts/orca-terminal.ts).
const GONE_TERMINAL = "宛先のターミナルは終了したか、見つかりません。一覧を読み直してください";

// A list with one project that has a session with no pane, so the project is a row of the list and pressing it shows the work pane of Orca with nothing to read.
const ORCA_LIST = () => orcaOverview([orcaRow("api", "main", "Write the docs", { handle: null, paneKey: null })]);
const PROJECT = '#orca-feed .orca-project[data-key="proj_api"]';
const ROW = (name: string) => `#formation-list-feed [data-formation="${name}"]`;
// The line of a formation holds its row, a button, and the count and the number beside it; it has the ground of the selected row (#1112).
const LINES = "#formation-list-feed .formation-line";
const LINE_OF = (name: string) => `${LINES}:has([data-formation="${name}"])`;

// Opens the development screen and selects a formation. No formation is selected at the start, so the row of `select` (the one the default fixture has, `formation`) is pressed unless it is `null`.
async function openFormation(select: string | null = "formation") {
  await $("#nav-orca").click();
  await expect($("#orca")).toBeDisplayed();
  if (select !== null) {
    await $(ROW(select)).click();
    await expect($("#formation")).toBeDisplayed();
  }
}

describe("development screen: orchestration", () => {
  beforeEach(async () => {
    await boot({ inbox: inbox() });
  });

  it("calls the sidebar's Orca button 開発, with the code icon", async () => {
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
    expect(await browser.execute(() => document.querySelector("#nav-orca svg path")!.getAttribute("d"))).toBe("m18 16 4-4-4-4M6 8l-4 4 4 4M14.5 4l-5 16");
    await $("#nav-orca").click();
    await expect($("#nav-orca")).toHaveAttribute("aria-current", "page");
  });

  it("has no switch of a mode in the footer, on the development screen too: the bell alone", async () => {
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    expect(await browser.execute(() => ["footer-modes", "footer-mode-orca", "footer-mode-formation"].map((id) => document.getElementById(id)))).toEqual([null, null, null]);
    expect(await browser.execute(() => [...document.querySelectorAll("#footer button")].map((b) => b.id))).toEqual(["footer-bell"]);
    await expect($("#footer-bell")).toBeDisplayed();
  });

  it("starts with the work pane of Orca and the formations and the projects in one list under their headings", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST() });
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await expect($("#orca-session")).toBeDisplayed();
    await expect($("#formation")).not.toBeDisplayed();
    expect(await textsOf("#orca-list .orca-list-head")).toEqual(["フォーメーション", "プロジェクト"]);
    // The order of the list, from the top: the formations, the heading of the projects, the projects.
    const tops = await browser.execute(() => ["orca-formations", "orca-feed"].map((id) => Math.round(document.getElementById(id)!.getBoundingClientRect().top)));
    expect(tops[0]).toBeLessThan(tops[1]);
    expect(await textsOf("#formation-list-feed .formation-row-name")).toEqual(["formation"]);
    await expect($(PROJECT)).toBeDisplayed();
    // Only one list: the formations have no pane of their own at the left.
    expect(await browser.execute(() => ["formation-list", "formation-split"].map((id) => document.getElementById(id)))).toEqual([null, null]);
  });

  it("has the button that makes a formation in the formations heading row and the add button in the projects heading row", async () => {
    await $("#nav-orca").click();
    const place = await browser.execute(() => ({
      formationButtons: [...document.querySelectorAll("#orca-formations-head button")].map((b) => b.id),
      projectButtons: [...document.querySelectorAll("#orca-projects-head button")].map((b) => b.id),
      headerButtons: [...document.querySelectorAll("#orca-header button")].map((b) => b.id),
    }));
    expect(place.formationButtons).toEqual(["formation-new"]);
    expect(place.projectButtons).toEqual(["orca-bell", "orca-search-open", "orca-add"]);
    expect(place.headerButtons).toEqual(["orca-list-toggle"]);
    await expect($("#formation-new")).toHaveAttribute("aria-label", "フォーメーションを作る");
  });

  it("shows the leader and the flow in place of the work pane when a formation is pressed, with the ground of the selected row", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), formation_children: [formationChild("api-update", "planned")] });
    await openFormation();
    await expect($("#formation-flow")).toBeDisplayed();
    await expect($("#orca-session")).not.toBeDisplayed();
    await expect($("#orca-work")).not.toBeDisplayed();
    await expect($("#nav-orca")).toHaveAttribute("aria-current", "page");
    // The pale green ground (--soft) is the one of the selected row; a project's row has none.
    expect(await pressed(ROW("formation"))).toBe("true");
    expect(await ground(LINE_OF("formation"))).toBe("rgb(227, 244, 234)");
    expect(await pressed(PROJECT)).toBe("false");
    expect(await ground(PROJECT)).toBe("rgba(0, 0, 0, 0)");
    const lefts = await browser.execute(() => ["orca-list", "formation-orchestrator", "formation-flow"].map((id) => Math.round(document.getElementById(id)!.getBoundingClientRect().left)));
    expect(lefts[0]).toBeLessThan(lefts[1]);
    expect(lefts[1]).toBeLessThan(lefts[2]);
    await expect($("#formation-tab-leader-main .formation-tab-name")).toHaveText("リーダー");
    expect(await count("#formation-tab-leader-main .formation-tab-effort")).toBe(0);
  });

  it("shows the work pane again when a project is pressed, and the formation is no longer selected", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST() });
    await openFormation();
    await $(PROJECT).click();
    await expect($("#orca-session")).toBeDisplayed();
    await expect($("#formation")).not.toBeDisplayed();
    expect(await pressed(ROW("formation"))).toBe("false");
    expect(await pressed(PROJECT)).toBe("true");
    await $(ROW("formation")).click();
    await expect($("#formation")).toBeDisplayed();
    await expect($("#orca-session")).not.toBeDisplayed();
    expect(await pressed(PROJECT)).toBe("false");
  });

  it("keeps one divider for the list, whichever of the two is shown", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST() });
    await openFormation(null);
    const width = () => browser.execute(() => Math.round(document.getElementById("orca-list")!.getBoundingClientRect().width));
    const before = await width();
    await browser.execute((id) => window.__e2e_once__(id) && document.getElementById("orca-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })), onceId());
    const after = await width();
    expect(after).toBeGreaterThan(before);
    await $(ROW("formation")).click();
    expect(await width()).toBe(after);
    await $(PROJECT).click();
    expect(await width()).toBe(after);
  });

  it("shows the button that opens the list again in the head of the leader's pane while the list is closed and a formation is shown", async () => {
    await openFormation();
    // The list is open: the button of the header of the list is the only one.
    await expect($("#formation-list-toggle")).not.toBeDisplayed();
    await $("#orca-list-toggle").click();
    await expect($("#orca-list")).not.toBeDisplayed();
    const button = $("#formation-list-toggle");
    await expect(button).toBeDisplayed();
    await expect(button).toHaveAttribute("aria-label", "プロジェクト一覧");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    // It is the first thing in the head, before the tabs.
    expect(await browser.execute(() => document.querySelector(".formation-head")!.firstElementChild!.id)).toBe("formation-list-toggle");
    await button.click();
    await expect($("#orca-list")).toBeDisplayed();
    await expect($("#formation-list-toggle")).not.toBeDisplayed();
    await expect($("#orca-list-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  it("asks for the leader's terminal in this Mac's Orca and mirrors it there, with no pseudo terminal", async () => {
    await boot({ inbox: inbox(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    expect(await waitForCalls("formation_orchestrator", 1)).toEqual([{ name: "formation", restart: false }]);
    // This Mac's Orca is not paired here, so it is not streamed: the terminal is mirrored, with no environment, as the Orca screen's of this Mac.
    expect((await waitForCalls("orca_terminal_read"))[0]).toMatchObject({ handle: "term_leader_formation" });
    expect((await callsOf("orca_terminal_read")).every((c) => (c as { environment?: string | null }).environment == null)).toBe(true);
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"), { timeoutMsg: "the terminal of the leader never showed" });
    for (const command of ["claude_code_start", "orca_stream_terminal"]) expect(await callsOf(command)).toEqual([]);
  });

  it("types into the leader's terminal in this Mac's Orca", async () => {
    await boot({ inbox: inbox(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"));
    const input = await mock("orca_terminal_input", null);
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_leader_formation")).toBe(true);
    expect(await callsOf("claude_code_input")).toEqual([]);
  });

  it("does not start the orchestrator again when a project is pressed, or the screen is left, and the formation is shown again", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST() });
    await openFormation();
    await waitForStarts(1);
    await $(PROJECT).click();
    await expect($(".formation-term")).not.toBeDisplayed();
    await $(ROW("formation")).click();
    await expect($(".formation-term")).toBeDisplayed();
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    // The selection was kept while the screen was left.
    await expect($("#formation")).toBeDisplayed();
    await $("#nav-todo").click();
    await $("#nav-orca").click();
    await browser.pause(300);
    expect(await starts()).toBe(1);
  });

  // #943: Claude Code ends, the terminal ends with it and leaves the list of this Mac's Orca: the screen reads no more, and asks Rust for the leader again when the formation is shown next.
  it("asks for the leader again when it is shown again after its terminal left the list of the Orca", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), orca_terminal_read: ["> orchestrator ready"], ...timers({ orcaMirror: MIRROR }) });
    await openFormation();
    await waitForStarts(1);
    const read = await mock("orca_terminal_read", rejects(GONE_TERMINAL));
    await waitForCalls(read, 1);
    await browser.pause(MIRROR * 4);
    expect(await callsOf(read)).toHaveLength(1);
    await $(PROJECT).click();
    await $(ROW("formation")).click();
    await waitForStarts(2);
  });

  it("starts nothing for the orchestrator while no formation is selected", async () => {
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await browser.pause(300);
    expect(await starts()).toBe(0);
    expect(await visible("#formation")).toBe(false);
  });

  it("keeps the count and the label of the 開発 button while a formation is shown", async () => {
    await boot({ inbox: inbox(), orca_overview: orcaOverview([orcaRow("example-api", "main", "Task of example-api", { group: "waiting" })]) });
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    await openFormation();
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
  });

  it("shows the work pane of Orca and no formation selected when the app starts again", async () => {
    await openFormation();
    await boot({ inbox: inbox() });
    await $("#nav-orca").click();
    await expect($("#orca-session")).toBeDisplayed();
    await expect($("#formation")).not.toBeDisplayed();
    expect(await pressed(ROW("formation"))).toBe("false");
  });
});

// A-37: the flow pane of the orchestration.
const READ = 500;
const WAIT = READ * 1.2;
const cardNames = () => textsOf("#formation-flow-list .formation-card-name");
const cardStates = () => textsOf("#formation-flow-list .formation-card-state");
const rectOf = (selector: string) =>
  browser.execute((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }, selector);
// The color a variable has once the page resolves it, as a ground.
const resolvedGround = (name: string) =>
  browser.execute((n) => {
    const probe = document.createElement("i");
    probe.style.backgroundColor = `var(${n})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  }, name);
// The color a variable has once the page resolves it.
const resolved = (name: string) =>
  browser.execute((n) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${n})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);
const styleOf = (selector: string, property: "backgroundColor" | "borderRightColor" | "borderTopStyle" | "borderTopColor" | "borderLeftStyle" | "color" | "animationName") =>
  browser.execute((s, p) => getComputedStyle(document.querySelector(s)!)[p], selector, property);

// A pseudo-element's computed style: the branch of a card is the `::before` of its `li`, and the colored trunk the `::after` of a working one.
const pseudoOf = (selector: string, pseudo: "::before" | "::after", property: "backgroundColor" | "height" | "content") =>
  browser.execute((sel, ps, prop) => getComputedStyle(document.querySelector(sel)!, ps)[prop], selector, pseudo, property);
const FLOW_LI = (name: string) => `#formation-flow-list li[data-name="${name}"]`;

const FLOW_DONE = "#formation-flow-done";

// Presses the chip 「完了 N」 of the flow's heading unless it is pressed, so that the cards of the done children are drawn (#1113).
async function showDoneCards() {
  await $(FLOW_DONE).waitForDisplayed();
  if ((await $(FLOW_DONE).getAttribute("aria-pressed")) !== "true") await $(FLOW_DONE).click();
  await expect($(FLOW_DONE)).toHaveAttribute("aria-pressed", "true");
}

// Opens the formation. The stopped done children's cards (handle: null) are left out until their chip is pressed, so the specs that look at those cards have it pressed here; `doneHidden` leaves the chip as it is drawn.
async function openFlow(children: unknown, extra: Record<string, unknown> = {}, doneHidden = false) {
  await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), formation_children: children, ...timers({ formationFlow: READ }), ...extra });
  await openFormation();
  if (!doneHidden && Array.isArray(children) && children.some((c) => (c as { state?: string; handle?: string | null }).state === "done" && (c as { handle?: string | null }).handle === null)) await showDoneCards();
}

const mixed = () => [
  formationChild("api-update", "done", { minutes: 25, reply: "PR #12 を出しました。" }),
  formationChild("web-update", "waiting", { minutes: 1, reply: "依存の衝突を無視して入れてよいか確認します。" }),
  formationChild("batch-update", "working", { minutes: 7, reply: "テストを実行しています。" }),
  formationChild("e2e-check", "planned"),
  formationChild("summary", "planned"),
];

describe("orchestration mode: the flow pane", () => {
  it("heads the pane 流れ, with no count, and starts the column with the leader's card", async () => {
    await openFlow(mixed());
    await expect($("#formation-flow-head h2")).toHaveText("流れ");
    await expect($("#formation-flow")).toHaveAttribute("aria-label", "流れ");
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    expect(await count("#formation-flow-count")).toBe(0);
    expect(await textsOf("#formation-flow-root .formation-card-name")).toEqual(["formation"]);
    expect(await textsOf("#formation-flow-root .formation-card-role")).toEqual(["リーダー"]);
    // The leader's card is above the children's, and "私" is not drawn.
    const [root, first] = [await rectOf("#formation-flow-root"), await rectOf("#formation-flow-list .formation-card")];
    expect(root.bottom).toBeLessThanOrEqual(first.top);
    expect(await browser.execute(() => document.getElementById("formation-flow")!.textContent!.includes("私"))).toBe(false);
  });

  it("draws the children as cards, working first, then waiting, then planned, and the standby one last, with the state, the time and the first line of the last reply", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    expect(await cardNames()).toEqual(["batch-update", "web-update", "e2e-check", "summary", "api-update"]);
    expect(await cardStates()).toEqual(["作業中", "承認待ち", "予定", "予定", "停止"]);
    // A done or standby child shows how long ago it ended, the others how long their state has lasted; a planned child has no time.
    expect(await textsOf("#formation-flow-list .formation-card-time")).toEqual(["7 分", "1 分", "25 分前"]);
    expect(await textsOf("#formation-flow-list .formation-card-msg")).toEqual(["テストを実行しています。", "依存の衝突を無視して入れてよいか確認します。", "PR #12 を出しました。"]);
    expect(await browser.execute(() => [...document.querySelectorAll("#formation-flow-list .formation-card")].map((c) => (c as HTMLElement).dataset.state))).toEqual(["working", "waiting", "planned", "planned", "standby"]);
  });

  it("colors the state with the colors of Orca", async () => {
    await openFlow([...mixed(), formationChild("stopped-one", "done", { handle: null })]);
    await browser.waitUntil(async () => (await cardNames()).length === 6);
    const dot = (state: string) => `#formation-flow-list .formation-card[data-state="${state}"] .formation-dot`;
    expect(await styleOf(dot("done"), "backgroundColor")).toBe(await resolved("--agent-done"));
    expect(await styleOf(dot("standby"), "backgroundColor")).toBe("rgba(0, 0, 0, 0)");
    expect(await styleOf(dot("standby"), "borderTopColor")).toBe(await resolved("--agent-muted"));
    expect(await styleOf(dot("waiting"), "backgroundColor")).toBe(await resolved("--agent-question"));
    expect(await styleOf(dot("working"), "borderRightColor")).toBe(await resolved("--agent-working"));
    expect(await styleOf(dot("working"), "animationName")).toBe("spin");
  });

  it("draws a planned child with a dashed frame and a hollow dot, with no press", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    const planned = '#formation-flow-list .formation-card[data-state="planned"]';
    expect(await styleOf(planned, "borderTopStyle")).toBe("dashed");
    expect(await styleOf(`${planned} .formation-dot`, "backgroundColor")).toBe("rgba(0, 0, 0, 0)");
    expect(await browser.execute((s) => document.querySelector(s)!.tagName, planned)).toBe("DIV");
    expect(await browser.execute((s) => document.querySelector(s)!.querySelectorAll("time, .formation-card-msg").length, planned)).toBe(0);
    // The press of a planned card selects nothing: the leader's card stays the one marked.
    await (await $$(planned))[0].click();
    expect(await browser.execute(() => [...document.querySelectorAll('#formation-flow-list [aria-pressed="true"]')].map((e) => (e as HTMLElement).dataset.child))).toEqual([]);
    expect(await pressed("#formation-flow-root")).toBe("true");
    // A launched child's card is a solid button.
    expect(await styleOf('#formation-flow-list .formation-card[data-state="working"]', "borderTopStyle")).toBe("solid");
    expect(await browser.execute(() => document.querySelector('#formation-flow-list .formation-card[data-state="working"]')!.tagName)).toBe("BUTTON");
  });

  it("reads the children of the formation named formation", async () => {
    await openFlow(mixed());
    const calls = await waitForCalls("formation_children", 1);
    expect(calls[0]).toEqual({ name: "formation" });
  });

  it("makes a planned child a normal card in the same place when it is launched", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await mock("formation_children", [
      formationChild("api-update", "done", { minutes: 26 }),
      formationChild("web-update", "waiting"),
      formationChild("batch-update", "working"),
      formationChild("e2e-check", "working", { minutes: 0, reply: "調べ始めました。" }),
      formationChild("summary", "planned"),
    ]);
    await browser.waitUntil(async () => (await cardStates()).join() === "作業中,作業中,承認待ち,予定,停止");
    expect(await cardNames()).toEqual(["batch-update", "e2e-check", "web-update", "summary", "api-update"]);
    expect(await browser.execute(() => document.querySelectorAll("#formation-flow-list button.formation-card").length)).toBe(4);
    // No tab opens by itself; the card of the launched child opens its tab, and the planned one has no card to press.
    expect(await count(".formation-tabs .formation-tab:not(#formation-tab-leader)")).toBe(0);
    await card("e2e-check").click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["e2e-check"]);
    expect(await browser.execute(() => document.querySelector('#formation-flow-list [data-name="summary"] .formation-card')!.tagName)).toBe("DIV");
  });

  it("joins each card to the trunk by a branch, thick and in the working color for a working child and thin and gray for the others, and colors the trunk down to the last working child", async () => {
    await openFlow([formationChild("web-update", "waiting"), formationChild("batch-update", "working"), formationChild("api-update", "working"), formationChild("e2e-check", "planned"), formationChild("old-one", "done")]);
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    expect(await cardNames()).toEqual(["batch-update", "api-update", "web-update", "e2e-check", "old-one"]);
    const working = await resolvedGround("--agent-working");
    const gray = await resolvedGround("--chip-line");
    for (const name of ["batch-update", "api-update"]) {
      expect(await pseudoOf(FLOW_LI(name), "::before", "backgroundColor")).toBe(working);
      expect(await pseudoOf(FLOW_LI(name), "::before", "height")).toBe("2.5px");
      expect(await pseudoOf(FLOW_LI(name), "::after", "backgroundColor")).toBe(working);
    }
    for (const name of ["web-update", "e2e-check", "old-one"]) {
      expect(await pseudoOf(FLOW_LI(name), "::before", "backgroundColor")).toBe(gray);
      expect(await pseudoOf(FLOW_LI(name), "::before", "height")).toBe("1.5px");
      expect(await pseudoOf(FLOW_LI(name), "::after", "content")).toBe("none");
    }
  });

  it("draws the trunk and every branch gray while no child works", async () => {
    await openFlow([formationChild("web-update", "waiting"), formationChild("e2e-check", "planned")]);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    const gray = await resolvedGround("--chip-line");
    for (const name of ["web-update", "e2e-check"]) {
      expect(await pseudoOf(FLOW_LI(name), "::before", "backgroundColor")).toBe(gray);
      expect(await pseudoOf(FLOW_LI(name), "::before", "height")).toBe("1.5px");
      expect(await pseudoOf(FLOW_LI(name), "::after", "content")).toBe("none");
    }
  });

  it("draws a card again when the state or the reply changes, and leaves the others as they are", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await mock("formation_children", [
      formationChild("api-update", "done", { minutes: 25, reply: "PR #12 を出しました。" }),
      formationChild("web-update", "working", { minutes: 0, reply: "続けています。" }),
      formationChild("batch-update", "waiting", { minutes: 0, reply: "実行してよいか確認します。" }),
      formationChild("e2e-check", "planned"),
      formationChild("summary", "planned"),
    ]);
    await browser.waitUntil(async () => (await textsOf("#formation-flow-list .formation-card-msg"))[0] === "続けています。");
    expect(await textsOf("#formation-flow-list .formation-card-msg")).toEqual(["続けています。", "実行してよいか確認します。", "PR #12 を出しました。"]);
    expect(await textsOf("#formation-flow-list .formation-card-time")).toEqual(["1 分未満", "1 分未満", "25 分前"]);
  });

  it("keeps the pressed card, and moves the selection to the leader's tab when its child is gone", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await $('#formation-flow-list [data-child="batch-update"]').click();
    await expect($('#formation-flow-list [data-child="batch-update"]')).toHaveAttribute("aria-pressed", "true");
    expect(await browser.execute(() => document.querySelectorAll('#formation-flow-list [aria-pressed="true"]').length)).toBe(1);
    // A read that changes another card leaves the selection and the press that follows moves it.
    await mock("formation_children", [formationChild("api-update", "working"), ...mixed().slice(1)]);
    await browser.waitUntil(async () => (await cardStates())[0] === "作業中");
    await expect($('#formation-flow-list [data-child="batch-update"]')).toHaveAttribute("aria-pressed", "true");
    await $('#formation-flow-list [data-child="web-update"]').click();
    await expect($('#formation-flow-list [data-child="web-update"]')).toHaveAttribute("aria-pressed", "true");
    await expect($('#formation-flow-list [data-child="batch-update"]')).toHaveAttribute("aria-pressed", "false");
    await mock("formation_children", [formationChild("api-update", "working")]);
    await browser.waitUntil(async () => (await cardNames()).length === 1);
    expect(await browser.execute(() => [...document.querySelectorAll('#formation-flow-list [aria-pressed="true"]')].map((e) => (e as HTMLElement).dataset.child))).toEqual([]);
    expect(await pressed("#formation-flow-root")).toBe("true");
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("scrolls the tree alone, keeps the heading in place, and keeps the scroll when it is read again", async () => {
    const many = (minutes: number) => Array.from({ length: 24 }, (_, i) => formationChild(`child-${String(i).padStart(2, "0")}`, "working", { minutes, reply: "作業しています。" }));
    await openFlow(many(2));
    await browser.waitUntil(async () => (await cardNames()).length === 24);
    const measures = await browser.execute(() => {
      const body = document.getElementById("formation-flow-body")!;
      return { overflows: body.scrollHeight > body.clientHeight, pageScrolls: document.documentElement.scrollHeight > window.innerHeight, scroll: getComputedStyle(body).overflowY };
    });
    expect(measures).toEqual({ overflows: true, pageScrolls: false, scroll: "auto" });
    const headTop = (await rectOf("#formation-flow-head")).top;
    await browser.execute(() => {
      document.getElementById("formation-flow-body")!.scrollTop = 120;
    });
    expect((await rectOf("#formation-flow-head")).top).toBe(headTop);
    const scrolled = await browser.execute(() => document.getElementById("formation-flow-body")!.scrollTop);
    expect(scrolled).toBeGreaterThan(0);
    // A read that changes the cards (the time of each) keeps the position.
    await mock("formation_children", many(9));
    await browser.waitUntil(async () => (await textsOf("#formation-flow-list .formation-card-time"))[0] === "9 分");
    expect(await browser.execute(() => document.getElementById("formation-flow-body")!.scrollTop)).toBe(scrolled);
    expect((await rectOf("#formation-flow-head")).top).toBe(headTop);
  });

  it("reads the children when the mode is shown and then every period, one call at a time", async () => {
    await boot({ inbox: inbox(), ...timers({ formationFlow: READ }) });
    await mock("formation_children", holds);
    await openFormation();
    await waitForCalls("formation_children", 1);
    // The read in hand is not answered, so no other starts while the periods pass.
    await browser.pause(READ * 3);
    expect((await callsOf("formation_children")).length).toBe(1);
    // Answer the next reads before the held one is released, so that the read that follows it is not held again; `mock` forgets the calls, and the next one is the first of the new answer.
    await mock("formation_children", [formationChild("api-update", "working")]);
    await release("formation_children", [formationChild("api-update", "working")]);
    await waitForCalls("formation_children", 1);
    await browser.waitUntil(async () => (await cardNames()).join() === "api-update");
  });

  it("reads nothing while another screen is shown, and reads again when the screen is shown", async () => {
    await boot({ inbox: inbox(), ...timers({ formationFlow: READ, orcaClock: READ }) });
    await $("#nav-orca").click();
    // No formation is selected: the list is read, and no children.
    await waitForCalls("formation_list", 1);
    expect(await callsOf("formation_children")).toEqual([]);
    await $(ROW("formation")).click();
    const afterMode = (await callsOf("formation_children")).length;
    await waitForCalls("formation_children", afterMode + 1);
    await $("#nav-mail").click();
    const afterScreen = (await callsOf("formation_children")).length;
    await browser.pause(WAIT * 2);
    expect((await callsOf("formation_children")).length).toBe(afterScreen);
    await $("#nav-orca").click();
    await waitForCalls("formation_children", afterScreen + 1);
  });

  it("reads nothing while the window is hidden, and reads once when it is shown again", async () => {
    await openFlow(mixed());
    await waitForCalls("formation_children", 1);
    const setHidden = (hidden: boolean) =>
      browser.execute((h) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
        if (!h) document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await setHidden(true);
    await mock("formation_children", mixed());
    await browser.pause(WAIT * 3);
    expect(await callsOf("formation_children")).toEqual([]);
    await setHidden(false);
    await waitForCalls("formation_children", 1);
  });

  it("has the chip 完了 N and the button of the view in the heading, the latter at its right end, and nothing that closes the pane, follows a child or a strip that stays", async () => {
    await openFlow(mixed());
    await expect($("#formation-flow")).toBeDisplayed();
    for (const id of ["formation-flow-toggle", "formation-strip", "formation-strip-open", "formation-flow-split", "formation-session", "formation-child-term", "formation-flow-count", "formation-follow"]) expect(await browser.execute((i) => document.getElementById(i), id)).toBeNull();
    expect(await browser.execute(() => [...document.querySelectorAll('#formation-flow-head button, #formation-flow-head [role="button"]')].map((e) => e.id))).toEqual(["formation-flow-done", "formation-flow-size"]);
    const [head, button] = [await rectOf("#formation-flow-head"), await rectOf("#formation-flow-size")];
    expect(head.right - button.right).toBeLessThan(24);
    expect(button.top).toBeGreaterThanOrEqual(head.top);
    expect(button.bottom).toBeLessThanOrEqual(head.bottom);
  });

  it("says that a read failed on a card, keeps the tree, and takes the card off when a read works", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await expect($(CARDS)).not.toExist();
    await mock("formation_children", rejects("Orca に届きません"));
    await waitForCard("Orca に届きません");
    expect(await count(CARDS)).toBe(1);
    expect(await count(WARN_CARDS)).toBe(0);
    expect((await cardNames()).length).toBe(5);
    await mock("formation_children", [formationChild("api-update", "working")]);
    await waitForCount(CARDS, 0);
    expect(await cardNames()).toEqual(["api-update"]);
  });

  it("shows the leader's card alone in the pane when the first read failed, because no child is known", async () => {
    await openFlow(rejects("Orca に届きません"));
    await waitForCalls("formation_children", 1);
    await expect($("#formation-flow")).toBeDisplayed();
    await expect($("#formation-flow-root")).toBeDisplayed();
    expect(await headName()).toBe("formation");
    expect(await cardNames()).toEqual([]);
  });

  it("keeps the pane of the last read that worked when a read fails", async () => {
    await openFlow([formationChild("api-update", "working")]);
    await expect($("#formation-flow")).toBeDisplayed();
    await mock("formation_children", rejects("Orca に届きません"));
    await waitForCard("Orca に届きません");
    await expect($("#formation-orchestrator")).toBeDisplayed();
    await expect($("#formation-flow")).toBeDisplayed();
    expect((await cardNames()).length).toBe(1);
  });
});

// A-37: the right pane appears with the first child.

describe("orchestration mode: the panes beside the list", () => {
  it("shows the right pane with the leader's card alone while no child is recorded, 260px wide at the right end, with no divider before it", async () => {
    await openFlow([]);
    await waitForCalls("formation_children", 1);
    await expect($("#formation-orchestrator")).toBeDisplayed();
    await expect($("#formation-flow")).toBeDisplayed();
    expect(await headName()).toBe("formation");
    await expect($("#formation-flow-root .formation-card-role")).toHaveText("リーダー");
    expect(await cardNames()).toEqual([]);
    const [orchestrator, flow, screen, divider] = [await rectOf("#formation-orchestrator"), await rectOf("#formation-flow"), await rectOf("#orca"), await rectOf("#orca-split")];
    expect(Math.abs(orchestrator.left - divider.right)).toBeLessThan(1);
    expect(Math.abs(orchestrator.right - flow.left)).toBeLessThan(1);
    expect(Math.abs(flow.right - screen.right)).toBeLessThan(1);
    expect(Math.round(flow.right - flow.left)).toBe(260);
    // The formation has the middle pane and the right pane alone: no divider, no strip. The list and its divider are the Orca screen's.
    expect(await browser.execute(() => [...document.getElementById("formation")!.children].map((e) => e.id))).toEqual(["formation-orchestrator", "formation-flow"]);
    expect(await browser.execute(() => [...document.getElementById("orca")!.children].map((e) => e.id))).toEqual(["orca-list", "orca-split", "orca-session", "orca-plugin", "formation"]);
  });

  it("draws the cards under the leader's card when a child, a planned one too, is recorded, and takes them away when the children are gone, with the pane as it was", async () => {
    await openFlow([]);
    await waitForCalls("formation_children", 1);
    const width = async () => {
      const r = await rectOf("#formation-flow");
      return Math.round(r.right - r.left);
    };
    expect(await width()).toBe(260);
    await mock("formation_children", [formationChild("api-update", "planned")]);
    await browser.waitUntil(async () => (await cardNames()).join() === "api-update");
    expect(await width()).toBe(260);
    await mock("formation_children", []);
    await browser.waitUntil(async () => (await cardNames()).length === 0);
    await expect($("#formation-flow")).toBeDisplayed();
    await expect($("#formation-flow-root")).toBeDisplayed();
    expect(await width()).toBe(260);
    const [pane, flow] = [await rectOf("#formation-orchestrator"), await rectOf("#formation-flow")];
    expect(Math.abs(pane.right - flow.left)).toBeLessThan(1);
  });
});

// A-37: the view of the flow, and the session of the selected child under it.
const selectedCard = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>('#formation-flow-list [aria-pressed="true"]')].map((e) => e.dataset.child ?? null));
const card = (name: string) => $(`#formation-flow-list [data-child="${name}"]`);
const screenText = () => $(".formation-term .orca-term-box:not([hidden]) .xterm-rows").getText();
// The reads of the children's terminals: the leader's terminal of this Mac (`term_leader_{name}` of `e2e/fixtures.js`) is mirrored too while the leader's tab is shown (#1579).
const childReads = async () => (await callsOf("orca_terminal_read")).filter((c) => !(c as { handle: string }).handle.startsWith("term_leader_"));
const readHandles = async () => [...new Set((await childReads()).map((c) => (c as { handle: string }).handle))];
const waitForChildRead = () => browser.waitUntil(async () => (await childReads()).length > 0, { timeoutMsg: "no terminal of a child was read" });
const MIRROR = 250;

// No tab of a child is open when a formation is opened (#1165), and most of these specs look at a child's terminal: the card of the child that waits the longest, else of the first that works, is pressed, as the owner presses the card of the child to talk to.
async function openFirst(children: unknown) {
  const list = (children as { name: string; state: string; atMs: number; handle: string | null }[]).filter((c) => c.handle !== null);
  const waiting = list.filter((c) => c.state === "waiting").sort((a, b) => a.atMs - b.atMs)[0];
  const target = waiting ?? list.find((c) => c.state === "working");
  if (!target) return;
  await $(`#formation-flow-list [data-child="${target.name}"]`).click();
  await expect($(`.formation-tabs [data-child="${target.name}"]`)).toHaveAttribute("aria-selected", "true");
}

async function openSession(children: unknown, extra: Record<string, unknown> = {}) {
  await openFlow(children, { ...timers({ formationFlow: READ, orcaMirror: MIRROR }), orca_terminal_read: ["$ claude", "> 確認します"], ...extra });
  await browser.waitUntil(async () => (await cardNames()).length > 0);
  await openFirst(children);
}

// Presses the card of each child named, in this order, so that their tabs are open (the last pressed is the selected one).
async function openTabs(names: string[]) {
  for (const name of names) await $(`#formation-flow-list [data-child="${name}"]`).click();
  await browser.waitUntil(async () => (await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).length === names.length);
}

describe("orchestration mode: the view of the flow", () => {
  it("puts the leader's card on top and the children in one column under it, joined by a line at their left", async () => {
    await openFlow([formationChild("a-update", "working"), formationChild("b-update", "planned")]);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    const rects = await browser.execute(() => {
      const box = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      return { root: box(document.getElementById("formation-flow-root")!), cards: [...document.querySelectorAll("#formation-flow-list .formation-card")].map(box) };
    });
    expect(rects.cards.length).toBe(2);
    for (const c of rects.cards) expect(c.top).toBeGreaterThanOrEqual(rects.root.bottom);
    // One column: the cards share a left and a width, and follow each other from the top; the column is under the leader's card, a little to the right of it.
    expect(new Set(rects.cards.map((c) => Math.round(c.left))).size).toBe(1);
    expect(new Set(rects.cards.map((c) => Math.round(c.right - c.left))).size).toBe(1);
    expect(rects.cards[0].bottom).toBeLessThanOrEqual(rects.cards[1].top);
    expect(rects.cards[0].left).toBeGreaterThan(rects.root.left);
    // The line at the left of the column joins the cards to the leader's card.
    expect(await styleOf("#formation-flow-list", "borderLeftStyle")).toBe("solid");
    // 1.5px in the style sheet; the window of the E2E build has one device pixel to a pixel, which draws it as 1px.
    expect(await browser.execute(() => Number.parseFloat(getComputedStyle(document.getElementById("formation-flow-list")!).borderLeftWidth))).toBeGreaterThanOrEqual(1);
    const [list, root] = [await rectOf("#formation-flow-list"), await rectOf("#formation-flow-root")];
    expect(Math.abs(list.top - root.bottom)).toBeLessThan(1);
  });

  it("stacks the cards in one column that scrolls inside the pane", async () => {
    await openSession(Array.from({ length: 24 }, (_, i) => formationChild(`child-${String(i).padStart(2, "0")}`, "working")));
    await browser.waitUntil(async () => (await cardNames()).length === 24);
    const tops = await browser.execute(() => [...new Set([...document.querySelectorAll("#formation-flow-list .formation-card")].map((c) => Math.round(c.getBoundingClientRect().top)))]);
    expect(tops.length).toBe(24);
    const [body, flow, head] = [await rectOf("#formation-flow-body"), await rectOf("#formation-flow"), await rectOf("#formation-flow-head")];
    expect(Math.abs(body.bottom - flow.bottom)).toBeLessThan(1);
    expect(body.top).toBeGreaterThanOrEqual(head.bottom);
  });

  it("draws the leader's tab alone until a card is pressed, and then the tabs of the children that were pressed: those that work, then those that wait, then the done ones, after the leader's, with the mark of its state and no tag", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await browser.pause(WAIT * 2);
    expect(await textsOf(".formation-tabs .formation-tab-name")).toEqual(["リーダー"]);
    await openTabs(["api-update", "web-update", "batch-update"]);
    expect(await textsOf(".formation-tabs .formation-tab-name")).toEqual(["リーダー", "batch-update", "web-update", "api-update"]);
    expect(await count(".formation-tabs .formation-tab-effort")).toBe(0);
    expect(await count('.formation-tabs .formation-tab:not(#formation-tab-leader)[data-state="planned"]')).toBe(0);
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-mark")).toEqual(["◐", "●", "○"]);
    expect(await browser.execute(() => document.querySelector(".formation-tabs")!.getAttribute("role"))).toBe("tablist");
    const marks = (state: string) => `.formation-tabs .formation-tab:not(#formation-tab-leader)[data-state="${state}"] .formation-tab-mark`;
    expect(await styleOf(marks("standby"), "color")).toBe(await resolved("--agent-muted"));
    expect(await styleOf(marks("waiting"), "color")).toBe(await resolved("--agent-question"));
    expect(await styleOf(marks("working"), "color")).toBe(await resolved("--agent-working"));
    // The tabs are in the header, and the header is above the terminal.
    const [head, tabs, term] = [await rectOf(".formation-head"), await rectOf(".formation-tabs"), await rectOf(".formation-term")];
    expect(tabs.top).toBeGreaterThanOrEqual(head.top);
    expect(tabs.bottom).toBeLessThanOrEqual(head.bottom + 1);
    expect(head.bottom).toBeLessThanOrEqual(term.top + 1);
  });

  it("marks a Codex child by its agent in its tab and on its card, and a Claude Code child has no tag", async () => {
    await openSession([formationChild("api-update", "working"), formationChild("review-codex", "working", { agent: "codex" })]);
    await card("review-codex").click();
    await expect($('.formation-tabs [data-child="review-codex"]')).toHaveAttribute("aria-selected", "true");
    expect(await textsOf(".formation-tabs .formation-tab-effort")).toEqual(["codex"]);
    expect(await textsOf("#formation-flow-list .formation-card-agent")).toEqual(["codex"]);
    expect(await textsOf("#formation-flow-list .formation-card-name")).toEqual(["api-update", "review-codex"]);
  });

  it("draws no tab for a planned child or a child with no terminal, and a done child's card has the × that deletes it, which no tab has", async () => {
    await openFlow([formationChild("a-update", "planned"), formationChild("b-update", "done"), formationChild("c-update", "done", { handle: null })]);
    await browser.waitUntil(async () => (await cardNames()).length === 3);
    await card("b-update").click();
    await card("c-update").click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["b-update"]);
    expect(await count('.formation-tabs .formation-tab:not(#formation-tab-leader)[data-state="planned"]')).toBe(0);
    // The × of a card closes (deletes) the child, and the cards of the done children have it, whether or not their terminal is still listed.
    expect(await count("#formation-flow-list .formation-card-close")).toBe(2);
    // The × of a tab only hides it.
    expect(await count(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-card-close")).toBe(0);
  });

  it("hides a tab with its ×, and leaves the child, its worktree and its card, and shows the leader's tab when it was the selected one", async () => {
    await openSession(mixed());
    await card("batch-update").click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["batch-update", "web-update"]);
    expect(await textsOf(".formation-tabs .formation-tab-close")).toEqual(["×", "×"]);
    expect(await browser.execute(() => [...document.querySelectorAll(".formation-tabs .formation-tab-close")].map((b) => b.getAttribute("aria-label")))).toEqual(["batch-update のタブを閉じる", "web-update のタブを閉じる"]);
    // The selected tab is hidden: the leader's tab is shown, and the child is not touched.
    await $('.formation-tabs [data-hide="batch-update"]').click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["web-update"]);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await expect($(".formation-term")).toBeDisplayed();
    expect(await cardNames()).toEqual(["batch-update", "web-update", "e2e-check", "summary", "api-update"]);
    expect(await selectedCard()).toEqual([]);
    // A tab that is not the selected one is hidden and the selection stays.
    await card("batch-update").click();
    await $('.formation-tabs [data-hide="web-update"]').click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["batch-update"]);
    await expect($('.formation-tabs [data-child="batch-update"]')).toHaveAttribute("aria-selected", "true");
    // The card opens the tab again.
    await card("web-update").click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["batch-update", "web-update"]);
    expect(await callsOf("formation_close_child")).toEqual([]);
  });

  it("brings a child's tab back when its handle returns after a poll dropped it, and keeps the leader's tab selected", async () => {
    await openFlow([formationChild("child-a", "working"), formationChild("child-b", "working")]);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    await openTabs(["child-b", "child-a"]);
    await expect($('.formation-tabs [data-child="child-a"]')).toHaveAttribute("aria-selected", "true");
    // One poll reports child-a without a handle: its tab disappears and the leader's tab is shown.
    await mock("formation_children", [formationChild("child-a", "done", { handle: null }), formationChild("child-b", "working")]);
    await browser.waitUntil(async () => !(await $('.formation-tabs [data-child="child-a"]').isExisting()), { timeoutMsg: "child-a tab did not hide when handle became null" });
    await expect($('.formation-tabs [data-child="child-b"]')).toBeDisplayed();
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    // The next poll restores child-a's handle: its tab returns, and selection stays on the leader's tab.
    await mock("formation_children", [formationChild("child-a", "working"), formationChild("child-b", "working")]);
    await browser.waitUntil(async () => $('.formation-tabs [data-child="child-a"]').isExisting(), { timeoutMsg: "child-a tab did not return" });
    expect((await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).sort()).toEqual(["child-a", "child-b"]);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("shows the terminal of the selected child under the tabs, in place of the leader's", async () => {
    await openSession(mixed());
    await expect($(".formation-term")).toBeDisplayed();
    await expect($('.formation-tabs [data-child="web-update"]')).toHaveAttribute("aria-selected", "true");
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "false");
    const [head, term, flow, orchestrator] = [await rectOf(".formation-head"), await rectOf(".formation-term"), await rectOf("#formation-flow"), await rectOf("#formation-orchestrator")];
    expect(head.bottom).toBeLessThanOrEqual(term.top + 1);
    expect(Math.abs(term.bottom - orchestrator.bottom)).toBeLessThan(1);
    expect(Math.abs(term.right - flow.left)).toBeLessThan(1);
    expect(term.right - term.left).toBeGreaterThan(200);
    // The terminal is under the tabs: nothing of it is in the right pane.
    expect(await browser.execute(() => document.getElementById("formation-flow")!.querySelectorAll(".orca-term-box").length)).toBe(0);
  });

  it("selects the leader's tab with its tab and with its card, and shows its terminal", async () => {
    await openSession(mixed());
    await expect($(".formation-term")).toBeDisplayed();
    await $("#formation-tab-leader-main").click();
    await expect($(".formation-term")).toBeDisplayed();
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    expect(await pressed("#formation-flow-root")).toBe("true");
    // The card of a child brings its tab and its terminal back (the tab of the child is open), and the leader's card does the leader's.
    await card("batch-update").click();
    await expect($(".formation-term")).toBeDisplayed();
    await expect($('.formation-tabs [data-child="batch-update"]')).toHaveAttribute("aria-selected", "true");
    await $("#formation-flow-root").click();
    await expect($(".formation-term")).toBeDisplayed();
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("selects a child with its tab, as with its card", async () => {
    await openSession(mixed());
    await card("batch-update").click();
    await $("#formation-tab-leader-main").click();
    await $('.formation-tabs [data-child="batch-update"]').click();
    await expect($('.formation-tabs [data-child="batch-update"]')).toHaveAttribute("aria-selected", "true");
    expect(await selectedCard()).toEqual(["batch-update"]);
    await mock("orca_terminal_read", ["$ npm test", "実行中"]);
    await browser.waitUntil(async () => (await screenText()).includes("実行中"));
    expect(await readHandles()).toEqual(["term_batch-update"]);
  });
});

describe("orchestration mode: the session of a child", () => {
  it("starts on the leader's tab with no tab of a child while a child waits, and has no 自動で追う", async () => {
    await openFlow(mixed());
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    // A child waits, and the middle pane stays on the leader's tab, where the owner types: nothing is selected, no tab of a child is drawn, and no terminal is read.
    await browser.pause(WAIT * 2);
    expect(await selectedCard()).toEqual([]);
    expect(await count(".formation-tabs .formation-tab:not(#formation-tab-leader)")).toBe(0);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await expect($(".formation-term")).toBeDisplayed();
    expect(await childReads()).toEqual([]);
    // The heading has no button that follows a child.
    expect(await count("#formation-follow")).toBe(0);
  });

  it("forgets the tabs that were opened when another formation is opened", async () => {
    await openList({ formation_children: mixed() });
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await card("web-update").click();
    await expect($('.formation-tabs [data-child="web-update"]')).toHaveAttribute("aria-selected", "true");
    await row("won-2485").click();
    await browser.pause(READ * 2);
    expect(await count(".formation-tabs .formation-tab:not(#formation-tab-leader)")).toBe(0);
    expect(await selectedCard()).toEqual([]);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the selection where it is while the states change, and opens a tab only for a press", async () => {
    await openSession([formationChild("a-update", "working"), formationChild("b-update", "waiting", { minutes: 1 }), formationChild("c-update", "waiting", { minutes: 9 })]);
    expect(await selectedCard()).toEqual(["c-update"]);
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["c-update"]);
    await mock("formation_children", [formationChild("a-update", "working"), formationChild("b-update", "working", { minutes: 1 }), formationChild("c-update", "working")]);
    await browser.waitUntil(async () => (await card("b-update").getAttribute("data-state")) === "working");
    expect(await selectedCard()).toEqual(["c-update"]);
    // A child that waits has no tab of its own that opens by itself.
    await mock("formation_children", [formationChild("a-update", "waiting", { minutes: 20 }), formationChild("b-update", "working"), formationChild("c-update", "working")]);
    await browser.waitUntil(async () => (await card("a-update").getAttribute("data-state")) === "waiting");
    await browser.pause(WAIT);
    expect(await selectedCard()).toEqual(["c-update"]);
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["c-update"]);
  });


  it("keeps the leader's tab when no child waits or works, and nothing was selected", async () => {
    await openSession([formationChild("p-update", "planned"), formationChild("a-update", "done"), formationChild("b-update", "done")]);
    expect(await selectedCard()).toEqual([]);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await expect($(".formation-term")).toBeDisplayed();
  });

  it("selects a card that is pressed and opens its tab, and keeps the selection when another child waits", async () => {
    await openSession(mixed());
    await card("api-update").click();
    expect(await selectedCard()).toEqual(["api-update"]);
    await expect($('.formation-tabs [data-child="api-update"]')).toHaveAttribute("aria-selected", "true");
    await expect(card("api-update")).toHaveAttribute("aria-pressed", "true");
    // Another child waits now: the selection stays.
    await mock("formation_children", [formationChild("api-update", "done"), formationChild("web-update", "working"), formationChild("batch-update", "waiting", { minutes: 3 })]);
    await browser.waitUntil(async () => (await card("batch-update").getAttribute("data-state")) === "waiting");
    await browser.pause(WAIT);
    expect(await selectedCard()).toEqual(["api-update"]);
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["web-update", "api-update"]);
  });


  it("selects nothing when the card of a child with no terminal is pressed", async () => {
    await openSession(mixed());
    await card("batch-update").click();
    expect(await selectedCard()).toEqual(["batch-update"]);
    await mock("formation_children", [...mixed().slice(0, 2), formationChild("batch-update", "working"), formationChild("closed-one", "done", { handle: null })]);
    await showDoneCards();
    await browser.waitUntil(async () => (await cardNames()).includes("closed-one"));
    await card("closed-one").click();
    expect(await selectedCard()).toEqual(["batch-update"]);
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["batch-update", "web-update"]);
  });

  it("keeps the focus on the card it was on when the cards are drawn again", async () => {
    await openSession(mixed());
    // The selection stays where it is while the states change.
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="batch-update"]')!.click());
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="batch-update"]')!.focus());
    await mock("formation_children", [...mixed().slice(0, 2), formationChild("batch-update", "waiting"), ...mixed().slice(3)]);
    await browser.waitUntil(async () => (await card("batch-update").getAttribute("data-state")) === "waiting");
    expect(await browser.execute(() => ({ inside: document.getElementById("formation-flow-list")!.contains(document.activeElement), child: (document.activeElement as HTMLElement).dataset.child }))).toEqual({ inside: true, child: "batch-update" });
  });

  it("mirrors the terminal of the selected child, and reads the one shown only", async () => {
    await openSession(mixed());
    await waitForChildRead();
    const [first] = await childReads();
    expect(first).toEqual({ handle: "term_web-update" });
    await browser.waitUntil(async () => (await screenText()).includes("確認します"));
    await card("batch-update").click();
    await mock("orca_terminal_read", ["$ npm test", "実行中"]);
    await browser.waitUntil(async () => (await screenText()).includes("実行中"));
    expect(await readHandles()).toEqual(["term_batch-update"]);
    expect(await browser.execute(() => document.querySelectorAll(".formation-term .orca-term-box:not([hidden])").length)).toBe(1);
  });

  it("sends the keys typed in the terminal to its child through orca_terminal_input", async () => {
    await openSession(mixed());
    const input = await mock("orca_terminal_input", null);
    // The press is made in the page: the driver takes the focus to the button after its click, which a real press does before.
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="batch-update"]')!.click());
    // The press gives the terminal of the session the keyboard.
    expect(await browser.execute(() => document.querySelector(".formation-term")!.contains(document.activeElement))).toBe(true);
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_batch-update")).toBe(true);
  });

  it("mirrors a child of a saved environment that the Orca screen does not stream, reading and typing in that environment, and the one of this Mac as before", async () => {
    await openSession([formationChild("a-update", "working"), formationChild("lab-update", "waiting", { minutes: 3, environment: "mac-studio" })]);
    // The follow selects the child that waits: it runs in the saved environment.
    expect((await waitForChildRead(), (await childReads())[0])).toEqual({ handle: "term_lab-update", environment: "mac-studio" });
    await browser.waitUntil(async () => (await screenText()).includes("確認します"));
    const input = await mock("orca_terminal_input", null);
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="lab-update"]')!.click());
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string; environment: string }).handle === "term_lab-update" && (c as { environment: string }).environment === "mac-studio")).toBe(true);
    // The child of this Mac names no environment.
    await card("a-update").click();
    await mock("orca_terminal_read", ["$ npm test"]);
    await browser.waitUntil(async () => (await readHandles()).join() === "term_a-update");
    expect((await callsOf("orca_terminal_read")).every((c) => JSON.stringify(c) === JSON.stringify({ handle: "term_a-update" }))).toBe(true);
  });

  // A-37, #839: a saved environment that the Orca screen streams (A-12) streams the terminals of its children.
  const STUDIO = { orca_overview: orcaOverview([orcaRow("api", "main", "Write the docs", { handle: null, paneKey: null })], [], { target: "Studio", environments: ["Studio"] }) };
  const studioChildren = () => [formationChild("a-update", "working"), formationChild("lab-update", "waiting", { minutes: 3, environment: "Studio" })];
  const openStudio = async (children: unknown = studioChildren()) => {
    await openSession(children, STUDIO);
    await waitForCalls("orca_stream_open");
  };
  const streamed = async (n = 1) => (await waitForCalls("orca_stream_terminal", n)) as { handle: string; generation: number; viewport: { cols: number; rows: number } }[];
  const closed = async (n = 1) => (await waitForCalls("orca_stream_terminal_close", n)) as { environment: string | null; handle: string; generation: number }[];

  it("streams the terminal of a child of the saved environment that the Orca screen streams, with the size of the pane and its colors, and reads nothing", async () => {
    await openStudio();
    await sendStream(streamList([], []));
    const [call] = await streamed();
    expect(call.handle).toBe("term_lab-update");
    const host = await rectOf(".formation-term");
    expect(call.viewport.cols).toBeGreaterThan(10);
    expect(call.viewport.cols).toBeLessThan(Math.ceil(host.right - host.left));
    await sendTerm({ kind: "snapshot", data: "\x1b[31m$ claude\x1b[0m\r\n> 確認します", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes("確認します"), { timeoutMsg: "the streamed screen never showed" });
    // The color of the stream is drawn (red is the color 1 of the palette).
    expect(await browser.execute(() => document.querySelectorAll(".formation-term .xterm-fg-1").length)).toBeGreaterThan(0);
    expect(await childReads()).toEqual([]);
  });

  it("sends the keys typed in a streamed terminal through orca_stream_input", async () => {
    await openStudio();
    await streamed();
    const input = await mock("orca_stream_input", null);
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="lab-update"]')!.click());
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_lab-update")).toBe(true);
    expect(await callsOf("orca_terminal_input")).toEqual([]);
  });

  it("closes the stream when another child is selected, mirrors the child of this Mac, and streams the first again when it is selected again", async () => {
    await openStudio();
    const [first] = await streamed();
    await card("a-update").click();
    expect(await closed()).toEqual([{ environment: "Studio", handle: "term_lab-update", generation: first.generation }]);
    // The child of this Mac is mirrored (its Orca does not stream), and no other stream is asked for.
    await mock("orca_terminal_read", ["$ npm test"]);
    await browser.waitUntil(async () => (await readHandles()).join() === "term_a-update");
    expect((await callsOf("orca_terminal_read")).every((c) => JSON.stringify(c) === JSON.stringify({ handle: "term_a-update" }))).toBe(true);
    expect(await callsOf("orca_stream_terminal")).toHaveLength(1);
    await card("lab-update").click();
    const [, second] = await streamed(2);
    expect(second.handle).toBe("term_lab-update");
    expect(second.generation).not.toBe(first.generation);
    // The mirror of the child of this Mac has stopped.
    await mock("orca_terminal_read", ["$"]);
    await browser.pause(MIRROR * 3);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
  });

  it("closes the stream when the mode is left, and streams again when it is shown", async () => {
    await openStudio();
    const [first] = await streamed();
    await $(PROJECT).click();
    expect(await closed()).toEqual([{ environment: "Studio", handle: "term_lab-update", generation: first.generation }]);
    await $(ROW("formation")).click();
    // The tabs are forgotten each time a formation is opened: the card of the child opens its tab again.
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    await card("lab-update").click();
    const [, second] = await streamed(2);
    expect(second.handle).toBe("term_lab-update");
    await $("#nav-mail").click();
    expect(await closed(2)).toEqual([
      { environment: "Studio", handle: "term_lab-update", generation: first.generation },
      { environment: "Studio", handle: "term_lab-update", generation: second.generation },
    ]);
  });

  it("closes the stream of a child that is gone from the list", async () => {
    await openStudio();
    const [first] = await streamed();
    await mock("formation_children", [formationChild("a-update", "working")]);
    expect(await closed()).toEqual([{ environment: "Studio", handle: "term_lab-update", generation: first.generation }]);
    // The selection is at the leader's tab: the next child is shown when its card is pressed.
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await mock("orca_terminal_read", ["$ next"]);
    await card("a-update").click();
    await browser.waitUntil(async () => (await readHandles()).join() === "term_a-update");
    expect(await callsOf("orca_stream_terminal")).toHaveLength(1);
  });

  it("closes the stream of a child of the formation that was shown when another formation is pressed", async () => {
    await openList({ formation_children: studioChildren(), ...timers({ formationFlow: READ, orcaMirror: MIRROR }), ...STUDIO });
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    await card("lab-update").click();
    await waitForCalls("orca_stream_open");
    const [first] = await streamed();
    await mock("formation_children", []);
    await row("won-2485").click();
    expect(await closed()).toEqual([{ environment: "Studio", handle: "term_lab-update", generation: first.generation }]);
  });

  it("keeps the keyboard in the leader's terminal when children start to work, and the press of a card gives it to the terminal of the child", async () => {
    await openSession([formationChild("a-update", "planned")]);
    await $(".formation-term .orca-term-box:not([hidden]) .xterm-screen").click();
    await mock("formation_children", [formationChild("a-update", "working"), formationChild("b-update", "working")]);
    await browser.waitUntil(async () => (await card("b-update").isExisting()) && (await card("a-update").getAttribute("data-state")) === "working");
    await browser.pause(WAIT);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    expect(await selectedCard()).toEqual([]);
    expect(await browser.execute(() => document.querySelector(".formation-term")!.contains(document.activeElement))).toBe(true);
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="b-update"]')!.click());
    await expect($('.formation-tabs [data-child="b-update"]')).toHaveAttribute("aria-selected", "true");
    expect(await browser.execute(() => document.querySelector(".formation-term")!.contains(document.activeElement))).toBe(true);
  });

  it("stops reading the terminal of a child that is gone from the list, opens no other tab by itself, and reads the next one when its card is pressed", async () => {
    await openSession(mixed());
    await waitForChildRead();
    await mock("formation_children", [formationChild("batch-update", "working")]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update");
    await mock("orca_terminal_read", ["$ next"]);
    await browser.pause(MIRROR * 3);
    expect(await childReads()).toEqual([]);
    await expect($(".formation-term")).toBeDisplayed();
    await card("batch-update").click();
    await browser.waitUntil(async () => (await readHandles()).join() === "term_batch-update");
    await browser.pause(MIRROR * 3);
    expect(await readHandles()).toEqual(["term_batch-update"]);
    // No child: no read at all.
    await mock("formation_children", []);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await expect($(".formation-term")).toBeDisplayed();
    await mock("orca_terminal_read", ["$ none"]);
    await browser.pause(MIRROR * 3);
    expect(await childReads()).toEqual([]);
  });

  it("reads no terminal while the mode is left, and reads it again when the mode is shown", async () => {
    await openSession(mixed());
    await waitForChildRead();
    await $(PROJECT).click();
    await mock("orca_terminal_read", ["$"]);
    await browser.pause(MIRROR * 3);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await $(ROW("formation")).click();
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await card("web-update").click();
    expect((await waitForChildRead(), (await childReads())[0])).toEqual({ handle: "term_web-update" });
    await $("#nav-mail").click();
    await mock("orca_terminal_read", ["$"]);
    await browser.pause(MIRROR * 3);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
  });

  it("brings the card of the child whose row of the list is pressed into the view of the tree", async () => {
    const names = Array.from({ length: 24 }, (_, i) => `child-${String(i).padStart(2, "0")}`);
    const many = names.map((n) => formationChild(n, "working", { minutes: 2 }));
    await openList({ formation_list: formationList([formationEntry("formation", { children: names.map((n) => listedChild(n, "working")) })]), formation_children: many, ...timers({ formationFlow: READ, orcaMirror: MIRROR }), orca_terminal_read: ["$ claude"] }, null);
    await $("#formation-list-feed .formation-row").click();
    await browser.waitUntil(async () => (await cardNames()).length === 24);
    // The last card is below the view while the tree is at its top, and no card is selected.
    const inView = () =>
      browser.execute(() => {
        const [body, card] = [document.getElementById("formation-flow-body")!.getBoundingClientRect(), document.querySelector('#formation-flow-list [data-child="child-23"]')!.getBoundingClientRect()];
        return card.top >= body.top - 1 && card.bottom <= body.bottom + 1;
      });
    expect(await selectedCard()).toEqual([]);
    expect(await inView()).toBe(false);
    await $('#formation-list-feed .formation-child[data-child="child-23"]').click();
    await expect($('#formation-flow-list [data-child="child-23"]')).toHaveAttribute("aria-pressed", "true");
    await browser.waitUntil(() => inView());
  });
});

// A-37: the list of the formations at the left, and the formation it selects.
const ROWS = "#formation-list-feed .formation-row";
const rowNames = () => textsOf(`${ROWS} .formation-row-name`);
const row = (name: string) => $(`${ROWS}[data-formation="${name}"]`);
const pressedRows = () => browser.execute((s) => [...document.querySelectorAll<HTMLElement>(`${s}[aria-pressed="true"]`)].map((e) => e.dataset.formation), ROWS);
// The name of the formation that is shown: the leader's card has it, which is drawn when the formation is selected (the pane is shown from the first child on).
const headName = () => browser.execute(() => document.querySelector("#formation-flow-root .formation-card-name")!.textContent);
const listed = () =>
  formationList([
    formationEntry("formation"),
    formationEntry("won-2485", { minutes: 12, repos: ["wonder-knowledge", "wonder-api"], counts: { planned: 3, waiting: 0, working: 1, done: 0 } }),
    formationEntry("mail-summary", { minutes: 90, repos: ["tsunagiai"], counts: { planned: 0, waiting: 1, working: 0, done: 2 } }),
  ]);

// A-37: the close of a child from its card.
describe("orchestration mode: close a child from its card", () => {
  const confirm = () => $('.pop[role="alertdialog"]');
  const yes = () => $('.pop[role="alertdialog"] .text-btn.danger');
  // The page's own right button on the card of `name`.
  const rightPress = (name: string) =>
    browser.execute(
      (n, once) => {
        if (!window.__e2e_once__(once)) return;
        const r = document.querySelector(`#formation-flow-list [data-name="${n}"]`)!.getBoundingClientRect();
        document.querySelector(`#formation-flow-list [data-name="${n}"] .formation-card`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 40, clientY: r.top + r.height / 2 }));
      },
      name,
      onceId(),
    );
  const without = (name: string) => mixed().filter((c) => c.name !== name);
  async function ask(name: string) {
    await rightPress(name);
    await $('.menu button[role="menuitem"]').click();
    await expect(confirm()).toBeDisplayed();
  }
  const gone = { closed: true, reason: null, changed: [], untracked: [], unpushed: [], path: "", environment: "", preservedBranch: null };
  const kept = { closed: false, path: "/w/web-update", environment: "local", preservedBranch: null, reason: "worktree にコミットしていない変更か、追跡していないファイルがあります。また、どのリモートにも届いていないコミットがあります", changed: [" M src/a.rb"], untracked: ["?? tmp/x.log", "?? tmp/y.log"], unpushed: ["abc1234 add a"] };

  it("opens a menu with 停止 alone on a right press of a card, a planned one too", async () => {
    await openSession(mixed());
    await rightPress("web-update");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["停止"]);
    await expect($('.menu button[role="menuitem"]')).toHaveElementClass("danger");
    expect(await count('.menu button[role="menuitem"] svg')).toBe(1);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    await rightPress("e2e-check");
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["停止"]);
  });

  it("asks first, with the name, and calls nothing on キャンセル", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child");
    await ask("web-update");
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("web-update を停止しますか？");
    await expect(yes()).toHaveText("停止");
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect(confirm()).not.toExist();
    expect(await callsOf(close)).toEqual([]);
    expect(await cardNames()).toHaveLength(5);
  });

  it("closes the child by its formation and name without force on 停止, and takes its card and its session away", async () => {
    await openSession(mixed());
    await waitForChildRead();
    expect(await readHandles()).toEqual(["term_web-update"]);
    const close = await mock("formation_close_child", gone);
    await mock("formation_children", without("web-update"));
    await ask("web-update");
    await yes().click();
    expect(await waitForCalls(close)).toEqual([{ formation: "formation", name: "web-update", force: false, path: null }]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,e2e-check,summary,api-update");
    await expect(confirm()).not.toExist();
    // The tab of the closed child is gone and the leader's tab is shown; the terminal of the closed one is read no more, and another child's is read when its card is pressed.
    expect(await count('.formation-tabs [data-child="web-update"]')).toBe(0);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await mock("orca_terminal_read", ["$ next"]);
    await card("batch-update").click();
    await browser.waitUntil(async () => (await readHandles()).join() === "term_batch-update");
    await browser.pause(MIRROR * 3);
    expect(await readHandles()).toEqual(["term_batch-update"]);
  });

  it("says that a child in a folder tsunagiai did not make loses only its terminal, and closes it the same way", async () => {
    const folder = () => mixed().map((c) => (c.name === "web-update" ? { ...c, created: false } : c));
    await openSession(folder());
    const close = await mock("formation_close_child", gone);
    await mock("formation_children", folder().filter((c) => c.name !== "web-update"));
    await ask("web-update");
    await expect(confirm()).toHaveText(expect.stringContaining("ターミナルを閉じて、一覧から外します。フォルダ、worktree、ブランチは消しません。"));
    await expect(confirm()).not.toHaveText(expect.stringContaining("worktree とブランチを消します"));
    await yes().click();
    expect(await waitForCalls(close)).toEqual([{ formation: "formation", name: "web-update", force: false, path: null }]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,e2e-check,summary,api-update");
    await expect(confirm()).not.toExist();
    // A child that tsunagiai made has the words about the worktree and the branch.
    await ask("batch-update");
    await expect(confirm()).toHaveText(expect.stringContaining("worktree とブランチを消します。"));
  });

  it("closes a planned child the same way", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", gone);
    await mock("formation_children", without("summary"));
    await ask("summary");
    await yes().click();
    expect(await waitForCalls(close)).toEqual([{ formation: "formation", name: "summary", force: false, path: null }]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,web-update,e2e-check,api-update");
  });

  it("closes a done child with the × of its card, after the same confirmation, and takes its card and its tab away", async () => {
    await openSession(mixed());
    await card("api-update").click();
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["web-update", "api-update"]);
    const close = await mock("formation_close_child", gone);
    await mock("formation_children", without("api-update"));
    await $('#formation-flow-list [data-close="api-update"]').click();
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("api-update を削除しますか？");
    await expect(yes()).toHaveText("削除");
    expect(await callsOf(close)).toEqual([]);
    await yes().click();
    expect(await waitForCalls(close)).toEqual([{ formation: "formation", name: "api-update", force: false, path: null }]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,web-update,e2e-check,summary");
    expect(await textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name")).toEqual(["web-update"]);
  });

  it("gives a tab only the × that hides it, and a card of a child that is not done has no × that deletes", async () => {
    await openSession(mixed());
    await card("api-update").click();
    expect(await count(".formation-tabs [data-close]")).toBe(0);
    expect(await count(".formation-tabs [data-hide]")).toBe(2);
    expect(await count('#formation-flow-list [data-close="web-update"]')).toBe(0);
    expect(await count('#formation-flow-list [data-close="api-update"]')).toBe(1);
    // Hiding the tab of the done child calls nothing and leaves its card.
    const close = await mock("formation_close_child", gone);
    await $('.formation-tabs [data-hide="api-update"]').click();
    expect(await callsOf(close)).toEqual([]);
    expect(await count('#formation-flow-list [data-close="api-update"]')).toBe(1);
    expect(await cardNames()).toHaveLength(5);
  });

  it("asks for the force when git keeps the worktree of the child whose × of the card was pressed, and keeps the tab", async () => {
    await openSession(mixed());
    await card("api-update").click();
    const close = await mock("formation_close_child", kept);
    await $('#formation-flow-list [data-close="api-update"]').click();
    await yes().click();
    await waitForCalls(close);
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("api-update を削除できませんでした");
    await expect(yes()).toHaveText("強制削除");
    expect(await count('.formation-tabs [data-child="api-update"]')).toBe(1);
    expect(await cardNames()).toHaveLength(5);
  });

  it("says why it was kept and what is lost, keeps the card, and calls nothing more on キャンセル", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", kept);
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("web-update を削除できませんでした");
    await expect(confirm()).toHaveText(expect.stringContaining(kept.reason));
    expect(await textsOf(".pop-lost-head")).toEqual(["変更のあるファイル", "追跡していないファイル", "どのリモートにもないコミット"]);
    // Git's lines as they are: the leading space of a status line stays in the text and on the screen.
    expect(await rawTextsOf(".pop-lost li")).toEqual([...kept.changed, ...kept.untracked, ...kept.unpushed]);
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".pop-lost li")!).whiteSpace)).toBe("pre-wrap");
    // Where the worktree is, which a force sends back.
    expect(await textsOf(".pop-lost-place")).toEqual(["この Mac: /w/web-update"]);
    await expect(yes()).toHaveText("強制削除");
    expect(await cardNames()).toHaveLength(5);
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect(confirm()).not.toExist();
    expect(await callsOf(close)).toHaveLength(1);
    expect(await cardNames()).toHaveLength(5);
  });

  it("draws no head for a kind of file that git did not list", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", { ...kept, changed: [], unpushed: [] });
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    expect(await textsOf(".pop-lost-head")).toEqual(["追跡していないファイル"]);
  });

  it("tells the branch that Orca kept when the worktree is closed on a warning card, and drops the card at the next close", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", { ...gone, preservedBranch: "me/web-update" });
    await mock("formation_children", without("web-update"));
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,e2e-check,summary,api-update");
    await waitForCard("「web-update」のブランチは、どのリモートにもないコミットがあるので、ローカルに残しました（me/web-update）");
    expect(await count(WARN_CARDS)).toBe(1);
    await mock("formation_close_child", gone);
    await ask("summary");
    await yes().click();
    // `mock` set the calls back to none, so the second close is the first call of the new mock.
    await waitForCalls(close);
    await waitForCount(CARDS, 0);
  });

  it("does not show the kept-branch warning card again after closing it and leaving and returning to the screen", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", { ...gone, preservedBranch: "me/web-update" });
    await mock("formation_children", without("web-update"));
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await waitForCard("「web-update」のブランチは、どのリモートにもないコミットがあるので、ローカルに残しました（me/web-update）");
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    await browser.pause(READ * 2);
    expect(await count(CARDS)).toBe(0);
  });

  it("closes it with force on 強制削除, and takes the card away", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", kept);
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("web-update を削除できませんでした");
    await mock("formation_close_child", gone);
    await mock("formation_children", without("web-update"));
    await yes().click();
    expect(await waitForCalls(close)).toEqual([{ formation: "formation", name: "web-update", force: true, path: "/w/web-update" }]);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,e2e-check,summary,api-update");
    await expect(confirm()).not.toExist();
  });

  it("shows the message of a failed close on a card that stays until its close button is pressed, and keeps the cards", async () => {
    await openSession(mixed());
    const message = "子「web-update」の記録の worktree は、orca worktree ps に載っていません";
    const close = await mock("formation_close_child", rejects(message));
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await waitForCard(message);
    expect(await count(WARN_CARDS)).toBe(0);
    await expect(confirm()).not.toExist();
    expect(await cardNames()).toHaveLength(5);
    // A read that works takes none of it away: the card is the owner's to close.
    await browser.pause(READ * 2);
    expect(await count(CARDS)).toBe(1);
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
  });

  it("closes one child once while it is on its way, and marks its card busy", async () => {
    await openSession(mixed());
    const close = await mock("formation_close_child", holds);
    await ask("web-update");
    await yes().click();
    await waitForCalls(close);
    await expect(card("web-update")).toHaveAttribute("aria-busy", "true");
    await rightPress("web-update");
    await browser.pause(200);
    await expect($(".menu")).not.toExist();
    expect(await callsOf(close)).toHaveLength(1);
    await mock("formation_children", without("web-update"));
    await release("formation_close_child", gone);
    await browser.waitUntil(async () => (await cardNames()).join() === "batch-update,e2e-check,summary,api-update");
  });
});

// The list with a formation, `api-work`, whose name sorts before `formation`: no row is selected when the shown one goes, not the first row.
const listedFirst = () => formationList([formationEntry("api-work", { minutes: 3 }), ...listed().formations]);

async function openList(extra: Record<string, unknown> = {}, select: string | null = "formation") {
  await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), formation_list: listed(), ...timers({ formationFlow: READ }), ...extra });
  await openFormation(null);
  const rows = ((extra.formation_list as FormationList | undefined) ?? listed()).formations.length;
  await browser.waitUntil(async () => (await rowNames()).length === rows);
  if (select !== null) await row(select).click();
}

describe("orchestration mode: the list of the formations", () => {
  it("heads the formations with フォーメーション in the list of the Orca screen, and the button that makes one is at the right end of its heading row", async () => {
    await openList();
    await expect($("#orca-formations-head h2")).toHaveText("フォーメーション");
    await expect($("#formation-new")).toHaveAttribute("aria-label", "フォーメーションを作る");
    expect(await textsOf("#formation-new")).toEqual([""]);
    expect(await count("#formation-new svg")).toBe(1);
    const place = await browser.execute(() => {
      const [head, button, add] = ["orca-formations-head", "formation-new", "orca-add"].map((id) => document.getElementById(id)!.getBoundingClientRect());
      return {
        right: head.right - button.right < 16,
        inside: button.top >= head.top && button.bottom <= head.bottom,
        aligned: Math.abs(button.right - add.right) <= 1,
        size: [Math.round(button.width), Math.round(button.height)],
      };
    });
    expect(place).toEqual({ right: true, inside: true, aligned: true, size: [24, 24] });
  });

  it("draws a row for each formation, in the order given, with a gray ring and the name alone", async () => {
    await openList();
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
    // Nothing but the name: no time, no count of the children and no project.
    expect(await textsOf(ROWS)).toEqual(["formation", "won-2485", "mail-summary"]);
    expect(await count(".formation-row-time, .formation-row-count, .formation-row-projects, .formation-row-project")).toBe(0);
    expect(await count(`${ROWS} .formation-row-dot`)).toBe(3);
    // The ring is gray and hollow.
    expect(await browser.execute(() => {
      const style = getComputedStyle(document.querySelector(".formation-row-dot")!);
      return { background: style.backgroundColor, ringed: Number.parseFloat(style.borderTopWidth) >= 1, radius: style.borderTopLeftRadius };
    })).toEqual({ background: "rgba(0, 0, 0, 0)", ringed: true, radius: "50%" });
  });

  it("fills the ring orange and puts 入力待ち at the right of the row whose leader waits for input, and takes both off when it does not wait any more", async () => {
    const waitingList = (waiting: boolean) => formationList([formationEntry("formation"), formationEntry("won-2485", { minutes: 12, repos: ["wonder-api"], waiting }), formationEntry("mail-summary", { minutes: 90 })]);
    await openList({ formation_list: waitingList(true) }, null);
    const mark = () =>
      browser.execute((s) => {
        const text = (e: Element | null) => e?.textContent ?? null;
        const style = (name: string) => {
          const dot = document.querySelector(`${s}[data-formation="${name}"] .formation-row-dot`)!;
          const look = getComputedStyle(dot);
          return { filled: look.backgroundColor !== "rgba(0, 0, 0, 0)", halo: look.boxShadow !== "none", radius: look.borderTopLeftRadius };
        };
        return { labels: [...document.querySelectorAll(s)].map((e) => text(e.querySelector(".formation-row-waiting"))), waiting: style("won-2485"), idle: style("formation") };
      }, ROWS);
    expect(await mark()).toEqual({
      labels: [null, "入力待ち", null],
      waiting: { filled: true, halo: true, radius: "50%" },
      idle: { filled: false, halo: false, radius: "50%" },
    });
    // The label is at the right end of the row, and the name stays at the left.
    const place = await browser.execute((s) => {
      const r = document.querySelector(`${s}[data-formation="won-2485"]`)!.getBoundingClientRect();
      const label = document.querySelector(`${s}[data-formation="won-2485"] .formation-row-waiting`)!.getBoundingClientRect();
      const name = document.querySelector(`${s}[data-formation="won-2485"] .formation-row-name`)!.getBoundingClientRect();
      return { right: r.right - label.right < 16, beside: name.right <= label.left };
    }, ROWS);
    expect(place).toEqual({ right: true, beside: true });
    await mock("formation_list", waitingList(false));
    await browser.waitUntil(async () => (await mark()).labels.join() === ",,");
    expect(await mark()).toMatchObject({ waiting: { filled: false, halo: false } });
    // The row of a leader that waits shows nothing else.
    await mock("formation_list", waitingList(true));
    await browser.waitUntil(async () => (await mark()).labels[1] === "入力待ち");
  });

  it("marks the leader's tab with the dot of a waiting teammate while the shown formation's leader waits, and not otherwise", async () => {
    const waitingList = (waiting: boolean) => formationList([formationEntry("formation", { waiting }), formationEntry("won-2485", { waiting: !waiting })]);
    await openList({ formation_list: waitingList(true) });
    const tab = () =>
      browser.execute(() => {
        const mark = document.getElementById("formation-tab-leader-mark")!;
        return { state: document.getElementById("formation-tab-leader")!.dataset.state, shown: !mark.hidden, text: mark.textContent, color: getComputedStyle(mark).color };
      });
    const orange = await browser.execute(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--agent-question)";
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(await tab()).toEqual({ state: "waiting", shown: true, text: "●", color: orange });
    // The row of another formation that waits does not mark this tab.
    await mock("formation_list", waitingList(false));
    await browser.waitUntil(async () => (await tab()).state === "");
    expect(await tab()).toMatchObject({ shown: false });
    await mock("formation_list", waitingList(true));
    await browser.waitUntil(async () => (await tab()).state === "waiting");
  });

  it("selects nothing at the start, shows the work pane of Orca and starts and reads nothing", async () => {
    await openList({ formation_children: mixed() }, null);
    expect(await pressedRows()).toEqual([]);
    await expect($("#orca-formations")).toBeDisplayed();
    await expect($("#formation-orchestrator")).not.toBeDisplayed();
    await expect($("#formation-flow")).not.toBeDisplayed();
    await browser.pause(READ * 2);
    expect(await starts()).toBe(0);
    expect(await callsOf("formation_children")).toEqual([]);
  });

  it("selects the formation that is pressed, and reads its children and starts its orchestrator", async () => {
    await openList();
    expect(await pressedRows()).toEqual(["formation"]);
    expect((await waitForCalls("formation_children", 1))[0]).toEqual({ name: "formation" });
    expect(await headName()).toBe("formation");
    expect(await textsOf("#formation-flow-root .formation-card-name")).toEqual(["formation"]);
    expect((await waitForCalls("formation_orchestrator", 1))[0]).toEqual({ name: "formation", restart: false });
    await expect($("#formation-orchestrator")).toBeDisplayed();
  });

  it("shows the heading alone when the list is empty", async () => {
    await openList({ formation_list: formationList([]) }, null);
    await expect($("#formation-new")).toBeDisplayed();
    await expect($("#orca-formations h2")).toHaveText("フォーメーション");
    expect(await rowNames()).toEqual([]);
    await expect($("#formation-orchestrator")).not.toBeDisplayed();
    await expect($("#formation-flow")).not.toBeDisplayed();
    await browser.pause(READ * 2);
    expect(await starts()).toBe(0);
    expect(await callsOf("formation_children")).toEqual([]);
    expect(await textsOf("#formation-list-feed")).toEqual([""]);
  });

  it("shows the orchestrator and the flow of the formation that is pressed, and closes no terminal", async () => {
    await openList({ orca_terminal_read: ["> first formation"] });
    await waitForStarts(1);
    await browser.waitUntil(async () => (await leaderText()).includes("first formation"));
    await mock("formation_children", [formationChild("api-update", "working")]);
    await mock("orca_terminal_read", ["> second formation"]);
    await row("won-2485").click();
    expect(await pressedRows()).toEqual(["won-2485"]);
    await waitForStarts(1, "won-2485");
    expect(await headName()).toBe("won-2485");
    expect(await textsOf("#formation-flow-root .formation-card-name")).toEqual(["won-2485"]);
    // The other formation's terminal is not drawn: the shown one is the leader's of this formation.
    await browser.waitUntil(async () => (await leaderText()).includes("second formation"));
    expect(await leaderText()).not.toContain("first formation");
    expect((await callsOf("orca_terminal_read")).every((c) => (c as { handle: string }).handle === "term_leader_won-2485")).toBe(true);
    await browser.waitUntil(async () => (await callsOf("formation_children")).some((c) => (c as { name: string }).name === "won-2485"));
    await browser.waitUntil(async () => (await cardNames()).join() === "api-update");
    // Pressed again, the first formation's terminal is shown and read again, and nothing is asked.
    const again = await mock("orca_terminal_read", ["> first formation"]);
    await row("formation").click();
    await browser.waitUntil(async () => (await leaderText()).includes("first formation"));
    expect((await callsOf(again)).every((c) => (c as { handle: string }).handle === "term_leader_formation")).toBe(true);
    await browser.pause(300);
    expect(await starts()).toBe(1);
    expect(await starts("won-2485")).toBe(1);
    expect(await headName()).toBe("formation");
  });

  it("reads the children of the shown formation only", async () => {
    await openList();
    await waitForCalls("formation_children", 1);
    await row("mail-summary").click();
    await mock("formation_children", []);
    await waitForCalls("formation_children", 3);
    expect([...new Set((await callsOf("formation_children")).map((c) => (c as { name: string }).name))]).toEqual(["mail-summary"]);
  });

  it("drops the children of the last formation when another is pressed, and an answer of the last one that comes late", async () => {
    await openList({ formation_children: mixed() });
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    await mock("formation_children", holds);
    await waitForCalls("formation_children", 1);
    await row("won-2485").click();
    // The cards go at once, before the read of the new formation answers; the pane keeps the leader's card, with the name of the new formation.
    await expect($("#formation-flow")).toBeDisplayed();
    expect(await headName()).toBe("won-2485");
    expect(await cardNames()).toEqual([]);
    // The new formation is read when the read of the last one has ended, not beside it: Orca is not asked twice at once.
    await browser.pause(READ * 2);
    expect(await callsOf("formation_children")).toHaveLength(1);
    // The answer of the read of the first formation is dropped, and the new formation is read at once.
    await release("formation_children", mixed());
    await browser.waitUntil(async () => {
      const calls = await callsOf("formation_children");
      return calls.length === 2 && (calls[1] as { name: string }).name === "won-2485";
    });
    expect(await cardNames()).toEqual([]);
    expect(await headName()).toBe("won-2485");
    // The read of the new formation is answered, and its children are drawn.
    await mock("formation_children", [formationChild("api-update", "working")]);
    await release("formation_children", [formationChild("api-update", "working")]);
    await browser.waitUntil(async () => (await cardNames()).join() === "api-update");
  });

  it("selects nothing when the one that is shown leaves the list, and reads no children", async () => {
    await openList({ formation_list: listedFirst() });
    await row("mail-summary").click();
    await waitForStarts(1, "mail-summary");
    await mock("formation_list", formationList([formationEntry("api-work", { minutes: 3 }), formationEntry("formation")]));
    await browser.waitUntil(async () => (await rowNames()).join() === "api-work,formation");
    expect(await pressedRows()).toEqual([]);
    await expect($("#formation-orchestrator")).not.toBeDisplayed();
    await expect($("#formation-flow")).not.toBeDisplayed();
    await mock("formation_children", []);
    const before = (await callsOf("formation_children")).length;
    await browser.pause(READ * 3);
    expect((await callsOf("formation_children")).length).toBe(before);
    expect(await callsOf("formation_orchestrator")).toHaveLength(2);
  });

  it("reads the list for its rows while the development screen is shown, and reads it no more once the screen is left", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), formation_list: listed(), ...timers({ formationFlow: READ, orcaClock: READ }) });
    await $("#nav-orca").click();
    // No formation is selected: the rows are drawn from the first read, and no children are read.
    await browser.waitUntil(async () => (await rowNames()).length === 3);
    expect(await callsOf("formation_children")).toEqual([]);
    await $(PROJECT).click();
    await $(ROW("formation")).click();
    await $("#nav-mail").click();
    const afterScreen = (await callsOf("formation_list")).length;
    await browser.pause(WAIT * 2);
    expect((await callsOf("formation_list")).length).toBe(afterScreen);
  });

  it("says that a read of the list failed on a card, and keeps the rows", async () => {
    await openList();
    await expect($(CARDS)).not.toExist();
    await mock("formation_list", rejects("一覧を読めません"));
    await waitForCard("一覧を読めません");
    expect(await count(CARDS)).toBe(1);
    expect((await rowNames()).length).toBe(3);
    // Another text of the same read rewrites the one card.
    await mock("formation_list", formationList(listed().formations, "Orca に届きません"));
    await waitForCard("Orca に届きません");
    expect(await count(CARDS)).toBe(1);
    await mock("formation_list", listed());
    await waitForCount(CARDS, 0);
  });

  it("shows the failed-read card of the list again after closing it and leaving and returning to the screen", async () => {
    await openList();
    await mock("formation_list", rejects("一覧を読めません"));
    await waitForCard("一覧を読めません");
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    await waitForCard("一覧を読めません");
    expect(await count(CARDS)).toBe(1);
  });

  it("has the divider of the Orca list for the formations too, at 19% of the screen at first", async () => {
    await openList();
    const share = () => browser.execute(() => document.getElementById("orca-list")!.getBoundingClientRect().width / document.getElementById("orca")!.getBoundingClientRect().width);
    const split = $("#orca-split");
    await expect(split).toHaveAttribute("role", "separator");
    await expect(split).toHaveAttribute("aria-valuemin", "15");
    await expect(split).toHaveAttribute("aria-valuemax", "50");
    await expect(split).toHaveAttribute("aria-valuenow", "19");
    expect(await share()).toBeCloseTo(0.19, 2);
    await browser.execute((id, k) => window.__e2e_once__(id) && document.getElementById("orca-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })), onceId(), "ArrowRight");
    await expect(split).toHaveAttribute("aria-valuenow", "21");
    expect(await share()).toBeCloseTo(0.21, 2);
  });
});

// A-37 (#823): the dialog that makes a formation.
describe("orchestration mode: the dialog that makes a formation", () => {
  const ENVIRONMENTS = () => formationEnvironments(["wonder-knowledge", "wonder-api", "tsunagiai"], { "dev-server": ["wonder-api"] });
  const dialog = () => $('.formation-new-pop:not(.formation-consent-pop)[role="dialog"]');
  const nameField = () => $('.formation-new-pop input[aria-label="名前"]');
  const filterField = () => $('.formation-new-pop input[aria-label="プロジェクトを絞り込む"]');
  const makeButton = () => $(".formation-new-actions .text-btn.primary");
  const repos = () => textsOf(".formation-new-repo");
  const checked = () => browser.execute(() => [...document.querySelectorAll<HTMLInputElement>(".formation-new-repo input")].map((b) => b.checked));
  // The page's own press: the driver's click takes the focus to the button after the handler, which a real press does not.
  const pressNew = () => browser.execute(() => document.getElementById("formation-new")!.click());
  async function ask(extra: Record<string, unknown> = {}) {
    await openList({ formation_environments: ENVIRONMENTS(), formation_consents: [formationConsent("dev-server")], ...extra });
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    await browser.waitUntil(async () => (await repos()).length > 0);
  }
  // Presses the box of the n-th repository among all the rows of the list (the headers are not rows), in the page.
  const pick = (index: number) => browser.execute((i) => document.querySelectorAll<HTMLInputElement>(".formation-new-repo input")[i].click(), index);

  it("opens under the plus with a field for the name, a field that narrows the projects, the environments with their repositories as unchecked boxes, and the two buttons", async () => {
    await ask();
    await expect(nameField()).toBeFocused();
    expect(await textsOf(".formation-new-field > span")).toEqual(["名前", "プロジェクト", "プロファイル"]);
    expect(await textsOf(".formation-new-env")).toEqual(["この Mac", "dev-server"]);
    expect(await repos()).toEqual(["wonder-knowledge", "wonder-api", "tsunagiai", "wonder-api"]);
    expect(await checked()).toEqual([false, false, false, false]);
    expect(await textsOf(".formation-new-actions button")).toEqual(["キャンセル", "作成"]);
    // The box is 16px square, and the row is at least 32px high with 10px between the box and the name (#886).
    const box = await browser.execute(() => {
      const row = document.querySelector<HTMLElement>(".formation-new-repo")!;
      const [b, name] = [row.querySelector("input")!.getBoundingClientRect(), row.querySelector("span")!.getBoundingClientRect()];
      return { width: b.width, height: b.height, row: row.getBoundingClientRect().height >= 32, gap: Math.round(name.left - b.right) };
    });
    expect(box).toEqual({ width: 16, height: 16, row: true, gap: 10 });
    // No placeholder and no line of help.
    expect(await count(".formation-new-pop [placeholder]")).toBe(0);
    expect(await count(".formation-new-pop p:not(.formation-new-env)")).toBe(0);
    const where = await browser.execute(() => {
      const [p, b] = [document.querySelector(".formation-new-pop")!.getBoundingClientRect(), document.getElementById("formation-new")!.getBoundingClientRect()];
      return { belowPlus: p.top >= b.bottom, inside: p.right <= innerWidth && p.left >= 0 && p.bottom <= innerHeight };
    });
    expect(where).toEqual({ belowPlus: true, inside: true });
    // The environments are read once, and nothing is made until it is asked.
    expect(await callsOf("formation_environments")).toHaveLength(1);
    expect(await callsOf("formation_create")).toEqual([]);
  });

  it("narrows the repositories by the text of the filter, and hides the environment that has none left", async () => {
    await ask();
    await filterField().setValue("TSUNA");
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".formation-new-repo")].filter((e) => !e.hidden).map((e) => e.textContent))).toEqual(["tsunagiai"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".formation-new-env")].filter((e) => !e.hidden).map((e) => e.textContent))).toEqual(["この Mac"]);
    await filterField().setValue("");
    expect(await browser.execute(() => document.querySelectorAll(".formation-new-repo:not([hidden])").length)).toBe(4);
  });

  it("scrolls the list to its top when the filter is typed in or emptied, so that the rows that match are seen from the first (#942)", async () => {
    const many = Array.from({ length: 40 }, (_, i) => `repo-${String(i).padStart(2, "0")}`);
    await ask({ formation_environments: formationEnvironments([...many, "tsunagiai"]) });
    const scrollTop = () => browser.execute(() => document.querySelector<HTMLElement>(".formation-new-list")!.scrollTop);
    const scrollDown = () =>
      browser.execute(() => {
        const l = document.querySelector<HTMLElement>(".formation-new-list")!;
        l.scrollTop = l.scrollHeight;
      });
    await scrollDown();
    expect(await scrollTop()).toBeGreaterThan(0);
    await filterField().setValue("tsuna");
    expect(await scrollTop()).toBe(0);
    // The row that matches is inside the box of the list.
    expect(
      await browser.execute(() => {
        const [l, r] = [document.querySelector(".formation-new-list")!.getBoundingClientRect(), document.querySelector<HTMLElement>(".formation-new-repo:not([hidden])")!.getBoundingClientRect()];
        return r.top >= l.top && r.bottom <= l.bottom;
      }),
    ).toBe(true);
    // Emptied, the list is at its top too.
    await filterField().setValue("");
    await scrollDown();
    expect(await scrollTop()).toBeGreaterThan(0);
    await filterField().setValue("repo-1");
    expect(await scrollTop()).toBe(0);
  });

  it("shows no heading for an environment with no repository, and none for one that could not be read", async () => {
    await ask({ formation_environments: formationEnvironments([], { "dev-server": ["wonder-api"], "empty-server": [] }, { "down-server": "届きません" }) });
    expect(await textsOf(".formation-new-env:not([hidden])")).toEqual(["dev-server"]);
    expect(await count(".formation-new-note")).toBe(0);
    expect(await repos()).toEqual(["wonder-api"]);
  });

  it("makes the formation with the name typed and the projects checked, in the order of the lists, and selects it so that its orchestrator starts", async () => {
    await ask();
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0, repos: ["wonder-knowledge", "wonder-api"] }));
    await mock("formation_list", formationList([...listed().formations, formationEntry("mail-api", { minutes: 0, repos: ["wonder-knowledge", "wonder-api"] })]));
    await browser.keys("mail-api");
    // Chosen out of order: the call keeps the order of the lists.
    await pick(3);
    await pick(0);
    await makeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "local", repo: "wonder-knowledge" }, { environment: "dev-server", repo: "wonder-api" }], profile: null }]);
    await expect(dialog()).not.toExist();
    await browser.waitUntil(async () => (await pressedRows()).join() === "mail-api");
    expect(await rowNames()).toContain("mail-api");
    expect(await headName()).toBe("mail-api");
    await waitForStarts(1, "mail-api");
    await browser.waitUntil(async () => (await callsOf("formation_children")).some((c) => (c as { name: string }).name === "mail-api"));
    await expect($(CARDS)).not.toExist();
    // The projects are of two environments: Rust refuses that mix with its own reason, so no consent is asked for it.
    expect(await callsOf("formation_consents")).toEqual([]);
    expect(await callsOf("formation_consent")).toEqual([]);
  });

  it("asks Rust for the consents when the projects are of one saved environment, and makes the formation with no dialog when that PC has the consent", async () => {
    await ask();
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0, environment: "dev-server", projects: [{ environment: "dev-server", repo: "wonder-api" }] }));
    const consent = await mock("formation_consent", formationConsent("dev-server"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "dev-server", repo: "wonder-api" }], profile: null }]);
    // Once for the dialog that makes the formation, and once when the new formation's orchestrator starts.
    expect(await callsOf("formation_consents")).toHaveLength(2);
    expect(await callsOf(consent)).toEqual([]);
    await expect($(".formation-consent-pop")).not.toExist();
  });

  it("makes it on Enter in the name field, with no project when none is checked", async () => {
    await ask();
    const create = await mock("formation_create", formationEntry("solo", { minutes: 0 }));
    await mock("formation_list", formationList([...listed().formations, formationEntry("solo", { minutes: 0 })]));
    await browser.keys("solo");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ name: "solo", projects: [], profile: null }]);
    // This Mac needs no consent: it is not asked.
    expect(await callsOf("formation_consents")).toEqual([]);
    await expect(dialog()).not.toExist();
    await browser.waitUntil(async () => (await pressedRows()).join() === "solo");
  });

  it("sends the name as typed, and sends nothing for an empty name", async () => {
    await ask();
    const create = await mock("formation_create", formationEntry("x", { minutes: 0 }));
    await makeButton().click();
    await browser.keys("Enter");
    await browser.pause(300);
    expect(await callsOf(create)).toEqual([]);
    await expect(dialog()).toBeDisplayed();
    await nameField().setValue(" Bad Name");
    await makeButton().click();
    expect((await waitForCalls(create))[0]).toMatchObject({ name: " Bad Name" });
  });

  it("shows the words of a failed creation on a card, and keeps the dialog with what was typed", async () => {
    await ask();
    await mock("formation_create", rejects("名前は、先頭が小文字の英数字で、小文字の英数字とハイフンだけの 40 文字までにしてください"));
    await browser.keys("Bad Name");
    await pick(1);
    await makeButton().click();
    await expect($(CARD)).toHaveText("名前は、先頭が小文字の英数字で、小文字の英数字とハイフンだけの 40 文字までにしてください");
    await expect(dialog()).toBeDisplayed();
    await expect(nameField()).toHaveValue("Bad Name");
    expect(await checked()).toEqual([false, true, false, false]);
    await expect(makeButton()).toBeEnabled();
    // The formation is not made, so none is selected in its place.
    expect(await pressedRows()).toEqual(["formation"]);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  it("keeps the card of a failed creation when the name is corrected and the formation is made", async () => {
    await ask();
    await mock("formation_create", rejects("名前は、先頭が小文字の英数字で、小文字の英数字とハイフンだけの 40 文字までにしてください"));
    await browser.keys("Bad Name");
    await pick(1);
    await makeButton().click();
    await expect($(CARDS)).toBeDisplayed();
    const create = await mock("formation_create", formationEntry("bad-name", { minutes: 0 }));
    await mock("formation_list", formationList([...listed().formations, formationEntry("bad-name", { minutes: 0 })]));
    await nameField().setValue("bad-name");
    await makeButton().click();
    await waitForCalls(create);
    await expect($(CARDS)).toBeDisplayed();
    await expect(dialog()).not.toExist();
    await browser.waitUntil(async () => (await pressedRows()).join() === "bad-name");
  });

  it("keeps the card of a failed creation when the dialog is cancelled and opened again", async () => {
    await ask();
    await mock("formation_create", rejects("名前は、先頭が小文字の英数字で、小文字の英数字とハイフンだけの 40 文字までにしてください"));
    await browser.keys("Bad Name");
    await makeButton().click();
    await expect($(CARDS)).toBeDisplayed();
    await $(".formation-new-actions .text-btn:not(.primary)").click();
    await expect(dialog()).not.toExist();
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    await expect($(CARDS)).toBeDisplayed();
  });

  it("keeps the card of a failed read of the environments when the dialog is opened again", async () => {
    await openList({ formation_environments: rejects("Orca に届きません") });
    await pressNew();
    await expect($(CARD)).toHaveText("Orca に届きません");
    await mock("formation_environments", ENVIRONMENTS());
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    await browser.waitUntil(async () => (await repos()).length > 0);
    await expect($(CARDS)).toBeDisplayed();
  });

  it("shows the refusal of projects of two environments on a card, and makes no formation", async () => {
    await ask();
    const reason = "フォーメーションは一つの PC に属します。環境「local」と環境「dev-server」にまたがるプロジェクトは入れられません（リーダーが動く PC は一つだけです）";
    const create = await mock("formation_create", rejects(reason));
    await browser.keys("mail-api");
    await pick(0);
    await pick(3);
    await makeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "local", repo: "wonder-knowledge" }, { environment: "dev-server", repo: "wonder-api" }], profile: null }]);
    await expect($(CARD)).toHaveText(reason);
    await expect(dialog()).toBeDisplayed();
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  // A-37 (#893): the project of a saved environment whose PC has no consent asks for it before the formation is made.
  const consentDialog = () => $('.formation-consent-pop[role="dialog"]');
  const agreeButton = () => $(".formation-consent-pop .text-btn.primary");
  const declineButton = () => $(".formation-consent-pop .text-btn:not(.primary)");

  it("asks for the consent of the PC before it makes a formation of its project, saying what is put there, and makes nothing yet", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    const consent = await mock("formation_consent", formationConsent("dev-server"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    // It takes the place of the dialog that makes a formation.
    await expect(dialog()).not.toExist();
    await expect($(".formation-consent-pop h3")).toHaveText("「dev-server」に tsunagiai-mcp を置きますか？");
    expect(await textsOf(".formation-consent-pop li")).toEqual([
      "「dev-server」のつなぎAIの設定フォルダに、GitHub Release から、このアプリと同じ版の tsunagiai-mcp を置きます",
      "tsunagiai-mcp は、その PC でサーバーとして待ち受けます（ポート 47823）",
      "最初に、その PC の画面でファイアウォールの「許可」を押してください",
      "同意は、設定の開発タブで PC ごとに取り消せます",
    ]);
    expect(await textsOf(".formation-consent-pop .text-btn")).toEqual(["やめる", "同意する"]);
    expect(await callsOf("formation_consents")).toHaveLength(1);
    expect(await callsOf(consent)).toEqual([]);
    expect(await callsOf(create)).toEqual([]);
  });

  it("puts the program on the PC when 「同意する」 is pressed, and then makes the formation that was asked for", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0, environment: "dev-server", projects: [{ environment: "dev-server", repo: "wonder-api" }] }));
    await mock("formation_list", formationList([...listed().formations, formationEntry("mail-api", { minutes: 0 })]));
    const consent = await mock("formation_consent", formationConsent("dev-server"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    // Once the program is on the PC, Rust lists the consent: the orchestrator of the new formation starts with no second dialog.
    await mock("formation_consents", [formationConsent("dev-server")]);
    await agreeButton().click();
    expect(await waitForCalls(consent)).toEqual([{ environment: "dev-server" }]);
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "dev-server", repo: "wonder-api" }], profile: null }]);
    await expect(consentDialog()).not.toExist();
    await browser.waitUntil(async () => (await pressedRows()).join() === "mail-api");
  });

  it("opens the dialog of the consent where the button that made it was, not at the corner of the window", async () => {
    await ask({ formation_consents: [] });
    await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    await browser.keys("mail-api");
    await pick(3);
    const button = await browser.execute(() => {
      const r = document.querySelector(".formation-new-actions .text-btn.primary")!.getBoundingClientRect();
      return { left: r.left, bottom: r.bottom };
    });
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    const at = await browser.execute(() => {
      const r = document.querySelector(".formation-consent-pop")!.getBoundingClientRect();
      return { left: r.left, top: r.top, inside: r.right <= innerWidth && r.bottom <= innerHeight };
    });
    expect(at.top).toBeGreaterThanOrEqual(button.bottom);
    expect(at.left).toBeGreaterThan(8);
    expect(at.inside).toBe(true);
  });

  it("goes on with the formation when the dialog is pressed away or closed with Escape while the program is being put on the PC", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0, environment: "dev-server", projects: [{ environment: "dev-server", repo: "wonder-api" }] }));
    const consent = await mock("formation_consent", holds);
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    await mock("formation_consents", [formationConsent("dev-server")]);
    await agreeButton().click();
    await waitForCalls(consent);
    await browser.keys("Escape");
    await expect(consentDialog()).not.toExist();
    // The owner agreed, and the program is on its way: the answer of the placement decides, not the closing of the dialog.
    await browser.pause(200);
    expect(await callsOf(create)).toEqual([]);
    await release(consent, formationConsent("dev-server"));
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "dev-server", repo: "wonder-api" }], profile: null }]);
  });

  it("makes nothing and puts nothing on the PC when 「やめる」 is pressed", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    const consent = await mock("formation_consent", formationConsent("dev-server"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await declineButton().click();
    await expect(consentDialog()).not.toExist();
    await expect(dialog()).not.toExist();
    await browser.pause(300);
    expect(await callsOf(create)).toEqual([]);
    expect(await callsOf(consent)).toEqual([]);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  it("counts Escape as a refusal too", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    await browser.keys("Escape");
    await expect(consentDialog()).not.toExist();
    await browser.pause(300);
    expect(await callsOf(create)).toEqual([]);
  });

  it("keeps both buttons off while the program is being put on the PC", async () => {
    await ask({ formation_consents: [] });
    await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    const consent = await mock("formation_consent", holds);
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await agreeButton().click();
    await waitForCalls(consent);
    await expect(agreeButton()).toBeDisabled();
    await expect(declineButton()).toBeDisabled();
    await agreeButton().click();
    await browser.pause(200);
    expect(await callsOf(consent)).toHaveLength(1);
    await release(consent, formationConsent("dev-server"));
    await expect(consentDialog()).not.toExist();
  });

  it("shows the words of a failed placement, makes nothing, and keeps the dialog so that the owner can agree again", async () => {
    await ask({ formation_consents: [] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    const reason = "サーバーを置けませんでした: この PC は macOS（Apple Silicon）ではありません";
    const consent = await mock("formation_consent", rejects(reason));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await agreeButton().click();
    await waitForCalls(consent);
    await expect($(CARD)).toHaveText(reason);
    await expect(consentDialog()).toBeDisplayed();
    await expect(agreeButton()).toBeEnabled();
    await expect(declineButton()).toBeEnabled();
    expect(await callsOf(create)).toEqual([]);
    await mock("formation_consent", formationConsent("dev-server"));
    await agreeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "dev-server", repo: "wonder-api" }], profile: null }]);
  });

  it("keeps the card of a failed placement when the owner agrees again", async () => {
    await ask({ formation_consents: [] });
    await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    await mock("formation_consent", rejects("サーバーを置けませんでした: この PC は macOS（Apple Silicon）ではありません"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await agreeButton().click();
    await expect($(CARDS)).toBeDisplayed();
    const consent = await mock("formation_consent", formationConsent("dev-server"));
    await agreeButton().click();
    await waitForCalls(consent);
    await expect($(CARDS)).toBeDisplayed();
  });

  it("keeps the card of a failed read of the consents when the formation is made again", async () => {
    await ask();
    await mock("formation_consents", rejects("同意を読めません"));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect($(CARD)).toHaveText("同意を読めません");
    await expect(dialog()).toBeDisplayed();
    await mock("formation_consents", []);
    await makeButton().click();
    await expect(consentDialog()).toBeDisplayed();
    await expect($(CARDS)).toBeDisplayed();
  });

  it("does not ask for a consent when the projects are of two environments, and leaves the refusal to Rust", async () => {
    await ask({ formation_consents: [] });
    const reason = "フォーメーションは一つの PC に属します。環境「local」と環境「dev-server」にまたがるプロジェクトは入れられません（リーダーが動く PC は一つだけです）";
    const create = await mock("formation_create", rejects(reason));
    await browser.keys("mail-api");
    await pick(0);
    await pick(3);
    await makeButton().click();
    await waitForCalls(create);
    await expect($(CARD)).toHaveText(reason);
    await expect(consentDialog()).not.toExist();
    expect(await callsOf("formation_consents")).toEqual([]);
  });

  it("shows the words of Rust when it refuses a project whose PC has no consent, and keeps the dialog as it was typed", async () => {
    await ask();
    const reason = "環境「dev-server」には、tsunagiai-mcp を置くことへの同意がありません。同意してから、フォーメーションを作ってください";
    await mock("formation_create", rejects(reason));
    await browser.keys("mail-api");
    await pick(3);
    await makeButton().click();
    await expect($(CARD)).toHaveText(reason);
    await expect(dialog()).toBeDisplayed();
    await expect(nameField()).toHaveValue("mail-api");
  });

  it("makes no more than one formation while a creation is on its way", async () => {
    await ask();
    const create = await mock("formation_create", holds);
    await browser.keys("one");
    await makeButton().click();
    await waitForCalls(create);
    await expect(makeButton()).toBeDisabled();
    await browser.keys("Enter");
    await browser.pause(200);
    expect(await callsOf(create)).toHaveLength(1);
    await release("formation_create", formationEntry("one", { minutes: 0 }));
    await expect(dialog()).not.toExist();
  });

  it("closes on 「キャンセル」, on Escape and on a press outside, and makes nothing", async () => {
    await ask();
    const create = await mock("formation_create", formationEntry("x", { minutes: 0 }));
    await $(".formation-new-actions .text-btn:not(.primary)").click();
    await expect(dialog()).not.toExist();
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    await browser.keys("Escape");
    await expect(dialog()).not.toExist();
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    // WebDriver's element click sends no pointerdown, which is what closes a popup: the page's own press elsewhere.
    await browser.execute(
      (once) => {
        if (!window.__e2e_once__(once)) return;
        document.getElementById("orca-header")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
      },
      onceId(),
    );
    await expect(dialog()).not.toExist();
    await browser.pause(200);
    expect(await callsOf(create)).toEqual([]);
    expect(await pressedRows()).toEqual(["formation"]);
  });

  it("shows nothing of an environment that could not be read, nor of the list of the saved ones that could not, and lets the repositories that were read be chosen", async () => {
    await ask({ formation_environments: formationEnvironments(["tsunagiai"], {}, { "dev-server": "Orca is not running" }, "Orca is not running") });
    expect(await textsOf(".formation-new-env")).toEqual(["この Mac"]);
    expect(await count(".formation-new-pop p:not(.formation-new-env)")).toBe(0);
    expect(await repos()).toEqual(["tsunagiai"]);
    await pick(0);
    expect(await checked()).toEqual([true]);
  });

  it("opens with an empty list when no repository could be read, and can still be made", async () => {
    await openList({ formation_environments: formationEnvironments([], {}, { "dev-server": "Orca is not running" }, "Orca is not running") });
    await pressNew();
    await expect(dialog()).toBeDisplayed();
    await expect(makeButton()).toBeEnabled();
    expect(await count(".formation-new-pop p:not([hidden])")).toBe(0);
    expect(await repos()).toEqual([]);
  });

  it("closes with the words of the failure when the environments cannot be read", async () => {
    await openList({ formation_environments: rejects("Orca に届きません") });
    await pressNew();
    await expect($(CARD)).toHaveText("Orca に届きません");
    await expect(dialog()).not.toExist();
  });

  it("keeps the new formation selected when a read of the list that began before it was made answers late", async () => {
    await ask();
    const list = await mock("formation_list", holds);
    await waitForCalls(list);
    // The next reads answer with the formation; only the one that is on its way does not know it.
    const full = formationList([...listed().formations, formationEntry("late", { minutes: 0 })]);
    await mock("formation_list", full);
    await mock("formation_create", formationEntry("late", { minutes: 0 }));
    await browser.keys("late");
    await makeButton().click();
    await browser.waitUntil(async () => (await pressedRows()).join() === "late");
    // The answer of the read that began before the formation was made is dropped, and the formation that was shown is not selected in its place.
    await release("formation_list", listed());
    await browser.pause(READ * 2);
    expect(await pressedRows()).toEqual(["late"]);
    expect(await headName()).toBe("late");
    await browser.waitUntil(async () => (await rowNames()).includes("late"));
    expect(await pressedRows()).toEqual(["late"]);
  });

  const profileOptions = () => browser.execute(() => [...document.querySelectorAll<HTMLOptionElement>('.formation-new-pop select[aria-label="プロファイル"] option')].map((o) => [o.textContent, o.value]));
  const profileValue = () => browser.execute(() => document.querySelector<HTMLSelectElement>('.formation-new-pop select[aria-label="プロファイル"]')!.value);
  const pickProfile = (value: string) => browser.execute((v) => { const s = document.querySelector<HTMLSelectElement>('.formation-new-pop select[aria-label="プロファイル"]')!; s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, value);

  it("has a select of the profiles under the projects: the default first and chosen, then the profiles of this Mac read when it opens", async () => {
    await ask({ formation_profiles: ["private", "studio"] });
    expect(await textsOf(".formation-new-field > span")).toEqual(["名前", "プロジェクト", "プロファイル"]);
    expect(await profileOptions()).toEqual([["既定（~/.claude）", ""], ["private", "private"], ["studio", "studio"]]);
    expect(await profileValue()).toBe("");
    expect(await callsOf("formation_profiles")).toEqual([{ environment: "local" }]);
    // Under the projects, above the buttons, in the form of the field beside it.
    expect(await browser.execute(() => {
      const [list, select, actions, name] = [".formation-new-list", 'select[aria-label="プロファイル"]', ".formation-new-actions", 'input[aria-label="名前"]'].map((s) => document.querySelector(`.formation-new-pop ${s}`)!.getBoundingClientRect());
      return { below: select.top >= list.bottom, above: select.bottom <= actions.top, height: select.height, sameWidth: select.width === name.width };
    })).toEqual({ below: true, above: true, height: 32, sameWidth: true });
    expect(await browser.execute(() => getComputedStyle(document.querySelector('.formation-new-pop select[aria-label="プロファイル"]')!).borderRadius)).toBe("16px");
    // No help text.
    expect(await count(".formation-new-pop p:not(.formation-new-env)")).toBe(0);
  });

  it("makes the formation with the profile chosen, and with null for the default", async () => {
    await ask({ formation_profiles: ["private", "studio"] });
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0, profile: "studio" }));
    await mock("formation_list", formationList([...listed().formations, formationEntry("mail-api", { minutes: 0, profile: "studio" })]));
    await browser.keys("mail-api");
    await pickProfile("studio");
    await makeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [], profile: "studio" }]);
    await expect(dialog()).not.toExist();
  });

  it("reads the profiles again for the environment of the first project that is checked, keeps the choice the new list has and takes back to the default one it lacks", async () => {
    await ask({ formation_profiles: ["private", "studio"] });
    await pickProfile("private");
    await mock("formation_profiles", ["private", "zeta"]);
    // The first box of the list that is checked decides: this Mac's stays the PC while it is checked, whatever else is.
    await pick(0);
    await pick(3);
    await browser.pause(200);
    expect(await callsOf("formation_profiles")).toEqual([]);
    // Let go of it, and dev-server's is the first.
    await pick(0);
    await browser.waitUntil(async () => (await callsOf("formation_profiles")).length === 1);
    expect(await callsOf("formation_profiles")).toEqual([{ environment: "dev-server" }]);
    expect(await profileOptions()).toEqual([["既定（~/.claude）", ""], ["private", "private"], ["zeta", "zeta"]]);
    expect(await profileValue()).toBe("private");
    // Nothing is checked: this Mac's again, and the list that lacks the choice takes it back to the default.
    await mock("formation_profiles", ["alpha"]);
    await pick(3);
    await browser.waitUntil(async () => (await callsOf("formation_profiles")).length === 1);
    expect(await callsOf("formation_profiles")).toEqual([{ environment: "local" }]);
    expect(await profileOptions()).toEqual([["既定（~/.claude）", ""], ["alpha", "alpha"]]);
    expect(await profileValue()).toBe("");
  });

  it("makes nothing while the profiles are read, and drops an answer that comes late for an environment that is no longer the one", async () => {
    await ask({ formation_profiles: ["private"] });
    await mock("formation_profiles", holds);
    await browser.keys("mail-api");
    await expect(makeButton()).toBeEnabled();
    await pick(3);
    await browser.waitUntil(async () => (await callsOf("formation_profiles")).length === 1);
    await expect(makeButton()).toBeDisabled();
    await pick(3);
    await browser.waitUntil(async () => (await callsOf("formation_profiles")).length === 2);
    // The answer for dev-server comes first and is dropped; the one for this Mac is the one that counts.
    await release("formation_profiles", ["stale"]);
    await browser.pause(200);
    expect(await profileOptions()).toEqual([["既定（~/.claude）", ""], ["private", "private"]]);
    await expect(makeButton()).toBeDisabled();
    await release("formation_profiles", ["fresh"]);
    await browser.waitUntil(async () => (await profileOptions()).length === 2 && (await profileOptions())[1][0] === "fresh");
    await expect(makeButton()).toBeEnabled();
  });

  it("falls back to the default alone and shows the failure when the profiles cannot be read, and the formation can still be made", async () => {
    await ask({ formation_profiles: ["private"] });
    await pickProfile("private");
    await mock("formation_profiles", rejects("プロファイルを読めません"));
    await pick(3);
    await expect($(CARD)).toHaveText("プロファイルを読めません");
    expect(await profileOptions()).toEqual([["既定（~/.claude）", ""]]);
    expect(await profileValue()).toBe("");
    await expect(dialog()).toBeDisplayed();
    const create = await mock("formation_create", formationEntry("mail-api", { minutes: 0 }));
    await browser.keys("mail-api");
    await expect(makeButton()).toBeEnabled();
    await makeButton().click();
    expect(await waitForCalls(create)).toEqual([{ name: "mail-api", projects: [{ environment: "dev-server", repo: "wonder-api" }], profile: null }]);
  });
});

describe("orchestration mode: delete a formation", () => {
  const confirm = () => $('.pop[role="alertdialog"]');
  const yes = () => $('.pop[role="alertdialog"] .text-btn.danger');
  // The page's own right button on the row of `name`.
  const rightPress = (name: string) =>
    browser.execute(
      (n, once) => {
        if (!window.__e2e_once__(once)) return;
        const r = document.querySelector(`#formation-list-feed [data-formation="${n}"]`)!.getBoundingClientRect();
        document.querySelector(`#formation-list-feed [data-formation="${n}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 40, clientY: r.top + r.height / 2 }));
      },
      name,
      onceId(),
    );
  const without = (name: string) => formationList(listed().formations.filter((f) => f.name !== name));
  const done = { deleted: true, kept: [], preserved: [] };
  // Two children that git keeps: `api-update` has a change and an untracked file, `web-update` a commit that no remote has.
  const kept = {
    deleted: false,
    kept: [
      { name: "api-update", answer: { closed: false, path: "/w/api-update", environment: "local", preservedBranch: null, reason: "worktree にコミットしていない変更か、追跡していないファイルがあります", changed: [" M src/a.rb"], untracked: ["?? tmp/x.log"], unpushed: [] } },
      { name: "web-update", answer: { closed: false, path: "/srv/web-update", environment: "dev-server", preservedBranch: null, reason: "どのリモートにも届いていないコミットがあります", changed: [], untracked: [], unpushed: ["abc1234 add a", "def5678 add b"] } },
    ],
  };
  async function ask(name: string) {
    await rightPress(name);
    await $('.menu button.danger[role="menuitem"]').click();
    await expect(confirm()).toBeDisplayed();
  }

  it("opens a menu with the projects of the formation and its profile above a line and 削除 under it on a right press of a row, and the profile and 削除 for a formation with no project", async () => {
    await openList();
    await rightPress("won-2485");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["wonder-knowledge", "wonder-api", "既定", "削除"]);
    // The projects and the profile are headings that cannot be pressed, in the monospace of the names; 削除 is the one with the danger color and the keys.
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('.menu button[role="menuitem"]')].map((b) => b.disabled))).toEqual([true, true, true, false]);
    expect(await count('.menu button[role="menuitem"] svg')).toBe(4);
    expect(await browser.execute(() => getComputedStyle(document.querySelector<HTMLElement>('.menu button[role="menuitem"]')!).fontFamily)).toContain("monospace");
    expect(await browser.execute(() => getComputedStyle(document.querySelector<HTMLElement>('.menu button[role="menuitem"]')!).opacity)).toBe("1");
    await expect($('.menu button[role="menuitem"]:last-child')).toHaveElementClass("danger");
    expect(await browser.execute(() => (document.activeElement as HTMLElement).textContent)).toBe("削除");
    // One line, between the profile and 削除.
    expect(await browser.execute(() => [...document.querySelector(".menu")!.children].map((e) => e.getAttribute("role") ?? e.tagName))).toEqual(["menuitem", "menuitem", "menuitem", "separator", "menuitem"]);
    // A press on a project calls nothing and keeps the menu.
    await browser.execute(() => document.querySelector<HTMLElement>('.menu button[role="menuitem"]')!.click());
    await expect($(".menu")).toBeDisplayed();
    expect(await callsOf("formation_delete")).toEqual([]);
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    await rightPress("formation");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["既定", "削除"]);
    await expect($('.menu button[role="menuitem"]:last-child')).toHaveElementClass("danger");
    expect(await count('.menu button[role="menuitem"] svg')).toBe(2);
    expect(await count(".menu [role=separator]")).toBe(1);
  });

  it("names the profile of the formation in the menu, as a heading with the mark of a person after the projects", async () => {
    await openList({ formation_list: formationList([formationEntry("formation"), formationEntry("won-2485", { minutes: 12, repos: ["wonder-api"], profile: "studio" })]) });
    await rightPress("won-2485");
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf('.menu button[role="menuitem"]')).toEqual(["wonder-api", "studio", "削除"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLButtonElement>('.menu button[role="menuitem"]')].map((b) => b.disabled))).toEqual([true, true, false]);
    expect(await count('.menu button[role="menuitem"] svg')).toBe(3);
    // A press on it calls nothing and keeps the menu.
    await browser.execute(() => document.querySelectorAll<HTMLElement>('.menu button[role="menuitem"]')[1].click());
    await expect($(".menu")).toBeDisplayed();
    expect(await callsOf("formation_delete")).toEqual([]);
  });

  it("deletes `formation` as any other, and selects nothing when it is the shown one", async () => {
    await openList(timers({ formationFlow: READ, orcaMirror: MIRROR }));
    await waitForStarts(1);
    await waitForCalls("orca_terminal_read", 1);
    const del = await mock("formation_delete", done);
    await mock("formation_list", without("formation"));
    await mock("formation_children", []);
    await ask("formation");
    await yes().click();
    expect(await waitForCalls(del)).toEqual([{ name: "formation", force: false, shown: [] }]);
    await browser.waitUntil(async () => (await rowNames()).join() === "won-2485,mail-summary");
    expect(await pressedRows()).toEqual([]);
    await expect($("#formation-orchestrator")).not.toBeDisplayed();
    await expect($("#formation-flow")).not.toBeDisplayed();
    expect(await starts()).toBe(1);
    // Rust closed the leader's terminal: the screen reads it no more.
    const reads = (await callsOf("orca_terminal_read")).length;
    await browser.pause(MIRROR * 4);
    expect((await callsOf("orca_terminal_read")).length).toBe(reads);
  });

  it("asks first, with the name, and calls nothing on キャンセル", async () => {
    await openList();
    const del = await mock("formation_delete", done);
    await ask("won-2485");
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("won-2485 を削除しますか？");
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect(confirm()).not.toExist();
    expect(await callsOf(del)).toEqual([]);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  it("deletes the formation by its name on 削除, and takes its row off the list", async () => {
    await openList();
    const del = await mock("formation_delete", done);
    await mock("formation_list", without("mail-summary"));
    await ask("mail-summary");
    await yes().click();
    expect(await waitForCalls(del)).toEqual([{ name: "mail-summary", force: false, shown: [] }]);
    await browser.waitUntil(async () => (await rowNames()).join() === "formation,won-2485");
    // The shown formation is another one: it stays shown, and its orchestrator is not started again.
    expect(await pressedRows()).toEqual(["formation"]);
    expect(await headName()).toBe("formation");
    expect(await starts()).toBe(1);
  });

  it("selects nothing and stops reading the deleted one's children when the shown one is deleted", async () => {
    await openList({ formation_list: listedFirst(), ...timers({ formationFlow: READ, orcaMirror: MIRROR }) });
    await row("won-2485").click();
    await waitForStarts(1, "won-2485");
    await waitForCalls("formation_children", 2);
    const del = await mock("formation_delete", done);
    await mock("formation_list", formationList(listedFirst().formations.filter((f) => f.name !== "won-2485")));
    await mock("formation_children", []);
    await ask("won-2485");
    await yes().click();
    await waitForCalls(del);
    await browser.waitUntil(async () => (await rowNames()).join() === "api-work,formation,mail-summary");
    expect(await pressedRows()).toEqual([]);
    await expect($("#formation-orchestrator")).not.toBeDisplayed();
    await expect($("#formation-flow")).not.toBeDisplayed();
    // The terminal of the deleted formation's orchestrator is dropped and read no more, and nothing is asked again.
    expect(await starts("won-2485")).toBe(1);
    // The read of the deleted formation's children stops, and no other formation is read in its place.
    const before = (await callsOf("formation_children")).length;
    const reads = (await callsOf("orca_terminal_read")).length;
    await browser.pause(READ * 3);
    expect((await callsOf("formation_children")).length).toBe(before);
    expect((await callsOf("orca_terminal_read")).length).toBe(reads);
  });

  it("says why a child was refused, and keeps the formation, its row and what is shown", async () => {
    await openList();
    await row("won-2485").click();
    await waitForStarts(1, "won-2485");
    const message = "子「api-update」を閉じられないので、フォーメーション「won-2485」を削除していません（閉じ終えた子は閉じたままです）。worktree にコミットしていない変更か、追跡していないファイルがあります。消さずに残しました。消してよいか、オーナーに確かめてください";
    await mock("formation_delete", rejects(message));
    await ask("won-2485");
    await yes().click();
    await waitForCard(message);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
    expect(await pressedRows()).toEqual(["won-2485"]);
    expect(await headName()).toBe("won-2485");
    // The card stays when another row is pressed, until its close button is pressed.
    await row("formation").click();
    expect(await count(CARDS)).toBe(1);
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
  });

  it("says why the children were kept and what is lost, keeps the formation, and calls nothing more on キャンセル", async () => {
    await openList();
    await row("won-2485").click();
    await waitForStarts(1, "won-2485");
    const del = await mock("formation_delete", kept);
    await ask("won-2485");
    await yes().click();
    expect(await waitForCalls(del)).toEqual([{ name: "won-2485", force: false, shown: [] }]);
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("won-2485 を削除できませんでした");
    expect(await textsOf(".pop-lost-child")).toEqual(["子「api-update」", "子「web-update」"]);
    await expect(confirm()).toHaveText(expect.stringContaining(kept.kept[0].answer.reason));
    await expect(confirm()).toHaveText(expect.stringContaining(kept.kept[1].answer.reason));
    // A kind that git did not list for a child has no head: the changed file and the untracked file of the first, the commits of the second.
    expect(await textsOf(".pop-lost-head")).toEqual(["変更のあるファイル", "追跡していないファイル", "どのリモートにもないコミット"]);
    expect(await rawTextsOf(".pop-lost li")).toEqual([" M src/a.rb", "?? tmp/x.log", "abc1234 add a", "def5678 add b"]);
    // Where each worktree is, which a force sends back.
    expect(await textsOf(".pop-lost-place")).toEqual(["この Mac: /w/api-update", "dev-server: /srv/web-update"]);
    await expect(yes()).toHaveText("強制削除");
    // Nothing was closed: the row stays, selected and shown, with no words of failure and no more calls.
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
    expect(await pressedRows()).toEqual(["won-2485"]);
    await expect(row("won-2485")).not.toHaveAttribute("aria-busy", "true");
    await expect($(CARDS)).not.toExist();
    await $('.pop[role="alertdialog"] .text-btn:not(.danger)').click();
    await expect(confirm()).not.toExist();
    expect(await callsOf(del)).toHaveLength(1);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  it("deletes it with force on 強制削除, and takes its row off the list", async () => {
    await openList();
    const del = await mock("formation_delete", kept);
    await ask("mail-summary");
    await yes().click();
    await waitForCalls(del);
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("mail-summary を削除できませんでした");
    await mock("formation_delete", done);
    await mock("formation_list", without("mail-summary"));
    await yes().click();
    expect(await waitForCalls(del)).toEqual([{ name: "mail-summary", force: true, shown: [{ name: "api-update", path: "/w/api-update" }, { name: "web-update", path: "/srv/web-update" }] }]);
    await browser.waitUntil(async () => (await rowNames()).join() === "formation,won-2485");
    await expect(confirm()).not.toExist();
    await expect($(CARDS)).not.toExist();
  });

  it("tells the branches that Orca kept when the formation is deleted, on a warning card", async () => {
    await openList();
    const del = await mock("formation_delete", { deleted: true, kept: [], preserved: ["api-update: me/a", "web-update: me/web-update"] });
    await mock("formation_list", without("mail-summary"));
    await ask("mail-summary");
    await yes().click();
    await waitForCalls(del);
    await browser.waitUntil(async () => (await rowNames()).join() === "formation,won-2485");
    await waitForCard("どのリモートにもないコミットがあるブランチは、ローカルに残しました: api-update: me/a、web-update: me/web-update");
    expect(await count(WARN_CARDS)).toBe(1);
  });

  it("does not show the kept-branches warning card again after closing it and leaving and returning to the screen", async () => {
    await openList();
    const del = await mock("formation_delete", { deleted: true, kept: [], preserved: ["api-update: me/a", "web-update: me/web-update"] });
    await mock("formation_list", without("mail-summary"));
    await ask("mail-summary");
    await yes().click();
    await waitForCalls(del);
    await browser.waitUntil(async () => (await rowNames()).join() === "formation,won-2485");
    await waitForCard("どのリモートにもないコミットがあるブランチは、ローカルに残しました: api-update: me/a、web-update: me/web-update");
    await $(`${CARDS} .error-card-close`).click();
    await waitForCount(CARDS, 0);
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    await browser.pause(READ * 2);
    expect(await count(CARDS)).toBe(0);
  });

  it("shows the words of a forced deletion that is refused, and keeps the formation", async () => {
    await openList();
    const del = await mock("formation_delete", kept);
    await ask("mail-summary");
    await yes().click();
    await waitForCalls(del);
    const message = "子「api-update」を閉じられないので、フォーメーション「mail-summary」を削除していません（何も閉じておらず、リーダーのプロセスも終えていません）。記録にある worktree が Orca の一覧になく、または repository 本体のフォルダです";
    await mock("formation_delete", rejects(message));
    await yes().click();
    await waitForCard(message);
    expect(await rowNames()).toEqual(["formation", "won-2485", "mail-summary"]);
  });

  it("deletes one formation once while the deletion is on its way, and marks its row busy", async () => {
    await openList();
    const del = await mock("formation_delete", holds);
    await ask("mail-summary");
    await yes().click();
    await waitForCalls(del);
    await expect(row("mail-summary")).toHaveAttribute("aria-busy", "true");
    await rightPress("mail-summary");
    await browser.pause(200);
    await expect($(".menu")).not.toExist();
    expect(await callsOf(del)).toHaveLength(1);
    await mock("formation_list", without("mail-summary"));
    await release("formation_delete", done);
    await browser.waitUntil(async () => (await rowNames()).join() === "formation,won-2485");
  });
});

describe("orchestration: the read of the list while no formation is selected", () => {
  it("reads the list and no children at the period of the Orca list's read, one call at a time", async () => {
    await boot({ inbox: inbox(), ...timers({ orcaClock: READ }) });
    await mock("formation_list", holds);
    await mock("formation_children", []);
    await $("#nav-orca").click();
    await waitForCalls("formation_list", 1);
    await browser.pause(READ * 3);
    expect((await callsOf("formation_list")).length).toBe(1);
    // Answer the next reads before the held one is released, so that the read that follows it is not held again; `mock` forgets the calls, and the next one is the first of the new answer.
    await mock("formation_list", listed());
    await release("formation_list", listed());
    await waitForCalls("formation_list", 1);
    await browser.waitUntil(async () => (await rowNames()).length === 3);
    expect(await callsOf("formation_children")).toEqual([]);
  });

  it("keeps the rows when a read of the list fails", async () => {
    await boot({ inbox: inbox(), formation_list: listed(), ...timers({ orcaClock: READ }) });
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await rowNames()).length === 3);
    await mock("formation_list", rejects("一覧を読めません"));
    await waitForCalls("formation_list", 1);
    expect((await rowNames()).length).toBe(3);
  });

  it("does not read again when the 開発 button is pressed on the development screen", async () => {
    await boot({ inbox: inbox(), formation_list: listed(), ...timers({ orcaClock: 5000 }) });
    await $("#nav-orca").click();
    await waitForCalls("formation_list", 1);
    const reads = (await callsOf("formation_list")).length;
    await $("#nav-orca").click();
    await browser.pause(300);
    expect((await callsOf("formation_list")).length).toBe(reads);
  });
});

describe("orchestration mode: the orchestrator of a formation of a saved environment", () => {
  const remote = (environment = "mac-studio") => formationList([formationEntry("formation"), formationEntry("studio-work", { minutes: 5, environment, projects: [{ environment, repo: "api" }] })]);
  const terminal = (environment = "mac-studio") => ({ environment, handle: "term_orch" });
  const orchestratorText = () => $(".formation-term .orca-term-box:not([hidden]) .xterm-rows").getText();
  const SHOWN = { ...timers({ formationFlow: READ, orcaMirror: MIRROR }), orca_terminal_read: ["$ claude", "> リーダーです"], formation_consents: [formationConsent("mac-studio")] };

  it("asks for the terminal of the formation and mirrors it in that environment, with no pseudo terminal", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "studio-work");
    expect(await waitForCalls("formation_orchestrator", 1)).toEqual([{ name: "studio-work", restart: false }]);
    expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_orch", environment: "mac-studio" });
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"), { timeoutMsg: "the terminal of the orchestrator never showed" });
    expect(await headName()).toBe("studio-work");
    await expect($(CARDS)).not.toExist();
    expect(await callsOf("claude_code_start")).toEqual([]);
  });

  it("types into the terminal of the orchestrator in that environment", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "studio-work");
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"));
    const input = await mock("orca_terminal_input", null);
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => JSON.stringify(c).includes('"handle":"term_orch"') && JSON.stringify(c).includes('"environment":"mac-studio"'))).toBe(true);
  });

  it("streams it when the Orca screen streams that environment, and reads nothing", async () => {
    const overview = orcaOverview([], [], { target: "Studio", environments: ["Studio"] });
    await openList({ formation_list: remote("Studio"), formation_leaders: { "studio-work": terminal("Studio") }, orca_overview: overview, formation_consents: [formationConsent("Studio")] }, null);
    await waitForCalls("orca_stream_open");
    await sendStream(streamList([], []));
    await row("studio-work").click();
    expect(await waitForCalls("orca_stream_terminal")).toMatchObject([{ handle: "term_orch" }]);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
  });

  it("keeps the leader's stream open when switching to a child tab and back, keeps the child terminal visible, and closes the leader's stream when leaving the formation (#1636)", async () => {
    const overview = orcaOverview([], [], { target: "Studio", environments: ["Studio"] });
    const children = [formationChild("api-update", "working")];
    await openList({ formation_list: remote("Studio"), formation_leaders: { "studio-work": terminal("Studio") }, formation_children: children, orca_terminal_read: ["$ claude", "> child ready"], orca_overview: overview, formation_consents: [formationConsent("Studio")] }, null);
    await waitForCalls("orca_stream_open");
    await sendStream(streamList([], []));
    await row("studio-work").click();
    await waitForCalls("orca_stream_terminal", 1);
    await sendTerm({ kind: "snapshot", data: "$ claude\r\n> leader ready", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await orchestratorText()).includes("leader ready"), { timeoutMsg: "the leader terminal never showed" });
    await browser.waitUntil(async () => (await cardNames()).includes("api-update"));
    await card("api-update").click();
    await expect($('.formation-tabs [data-child="api-update"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".formation-term")).toBeDisplayed();
    await browser.waitUntil(async () => (await screenText()).includes("child ready"), { timeoutMsg: "the child terminal never showed" });
    expect((await callsOf("orca_stream_terminal_close")).filter((c) => (c as { handle: string }).handle === "term_orch")).toEqual([]);
    await $("#formation-tab-leader-main").click();
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await browser.waitUntil(async () => (await orchestratorText()).includes("leader ready"), { timeoutMsg: "the leader terminal never returned" });
    expect((await callsOf("orca_stream_terminal")).filter((c) => (c as { handle: string }).handle === "term_orch")).toHaveLength(1);
    expect((await callsOf("orca_stream_terminal_close")).filter((c) => (c as { handle: string }).handle === "term_orch")).toEqual([]);
    await row("formation").click();
    await browser.waitUntil(async () => (await callsOf("orca_stream_terminal_close")).some((c) => (c as { handle: string }).handle === "term_orch"), { timeoutMsg: "the leader stream was not closed when switching formations" });
  });

  // #943: Claude Code ends, the terminal ends with it (the sentence replaces the login shell) and leaves the list of its Orca. The screen reads no more, keeps the last screen, and asks Rust for the leader again when the formation is shown next.
  it("stops reading a mirrored terminal that its Orca no longer lists, and asks for the leader again when the formation is pressed next", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "studio-work");
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"));
    const read = await mock("orca_terminal_read", rejects("宛先のターミナルは終了したか、見つかりません。一覧を読み直してください"));
    await waitForCalls(read, 1);
    await browser.pause(MIRROR * 4);
    expect(await callsOf(read)).toHaveLength(1);
    expect(await orchestratorText()).toContain("リーダーです");
    // Another formation is shown first; its leader is in this Mac's Orca.
    await row("formation").click();
    await waitForStarts(1);
    const asked = await mock("formation_orchestrator", { environment: "mac-studio", handle: "term_orch2" });
    const reads = await mock("orca_terminal_read", ["$ claude", "> 新しいリーダーです"]);
    await row("studio-work").click();
    expect(await waitForCalls(asked, 1)).toEqual([{ name: "studio-work", restart: false }]);
    await browser.waitUntil(async () => (await orchestratorText()).includes("新しいリーダーです"), { timeoutMsg: "the new terminal of the leader never showed" });
    expect((await callsOf(reads)).filter((c) => (c as { environment?: string }).environment === "mac-studio").every((c) => (c as { handle: string }).handle === "term_orch2")).toBe(true);
  });

  it("asks for the leader again when the stream of its terminal has ended, and not while it is still listed", async () => {
    const overview = orcaOverview([], [], { target: "Studio", environments: ["Studio"] });
    await openList({ formation_list: remote("Studio"), formation_leaders: { "studio-work": terminal("Studio") }, orca_overview: overview, formation_consents: [formationConsent("Studio")] }, null);
    await waitForCalls("orca_stream_open");
    await sendStream(streamList([], []));
    await row("studio-work").click();
    await waitForCalls("orca_stream_terminal");
    await sendTerm({ kind: "snapshot", data: "$ claude", cols: 80, rows: 24 });
    // A terminal that is still listed is shown again with nothing asked.
    await row("formation").click();
    await waitForStarts(1);
    await row("studio-work").click();
    await browser.pause(300);
    expect(await starts("studio-work")).toBe(1);
    await sendTerm({ kind: "ended", message: "このターミナルは一覧にありません" });
    const asked = await mock("formation_orchestrator", { environment: "Studio", handle: "term_orch2" });
    await row("formation").click();
    await row("studio-work").click();
    expect(await waitForCalls(asked, 1)).toEqual([{ name: "studio-work", restart: false }]);
    await browser.waitUntil(async () => (await callsOf("orca_stream_terminal")).some((c) => (c as { handle: string }).handle === "term_orch2"), { timeoutMsg: "the new terminal of the leader was never streamed" });
  });

  // The children of such a formation are in its PC's `children.json`, which Rust reads through Orca (#860): the screen asks by the name of the formation, as for this Mac's, and draws the answer, whose children are in that environment.
  it("reads the children of the formation of a saved environment by its name, draws them, and reads their terminals in that environment", async () => {
    const children = [formationChild("api-update", "working", { environment: "mac-studio" }), formationChild("docs-update", "planned", { environment: "mac-studio" })];
    await openList({ formation_list: remote(), formation_children: children, formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "studio-work");
    expect((await waitForCalls("formation_children", 1))[0]).toEqual({ name: "studio-work" });
    await browser.waitUntil(async () => (await cardNames()).length === 2, { timeoutMsg: "the children of the formation never showed" });
    expect(await cardNames()).toEqual(["api-update", "docs-update"]);
    expect(await cardStates()).toEqual(["作業中", "予定"]);
    await expect($("#formation-flow")).toBeDisplayed();
    // The terminal of a child is read when its tab is the selected one: the card of the child is pressed.
    await card("api-update").click();
    await browser.waitUntil(async () => (await callsOf("orca_terminal_read")).some((c) => (c as { handle: string }).handle === "term_api-update" && (c as { environment?: string }).environment === "mac-studio"), { timeoutMsg: "the terminal of the child was not read in its environment" });
    expect(await callsOf("formation_orchestrator")).toHaveLength(1);
    expect(await callsOf("claude_code_start")).toEqual([]);
  });

  it("asks for the leader of each formation once, this Mac's in this Mac's Orca and the saved environment's in that one", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "formation");
    await waitForStarts(1);
    expect(await callsOf("formation_orchestrator")).toEqual([{ name: "formation", restart: false }]);
    await browser.waitUntil(async () => (await callsOf("orca_terminal_read")).some((c) => (c as { handle: string }).handle === "term_leader_formation"));
    await row("studio-work").click();
    await waitForStarts(1, "studio-work");
    await browser.waitUntil(async () => (await callsOf("orca_terminal_read")).some((c) => (c as { handle: string; environment?: string }).handle === "term_orch" && (c as { environment?: string }).environment === "mac-studio"));
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"));
    // Back on this Mac's: its terminal is shown again, and neither is asked for again.
    await row("formation").click();
    await browser.waitUntil(async () => (await headName()) === "formation");
    await row("studio-work").click();
    await browser.pause(300);
    expect(await callsOf("formation_orchestrator")).toHaveLength(2);
    expect(await callsOf("claude_code_start")).toEqual([]);
  });

  it("says on a card why the terminal could not be made, and asks again when the formation is pressed again", async () => {
    const reason = "リーダーを起動できません（環境「mac-studio」）: Orca がターミナルの handle を答えませんでした";
    // This Mac's formation is shown first: its leader is there already when the failure is mocked.
    await openList({ formation_list: remote(), ...SHOWN }, "formation");
    await waitForStarts(1);
    await mock("formation_orchestrator", rejects(reason));
    await row("studio-work").click();
    await waitForCalls("formation_orchestrator", 1);
    await waitForCard(reason);
    await expect($(CARDS)).toHaveAttribute("role", "alert");
    expect(await count(WARN_CARDS)).toBe(0);
    expect((await callsOf("orca_terminal_read")).filter((c) => (c as { environment?: string }).environment === "mac-studio")).toEqual([]);
    await browser.pause(300);
    expect(await callsOf("formation_orchestrator")).toHaveLength(1);
    await mock("formation_orchestrator", terminal());
    await row("formation").click();
    await browser.waitUntil(async () => (await headName()) === "formation");
    // Another formation is shown: the card is gone, nothing is asked for it, and a new failure would make a new one.
    await waitForCount(CARDS, 0);
    await row("studio-work").click();
    expect(await waitForCalls("formation_orchestrator", 1)).toEqual([{ name: "studio-work", restart: false }]);
    await expect($(CARDS)).not.toExist();
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"));
  });

  // #893: a formation made before the owner's consent for its PC asks for it when it is opened.
  const remoteDialog = () => $('.formation-consent-pop[role="dialog"]');

  it("asks for the consent of the PC when a formation of it is opened with none, and starts nothing before the answer", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN, formation_consents: [] }, "studio-work");
    await expect(remoteDialog()).toBeDisplayed();
    await expect($(".formation-consent-pop h3")).toHaveText("「mac-studio」に tsunagiai-mcp を置きますか？");
    expect(await textsOf(".formation-consent-pop .text-btn")).toEqual(["やめる", "同意する"]);
    await browser.pause(300);
    expect(await callsOf("formation_orchestrator")).toEqual([]);
  });

  it("goes on with the terminal of the orchestrator once the owner agrees", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN, formation_consents: [] }, "studio-work");
    const consent = await mock("formation_consent", formationConsent("mac-studio"));
    await expect(remoteDialog()).toBeDisplayed();
    await $(".formation-consent-pop .text-btn.primary").click();
    expect(await waitForCalls(consent)).toEqual([{ environment: "mac-studio" }]);
    expect(await waitForCalls("formation_orchestrator", 1)).toEqual([{ name: "studio-work", restart: false }]);
    await expect(remoteDialog()).not.toExist();
    await browser.waitUntil(async () => (await orchestratorText()).includes("リーダーです"), { timeoutMsg: "the terminal of the orchestrator never showed" });
  });

  it("closes the dialog and does nothing when the owner declines, with no failure in the pane", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN, formation_consents: [] }, "studio-work");
    const consent = await mock("formation_consent", formationConsent("mac-studio"));
    await expect(remoteDialog()).toBeDisplayed();
    await $(".formation-consent-pop .text-btn:not(.primary)").click();
    await expect(remoteDialog()).not.toExist();
    await browser.pause(400);
    expect(await callsOf(consent)).toEqual([]);
    expect(await callsOf("formation_orchestrator")).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("asks nothing of a PC that has the consent, and nothing of a formation of this Mac", async () => {
    await openList({ formation_list: remote(), formation_leaders: { "studio-work": terminal() }, ...SHOWN }, "studio-work");
    await waitForCalls("formation_orchestrator", 1);
    expect(await callsOf("formation_consents")).toHaveLength(1);
    await expect(remoteDialog()).not.toExist();
    await row("formation").click();
    await waitForStarts(1);
    expect(await callsOf("formation_consents")).toHaveLength(1);
  });

});

// A-37: the launched children under the row of their formation in the list.
const CHILD = (name: string) => `#formation-list-feed .formation-child[data-child="${name}"]`;
const childRows = () => textsOf("#formation-list-feed .formation-child");
const withChildren = () =>
  formationList([
    formationEntry("formation"),
    formationEntry("won-2485", { minutes: 12, repos: ["wonder-api"], children: [listedChild("auth-api", "working", { repo: "wonder-api", branch: "child-auth" }), listedChild("add-tests", "waiting", { repo: "wonder-front", branch: "child-test" })], counts: { planned: 1, waiting: 1, working: 1, done: 0 } }),
    formationEntry("mail-summary", { minutes: 90, children: [listedChild("old-one", "done", { repo: "tsunagiai", branch: "old" })], counts: { planned: 0, waiting: 0, working: 0, done: 1 } }),
  ]);

describe("orchestration mode: the children under a formation in the list", () => {
  it("shows the number of launched teammates at the right of a formation's row, and none for a formation that has none", async () => {
    await openList({ formation_list: withChildren() }, null);
    expect(await textsOf(`${LINES} .formation-row-count`)).toEqual(["2", "1"]);
    expect(await browser.execute((s) => [...document.querySelectorAll(`${s} .formation-row-count`)].map((e) => e.getAttribute("aria-label")), LINES)).toEqual(["起動しているチームメイト 2 人", "起動しているチームメイト 1 人"]);
    expect(await count(`${LINE_OF("formation")} .formation-row-count`)).toBe(0);
    // The count is at the right end of the row, after the name.
    const place = await browser.execute((s) => {
      const line = document.querySelector(`${s}[data-formation="won-2485"]`)!.closest(".formation-line")!;
      const r = line.getBoundingClientRect();
      const n = line.querySelector(".formation-row-count")!.getBoundingClientRect();
      const name = line.querySelector(".formation-row-name")!.getBoundingClientRect();
      return { right: r.right - n.right < 16, beside: name.right <= n.left };
    }, ROWS);
    expect(place).toEqual({ right: true, beside: true });
  });

  it("draws a row for each launched child under its formation: the name, and under it the project and the branch of its worktree, with the icon of its state", async () => {
    await openList({ formation_list: withChildren() }, null);
    // The done child of the third formation still has its terminal: it is drawn as waiting, with no chip pressed.
    expect(await childRows()).toEqual(["auth-api" + "wonder-api ・ child-auth", "add-tests" + "wonder-front ・ child-test", "old-one" + "tsunagiai ・ old"]);
    expect(await textsOf(".formation-child .formation-child-name")).toEqual(["auth-api", "add-tests", "old-one"]);
    expect(await textsOf(".formation-child .formation-child-where")).toEqual(["wonder-api ・ child-auth", "wonder-front ・ child-test", "tsunagiai ・ old"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".formation-child .orca-ic")].map((e) => [e.dataset.status, e.getAttribute("aria-label")]))).toEqual([
      ["working", "作業中"],
      ["question", "承認待ち"],
      ["idle", "停止"],
    ]);
    // A child is under its formation's row, below it and indented from its name.
    const [parent, first, second] = [await rectOf(`${ROWS}[data-formation="won-2485"]`), await rectOf(CHILD("auth-api")), await rectOf(CHILD("add-tests"))];
    expect(first.top).toBeGreaterThanOrEqual(parent.bottom - 1);
    expect(second.top).toBeGreaterThanOrEqual(first.bottom - 1);
    expect(first.left).toBeGreaterThan(parent.left);
  });

  it("folds the children away and opens them again with the arrow of the formation's row, and gives a formation with no child no arrow", async () => {
    await openList({ formation_list: withChildren() }, null);
    const arrow = '#formation-list-feed .orca-arrow[data-arrow="won-2485"]';
    expect(await count("#formation-list-feed .orca-arrow")).toBe(2);
    await expect($(arrow)).toHaveAttribute("aria-expanded", "true");
    await $(arrow).click();
    await expect($(arrow)).toHaveAttribute("aria-expanded", "false");
    // Only the children of that formation are folded away: the waiting child of the third formation stays.
    expect(await childRows()).toEqual(["old-one" + "tsunagiai ・ old"]);
    // The count stays while the children are folded, and the press of the arrow selects nothing.
    expect(await textsOf(`${LINES} .formation-row-count`)).toEqual(["2", "1"]);
    expect(await pressedRows()).toEqual([]);
    await $(arrow).click();
    await expect($(arrow)).toHaveAttribute("aria-expanded", "true");
    expect(await childRows()).toHaveLength(3);
  });

  it("keeps a folded formation folded when the list is read again", async () => {
    await openList({ formation_list: withChildren() }, null);
    await $('#formation-list-feed .orca-arrow[data-arrow="won-2485"]').click();
    await mock("formation_list", formationList([formationEntry("formation"), formationEntry("won-2485", { children: [listedChild("auth-api", "working", { repo: "wonder-api", branch: "child-auth" })] })]));
    await browser.waitUntil(async () => (await textsOf(`${LINES} .formation-row-count`)).join() === "1");
    expect(await count(".formation-child")).toBe(0);
  });

  it("selects the formation and shows the child's tab when its row is pressed", async () => {
    await openList({ formation_list: withChildren(), formation_children: [formationChild("auth-api", "working"), formationChild("add-tests", "waiting")] }, null);
    await $(CHILD("add-tests")).click();
    expect(await pressedRows()).toEqual(["won-2485"]);
    await expect($("#formation")).toBeDisplayed();
    await expect($('.formation-tabs [data-child="add-tests"]')).toHaveAttribute("aria-selected", "true");
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "false");
    await expect($(".formation-term")).toBeDisplayed();
    // Another child of the same formation: no new formation, and its tab is shown at once.
    await $(CHILD("auth-api")).click();
    await expect($('.formation-tabs [data-child="auth-api"]')).toHaveAttribute("aria-selected", "true");
    await expect($('.formation-tabs [data-child="add-tests"]')).toHaveAttribute("aria-selected", "false");
    expect(await pressedRows()).toEqual(["won-2485"]);
  });

  it("shows the child's tab of another formation than the shown one, after its children are read", async () => {
    await openList({ formation_list: withChildren(), formation_children: [formationChild("old-one", "working")] });
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await $(CHILD("old-one")).click();
    expect(await pressedRows()).toEqual(["mail-summary"]);
    await expect($('.formation-tabs [data-child="old-one"]')).toHaveAttribute("aria-selected", "true");
  });

  it("selects the formation and leaves the leader's tab for a child that has no terminal", async () => {
    await openList({ formation_list: withChildren(), formation_children: [formationChild("old-one", "done", { handle: null })] }, null);
    await $(CHILD("old-one")).click();
    expect(await pressedRows()).toEqual(["mail-summary"]);
    await showDoneCards();
    await browser.waitUntil(async () => (await cardNames()).length === 1);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("lists the children of a formation of a saved environment as it lists those of this Mac", async () => {
    const saved = formationList([formationEntry("remote-work", { environment: "dev-server", repos: [], children: [listedChild("r-child", "working", { repo: "wonder-api", branch: "r-branch", environment: "dev-server", path: "/srv/work/r-child" })] })]);
    await openList({ formation_list: saved, formation_orchestrator: { environment: "dev-server", handle: "term_orch" }, formation_consents: [formationConsent("dev-server")], formation_children: [formationChild("r-child", "working", { environment: "dev-server" })] }, null);
    expect(await childRows()).toEqual(["r-child" + "wonder-api ・ r-branch"]);
    expect(await textsOf(`${LINES} .formation-row-count`)).toEqual(["1"]);
    await $(CHILD("r-child")).click();
    expect(await pressedRows()).toEqual(["remote-work"]);
    await expect($('.formation-tabs [data-child="r-child"]')).toHaveAttribute("aria-selected", "true");
  });
});

describe("orchestration mode: the done children of a formation in the list", () => {
  const counts = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>("#formation-list-feed .formation-done-count")].map((e) => [e.dataset.doneFor, e.textContent, e.tagName]));
  // Two working or waiting children, a done child that still has its terminal (waiting for the next instruction) and two done children that were stopped (no terminal).
  const mixedList = () =>
    formationList([
      formationEntry("formation"),
      formationEntry("won-2485", {
        children: [listedChild("auth-api", "working"), listedChild("add-tests", "done"), listedChild("old-one", "waiting"), listedChild("last-one", "done", { terminal: false }), listedChild("stopped-one", "done", { terminal: false })],
        counts: { planned: 0, waiting: 1, working: 1, done: 3 },
      }),
    ]);

  it("leaves a stopped child out, draws a done child that has its terminal as 停止, and counts every done child in 完了 N", async () => {
    await openList({ formation_list: mixedList() }, null);
    // The standby child goes under the working and the waiting ones, though it comes second in the record (A-37).
    expect(await childRows()).toEqual(["auth-api" + "example-api ・ formation/auth-api", "old-one" + "example-api ・ formation/old-one", "add-tests" + "example-api ・ formation/add-tests"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".formation-child")].map((e) => [e.dataset.child, e.dataset.state, e.querySelector<HTMLElement>(".orca-ic")!.dataset.status, e.querySelector(".orca-ic")!.getAttribute("aria-label")]))).toEqual([
      ["auth-api", "working", "working", "作業中"],
      ["old-one", "waiting", "question", "承認待ち"],
      ["add-tests", "standby", "idle", "停止"],
    ]);
    expect(await counts()).toEqual([["won-2485", "完了 3", "SPAN"]]);
    // The number counts every launched child, the stopped ones too.
    expect(await textsOf(`${LINES} .formation-row-count`)).toEqual(["5"]);
  });

  it("keeps a child that reported under the working ones and opens its tab, until the leader stops it as the clean-up, when its row goes and 完了 N still counts it", async () => {
    // The record lists add-tests first, so the order of the rows shows the standby child going down.
    const flow = (add: Partial<FormationListChild> & { state: "working" | "waiting" | "done" }) =>
      formationList([formationEntry("formation"), formationEntry("won-2485", { children: [listedChild("add-tests", add.state, add), listedChild("auth-api", "working")] })]);
    const states = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".formation-child")].map((e) => [e.dataset.child, e.dataset.state, e.querySelector(".orca-ic")!.getAttribute("aria-label")]));
    await openList({ formation_list: flow({ state: "working" }), formation_children: [formationChild("add-tests", "working"), formationChild("auth-api", "working")] }, null);
    expect(await states()).toEqual([["add-tests", "working", "作業中"], ["auth-api", "working", "作業中"]]);
    expect(await counts()).toEqual([]);
    // It waits for an approval: still above the standby ones, in the order of the record.
    await mock("formation_list", flow({ state: "waiting" }));
    await browser.waitUntil(async () => (await states())[0]?.[1] === "waiting");
    expect(await states()).toEqual([["add-tests", "waiting", "承認待ち"], ["auth-api", "working", "作業中"]]);
    // It reported and stays (the leader does not stop it): 停止, under the working child.
    await mock("formation_children", [formationChild("add-tests", "done"), formationChild("auth-api", "working")]);
    await mock("formation_list", flow({ state: "done" }));
    await browser.waitUntil(async () => (await states())[1]?.[1] === "standby");
    expect(await states()).toEqual([["auth-api", "working", "作業中"], ["add-tests", "standby", "停止"]]);
    expect(await counts()).toEqual([["won-2485", "完了 1", "SPAN"]]);
    expect((await rectOf(CHILD("add-tests"))).top).toBeGreaterThanOrEqual((await rectOf(CHILD("auth-api"))).bottom - 1);
    // Pressing its row opens its tab, for a consultation.
    await $(CHILD("add-tests")).click();
    expect(await pressedRows()).toEqual(["won-2485"]);
    await expect($('.formation-tabs [data-child="add-tests"]')).toHaveAttribute("aria-selected", "true");
    // The clean-up: its terminal is stopped. The row is gone, and 完了 N still counts it.
    await mock("formation_list", flow({ state: "done", terminal: false }));
    await browser.waitUntil(async () => (await childRows()).length === 1);
    expect(await states()).toEqual([["auth-api", "working", "作業中"]]);
    expect(await counts()).toEqual([["won-2485", "完了 1", "SPAN"]]);
  });

  it("draws the mark of 停止 as a gray ring that a working child's ring and a done child's dot are told from", async () => {
    await openList({ formation_list: mixedList() }, null);
    const mark = (name: string) => browser.execute((n) => {
      const e = document.querySelector(`.formation-child[data-child="${n}"] .orca-mark`)!;
      const st = getComputedStyle(e);
      return { background: st.backgroundColor, border: st.borderTopWidth, animation: st.animationName };
    }, name);
    const standby = await mark("add-tests");
    expect(standby.border).toBe("2px");
    expect(standby.animation).toBe("none");
    expect(standby.background).toBe("rgba(0, 0, 0, 0)");
    expect(await mark("auth-api")).toMatchObject({ animation: "spin" });
  });

  it("puts the count 完了 N before the number, outside the button, and has none for a formation that has no done child", async () => {
    await openList({ formation_list: withChildren() }, null);
    expect(await counts()).toEqual([["mail-summary", "完了 1", "SPAN"]]);
    const place = await browser.execute(() => {
      const line = document.querySelector('#formation-list-feed .formation-row[data-formation="mail-summary"]')!.closest(".formation-line")!;
      const [row, chip, n] = [line.querySelector(".formation-row")!, line.querySelector(".formation-done-count")!, line.querySelector(".formation-row-count")!];
      return { before: chip.getBoundingClientRect().right <= n.getBoundingClientRect().left, beside: row.getBoundingClientRect().right <= chip.getBoundingClientRect().left, outside: !row.contains(chip), pressable: chip.closest("button") !== null };
    });
    expect(place).toEqual({ before: true, beside: true, outside: true, pressable: false });
  });

  it("selects nothing and shows nothing more with a press on the count, and draws no arrow for a formation whose children are all stopped", async () => {
    await openList({ formation_list: mixedList() }, null);
    await $(`${LINE_OF("won-2485")} .formation-done-count`).click();
    expect(await pressedRows()).toEqual([]);
    expect(await childRows()).toHaveLength(3);
    await mock("formation_list", formationList([formationEntry("formation"), formationEntry("won-2485", { children: [listedChild("last-one", "done", { terminal: false })] })]));
    await browser.waitUntil(async () => (await childRows()).length === 0);
    expect(await count("#formation-list-feed .orca-arrow")).toBe(0);
    expect(await counts()).toEqual([["won-2485", "完了 1", "SPAN"]]);
    expect(await textsOf(`${LINES} .formation-row-count`)).toEqual(["1"]);
  });

  it("keeps the count and the number in the line when the name is long, and cuts the name with an ellipsis", async () => {
    const long = "a-very-long-formation-name-that-does-not-fit-in-the-list-pane-at-all";
    await openList({ formation_list: formationList([formationEntry(long, { children: [listedChild("auth-api", "working"), listedChild("add-tests", "done")] })]) }, null);
    const fit = await browser.execute(() => {
      const line = document.querySelector("#formation-list-feed .formation-line")!.getBoundingClientRect();
      const name = document.querySelector<HTMLElement>("#formation-list-feed .formation-row-name")!;
      const [chip, n] = [".formation-done-count", ".formation-row-count"].map((s) => document.querySelector(s)!.getBoundingClientRect());
      return { cut: name.scrollWidth > name.clientWidth, ellipsis: getComputedStyle(name).textOverflow, inside: chip.right <= n.left && n.right <= line.right, nameBeforeChip: name.getBoundingClientRect().right <= chip.left };
    });
    expect(fit).toEqual({ cut: true, ellipsis: "ellipsis", inside: true, nameBeforeChip: true });
  });
});

// A-8, A-16, A-37 (#947, #1134, #1315): the worktrees of a launched child have no row under their project and its sessions are none of a worktree's, the project's row has the mark of a formation and the number of the worktrees of the children, and the child's worktree is not offered where a session starts.
describe("orchestration mode: the children's worktrees in the projects", () => {
  const CHILD_PATH = "/work/child-a";
  const MAIN_PATH = "/work/api";
  const OTHER_PATH = "/work/api-other";
  // The project `api`: its own session, a session and a plain terminal in the worktree of a child, and its worktrees (its own folder, the child's, and one that the owner made, which is no child's).
  const ownRow = (extra: Record<string, unknown> = {}) => orcaRow("api", "main", "Own session", { path: MAIN_PATH, handle: "term_own", paneKey: "tab_own:leaf_1", ...extra });
  const childRow = (extra: Record<string, unknown> = {}) => orcaRow("api", "child-a", "Child session", { path: CHILD_PATH, handle: "term_child", paneKey: "tab_child:leaf_1", ...extra });
  const childTerminal = () => orcaTerminal("api", "zsh", { path: CHILD_PATH, handle: "term_child_sh", branch: "child-a" });
  const trees = () => [orcaWorktree("api", "main"), orcaWorktree("api", "child-a", { path: CHILD_PATH }), orcaWorktree("api", "other", { path: OTHER_PATH })];
  const overview = (rows = [ownRow(), childRow()], worktrees = trees()) => orcaOverview(rows, worktrees, { terminals: [childTerminal()] });
  const withChild = () => formationList([formationEntry("formation", { children: [listedChild("child-a", "working", { repo: "api", branch: "child-a", path: CHILD_PATH })], counts: { planned: 0, waiting: 0, working: 1, done: 0 } })]);
  // The rows of the worktrees under the projects: the git branch of each (A-8).
  const worktreeNames = () => textsOf("#orca-feed .orca-worktree .orca-worktree-branch");
  // The marks of the formations on the rows of the projects, by their `aria-label`: the number of the children's worktrees is in the mark, and the row draws no text of the formation's name.
  const formationMarks = () => browser.execute(() => [...document.querySelectorAll("#orca-feed .orca-project .orca-project-formation")].map((e) => e.getAttribute("aria-label")));
  // The project row has no count of its sessions (#1033). The number of the mark is another thing.
  const numberCount = () => count(`${PROJECT} .orca-n`);

  // `ready`: the pill of the count is the sign that the list was read, and a formation with no child has none, so a spec of such a list names its own sign.
  async function openScreen(extra: Record<string, unknown> = {}, ready = async () => (await count(".formation-row-count")) === 1) {
    await boot({ inbox: inbox(), orca_overview: overview(), formation_list: withChild(), ...timers({ orcaClock: READ }), ...extra });
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await expect($(`${ROWS}[data-formation="formation"]`)).toBeDisplayed();
    await browser.waitUntil(ready);
  }
  // The page's own press of the plus of the work pane (the driver's click takes the focus to the button after the handler).
  async function pressPlus() {
    await $(PROJECT).click();
    await expect($(PROJECT)).toHaveAttribute("aria-pressed", "true");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector<HTMLElement>(".orca-plus")!.click(), onceId());
    await expect($('.menu[role="menu"]')).toBeDisplayed();
  }

  it("draws no row for the worktree of a child, and draws the mark of the formation and the number of the child worktrees at the right of the project row", async () => {
    await openScreen({}, async () => (await formationMarks()).length === 1);
    expect(await worktreeNames()).toEqual(["main", "other"]);
    expect(await formationMarks()).toEqual(["フォーメーション 1"]);
    expect(await numberCount()).toBe(0);
    expect(await count(`#orca-feed .orca-worktree[data-worktree="${CHILD_PATH}"]`)).toBe(0);
    expect(await count("#orca-feed .orca-session, #orca-feed .orca-session-formation")).toBe(0);
    // The same drawing as the heading of the list, and a number as text.
    expect(await browser.execute(() => document.querySelector("#orca-feed .orca-project-formation svg")!.innerHTML === document.querySelector("#orca-formations .orca-list-head svg")!.innerHTML)).toBe(true);
    expect(await textsOf(`${PROJECT} .orca-project-formation`)).toEqual(["1"]);
  });

  it("puts the mark at the right end of the project row after its name, and gives the number of the formations to the aria-label and tooltip and to no text of the row", async () => {
    await openScreen({}, async () => (await formationMarks()).length === 1);
    const row = await browser.execute(() => {
      const project = document.querySelector<HTMLElement>("#orca-feed .orca-project")!;
      const mark = project.querySelector<HTMLElement>(".orca-project-formation")!;
      const [p, n, m] = [project, project.querySelector(".orca-project-name")!, mark].map((e) => e.getBoundingClientRect());
      return { after: n.right <= m.left, end: p.right - m.right < 16, role: mark.getAttribute("role"), label: mark.getAttribute("aria-label"), tooltip: mark.title, text: project.textContent };
    });
    expect(row).toMatchObject({ after: true, end: true, role: "img", label: "フォーメーション 1", tooltip: "フォーメーション 1", text: "api1" });
  });

  it("counts the worktrees of the children of the project, and the worktree of a stopped child too, and draws no row for any of them", async () => {
    const worktrees = [...trees(), orcaWorktree("api", "child-b", { path: "/work/child-b" })];
    const children = [listedChild("child-a", "done", { repo: "api", branch: "child-a", path: CHILD_PATH, terminal: false }), listedChild("child-b", "working", { repo: "api", branch: "child-b", path: "/work/child-b" })];
    await openScreen({ orca_overview: orcaOverview([ownRow()], worktrees), formation_list: formationList([formationEntry("formation", { children, counts: { planned: 0, waiting: 0, working: 1, done: 1 } })]) }, async () => (await formationMarks()).length === 1);
    expect(await formationMarks()).toEqual(["フォーメーション 2"]);
    expect(await textsOf(`${PROJECT} .orca-project-formation`)).toEqual(["2"]);
    expect(await worktreeNames()).toEqual(["main", "other"]);
  });

  it("draws no mark for the path of a child on another PC", async () => {
    await openScreen({}, async () => (await formationMarks()).length === 1);
    await mock("formation_list", formationList([formationEntry("formation", { children: [listedChild("d", "working", { repo: "api", path: CHILD_PATH, environment: "dev-server" })] })]));
    await browser.waitUntil(async () => (await formationMarks()).length === 0, { timeout: 15_000 });
  });

  it("keeps the row of a project with nothing but a child's sessions among the running projects, above the link of the ones that are not running", async () => {
    await openScreen({ orca_overview: overview([childRow({ group: "done" })], [...trees(), orcaWorktree("web", "main")]) }, async () => (await count(".orca-stopped-toggle")) === 1);
    // The row stays, with its mark and no session under it.
    expect(await formationMarks()).toEqual(["フォーメーション 1"]);
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-list .orca-project, #orca-list .orca-stopped-toggle")].map((e) => e.dataset.key))).toEqual(["proj_api", "stopped-toggle"]);
    expect(await textsOf("#orca-list .orca-stopped-toggle")).toEqual(["起動していない 1 件"]);
  });

  it("puts a project that works with nothing but a child's sessions last among the running projects, above the link of the ones that are not running, and keeps a project with an own working session where it was", async () => {
    // `api` works with the child's session alone and enters the working group first (the read lists it first); `web` works with its own session; `docs` has a session that is done; `blank` has none.
    const rows = [childRow(), orcaRow("web", "main", "Web session"), orcaRow("docs", "main", "Docs session", { group: "done" })];
    const worktrees = [...trees(), orcaWorktree("web", "main"), orcaWorktree("docs", "main"), orcaWorktree("blank", "main")];
    const keys = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-list .orca-project, #orca-list .orca-stopped-toggle")].map((e) => e.dataset.key));
    await openScreen({ orca_overview: orcaOverview(rows, worktrees) }, async () => (await formationMarks()).length === 1);
    expect(await keys()).toEqual(["proj_web", "proj_docs", "proj_api", "stopped-toggle"]);
    expect(await textsOf("#orca-list .orca-stopped-toggle")).toEqual(["起動していない 1 件"]);
    // The project stays a running one: it is not under the link, and it has its mark.
    expect(await formationMarks()).toEqual(["フォーメーション 1"]);
    // An own session of the project that works too puts it back among the working projects, where the read listed it.
    await mock("orca_overview", orcaOverview([childRow(), ownRow(), ...rows.slice(1)], worktrees));
    await browser.waitUntil(async () => (await keys())[0] === "proj_api", { timeout: 15_000 });
    expect(await keys()).toEqual(["proj_api", "proj_web", "proj_docs", "stopped-toggle"]);
    // An own session that asks a question has not stopped either: the project stays where the read listed it.
    await mock("orca_overview", orcaOverview([childRow(), ...rows.slice(1)], worktrees));
    await browser.waitUntil(async () => (await keys())[0] === "proj_web", { timeout: 15_000 });
    await mock("orca_overview", orcaOverview([childRow(), ownRow({ group: "waiting" }), ...rows.slice(1)], worktrees));
    await browser.waitUntil(async () => (await keys())[0] === "proj_api", { timeout: 15_000 });
    expect(await keys()).toEqual(["proj_api", "proj_web", "proj_docs", "stopped-toggle"]);
  });

  it("draws every worktree of the project when no child of the record is in its worktrees", async () => {
    await openScreen({ formation_list: formationList([formationEntry("formation")]) }, async () => (await worktreeNames()).length === 3);
    expect(await worktreeNames()).toEqual(["main", "child-a", "other"]);
    expect(await formationMarks()).toEqual([]);
    // A child whose worktree is not the path of any row leaves every session as it is, and so does the same path on another PC.
    await mock("formation_list", formationList([formationEntry("formation", { children: [listedChild("c", "working", { path: "/work/elsewhere" }), listedChild("d", "working", { path: CHILD_PATH, environment: "dev-server" })] })]));
    await browser.waitUntil(async () => (await count(".formation-row-count")) === 1);
    expect(await worktreeNames()).toEqual(["main", "child-a", "other"]);
    expect(await formationMarks()).toEqual([]);
  });

  it("takes the mark off the project and draws the worktree again when the child leaves the record", async () => {
    await openScreen({}, async () => (await formationMarks()).length === 1);
    expect(await worktreeNames()).toEqual(["main", "other"]);
    await mock("formation_list", formationList([formationEntry("formation")]));
    await browser.waitUntil(async () => (await formationMarks()).length === 0, { timeout: 15_000 });
    expect(await worktreeNames()).toEqual(["main", "child-a", "other"]);
  });

  it("keeps the folder of a child that works in a folder that was there, and the owner's session in it, and takes no session of the child's for it", async () => {
    // The child works in the project's own folder (`created` false): its Claude row and its terminal leave the project, and the owner's session in the same folder stays. The folder is counted as the worktree of a child.
    const inFolder = (name: string, handle: string, paneKey: string) => listedChild(name, "working", { repo: "api", branch: "main", path: MAIN_PATH, created: false, handle, paneKey });
    const kept = formationList([formationEntry("formation", { children: [inFolder("child-a", "term_child", "tab_child:leaf_1"), inFolder("codex-a", "term_codex", "tab_codex:leaf_1")], counts: { planned: 0, waiting: 0, working: 2, done: 0 } })]);
    const inOwnFolder = orcaOverview([childRow({ path: MAIN_PATH, branch: "main" }), ownRow()], [orcaWorktree("api", "main"), orcaWorktree("api", "other", { path: OTHER_PATH })], { terminals: [orcaTerminal("api", "zsh", { path: MAIN_PATH, handle: "term_own_sh" }), orcaTerminal("api", "codex", { path: MAIN_PATH, handle: "term_codex" })] });
    await openScreen({ orca_overview: inOwnFolder, formation_list: kept });
    await browser.waitUntil(async () => (await formationMarks()).length === 1);
    expect(await formationMarks()).toEqual(["フォーメーション 1"]);
    // The folder has its row, and pressing it takes the owner's session, though the child's is the newer row of the list.
    expect(await worktreeNames()).toEqual(["main", "other"]);
    await $(`#orca-feed .orca-worktree[data-worktree="${MAIN_PATH}"]`).click();
    await expect($('.orca-tabs [role="tab"][aria-selected="true"]')).toHaveText(expect.stringContaining("Own session"));
    // The work pane has the owner's tabs only, and the folder stays among the worktrees of the plus.
    await mock("orca_start", { paneKey: null, handle: null });
    await pressPlus();
    await expect($('[data-tab="claude:tab_own:leaf_1"]')).toExist();
    expect(await count('[data-tab="claude:tab_child:leaf_1"], [data-tab="orca:term_codex"]')).toBe(0);
    await pickItem("Claude を起動");
    await expect($(".orca-dest-pop")).toBeDisplayed();
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-dest-pop button[data-path]")].map((b) => b.dataset.path))).toEqual([MAIN_PATH, OTHER_PATH]);
  });

  it("gives the folder of the owner the AI icon of the owner's session, and a project with nothing but a child's sessions no AI icon", async () => {
    // Its own session is done and the child's works: the folder shows the owner's session only.
    await openScreen({ orca_overview: overview([ownRow({ group: "done" }), childRow()]) }, async () => (await formationMarks()).length === 1);
    expect(await worktreeNames()).toEqual(["main", "other"]);
    expect(await count(`#orca-feed .orca-worktree[data-worktree="${MAIN_PATH}"] .orca-worktree-agent`)).toBe(1);
    await openScreen({ orca_overview: overview([childRow()], trees()) }, async () => (await formationMarks()).length === 1);
    expect(await count("#orca-feed .orca-worktree-agent")).toBe(0);
    expect(await numberCount()).toBe(0);
  });

  it("still counts a child's session in the sidebar button, which marks the work and the wait", async () => {
    await openScreen({ orca_overview: overview([ownRow(), childRow({ group: "waiting" })]) }, async () => (await formationMarks()).length === 1);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件、作業中 1 件）");
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    expect(await worktreeNames()).toEqual(["main", "other"]);
  });

  it("takes the notice of a child's stop out of the sidebar button when the child's tab is shown in the formation, and not before", async () => {
    const reported = () => [ownRow({ group: "done", atMs: 1_000 }), childRow({ group: "done", atMs: Date.now() })];
    await openScreen({ orca_overview: overview([ownRow({ group: "done", atMs: 1_000 }), childRow()]), formation_children: [formationChild("child-a", "working", { repo: "api", handle: "term_child" })], ...timers({ orcaClock: READ, formationFlow: READ }) }, async () => (await formationMarks()).length === 1);
    // The child reports: its stop is a notice, and the button counts it.
    await mock("orca_overview", overview(reported()));
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）", { wait: 15_000 });
    await mock("formation_children", [formationChild("child-a", "done", { repo: "api", handle: "term_child" })]);
    // Selecting the formation shows the leader's tab, not the child's: the notice stays.
    await $(ROW("formation")).click();
    await expect($("#formation")).toBeDisplayed();
    await browser.pause(READ * 3);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
    // The child's tab is shown: the notice goes.
    await $(CHILD("child-a")).click();
    await expect($('.formation-tabs [data-child="child-a"]')).toHaveAttribute("aria-selected", "true");
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
    // It stays gone at the next reads.
    await browser.pause(READ * 3);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
  });

  it("offers no child's worktree in the dialog of the plus, and offers the others of the project", async () => {
    await openScreen();
    await mock("orca_start", { paneKey: null, handle: null });
    await pressPlus();
    await pickItem("Claude を起動");
    await expect($(".orca-dest-pop")).toBeDisplayed();
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-dest-pop button[data-path]")].map((b) => b.dataset.path))).toEqual([MAIN_PATH, OTHER_PATH]);
    expect(await callsOf("orca_start")).toEqual([]);
  });

  it("starts at once in the one worktree that is left when the project has a child's besides its own folder", async () => {
    await openScreen({ orca_overview: overview([ownRow(), childRow()], [orcaWorktree("api", "main"), orcaWorktree("api", "child-a", { path: CHILD_PATH })]) });
    const start = await mock("orca_start", { paneKey: null, handle: null });
    await pressPlus();
    await pickItem("Claude を起動");
    expect(await waitForCalls(start)).toEqual([{ path: MAIN_PATH, environment: null }]);
    await expect($(".orca-dest-pop")).not.toExist();
  });
});

// A-37 (#1113, #1638): the cards of the stopped done children (handle: null) are left out until the chip 「完了 N」 of the flow pane's heading is pressed; a done child with a handle (standby) is shown as 「停止」 without pressing the chip.
describe("orchestration mode: the done children of the flow pane", () => {
  const chip = () => browser.execute((s) => ((e) => (e.hidden ? null : [e.textContent, e.getAttribute("aria-pressed")]))(document.querySelector<HTMLButtonElement>(s)!), FLOW_DONE);
  const tabNames = () => textsOf(".formation-tabs .formation-tab:not(#formation-tab-leader) .formation-tab-name");
  const done = () => [formationChild("api-update", "done", { minutes: 25, handle: null }), formationChild("web-update", "working"), formationChild("old-one", "done", { minutes: 40, handle: null }), formationChild("later", "planned")];

  it("draws no chip while no child is done, and the chip 完了 N right of 流れ, before the button of the view, when some are", async () => {
    await openFlow([formationChild("web-update", "working"), formationChild("later", "planned")], {}, true);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    expect(await chip()).toBeNull();
    await expect($(FLOW_DONE)).not.toBeDisplayed();
    await mock("formation_children", done());
    await browser.waitUntil(async () => (await chip()) !== null);
    expect(await chip()).toEqual(["完了 2", "false"]);
    const place = await browser.execute((s) => {
      const [h2, c, size] = ["#formation-flow-head h2", s, "#formation-flow-size"].map((q) => document.querySelector(q)!.getBoundingClientRect());
      return { after: h2.right <= c.left, before: c.right <= size.left };
    }, FLOW_DONE);
    expect(place).toEqual({ after: true, before: true });
    await mock("formation_children", [formationChild("web-update", "working")]);
    await browser.waitUntil(async () => (await chip()) === null);
  });

  it("leaves the done cards out at first, and draws no tab of any child", async () => {
    await openFlow(done(), {}, true);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    expect(await cardNames()).toEqual(["web-update", "later"]);
    expect(await chip()).toEqual(["完了 2", "false"]);
    expect(await tabNames()).toEqual([]);
  });

  it("shows the done cards in the order given with a press on the chip, in the colors of a pressed chip, and leaves them out with another press", async () => {
    await openFlow(done(), {}, true);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    const unpressed = await styleOf(FLOW_DONE, "backgroundColor");
    await $(FLOW_DONE).click();
    expect(await cardNames()).toEqual(["web-update", "later", "api-update", "old-one"]);
    expect(await chip()).toEqual(["完了 2", "true"]);
    expect(await styleOf(FLOW_DONE, "backgroundColor")).toBe(await resolved("--soft"));
    expect(await styleOf(FLOW_DONE, "backgroundColor")).not.toBe(unpressed);
    expect(await count("#formation-flow-list .formation-card-close")).toBe(2);
    // The chip opens no tab.
    expect(await tabNames()).toEqual([]);
    // The shown cards stay through a read.
    await mock("formation_children", [...done(), formationChild("new-one", "working")]);
    await browser.waitUntil(async () => (await cardNames()).length === 5);
    expect(await cardNames()).toEqual(["web-update", "new-one", "later", "api-update", "old-one"]);
    await $(FLOW_DONE).click();
    expect(await cardNames()).toEqual(["web-update", "new-one", "later"]);
    expect(await chip()).toEqual(["完了 2", "false"]);
    expect(await count("#formation-flow-list .formation-card-close")).toBe(0);
  });

  it("shows a done child with a handle as 停止 without pressing the chip, below active children, and opens its tab when pressed", async () => {
    const withStandby = () => [formationChild("standby-one", "done", { minutes: 5 }), formationChild("web-update", "working"), formationChild("old-one", "done", { minutes: 40, handle: null }), formationChild("later", "planned")];
    await openFlow(withStandby(), {}, true);
    await browser.waitUntil(async () => (await cardNames()).length === 3);
    expect(await cardNames()).toEqual(["web-update", "later", "standby-one"]);
    expect(await cardStates()).toEqual(["作業中", "予定", "停止"]);
    expect(await chip()).toEqual(["完了 1", "false"]);
    await $('#formation-flow-list [data-child="standby-one"]').click();
    await expect($('.formation-tabs [data-child="standby-one"]')).toHaveAttribute("aria-selected", "true");
    await expect($('.formation-tabs [data-name="standby-one"]')).toHaveAttribute("data-state", "standby");
    await browser.waitUntil(async () => (await readHandles()).includes("term_standby-one"));
    // Pressing the chip reveals the stopped done child below the standby one.
    await $(FLOW_DONE).click();
    expect(await cardNames()).toEqual(["web-update", "later", "standby-one", "old-one"]);
    expect(await cardStates()).toEqual(["作業中", "予定", "停止", "完了"]);
  });

  // #1654: after Orca restarts, a working child whose ps row is temporarily gone still has its terminal listed, so Rust answers working with its handle and no time/reply/tool; the card stays working and is not counted in 完了 N.
  it("keeps a working child whose ps row is temporarily missing as 作業中 and does not count it in 完了 N", async () => {
    const running = () => [formationChild("web-update", "working", { minutes: 5, reply: "テストを実行しています。", toolName: "Bash" }), formationChild("old-one", "done", { minutes: 40, handle: null })];
    await openFlow(running(), {}, true);
    await browser.waitUntil(async () => (await cardNames()).join() === "web-update");
    expect(await cardStates()).toEqual(["作業中"]);
    expect(await chip()).toEqual(["完了 1", "false"]);
    await mock("formation_children", [formationChild("web-update", "working", { atMs: 0, reply: null, toolName: null }), formationChild("old-one", "done", { minutes: 40, handle: null })]);
    await browser.waitUntil(async () => (await textsOf("#formation-flow-list .formation-card-msg")).length === 0);
    expect(await cardNames()).toEqual(["web-update"]);
    expect(await cardStates()).toEqual(["作業中"]);
    expect(await chip()).toEqual(["完了 1", "false"]);
    expect(await browser.execute(() => document.querySelector<HTMLElement>('#formation-flow-list [data-child="web-update"]')!.dataset.state)).toBe("working");
    expect(await textsOf("#formation-flow-list .formation-card-time")).toEqual([]);
  });

  it("opens the tab of a standby child's row of the list with no chip needed, and shows its card as 停止", async () => {
    const entry = formationEntry("formation", { children: [listedChild("old-one", "done")], counts: { planned: 0, waiting: 0, working: 0, done: 1 } });
    await openList({ formation_list: formationList([entry]), formation_children: [formationChild("old-one", "done", { minutes: 40 }), formationChild("web-update", "working")] }, null);
    await $(CHILD("old-one")).click();
    await expect($('.formation-tabs [data-child="old-one"]')).toHaveAttribute("aria-selected", "true");
    expect(await chip()).toBeNull();
    expect(await cardStates()).toEqual(["作業中", "停止"]);
  });

  it("closes a done child from the × of its card", async () => {
    await openFlow(done(), {}, true);
    await browser.waitUntil(async () => (await cardNames()).length === 2);
    await $(FLOW_DONE).click();
    await $('#formation-flow-list [data-child="web-update"]').click();
    expect(await tabNames()).toEqual(["web-update"]);
    const close = await mock("formation_close_child", { closed: true, reason: null, changed: [], untracked: [], unpushed: [], path: "", environment: "", preservedBranch: null });
    await mock("formation_children", done().filter((c) => c.name !== "old-one"));
    await $('#formation-flow-list [data-close="old-one"]').click();
    await expect($('.pop[role="alertdialog"] h3')).toHaveText("old-one を削除しますか？");
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    expect((await waitForCalls(close))[0]).toMatchObject({ formation: "formation", name: "old-one" });
    await browser.waitUntil(async () => (await chip())?.[0] === "完了 1");
    expect(await tabNames()).toEqual(["web-update"]);
  });

  it("leaves the rows of the list as they are when the chip is pressed, and shows no card of a stopped child", async () => {
    const entry = () => formationEntry("formation", { children: [listedChild("api-update", "done"), listedChild("web-update", "working"), listedChild("old-one", "done", { terminal: false })], counts: { planned: 0, waiting: 0, working: 1, done: 2 } });
    await openList({ formation_list: formationList([entry()]), formation_children: done() });
    await browser.waitUntil(async () => (await chip()) !== null);
    // The list draws the done child that has its terminal as waiting, and not the stopped one; the flow pane's cards do not depend on it.
    expect(await childRows()).toHaveLength(2);
    expect(await cardNames()).toEqual(["web-update", "later"]);
    await $(FLOW_DONE).click();
    expect(await cardNames()).toHaveLength(4);
    expect(await chip()).toEqual(["完了 2", "true"]);
    expect(await childRows()).toHaveLength(2);
  });
});

// A-37: the compact view of the flow pane. The view that was chosen is kept in `localStorage`, which the app's page keeps between the specs too, so every spec leaves the standard view.
const COMPACT_KEY = "formation-flow-compact";
const forgetView = () => browser.execute((k) => localStorage.removeItem(k), COMPACT_KEY);
const storedView = () => browser.execute((k) => localStorage.getItem(k), COMPACT_KEY);
const widthOf = async (selector: string) => {
  const r = await rectOf(selector);
  return r.right - r.left;
};
const SIZE = "#formation-flow-size";
const ORB = (name: string) => `#formation-flow-orbs [data-orb="${name}"]`;
const orbNames = () => textsOf("#formation-flow-orbs .formation-orb-name");
// The tip is shown by a pointer over an orb or by the focus on it: the window has no pointer, so the events are dispatched, as the footer's spec does.
const fire = (selector: string, type: string) =>
  browser.execute(
    (s, t) => {
      document.querySelector(s)!.dispatchEvent(t === "focus" || t === "blur" ? new FocusEvent(t) : new MouseEvent(t));
    },
    selector,
    type,
  );
const asCompact = async (children: unknown, extra: Record<string, unknown> = {}, doneHidden = false) => {
  await openFlow(children, extra, doneHidden);
  await $(SIZE).click();
  await expect($(SIZE)).toHaveAttribute("aria-pressed", "true");
};

describe("orchestration mode: the compact flow pane", () => {
  beforeEach(forgetView);
  afterEach(forgetView);

  it("has a button of the view in the heading, and starts with the standard view, 260px wide", async () => {
    await openFlow(mixed());
    await expect($(SIZE)).toHaveAttribute("aria-label", "コンパクト表示");
    await expect($(SIZE)).toHaveAttribute("aria-pressed", "false");
    expect(await browser.execute(() => document.getElementById("formation-flow-size")!.classList.contains("icon-btn"))).toBe(true);
    expect(await textsOf(SIZE)).toEqual([""]);
    expect(await widthOf("#formation-flow")).toBe(260);
    await expect($("#formation-flow-root")).toBeDisplayed();
    expect(await visible("#formation-flow-compact")).toBe(false);
    expect(await storedView()).toBeNull();
  });

  it("takes the width of the sidebar, shows the leader as one orb, and puts one arrow under it and no arrow beside a child", async () => {
    await asCompact(mixed(), {}, true);
    expect(await widthOf("#formation-flow")).toBe(await widthOf("#sidebar"));
    expect(await widthOf("#formation-flow")).toBe(78);
    expect(await visible("#formation-flow-root")).toBe(false);
    expect(await visible("#formation-flow-list")).toBe(false);
    expect(await count("#formation-flow-list .formation-card")).toBe(0);
    await expect($("#formation-flow-leader")).toBeDisplayed();
    expect(await ground("#formation-flow-leader .formation-orb-dot")).toBe(await resolvedGround("--accent"));
    expect(await styleOf("#formation-flow-leader .formation-orb-dot", "color")).toBe(await resolved("--on-accent"));
    // The arrow is one SVG of 20 by 26, between the leader's orb and the children's orbs; the children have none.
    await expect($("#formation-flow-arrow")).toBeDisplayed();
    expect(await count("#formation-flow-compact svg")).toBe(1);
    expect(await count("#formation-flow-orbs svg")).toBe(0);
    expect(await browser.execute(() => {
      const r = document.getElementById("formation-flow-arrow")!.getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height)];
    })).toEqual([20, 26]);
    const [leader, arrow, first] = [await rectOf("#formation-flow-leader"), await rectOf("#formation-flow-arrow"), await rectOf("#formation-flow-orbs .formation-orb")];
    expect(leader.bottom).toBeLessThanOrEqual(arrow.top);
    expect(arrow.bottom).toBeLessThanOrEqual(first.top);
    // Each child is one orb of 36px, with its name under it, in the order of the cards (standby children stay visible).
    expect(await orbNames()).toEqual(["batch-update", "web-update", "e2e-check", "summary", "api-update"]);
    expect(await widthOf("#formation-flow-orbs .formation-orb-dot")).toBe(36);
    expect(await count("#formation-flow-orbs .formation-orb-dot")).toBe(5);
    const [dot, name] = [await rectOf("#formation-flow-orbs .formation-orb-dot"), await rectOf("#formation-flow-orbs .formation-orb-name")];
    expect(dot.bottom).toBeLessThanOrEqual(name.top);
    expect(await textsOf("#formation-flow-orbs .formation-orb-dot")).toEqual(["B", "W", "E", "S", "A"]);
    expect(await browser.execute(() => [...document.querySelectorAll("#formation-flow-orbs .formation-orb")].map((e) => (e as HTMLElement).dataset.state))).toEqual(["working", "waiting", "planned", "planned", "standby"]);
  });

  it("flows the dashes of the arrow", async () => {
    await asCompact(mixed());
    expect(await styleOf("#formation-flow-arrow .formation-arrow-line", "animationName")).toBe("formation-arrow-flow");
    expect(await browser.execute(() => getComputedStyle(document.querySelector("#formation-flow-arrow .formation-arrow-line")!).strokeDasharray)).not.toBe("none");
  });

  it("frames each orb in the color of the card of its state, and draws a planned one dashed", async () => {
    await openFlow([...mixed(), formationChild("stopped-one", "done", { handle: null })], {}, true);
    const cards = {
      working: await styleOf('#formation-flow-list .formation-card[data-state="working"]', "borderTopColor"),
      waiting: await styleOf('#formation-flow-list .formation-card[data-state="waiting"]', "borderTopColor"),
    };
    await showDoneCards();
    const done = await styleOf('#formation-flow-list .formation-card[data-state="done"]', "borderTopColor");
    await $(SIZE).click();
    const dot = (state: string) => `#formation-flow-orbs .formation-orb[data-state="${state}"] .formation-orb-dot`;
    expect(await styleOf(dot("working"), "borderTopColor")).toBe(cards.working);
    expect(await styleOf(dot("waiting"), "borderTopColor")).toBe(cards.waiting);
    expect(await styleOf(dot("waiting"), "borderTopColor")).toBe(await resolved("--agent-question"));
    expect(await styleOf(dot("done"), "borderTopColor")).toBe(done);
    expect(await styleOf(dot("standby"), "borderTopColor")).toBe(await resolved("--agent-muted"));
    expect(await styleOf(dot("working"), "borderTopStyle")).toBe("solid");
    expect(await styleOf(dot("planned"), "borderTopStyle")).toBe("dashed");
    expect(await browser.execute((s) => getComputedStyle(document.querySelector(s)!).borderTopWidth, dot("working"))).toBe("3px");
  });

  it("shows a Codex child with the pale blue ground and the tag cx, also while it waits", async () => {
    await asCompact([formationChild("api-update", "working"), formationChild("review-codex", "waiting", { agent: "codex" }), formationChild("later-codex", "working", { agent: "codex" })]);
    expect(await textsOf("#formation-flow-orbs .formation-orb-cx")).toEqual(["cx", "cx"]);
    expect(await count(`${ORB("api-update")} .formation-orb-cx`)).toBe(0);
    for (const name of ["review-codex", "later-codex"]) {
      expect(await ground(`${ORB(name)} .formation-orb-dot`)).toBe("rgb(230, 237, 251)");
      expect(await styleOf(`${ORB(name)} .formation-orb-dot`, "color")).toBe("rgb(29, 63, 138)");
    }
    expect(await ground(`${ORB("api-update")} .formation-orb-dot`)).not.toBe("rgb(230, 237, 251)");
    // The frame still says the state.
    expect(await styleOf(`${ORB("review-codex")} .formation-orb-dot`, "borderTopColor")).toBe(await resolved("--agent-question"));
  });

  it("selects the tab of a child by pressing its orb, as its card does, and the leader's tab by the leader's orb", async () => {
    await asCompact(mixed());
    await expect($("#formation-flow-leader")).toHaveAttribute("aria-pressed", "true");
    await $(ORB("batch-update")).click();
    await expect($(ORB("batch-update"))).toHaveAttribute("aria-pressed", "true");
    await expect($('.formation-tabs [data-child="batch-update"]')).toHaveAttribute("aria-selected", "true");
    await expect($("#formation-flow-leader")).toHaveAttribute("aria-pressed", "false");
    expect(await count('#formation-flow-orbs [aria-pressed="true"]')).toBe(1);
    await $(ORB("web-update")).click();
    await expect($(ORB("web-update"))).toHaveAttribute("aria-pressed", "true");
    await expect($(ORB("batch-update"))).toHaveAttribute("aria-pressed", "false");
    await expect($('.formation-tabs [data-child="web-update"]')).toHaveAttribute("aria-selected", "true");
    // A planned child has no terminal: its orb is shown and a press selects nothing.
    expect(await browser.execute((s) => document.querySelector(s)!.tagName, ORB("e2e-check"))).toBe("DIV");
    await $("#formation-flow-leader").click();
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
    await expect($("#formation-flow-leader")).toHaveAttribute("aria-pressed", "true");
    await expect($(ORB("web-update"))).toHaveAttribute("aria-pressed", "false");
    // The same press on the card of the standard view selects the same tab.
    await $(SIZE).click();
    await $('#formation-flow-list [data-child="web-update"]').click();
    await expect($('.formation-tabs [data-child="web-update"]')).toHaveAttribute("aria-selected", "true");
  });

  it("shows the content of the card in a tip beside an orb while the pointer or the focus is on it, and takes it away when they leave", async () => {
    await asCompact(mixed(), {}, true);
    expect(await visible("#formation-flow-tip")).toBe(false);
    await fire(ORB("web-update"), "mouseenter");
    await expect($("#formation-flow-tip")).toBeDisplayed();
    expect(await textsOf("#formation-flow-tip .formation-card-name")).toEqual(["web-update"]);
    expect(await textsOf("#formation-flow-tip .formation-card-state")).toEqual(["承認待ち"]);
    expect(await textsOf("#formation-flow-tip .formation-card-msg")).toEqual(["依存の衝突を無視して入れてよいか確認します。"]);
    expect(await textsOf("#formation-flow-tip .formation-card-time")).toEqual(["1 分"]);
    // It is beside the orb, at its left, and inside the window.
    const [tip, orb] = [await rectOf("#formation-flow-tip"), await rectOf(`${ORB("web-update")} .formation-orb-dot`)];
    expect(tip.right).toBeLessThanOrEqual(orb.left);
    expect(tip.left).toBeGreaterThanOrEqual(0);
    expect(tip.top).toBeGreaterThanOrEqual(0);
    await fire(ORB("web-update"), "mouseleave");
    expect(await visible("#formation-flow-tip")).toBe(false);
    await fire(ORB("batch-update"), "focus");
    expect(await textsOf("#formation-flow-tip .formation-card-state")).toEqual(["作業中"]);
    await fire(ORB("batch-update"), "blur");
    expect(await visible("#formation-flow-tip")).toBe(false);
    await fire(ORB("e2e-check"), "mouseenter");
    expect(await textsOf("#formation-flow-tip .formation-card-state")).toEqual(["予定"]);
    await fire(ORB("e2e-check"), "mouseleave");
    await fire("#formation-flow-leader", "mouseenter");
    expect(await textsOf("#formation-flow-tip .formation-card-name")).toEqual(["formation"]);
    expect(await textsOf("#formation-flow-tip .formation-card-role")).toEqual(["リーダー"]);
    await fire("#formation-flow-leader", "mouseleave");
    expect(await visible("#formation-flow-tip")).toBe(false);
  });

  it("names a Codex child in its tip", async () => {
    await asCompact([formationChild("review-codex", "working", { agent: "codex" })]);
    await fire(ORB("review-codex"), "mouseenter");
    expect(await textsOf("#formation-flow-tip .formation-card-agent")).toEqual(["codex"]);
    await fire(ORB("review-codex"), "mouseleave");
    expect(await visible("#formation-flow-tip")).toBe(false);
  });

  it("keeps the chip 完了 N in the heading, short, inside the 78px, and shows a done child's orb only while it is pressed", async () => {
    await asCompact([...mixed().filter((c) => c.state !== "done"), formationChild("api-update", "done", { handle: null })], {}, true);
    await expect($(FLOW_DONE)).toBeDisplayed();
    await expect($(FLOW_DONE)).toHaveText("✓1");
    await expect($(FLOW_DONE)).toHaveAttribute("aria-label", "完了 1");
    await expect($(FLOW_DONE)).toHaveAttribute("aria-pressed", "false");
    const [head, chip] = [await rectOf("#formation-flow-head"), await rectOf(FLOW_DONE)];
    expect(chip.left).toBeGreaterThanOrEqual(head.left);
    expect(chip.right).toBeLessThanOrEqual(head.right);
    expect(await widthOf("#formation-flow")).toBe(78);
    expect(await browser.execute(() => document.getElementById("formation-flow-head")!.scrollWidth <= document.getElementById("formation-flow-head")!.clientWidth)).toBe(true);
    expect(await orbNames()).not.toContain("api-update");
    await $(FLOW_DONE).click();
    await expect($(FLOW_DONE)).toHaveAttribute("aria-pressed", "true");
    expect(await orbNames()).toEqual(["batch-update", "web-update", "e2e-check", "summary", "api-update"]);
    await expect($(ORB("api-update"))).toHaveAttribute("data-state", "done");
    // The chip opens no tab, as in the standard view.
    expect(await count('.formation-tabs [data-child="api-update"]')).toBe(0);
    await $(FLOW_DONE).click();
    expect(await orbNames()).not.toContain("api-update");
    // Back in the standard view the chip says 完了 N again.
    await $(SIZE).click();
    await expect($(FLOW_DONE)).toHaveText("完了 1");
    expect(await $(FLOW_DONE).getAttribute("aria-label")).toBeNull();
  });

  it("keeps the view that was chosen when the app starts again, and goes back to the standard one when it is pressed again", async () => {
    await openFlow(mixed());
    await $(SIZE).click();
    expect(await storedView()).toBe("1");
    await openFlow(mixed());
    await expect($(SIZE)).toHaveAttribute("aria-pressed", "true");
    expect(await widthOf("#formation-flow")).toBe(78);
    await expect($("#formation-flow-leader")).toBeDisplayed();
    await $(SIZE).click();
    await expect($(SIZE)).toHaveAttribute("aria-pressed", "false");
    expect(await storedView()).toBe("0");
    expect(await widthOf("#formation-flow")).toBe(260);
    await expect($("#formation-flow-root")).toBeDisplayed();
    expect(await cardNames()).toEqual(["batch-update", "web-update", "e2e-check", "summary", "api-update"]);
    await openFlow(mixed());
    await expect($(SIZE)).toHaveAttribute("aria-pressed", "false");
    expect(await widthOf("#formation-flow")).toBe(260);
  });

  it("draws the orbs again in place when a read changes a child, and drops the orb of a child that is gone", async () => {
    await asCompact(mixed(), {}, true);
    await mock("formation_children", [formationChild("web-update", "working"), formationChild("batch-update", "working"), formationChild("added", "working")]);
    await browser.waitUntil(async () => (await orbNames()).length === 3);
    expect(await orbNames()).toEqual(["web-update", "batch-update", "added"]);
    expect(await browser.execute(() => [...document.querySelectorAll("#formation-flow-orbs .formation-orb")].map((e) => (e as HTMLElement).dataset.state))).toEqual(["working", "working", "working"]);
    await mock("formation_children", []);
    await browser.waitUntil(async () => (await orbNames()).length === 0);
    await expect($("#formation-flow-leader")).toBeDisplayed();
    expect(await visible("#formation-flow-arrow")).toBe(false);
  });

  // #1087: the children that the leader told something and that have not answered. The look is checked by the computed colors, not by the text of the rules.
  describe("a child that was told something", () => {
    const told = (...names: string[]) => mock("formation_instructed", names);
    const dotOf = (name: string) => `${ORB(name)} .formation-orb-dot`;
    const kids = () => [formationChild("web-update", "working"), formationChild("batch-update", "working"), formationChild("review-codex", "working", { agent: "codex" }), formationChild("api-update", "done", { handle: null })];

    it("fills the circle of the child in the color of its agent, Claude green and Codex blue, with white text, and leaves the others as they were", async () => {
      await asCompact(kids(), { formation_instructed: ["batch-update", "review-codex", "api-update"] }, true);
      await browser.waitUntil(async () => (await count('#formation-flow-orbs [data-instructed="true"]')) === 2);
      await expect($(ORB("batch-update"))).toHaveAttribute("data-instructed", "true");
      await expect($(ORB("review-codex"))).toHaveAttribute("data-instructed", "true");
      expect(await ground(dotOf("batch-update"))).toBe(await resolvedGround("--accent"));
      expect(await styleOf(dotOf("batch-update"), "color")).toBe(await resolved("--on-accent"));
      expect(await ground(dotOf("review-codex"))).toBe("rgb(37, 84, 180)");
      expect(await styleOf(dotOf("review-codex"), "color")).toBe(await resolved("--on-accent"));
      // The others keep their ground; a done child is not colored although it is in the answer (its orb is shown after the chip).
      expect(await ground(dotOf("web-update"))).not.toBe(await resolvedGround("--accent"));
      await $(FLOW_DONE).click();
      await expect($(ORB("api-update"))).not.toHaveAttribute("data-instructed", "true");
      // It beats; the one that is not told something does not.
      expect(await styleOf(dotOf("batch-update"), "animationName")).toBe("formation-orb-beat");
      expect(await styleOf(dotOf("web-update"), "animationName")).not.toBe("formation-orb-beat");
    });

    it("puts the told children right under the arrow, newest first, and the others after them in the order of the cards", async () => {
      await asCompact(kids(), {}, true);
      expect(await orbNames()).toEqual(["web-update", "batch-update", "review-codex"]);
      await told("review-codex", "batch-update");
      await browser.waitUntil(async () => (await orbNames())[0] === "review-codex");
      expect(await orbNames()).toEqual(["review-codex", "batch-update", "web-update"]);
      const [arrow, first] = [await rectOf("#formation-flow-arrow"), await rectOf("#formation-flow-orbs .formation-orb")];
      expect(arrow.bottom).toBeLessThanOrEqual(first.top);
      // The answer of the child takes it off, and the order is the cards' again.
      await told();
      await browser.waitUntil(async () => (await count('#formation-flow-orbs [data-instructed="true"]')) === 0);
      expect(await orbNames()).toEqual(["web-update", "batch-update", "review-codex"]);
    });

    it("puts the others after the told ones in the order of the cards: working, waiting, planned, and the done one once its chip is pressed", async () => {
      const list = () => [formationChild("plan-one", "planned"), formationChild("wait-one", "waiting"), formationChild("work-one", "working"), formationChild("work-two", "working"), formationChild("done-one", "done", { handle: null })];
      await asCompact(list(), {}, true);
      expect(await orbNames()).toEqual(["work-one", "work-two", "wait-one", "plan-one"]);
      await $(FLOW_DONE).click();
      await browser.waitUntil(async () => (await orbNames()).length === 5);
      expect(await orbNames()).toEqual(["work-one", "work-two", "wait-one", "plan-one", "done-one"]);
      await told("wait-one");
      await browser.waitUntil(async () => (await orbNames())[0] === "wait-one");
      expect(await orbNames()).toEqual(["wait-one", "work-one", "work-two", "plan-one", "done-one"]);
    });

    it("slides the orbs that moved, and does not when the system asks for less motion", async () => {
      await asCompact(kids(), {}, true);
      // Every call of `animate` is counted from here.
      await browser.execute(() => {
        const w = window as unknown as { __slid__: number };
        w.__slid__ = 0;
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
          w.__slid__++;
          return animate.apply(this, args);
        };
      });
      await told("review-codex");
      await browser.waitUntil(async () => (await orbNames())[0] === "review-codex");
      const slid = await browser.execute(() => (window as unknown as { __slid__: number }).__slid__);
      // The told one moved up by two places and the two above it down by one.
      const reduced = await browser.execute(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      expect(slid).toBe(reduced ? 0 : 3);
    });

    it("reads it only in the compact view, with the formation's name", async () => {
      await openFlow(kids(), { formation_instructed: ["batch-update"] });
      await waitForCalls("formation_children", 2);
      expect(await callsOf("formation_instructed")).toEqual([]);
      await expect($(SIZE)).toHaveAttribute("aria-pressed", "false");
      await $(SIZE).click();
      const calls = await waitForCalls("formation_instructed", 1);
      expect(calls[0]).toEqual({ name: "formation" });
      await expect($(ORB("batch-update"))).toHaveAttribute("data-instructed", "true");
      // Back in the standard view nothing is called any more.
      await $(SIZE).click();
      const after = (await callsOf("formation_instructed")).length;
      await waitForCalls("formation_children", (await callsOf("formation_children")).length + 1);
      expect((await callsOf("formation_instructed")).length).toBe(after);
    });

    it("keeps the children when the read of the told ones fails, and says why", async () => {
      await asCompact(kids(), {}, true);
      await mock("formation_instructed", rejects("記録を読めません"));
      await waitForCard("記録を読めません");
      expect(await orbNames()).toEqual(["web-update", "batch-update", "review-codex"]);
    });
  });
});

// #1085: who the leader talks with, in the cards of the standard view.
describe("orchestration mode: the talk of the leader and the children in the flow pane", () => {
  const kids = () => [formationChild("req-login", "working"), formationChild("api-update", "working"), formationChild("review-codex", "working", { agent: "codex" })];
  const LI = (name: string) => `#formation-flow-list li[data-name="${name}"]`;
  const CARD_OF = (name: string) => `${LI(name)} .formation-card`;
  const reduced = () => browser.execute(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const talking = () => count("#formation-flow-list li[data-talk]");

  beforeEach(forgetView);
  afterEach(forgetView);

  it("draws an arrow from the trunk to the child the leader sent to, with the label, the blinking dots and a pulsing frame, and a thin gray branch to the others", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 5)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    await expect($(LI("req-login"))).toHaveAttribute("data-talk", "out");
    await expect($(CARD_OF("req-login"))).toHaveAttribute("data-talk", "out");
    expect(await textsOf(`${CARD_OF("req-login")} .formation-talk-label`)).toEqual(["リーダー → req-login"]);
    expect(await count(`${CARD_OF("req-login")} .formation-talk-dots i`)).toBe(3);
    expect(await textsOf(`${CARD_OF("req-login")} .formation-talk-dots`)).toEqual(["・・・"]);
    expect(await count(`${LI("req-login")} .formation-talk`)).toBe(1);
    // The arrow takes the place of the thin branch; the others keep it.
    expect(await pseudoOf(LI("req-login"), "::before", "backgroundColor")).toBe("rgba(0, 0, 0, 0)");
    expect(await count(`${LI("api-update")} .formation-talk`)).toBe(0);
    await expect($(LI("api-update"))).not.toHaveAttribute("data-talk");
    expect(await count(`${CARD_OF("api-update")} .formation-card-talk`)).toBe(0);
    expect(await pseudoOf(LI("api-update"), "::before", "backgroundColor")).not.toBe("rgba(0, 0, 0, 0)");
    // The frame is in the accent color and the card pulses, the dashes flow, the dot runs and the dots blink; with less motion none of them moves.
    expect(await styleOf(CARD_OF("req-login"), "borderTopColor")).toBe(await resolved("--accent"));
    const names = await browser.execute(() => {
      const one = (s: string, p?: string) => getComputedStyle(document.querySelector(s)!, p).animationName;
      return [one('#formation-flow-list li[data-name="req-login"] .formation-card'), one("#formation-flow-list .formation-talk"), one("#formation-flow-list .formation-talk", "::before"), one("#formation-flow-list .formation-talk-dots i")];
    });
    expect(names).toEqual((await reduced()) ? ["none", "none", "none", "none"] : ["formation-card-pulse", "formation-talk-flow", "formation-talk-dot", "formation-talk-blink"]);
    expect(await styleOf(CARD_OF("api-update"), "animationName")).toBe("none");
  });

  it("turns the arrow and the label round when the child answers", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 20), formationMessage("req-login", "formation", 5)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    await expect($(LI("req-login"))).toHaveAttribute("data-talk", "in");
    await expect($(CARD_OF("req-login"))).toHaveAttribute("data-talk", "in");
    expect(await textsOf(`${CARD_OF("req-login")} .formation-talk-label`)).toEqual(["req-login → リーダー"]);
    // The head of the arrow is at the trunk's end, the dot and the dashes run the other way.
    const heads = await browser.execute(() => {
      const arrow = document.querySelector("#formation-flow-list .formation-talk")!;
      const after = getComputedStyle(arrow, "::after");
      return [after.borderLeftWidth, after.borderRightWidth, getComputedStyle(arrow).animationDirection, getComputedStyle(arrow, "::before").animationDirection];
    });
    expect(heads).toEqual(["0px", "6px", "reverse", "reverse"]);
  });

  it("takes the direction of the latest message of each child alone, and does not count a message between two children", async () => {
    await openFlow(kids(), {
      formation_messages: [formationMessage("api-update", "formation", 30), formationMessage("formation", "api-update", 20), formationMessage("req-login", "api-update", 10), formationMessage("api-update", "req-login", 5)],
    });
    await browser.waitUntil(async () => (await talking()) === 1);
    await expect($(LI("api-update"))).toHaveAttribute("data-talk", "out");
    await expect($(LI("req-login"))).not.toHaveAttribute("data-talk");
    expect(await count(`${CARD_OF("req-login")} .formation-card-talk`)).toBe(0);
  });

  it("stops the arrow and the pulse when the latest message is older than 60 seconds, and leaves its last line and its time on the card", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 70, "ログインの要件を確認してください")] });
    await browser.waitUntil(async () => (await count(`${CARD_OF("req-login")} .formation-card-last`)) === 1);
    expect(await talking()).toBe(0);
    expect(await count("#formation-flow-list .formation-talk")).toBe(0);
    expect(await count(`${CARD_OF("req-login")} .formation-talk-dots`)).toBe(0);
    expect(await textsOf(`${CARD_OF("req-login")} .formation-card-last-line`)).toEqual(["ログインの要件を確認してください"]);
    expect((await textsOf(`${CARD_OF("req-login")} .formation-card-last time`))[0]).toMatch(/^\d{2}:\d{2}$/);
    expect(await styleOf(CARD_OF("req-login"), "animationName")).toBe("none");
    expect(await pseudoOf(LI("req-login"), "::before", "backgroundColor")).not.toBe("rgba(0, 0, 0, 0)");
    // A child with no message has no such row.
    expect(await count(`${CARD_OF("api-update")} .formation-card-last`)).toBe(0);
  });

  it("stops by itself when the minute is over, and starts again with a newer message", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 52)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    await browser.waitUntil(async () => (await talking()) === 0, { timeout: 15_000 });
    await expect($(`${CARD_OF("req-login")} .formation-card-last`)).toBeDisplayed();
    await mock("formation_messages", [formationMessage("formation", "req-login", 70), formationMessage("req-login", "formation", 1)]);
    await browser.waitUntil(async () => (await talking()) === 1);
    await expect($(LI("req-login"))).toHaveAttribute("data-talk", "in");
  });

  it("draws the line of a message as text, never as markup", async () => {
    const line = '<img src="x" onerror="document.title=1"><b>太字</b>';
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 90, line)] });
    await browser.waitUntil(async () => (await count(`${CARD_OF("req-login")} .formation-card-last`)) === 1);
    expect(await textsOf(`${CARD_OF("req-login")} .formation-card-last-line`)).toEqual([line]);
    expect(await count(`${CARD_OF("req-login")} .formation-card-last img, ${CARD_OF("req-login")} .formation-card-last b`)).toBe(0);
  });

  it("tells a Codex child by the pale blue ground, and by the blue of its frame while it talks", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "review-codex", 5)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    await expect($(CARD_OF("review-codex"))).toHaveAttribute("data-agent", "codex");
    await expect($(CARD_OF("req-login"))).not.toHaveAttribute("data-agent");
    expect(await ground(CARD_OF("review-codex"))).toBe(await resolvedGround("--codex-bg"));
    expect(await ground(CARD_OF("review-codex"))).toBe("rgb(230, 237, 251)");
    expect(await styleOf(CARD_OF("review-codex"), "color")).toBe(await resolved("--codex-fg"));
    expect(await styleOf(CARD_OF("review-codex"), "borderTopColor")).toBe("rgb(37, 84, 180)");
    expect(await ground(CARD_OF("req-login"))).not.toBe("rgb(230, 237, 251)");
    // The arrow is blue too, and a Codex child that is not talking has the ground alone.
    expect(await browser.execute(() => getComputedStyle(document.querySelector('#formation-flow-list li[data-name="review-codex"] .formation-talk')!).backgroundImage.includes("rgb(37, 84, 180)"))).toBe(true);
    await mock("formation_messages", [formationMessage("formation", "review-codex", 90)]);
    await browser.waitUntil(async () => (await talking()) === 0);
    expect(await ground(CARD_OF("review-codex"))).toBe("rgb(230, 237, 251)");
    expect(await styleOf(CARD_OF("review-codex"), "borderTopColor")).not.toBe("rgb(37, 84, 180)");
  });

  it("flows dashes down the trunk from the leader to a talking child, overlays the working trunk, reverses on reply, uses Codex blue, and stops under reduced motion", async () => {
    const trunkOf = (name: string) =>
      browser.execute((sel) => {
        const s = getComputedStyle(document.querySelector(sel)!, "::after");
        return { content: s.content, bg: s.backgroundImage, bottom: s.bottom, height: s.height, anim: s.animationName, dir: s.animationDirection };
      }, LI(name));

    const three = () => [formationChild("api-work", "working"), formationChild("front-talk", "waiting"), formationChild("web-wait", "waiting")];
    await openFlow(three(), { formation_messages: [formationMessage("formation", "front-talk", 5)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    expect(await cardNames()).toEqual(["api-work", "front-talk", "web-wait"]);

    const accent = await resolved("--accent");
    const isReduced = await reduced();
    const expectedAnim = isReduced ? "none" : "formation-talk-trunk";

    const [before, target, after] = [await trunkOf("api-work"), await trunkOf("front-talk"), await trunkOf("web-wait")];
    // Talking child: vertical dashed gradient in --accent from top to its branch.
    expect(target.content).not.toBe("none");
    expect(target.bg).toContain("linear-gradient");
    expect(target.bg).toContain(accent);
    expect(target.height).toBe("24px");
    expect(target.anim).toBe(expectedAnim);
    expect(target.dir).toBe("normal");
    // Preceding working child: full-height dashed gradient in --accent down through the gap.
    expect(before.content).not.toBe("none");
    expect(before.bg).toContain("linear-gradient");
    expect(before.bg).toContain(accent);
    expect(before.bottom).toBe("-8px");
    expect(before.anim).toBe(expectedAnim);
    expect(before.dir).toBe("normal");
    // Following child: no trunk ::after.
    expect(after.content).toBe("none");

    // When the child answers (`data-talk="in"`), the dashes flow upward along both segments.
    await mock("formation_messages", [formationMessage("front-talk", "formation", 2)]);
    await browser.waitUntil(async () => (await $(LI("front-talk")).getAttribute("data-talk")) === "in");
    expect((await trunkOf("api-work")).dir).toBe("reverse");
    expect((await trunkOf("front-talk")).dir).toBe("reverse");

    // Codex child: both the preceding segment and the talking child's segment use --codex-hot.
    const codexThree = () => [formationChild("api-work", "working"), formationChild("review-codex", "waiting", { agent: "codex" }), formationChild("web-wait", "waiting")];
    await openFlow(codexThree(), { formation_messages: [formationMessage("formation", "review-codex", 5)] });
    await browser.waitUntil(async () => (await talking()) === 1);
    const codexHot = await resolved("--codex-hot");
    const [codexBefore, codexTarget, codexAfter] = [await trunkOf("api-work"), await trunkOf("review-codex"), await trunkOf("web-wait")];
    expect(codexBefore.bg).toContain(codexHot);
    expect(codexBefore.bottom).toBe("-8px");
    expect(codexTarget.bg).toContain(codexHot);
    expect(codexAfter.content).toBe("none");

    // The stylesheet pauses both trunk segments under prefers-reduced-motion: reduce.
    const reducedRule = await browser.execute(() => {
      for (const sheet of document.styleSheets) {
        for (const rule of sheet.cssRules) {
          if (rule instanceof CSSMediaRule && rule.conditionText.includes("prefers-reduced-motion")) {
            for (const inner of rule.cssRules) {
              if (
                inner instanceof CSSStyleRule &&
                inner.style.animationName === "none" &&
                /#formation-flow-list li\[data-talk\]::after/.test(inner.selectorText) &&
                /#formation-flow-list li:has\(\s*~\s*li\[data-talk\]\)::after/.test(inner.selectorText)
              ) {
                return true;
              }
            }
          }
        }
      }
      return false;
    });
    expect(reducedRule).toBe(true);
  });

  it("reads the messages with the formation's name on the clock of the children in the standard view only, and keeps the children when it fails", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 5)] });
    const calls = await waitForCalls("formation_messages", 2);
    expect(calls[0]).toEqual({ name: "formation" });
    await mock("formation_messages", rejects("記録を読めません"));
    await waitForCard("記録を読めません");
    expect(await cardNames()).toEqual(["req-login", "api-update", "review-codex"]);
    await mock("formation_messages", []);
    await waitForCount(CARDS, 0);
    expect(await talking()).toBe(0);
    // The compact view reads the told ones instead, and the view that comes back reads the messages again.
    await $(SIZE).click();
    await waitForCalls("formation_instructed", 1);
    const before = (await callsOf("formation_messages")).length;
    await browser.pause(WAIT * 2);
    expect((await callsOf("formation_messages")).length).toBe(before);
    await $(SIZE).click();
    await waitForCalls("formation_messages", before + 1);
  });

  it("reads nothing while another screen is shown", async () => {
    await openFlow(kids(), { formation_messages: [formationMessage("formation", "req-login", 5)] });
    await waitForCalls("formation_messages", 1);
    await $("#nav-mail").click();
    const after = (await callsOf("formation_messages")).length;
    await browser.pause(WAIT * 3);
    expect((await callsOf("formation_messages")).length).toBe(after);
  });
});

describe("A-37: splitting formation tabs into panes", () => {
  const pane = (id: string, tabs: string[], selected = tabs[0]) => ({ kind: "pane" as const, id, tabs, selected });
  const split = (direction: "row" | "column", children: unknown[], sizes = children.map(() => 1 / children.length)) => ({ kind: "split" as const, direction, children, sizes });
  const layout = (root: unknown, focus: string) => ({ root, focus });

  const openSplitFlow = async (children = [formationChild("req", "working"), formationChild("api", "working")], fixtures: Record<string, unknown> = {}) => {
    await boot({
      inbox: inbox(),
      orca_overview: ORCA_LIST(),
      formation_list: formationList([formationEntry("formation")]),
      formation_children: children,
      orca_terminal_read: ["$ ready"],
      ...timers({ formationFlow: 60_000, orcaMirror: 80 }),
      ...fixtures,
    });
    await $("#nav-orca").click();
    await $(ROW("formation")).click();
    await browser.waitUntil(async () => (await count("#formation-flow-list .formation-card")) === children.length);
  };

  it("shows no context menu on a single-tab pane, splits right and bottom from the tab menu, and shows leader and child terminals simultaneously", async () => {
    await openSplitFlow();
    // Single tab: right-clicking the leader tab opens no menu.
    await browser.execute(() => document.querySelector<HTMLElement>("#formation-tab-leader")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })));
    expect(await count(".menu")).toBe(0);

    // Open a child tab so the pane has 2 tabs.
    await $('#formation-flow-list [data-child="req"]').click();
    await expect($('.formation-tabs [data-child="req"]')).toHaveAttribute("aria-selected", "true");

    // Right-click the child tab: menu has 「右に分割」 and 「下に分割」.
    await browser.execute(() => document.querySelector<HTMLElement>('[data-tab="child:req"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 })));
    await expect($(".menu")).toBeDisplayed();
    expect(await textsOf(".menu button")).toEqual(["右に分割", "下に分割"]);

    // Pick 「右に分割」 -> sends move { tab: "child:req", pane: "p1", edge: "right" }.
    const sideBySide = layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])]), "p2");
    await mock("formation_panes", sideBySide);
    await $(".menu button:first-child").click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 2);
    const moves = (await callsOf("formation_panes")).filter((c) => (c as { op?: { kind?: string } | null }).op?.kind === "move");
    expect(moves.at(-1)).toMatchObject({ op: { kind: "move", tab: "child:req", pane: "p1", edge: "right" } });
    expect(await $("#formation-panes").getAttribute("data-multi")).toBe("true");
    expect(await $('.formation-pane[data-pane="p2"]').getAttribute("data-focused")).toBe("true");
    expect(await $('.formation-pane[data-pane="p1"]').getAttribute("data-focused")).toBe("false");
    // Both leader's terminal (p1) and child's terminal (p2) are displayed side by side.
    await expect($('.formation-pane[data-pane="p1"] .formation-term')).toBeDisplayed();
    await expect($('.formation-pane[data-pane="p2"] .formation-term')).toBeDisplayed();
    const [r1, r2] = [await rectOf('.formation-pane[data-pane="p1"]'), await rectOf('.formation-pane[data-pane="p2"]')];
    expect(r1.right).toBeLessThanOrEqual(r2.left + 1);

    // Pressing p1 sends focus { pane: "p1" }.
    await mock("formation_panes", layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])]), "p1"));
    await browser.execute(() => {
      document.querySelector<HTMLElement>('.formation-pane[data-pane="p1"] .formation-term')!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
    });
    await browser.waitUntil(async () => (await $('.formation-pane[data-pane="p1"]').getAttribute("data-focused")) === "true");
    const focuses = (await callsOf("formation_panes")).filter((c) => (c as { op?: { kind?: string } | null }).op?.kind === "focus");
    expect(focuses.at(-1)).toMatchObject({ op: { kind: "focus", pane: "p1" } });
  });

  it("splits by dragging a tab to an edge, resizes via the divider, and displays a child terminal beside the leader terminal", async () => {
    await openSplitFlow([formationChild("req", "waiting")]);
    // Open the child tab.
    await $('#formation-flow-list [data-child="req"]').click();
    await expect($('.formation-tabs [data-child="req"]')).toHaveAttribute("aria-selected", "true");

    // Drag the child tab to the right edge of p1.
    const splitChild = layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])]), "p2");
    await mock("formation_panes", splitChild);
    await browser.execute(() => {
      const tab = document.querySelector<HTMLElement>('[data-tab="child:req"]')!;
      const body = document.querySelector<HTMLElement>('.formation-pane[data-pane="p1"] .formation-term')!.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      tab.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: t.left + 10, clientY: t.top + 10 }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: body.right - 10, clientY: body.top + body.height / 2 }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientX: body.right - 10, clientY: body.top + body.height / 2 }));
    });
    await browser.waitUntil(async () => (await count(".formation-pane")) === 2);
    // Leader terminal on the left, child terminal on the right simultaneously.
    await expect($('.formation-pane[data-pane="p1"] .formation-term')).toBeDisplayed();
    await expect($('.formation-pane[data-pane="p2"] .formation-term')).toBeDisplayed();

    // Drag the divider to resize.
    await mock("formation_panes", layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])], [0.3, 0.7]), "p2"));
    await browser.execute(() => {
      const bar = document.querySelector<HTMLElement>("#formation-panes .orca-divider")!;
      const r = bar.getBoundingClientRect();
      bar.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientX: r.left + 3, clientY: r.top + 20 }));
      document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 2, clientX: r.left - 80, clientY: r.top + 20 }));
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 2, clientX: r.left - 80, clientY: r.top + 20 }));
    });
    await browser.waitUntil(async () => (await callsOf("formation_panes")).some((c) => (c as { op?: { kind?: string } | null }).op?.kind === "resize"));
    const resizes = (await callsOf("formation_panes")).filter((c) => (c as { op?: { kind?: string } | null }).op?.kind === "resize");
    expect(resizes.at(-1)).toMatchObject({ op: { kind: "resize", before: "p1", after: "p2" } });
  });

  it("preserves split panes and open tabs when switching to a project or another formation and returning, and prunes ended children", async () => {
    const children = [formationChild("req", "working"), formationChild("api", "working")];
    await openSplitFlow(children, {
      formation_list: formationList([formationEntry("formation"), formationEntry("other")]),
    });
    // Open a child tab and split it to the right.
    await $('#formation-flow-list [data-child="req"]').click();
    await expect($('.formation-tabs [data-child="req"]')).toHaveAttribute("aria-selected", "true");
    await browser.execute(() => document.querySelector<HTMLElement>('[data-tab="child:req"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 })));
    const sideBySide = layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])], [0.4, 0.6]), "p2");
    await mock("formation_panes", sideBySide);
    await $(".menu button:first-child").click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 2);

    // Move to a project, then return to the formation: split panes and open tab stay intact.
    await $(PROJECT).click();
    await expect($("#formation")).not.toBeDisplayed();
    await $(ROW("formation")).click();
    await expect($("#formation")).toBeDisplayed();
    await browser.waitUntil(async () => (await count('.formation-pane[data-pane="p2"] [data-tab="child:req"]')) === 1);
    expect(await count(".formation-pane")).toBe(2);
    expect(await $("#formation-panes").getAttribute("data-multi")).toBe("true");
    expect(await $('.formation-pane[data-pane="p2"]').getAttribute("data-focused")).toBe("true");
    await expect($('.formation-pane[data-pane="p1"] .formation-term')).toBeDisplayed();
    await expect($('.formation-pane[data-pane="p2"] .formation-term')).toBeDisplayed();

    // Move to another formation: the other formation starts with its own single leader pane.
    await mock("formation_children", []);
    await $(ROW("other")).click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 1);
    expect(await count('[data-tab="child:req"]')).toBe(0);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");

    // Return to the first formation: its split panes and open tab are restored.
    await mock("formation_children", children);
    await $(ROW("formation")).click();
    await browser.waitUntil(async () => (await count('.formation-pane[data-pane="p2"] [data-tab="child:req"]')) === 1);
    expect(await count(".formation-pane")).toBe(2);
    expect(await $("#formation-panes").getAttribute("data-multi")).toBe("true");

    // If the child ended while away, returning prunes the dead tab via formation_panes.
    await mock("formation_children", []);
    await $(ROW("other")).click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 1);
    await mock("formation_children", [formationChild("api", "working")]);
    await mock("formation_panes", layout(pane("p1", ["leader"]), "p1"));
    await $(ROW("formation")).click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 1 && (await count('[data-tab="child:req"]')) === 0);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });

  it("forgets the saved split layout and open tabs when a formation is deleted", async () => {
    const children = [formationChild("req", "working")];
    await openSplitFlow(children, {
      formation_list: formationList([formationEntry("formation"), formationEntry("other")]),
      ...timers({ formationFlow: 80, orcaMirror: 80 }),
    });
    await $('#formation-flow-list [data-child="req"]').click();
    await expect($('.formation-tabs [data-child="req"]')).toHaveAttribute("aria-selected", "true");
    await browser.execute(() => document.querySelector<HTMLElement>('[data-tab="child:req"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 })));
    await mock("formation_panes", layout(split("row", [pane("p1", ["leader"]), pane("p2", ["child:req"])]), "p2"));
    await $(".menu button:first-child").click();
    await browser.waitUntil(async () => (await count(".formation-pane")) === 2);

    // Delete `formation` from its row menu.
    await mock("formation_delete", { deleted: true, kept: [], preserved: [] });
    await mock("formation_list", formationList([formationEntry("other")]));
    await browser.execute(() => document.querySelector<HTMLElement>('#formation-list-feed [data-formation="formation"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })));
    await $('.menu button.danger[role="menuitem"]').click();
    await $('.pop[role="alertdialog"] .text-btn.danger').click();
    await browser.waitUntil(async () => (await count(ROW("formation"))) === 0);

    // If a formation of the same name appears again, it starts fresh with one leader pane and no open child tab.
    await mock("formation_list", formationList([formationEntry("formation"), formationEntry("other")]));
    await browser.waitUntil(async () => (await count(ROW("formation"))) === 1);
    await $(ROW("formation")).click();
    await browser.waitUntil(async () => (await count("#formation-flow-list .formation-card")) === 1);
    expect(await count(".formation-pane")).toBe(1);
    expect(await count('[data-tab="child:req"]')).toBe(0);
    await expect($("#formation-tab-leader-main")).toHaveAttribute("aria-selected", "true");
  });
});


// A-37, A-10: files pasted or dropped on the terminal of a child (in the folder the child works in, in its environment) and on the leader's (in its formation's own folder).
describe("orchestration mode: files on the terminals of a formation", () => {
  const TERM = ".formation-term";
  const SHOWN = ".formation-term .orca-term-box:not([hidden]) .xterm-helper-textarea";
  const typed = async (handle: string) => (await callsOf("orca_terminal_input")).filter((c) => (c as { handle: string }).handle === handle).map((c) => (c as { text: string }).text);
  const osc8 = (uri: string, word: string) => "\x1b]8;;" + uri + "\x1b\\" + word + "\x1b]8;;\x1b\\";

  it("puts a pasted image in the folder of a child of this Mac, with no environment, and types its path in that terminal", async () => {
    await openSession([formationChild("api-update", "working")]);
    await browser.waitUntil(async () => (await screenText()).includes("確認します"));
    const attach = await mock("orca_attach_file", { text: "/work/api-update/.orca/drops/shot.png ", bracketed: true });
    const input = await mock("orca_terminal_input", null);
    expect(await fireFiles("paste", SHOWN, [image()])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/api-update", name: "shot.png", data: PNG, environment: null }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_api-update", text: "/work/api-update/.orca/drops/shot.png " }]);
    expect(await callsOf("formation_attach_file")).toEqual([]);
  });

  it("puts a dropped file in the folder of a child of a saved environment, in that environment, and types its quoted path", async () => {
    await openSession([formationChild("api-update", "working", { environment: "mac-studio", path: "/home/me/work/api-update" })]);
    await browser.waitUntil(async () => (await screenText()).includes("確認します"));
    const attach = await mock("orca_attach_file", { text: "'/home/me/work/api-update/.orca/drops/notes.txt' ", bracketed: false });
    const input = await mock("orca_terminal_input", null);
    expect(await fireFiles("dragover", TERM, [note])).toBe(true);
    expect(await fireFiles("drop", TERM, [note])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ path: "/home/me/work/api-update", name: "notes.txt", data: btoa("hello"), environment: "mac-studio" }]);
    await waitForCalls(input);
    expect(await typed("term_api-update")).toEqual(["'/home/me/work/api-update/.orca/drops/notes.txt' "]);
  });

  it("shows the failure of a file that a child's folder refuses, and types nothing", async () => {
    await openSession([formationChild("api-update", "working")]);
    await browser.waitUntil(async () => (await screenText()).includes("確認します"));
    const attach = await mock("orca_attach_file", rejects("SSH の接続先の worktree にはファイルを添付できません"));
    const input = await mock("orca_terminal_input", null);
    await fireFiles("paste", SHOWN, [image()]);
    await waitForCalls(attach);
    await expect($(CARD)).toHaveText("SSH の接続先の worktree にはファイルを添付できません");
    expect(await callsOf(input)).toEqual([]);
  });

  it("puts a pasted image of the leader's terminal in the formation's own folder by formation_attach_file, not in a worktree, and types the path it answers", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"));
    const attach = await mock("formation_attach_file", { text: "/config/formations/formation/drops/shot.png ", bracketed: true });
    const input = await mock("orca_terminal_input", null);
    expect(await fireFiles("paste", SHOWN, [image()])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ name: "formation", file: "shot.png", data: PNG }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_leader_formation", text: "/config/formations/formation/drops/shot.png " }]);
    expect(await callsOf("orca_attach_file")).toEqual([]);
  });

  it("puts a dropped file of the leader's terminal in the folder of its formation, and types its quoted path as it is", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"));
    const attach = await mock("formation_attach_file", { text: "'/config/formations/formation/drops/notes.txt' ", bracketed: false });
    const input = await mock("orca_terminal_input", null);
    expect(await fireFiles("drop", TERM, [note])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ name: "formation", file: "notes.txt", data: btoa("hello") }]);
    await waitForCalls(input);
    expect(await typed("term_leader_formation")).toEqual(["'/config/formations/formation/drops/notes.txt' "]);
  });

  it("shows the failure of a file that the leader's formation refuses, and types nothing", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"));
    const attach = await mock("formation_attach_file", rejects("リーダーがまだ起動していないので、ファイルを添付できません"));
    const input = await mock("orca_terminal_input", null);
    await fireFiles("paste", SHOWN, [image()]);
    await waitForCalls(attach);
    await expect($(CARD)).toHaveText("リーダーがまだ起動していないので、ファイルを添付できません");
    expect(await callsOf(input)).toEqual([]);
  });

  it("refuses a file over 20 MiB on the leader's terminal before it is read, and calls nothing", async () => {
    await boot({ inbox: inbox(), orca_overview: ORCA_LIST(), orca_terminal_read: ["$ claude", "> orchestrator ready"] });
    await openFormation();
    await browser.waitUntil(async () => (await leaderText()).includes("orchestrator ready"));
    const attach = await mock("formation_attach_file", { text: "x ", bracketed: false });
    await fireFiles("drop", TERM, [{ name: "big.bin", type: "application/octet-stream", base64: "", bytes: 20 * 1024 * 1024 + 1 }]);
    await expect($(CARD)).toHaveText("ファイルは 20 MiB までです");
    expect(await callsOf(attach)).toEqual([]);
  });

  // The child's folder is known now, but its links stay as they were: a ⌘+click on a file: link goes to the browser's route (orca_open_url, which refuses it), never to the editor of the development screen.
  it("does not open a file: link of a child's terminal as a file of its folder", async () => {
    const uri = "file:///work/api-update/src/main.rs";
    await openSession([formationChild("api-update", "working")], { orca_terminal_read: ["$ open", osc8(uri, "mainlink")] });
    await browser.waitUntil(async () => (await screenText()).includes("mainlink"));
    const relative = await mock("orca_link_relative", "src/main.rs");
    const open = await mock("orca_open_url", null);
    const at = await browser.execute((text) => {
      const walker = document.createTreeWalker(document.querySelector(".formation-term .orca-term-box:not([hidden]) .xterm-rows")!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const found = node.textContent!.indexOf(text);
        if (found < 0) continue;
        const range = document.createRange();
        range.setStart(node, found);
        range.setEnd(node, found + text.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      throw new Error("no link on the screen");
    }, "mainlink");
    const mouse = (type: string) => browser.execute((t, point) => document.querySelector(".formation-term .orca-term-box:not([hidden]) .xterm-screen")!.dispatchEvent(new MouseEvent(t, { clientX: point.x, clientY: point.y, button: 0, metaKey: true, bubbles: true, cancelable: true })), type, at);
    await mouse("mousemove");
    await browser.pause(100);
    await mouse("mousedown");
    await mouse("mouseup");
    expect(await waitForCalls(open)).toEqual([{ url: uri }]);
    expect(await callsOf(relative)).toEqual([]);
  });
});
