import { callsOf, mock, onceId, orcaRow, orcaWorktree, sendStream, sendTerm, textsOf, timers, waitForCalls, waitForCount } from "../support";
import { claudeTab, openOrca, orcaOverview, sample, selectedTab, selectProject, streamList, worktrees } from "../orca-support";

const studioOnly = { target: "Studio", environments: ["Studio"] };
const sessionOf = (repo: string) => $(`#orca-feed .orca-active[data-session="${claudeTab(repo)}"]`);
const projectTabOf = (repo: string) => $(`#orca-ptabs .orca-ptab[data-project="proj_${repo}"] .orca-ptab-btn`);
const peekText = () => $("#orca-peek-term .orca-term-box:not([hidden]) .xterm-rows").getText();

const rightClick = (repo: string) =>
  browser.execute((session) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    document.querySelector(`#orca-feed .orca-active[data-session="${session}"]`)!.dispatchEvent(event);
    return event.defaultPrevented;
  }, claudeTab(repo));

const pickItem = (label: string) => $(`//div[contains(@class,"menu")]//button[normalize-space()="${label}"]`).click();

async function peekViaMenu(repo: string) {
  const prevented = await rightClick(repo);
  await pickItem("プレビューで覗く");
  return prevented;
}

const trees = () => [...worktrees(), orcaWorktree("example-lib", "feature/x")];

async function openList(repo: string) {
  await expect(sessionOf(repo)).toBeDisplayed();
}

async function openStudio(fixtures: Record<string, unknown> = {}) {
  await openOrca(orcaOverview([], [], studioOnly), fixtures);
  await waitForCalls("orca_stream_open");
  await sendStream(streamList(sample(), worktrees()));
}

describe("orca: peek at a session in a modal (A-40)", () => {
  it("opens the modal for the right clicked session of a project that is not selected, with the head and its terminal mirrored, and leaves the work pane as it was", async () => {
    await openOrca();
    await mock("orca_terminal_read", ["$ claude", "> Fix the parser"]);
    await openList("example-api");
    await expect($("#orca-peek")).not.toBeDisplayed();
    expect(await peekViaMenu("example-api")).toBe(true);
    await expect($("#orca-peek")).toBeDisplayed();
    const icon = await browser.execute(() => {
      const i = document.querySelector<HTMLElement>("#orca-peek-head .orca-ic")!;
      return [i.dataset.status, i.getAttribute("aria-label")];
    });
    expect(icon).toEqual(["question", "入力待ち"]);
    await expect($("#orca-peek-project")).toHaveText("example-api");
    expect(Number(await $("#orca-peek-project").getCSSProperty("font-weight").then((p) => p.value))).toBeGreaterThanOrEqual(700);
    await expect($("#orca-peek-title")).toHaveText("Fix the parser");
    expect((await $("#orca-peek-title").getCSSProperty("text-overflow")).value).toBe("ellipsis");
    await expect($("#orca-peek-env")).not.toBeDisplayed();
    await expect($("#orca-peek-close")).toHaveAttribute("aria-label", "閉じる");
    await expect($("#orca-peek-open")).toHaveText("開く");
    expect(await $("#orca-peek-open").getAttribute("class")).toContain("text-btn");
    const order = await browser.execute(() => ["#orca-peek-icon", "#orca-peek-project", "#orca-peek-title", "#orca-peek-open", "#orca-peek-close"].map((s) => document.querySelector(s)!.getBoundingClientRect().left));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(await browser.execute(() => document.querySelectorAll('#orca-peek [role="tab"], #orca-peek .orca-tabs').length)).toBe(0);
    const gaps = await browser.execute(() => {
      const r = document.getElementById("orca-peek-box")!.getBoundingClientRect();
      return [r.left, r.top, window.innerWidth - r.right, window.innerHeight - r.bottom];
    });
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(24);
    expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_example-api" });
    await browser.waitUntil(async () => (await peekText()).includes("Fix the parser"), { timeoutMsg: "the screen of the session never showed in the modal" });
    await expect(projectTabOf("example-api")).not.toExist();
    await expect(sessionOf("example-api")).toHaveAttribute("aria-pressed", "false");
    await expect(selectedTab()).not.toExist();
    expect(await callsOf("orca_stream_terminal")).toEqual([]);
  });

  it("takes the keys typed with no click, and sends them to the terminal of the modal", async () => {
    await openOrca();
    await mock("orca_terminal_read", ["$"]);
    const input = await mock("orca_terminal_input", null);
    await openList("example-api");
    await peekViaMenu("example-api");
    await browser.waitUntil(async () => (await peekText()).includes("$"), { timeoutMsg: "the screen of the session never showed in the modal" });
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_example-api")).toBe(true);
  });

  it("shows the name of the saved environment in the head, and streams the terminal of a session on it", async () => {
    await openStudio();
    await mock("orca_stream_input", null);
    await openList("example-app");
    expect(await peekViaMenu("example-app")).toBe(true);
    await expect($("#orca-peek")).toBeDisplayed();
    await expect($("#orca-peek-env")).toHaveText("Studio");
    expect(await $("#orca-peek-env").getAttribute("class")).toContain("orca-env");
    const [call] = await waitForCalls("orca_stream_terminal");
    expect(call).toMatchObject({ handle: "term_example-app" });
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await sendTerm({ kind: "snapshot", data: "$ claude\r\n> Write the docs", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await peekText()).includes("Write the docs"), { timeoutMsg: "the streamed screen never showed in the modal" });
    await browser.keys(["1", "Enter"]);
    await browser.waitUntil(async () => (await callsOf("orca_stream_input")).map((c) => (c as { text: string }).text).join("") === "1\r", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf("orca_stream_input")).every((c) => (c as { handle: string }).handle === "term_example-app")).toBe(true);
  });

  it("omits プレビューで覗く on a session of the selected project and on a session with no terminal, and cancels the default menu for both (#2214)", async () => {
    const rows = [orcaRow("example-app", "feat/a", "Write the docs"), orcaRow("example-api", "main", "Fix the parser", { group: "waiting", handle: null })];
    await openOrca(orcaOverview(rows, worktrees()));
    await mock("orca_terminal_read", ["$"]);
    await selectProject("example-app");
    await expect(projectTabOf("example-app")).toHaveAttribute("aria-selected", "true");
    expect(await rightClick("example-app")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).not.toContain("プレビューで覗く");
    await browser.keys("Escape");
    await openList("example-api");
    expect(await rightClick("example-api")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).not.toContain("プレビューで覗く");
    await browser.keys("Escape");
    await expect($("#orca-peek")).not.toBeDisplayed();
    expect(await browser.execute(() => document.querySelectorAll("#orca-peek-term .orca-term-box").length)).toBe(0);
  });

  it("omits プレビューで覗く on a session of a project that the right split pane shows, and keeps it for a project that no pane shows", async () => {
    await openOrca(orcaOverview(sample(), trees()));
    await mock("orca_terminal_read", ["$"]);
    await selectProject("example-app");
    await selectProject("example-api");
    await browser.execute((once) => {
      if (!window.__e2e_once__(once)) return;
      document.querySelector('#orca-ptabs .orca-ptab[data-project="proj_example-api"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    }, onceId());
    await pickItem("右に分割");
    await waitForCount(".orca-gpane", 2);
    await selectProject("example-app");
    await expect(projectTabOf("example-app")).toHaveAttribute("aria-selected", "true");
    await openList("example-api");
    await openList("example-lib");
    expect(await rightClick("example-api")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).not.toContain("プレビューで覗く");
    await browser.keys("Escape");
    expect(await rightClick("example-lib")).toBe(true);
    expect(await textsOf('.menu[role="menu"] button')).toContain("プレビューで覗く");
    await browser.keys("Escape");
    await expect($("#orca-peek")).not.toBeDisplayed();
  });

  it("closes with Escape, keeps the work pane and its terminal as they were, and stops reading the terminal of the modal", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), timers({ orcaMirror: 250 }));
    await mock("orca_terminal_read", ["$"]);
    const input = await mock("orca_terminal_input", null);
    await selectProject("example-app");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    await openList("example-api");
    await peekViaMenu("example-api");
    await expect($("#orca-peek")).toBeDisplayed();
    await browser.waitUntil(async () => (await callsOf("orca_terminal_read")).some((c) => (c as { handle: string }).handle === "term_example-api"), { timeoutMsg: "the terminal of the modal was never read" });
    await browser.execute(() => {
      document.getElementById("orca-peek-box")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect($("#orca-peek")).toBeDisplayed();
    await browser.keys(["Escape"]);
    await expect($("#orca-peek")).not.toBeDisplayed();
    expect(await browser.execute(() => document.getElementById("content")!.inert)).toBe(false);
    expect(await browser.execute(() => (document.activeElement as HTMLElement).dataset.key)).toBe(`tab:${claudeTab("example-api")}`);
    expect(await callsOf(input)).toEqual([]);
    await expect(projectTabOf("example-app")).toHaveAttribute("aria-selected", "true");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    await expect($(".orca-term")).toBeDisplayed();
    await mock("orca_terminal_read", ["$"]);
    await waitForCalls("orca_terminal_read", 2);
    expect((await callsOf("orca_terminal_read")).every((c) => (c as { handle: string }).handle === "term_example-app")).toBe(true);
  });

  it("closes with the cross, and can be opened again for another session", async () => {
    await openOrca(orcaOverview(sample(), trees()));
    await mock("orca_terminal_read", ["$"]);
    await openList("example-api");
    await openList("example-lib");
    await peekViaMenu("example-api");
    await expect($("#orca-peek-project")).toHaveText("example-api");
    await $("#orca-peek-close").click();
    await expect($("#orca-peek")).not.toBeDisplayed();
    await peekViaMenu("example-lib");
    await expect($("#orca-peek")).toBeDisplayed();
    await expect($("#orca-peek-project")).toHaveText("example-lib");
    await expect($("#orca-peek-title")).toHaveText("Opened the pull request.");
    expect((await callsOf("orca_terminal_read")).some((c) => (c as { handle: string }).handle === "term_example-lib")).toBe(true);
  });

  it("closes by itself when the list no longer holds the session", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), timers({ orcaClock: 500, orcaMirror: 250 }));
    await mock("orca_terminal_read", ["$"]);
    await openList("example-api");
    await peekViaMenu("example-api");
    await expect($("#orca-peek")).toBeDisplayed();
    await mock(
      "orca_overview",
      orcaOverview(
        sample().filter((r) => r.repo !== "example-api"),
        worktrees(),
      ),
    );
    await browser.waitUntil(async () => !(await $("#orca-peek").isDisplayed()), { timeoutMsg: "the modal stayed open after its session left the list" });
    await mock("orca_terminal_read", ["$"]);
    await browser.pause(600);
    expect((await callsOf("orca_terminal_read")).every((c) => (c as { handle: string }).handle !== "term_example-api")).toBe(true);
  });

  it("closes the modal with the open button and selects the project and the session, with the terminal in the work pane", async () => {
    await openOrca();
    await mock("orca_terminal_read", ["$ claude", "> Fix the parser"]);
    await openList("example-api");
    await peekViaMenu("example-api");
    await expect($("#orca-peek")).toBeDisplayed();
    await expect(projectTabOf("example-api")).not.toExist();
    await $("#orca-peek-open").click();
    await expect($("#orca-peek")).not.toBeDisplayed();
    await expect(projectTabOf("example-api")).toHaveAttribute("aria-selected", "true");
    await expect(sessionOf("example-api")).toHaveAttribute("aria-pressed", "true");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Fix the parser"));
    await expect($(".orca-term")).toBeDisplayed();
    expect(await browser.execute(() => document.querySelectorAll("#orca-peek-term .orca-term-box").length)).toBe(0);
    await browser.waitUntil(async () => (await $(".orca-term .orca-term-box:not([hidden]) .xterm-rows").getText()).includes("Fix the parser"), { timeoutMsg: "the screen of the session never showed in the work pane" });
  });
});
