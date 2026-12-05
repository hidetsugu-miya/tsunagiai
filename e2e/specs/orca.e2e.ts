
import type { OrcaStarted } from "../../ts/bindings/OrcaStarted";
import { boot, callsOf, claudeReady, chooseAppearance, chooseOption, chooseTheme, copiedTexts, count, fire, fontSettings, holds, huge, image, inbox, isoDate, logged, mock, note, onceId, orcaRow, orcaTerminal, orcaWorktree, PNG, rejects, release, sendStream, sendTerm, setClock, settle, slackLoad, slackThread, slackTs, setDark, stubClipboard, terminalThemes, textsOf, threadMessage, timeline, timelineMessage, timers, waitForCalls, waitForCard, waitForCount, WARN_CARDS, CARD, CARDS } from "../support";
import { ANTIGRAVITY, antigravity, CLAUDE, claudeAgent, claudeTab, created, dragDivider, expectCount, finished, focusWindow, marked, menuItems, noPane, onThisMachine, openOrca, orcaOverview, PANE, pickItem, pickProject, plus, plusIn, pressed, pressPlus, project, projectTab, reply, reread, sample, SCRATCHPAD, screenText, select, selectedTab, selectProject, showAgain, stopped, STOPPED_AT, streamList, studio, tabOf, tabTitles, TERMINAL, twoWorktrees, working, worktrees } from "../orca-support";

const startedRow = () => orcaRow("example-api", "main", "Write the docs", { paneKey: "tab_new:leaf_1", handle: "term_new" });
const createdTerminal = () => orcaTerminal("example-api", "zsh", { handle: "term_new_sh" });
const codex = { id: "codex", name: "Codex", default: false };
const CODEX = "Codex を起動";
const classOf = (selector: string) => browser.execute((s) => document.querySelector(s)!.className, selector);
const setWindowHidden = (hidden: boolean) =>
  browser.execute(
    (id, h) => {
      if (!window.__e2e_once__(id)) return;
      Object.defineProperty(document, "hidden", { get: () => h, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    },
    onceId(),
    hidden,
  );
const waitForReadOf = (read: string, handle: string) =>
  browser.waitUntil(async () => (await callsOf(read)).some((c) => (c as { handle: string }).handle === handle), { timeoutMsg: `${read} never read ${handle}` });
const aMinutePasses = () => {
  const later = new Date(Date.now() + 61_000);
  return setClock(`${isoDate(later)}T${later.toTimeString().slice(0, 8)}`);
};

describe("orca", () => {
  it("shows the count of what needs the user on the sidebar, and the active sessions in the list", async () => {
    await boot({ inbox: inbox(), orca_overview: orcaOverview(sample(), worktrees()) });
    // The count follows the first read, with the screen not shown: the waiting agent only, not the working ones and not the one done before the start.
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    // The two working agents (the one with no pane too) are in the label and mark the icon, not in the count.
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件、作業中 2 件）");
    expect(await marked()).toBe(true);
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    // The list pane always shows the active sessions (A-8); no bell and no search button.
    await expect($("#orca-projects-title")).toHaveText("作業中");
    await expect($("#orca-bell")).not.toExist();
    await expect($("#orca-search-open")).not.toExist();
    expect(await count("#orca-feed .orca-active")).toBe(3);
  });

  it("has no footer, no label of the target and no menu of it at the bottom of the list pane, whatever the read says", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    const absent = () =>
      browser.execute(() => {
        const list = document.getElementById("orca-list")!;
        const last = list.lastElementChild!;
        return {
          gone: ["orca-foot", "orca-status", "orca-target"].filter((id) => document.getElementById(id) !== null),
          prev: last.previousElementSibling?.id ?? null,
          last: last.id,
        };
      });
    // The last two children are the region of the projects that are not running (A-8) and the dock (A-48), pinned at the bottom: none is a footer, label or menu.
    expect(await absent()).toEqual({ gone: [], prev: "orca-stopped", last: "orca-dock" });
    await mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is not running", ...studio }));
    await showAgain();
    await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Orca is not running");
    expect(await absent()).toEqual({ gone: [], prev: "orca-stopped", last: "orca-dock" });
    await mock("orca_overview", orcaOverview([], [], { state: "missing" }));
    await showAgain();
    await expect($(CARD)).toHaveText(expect.stringContaining("orca コマンドが見つかりません"));
    expect(await absent()).toEqual({ gone: [], prev: "orca-stopped", last: "orca-dock" });
  });

  it("makes the header of the list, the bar of a pane and the bar of the file pane a place to drag the window by", async () => {
    await openOrca();
    await expect($("#orca-header")).toHaveAttribute("data-tauri-drag-region");
    await expect($(".orca-tabbar")).toHaveAttribute("data-tauri-drag-region");
    await expect($("#orca-files-bar")).toHaveAttribute("data-tauri-drag-region");
    await expect($("#orca-list-toggle")).not.toHaveAttribute("data-tauri-drag-region");
  });

  it("counts nothing while the agents only work", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await expectCount(0);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 2 件）");
    expect(await marked()).toBe(true);
  });

  it("marks the icon while an agent works, and clears it when none does", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    expect(await marked()).toBe(true);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 1 件）");
    await reread([finished("example-app")]);
    expect(await marked()).toBe(false);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
    await reread([working("example-app")]);
    expect(await marked()).toBe(true);
    await reread([]);
    expect(await marked()).toBe(false);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
  });

  it("does not mark the icon for agents that wait or have stopped", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    await reread([working("example-api", { group: "waiting" }), finished("example-lib"), stopped("example-web"), working("example-app", { status: "failed" })]);
    expect(await marked()).toBe(false);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 4 件）");
  });

  it("clears the mark when a read fails or the command is missing", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    expect(await marked()).toBe(true);
    await mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is not running", environments: [] }));
    await showAgain();
    await expect($(CARD)).toHaveText("読み込めませんでした: Orca is not running");
    expect(await marked()).toBe(false);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
    await mock("orca_overview", orcaOverview([working("example-app")], worktrees()));
    await showAgain();
    await browser.waitUntil(marked, { timeoutMsg: "the mark never came back" });
    await mock("orca_overview", orcaOverview([], [], { state: "missing" }));
    await showAgain();
    await expect($(CARD)).toHaveText(expect.stringContaining("orca コマンドが見つかりません"));
    expect(await marked()).toBe(false);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発");
  });

  it("clears the mark when a read names another target, and marks again from the read of the new one", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees(), { target: "Studio", environments: ["Studio", "Lab"] }));
    expect(await marked()).toBe(true);
    const overview = await mock("orca_overview", orcaOverview([finished("lab-app")], [], { target: "Lab", environments: ["Studio", "Lab"] }));
    await showAgain();
    await waitForCalls(overview);
    expect(await marked()).toBe(false);
    await reread([working("lab-app")], { target: "Lab", environments: ["Studio", "Lab"] });
    expect(await marked()).toBe(true);
  });

  it("marks and clears the icon from the read for the count alone while another screen is shown", async () => {
    await openOrca(orcaOverview([finished("example-lib")], worktrees()));
    expect(await marked()).toBe(false);
    await $("#nav-mail").click();
    await expect($("#orca")).not.toBeDisplayed();
    // The clock reads the count alone once a minute on another screen: a minute later the next tick does.
    const started = await mock("orca_overview", orcaOverview([working("example-app")], worktrees()));
    const at = (ms: number) => {
      const later = new Date(Date.now() + ms);
      return setClock(`${isoDate(later)}T${later.toTimeString().slice(0, 8)}`);
    };
    await at(61_000);
    expect(await waitForCalls(started)).toEqual([{ scope: "badge", target: null }]);
    await browser.waitUntil(marked, { timeoutMsg: "the icon was never marked by the read for the count" });
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 1 件）");
    const ended = await mock("orca_overview", orcaOverview([finished("example-app")], worktrees()));
    await at(130_000);
    expect(await waitForCalls(ended)).toEqual([{ scope: "badge", target: null }]);
    await browser.waitUntil(async () => !(await marked()), { timeoutMsg: "the mark was never cleared by the read for the count" });
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
  });

  it("does not count what had finished before the start, or stopped with Esc", async () => {
    await openOrca(orcaOverview([working("example-app"), finished("example-lib"), stopped("example-web")], worktrees()));
    await expectCount(0);
    await reread([working("example-app"), finished("example-lib"), stopped("example-web")]);
    await expectCount(0);
  });

  it("counts an agent that goes from working to done", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await reread([finished("example-app"), working("example-api")]);
    await expectCount(1);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件、作業中 1 件）");
  });

  it("counts an agent that appears in a later read already done", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    await reread([working("example-app"), finished("example-lib")]);
    await expectCount(1);
  });

  it("counts an interrupted agent and a failed one", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await reread([stopped("example-app"), working("example-api", { status: "failed" })]);
    await expectCount(2);
  });

  it("counts a waiting agent and a stopped one together, and a waiting one with no pane", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api", { group: "waiting" })], worktrees()));
    await expectCount(1);
    await reread([finished("example-app"), working("example-api", { group: "waiting" }), working("example-web", { group: "waiting", paneKey: null, handle: null })]);
    await expectCount(3);
  });

  it("counts an agent that was stopped in the read before too, when its stop time is newer", async () => {
    // The work began and stopped between two reads: both reads show it stopped, and only its time (`atMs`) differs.
    await openOrca(orcaOverview([finished("example-app")], worktrees()));
    await expectCount(0);
    await reread([finished("example-app", { atMs: STOPPED_AT + 15_000 })]);
    await expectCount(1);
    // The same time again is the same stop: the notice is not counted twice.
    await reread([finished("example-app", { atMs: STOPPED_AT + 15_000 })]);
    await expectCount(1);
  });

  it("gives a stopped agent no notice while its stop time stays the same", async () => {
    await openOrca(orcaOverview([finished("example-app")], worktrees()));
    await reread([finished("example-app")]);
    await expectCount(0);
    await reread([finished("example-app", { atMs: STOPPED_AT - 15_000 })]);
    await expectCount(0);
  });

  it("gives an agent with no pane no notice when it stops", async () => {
    await openOrca(orcaOverview([working("example-app", { paneKey: null, handle: null })], worktrees()));
    await reread([finished("example-app", { paneKey: null, handle: null })]);
    await expectCount(0);
  });

  it("drops the notice when the session is opened on the screen", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await reread([finished("example-app"), finished("example-api")]);
    await expectCount(2);
    await select("example-app");
    await expectCount(1);
    // The session stays done, and is not noticed again by the next read.
    await reread([finished("example-app"), finished("example-api")]);
    await expectCount(1);
  });

  it("drops the notice of another AI's session when its terminal tab is opened on the screen", async () => {
    await openOrca(orcaOverview([working("example-app", { agent: "codex" }), working("example-api")], worktrees()));
    await reread([finished("example-app", { agent: "codex" }), finished("example-api")]);
    await expectCount(2);
    await $('#orca-feed .orca-active[data-session="orca:term_example-app"]').click();
    await expectCount(1);
  });

  it("gives no notice to the session shown when it finishes", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await select("example-app");
    await reread([finished("example-app"), working("example-api")]);
    await expectCount(0);
  });

  it("keeps the notice of a session finished while the window is hidden, and drops it when the window shows", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    await select("example-app");
    await setWindowHidden(true);
    await reread([finished("example-app")]);
    await expectCount(1);
    await setWindowHidden(false);
    await expectCount(0);
  });

  it("drops the notice when the agent runs again, or leaves the list", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await reread([finished("example-app"), finished("example-api")]);
    await expectCount(2);
    await reread([working("example-app"), finished("example-api")]);
    await expectCount(1);
    await reread([working("example-app")]);
    await expectCount(0);
    // It stops again: a new notice.
    await reread([finished("example-app")]);
    await expectCount(1);
  });

  it("does not drop the notices when a read fails, and drops them when the command is missing", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees()));
    await reread([finished("example-app")]);
    await expectCount(1);
    await mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is not running", environments: [] }));
    await showAgain();
    await expect($(CARD)).toHaveText("読み込めませんでした: Orca is not running");
    await expectCount(1);
    await mock("orca_overview", orcaOverview([], [], { state: "missing" }));
    await showAgain();
    await expect($(CARD)).toHaveText(expect.stringContaining("orca コマンドが見つかりません"));
    await expectCount(0);
  });

  it("drops the notices when a read names another target, and takes the first read of the new target as the base", async () => {
    await openOrca(orcaOverview([working("example-app")], worktrees(), { target: "Studio", environments: ["Studio", "Lab"] }));
    await reread([finished("example-app")], { target: "Studio", environments: ["Studio", "Lab"] });
    await expectCount(1);
    const overview = await mock("orca_overview", orcaOverview([finished("lab-app")], [], { target: "Lab", environments: ["Studio", "Lab"] }));
    await showAgain();
    await waitForCalls(overview);
    await expect($("#orca-feed .spin")).not.toExist();
    await expectCount(0);
  });

  it("gives no new notice to a stopped agent that left the list for a read and comes back stopped", async () => {
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()));
    await reread([finished("example-app"), working("example-api")]);
    await expectCount(1);
    // It leaves the list: its notice goes, and the app remembers that it was stopped.
    await reread([working("example-api")]);
    await expectCount(0);
    await reread([finished("example-app"), working("example-api")]);
    await expectCount(0);
    // A pane the app never saw stopped still has a notice when it first appears stopped.
    await reread([finished("example-app"), working("example-api"), finished("example-lib")]);
    await expectCount(1);
  });

  it("drops the notices when a read names another target than the one held, and takes that read as the base", async () => {
    const environments = ["Studio", "Lab"];
    await openOrca(orcaOverview([working("example-app")], worktrees(), { target: "Studio", environments }));
    await reread([finished("example-app")], { target: "Studio", environments });
    await expectCount(1);
    // The target changed without the card (for example the saved one was changed): the rows of the other target are only the base.
    await reread([finished("lab-app")], { target: "Lab", environments });
    await expectCount(0);
    await reread([finished("lab-app"), finished("lab-lib")], { target: "Lab", environments });
    await expectCount(1);
  });

  it("keeps the notice of a session that finished while another screen is shown, until the Orca screen shows it", async () => {
    const rootTs = slackTs(60, 1);
    const messages = [timelineMessage(rootTs, "Alice Example", "dev-billing", "Please review the deploy notes.", { replyCount: 0 })];
    await openOrca(orcaOverview([working("example-app"), working("example-api")], worktrees()), { slack_load: slackLoad, slack_timeline: timeline(messages), claude_status: claudeReady });
    await mock("slack_thread", slackThread([threadMessage(rootTs, "Alice Example", "Please review the deploy notes.")]));
    await select("example-app");
    await $("#nav-slack").click();
    await expect($("#orca")).not.toBeDisplayed();
    await waitForCount("#slack-feed .feed-row", 1);
    await $("#slack-feed .feed-open").click();
    await waitForCount("#st-msgs .st-msg", 1);
    // The Orca tab of the thread reads the list when it opens, and that read finds the selected session done.
    const overview = await mock("orca_overview", orcaOverview([finished("example-app"), working("example-api")], worktrees()));
    await $("#reply-tab-orca").click();
    await waitForCalls(overview);
    await expectCount(1);
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await expectCount(0);
  });

  it("has the list on the left with a header of 32px level with the row of project tabs, the divider, and an empty work pane at the start", async () => {
    await openOrca();
    const box = await browser.execute(() => {
      const r = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        listRight: r("#orca-list").right,
        splitLeft: r("#orca-split").left,
        splitRight: r("#orca-split").right,
        workLeft: r("#orca-work").left,
        share: r("#orca-list").width / r("#orca").width,
        header: r("#orca-header").height,
        tabs: r(".orca-tabbar").height,
        tabsRight: r(".orca-tabs").right,
        barRight: r(".orca-tabbar").right,
        plusLeft: r(".orca-plus").left,
        plusRight: r(".orca-plus").right,
        plusHeight: r(".orca-plus").height,
        headerTop: r("#orca-header").top,
        tabsTop: r(".orca-tabbar").top,
        projectsTop: r("#orca-ptabbar").top,
        projectsBottom: r("#orca-ptabbar").bottom,
        projectsHeight: r("#orca-ptabbar").height,
        buttons: [...document.querySelectorAll("#orca-header button")].map((b) => b.getBoundingClientRect().height),
      };
    });
    expect(box.listRight).toBeLessThanOrEqual(box.splitLeft + 1);
    expect(box.splitRight).toBeLessThanOrEqual(box.workLeft + 1);
    expect(box.share).toBeCloseTo(0.19, 2);
    expect(box.header).toBe(44);
    expect(box.tabs).toBe(44);
    // A-57: the row of project tabs is level with the header of the list, and the tab bar of the sessions is the row under it.
    expect(box.projectsHeight).toBe(44);
    expect(box.projectsTop).toBe(box.headerTop);
    expect(box.tabsTop).toBe(box.projectsBottom);
    expect(box.buttons).toEqual([28]);
    // No label, no 「新規」 and no reload button: the button of the list (A-23) is the only one in the header.
    expect(await count("#orca-heading")).toBe(0);
    expect(await count("#orca-new")).toBe(0);
    expect(await count("#orca-refresh")).toBe(0);
    const order = await browser.execute(() => [...document.querySelectorAll("#orca-header button")].map((b) => b.id));
    expect(order).toEqual(["orca-list-toggle"]);
    // The plus is in the tab bar, after the strip of tabs (the button that opens the list is before the strip, and hidden while the list is open); it is a menu button, and waits for a project.
    await expect($(".orca-plus")).toHaveAttribute("aria-label", "セッションを始める");
    await expect($(".orca-plus")).toHaveAttribute("aria-haspopup", "menu");
    await expect($(".orca-plus")).toBeDisabled();
    expect(box.plusHeight).toBe(28);
    expect(box.plusLeft).toBeGreaterThanOrEqual(box.tabsRight - 1);
    expect(box.plusRight).toBeLessThanOrEqual(box.barRight);
    const barOrder = await browser.execute(() => [...document.querySelector(".orca-tabbar")!.children].map((e) => e.className));
    expect(barOrder).toEqual(["icon-btn list-toggle", "orca-tabs", "icon-btn orca-plus"]);
    // Nothing selected: no tab, no terminal, and a line that says what to do.
    expect(await count(".orca-tabs .orca-tab")).toBe(0);
    await expect($(".orca-term")).not.toBeDisplayed();
    await expect($(".orca-empty")).toHaveText("プロジェクトを選んでください");
    // No composer on this screen.
    expect(await count("#orca-input")).toBe(0);
  });

  it("selects a session with a click and shows its tab as a terminal, mirrored from this machine", async () => {
    await openOrca(orcaOverview(sample(), [...worktrees(), orcaWorktree("example-lib", "feature/x")]));
    const read = await mock("orca_terminal_read", ["$ claude", "> Write the docs"]);
    await select("example-app");
    expect(await pressed("example-app")).toBe("true");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    await expect($(".orca-term")).toBeDisplayed();
    expect((await waitForCalls(read))[0]).toEqual({ handle: "term_example-app" });
    await browser.waitUntil(async () => (await screenText()).includes("Write the docs"), { timeoutMsg: "the screen of the session never showed" });
    // This machine has no stream.
    expect(await callsOf("orca_stream_terminal")).toEqual([]);
    // Another session takes the selection and its terminal.
    await mock("orca_terminal_read", ["$"]);
    await select("example-lib");
    expect(await pressed("example-app")).toBe("false");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Opened the pull request."));
    expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_example-lib" });
  });

  it("says a session with no terminal has none, and reads nothing for it", async () => {
    await openOrca(orcaOverview([orcaRow("example-app", "feat/a", "Write the docs", { handle: null })], worktrees()), timers({ orcaMirror: 200 }));
    await select("example-app");
    await expect($(".orca-empty")).toHaveText("このセッションのターミナルはありません");
    await expect($(".orca-term")).not.toBeDisplayed();
    await browser.pause(350);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
  });

  it("is enabled by a selected project, and opens a menu of the icons of 「ターミナルを開く」 and 「スクラッチパッド」 above 「Claude を起動」", async () => {
    await openOrca();
    await expect($(".orca-plus")).toBeDisabled();
    await pickProject("example-api");
    await expect($(".orca-plus")).toBeEnabled();
    await pressPlus();
    await expect($('.menu[role="menu"] > .orca-start-project')).toHaveText("example-api");
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE]);
    // The project switcher row is at the top, then a line, then the two icons only (no text), then a line, and Claude under it.
    expect(await textsOf(".menu-icons button")).toEqual(["", ""]);
    expect(await count('.menu[role="menu"] > .orca-start-project + [role="separator"] + .menu-icons + [role="separator"] + button')).toBe(1);
    expect(await count('.menu-icons button[role="menuitem"]')).toBe(2);
    // Each action item draws its own icon in place of the dot.
    expect(await count('.menu[role="menu"] button:not(.orca-start-project) svg')).toBe(3);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    // Only the Claude icon is in the Claude color; the other two keep the color of the line.
    const colors = await browser.execute(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--claude)";
      document.body.append(probe);
      const claude = getComputedStyle(probe).color;
      probe.remove();
      return { claude, icons: [...document.querySelectorAll('.menu[role="menu"] button:not(.orca-start-project) svg')].map((svg) => getComputedStyle(svg).color) };
    });
    expect(colors.icons[0]).not.toBe(colors.claude);
    expect(colors.icons[1]).not.toBe(colors.claude);
    expect(colors.icons[2]).toBe(colors.claude);
    await expect($(".orca-plus")).toHaveAttribute("aria-expanded", "true");
    // Escape closes it, and nothing was started.
    await browser.keys("Escape");
    await expect($(".menu")).not.toExist();
    expect(await callsOf("orca_start")).toHaveLength(0);
    expect(await callsOf("orca_terminal_create")).toHaveLength(0);
  });

  it("shows the name of an icon of the plus as a tooltip, and starts a terminal from the icon", async () => {
    await openOrca();
    await pickProject("example-api");
    await pressPlus();
    // The window has no pointer to put over the icon, so the mouseover that the tooltip listens for is dispatched, once.
    await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('.menu-icons button[aria-label="スクラッチパッド"]')!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })), onceId());
    await expect($(".tooltip")).toBeDisplayed();
    await expect($(".tooltip")).toHaveText(SCRATCHPAD);
    const create = await mock("orca_terminal_create", created);
    await pickItem(TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
    await expect($(".menu")).not.toExist();
  });

  it("lists the AI CLIs of the place under the line, Claude first with its color and the others with the general icon, and no line when nothing failed", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity, claudeAgent] });
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, ANTIGRAVITY]);
    expect(await count('.menu[role="menu"] > .menu-icons + [role="separator"] + button')).toBe(1);
    expect(await count('.menu[role="menu"] button:not(.orca-start-project) svg')).toBe(4);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    const colors = await browser.execute(() => {
      const probe = document.createElement("i");
      probe.style.color = "var(--claude)";
      document.body.append(probe);
      const claude = getComputedStyle(probe).color;
      probe.remove();
      return { claude, icons: [...document.querySelectorAll('.menu[role="menu"] button:not(.orca-start-project) svg')].map((svg) => getComputedStyle(svg).color) };
    });
    expect(colors.icons[2]).toBe(colors.claude);
    expect(colors.icons[3]).not.toBe(colors.claude);
    expect(await count(".menu-empty")).toBe(0);
    expect(await callsOf("orca_agent_launch")).toHaveLength(0);
    expect(await callsOf("orca_start")).toHaveLength(0);
  });

  it("has no row of Claude when the place does not list it, and no row at all when it lists none", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity] });
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, ANTIGRAVITY]);
    await browser.keys("Escape");
    await mock("orca_agents_installed", []);
    await aMinutePasses();
    await showAgain();
    await waitForCalls("orca_agents_installed");
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD]);
    // Nothing was listed and nothing failed: no line says so, and no separator follows the icons.
    expect(await count(".menu-empty")).toBe(0);
    expect(await count('.menu[role="menu"] > .menu-icons + [role="separator"]')).toBe(0);
  });

  it("starts another AI CLI with orca_agent_launch, once, in the one worktree, with the target the screen shows", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio), { orca_agents_installed: [claudeAgent, antigravity] });
    const launch = await mock("orca_agent_launch", noPane);
    const start = await mock("orca_start", noPane);
    await plus("example-api", ANTIGRAVITY);
    expect(await waitForCalls(launch)).toEqual([{ path: "/work/example-api", agent: "antigravity", environment: "Studio" }]);
    expect(await callsOf(start)).toHaveLength(0);
    await expect($(".orca-dest-pop")).not.toExist();
    await expect($(".toast")).toHaveText("セッションを始めました。Orca の画面で開けます。");
    await expect($(".orca-plus")).toBeEnabled();
    expect(await callsOf(launch)).toHaveLength(1);
  });

  it("asks which worktree when the project has several before it starts another AI CLI", async () => {
    await openOrca(orcaOverview(sample(), twoWorktrees()), { orca_agents_installed: [antigravity] });
    const launch = await mock("orca_agent_launch", noPane);
    await plusIn("example-app", ANTIGRAVITY, "/work/example-app-b");
    expect(await waitForCalls(launch)).toEqual([{ path: "/work/example-app-b", agent: "antigravity", environment: null }]);
  });

  it("follows what another AI CLI started as a plain terminal, by its handle, and keeps the plus disabled meanwhile", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity] });
    const launch = await mock("orca_agent_launch", created);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", ANTIGRAVITY);
    await waitForCalls(launch);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await expect($(".orca-plus")).toBeDisabled();
    const read = await mock("orca_terminal_read", ["$ antigravity"]);
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [createdTerminal()] }));
    await showAgain();
    await waitForReadOf(read, "term_new_sh");
    await expect($('.orca-tabs [data-tab="orca:term_new_sh"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
  });

  it("follows what another AI CLI started as a Claude row when the list holds it as one", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity] });
    const launch = await mock("orca_agent_launch", reply);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", ANTIGRAVITY);
    await waitForCalls(launch);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await mock("orca_overview", orcaOverview([...sample(), startedRow()], worktrees()));
    await showAgain();
    await expect($('.orca-tabs [data-tab="claude:tab_new:leaf_1"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("follows what another AI CLI started as a row of that AI, whose tab is a terminal tab of its handle", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity] });
    const launch = await mock("orca_agent_launch", reply);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", ANTIGRAVITY);
    await waitForCalls(launch);
    await mock("orca_terminal_read", ["$ antigravity"]);
    await mock("orca_overview", orcaOverview([...sample(), { ...startedRow(), agent: "antigravity" }], worktrees()));
    await showAgain();
    await expect($('.orca-tabs [data-tab="orca:term_new"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    expect(await count('.orca-tabs [data-tab="claude:tab_new:leaf_1"]')).toBe(0);
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("shows a row of another AI than Claude, or of no known AI, as a terminal tab and not as a Claude session", async () => {
    const rows = [orcaRow("example-app", "feat/a", "Write the docs", { agent: "codex" }), orcaRow("example-app", "feat/a", "Ask the cat", { agent: null, handle: "term_none", paneKey: "tab_none:leaf_1" })];
    await openOrca(orcaOverview(rows, worktrees()));
    await mock("orca_terminal_read", ["$ codex"]);
    await selectProject("example-app");
    expect(await tabTitles()).toEqual(["Write the docs", "Ask the cat"]);
    await expect(tabOf("orca:term_example-app")).toBeDisplayed();
    await expect(tabOf("orca:term_none")).toBeDisplayed();
    expect(await count('.orca-tabs [data-tab^="claude:"]')).toBe(0);
  });

  it("shows the message on a card when starting another AI CLI fails, and can be pressed again", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: [antigravity] });
    const launch = await mock("orca_agent_launch", rejects("Unknown TUI agent: antigravity"));
    await plus("example-app", ANTIGRAVITY);
    await waitForCalls(launch);
    await expect($(CARD)).toHaveText("Unknown TUI agent: antigravity");
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    await mock("orca_agent_launch", noPane);
    await pressPlus();
    await pickItem(ANTIGRAVITY);
    expect(await waitForCalls(launch)).toEqual([{ path: "/work/example-app", agent: "antigravity", environment: null }]);
  });

  it("says on a card only that the AI CLIs could not be read, and keeps the two icons, with no row of an AI CLI and no line in the menu", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: rejects("orca agent installed: 読めません") });
    await expect($(CARD)).toHaveText("orca agent installed: 読めません");
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD]);
    expect(await count(".menu .menu-empty")).toBe(0);
    expect(await count(".menu .menu-icons")).toBe(1);
    // The icons work as always.
    const create = await mock("orca_terminal_create", noPane);
    await pickItem(TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
  });

  it("reads the AI CLIs of this machine and of the saved environment that is the target, each once, and gives a project the list of its own place", async () => {
    // example-api is a project of Studio; example-app is on this machine.
    await openOrca(onThisMachine(orcaOverview(sample(), worktrees(), studio), "example-app"));
    const read = await mock("orca_agents_installed", holds);
    await aMinutePasses();
    await showAgain();
    // This machine's first, then the target's; the clock asks for no more.
    expect(await waitForCalls(read, 2)).toEqual([{ environment: null }, { environment: "Studio" }]);
    await release(read, [claudeAgent, antigravity]);
    await release(read, [claudeAgent, codex]);
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, CODEX]);
    await browser.keys("Escape");
    await pickProject("example-app");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, ANTIGRAVITY]);
  });

  it("opens the menu of a place whose AI CLIs were never read only when the read ends", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: holds });
    await waitForCalls("orca_agents_installed");
    await pickProject("example-api");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector<HTMLElement>(".orca-plus")!.click(), onceId());
    await settle();
    await expect($(".menu")).not.toExist();
    await release("orca_agents_installed", [antigravity]);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, ANTIGRAVITY]);
    // One read served the wait: the press did not ask again.
    expect(await callsOf("orca_agents_installed")).toHaveLength(1);
  });

  it("does not open the menu that waited when another project was selected meanwhile", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: holds });
    await waitForCalls("orca_agents_installed");
    await pickProject("example-api");
    await browser.execute((id) => window.__e2e_once__(id) && document.querySelector<HTMLElement>(".orca-plus")!.click(), onceId());
    await pickProject("example-app");
    await release("orca_agents_installed", [antigravity]);
    await settle();
    await expect($(".menu")).not.toExist();
  });

  it("reads the AI CLIs when the screen is shown, and neither by the clock nor while another screen is shown, nor again within a minute", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), timers({ orcaClock: 250 }));
    await waitForCalls("orca_agents_installed");
    // The clock reads the list a few times: no read of the AI CLIs comes with it.
    await browser.pause(650);
    expect(await callsOf("orca_agents_installed")).toEqual([{ environment: null }]);
    await $("#nav-mail").click();
    await browser.pause(650);
    expect(await callsOf("orca_agents_installed")).toHaveLength(1);
    // Shown again within the minute: the list that was read is trusted.
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await settle();
    expect(await callsOf("orca_agents_installed")).toHaveLength(1);
    // A minute later it is read again.
    await $("#nav-mail").click();
    await aMinutePasses();
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    expect(await waitForCalls("orca_agents_installed", 2)).toEqual([{ environment: null }, { environment: null }]);
  });

  it("reads again at once when the screen is shown after a list that could not be read", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: rejects("orca agent installed: 読めません") });
    await waitForCalls("orca_agents_installed");
    await mock("orca_agents_installed", [antigravity]);
    await showAgain();
    await waitForCalls("orca_agents_installed");
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, ANTIGRAVITY]);
  });

  it("drops a read of the AI CLIs that ends after the screen was left, and reads again when the screen is shown", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_agents_installed: holds });
    await waitForCalls("orca_agents_installed");
    await $("#nav-mail").click();
    await release("orca_agents_installed", rejects("読み込めません"));
    await settle();
    // Nothing is shown for it: no card.
    expect(await count("#error-cards .error-card")).toBe(0);
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await waitForCalls("orca_agents_installed", 2);
    await release("orca_agents_installed", [antigravity]);
    await pickProject("example-api");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, ANTIGRAVITY]);
  });

  it("starts Claude at once in the one worktree of the selected project, with no prompt and the target the screen shows", async () => {
    await openOrca();
    const start = await mock("orca_start", noPane);
    const create = await mock("orca_terminal_create", noPane);
    await plus("example-api", CLAUDE);
    // One worktree: no dialog.
    expect(await waitForCalls(start)).toEqual([{ path: "/work/example-api", environment: null }]);
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await callsOf(create)).toHaveLength(0);
    // Orca named neither its pane nor its terminal: nothing can be followed, and the plus starts another.
    await expect($(".toast")).toHaveText("セッションを始めました。Orca の画面で開けます。");
    await expect($(".orca-plus")).toBeEnabled();
    await expect($(".toast .spin")).not.toExist();
    await plus("example-app", CLAUDE);
    expect(await waitForCalls(start, 2)).toEqual([
      { path: "/work/example-api", environment: null },
      { path: "/work/example-app", environment: null },
    ]);
  });

  it("opens a terminal at once in the one worktree of the selected project, with the target the screen shows", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    const start = await mock("orca_start", noPane);
    const create = await mock("orca_terminal_create", noPane);
    await plus("example-api", TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: "Studio" }]);
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await callsOf(start)).toHaveLength(0);
    await expect($(".toast")).toHaveText("セッションを始めました。Orca の画面で開けます。");
  });

  it("asks which worktree when the project has several, narrowed to that project's, and starts in the one picked", async () => {
    await openOrca(orcaOverview(sample(), twoWorktrees()));
    const start = await mock("orca_start", noPane);
    const create = await mock("orca_terminal_create", noPane);
    await plus("example-app", CLAUDE);
    const pop = $(".orca-dest-pop");
    await expect(pop).toBeDisplayed();
    // Only the worktrees of the selected project, not example-api's.
    expect(await textsOf(".orca-dest-pop button b")).toEqual(["example-app", "example-app"]);
    expect(await textsOf(".orca-dest-pop button span")).toEqual(["feat/a", "feat/b"]);
    expect(await callsOf(start)).toHaveLength(0);
    await $('.orca-dest-pop button[data-path="/work/example-app-b"]').click();
    await expect(pop).not.toExist();
    expect(await waitForCalls(start)).toEqual([{ path: "/work/example-app-b", environment: null }]);
    expect(await callsOf(create)).toHaveLength(0);
    // The same dialog serves the terminal.
    await plusIn("example-app", TERMINAL, "/work/example-app");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", environment: null }]);
  });

  it("narrows the worktrees of the plus with a filter, in two-line rows", async () => {
    await openOrca(orcaOverview(sample(), twoWorktrees()));
    await plus("example-app", CLAUDE);
    const pop = $(".orca-dest-pop");
    await expect(pop).toHaveAttribute("role", "dialog");
    const filter = $('.orca-dest-pop input[aria-label="worktree を絞り込む"]');
    await expect(filter).toBeFocused();
    // A row has the repository on its first line and the branch on its second.
    expect(await textsOf(".orca-dest-pop button b")).toEqual(["example-app", "example-app"]);
    expect(await textsOf(".orca-dest-pop button span")).toEqual(["feat/a", "feat/b"]);
    // Case-insensitive, on `{repo} ・ {branch}`.
    await filter.setValue("B");
    expect(await textsOf(".orca-dest-pop button span")).toEqual(["feat/b"]);
    await filter.setValue("app ・ FEAT/A");
    expect(await textsOf(".orca-dest-pop button span")).toEqual(["feat/a"]);
    await filter.setValue("zzz");
    await expect(pop).toHaveText(expect.stringContaining("該当する worktree がありません"));
    expect(await textsOf(".orca-dest-pop button")).toEqual([]);
  });

  it("shows the message when a launch or a new terminal fails, keeps the selection, and can be pressed again", async () => {
    await openOrca();
    const start = await mock("orca_start", rejects("Worktree not found"));
    await plus("example-app", CLAUDE);
    await waitForCalls(start);
    await expect($(CARD)).toHaveText("Worktree not found");
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    const create = await mock("orca_terminal_create", rejects("起動先の worktree が見つかりません。一覧を読み直してください"));
    await pressPlus();
    await pickItem(TERMINAL);
    await waitForCalls(create);
    // A text that differs makes a second card, put above the first.
    await expect($$(CARD)[0]).toHaveText("起動先の worktree が見つかりません。一覧を読み直してください");
    expect(await textsOf(CARD)).toEqual(["起動先の worktree が見つかりません。一覧を読み直してください", "Worktree not found"]);
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
  });

  it("disables the plus while a launch or a new terminal is on its way", async () => {
    await openOrca();
    const start = await mock("orca_start", holds);
    await plus("example-app", CLAUDE);
    await waitForCalls(start);
    await expect($(".orca-plus")).toBeDisabled();
    await release(start, noPane);
    await expect($(".orca-plus")).toBeEnabled();
    expect(await callsOf(start)).toHaveLength(1);
    const create = await mock("orca_terminal_create", holds);
    await pressPlus();
    await pickItem(TERMINAL);
    await waitForCalls(create);
    await expect($(".orca-plus")).toBeDisabled();
    await release(create, noPane);
    await expect($(".orca-plus")).toBeEnabled();
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("follows the session it started: keeps the selection, waits for its row, starts no second one meanwhile, then selects its tab and shows its terminal", async () => {
    // The 4 seconds of a toast are 300 ms here, so the wait for a timer that must not hide the note is short.
    const TOAST = 300;
    await openOrca(undefined, timers({ toast: TOAST }));
    const start = await mock("orca_start", reply);
    // The read after the launch does not hold the session yet.
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", CLAUDE);
    await waitForCalls(start);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await expect($(".toast .spin")).toBeDisplayed();
    await expect($(".orca-plus")).toBeDisabled();
    // The note is at the bottom right and no timer hides it: it is still there after the 4 seconds of a toast.
    await browser.pause(TOAST * 1.2);
    await expect($(".toast")).toBeDisplayed();
    // The project stays selected while the session is waited for.
    await expect(projectTab("example-api")).toHaveAttribute("aria-selected", "true");
    // The row appears in a later read: its project and tab are selected, and its terminal shows.
    const read = await mock("orca_terminal_read", ["$"]);
    await mock("orca_overview", orcaOverview([...sample(), startedRow()], worktrees()));
    await showAgain();
    await waitForReadOf(read, "term_new");
    await expect($(".toast")).not.toBeDisplayed();
    await expect(projectTab("example-api")).toHaveAttribute("aria-selected", "true");
    await expect($('.orca-tabs [data-tab="claude:tab_new:leaf_1"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-plus")).toBeEnabled();
    expect(await callsOf(start)).toHaveLength(1);
  });

  it("finds the row of the session it started by the handle when the launch gave no pane key", async () => {
    await openOrca();
    const start = await mock("orca_start", { paneKey: null, handle: "term_new" } satisfies OrcaStarted);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", CLAUDE);
    await waitForCalls(start);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await mock("orca_overview", orcaOverview([...sample(), startedRow()], worktrees()));
    await showAgain();
    await expect($('.orca-tabs [data-tab="claude:tab_new:leaf_1"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("follows the terminal it opened: waits for its tab, then selects it and mirrors it", async () => {
    await openOrca();
    const create = await mock("orca_terminal_create", created);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await expect($(".orca-plus")).toBeDisabled();
    // The terminal appears in a later read: it is a plain terminal, so its tab is selected and its screen shows.
    const read = await mock("orca_terminal_read", ["$ pwd"]);
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [createdTerminal()] }));
    await showAgain();
    await waitForReadOf(read, "term_new_sh");
    await expect($(".toast")).not.toBeDisplayed();
    await expect(projectTab("example-api")).toHaveAttribute("aria-selected", "true");
    await expect($('.orca-tabs [data-tab="orca:term_new_sh"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-plus")).toBeEnabled();
    expect(await callsOf(create)).toHaveLength(1);
  });

  it("selects the terminal it opened in a saved environment from the streamed list", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    const create = await mock("orca_terminal_create", created);
    await plus("example-api", TERMINAL);
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: "Studio" }]);
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    await sendStream(streamList(sample(), worktrees(), [createdTerminal()]));
    await expect($('.orca-tabs [data-tab="orca:term_new_sh"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("selects the terminal of a saved environment that the streamed list held before the reply came", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    const create = await mock("orca_terminal_create", holds);
    await plus("example-api", TERMINAL);
    await waitForCalls(create);
    // The list with the new terminal comes first, and no event comes after the reply.
    await sendStream(streamList(sample(), worktrees(), [createdTerminal()]));
    await release(create, created);
    await expect($('.orca-tabs [data-tab="orca:term_new_sh"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
  });

  it("drops the wait for a terminal of a saved environment after 30 seconds, with no streamed list", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    const create = await mock("orca_terminal_create", created);
    await plus("example-api", TERMINAL);
    await waitForCalls(create);
    await expect($(".toast")).toBeDisplayed();
    await expect($(".orca-plus")).toBeDisabled();
    const later = new Date(Date.now() + 31_000);
    await setClock(`${isoDate(later)}T${later.toTimeString().slice(0, 8)}`);
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
  });

  it("keeps the note of the wait on another screen, and hides it when the wait ends there", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    const create = await mock("orca_terminal_create", created);
    await plus("example-api", TERMINAL);
    await waitForCalls(create);
    await $("#nav-mail").click();
    await expect($("#orca")).not.toBeDisplayed();
    await expect($(".toast")).toHaveText("セッションを始めました。一覧に現れるのを待っています…");
    const later = new Date(Date.now() + 31_000);
    await setClock(`${isoDate(later)}T${later.toTimeString().slice(0, 8)}`);
    await expect($(".toast")).not.toBeDisplayed();
  });

  it("drops the wait when the user selects another project", async () => {
    await openOrca();
    const start = await mock("orca_start", reply);
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await plus("example-api", CLAUDE);
    await waitForCalls(start);
    await expect($(".toast")).toBeDisplayed();
    // Choosing a project drops the wait, and a row that appears later does not take the selection.
    await pickProject("example-app");
    await expect($(".toast")).not.toBeDisplayed();
    await expect($(".orca-plus")).toBeEnabled();
    await mock("orca_overview", orcaOverview([...sample(), startedRow()], worktrees()));
    await showAgain();
    await waitForCalls("orca_overview");
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
  });

  it("does not follow a start when the user selected another project while it was on its way", async () => {
    await openOrca();
    const create = await mock("orca_terminal_create", holds);
    await plus("example-api", TERMINAL);
    await waitForCalls(create);
    await pickProject("example-app");
    await release(create, created);
    await expect($(".orca-plus")).toBeEnabled();
    await expect($(".toast")).not.toBeDisplayed();
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [createdTerminal()] }));
    await showAgain();
    await waitForCalls("orca_overview");
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
  });

  it("says the command is missing, and does not read again by the clock", async () => {
    // The base answer is the one with no orca command.
    await boot({ inbox: inbox(), ...timers({ orcaClock: 250 }) });
    await $("#nav-orca").click();
    await expect($(CARD)).toHaveText(expect.stringContaining("orca コマンドが見つかりません"));
    await expect($(".orca-plus")).toBeDisabled();
    // The start and showing the screen read; the clock (every 10 seconds on this screen, 250 ms here) reads no more.
    const before = (await callsOf("orca_overview")).length;
    await browser.pause(350);
    expect(await callsOf("orca_overview")).toHaveLength(before);
    // Showing the screen again looks again.
    await showAgain();
    await waitForCalls("orca_overview", before + 1);
  });

  it("shows a failed read as a notice with the message, and keeps the rows it had", async () => {
    await openOrca();
    expect(await count("#orca-feed .orca-active")).toBe(3);
    await mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is not running", environments: [] }));
    await showAgain();
    await expect($(CARD)).toHaveText("読み込めませんでした: Orca is not running");
    expect(await count("#orca-feed .orca-active")).toBe(3);
  });

  it("draws the failed read as one card of the failure color with the way to the log, writes it once while the screen stays, and does not draw it again after its close button", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), timers({ orcaClock: 250 }));
    const text = "読み込めませんでした: Orca is not running";
    const failed = () => mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is not running", environments: [] }));
    await failed();
    await showAgain();
    await expect($(CARD)).toHaveText(text);
    expect(await count(CARDS)).toBe(1);
    expect(await count(WARN_CARDS)).toBe(0);
    await expect($(`${CARDS} .error-card-log`)).toHaveText("ログを見る");
    // The clock reads again and fails with the same text: one card, one line of the log.
    const again = await failed();
    await waitForCalls(again);
    expect(await count(CARDS)).toBe(1);
    expect((await logged()).filter((l) => l.message === text)).toEqual([{ level: "error", source: "orca", message: text }]);
    // A card that was closed is not drawn again by the next failed read.
    await $(`${CARDS} .error-card-close`).click();
    const closed = await failed();
    await waitForCalls(closed);
    await browser.pause(350);
    expect(await count(CARDS)).toBe(0);
  });

  it("draws the missing command as a card of the warning color, once for both places, and takes it off with the screen", async () => {
    await boot({ inbox: inbox() });
    await $("#nav-orca").click();
    await waitForCard("orca コマンドが見つかりません");
    expect(await count(CARDS)).toBe(1);
    expect(await count(WARN_CARDS)).toBe(1);
    expect(await browser.execute(() => getComputedStyle(document.querySelector("#error-cards .error-card")!).borderLeftColor)).toBe("rgb(224, 122, 31)");
    expect((await logged()).filter((l) => l.message.includes("orca コマンドが見つかりません"))).toHaveLength(1);
    await $("#nav-mail").click();
    await expect($(CARDS)).not.toExist();
  });

  it("draws the terminal with the WebGL renderer without an error, and goes back to the DOM renderer when the context is lost", async () => {
    await openOrca();
    // The E2E build keeps the DOM renderer for the other specs; this one turns WebGL on before the terminal is made.
    await browser.execute(() => {
      const w = window as unknown as { __e2e_webgl__: boolean; __webgl_errors__: string[] };
      w.__e2e_webgl__ = true;
      w.__webgl_errors__ = [];
      window.addEventListener("error", (e) => w.__webgl_errors__.push(e.message));
    });
    const errors = () => browser.execute(() => (window as unknown as { __webgl_errors__: string[] }).__webgl_errors__);
    await mock("orca_terminal_read", ["$ first frame"]);
    await select("example-app");
    const box = ".orca-term .orca-term-box:not([hidden])";
    await expect($(`${box} .xterm-screen canvas:not(.xterm-link-layer)`)).toExist();
    expect(await count(`${box} .xterm-rows`)).toBe(0);
    expect(await errors()).toEqual([]);
    // The GPU takes the context away: xterm.js draws with the DOM renderer again, and the screen is still there.
    await browser.execute((selector) => {
      document.querySelector<HTMLCanvasElement>(selector)!.getContext("webgl2")!.getExtension("WEBGL_lose_context")!.loseContext();
    }, `${box} .xterm-screen canvas:not(.xterm-link-layer)`);
    await browser.waitUntil(async () => (await count(`${box} .xterm-rows`)) === 1, { timeout: 10000, timeoutMsg: "the DOM renderer never came back" });
    await browser.waitUntil(async () => (await screenText()).includes("first frame"), { timeoutMsg: "the screen was lost with the context" });
    expect(await errors()).toEqual([]);
  });

  it("lets the WebGL context of a terminal that is not shown go, and draws it with WebGL again when it is shown", async () => {
    await openOrca();
    await browser.execute(() => {
      (window as unknown as { __e2e_webgl__: boolean }).__e2e_webgl__ = true;
    });
    await mock("orca_terminal_read", ["$ first frame"]);
    const box = ".orca-term .orca-term-box:not([hidden])";
    const canvas = ".xterm-screen canvas:not(.xterm-link-layer)";
    await select("example-app");
    await expect($(`${box} ${canvas}`)).toExist();
    await browser.execute((selector) => document.querySelector(selector)!.setAttribute("data-mark", "a"), box);
    // Another terminal takes the pane: the first one waits in the stash, with no WebGL canvas, drawn by the DOM renderer, and with its text.
    await select("example-api");
    await expect($(`${box}:not([data-mark]) ${canvas}`)).toExist();
    const stashed = '#orca-stash .orca-term-box[data-mark="a"]';
    await browser.waitUntil(async () => (await count(`${stashed} .xterm-rows`)) === 1, { timeoutMsg: "the terminal in the stash never went back to the DOM renderer" });
    expect(await count(`#orca-stash ${canvas}`)).toBe(0);
    expect(await $(`${stashed} .xterm-rows`).getText()).toContain("first frame");
    // Shown again: it has its WebGL canvas again.
    await select("example-app");
    await expect($(`${box}[data-mark="a"] ${canvas}`)).toExist();
    expect(await count(`${box}[data-mark="a"] .xterm-rows`)).toBe(0);
    expect(await count(`#orca-stash ${canvas}`)).toBe(0);
  });

  it("keeps the selection through a read in the background, and does not start the terminal again", async () => {
    await openOrca();
    await mock("orca_terminal_read", ["$ first frame"]);
    await select("example-app");
    await browser.waitUntil(async () => (await screenText()).includes("first frame"), { timeoutMsg: "the first frame never showed" });
    await browser.execute(() => document.querySelector(".orca-term .orca-term-box:not([hidden])")!.setAttribute("data-mark", "same"));
    // The clock reads again within 10 seconds (the first read of this screen was at its opening).
    const overview = await mock("orca_overview", orcaOverview([...sample(), orcaRow("example-new", "main", "Fresh", { minutes: 1 })], worktrees()));
    await waitForCalls(overview);
    await waitForCount("#orca-feed .orca-active", 4);
    expect(await pressed("example-app")).toBe("true");
    await expect($("#orca")).toBeDisplayed();
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    await expect($('.orca-term .orca-term-box[data-mark="same"]')).toBeDisplayed();
  });

  it("drops the tab of a session that is gone, with its terminal", async () => {
    await openOrca();
    await select("example-app");
    await expect($(".orca-term")).toBeDisplayed();
    await mock("orca_overview", orcaOverview([orcaRow("example-api", "main", "Fix the parser")], worktrees()));
    await showAgain();
    await waitForCount("#orca-feed .orca-active", 1);
    // The project is still selected, with no session left in it.
    await expect($(".orca-empty")).toHaveText("セッションはありません");
    expect(await count(".orca-tabs .orca-tab")).toBe(0);
    await expect($(".orca-term")).not.toBeDisplayed();
    expect(await count(".orca-term .orca-term-box")).toBe(0);
  });

  it("reads everything when the screen is shown, and the clock only the agents of this machine", async () => {
    await openOrca();
    const scopes = async () => (await callsOf("orca_overview")).map((c) => (c as { scope: string }).scope);
    // The first read and showing the screen.
    expect(await scopes()).toEqual(["full", "full"]);
    // The clock, within 10 seconds on this screen.
    const overview = await mock("orca_overview", orcaOverview(sample(), worktrees()));
    expect(await waitForCalls(overview)).toEqual([{ scope: "screen", target: null }]);
    await showAgain();
    expect(await waitForCalls(overview, 2)).toEqual([
      { scope: "screen", target: null },
      { scope: "full", target: null },
    ]);
  });

  it("keeps the rows and says the failure when the environments cannot be read", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await mock("orca_overview", orcaOverview([], [], { state: "failed", message: "Orca is busy", known: false }));
    await showAgain();
    await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Orca is busy");
    expect(await count("#orca-feed .orca-active")).toBe(3);
  });

  it("does not pick another target for a saved one that is gone", async () => {
    await openOrca(orcaOverview([], [], { state: "failed", message: "保存した接続先が見つかりません", target: "Gone", environments: ["Studio"] }));
    await expect($(CARD)).toHaveText("Gone を読み込めませんでした: 保存した接続先が見つかりません");
    // A target that is not listed is not streamed.
    expect(await callsOf("orca_stream_open")).toEqual([]);
  });
});

// A-23: the list of projects is closed and opened by a button. Where the button is, what hides with the list, and the width the work pane takes.
describe("orca: closing the list (A-23)", () => {
  const rect = (selector: string) => browser.execute((q) => {
    const r = document.querySelector(q)!.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  }, selector);

  it("has the button first in the header of the list, open", async () => {
    await openOrca();
    const button = $("#orca-list-toggle");
    await expect(button).toBeDisplayed();
    await expect(button).toHaveAttribute("aria-label", "プロジェクト一覧");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    expect(await classOf("#orca-list-toggle")).toContain("icon-btn");
    const [toggle, header] = await Promise.all(["#orca-list-toggle", "#orca-header"].map(rect));
    // At the left end of the header.
    expect(toggle.left - header.left).toBeLessThan(10);
    // The button of the tab strip is for the closed list only.
    await expect($(".orca-tabbar .list-toggle")).not.toBeDisplayed();
  });

  it("closes the list with its divider, widens the work pane, and opens the list again at the width it had", async () => {
    await openOrca();
    await dragDivider(0.4);
    const before = await rect("#orca-list");
    expect(before.width / (await rect("#orca")).width).toBeCloseTo(0.4, 2);
    const openLeft = (await rect("#orca-list-toggle")).left;
    await $("#orca-list-toggle").click();
    await expect($("#orca-list")).not.toBeDisplayed();
    await expect($("#orca-split")).not.toBeDisplayed();
    // The work pane takes the width up to the green column.
    const [screen, work] = await Promise.all(["#orca", "#orca-work"].map(rect));
    expect(work.left).toBeCloseTo(screen.left, 0);
    // The button is now at the left end of the tab strip of the pane at the left edge.
    const closed = $(".orca-tabbar .list-toggle");
    await expect(closed).toBeDisplayed();
    await expect(closed).toHaveAttribute("aria-expanded", "false");
    await expect(closed).toHaveAttribute("aria-label", "プロジェクト一覧");
    const [button, tabs, bar] = await Promise.all([".orca-tabbar .list-toggle", ".orca-tabs", ".orca-tabbar"].map(rect));
    expect(button.left).toBeGreaterThanOrEqual(bar.left);
    expect(button.right).toBeLessThanOrEqual(tabs.left + 1);
    // The button is at the same x as it was in the header of the open list (both start just right of the green column).
    expect(Math.abs(button.left - openLeft)).toBeLessThanOrEqual(1);
    expect(await browser.execute(() => document.querySelector(".orca-tabbar")!.firstElementChild!.classList.contains("list-toggle"))).toBe(true);
    await expect(closed).not.toHaveAttribute("data-tauri-drag-region");
    // The green column stays.
    await expect($("#sidebar")).toBeDisplayed();
    await closed.click();
    await expect($("#orca-list")).toBeDisplayed();
    await expect($("#orca-split")).toBeDisplayed();
    await expect($("#orca-list-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect($(".orca-tabbar .list-toggle")).not.toBeDisplayed();
    expect((await rect("#orca-list")).width).toBeCloseTo(before.width, 0);
    await expect($("#orca-split")).toHaveAttribute("aria-valuenow", "40");
  });

  it("keeps the list closed while the screen is left and shown again, and opens it again when the app starts", async () => {
    await openOrca();
    await $("#orca-list-toggle").click();
    await expect($("#orca-list")).not.toBeDisplayed();
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    await expect($("#orca-list")).not.toBeDisplayed();
    // Nothing is saved: a start gives the open list.
    await openOrca();
    await expect($("#orca-list")).toBeDisplayed();
    await expect($("#orca-list-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  it("gives the focus to the button that is shown after a press", async () => {
    await openOrca();
    await $("#orca-list-toggle").click();
    await browser.execute(() => document.querySelector<HTMLElement>(".orca-tabbar .list-toggle")!.focus());
    // The harness's synthesized Enter does not run the default action of a button (the keydown and keyup come, the keypress does not), so the focused button is clicked, as the keyboard would.
    await browser.execute(() => (document.activeElement as HTMLElement).click());
    await expect($("#orca-list")).toBeDisplayed();
    expect(await browser.execute(() => document.activeElement?.id)).toBe("orca-list-toggle");
    await browser.execute(() => (document.activeElement as HTMLElement).click());
    await expect($("#orca-list")).not.toBeDisplayed();
    expect(await browser.execute(() => document.activeElement?.classList.contains("list-toggle"))).toBe(true);
    // The focus is on the button that is shown, not on the one the press hid.
    expect(await browser.execute(() => (document.activeElement as HTMLElement).offsetParent !== null)).toBe(true);
  });
});

describe("orca: the divider", () => {
  // The list pane's share of #orca.
  const share = () => browser.execute(() => document.getElementById("orca-list")!.getBoundingClientRect().width / document.getElementById("orca")!.getBoundingClientRect().width);
  const drag = dragDivider;
  const press = (key: string) =>
    browser.execute(
      (id, k) => window.__e2e_once__(id) && document.getElementById("orca-split")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })),
      onceId(),
      key,
    );

  it("is a vertical separator that starts at 19%", async () => {
    await openOrca();
    const split = $("#orca-split");
    await expect(split).toHaveAttribute("role", "separator");
    await expect(split).toHaveAttribute("aria-orientation", "vertical");
    await expect(split).toHaveAttribute("tabindex", "0");
    await expect(split).toHaveAttribute("aria-valuemin", "15");
    await expect(split).toHaveAttribute("aria-valuemax", "50");
    await expect(split).toHaveAttribute("aria-valuenow", "19");
    expect(await share()).toBeCloseTo(0.19, 2);
  });

  it("sets the list width by dragging, and keeps it between 15% and 50% however far it is dragged", async () => {
    await openOrca();
    await drag(0.4);
    expect(await share()).toBeCloseTo(0.4, 2);
    await expect($("#orca-split")).toHaveAttribute("aria-valuenow", "40");
    await drag(0.95);
    expect(await share()).toBeCloseTo(0.5, 2);
    await expect($("#orca-split")).toHaveAttribute("aria-valuenow", "50");
    await drag(0.01);
    expect(await share()).toBeCloseTo(0.15, 2);
    await expect($("#orca-split")).toHaveAttribute("aria-valuenow", "15");
  });

  it("is moved with the arrow keys inside the same range, and keeps its width when the screen is left and opened again", async () => {
    await openOrca();
    await press("ArrowRight");
    await press("ArrowRight");
    expect(await share()).toBeCloseTo(0.23, 2);
    for (let i = 0; i < 20; i++) await press("ArrowRight");
    expect(await share()).toBeCloseTo(0.5, 2);
    for (let i = 0; i < 30; i++) await press("ArrowLeft");
    expect(await share()).toBeCloseTo(0.15, 2);
    await press("ArrowRight");
    const widened = await share();
    await $("#nav-mail").click();
    await $("#nav-orca").click();
    await expect($("#orca")).toBeDisplayed();
    expect(await share()).toBeCloseTo(widened, 2);
  });
});

describe("orca: projects", () => {
  const withTerminals = () =>
    orcaOverview(sample(), [...worktrees(), orcaWorktree("example-idle", "main")], {
      terminals: [orcaTerminal("example-app", "zsh")],
    });

  // The link under the active sessions (A-8): the projects whose icon is the gray dot, with no session and no terminal, are left out until it is pressed.
  const stoppedLink = () => $("#orca-list .orca-stopped-toggle");
  const stoppedListed = () => browser.execute(() => [...document.querySelectorAll("#orca-stopped .orca-stopped-toggle, #orca-stopped-feed .orca-project-name")].map((n) => n.textContent));

  it("leaves out the projects that are not running, and draws under the active sessions a link with their number", async () => {
    await openOrca(withTerminals());
    // The three agents' sessions and the shell of example-app (a terminal is in the list of the work too, A-8).
    expect(await count("#orca-feed .orca-active")).toBe(4);
    expect(await stoppedListed()).toEqual(["起動していない 1 件"]);
    await expect(stoppedLink()).toHaveAttribute("aria-expanded", "false");
    await expect($("#orca-list .orca-project[data-key=\"proj_example-idle\"]")).not.toExist();
  });

  it("opens the projects that are not running under the link, which then hides them, and keeps it through a read", async () => {
    await openOrca(withTerminals(), timers({ orcaClock: 1000 }));
    await stoppedLink().click();
    await expect(stoppedLink()).toHaveAttribute("aria-expanded", "true");
    expect(await stoppedListed()).toEqual(["起動していないものを隠す", "example-idle"]);
    // A read of the clock draws the list again, and it stays open.
    const overview = await mock("orca_overview", withTerminals());
    await waitForCalls(overview);
    await settle();
    expect(await stoppedListed()).toEqual(["起動していないものを隠す", "example-idle"]);
    await stoppedLink().click();
    expect(await stoppedListed()).toEqual(["起動していない 1 件"]);
  });

  const boxes = () =>
    browser.execute(() => {
      const r = (id: string) => {
        const { top, bottom, height } = document.getElementById(id)!.getBoundingClientRect();
        return { top, bottom, height };
      };
      const region = document.getElementById("orca-stopped-feed")!;
      return { list: r("orca-list"), feed: r("orca-feed"), bar: r("orca-stopped-bar"), stopped: r("orca-stopped"), region: r("orca-stopped-feed"), dock: r("orca-dock"), scrolls: region.scrollHeight > region.clientHeight };
    });

  it("fixes the link at the bottom of the list, under the active sessions, and opens the others under it while the active ones stay in view (A-8)", async () => {
    await openOrca(withTerminals());
    const closed = await boxes();
    const closedBottom = closed.dock.height > 0 ? closed.dock.top : closed.list.bottom;
    expect(closed.stopped.bottom).toBeLessThanOrEqual(closedBottom + 1);
    expect(closed.stopped.bottom).toBeGreaterThan(closedBottom - 12);
    expect(closed.bar.top).toBeGreaterThanOrEqual(closed.feed.bottom - 1);
    await stoppedLink().click();
    await expect($("#orca-stopped-feed")).toBeDisplayed();
    const open = await boxes();
    // The link stays at the bottom of the list (directly above the dock when shown), the opened projects are under it, and the active sessions are still above.
    const openBottom = open.dock.height > 0 ? open.dock.top : open.list.bottom;
    expect(open.stopped.bottom).toBeLessThanOrEqual(openBottom + 1);
    expect(open.stopped.bottom).toBeGreaterThan(openBottom - 12);
    expect(open.bar.top).toBeGreaterThanOrEqual(open.feed.bottom - 1);
    expect(open.region.top).toBeGreaterThanOrEqual(open.bar.bottom - 1);
    expect(await count("#orca-feed .orca-active")).toBe(4);
    expect(await count("#orca-stopped-feed .orca-project")).toBe(1);
  });

  it("limits the opened region to half the height of the list, and scrolls it by itself", async () => {
    const idle = Array.from({ length: 40 }, (_, i) => orcaWorktree(`example-idle-${String(i).padStart(2, "0")}`, "main"));
    await openOrca(orcaOverview(sample(), [...worktrees(), ...idle]));
    await expect(stoppedLink()).toHaveText("起動していない 40 件");
    await stoppedLink().click();
    const open = await boxes();
    expect(open.stopped.height).toBeLessThanOrEqual(open.list.height / 2 + 1);
    expect(open.scrolls).toBe(true);
    expect(open.feed.height).toBeGreaterThan(0);
    // The scroll is the region's own: the active list does not move with it.
    const moved = await browser.execute(() => {
      const region = document.getElementById("orca-stopped-feed")!;
      const feed = document.getElementById("orca-feed")!;
      region.scrollTop = 120;
      return { region: region.scrollTop, feed: feed.scrollTop };
    });
    expect(moved.region).toBeGreaterThan(0);
    expect(moved.feed).toBe(0);
    await stoppedLink().click();
    await expect($("#orca-stopped-feed")).not.toBeDisplayed();
  });

  it("draws no link when every project is running, and only the link when none is", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    await expect(stoppedLink()).not.toExist();
    await openOrca(orcaOverview([], [orcaWorktree("example-idle", "main"), orcaWorktree("example-rest", "main")]));
    expect(await stoppedListed()).toEqual(["起動していない 2 件"]);
    await expect($("#orca-feed .feed-empty")).toHaveText("作業中のセッションがありません");
  });

  it("removes the selected project from the stopped list while it is selected", async () => {
    await openOrca(withTerminals());
    await stoppedLink().click();
    await project("example-idle").click();
    await expect(projectTab("example-idle")).toHaveAttribute("aria-selected", "true");
    // The selected project is no longer counted as stopped, so the link hides.
    await expect(stoppedLink()).not.toExist();
    // Another selection puts it back in the stopped list, open as it was.
    await selectProject("example-lib");
    expect(await stoppedListed()).toEqual(["起動していないものを隠す", "example-idle"]);
  });

  it("puts an icon at the left of the heading 「作業中」, and a line above the row of it", async () => {
    await openOrca(withTerminals());
    await expect($("#orca-projects-title")).toHaveText("作業中");
    expect(await count("#orca-projects-head .orca-list-head svg")).toBe(1);
    const look = await browser.execute(() => {
      const projects = getComputedStyle(document.getElementById("orca-projects")!);
      const icon = document.querySelector("#orca-projects-head .orca-list-head svg")!.getBoundingClientRect();
      const head = document.querySelector("#orca-projects-head .orca-list-head")!.getBoundingClientRect();
      return { line: projects.borderTopWidth, style: projects.borderTopStyle, iconLeft: icon.left, headLeft: head.left, iconWidth: icon.width };
    });
    expect(look.line).toBe("1px");
    expect(look.style).toBe("solid");
    expect(look.iconWidth).toBeGreaterThan(0);
    expect(look.iconLeft).toBeLessThan(look.headLeft + 40);
  });

  it("does not draw the list again when only the time of activity of a project moved", async () => {
    await openOrca(withTerminals(), timers({ orcaClock: 1000 }));
    await browser.execute(() => document.querySelector("#orca-feed .orca-active")!.setAttribute("data-marker", "kept"));
    // The clock reads it (every second here).
    const overview = await mock("orca_overview", { ...withTerminals(), projects: withTerminals().projects.map((p) => ({ ...p, atMs: 99_000 })) });
    await waitForCalls(overview);
    await settle();
    await expect($('#orca-feed .orca-active[data-marker="kept"]')).toExist();
  });

  it("says so when there is no session", async () => {
    await openOrca(orcaOverview([]));
    await expect($("#orca-feed")).toHaveText(expect.stringContaining("作業中のセッションがありません"));
  });

  it("draws the icon of each status of Orca", async () => {
    const statuses = ["working", "question", "monitoring", "failed", "interrupted", "done"] as const;
    await openOrca(
      orcaOverview(
        statuses.map((status, i) => orcaRow(`example-${status}`, "main", `Task ${i}`, { status, minutes: i + 1, group: status === "question" ? "waiting" : status === "done" ? "done" : "working" })),
        statuses.map((status) => orcaWorktree(`example-${status}`, "main", { status })),
      ),
    );
    // The icon is the status of each session row in `#orca-feed`, newest first.
    const icons = await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active .orca-ic")].map((i) => [i.dataset.status, i.getAttribute("aria-label")]));
    expect(icons).toEqual([
      ["working", "作業中"],
      ["question", "入力待ち"],
      ["monitoring", "監視中"],
      ["failed", "失敗"],
      ["interrupted", "中断"],
      ["done", "完了"],
    ]);
    // The ring turns.
    const ring = await browser.execute(() => getComputedStyle(document.querySelector("#orca-feed .orca-mark.working")!).animationName);
    expect(ring).toBe("spin");
  });

  it("shows the sessions of a selected project as tabs of one line, selects the first, and goes back to the one last selected", async () => {
    await openOrca(withTerminals());
    const read = await mock("orca_terminal_read", ["$ ls"]);
    await selectProject("example-app");
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    // The Claude session first, then the shell of Orca; a tab has its title only.
    expect(await tabTitles()).toEqual(["Write the docs", "zsh"]);
    expect(await count(".orca-tabs .orca-tab-sub")).toBe(0);
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-tabs .orca-ic")].map((i) => [i.dataset.status, i.getAttribute("aria-label")]))).toEqual([
      ["working", "作業中"],
      ["done", "起動中"],
    ]);
    // A Claude session is a terminal too.
    await expect($(".orca-term")).toBeDisplayed();
    expect((await waitForCalls(read))[0]).toEqual({ handle: "term_example-app" });
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    await expect($(".orca-term")).toBeDisplayed();
    await selectProject("example-api");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Fix the parser"));
    await selectProject("example-app");
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("zsh"));
  });

  // Where the last tab, the plus and the bar end, and whether the strip of tabs scrolls.
  const edges = () =>
    browser.execute(() => {
      const r = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const lastTab = [...document.querySelectorAll(".orca-tabs .orca-tab")].pop()!.getBoundingClientRect();
      const tabs = document.querySelector(".orca-tabs")!;
      return { lastRight: lastTab.right, plusLeft: r(".orca-plus").left, plusRight: r(".orca-plus").right, barRight: r(".orca-tabbar").right, scrolls: tabs.scrollWidth > tabs.clientWidth };
    });

  it("puts the plus right after the last tab", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh")] }));
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    const one = await edges();
    expect(one.scrolls).toBe(false);
    expect(one.plusLeft - one.lastRight).toBeLessThanOrEqual(8);
    expect(one.plusLeft).toBeGreaterThanOrEqual(one.lastRight);
  });

  it("keeps the plus in view at the right end of the bar when the tabs overflow", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), { terminals: Array.from({ length: 30 }, (_, i) => orcaTerminal("example-app", `terminal-with-a-long-name-${i}`)) }));
    await selectProject("example-app");
    await expect(selectedTab()).toBeDisplayed();
    const many = await edges();
    expect(many.scrolls).toBe(true);
    expect(many.plusRight).toBeLessThanOrEqual(many.barRight);
    expect(many.barRight - many.plusRight).toBeLessThanOrEqual(8);
    await expect($(".orca-plus")).toBeDisplayed();
  });

  it("says a project has no session, with the tab strip empty", async () => {
    await openOrca(withTerminals());
    await $("#orca-list .orca-stopped-toggle").click();
    await project("example-idle").click();
    await expect($(".orca-empty")).toBeDisplayed();
    await expect($(".orca-empty")).toHaveText("セッションはありません");
    await expect($(".orca-tabs")).toBeDisplayed();
    expect(await count(".orca-tabs .orca-tab")).toBe(0);
    await expect($(".orca-term")).not.toBeDisplayed();
  });

  it("selects the project and the tab of a session row, and keeps the order of the tabs through a read", async () => {
    await openOrca(withTerminals());
    await select("example-app");
    expect(await tabTitles()).toEqual(["Write the docs", "zsh"]);
    await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    // A read that lists the new terminal before the old one does not move the tabs: they stay in the order they were first seen.
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "bash"), orcaTerminal("example-app", "zsh")] }));
    await showAgain();
    await browser.waitUntil(async () => (await tabTitles()).length === 3, { timeoutMsg: "the new terminal never became a tab" });
    expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
  });

  describe("the work (A-8)", () => {
    const THIS = "このマシン";
    const tabId = (repo: string) => claudeTab(repo);
    // The rows of the work: the tab id, the title, the time, the latest message (null: none), the project and the branch.
    const works = () =>
      browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active")].map((r) => [
          r.dataset.session,
          r.querySelector(".orca-active-title")?.textContent ?? null,
          r.querySelector(".orca-active-time")!.textContent,
          r.querySelector(".orca-active-latest")?.textContent ?? null,
          r.querySelector(".orca-active-project")!.textContent,
          r.querySelector(".orca-active-branch")!.textContent,
        ]),
      );
    const pressedWorks = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active")].filter((r) => r.getAttribute("aria-pressed") === "true").map((r) => r.dataset.session));
    const expectPressed = (want: string[]) => browser.waitUntil(async () => JSON.stringify(await pressedWorks()) === JSON.stringify(want), { timeoutMsg: `the marked rows never became ${want.join()}` });
    const activeOf = (repo: string) => $(`#orca-feed .orca-active[data-session="${tabId(repo)}"]`);
    // Sessions in several projects, a Codex one among them, with the times 3, 8, 40 and 90 minutes ago, and one whose time is unknown; the rows that have no tab are left out.
    const read = () =>
      orcaOverview(
        [
          orcaRow("example-lib", "fix/y", "Run the tests", { group: "done", minutes: 40, agent: "codex" }),
          orcaRow("example-db", "main", "Check the data", { group: "done", status: "failed", minutes: 90 }),
          orcaRow("example-app", "main", "Write the docs", { minutes: 3, latest: "Reading the page", subagents: 2, shell: "ls" }),
          orcaRow("example-web", "dev", "No time yet", { atMs: 0 }),
          orcaRow("example-api", "feat/x", "Fix the parser", { group: "waiting", minutes: 8, latest: "どちらにしますか？" }),
          orcaRow("example-no", "dev", "No tab", { paneKey: null, handle: null }),
          orcaRow("example-term", "dev", "Other AI with no terminal", { agent: "antigravity", handle: null }),
        ],
        [orcaWorktree("example-app", "main", { gitBranch: "feat/a" }), orcaWorktree("example-notes", "develop")],
      );
    const openWork = async (value = read(), fixtures: Record<string, unknown> = {}) => {
      await openOrca(value, fixtures);
    };

    it("always shows the work list with heading 「作業中」, the add button, and stopped projects below", async () => {
      await openOrca(read());
      await expect($("#nav-orca .nav-count")).toHaveText("1");
      await expect($("#orca-projects-title")).toHaveText("作業中");
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-projects-head > *")].map((e) => e.id || e.className.split(" ")[0]))).toEqual(["orca-list-head", "orca-add"]);
      await expect($("#orca-stopped")).toBeDisplayed();
      expect(await count("#orca-feed .orca-project")).toBe(0);
      expect(await count("#orca-feed .orca-active")).toBe(5);
    });

    it("lists the sessions of every project, the newest change first, in three lines each, with no card and no mark of subagents or a shell", async () => {
      await openWork();
      expect(await works()).toEqual([
        [tabId("example-app"), "Write the docs", "3 分", "Reading the page", "example-app", "feat/a"],
        [tabId("example-api"), "Fix the parser", "8 分", "どちらにしますか？", "example-api", "feat/x"],
        ["orca:term_example-lib", "Run the tests", "40 分前", null, "example-lib", "fix/y"],
        [tabId("example-db"), "Check the data", "1 時間前", null, "example-db", "main"],
        // A session whose time is unknown goes last, with no time.
        [tabId("example-web"), "No time yet", "", null, "example-web", "dev"],
      ]);
      expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active .orca-ic")].map((i) => i.dataset.status))).toEqual(["working", "question", "done", "failed", "working"]);
      // The lines of a row: the head (icon, title, pencil and time), the latest message, and the foot (AI, project, branch); no latest line when there is none.
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-feed .orca-active")].map((r) => [...r.children].map((c) => c.className.split(" ")[0])))).toEqual([
        ["orca-active-head", "orca-active-latest", "orca-active-foot"],
        ["orca-active-head", "orca-active-latest", "orca-active-foot"],
        ["orca-active-head", "orca-active-foot"],
        ["orca-active-head", "orca-active-foot"],
        ["orca-active-head", "orca-active-foot"],
      ]);
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-feed .orca-active-foot .orca-worktree-agent")].map((a) => a.getAttribute("aria-label")))).toEqual(["Claude", "Claude", "codex", "Claude", "Claude"]);
      expect(await count("#orca-feed .orca-works-toggle, #orca-feed .orca-tag, #orca-feed .orca-card")).toBe(0);
      // One step in from the heading, and a row is no card: no border, no ground.
      const look = await browser.execute(() => {
        const rows = document.querySelector<HTMLElement>("#orca-feed .orca-actives")!;
        const row = getComputedStyle(document.querySelector("#orca-feed .orca-active")!);
        return { indent: getComputedStyle(rows).marginLeft, border: row.borderTopWidth, ground: row.backgroundColor, shadow: row.boxShadow };
      });
      expect(look).toEqual({ indent: "14px", border: "0px", ground: "rgba(0, 0, 0, 0)", shadow: "none" });
    });

    it("draws the lines as text, cut with an ellipsis", async () => {
      await openWork(orcaOverview([orcaRow("example-app", "main", "長い題名".repeat(40), { latest: `<b>bold</b> ${"長い発言".repeat(40)}` })], [orcaWorktree("example-app", "main")]));
      const look = await browser.execute(() => {
        const r = (s: string) => document.querySelector<HTMLElement>(`#orca-feed .orca-active ${s}`)!;
        const row = document.querySelector("#orca-feed .orca-active")!.getBoundingClientRect();
        const cut = (e: HTMLElement) => ({ overflow: getComputedStyle(e).textOverflow, clipped: e.scrollWidth > e.clientWidth, within: e.getBoundingClientRect().right <= row.right });
        return { title: cut(r(".orca-active-title")), latest: cut(r(".orca-active-latest")), markup: r(".orca-active-latest").querySelectorAll("b").length };
      });
      expect(look).toEqual({ title: { overflow: "ellipsis", clipped: true, within: true }, latest: { overflow: "ellipsis", clipped: true, within: true }, markup: 0 });
    });

    it("says there is no session when none has a tab", async () => {
      await openWork(orcaOverview([], [orcaWorktree("example-app", "main")]));
      await expect($("#orca-feed .feed-empty")).toHaveText("作業中のセッションがありません");
    });

    it("selects the project and the tab of a row when it is pressed, and marks the row of the selected tab", async () => {
      await openWork();
      await mock("orca_terminal_read", ["$ claude"]);
      expect(await pressedWorks()).toEqual([]);
      await activeOf("example-api").click();
      await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Fix the parser"));
      await expectPressed([tabId("example-api")]);
      await activeOf("example-app").click();
      await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
      await expectPressed([tabId("example-app")]);
      await expect(projectTab("example-app")).toHaveAttribute("aria-selected", "true");
    });

    it("draws the time of a row again when the clock passes a minute, with no press", async () => {
      await openWork(read(), timers({ orcaClock: 1000 }));
      expect((await works())[0][2]).toBe("3 分");
      await aMinutePasses();
      await browser.waitUntil(async () => (await works())[0][2] === "4 分", { timeoutMsg: "the time did not move" });
    });

    it("opens the modal of A-40 by a right click on a row of a project that is not the selected one", async () => {
      await openWork();
      await mock("orca_terminal_read", ["$ claude"]);
      const cancelled = await browser.execute((tab) => {
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        document.querySelector(`#orca-feed .orca-active[data-session="${tab}"]`)!.dispatchEvent(event);
        return event.defaultPrevented;
      }, tabId("example-api"));
      expect(cancelled).toBe(true);
      await expect($("#orca-peek")).toBeDisplayed();
      await expect($("#orca-peek-project")).toHaveText("example-api");
      await expect($("#orca-peek-title")).toHaveText("どちらにしますか？");
    });

    describe("the title of a row (A-8)", () => {
      const key = "tab_example-app:leaf_1";
      const titles = () => orcaOverview([orcaRow("example-app", "feat/a", "Write the docs"), orcaRow("example-api", "main", "Fix the parser", { group: "waiting" })], worktrees());
      const titleText = () => textsOf(`#orca-feed .orca-active[data-session="${tabId("example-app")}"] .orca-active-title`);
      const field = ".orca-active-title-input";
      // The page's own press of the pencil: it shows while the pointer is on the row, which the driver's pointer does not keep.
      const pencil = () => browser.execute((tab) => document.querySelector<HTMLElement>(`#orca-feed .orca-active[data-session="${tab}"] .orca-active-edit`)!.click(), tabId("example-app"));
      const fieldState = () =>
        browser.execute((selector) => {
          const input = document.querySelector<HTMLInputElement>(selector);
          return input === null ? null : { value: input.value, selected: [input.selectionStart, input.selectionEnd], focused: document.activeElement === input };
        }, field);
      const opened = () => browser.waitUntil(async () => (await fieldState()) !== null, { timeoutMsg: "the field did not open" });

      it("draws the title right of the icon, and the time at the right end of the first line", async () => {
        await openWork(titles());
        const look = await browser.execute((tab) => {
          const head = document.querySelector(`#orca-feed .orca-active[data-session="${tab}"] .orca-active-head`)!;
          const r = (e: Element) => e.getBoundingClientRect();
          const title = r(head.querySelector(".orca-active-title")!);
          const time = r(head.querySelector(".orca-active-time")!);
          return { parts: [...head.children].map((c) => c.className.split(" ")[0]), title: head.querySelector(".orca-active-title")!.textContent, sameLine: Math.abs(title.top - time.top) < 8, timeRight: time.right <= r(head).right, after: time.left >= title.right };
        }, tabId("example-app"));
        expect(look).toEqual({ parts: ["orca-ic", "orca-active-title", "orca-active-edit", "orca-active-time"], title: "Write the docs", sameLine: true, timeRight: true, after: true });
      });

      // :hover and :focus never match in the E2E window (the window is hidden): the hidden state is the computed style, and the rule that shows the pencil is read from the stylesheet to say that the pointer or the focus in the row lifts it.
      it("hides the pencil until the pointer or the focus is in the row, and draws no text of help", async () => {
        await openWork(titles());
        expect(await browser.execute((tab) => getComputedStyle(document.querySelector(`#orca-feed .orca-active[data-session="${tab}"] .orca-active-edit`)!).visibility, tabId("example-app"))).toBe("hidden");
        const showing = await browser.execute(() => {
          for (const sheet of document.styleSheets)
            for (const rule of sheet.cssRules)
              if (rule instanceof CSSStyleRule && rule.selectorText.includes(".orca-active-edit") && rule.style.visibility === "visible") return rule.selectorText;
          return null;
        });
        expect(showing).toContain(".orca-active:hover");
        expect(showing).toContain(".orca-active:focus-within");
        expect(await browser.execute(() => [document.querySelector("#orca-feed .orca-active-edit")!.getAttribute("aria-label"), document.querySelector("#orca-feed .orca-active-edit")!.hasAttribute("title")])).toEqual(["題名を変える", false]);
      });

      it("turns the title into a field with the title in it, selected, and saves it with Enter: it is fixed, with a pin, in the row and the tab", async () => {
        await openWork(titles());
        const set = await mock("orca_title_set", { [THIS]: { [key]: "My title" } });
        await pencil();
        await opened();
        expect(await fieldState()).toEqual({ value: "Write the docs", selected: [0, "Write the docs".length], focused: true });
        // The pencil and the field do not select the session.
        expect(await pressedWorks()).toEqual([]);
        await $(field).setValue("My title");
        await browser.keys("Enter");
        expect(await waitForCalls(set)).toEqual([{ target: THIS, key, title: "My title" }]);
        await browser.waitUntil(async () => (await count(field)) === 0, { timeoutMsg: "the field did not close" });
        expect(await titleText()).toEqual(["My title"]);
        expect(await textsOf("#orca-feed .orca-active-pin")).toEqual(["📌"]);
        await activeOf("example-app").click();
        expect(await tabTitles()).toEqual(["My title"]);
      });

      it("draws a title that was fixed before, with a pin, in the row and the tab, in place of the automatic one", async () => {
        await openWork(titles(), { orca_titles: { [THIS]: { [key]: "Mine" } } });
        expect(await titleText()).toEqual(["Mine"]);
        expect(await count("#orca-feed .orca-active-pin")).toBe(1);
        await activeOf("example-app").click();
        expect(await tabTitles()).toEqual(["Mine"]);
      });

      it("gives the automatic title back, and takes the pin off, when an empty text is saved", async () => {
        await openWork(titles(), { orca_titles: { [THIS]: { [key]: "Mine" } } });
        const set = await mock("orca_title_set", {});
        await pencil();
        await opened();
        expect((await fieldState())?.value).toBe("Mine");
        await $(field).setValue("");
        await browser.keys("Enter");
        expect(await waitForCalls(set)).toEqual([{ target: THIS, key, title: "" }]);
        await browser.waitUntil(async () => (await titleText())[0] === "Write the docs", { timeoutMsg: "the automatic title did not come back" });
        expect(await count("#orca-feed .orca-active-pin")).toBe(0);
      });

      it("types the title of a terminal of another AI under its handle", async () => {
        await openWork(orcaOverview([orcaRow("example-app", "feat/a", "Write the docs", { agent: "codex" })], worktrees()));
        const set = await mock("orca_title_set", {});
        await browser.execute(() => document.querySelector<HTMLElement>("#orca-feed .orca-active-edit")!.click());
        await opened();
        await $(field).setValue("Codex work");
        await browser.keys("Enter");
        expect(await waitForCalls(set)).toEqual([{ target: THIS, key: "term_example-app", title: "Codex work" }]);
      });

      it("keeps the title of a terminal of another AI, held under its handle, when the list is read", async () => {
        const held = { [THIS]: { "term_example-app": "Codex work", "tab_gone:leaf_1": "Old" } };
        await openWork(orcaOverview([orcaRow("example-app", "feat/a", "Write the docs", { agent: "codex" })], worktrees()), { orca_titles: held, orca_titles_forget: { [THIS]: { "term_example-app": "Codex work" } } });
        expect(await waitForCalls("orca_titles_forget")).toEqual([{ target: THIS, keys: ["tab_gone:leaf_1"] }]);
        expect(await textsOf(`#orca-feed .orca-active[data-session="orca:term_example-app"] .orca-active-title`)).toEqual(["Codex work"]);
      });

      it("cancels with Escape and when the focus leaves the field, and saves nothing", async () => {
        await openWork(titles());
        const set = await mock("orca_title_set", {});
        await pencil();
        await opened();
        await $(field).setValue("Typed");
        await browser.keys("Escape");
        await browser.waitUntil(async () => (await count(field)) === 0, { timeoutMsg: "Escape did not close the field" });
        expect(await titleText()).toEqual(["Write the docs"]);
        await pencil();
        await opened();
        await browser.execute((selector) => document.querySelector<HTMLInputElement>(selector)!.blur(), field);
        await browser.waitUntil(async () => (await count(field)) === 0, { timeoutMsg: "the focus leaving did not close the field" });
        expect(await titleText()).toEqual(["Write the docs"]);
        expect(await callsOf(set)).toEqual([]);
      });

      it("shows a failed save on a card and closes the field", async () => {
        await openWork(titles());
        await mock("orca_title_set", rejects("disk full"));
        await pencil();
        await opened();
        await $(field).setValue("Mine");
        await browser.keys("Enter");
        await browser.waitUntil(async () => (await count(field)) === 0, { timeoutMsg: "the field did not close" });
        expect(await titleText()).toEqual(["Write the docs"]);
        await expect($(CARD)).toBeDisplayed();
      });

      it("keeps the keys and the presses of the field from the row", async () => {
        await openWork(titles());
        await pencil();
        await opened();
        await $(field).click();
        await $(field).setValue("a b");
        expect(await pressedWorks()).toEqual([]);
        expect((await fieldState())?.value).toBe("a b");
      });

      // The list is read again by the clock: leaving the screen would take the focus from the field, which cancels it.
      it("moves the very field into the new row when the list is drawn again, with what was typed, its selection and its focus", async () => {
        await openWork(titles(), timers({ orcaClock: 1000 }));
        await pencil();
        await opened();
        await $(field).setValue("a b c");
        // A mark on the element tells a new element from the same one.
        await browser.execute((selector) => {
          const input = document.querySelector<HTMLInputElement>(selector)!;
          input.dataset.mark = "kept";
          input.setSelectionRange(1, 3);
        }, field);
        const kept = () =>
          browser.execute((selector) => {
            const input = document.querySelector<HTMLInputElement>(selector);
            return input === null ? null : { mark: input.dataset.mark ?? null, value: input.value, selected: [input.selectionStart, input.selectionEnd], focused: document.activeElement === input };
          }, field);
        const before = { mark: "kept", value: "a b c", selected: [1, 3], focused: true };
        expect(await kept()).toEqual(before);
        // A read that changes the row (a new latest message) draws the list again.
        await mock("orca_overview", orcaOverview([orcaRow("example-app", "feat/a", "Write the docs", { latest: "next" }), orcaRow("example-api", "main", "Fix the parser", { group: "waiting" })], worktrees()));
        await browser.waitUntil(async () => (await count("#orca-feed .orca-active-latest")) === 1, { timeoutMsg: "the row was not drawn again" });
        expect(await kept()).toEqual(before);
        expect(await count(field)).toBe(1);
        // The field still saves and cancels as before: Escape closes it with nothing saved.
        await browser.keys("Escape");
        await browser.waitUntil(async () => (await count(field)) === 0, { timeoutMsg: "Escape did not close the moved field" });
        expect(await callsOf("orca_title_set")).toEqual([]);
      });

      it("takes out the titles of the sessions that the list, read well, no longer holds with one call for the place, and leaves the others", async () => {
        const held = { [THIS]: { [key]: "Mine", "tab_gone:leaf_1": "Old", "tab_gone:leaf_2": "Older" } };
        await openWork(titles(), { orca_titles: held, orca_titles_forget: { [THIS]: { [key]: "Mine" } } });
        expect(await waitForCalls("orca_titles_forget")).toEqual([{ target: THIS, keys: ["tab_gone:leaf_1", "tab_gone:leaf_2"] }]);
        expect(await callsOf("orca_title_set")).toEqual([]);
        expect(await titleText()).toEqual(["Mine"]);
      });

      // The app starts and openOrca shows the screen: the taking out is tried at the start and again when the screen is shown (which clears what failed), so the calls up to then are one or two; what the test holds is that the clock's reads add none and that showing the screen again does.
      it("does not send a taking out that failed again at the next read, and sends it again when the screen is shown again", async () => {
        const held = { [THIS]: { [key]: "Mine", "tab_gone:leaf_1": "Old" } };
        const sent = { target: THIS, keys: ["tab_gone:leaf_1"] };
        await openWork(titles(), { orca_titles: held, orca_titles_forget: rejects("disk full"), ...timers({ orcaClock: 250 }) });
        await waitForCalls("orca_titles_forget");
        await browser.pause(300);
        const shown = await callsOf("orca_titles_forget");
        expect(shown.length).toBeLessThanOrEqual(2);
        for (const call of shown) expect(call).toEqual(sent);
        // Reads of the list go on (the clock, 1.2 periods of 250 ms twice), and none sends it again.
        await browser.pause(650);
        expect(await callsOf("orca_titles_forget")).toHaveLength(shown.length);
        expect(await titleText()).toEqual(["Mine"]);
        await showAgain();
        expect(await waitForCalls("orca_titles_forget", shown.length + 1)).toHaveLength(shown.length + 1);
      });

      it("takes out no title while the read of the list failed", async () => {
        await openOrca(orcaOverview([], [], { state: "failed", message: "Orca is not running", environments: [] }), { orca_titles: { [THIS]: { [key]: "Mine" } } });
        await waitForCalls("orca_titles");
        await settle();
        expect(await callsOf("orca_titles_forget")).toEqual([]);
        expect(await callsOf("orca_title_set")).toEqual([]);
      });
    });
  });

  describe("the worktrees under a stopped project (A-8)", () => {
    it("selects a project that has no session by its worktree's row, and says it has none", async () => {
      await openOrca(orcaOverview([], [orcaWorktree("example-lib", "main")]));
      // A project with no session is not running, so its rows are under the link (A-8).
      await $("#orca-stopped .orca-stopped-toggle").click();
      const row = $('#orca-stopped-feed .orca-worktree[data-worktree="/work/example-lib"]');
      await expect(row).toHaveAttribute("aria-pressed", "false");
      await row.click();
      await expect(projectTab("example-lib")).toHaveAttribute("aria-selected", "true");
      await expect($(".orca-empty")).toHaveText("セッションはありません");
    });

    it("draws the rows of the projects that are not running under their link", async () => {
      await openOrca(orcaOverview([orcaRow("example-app", "main", "Write the docs")], [orcaWorktree("example-app", "main"), orcaWorktree("example-notes", "develop"), orcaWorktree("example-notes", "feat/n", { path: "/work/example-notes-n" })]));
      await $("#orca-stopped .orca-stopped-toggle").click();
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-stopped-feed .orca-worktree")].map((r) => r.querySelector(".orca-worktree-branch")!.textContent))).toEqual(["develop", "feat/n"]);
    });
  });
  it("closes a session in Orca with its handle and the target, reads the list, and keeps the selection when another tab is closed", async () => {
    await openOrca(withTerminals());
    await selectProject("example-app");
    const close = await mock("orca_close", null);
    const overview = await mock("orca_overview", withTerminals());
    // The plain terminal's close button is beside its tab: it does not select it.
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-close").click();
    expect(await waitForCalls(close)).toEqual([{ handle: "term_example-app_zsh", environment: null }]);
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
    // The list is read at once, and the tab leaves when the read no longer holds it.
    await waitForCalls(overview);
    await tabOf(claudeTab("example-app")).$(".orca-tab-close").click();
    expect(await waitForCalls(close, 2)).toEqual([
      { handle: "term_example-app_zsh", environment: null },
      { handle: "term_example-app", environment: null },
    ]);
    await mock("orca_overview", orcaOverview(sample().slice(1), worktrees()));
    await showAgain();
    await expect($(".orca-empty")).toHaveText("セッションはありません");
    expect(await tabTitles()).toEqual([]);
  });

  it("drops the tab of a terminal that Orca closed, and selects the next one", async () => {
    await openOrca(withTerminals());
    await selectProject("example-app");
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("zsh"));
    await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await showAgain();
    await browser.waitUntil(async () => (await tabTitles()).length === 1, { timeoutMsg: "the tab of the closed terminal stayed" });
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("Write the docs"));
  });

  it("keeps the tab and shows the message when Orca cannot close it", async () => {
    await openOrca(withTerminals());
    await selectProject("example-app");
    const close = await mock("orca_close", rejects("Orca が時間内に応答しませんでした"));
    const overview = await mock("orca_overview", withTerminals());
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-close").click();
    await waitForCalls(close);
    // The list is read again after the failure.
    await waitForCalls(overview);
    await expect($(CARDS)).toBeDisplayed();
    await expect($(CARD)).toHaveText("Orca が時間内に応答しませんでした");
    expect(await tabTitles()).toHaveLength(2);
    // The button works again.
    await expect(tabOf("orca:term_example-app_zsh").$(".orca-tab-close")).toBeEnabled();
  });

  it("cannot close a Claude session that has no terminal", async () => {
    await openOrca(orcaOverview([orcaRow("example-app", "feat/a", "Write the docs", { handle: null })], worktrees()));
    await selectProject("example-app");
    await expect(tabOf(claudeTab("example-app")).$(".orca-tab-close")).toBeDisabled();
  });

  describe("a terminal of this machine", () => {
    const zsh = "orca:term_example-app_zsh";

    it("mirrors the screen of the terminal once a second while its tab shows, and draws each frame again", async () => {
      await openOrca(withTerminals());
      await selectProject("example-app");
      const read = await mock("orca_terminal_read", ["$ ls", "file-a  file-b"]);
      await tabOf(zsh).$(".orca-tab-btn").click();
      expect((await waitForCalls(read))[0]).toEqual({ handle: "term_example-app_zsh" });
      await browser.waitUntil(async () => (await screenText()).includes("file-b"), { timeoutMsg: "the first frame never showed" });
      await mock("orca_terminal_read", ["$ pwd", "/work/example-app"]);
      await browser.waitUntil(async () => (await screenText()).includes("/work/example-app"), { timeoutMsg: "the next frame never showed" });
      expect(await screenText()).not.toContain("file-b");
    });

    it("writes no clipboard for an OSC 52 request in a frame", async () => {
      await openOrca(withTerminals());
      await selectProject("example-app");
      await stubClipboard();
      await mock("orca_terminal_read", [`\x1b]52;c;${Buffer.from("from a frame").toString("base64")}\x07$ ls`]);
      await tabOf(zsh).$(".orca-tab-btn").click();
      await browser.waitUntil(async () => (await screenText()).includes("$ ls"), { timeoutMsg: "the frame never showed" });
      await settle();
      expect(await copiedTexts()).toEqual([]);
    });

    it("fits the terminal inside the pane, its last row included", async () => {
      await openOrca(withTerminals());
      await mock("orca_terminal_read", Array.from({ length: 200 }, (_, i) => `line ${i}`));
      await selectProject("example-app");
      await tabOf(zsh).$(".orca-tab-btn").click();
      await browser.waitUntil(async () => (await screenText()).includes("line 199"), { timeoutMsg: "the last line never showed" });
      const box = await browser.execute(() => {
        const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
        const rows = [...document.querySelectorAll(".orca-term .orca-term-box:not([hidden]) .xterm-rows > div")];
        return { pane: r(".orca-term").bottom, screen: r(".orca-term .orca-term-box:not([hidden]) .xterm-screen").bottom, last: rows.at(-1)!.getBoundingClientRect().bottom };
      });
      expect(box.screen).toBeLessThanOrEqual(box.pane + 1);
      expect(box.last).toBeLessThanOrEqual(box.pane + 1);
    });

    it("stops reading while another tab shows", async () => {
      await openOrca(orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh")] }), timers({ orcaMirror: 250 }));
      await selectProject("example-app");
      const read = await mock("orca_terminal_read", ["$"]);
      await tabOf(zsh).$(".orca-tab-btn").click();
      await waitForCalls(read);
      await selectProject("example-api");
      await mock("orca_terminal_read", ["$"]);
      await browser.pause(300);
      // Only the terminal shown is read.
      expect((await callsOf("orca_terminal_read")).every((c) => (c as { handle: string }).handle === "term_example-api")).toBe(true);
    });

    it("stops reading while the window is hidden, and reads at once and goes on when it is shown", async () => {
      await openOrca(withTerminals(), timers({ orcaMirror: 250 }));
      await selectProject("example-app");
      await tabOf(zsh).$(".orca-tab-btn").click();
      await waitForCalls("orca_terminal_read");
      await setWindowHidden(true);
      await mock("orca_terminal_read", ["$"]);
      await browser.pause(300);
      expect(await callsOf("orca_terminal_read")).toEqual([]);
      await setWindowHidden(false);
      expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_example-app_zsh" });
      await waitForCalls("orca_terminal_read", 2);
    });

    it("sends the typed keys as they are, to the terminal shown", async () => {
      await openOrca(withTerminals());
      await mock("orca_terminal_read", ["$"]);
      const input = await mock("orca_terminal_input", null);
      await selectProject("example-app");
      await tabOf(zsh).$(".orca-tab-btn").click();
      await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
      await browser.keys(["c", "d"]);
      await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
      expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_example-app_zsh")).toBe(true);
    });

    it("shows the message when the keys cannot be sent", async () => {
      await openOrca(withTerminals());
      await mock("orca_terminal_read", ["$"]);
      const input = await mock("orca_terminal_input", rejects("宛先のターミナルは終了したか、見つかりません。一覧を読み直してください"));
      await selectProject("example-app");
      await tabOf(zsh).$(".orca-tab-btn").click();
      await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
      await browser.keys(["l"]);
      await waitForCalls(input);
      await expect($(CARD)).toHaveText("宛先のターミナルは終了したか、見つかりません。一覧を読み直してください");
    });

    const iconOf = (id: string) => browser.execute((tab) => {
      const icon = document.querySelector<HTMLElement>(`.orca-tabs [data-tab="${tab}"] .orca-ic`);
      return icon === null ? null : [icon.dataset.status, icon.getAttribute("aria-label")];
    }, id);
    const endedList = () => orcaOverview(sample(), [...worktrees(), orcaWorktree("example-idle", "main")], { terminals: [orcaTerminal("example-app", "zsh", { ended: true })] });

    it("draws a terminal that Orca says ended as ended: a gray mark and 「終了」, one line, no read and no key", async () => {
      await openOrca(endedList(), timers({ orcaMirror: 200 }));
      const read = await mock("orca_terminal_read", ["$"]);
      const input = await mock("orca_terminal_input", null);
      await selectProject("example-app");
      expect(await iconOf(zsh)).toEqual(["interrupted", "終了"]);
      await tabOf(zsh).$(".orca-tab-btn").click();
      await browser.waitUntil(async () => (await screenText()).includes("ターミナルは終了しました"), { timeoutMsg: "the line of the end never showed" });
      await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
      await browser.keys(["c", "d"]);
      await browser.pause(350);
      // The project's first tab is the session `sample()` has (its own handle), which is mirrored until the zsh tab is chosen: only the ended terminal's handle must never be read.
      expect((await callsOf(read)).filter((c) => (c as { handle: string }).handle === "term_example-app_zsh")).toEqual([]);
      expect(await callsOf(input)).toEqual([]);
      expect(await count(CARD)).toBe(0);
      expect((await screenText()).split("ターミナルは終了しました").length).toBe(2);
    });

    it("takes the refusal of its keys as its end, with no card", async () => {
      await openOrca(withTerminals());
      await mock("orca_terminal_read", ["$"]);
      const input = await mock("orca_terminal_input", rejects("Orca がエラーを返しました（terminal_not_writable）"));
      await selectProject("example-app");
      await tabOf(zsh).$(".orca-tab-btn").click();
      await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
      await browser.keys(["l"]);
      await waitForCalls(input);
      await browser.waitUntil(async () => JSON.stringify(await iconOf(zsh)) === JSON.stringify(["interrupted", "終了"]), { timeoutMsg: "the tab never showed the end" });
      expect(await count(CARD)).toBe(0);
      await browser.keys(["m"]);
      await settle();
      expect((await callsOf(input)).length).toBe(1);
    });
  });
});

describe("orca: a saved environment's stream", () => {
  const studioOnly = { target: "Studio", environments: ["Studio"] };
  // The calls of a command that takes a channel, with the channel (which cannot cross the driver as it is) as `true`.
  const channelCalls = (command: string) =>
    browser.execute((c) => ((window as unknown as { __e2e_calls__: Record<string, { channel?: unknown }[]> }).__e2e_calls__[c] ?? []).map((call) => ({ ...call, channel: !!call.channel })), command);
  // The Orca screen with Studio as the target, its list streamed once.
  async function openStudio(rows = sample(), terminals: ReturnType<typeof orcaTerminal>[] = []) {
    await openOrca(orcaOverview([], [], studioOnly));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(rows, worktrees(), terminals));
  }
  const viewportOf = (call: unknown) => (call as { viewport: { cols: number; rows: number } }).viewport;

  it("opens the stream of the saved environment, draws each list it sends, and reads nothing by the clock", async () => {
    await openOrca(orcaOverview([], [], studioOnly), timers({ orcaClock: 250 }));
    expect(await channelCalls("orca_stream_open")).toEqual([{ environment: "Studio", channel: true }]);
    await sendStream(streamList(sample(), worktrees()));
    await waitForCount("#orca-feed .orca-active", 3);
    // The row that waits, and the finished one: the first read of Studio (at startup) had no rows, so it first appeared in a later read already stopped.
    await expect($("#nav-orca .nav-count")).toHaveText("2");
    // The next list replaces it.
    await sendStream(streamList([working("example-app"), finished("example-api")], worktrees()));
    await waitForCount("#orca-feed .orca-active", 2);
    // The clock reads this screen every 10 seconds (250 ms here); a streamed list is not read.
    const overview = await mock("orca_overview", orcaOverview([], [], studioOnly));
    await browser.pause(350);
    expect(await callsOf(overview)).toEqual([]);
  });

  it("says a lost connection, keeps the rows, and is live again with the next list", async () => {
    await openStudio();
    await sendStream({ kind: "status", live: false, message: "Studio is unreachable" });
    await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Studio is unreachable");
    expect(await count("#orca-feed .orca-active")).toBe(3);
    await sendStream(streamList(sample(), worktrees()));
    await waitForCount(CARDS, 0);
  });

  it("streams the terminal of the selected tab at the pane's size, draws what it sends, and sends the keys typed", async () => {
    await openStudio();
    await selectProject("example-app");
    const [call] = await waitForCalls("orca_stream_terminal");
    expect(call).toMatchObject({ handle: "term_example-app" });
    expect(viewportOf(call).cols).toBeGreaterThan(20);
    expect(viewportOf(call).rows).toBeGreaterThan(8);
    expect((await channelCalls("orca_stream_terminal"))[0].channel).toBe(true);
    // No mirror for a streamed terminal.
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await sendTerm({ kind: "snapshot", data: "$ claude\r\n> Write the docs", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes("Write the docs"), { timeoutMsg: "the screen never showed" });
    await sendTerm({ kind: "output", data: "\r\nDone." });
    await browser.waitUntil(async () => (await screenText()).includes("Done."), { timeoutMsg: "the output never showed" });
    const input = await mock("orca_stream_input", null);
    await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
    // A digit: the driver gives a letter the keyCode of its character, and xterm.js reads the keyCode of p to z as a function key (y is F10).
    await browser.keys(["1", "Enter"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "1\r", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_example-app")).toBe(true);
  });

  it("sends the keys not sent yet to the terminal they were typed in when another tab shows", async () => {
    await openStudio(sample(), [orcaTerminal("example-app", "zsh")]);
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const input = await mock("orca_stream_input", holds);
    await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
    await browser.keys(["1"]);
    await waitForCalls(input);
    // Typed while the first send is on its way: they wait for it.
    await browser.keys(["2", "Enter"]);
    await settle();
    expect(await callsOf(input)).toHaveLength(1);
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    await waitForCalls("orca_stream_terminal", 2);
    await release(input, null);
    await browser.waitUntil(async () => (await callsOf(input)).length === 2, { timeoutMsg: "the keys typed before the tab changed were not sent" });
    // All of them go to the terminal they were typed in, not to the one now shown.
    expect(await callsOf(input)).toEqual([
      { environment: "Studio", handle: "term_example-app", text: "1", viewport: PANE },
      // The terminal is not shown any more: its keys name no size.
      { environment: "Studio", handle: "term_example-app", text: "2\r", viewport: null },
    ]);
    await release(input, null);
  });

  it("shows the message when the keys cannot be sent", async () => {
    await openStudio();
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const input = await mock("orca_stream_input", rejects("接続先につながっていません"));
    await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
    await browser.keys(["y"]);
    await waitForCalls(input);
    await expect($(CARD)).toHaveText("接続先につながっていません");
  });

  // The OSC 52 request of a program (the ESC ] 52 ; target ; base64 BEL), as Claude Code makes it for what its mouse selection covers.
  const osc52 = (text: string, target = "c") => `\x1b]52;${target};${Buffer.from(text).toString("base64")}\x07`;
  // The streamed terminal of example-app shown, with the clipboard stubbed.
  async function openCopy() {
    await openStudio();
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    await stubClipboard();
  }
  // Waits until the output after the requests (the screen draws in order, so the earlier ones have been handled) has been parsed.
  const sendMark = async (mark: string) => {
    await sendTerm({ kind: "output", data: `\r\n${mark}` });
    await browser.waitUntil(async () => (await screenText()).includes(mark), { timeoutMsg: `${mark} never showed` });
  };

  it("writes the clipboard with the text of an OSC 52 request from the output, for the target c and for none", async () => {
    await openCopy();
    await sendTerm({ kind: "output", data: osc52("Cooked for 1m 56s\n二行目") });
    await browser.waitUntil(async () => (await copiedTexts()).length === 1, { timeoutMsg: "the clipboard was never written" });
    await sendTerm({ kind: "output", data: osc52("no target", "") });
    await browser.waitUntil(async () => (await copiedTexts()).length === 2, { timeoutMsg: "the request with no target was never written" });
    expect(await copiedTexts()).toEqual(["Cooked for 1m 56s\n二行目", "no target"]);
  });

  it("writes nothing for an OSC 52 request that comes with a snapshot, and writes the next one from the output", async () => {
    await openCopy();
    await sendTerm({ kind: "snapshot", data: `${osc52("from the snapshot")}snapshot screen`, cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes("snapshot screen"), { timeoutMsg: "the snapshot never showed" });
    await sendTerm({ kind: "output", data: osc52("from the output") });
    await browser.waitUntil(async () => (await copiedTexts()).length > 0, { timeoutMsg: "the clipboard was never written" });
    await sendMark("done");
    expect(await copiedTexts()).toEqual(["from the output"]);
  });

  it("writes nothing for a request that is a read, has another target, an empty or a too long text, or text that is not base64", async () => {
    await openCopy();
    const limit = 128 * 1024;
    const requests = [
      "\x1b]52;c;?\x07",
      osc52("primary", "p"),
      "\x1b]52;c;\x07",
      "\x1b]52;c;!!not base64!!\x07",
      "\x1b]52;c;QUJD=RA==\x07",
      "\x1b]52;c\x07",
      `\x1b]52;c;${"QUJD".repeat(limit / 4 + 1)}\x07`,
    ];
    for (const data of requests) await sendTerm({ kind: "output", data });
    // One that is just inside the limit is written, so the refusals above are not a copy that never works.
    await sendTerm({ kind: "output", data: `\x1b]52;c;${"QUJD".repeat(limit / 4)}\x07` });
    await browser.waitUntil(async () => (await copiedTexts()).length > 0, { timeoutMsg: "the clipboard was never written" });
    await sendMark("done");
    expect(await copiedTexts()).toEqual(["ABC".repeat(limit / 4)]);
  });

  // The clipboard refuses every write (as WKWebView may for a write outside a user action); the number of writes tried is `refusals()`.
  const refuseClipboard = () =>
    browser.execute(() => {
      const w = window as unknown as { __e2e_refused__: number };
      w.__e2e_refused__ = 0;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            w.__e2e_refused__++;
            throw new Error("denied");
          },
        },
      });
    });
  const refusals = () => browser.execute(() => (window as unknown as { __e2e_refused__: number }).__e2e_refused__);
  // A copy event on the terminal shown, as ⌘C makes it (the event holds a stand-in for the clipboard): what was put in it, and whether the page took the copy.
  const copyEvent = () =>
    browser.execute(() => {
      const data: Record<string, string> = {};
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: {
          setData: (type: string, value: string) => {
            data[type] = value;
          },
        },
      });
      document.querySelector(".orca-term-box:not([hidden]) .xterm-helper-textarea")!.dispatchEvent(event);
      return { data, taken: event.defaultPrevented };
    });

  it("writes only the last of the OSC 52 requests of one chunk, and leaves the next copy event to xterm.js once the clipboard took it", async () => {
    await openCopy();
    await sendTerm({ kind: "output", data: osc52("first") + osc52("last") });
    await browser.waitUntil(async () => (await copiedTexts()).length > 0, { timeoutMsg: "the clipboard was never written" });
    await sendMark("done");
    expect(await copiedTexts()).toEqual(["last"]);
    expect(await copyEvent()).toEqual({ data: {}, taken: false });
  });

  it("holds the text of an OSC 52 request that the clipboard refused, with no message, and gives it to the next copy event only", async () => {
    await openCopy();
    await refuseClipboard();
    await sendTerm({ kind: "output", data: osc52("first") + osc52("held text") });
    await browser.waitUntil(async () => (await refusals()) > 0, { timeoutMsg: "the write was never tried" });
    await sendMark("done");
    expect(await refusals()).toBe(1);
    await expect($(CARDS)).not.toExist();
    expect(await copyEvent()).toEqual({ data: { "text/plain": "held text" }, taken: true });
    expect(await copyEvent()).toEqual({ data: {}, taken: false });
  });

  it("keeps the held text through a mouse mode and the alternate screen, which Claude Code sends often", async () => {
    await openCopy();
    await refuseClipboard();
    await sendTerm({ kind: "output", data: osc52("held text") });
    await browser.waitUntil(async () => (await refusals()) > 0, { timeoutMsg: "the write was never tried" });
    await sendTerm({ kind: "output", data: "\x1b[?1003h\x1b[?1049h" });
    await sendMark("done");
    expect(await copyEvent()).toEqual({ data: { "text/plain": "held text" }, taken: true });
  });

  it("drops the held text when a snapshot draws the screen again", async () => {
    await openCopy();
    await refuseClipboard();
    await sendTerm({ kind: "output", data: osc52("held text") });
    await browser.waitUntil(async () => (await refusals()) > 0, { timeoutMsg: "the write was never tried" });
    await sendTerm({ kind: "snapshot", data: "snapshot screen", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes("snapshot screen"), { timeoutMsg: "the snapshot never showed" });
    expect(await copyEvent()).toEqual({ data: {}, taken: false });
  });

  // The terminal of example-app shown and its pane's size (what it subscribed with), with the pane's rows drawn.
  async function openSized() {
    await openStudio();
    await selectProject("example-app");
    const [call] = await waitForCalls("orca_stream_terminal");
    // Showing the pane makes the terminal fit it once more: the ResizeObserver tells (a frame later), and the fit waits FIT_DELAY_MS (50 ms) of ts/orca-terminal.ts. Let that fit pass, or it moves the size a snapshot draws.
    await browser.pause(300);
    return viewportOf(call);
  }
  const rowsDrawn = () => browser.execute(() => document.querySelectorAll(".orca-term .orca-term-box:not([hidden]) .xterm-rows > div").length);
  const drawnRows = async (rows: number) => browser.waitUntil(async () => (await rowsDrawn()) === rows, { timeoutMsg: `the terminal never drew ${rows} rows` });

  it("fits the pane after a snapshot, and claims the pane's size when Orca had another", async () => {
    const pane = await openSized();
    const claim = await mock("orca_stream_viewport", null);
    await sendTerm({ kind: "snapshot", data: "from the snapshot", cols: pane.cols + 7, rows: pane.rows + 3 });
    await browser.waitUntil(async () => (await screenText()).includes("from the snapshot"), { timeoutMsg: "the screen never showed" });
    await drawnRows(pane.rows);
    expect(await waitForCalls(claim)).toMatchObject([{ environment: "Studio", handle: "term_example-app", viewport: pane }]);
    // A snapshot at the pane's size claims nothing.
    await sendTerm({ kind: "snapshot", data: "same size", cols: pane.cols, rows: pane.rows });
    await browser.waitUntil(async () => (await screenText()).includes("same size"), { timeoutMsg: "the screen never showed" });
    await settle();
    expect(await callsOf(claim)).toHaveLength(1);
  });

  it("gives the terminal the size of another desktop's window, or of a phone, and does not fit it to the pane", async () => {
    const pane = await openSized();
    const claim = await mock("orca_stream_viewport", null);
    await sendTerm({ kind: "size", mode: "remote-desktop-fit", cols: 90, rows: pane.rows + 5 });
    await drawnRows(pane.rows + 5);
    await sendTerm({ kind: "size", mode: "mobile-fit", cols: 40, rows: pane.rows + 2 });
    await drawnRows(pane.rows + 2);
    await settle();
    expect(await callsOf(claim)).toEqual([]);
  });

  it("fits the pane on desktop-fit, with sizes of 0 too, and claims the pane's size when Orca has another", async () => {
    const pane = await openSized();
    const claim = await mock("orca_stream_viewport", null);
    await sendTerm({ kind: "size", mode: "remote-desktop-fit", cols: 90, rows: pane.rows + 5 });
    await drawnRows(pane.rows + 5);
    await sendTerm({ kind: "size", mode: "desktop-fit", cols: 0, rows: 0 });
    await drawnRows(pane.rows);
    expect(await waitForCalls(claim)).toMatchObject([{ environment: "Studio", handle: "term_example-app", viewport: pane }]);
    // Orca has the pane's size now: nothing to claim (a size that is not the pane's is claimed once more, after a second).
    await sendTerm({ kind: "size", mode: "desktop-fit", cols: pane.cols, rows: pane.rows });
    await browser.pause(300);
    expect(await callsOf(claim)).toHaveLength(1);
  });

  it("takes the size back when the pane changes while another desktop holds it, and never from a phone", async () => {
    const pane = await openSized();
    await focusWindow();
    await sendTerm({ kind: "size", mode: "remote-desktop-fit", cols: 90, rows: pane.rows + 5 });
    await drawnRows(pane.rows + 5);
    const claim = await mock("orca_stream_viewport", null);
    // The list narrows to 15%, so the terminal widens: the pane's size is claimed.
    await dragDivider(0.15);
    const [sent] = await waitForCalls(claim);
    expect(viewportOf(sent).cols).toBeGreaterThan(pane.cols);
    await drawnRows(viewportOf(sent).rows);
    await browser.pause(300);
    const claimed = (await callsOf(claim)).length;
    // A phone holds it: the pane changes, and the terminal stays at the phone's size.
    await sendTerm({ kind: "size", mode: "mobile-fit", cols: 40, rows: pane.rows + 2 });
    await drawnRows(pane.rows + 2);
    await dragDivider(0.3);
    await browser.pause(400);
    expect(await callsOf(claim)).toHaveLength(claimed);
    expect(await rowsDrawn()).toBe(pane.rows + 2);
  });

  it("sends the new size when the pane changes", async () => {
    await openStudio();
    await selectProject("example-app");
    const [call] = await waitForCalls("orca_stream_terminal");
    await focusWindow();
    const viewport = await mock("orca_stream_viewport", null);
    // The list narrows to 15%, so the terminal widens.
    await dragDivider(0.15);
    const [sent] = await waitForCalls(viewport);
    expect(viewportOf(sent).cols).toBeGreaterThan(viewportOf(call).cols);
    expect(viewportOf(sent).rows).toBe(viewportOf(call).rows);
  });

  it("ends the stream of the tab left and subscribes the other, and ends the stream of the terminal when another screen or a hidden window shows", async () => {
    await openStudio(sample(), [orcaTerminal("example-app", "zsh")]);
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const close = await mock("orca_stream_terminal_close", null);
    const subscribe = await mock("orca_stream_terminal", null);
    // Another tab: its terminal is subscribed, and the one left is closed by its handle (a close names its terminal, so it ends no other stream).
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    expect(await waitForCalls(subscribe)).toMatchObject([{ handle: "term_example-app_zsh" }]);
    expect(await waitForCalls(close)).toEqual([{ environment: "Studio", handle: "term_example-app", generation: expect.any(Number) }]);
    // Another screen.
    await $("#nav-mail").click();
    await waitForCalls(close, 2);
    expect((await callsOf(close))[1]).toEqual({ environment: "Studio", handle: "term_example-app_zsh", generation: expect.any(Number) });
    // Back on the screen the stream starts again, and a hidden window ends it. Showing the screen reads the list once with the CLI, which holds what the stream sent.
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { ...studioOnly, terminals: [orcaTerminal("example-app", "zsh")] }));
    await $("#nav-orca").click();
    await waitForCalls(subscribe, 2);
    await setWindowHidden(true);
    await waitForCalls(close, 3);
    await setWindowHidden(false);
    await waitForCalls(subscribe, 3);
  });

  it("ends the stream of the tab that leaves the list and subscribes the next tab", async () => {
    await openStudio();
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const close = await mock("orca_stream_terminal_close", null);
    const subscribe = await mock("orca_stream_terminal", null);
    // The Claude row of the tab shown goes and the project keeps a shell: the tab and its terminal are dropped, with a close of its stream, and the shell is subscribed.
    await sendStream(streamList(sample().slice(1), worktrees(), [orcaTerminal("example-app", "zsh")]));
    expect(await waitForCalls(subscribe)).toMatchObject([{ handle: "term_example-app_zsh" }]);
    expect(await waitForCalls(close)).toEqual([{ environment: "Studio", handle: "term_example-app", generation: expect.any(Number) }]);
  });

  it("ends the stream of the terminal when the tab shown leaves the list and no tab is left to show", async () => {
    await openStudio();
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const close = await mock("orca_stream_terminal_close", null);
    await sendStream(streamList(sample().slice(1), worktrees()));
    expect(await waitForCalls(close)).toEqual([{ environment: "Studio", handle: "term_example-app", generation: expect.any(Number) }]);
  });

  it("closes a session in Orca and leaves the tab to the next list, with no read", async () => {
    await openStudio();
    await selectProject("example-app");
    const close = await mock("orca_close", null);
    const overview = await mock("orca_overview", orcaOverview([], [], studioOnly));
    await tabOf(claudeTab("example-app")).$(".orca-tab-close").click();
    expect(await waitForCalls(close)).toEqual([{ handle: "term_example-app", environment: "Studio" }]);
    await browser.pause(350);
    expect(await callsOf(overview)).toEqual([]);
    await sendStream(streamList(sample().slice(1), worktrees()));
    await expect($(".orca-empty")).toHaveText("セッションはありません");
  });

  it("ends the stream of the list when a read names this machine as the target", async () => {
    await openStudio();
    const close = await mock("orca_stream_close", null);
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { environments: ["Studio"] }));
    await showAgain();
    await waitForCalls(close);
    // An event of the old stream is not drawn.
    await sendStream(streamList([], worktrees()));
    await settle();
    expect(await count("#orca-feed .orca-active")).toBe(3);
  });
});

// The terminal of the Claude session of example-app (this machine's mirror), shown with the given fixtures; the answer of the command that takes its keys is the returned name.
async function openTerminal(fixtures: Record<string, unknown> = {}) {
  await openOrca(orcaOverview(sample(), worktrees()), fixtures);
  await mock("orca_terminal_read", ["$ ls"]);
  const input = await mock("orca_terminal_input", null);
  await selectProject("example-app");
  await browser.waitUntil(async () => (await screenText()).includes("$ ls"), { timeoutMsg: "the screen never showed" });
  return input;
}

// What xterm.js draws the terminal with (the only one made), and the pane around it.
const look = () =>
  browser.execute(() => {
    const rows = document.querySelector(".orca-term-box .xterm-rows")!;
    const style = getComputedStyle(rows);
    const span = rows.querySelector("span");
    return {
      size: style.fontSize,
      family: style.fontFamily,
      color: style.color,
      weight: span ? getComputedStyle(span).fontWeight : null,
      pane: getComputedStyle(document.querySelector(".orca-term")!).backgroundColor,
    };
  });

// A-12: this machine's Orca streams its list and its terminals once the owner has paired the app with it; without a pairing, or while its stream cannot connect, the list is read by the clock and the terminals are mirrors.
describe("orca: this machine's stream once it is paired (A-12)", () => {
  const pairing = { orca_pairing_status: { paired: true } };
  const channelCalls = (command: string) =>
    browser.execute((c) => ((window as unknown as { __e2e_calls__: Record<string, { channel?: unknown }[]> }).__e2e_calls__[c] ?? []).map((call) => ({ ...call, channel: !!call.channel })), command);
  // The Orca screen of this machine with its list streamed once; `fixtures` is added to the paired one.
  async function openPaired(fixtures: Record<string, unknown> = {}) {
    await openOrca(orcaOverview([], []), { ...pairing, ...fixtures });
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees(), [], null));
    await waitForCount("#orca-feed .orca-active", 3);
  }

  it("opens the stream of this machine, draws each list it sends, and reads nothing by the clock", async () => {
    await openOrca(orcaOverview([], []), { ...pairing, ...timers({ orcaClock: 250 }) });
    await waitForCalls("orca_stream_open");
    expect(await channelCalls("orca_stream_open")).toEqual([{ environment: null, channel: true }]);
    await sendStream(streamList(sample(), worktrees(), [], null));
    await waitForCount("#orca-feed .orca-active", 3);
    await sendStream(streamList([working("example-app")], worktrees(), [], null));
    await waitForCount("#orca-feed .orca-active", 1);
    const overview = await mock("orca_overview", orcaOverview([], []));
    await browser.pause(350);
    expect(await callsOf(overview)).toEqual([]);
  });

  it("opens no stream without a pairing, and reads the list by the clock", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), timers({ orcaClock: 1000 }));
    await waitForCalls("orca_pairing_status");
    const overview = await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await waitForCalls(overview);
    expect(await callsOf("orca_stream_open")).toEqual([]);
  });

  it("streams the terminal of the selected tab and reads none of it through the CLI", async () => {
    await openPaired();
    await selectProject("example-app");
    const [call] = await waitForCalls("orca_stream_terminal");
    expect(call).toMatchObject({ handle: "term_example-app" });
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await sendTerm({ kind: "snapshot", data: "\x1b[31m$ claude\x1b[0m\r\n> Write the docs", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await $(".orca-term .orca-term-box:not([hidden]) .xterm-rows").getText()).includes("Write the docs"), { timeoutMsg: "the screen never showed" });
    const input = await mock("orca_stream_input", null);
    await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
    await browser.keys(["1", "Enter"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "1\r", { timeoutMsg: "the keys were not sent" });
  });

  it("shows a terminal that ended before it was subscribed as ended, with no failure and no mirror", async () => {
    await openPaired(timers({ orcaMirror: 200 }));
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    await sendTerm({ kind: "ended", message: "" });
    await browser.waitUntil(async () => (await $(".orca-term .orca-term-box:not([hidden]) .xterm-rows").getText()).includes("ターミナルとのつながりが終わりました"), { timeoutMsg: "the end never showed" });
    await browser.pause(350);
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await expect($(CARD)).not.toExist();
    await expect($(CARDS)).not.toExist();
    expect(await callsOf("orca_stream_open")).toHaveLength(1);
  });

  it("falls back to the clock and the mirror, with no failure said, while the stream is lost, and streams again with its next list", async () => {
    await openPaired(timers({ orcaClock: 1000 }));
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    const read = await mock("orca_terminal_read", ["$ pwd", "/work/example-app"]);
    const overview = await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await sendStream({ kind: "status", live: false, message: "接続先につながっていません" });
    await waitForCalls(overview);
    await waitForCalls(read);
    await browser.waitUntil(async () => (await $(".orca-term .orca-term-box:not([hidden]) .xterm-rows").getText()).includes("/work/example-app"), { timeoutMsg: "the mirror never showed" });
    await expect($(CARDS)).not.toExist();
    expect(await count("#orca-feed .orca-active")).toBe(3);
    await sendStream(streamList(sample(), worktrees(), [], null));
    await waitForCalls("orca_stream_terminal", 2);
  });

  it("falls back the same way when the stream cannot be opened", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { ...pairing, orca_stream_open: rejects("このマシンの Orca とペアリングしていません"), ...timers({ orcaClock: 1000 }) });
    await waitForCalls("orca_stream_open");
    const overview = await mock("orca_overview", orcaOverview(sample(), worktrees()));
    await waitForCalls(overview);
    await expect($(CARDS)).not.toExist();
    await selectProject("example-app");
    const read = await mock("orca_terminal_read", ["$ ls"]);
    await waitForCalls(read);
    expect(await callsOf("orca_stream_terminal")).toEqual([]);
  });

  it("waits for orca_stream_open to finish before subscribing a terminal (#1798)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { ...pairing, orca_stream_open: holds, orca_terminal_read: ["$"] });
    await waitForCalls("orca_stream_open");
    await selectProject("example-app");
    await waitForCount("#orca-panes .orca-tab", 1);
    expect(await callsOf("orca_stream_terminal")).toEqual([]);
    await release("orca_stream_open", null);
    const [call] = await waitForCalls("orca_stream_terminal");
    expect(call).toMatchObject({ environment: null, handle: "term_example-app" });
  });

  it("starts the stream when a pairing is saved in the settings, and ends it when it is revoked", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    await waitForCalls("orca_pairing_status");
    expect(await callsOf("orca_stream_open")).toEqual([]);
    await $("#nav-settings").click();
    await $("#settings-tab-orca").click();
    await mock("orca_pairing_save", { paired: true });
    await mock("orca_pairing_status", { paired: true });
    await $("#orca-pairing-link").setValue("orca://pair?code=example");
    await $("#orca-pairing-save").click();
    await waitForCalls("orca_pairing_save");
    await waitForCalls("orca_stream_open");
    expect(await channelCalls("orca_stream_open")).toEqual([{ environment: null, channel: true }]);
    await mock("orca_pairing_revoke", { paired: false });
    await mock("orca_pairing_status", { paired: false });
    await $('#orca-pairing-items [aria-label="ペアリングを取り消す"]').click();
    await waitForCalls("orca_stream_close");
  });
});

describe("orca: terminal keys", () => {
  // A keydown on the terminal shown, as the key event xterm.js listens for.
  const press = (init: KeyboardEventInit) =>
    browser.execute(
      (id, i) => {
        if (!window.__e2e_once__(id)) return;
        document.querySelector(".orca-term-box:not([hidden]) .xterm-helper-textarea")!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...i }));
      },
      onceId(),
      init,
    );

  it("sends a newline for Shift+Enter", async () => {
    const input = await openTerminal();
    await press({ key: "Enter", shiftKey: true });
    expect(await waitForCalls(input)).toEqual([{ handle: "term_example-app", text: "\x1b\r" }]);
  });
});

// A-20: the fonts chosen in the settings.
describe("orca: the fonts of the screens (A-20)", () => {
  const menlo = fontSettings({ orcaWork: { family: "Menlo", size: 18 } });

  it("draws the terminal with the family and size chosen, with the app's own after them", async () => {
    await openTerminal({ font_settings: menlo });
    await browser.waitUntil(async () => (await look()).size === "18px", { timeoutMsg: "the terminal never took the size" });
    const chosen = await look();
    expect(chosen.family).toContain("Menlo");
    expect(chosen.weight).toBe("400");
  });

  it("draws the terminals again with a font chosen in the settings, with no restart, and back to the default when system standard is chosen", async () => {
    await openTerminal();
    expect((await look()).size).toBe("13px");
    await $("#nav-settings").click();
    await $("#settings-tab-font").click();
    const set = await mock("font_settings_set", menlo);
    await chooseOption("font-orca-work-family", "family:Menlo");
    await waitForCalls(set);
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await look()).size === "18px", { timeoutMsg: "the terminal never took the font" });
    expect((await look()).family).toContain("Menlo");
    await $("#nav-settings").click();
    const back = await mock("font_settings_set", fontSettings());
    await chooseOption("font-orca-work-family", "own");
    await waitForCalls(back);
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await look()).size === "13px", { timeoutMsg: "the terminal never went back to the default font" });
  });

  it("draws the project list with its own family and size, and the work space of the terminals apart", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { font_settings: fontSettings({ orcaList: { family: "Menlo", size: 21 } }) });
    const listSize = () => browser.execute(() => getComputedStyle(document.getElementById("orca-list")!).fontSize);
    await browser.waitUntil(async () => (await listSize()) === "21px", { timeoutMsg: "the list never took the size" });
    expect(await browser.execute(() => getComputedStyle(document.getElementById("orca-work")!).fontSize)).toBe("14px");
    expect(await browser.execute(() => getComputedStyle(document.getElementById("orca-list")!).fontFamily)).toContain("Menlo");
  });

  // The family and the size (in pixels) the page draws the element `id` with.
  const drawn = (id: string) =>
    browser.execute((i) => {
      const style = getComputedStyle(document.getElementById(i)!);
      return { size: style.fontSize, family: style.fontFamily };
    }, id);
  const rootVar = (name: string) => browser.execute((n) => document.documentElement.style.getPropertyValue(n), name);

  it("draws the chat and the file pane with the family and size chosen for the pane, apart from the project list and the terminals", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { font_settings: fontSettings({ orcaPane: { family: "Menlo", size: 21 } }) });
    await browser.waitUntil(async () => (await drawn("orca-work")).size === "21px", { timeoutMsg: "the work pane never took the size" });
    expect((await drawn("orca-work")).family).toContain("Menlo");
    expect(await drawn("orca-files")).toEqual(await drawn("orca-work"));
    // The heading of the file pane is 12px of its own: 12 * 21 / 14.
    expect((await drawn("orca-files-title")).size).toBe("18px");
    expect(await drawn("orca-list")).toMatchObject({ size: "14px" });
    expect((await drawn("orca-list")).family).not.toContain("Menlo");
  });

  it("puts no variable on the root for the work pane while none is chosen", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    expect((await drawn("orca-work")).size).toBe("14px");
    expect((await drawn("orca-files")).size).toBe("14px");
    expect(await rootVar("--ff-orca-pane")).toBe("");
    expect(await rootVar("--fs-orca-pane")).toBe("");
  });

  it("draws the work pane with the family of the whole app when none is chosen for it, and not its size", async () => {
    await openOrca(orcaOverview(sample(), worktrees()), { font_settings: fontSettings({ app: { family: "Menlo", size: 20 } }) });
    await browser.waitUntil(async () => (await drawn("orca-work")).family.includes("Menlo"), { timeoutMsg: "the work pane never took the family of the app" });
    // The size of the whole app does not reach a place.
    expect((await drawn("orca-work")).size).toBe("14px");
    expect((await drawn("orca-list")).family).toContain("Menlo");
  });
});

describe("orca: the terminal colors (A-14, A-15)", () => {
  // The light theme is on a cream ground, the dark one on a dark violet.
  const light = { pane: "rgb(253, 246, 227)", color: "rgb(101, 123, 131)" };
  const dark = { pane: "rgb(40, 42, 54)", color: "rgb(248, 248, 242)" };
  const chosen = terminalThemes({ light: "One Light", dark: "Dracula" });
  const colorsNow = async () => {
    const { pane, color } = await look();
    return { pane, color };
  };

  it("draws the terminal with the theme of the system's appearance, and with the other one when it changes", async () => {
    await openTerminal({ terminal_themes: chosen });
    await setDark(false);
    await browser.waitUntil(async () => (await look()).pane === light.pane, { timeoutMsg: "the terminal never took the light theme" });
    expect(await colorsNow()).toEqual(light);
    await setDark(true);
    await browser.waitUntil(async () => (await look()).pane === dark.pane, { timeoutMsg: "the terminal never took the dark theme" });
    expect(await colorsNow()).toEqual(dark);
    await setDark(false);
    await browser.waitUntil(async () => (await look()).pane === light.pane, { timeoutMsg: "the terminal never went back to the light theme" });
    expect(await colorsNow()).toEqual(light);
  });

  it("draws the terminals again with a theme chosen in the settings, with no restart", async () => {
    await openTerminal({ terminal_themes: chosen });
    await setDark(true);
    await browser.waitUntil(async () => (await look()).pane === dark.pane, { timeoutMsg: "the terminal never took the dark theme" });
    await $("#nav-settings").click();
    await $("#settings-tab-orca").click();
    const set = await mock("terminal_theme_set", { light: "One Light", dark: "Ghostty Default Style Dark", appearance: "system" });
    await chooseTheme("dark", "Ghostty Default Style Dark");
    expect(await waitForCalls(set)).toEqual([{ selection: { light: "One Light", dark: "Ghostty Default Style Dark", appearance: "system" } }]);
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await look()).pane === "rgb(16, 32, 58)", { timeoutMsg: "the terminal never took the chosen theme" });
    // The theme of the other appearance is unchanged.
    await setDark(false);
    await browser.waitUntil(async () => (await look()).pane === light.pane, { timeoutMsg: "the terminal never took the light theme" });
  });

  it("draws the light theme whatever the system's appearance is when the appearance is fixed to light", async () => {
    await openTerminal({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula", appearance: "light" }) });
    await setDark(true);
    await browser.waitUntil(async () => (await look()).pane === light.pane, { timeoutMsg: "the terminal never took the light theme" });
    expect(await colorsNow()).toEqual(light);
    // A change of the system's appearance does not move it, and the pane keeps its ground.
    await setDark(false);
    await setDark(true);
    expect(await colorsNow()).toEqual(light);
  });

  it("draws the dark theme whatever the system's appearance is when the appearance is fixed to dark", async () => {
    await openTerminal({ terminal_themes: terminalThemes({ light: "One Light", dark: "Dracula", appearance: "dark" }) });
    await setDark(false);
    await browser.waitUntil(async () => (await look()).pane === dark.pane, { timeoutMsg: "the terminal never took the dark theme" });
    expect(await colorsNow()).toEqual(dark);
    await setDark(true);
    await setDark(false);
    expect(await colorsNow()).toEqual(dark);
  });

  it("draws the terminals again at once when the appearance is chosen in the settings, and follows the system again with 'system'", async () => {
    await openTerminal({ terminal_themes: chosen });
    await setDark(true);
    await browser.waitUntil(async () => (await look()).pane === dark.pane, { timeoutMsg: "the terminal never took the dark theme" });
    await $("#nav-settings").click();
    await $("#settings-tab-orca").click();
    const set = await mock("terminal_theme_set", { light: "One Light", dark: "Dracula", appearance: "light" });
    await chooseAppearance("light");
    expect(await waitForCalls(set)).toEqual([{ selection: { light: "One Light", dark: "Dracula", appearance: "light" } }]);
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await look()).pane === light.pane, { timeoutMsg: "the terminal never took the fixed light theme" });
    await mock("terminal_theme_set", { light: "One Light", dark: "Dracula", appearance: "system" });
    await $("#nav-settings").click();
    await chooseAppearance("system");
    await $("#nav-orca").click();
    await browser.waitUntil(async () => (await look()).pane === dark.pane, { timeoutMsg: "the terminal never followed the system again" });
  });
});

describe("orca: files on a terminal (A-10)", () => {
  const dropped = (repo: string, name = "shot.png") => `/work/${repo}/.orca/drops/${name}`;
  // What `orca_attach_file` answers for an image: the path with its blank, to be pasted as a bracketed paste.
  const attached = (repo: string, name = "shot.png") => ({ text: `${dropped(repo, name)} `, bracketed: true });
  // What it answers for any other file: the path in quotes with its blank, to be typed as it is.
  const attachedNote = (repo: string, name = "notes.txt") => ({ text: `'${dropped(repo, name)}' `, bracketed: false });
  const NOTE = btoa("hello");
  const shown = ".orca-term-box:not([hidden]) .xterm-helper-textarea";
  const area = ".orca-term";
  const inputs = (command: string) => callsOf(command).then((calls) => calls.map((c) => (c as { text: string }).text));

  // The screen with the terminal of the project example-app shown: the mirror of this machine, else the stream of Studio.
  async function openMirror() {
    await openOrca(orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh")] }));
    await mock("orca_terminal_read", ["$"]);
    await selectProject("example-app");
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    await waitForCalls("orca_terminal_read");
  }
  async function openStream() {
    await openOrca(orcaOverview([], [], { target: "Studio", environments: ["Studio"] }));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees(), [orcaTerminal("example-app", "zsh")]));
    await selectProject("example-app");
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-btn").click();
    await waitForCalls("orca_stream_terminal");
  }

  it("puts a pasted image in the worktree of a terminal of this machine and types its path there", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attached("example-app"));
    const input = await mock("orca_terminal_input", null);
    expect(await fire("paste", shown, [image()])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "shot.png", data: PNG, environment: null }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_example-app_zsh", text: `${dropped("example-app")} ` }]);
  });

  it("puts a pasted file that is not an image in the worktree and types its quoted path as it is", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attachedNote("example-app"));
    const input = await mock("orca_terminal_input", null);
    expect(await fire("paste", shown, [note])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "notes.txt", data: NOTE, environment: null }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_example-app_zsh", text: `'${dropped("example-app", "notes.txt")}' ` }]);
  });

  it("leaves a paste with no file to the terminal", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attached("example-app"));
    await fire("paste", shown, []);
    await settle();
    expect(await callsOf(attach)).toEqual([]);
  });

  it("takes images dropped on the terminal, cancels a dragover that carries a file, and types the paths in order on one line", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attached("example-app", "first.png"));
    const input = await mock("orca_terminal_input", null);
    expect(await fire("dragover", area, [image()])).toBe(true);
    expect(await fire("dragover", area, [])).toBe(false);
    expect(await fire("drop", area, [image("first.png"), image("second.png")])).toBe(true);
    expect((await waitForCalls(attach, 2)).map((c) => (c as { name: string }).name)).toEqual(["first.png", "second.png"]);
    await waitForCalls(input);
    expect(await inputs(input)).toEqual([`${dropped("example-app", "first.png")} ${dropped("example-app", "first.png")} `]);
  });

  it("puts a dropped file that is not an image in the worktree and types its quoted path as it is", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attachedNote("example-app"));
    const input = await mock("orca_terminal_input", null);
    expect(await fire("dragover", area, [note])).toBe(true);
    expect(await fire("drop", area, [note])).toBe(true);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "notes.txt", data: NOTE, environment: null }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_example-app_zsh", text: `'${dropped("example-app", "notes.txt")}' ` }]);
  });

  it("refuses a file over 20 MiB with the message, without reading it or calling the command, and types nothing", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attachedNote("example-app"));
    const input = await mock("orca_terminal_input", null);
    await fire("drop", area, [huge]);
    await expect($(CARD)).toHaveText("ファイルは 20 MiB までです");
    expect(await callsOf(attach)).toEqual([]);
    expect(await callsOf(input)).toEqual([]);
  });

  it("shows the message of a file that cannot be put and types nothing", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", rejects("SSH の接続先の worktree にはファイルを添付できません"));
    const input = await mock("orca_terminal_input", null);
    await fire("paste", shown, [image()]);
    await waitForCalls(attach);
    await expect($(CARD)).toHaveText("SSH の接続先の worktree にはファイルを添付できません");
    expect(await callsOf(input)).toEqual([]);
  });

  it("does not take a file dropped anywhere else, and does not let the webview navigate to it", async () => {
    await openMirror();
    const attach = await mock("orca_attach_file", attached("example-app"));
    const before = await browser.execute(() => location.href);
    expect(await fire("dragover", "document", [image()])).toBe(true);
    expect(await fire("drop", "document", [image()])).toBe(true);
    expect(await fire("drop", "#orca-feed", [image()])).toBe(true);
    // A drag that holds no file is not touched.
    expect(await fire("drop", "document", [])).toBe(false);
    expect(await browser.execute(() => location.href)).toBe(before);
    expect(await callsOf(attach)).toEqual([]);
  });

  it("puts the image in the worktree of the Claude session shown, with the target", async () => {
    await openOrca(orcaOverview([], [], { target: "Studio", environments: ["Studio"] }));
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    await selectProject("example-api");
    await waitForCalls("orca_stream_terminal");
    const attach = await mock("orca_attach_file", attached("example-api"));
    const input = await mock("orca_stream_input", null);
    await fire("paste", shown, [image()]);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-api", name: "shot.png", data: PNG, environment: "Studio" }]);
    expect(await waitForCalls(input)).toEqual([{ environment: "Studio", handle: "term_example-api", text: `${dropped("example-api")} `, viewport: PANE }]);
  });

  it("types the path in the terminal streamed from a saved environment, to its handle", async () => {
    await openStream();
    const attach = await mock("orca_attach_file", attached("example-app"));
    const input = await mock("orca_stream_input", null);
    await fire("drop", area, [image()]);
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "shot.png", data: PNG, environment: "Studio" }]);
    expect(await waitForCalls(input)).toEqual([{ environment: "Studio", handle: "term_example-app_zsh", text: `${dropped("example-app")} `, viewport: PANE }]);
  });

  it("types the text of a file whose answer is not bracketed as it is, and pastes a bracketed one, in a terminal that asked for the bracketed paste", async () => {
    await openStream();
    await sendTerm({ kind: "output", data: "\x1b[?2004h" });
    const attach = await mock("orca_attach_file", attachedNote("example-app"));
    const input = await mock("orca_stream_input", null);
    await fire("paste", shown, [note]);
    await waitForCalls(attach);
    expect(await inputs(input)).toEqual([`'${dropped("example-app", "notes.txt")}' `]);
    await mock("orca_attach_file", attached("example-app"));
    await fire("paste", shown, [image()]);
    await browser.waitUntil(async () => (await inputs(input)).length === 2, { timeoutMsg: "the bracketed paste never went" });
    expect((await inputs(input))[1]).toBe(`\x1b[200~${dropped("example-app")} \x1b[201~`);
  });

  it("does not type the path in another terminal when the tab changed while the image went", async () => {
    await openStream();
    const attach = await mock("orca_attach_file", holds);
    const input = await mock("orca_stream_input", null);
    await fire("paste", shown, [image()]);
    await waitForCalls(attach);
    await selectProject("example-api");
    await waitForCalls("orca_stream_terminal", 2);
    await release(attach, attached("example-app"));
    await settle();
    expect(await callsOf(input)).toEqual([]);
  });
});

