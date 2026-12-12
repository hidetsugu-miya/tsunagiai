// `orca_popout_open` is called through the app's own bridge, the fixtures of the page being cut off for it.
// The red button, the pin that keeps the window on top and the end of the main window are checked by hand (`tauri dev`), as WebDriver cannot press them.
import type { OrcaBot } from "../../ts/bindings/OrcaBot";
import type { OrcaDiffRow } from "../../ts/bindings/OrcaDiffRow";
import type { OrcaFileDiff } from "../../ts/bindings/OrcaFileDiff";
import type { OrcaFileText } from "../../ts/bindings/OrcaFileText";
import type { OrcaGitChange } from "../../ts/bindings/OrcaGitChange";
import type { OrcaSaved } from "../../ts/bindings/OrcaSaved";
import type { PopoutPage } from "../../ts/bindings/PopoutPage";
import type { PopoutTab } from "../../ts/bindings/PopoutTab";
import { ANTIGRAVITY, antigravity, beside, CLAUDE, charBoxes, claudeAgent, CONTENT, menuItems, noPane, openOrca, orcaOverview, pickItem, pressPlus, sample, SCRATCHPAD, selectProject, tabTitles, TERMINAL, typeIn, waitForText, worktrees } from "../orca-support";
import { account, askScreen, boot, callsOf, calendarChoices, claudeReady, count, databaseCell, databaseProfile, databaseRecords, databaseTable, emitEvent, fire, holds, image, inbox, isoDate, mock, mocks, note, onceId, orcaRow, orcaTerminal, orcaWorktree, PNG, popoutTab, rejects, release, rowOf, sendPopoutClose, sendPopoutRestore, sendPopoutTab, sendPopoutTodoRead, sendTerm, setClock, settle, sideChannel, sideWorkspace, slackLoad, slackThread, slackTs, textsOf, threadDetail, threadLoaded, threadMessage, timeline, timelineMessage, timers, todoData, waitForText as waitForTextOf, waitForCalls, waitForCount, weekOfToday, CARD } from "../support";

type Bridge = { __TAURI_INTERNALS__: { invoke: (command: string, args: object) => Promise<unknown> }; __TAURI__: { core: { Channel: new () => object } } };
type RealSlot = { done: boolean; value?: unknown };
type RealWindow = Bridge & { __e2e_real__?: Record<string, RealSlot> };

let realCount = 0;

// Calls a command of Rust from the page that is shown, past the fixtures; a refusal is answered as {refused} (an `error` key would be read by the driver as its own failure).
// Starts `invoke` in a synchronous `execute` and polls with `waitUntil` instead of `execute/async`, which has a 3 s script timeout and can stall when WKWebView creates or destroys a window.
async function real(command: string, args: object = {}, withChannel = false): Promise<unknown> {
  const id = `real-${++realCount}`;
  await browser.execute(
    (slotId, c, a, chan) => {
      const w = window as unknown as RealWindow;
      w.__e2e_real__ ??= {};
      if (slotId in w.__e2e_real__) return;
      const slot: RealSlot = { done: false };
      w.__e2e_real__[slotId] = slot;
      const finish = (value: unknown) => {
        slot.value = value;
        slot.done = true;
      };
      try {
        const payload = chan ? { ...a, channel: new w.__TAURI__.core.Channel() } : a;
        w.__TAURI_INTERNALS__.invoke(c, payload).then(finish, (e) => finish({ refused: String(e) }));
      } catch (e) {
        finish({ refused: String(e) });
      }
    },
    id,
    command,
    args,
    withChannel,
  );
  let result: unknown;
  await browser.waitUntil(
    async () => {
      const state = await browser.execute((slotId) => {
        const slot = (window as unknown as RealWindow).__e2e_real__?.[slotId];
        return slot?.done ? { value: slot.value } : null;
      }, id);
      if (state === null) return false;
      result = state.value;
      return true;
    },
    { interval: 50, timeoutMsg: `${command} did not answer` },
  );
  return result;
}

const shell = popoutTab("orca:term_a", "term_a", "zsh");
const opened: string[] = [];

// The sessionStorage of a window is its own, so each starts with none.
async function openWindow(tab: PopoutTab, fixtures: Record<string, unknown> = {}) {
  await browser.switchToWindow("main");
  // Record before `orca_popout_open` so `afterEach` still ends the window if the command times out after Rust built it (`orca_popout_end` is a no-op when no window exists).
  opened.push(tab.tab);
  const label = (await real("orca_popout_open", { tab })) as string;
  await browser.waitUntil(async () => (await browser.getWindowHandles()).includes(label), { timeoutMsg: `the window ${label} never came` });
  await browser.switchToWindow(label);
  await browser.waitUntil(async () => (await browser.getUrl()).endsWith("/popout.html"), { timeoutMsg: `the window showed ${await browser.getUrl()}` });
  await boot({ orca_popout_attach: tab, ...fixtures });
  return label;
}

const screenText = () => $("#popout-term .orca-term-box:not([hidden]) .xterm-rows").getText();
const typeInTerminal = async (keys: string[]) => {
  await $("#popout-term .orca-term-box:not([hidden]) .xterm-screen").click();
  await browser.keys(keys);
};

describe("orca: the window of a tab (A-46)", () => {
  afterEach(async () => {
    // The windows of the spec end through Rust, so the next spec of the app finds the main window alone.
    await browser.switchToWindow("main");
    for (const tab of opened.splice(0)) await real("orca_popout_end", { tab });
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, { timeoutMsg: "a window stayed" });
  });

  it("draws the icon and the name of the tab in a header that moves the window, with the pin and the button that puts the tab back, and no strip of tabs", async () => {
    await openWindow(shell);
    await expect($("#popout-name")).toHaveText("zsh");
    const icon = await browser.execute(() => {
      const i = document.querySelector<HTMLElement>("#popout-icon .orca-ic")!;
      return [i.dataset.status, i.getAttribute("aria-label")];
    });
    expect(icon).toEqual(["done", "起動中"]);
    expect(await browser.execute(() => document.getElementById("popout-head")!.getAttribute("data-tauri-drag-region"))).toBe("deep");
    await expect($("#popout-pin")).toHaveAttribute("aria-label", "最前面に固定");
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
    await expect($("#popout-restore")).toHaveAttribute("aria-label", "戻す");
    expect(await browser.execute(() => [...document.querySelectorAll("#orca-rail-top button")].map((b) => (b as HTMLElement).dataset.mode))).toEqual(["files", "history", "server", "sessions"]);
    expect(await count("#popout-modes")).toBe(0);
    expect(await count("#orca-files-bar")).toBe(0);
    expect(await browser.execute(() => [...document.querySelectorAll("#popout-head > button")].map((b) => b.id))).toEqual(["popout-pin", "popout-restore"]);
    expect(await count(".orca-tabs")).toBe(0);
  });

  it("draws no dot of a group, and opens no edit of a group from the title, in the window of a terminal", async () => {
    await openWindow(shell);
    await expect($("#popout-dot")).not.toBeDisplayed();
    await browser.execute((once) => window.__e2e_once__(once) && document.getElementById("popout-title")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
    expect(await count(".project-group-pop")).toBe(0);
    expect(await real("orca_popout_group_edit", { name: "renamed", color: "blue" })).toEqual({ refused: "このウィンドウはグループのウィンドウではありません" });
  });

  it("shows the label of the pin and of the button that puts the tab back as the tooltip of the app, and no native title", async () => {
    await openWindow(shell);
    expect(await browser.execute(() => [...document.querySelectorAll("#popout-head button")].every((b) => !b.hasAttribute("title")))).toBe(true);
    for (const [id, label] of [["popout-pin", "最前面に固定"], ["popout-restore", "戻す"]]) {
      // The window has no pointer to put over the button, so the mouseover that the tooltip listens for is dispatched, once.
      await browser.execute((once, target) => window.__e2e_once__(once) && document.getElementById(target)!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })), onceId(), id);
      await expect($(".tooltip")).toBeDisplayed();
      await expect($(".tooltip")).toHaveText(label);
    }
  });

  it("shows the Claude session as a terminal, with the status of the list in its icon", async () => {
    const session = popoutTab("claude:p", "term_c", "Write the docs", { status: "working", label: "作業中", content: { kind: "claude", handle: "term_c", path: "/work/example-app", stream: false, ended: false } });
    await openWindow(session, { orca_terminal_read: ["$ claude", "> Write the docs"] });
    await expect($("#popout-name")).toHaveText("Write the docs");
    expect(await browser.execute(() => document.querySelector<HTMLElement>("#popout-icon .orca-ic")!.dataset.status)).toBe("working");
    expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_c" });
    await browser.waitUntil(async () => (await screenText()).includes("Write the docs"), { timeoutMsg: "the screen never showed" });
  });

  it("shows the session bar for a single Claude session popout and opens the stats modal, and hides it for a file popout (#2466)", async () => {
    const boundSession = {
      id: "local:claude:sess-single-1",
      machine: "local",
      environment: null,
      agent: "claude",
      nativeId: "sess-single-1",
      profile: null,
      cwd: "/work/example-app",
      branch: "main",
      title: "Write the docs",
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_120_000,
      truncated: false,
      nPrompt: 1,
      nRead: 2,
      nEdit: 1,
      nCmd: 1,
      nCmdFail: 0,
      nExternal: 0,
      nHookReject: 0,
      nUserReject: 0,
      nLinks: 2,
      tokIn: 1000,
      tokOut: 500,
      tokCacheRead: 0,
      tokCacheWrite: 0,
      subTokTotal: 0,
      activeMs: 10_000,
      terminal: "term_c",
      lastSyncedAt: 1_700_000_120_000,
    };
    const boundDetail = {
      session: boundSession,
      files: [{ path: "/work/example-app/src/main.rs", reads: 2, edits: 1 }],
      commands: [],
      domains: [],
      denials: [],
      timeline: [],
      links: [],
    };
    const session = popoutTab("claude:p", "term_c", "Write the docs", { status: "working", label: "作業中", content: { kind: "claude", handle: "term_c", path: "/work/example-app", stream: false, ended: false } });
    await openWindow(session, {
      orca_terminal_read: ["$ claude", "> Write the docs"],
      session_list: [boundSession],
      session_live_bindings: [{ environment: null, terminal: "term_c", paneKey: null, agent: "claude", nativeId: "sess-single-1", sessionId: "local:claude:sess-single-1" }],
      session_detail: boundDetail,
    });
    await waitForCalls("session_list", 1);
    await waitForCalls("session_live_bindings", 1);
    await expect($("#popout-sbar")).toBeDisplayed();
    await expect($("#popout-sbar .orca-sbar-links")).toHaveText("2");
    await expect($("#popout-sbar .orca-sbar-stats")).toBeDisplayed();
    expect(await count("#popout-sbar .orca-sbar-btn")).toBe(2);
    await $("#popout-sbar .orca-sbar-stats").click();
    await expect($("#orca-session-modal")).toBeDisplayed();
    await expect($('.orca-smodal-tab[data-tab="files"]')).toHaveAttribute("aria-selected", "true");
    await expect($(".orca-ssum-path")).toHaveText("src/main.rs");

    const memo = popoutTab("file:7", "", "memo.md", { label: "", content: { kind: "file", path: "/work/example-app", relative: "notes/memo.md", server: null } });
    await openWindow(memo, {
      orca_file_read: { content: "a note\n", crlf: false, signature: "sig-1", language: "plaintext" } satisfies OrcaFileText,
      session_list: [boundSession],
      session_live_bindings: [{ environment: null, terminal: "term_c", paneKey: null, agent: "claude", nativeId: "sess-single-1", sessionId: "local:claude:sess-single-1" }],
    });
    await waitForText("a note\n");
    await expect($("#popout-sbar")).not.toBeDisplayed();
    expect(await callsOf("session_list")).toEqual([]);
    expect(await callsOf("session_live_bindings")).toEqual([]);
  });

  it("mirrors the terminal of this machine, and sends the keys typed to its handle", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"] });
    expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_a" });
    const input = await mock("orca_terminal_input", null);
    await typeInTerminal(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_a")).toBe(true);
  });

  it("answers no terminal-open or preview-open request of the screen, which only the main window takes (#2510)", async () => {
    const label = await openWindow(shell, { orca_terminal_read: ["$"] });
    await waitForCalls("orca_terminal_read");
    // `tab-*` windows have `core:event:allow-listen` only, so Tauri events are emitted from `main`.
    await browser.switchToWindow("main");
    await emitEvent("screen-bridge-ask", { id: 2001, op: "write", target: "terminal-open", fields: { path: "/work/example-app", command: "aws login --profile example --remote" } });
    await emitEvent("screen-bridge-ask", { id: 2002, op: "write", target: "preview-open", fields: { path: "/work/example-app", relative: "tmp/report.html" } });
    await browser.switchToWindow(label);
    await settle();
    await settle();
    expect(((await callsOf("screen_bridge_answer")) as { id: number }[]).map((c) => c.id)).toEqual([]);
  });

  it("streams the terminal of a saved environment, draws what it sends, and stops the stream when the tab is put back", async () => {
    const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: "/work/example-app", stream: true, ended: false } });
    await openWindow(streamed);
    const [shown] = (await waitForCalls("orca_stream_terminal")) as { environment: string; handle: string; generation: number }[];
    expect(shown).toMatchObject({ environment: "Studio", handle: "term_a", generation: expect.any(Number) });
    expect(await callsOf("orca_terminal_read")).toEqual([]);
    await sendTerm({ kind: "snapshot", data: "$ claude\r\n> Write the docs", cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes("Write the docs"), { timeoutMsg: "the screen never showed" });
    await $("#popout-restore").click();
    expect(await waitForCalls("orca_popout_restore")).toEqual([null]);
    expect(await waitForCalls("orca_stream_terminal_close")).toEqual([{ environment: "Studio", handle: "term_a", generation: shown.generation }]);
  });

  it("takes a file dropped on the terminal of this machine, marks it while over, and types the path to its handle", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"] });
    await waitForCalls("orca_terminal_read");
    const attach = await mock("orca_attach_file", { text: "/work/example-app/.orca/drops/shot.png ", bracketed: true });
    const input = await mock("orca_terminal_input", null);
    expect(await fire("dragover", "#popout-term", [image()])).toBe(true);
    await expect($("#popout-term")).toHaveElementClass("dropping");
    expect(await fire("drop", "#popout-term", [image()])).toBe(true);
    await expect($("#popout-term")).not.toHaveElementClass("dropping");
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "shot.png", data: PNG, environment: null }]);
    expect(await waitForCalls(input)).toEqual([{ handle: "term_a", text: "/work/example-app/.orca/drops/shot.png " }]);
  });

  it("takes a file dropped on a streamed terminal of a saved environment and sends the path to its stream", async () => {
    const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: "/work/example-app", stream: true, ended: false } });
    await openWindow(streamed);
    await waitForCalls("orca_stream_terminal");
    const attach = await mock("orca_attach_file", { text: "'/work/example-app/.orca/drops/notes.txt' ", bracketed: false });
    const input = await mock("orca_stream_input", null);
    expect(await fire("dragover", "#popout-term", [note])).toBe(true);
    await expect($("#popout-term")).toHaveElementClass("dropping");
    expect(await fire("drop", "#popout-term", [note])).toBe(true);
    await expect($("#popout-term")).not.toHaveElementClass("dropping");
    expect(await waitForCalls(attach)).toEqual([{ path: "/work/example-app", name: "notes.txt", data: btoa("hello"), environment: "Studio" }]);
    expect(await waitForCalls(input)).toEqual([expect.objectContaining({ environment: "Studio", handle: "term_a", text: "'/work/example-app/.orca/drops/notes.txt' " })]);
  });

  it("cancels a file dropped outside the terminal so the window does not navigate to it, and leaves a drag with no file alone", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"] });
    await waitForCalls("orca_terminal_read");
    const attach = await mock("orca_attach_file", { text: "/work/example-app/.orca/drops/shot.png ", bracketed: true });
    const before = await browser.execute(() => location.href);
    expect(await fire("dragover", "#popout-head", [image()])).toBe(true);
    await expect($("#popout-term")).not.toHaveElementClass("dropping");
    expect(await fire("drop", "#popout-head", [image()])).toBe(true);
    expect(await fire("dragover", "document", [image()])).toBe(true);
    expect(await fire("drop", "document", [image()])).toBe(true);
    expect(await fire("dragover", "#popout-head", [])).toBe(false);
    expect(await fire("drop", "document", [])).toBe(false);
    expect(await browser.execute(() => location.href)).toBe(before);
    expect(await callsOf(attach)).toEqual([]);
  });

  it("cancels a file dropped on a non-terminal tab so the window does not navigate to it", async () => {
    const memo = popoutTab("file:7", "", "memo.md", { label: "", content: { kind: "file", path: "/work/example-app", relative: "notes/memo.md", server: null } });
    await openWindow(memo, { orca_file_read: { content: "a note\n", crlf: false, signature: "sig-1", language: "plaintext" } satisfies OrcaFileText });
    await waitForText("a note\n");
    const attach = await mock("orca_attach_file", { text: "/work/example-app/.orca/drops/shot.png ", bracketed: true });
    const before = await browser.execute(() => location.href);
    expect(await fire("dragover", "#popout-file", [image()])).toBe(true);
    expect(await fire("drop", "#popout-file", [image()])).toBe(true);
    expect(await fire("drop", "#popout-head", [image()])).toBe(true);
    expect(await fire("drop", "#popout-file", [])).toBe(false);
    expect(await browser.execute(() => location.href)).toBe(before);
    expect(await callsOf(attach)).toEqual([]);
  });

  it("pins the window and lets it go: the button says which, and the command is asked for each press", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"] });
    const pin = await mock("orca_popout_pin", null);
    await $("#popout-pin").click();
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "true");
    await $("#popout-pin").click();
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
    expect(await waitForCalls(pin, 2)).toEqual([{ pinned: true }, { pinned: false }]);
  });

  it("draws the pin as pressed in a window that was pinned when the app ended, and as not pressed in one that was not (#1895)", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"], orca_popout_pinned: true });
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "true");
    const pin = await mock("orca_popout_pin", null);
    await $("#popout-pin").click();
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
    expect(await waitForCalls(pin)).toEqual([{ pinned: false }]);
    await openWindow(popoutTab("orca:term_b", "term_b", "bash"), { orca_terminal_read: ["$"], orca_popout_pinned: false });
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the message and leaves the pin as it is when the state of the pin cannot be read", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"], orca_popout_pinned: rejects("読めませんでした") });
    await expect($(CARD)).toHaveText("読めませんでした");
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
  });

  it("goes back to the button's old state, and shows the message, when the pin fails", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"] });
    const pin = await mock("orca_popout_pin", rejects("固定できませんでした"));
    await $("#popout-pin").click();
    await waitForCalls(pin);
    await expect($(CARD)).toHaveText("固定できませんでした");
    await expect($("#popout-pin")).toHaveAttribute("aria-pressed", "false");
  });

  it("applies all font settings including calendar, todoList, orcaList, and orcaPane in the popout window (#2480)", async () => {
    await openWindow(shell, {
      orca_terminal_read: ["$"],
      font_settings: {
        app: { family: null, size: 14 },
        mail: { family: null, size: 14 },
        calendar: { family: "Hiragino Sans", size: 16 },
        todoList: { family: "Menlo", size: 12 },
        todoWork: { family: null, size: 14 },
        slack: { family: null, size: 14 },
        orcaList: { family: "Times New Roman", size: 15 },
        orcaPane: { family: "Hiragino Sans", size: 13 },
        orcaWork: { family: null, size: 13 },
        editor: { family: null, size: 12.5 },
        mono: { family: null, size: 14 },
      },
    });
    const vars = await browser.execute(() => {
      const s = document.documentElement.style;
      return {
        ffCalendar: s.getPropertyValue("--ff-calendar"),
        fsCalendar: s.getPropertyValue("--fs-calendar"),
        ffTodoList: s.getPropertyValue("--ff-todo-list"),
        fsTodoList: s.getPropertyValue("--fs-todo-list"),
        ffOrcaList: s.getPropertyValue("--ff-orca-list"),
        fsOrcaList: s.getPropertyValue("--fs-orca-list"),
        ffOrcaPane: s.getPropertyValue("--ff-orca-pane"),
        fsOrcaPane: s.getPropertyValue("--fs-orca-pane"),
      };
    });
    expect(vars).toEqual({
      ffCalendar: '"Hiragino Sans", var(--ff-base)',
      fsCalendar: String(16 / 14),
      ffTodoList: '"Menlo", var(--ff-base)',
      fsTodoList: String(12 / 14),
      ffOrcaList: '"Times New Roman", var(--ff-base)',
      fsOrcaList: String(15 / 14),
      ffOrcaPane: '"Hiragino Sans", var(--ff-base)',
      fsOrcaPane: String(13 / 14),
    });
  });

  it("shows the ログを見る button on an error card in the popout window and opens the log folder when pressed (#2480)", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"], orca_popout_pinned: rejects("読めませんでした") });
    await expect($(CARD)).toHaveText("読めませんでした");
    await expect($(".error-card-log")).toBeDisplayed();
    await expect($(".error-card-log")).toHaveText("ログを見る");
    const openFolder = await mock("log_open_folder", null);
    await $(".error-card-log").click();
    expect(await waitForCalls(openFolder)).toHaveLength(1);
  });

  it("draws what the Orca screen says of the tab now, and follows the terminal to a stream when the screen's list streams", async () => {
    await openWindow(shell, { orca_terminal_read: ["$"], ...timers({ orcaMirror: 250 }) });
    await waitForCalls("orca_terminal_read");
    await sendPopoutTab({ ...shell, title: "zsh (api)", status: "working", label: "作業中", environment: "Studio", content: { kind: "terminal", handle: "term_a", path: "/work/example-app", stream: true, ended: false } });
    await expect($("#popout-name")).toHaveText("zsh (api)");
    expect(await browser.execute(() => document.querySelector<HTMLElement>("#popout-icon .orca-ic")!.dataset.status)).toBe("working");
    expect((await waitForCalls("orca_stream_terminal"))[0]).toMatchObject({ environment: "Studio", handle: "term_a" });
  });

  describe("file: links in a terminal", () => {
    const WORKTREE = "/work/example-app";
    const osc8 = (uri: string, word: string) => `\x1b]8;;${uri}\x1b\\${word}\x1b]8;;\x1b\\`;
    const shownBox = "#popout-term .orca-term-box:not([hidden])";
    const aim = (needle: string) =>
      browser.execute(
        (selector, text) => {
          const walker = document.createTreeWalker(document.querySelector(`${selector} .xterm-rows`)!, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf(text);
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + text.length);
            const box = range.getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          }
          throw new Error(`no "${text}" on the screen`);
        },
        shownBox,
        needle,
      );
    const mouse = (type: "mousemove" | "mousedown" | "mouseup" | "contextmenu", at: { x: number; y: number }, init: MouseEventInit) =>
      browser.execute(
        (selector, t, point, extra) => {
          document.querySelector(`${selector} .xterm-screen`)!.dispatchEvent(new MouseEvent(t, { clientX: point.x, clientY: point.y, button: 0, bubbles: true, cancelable: true, ...extra }));
        },
        shownBox,
        type,
        at,
        init,
      );
    async function clickOn(needle: string, init: MouseEventInit = {}) {
      const at = await aim(needle);
      await mouse("mousemove", at, init);
      await browser.pause(100);
      await mouse("mousedown", at, init);
      await mouse("mouseup", at, init);
    }
    async function clickPathOn(needle: string, init: MouseEventInit = {}) {
      const at = await aim(needle);
      await mouse("mousemove", at, init);
      await browser.pause(250);
      await mouse("mousedown", at, init);
      await mouse("mouseup", at, init);
    }
    async function rightClickOn(needle: string) {
      const at = await aim(needle);
      await mouse("mousemove", at, {});
      await browser.pause(250);
      await mouse("contextmenu", at, { button: 2 });
    }

    it("opens an HTML file inside the worktree in the browser when its file: link is ⌘+clicked, without calling orca_open_url", async () => {
      const uri = `file://${WORKTREE}/tmp/page.html`;
      await openWindow(shell, { orca_terminal_read: ["$ open", osc8(uri, "pagelink")] });
      await browser.waitUntil(async () => (await screenText()).includes("pagelink"), { timeoutMsg: "the screen never showed" });
      const [relative, browserOpen, popoutOpen, openUrl] = await mocks({
        orca_link_relative: "tmp/page.html",
        orca_file_open_in_browser: null,
        orca_popout_open_file: null,
        orca_open_url: null,
      });
      await clickOn("pagelink", { metaKey: true });
      expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: null }]);
      expect(await callsOf(relative)).toEqual([{ uri, path: WORKTREE }]);
      expect(await callsOf(popoutOpen)).toEqual([]);
      expect(await callsOf(openUrl)).toEqual([]);
    });

    it("opens a non-HTML file inside the worktree in the main window's work pane via orca_popout_open_file", async () => {
      const uri = `file://${WORKTREE}/src/main.rs`;
      await openWindow(shell, { orca_terminal_read: ["$ open", osc8(uri, "mainlink")] });
      await browser.waitUntil(async () => (await screenText()).includes("mainlink"), { timeoutMsg: "the screen never showed" });
      const [, popoutOpen, browserOpen, openUrl] = await mocks({
        orca_link_relative: "src/main.rs",
        orca_popout_open_file: null,
        orca_file_open_in_browser: null,
        orca_open_url: null,
      });
      await clickOn("mainlink", { metaKey: true });
      expect(await waitForCalls(popoutOpen)).toEqual([{ path: WORKTREE, relative: "src/main.rs" }]);
      expect(await callsOf(browserOpen)).toEqual([]);
      expect(await callsOf(openUrl)).toEqual([]);
    });

    it("opens a file: link outside the worktree on this machine via orca_link_open", async () => {
      const uri = "file:///Users/me/notes/proposal.html";
      await openWindow(shell, { orca_terminal_read: ["$ open", osc8(uri, "outlink")] });
      await browser.waitUntil(async () => (await screenText()).includes("outlink"), { timeoutMsg: "the screen never showed" });
      const [relative, linkOpen, browserOpen, popoutOpen, openUrl] = await mocks({
        orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
        orca_link_open: null,
        orca_file_open_in_browser: null,
        orca_popout_open_file: null,
        orca_open_url: null,
      });
      await clickOn("outlink", { metaKey: true });
      expect(await waitForCalls(linkOpen)).toEqual([{ uri }]);
      expect(await callsOf(relative)).toEqual([{ uri, path: WORKTREE }]);
      expect(await callsOf(browserOpen)).toEqual([]);
      expect(await callsOf(popoutOpen)).toEqual([]);
      expect(await callsOf(openUrl)).toEqual([]);
    });

    it("shows the refusal card and does not call orca_link_open for a file: link outside the worktree in a saved environment", async () => {
      const uri = "file:///etc/hosts";
      const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: WORKTREE, stream: true, ended: false } });
      await openWindow(streamed);
      await waitForCalls("orca_stream_terminal");
      await browser.pause(300);
      await sendTerm({ kind: "snapshot", data: `$ cat\r\n${osc8(uri, "hosts")}`, cols: 80, rows: 24 });
      await browser.waitUntil(async () => (await screenText()).includes("hosts"), { timeoutMsg: "the screen never showed" });
      const [relative, linkOpen, remoteHtml, browserOpen, popoutOpen, openUrl] = await mocks({
        orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
        orca_link_open: null,
        orca_remote_html_open: null,
        orca_file_open_in_browser: null,
        orca_popout_open_file: null,
        orca_open_url: null,
      });
      await clickOn("hosts", { metaKey: true });
      expect(await waitForCalls(relative)).toEqual([{ uri, path: WORKTREE }]);
      await expect($(CARD)).toHaveText("開けるのはワークツリーの中のファイルだけです");
      expect(await callsOf(linkOpen)).toEqual([]);
      expect(await callsOf(remoteHtml)).toEqual([]);
      expect(await callsOf(browserOpen)).toEqual([]);
      expect(await callsOf(popoutOpen)).toEqual([]);
      expect(await callsOf(openUrl)).toEqual([]);
    });

    it("opens an outside-worktree HTML file: link in a saved environment via orca_remote_html_open", async () => {
      const uri = "file:///Users/me/Desktop/report.html";
      const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: WORKTREE, stream: true, ended: false } });
      await openWindow(streamed);
      await waitForCalls("orca_stream_terminal");
      await browser.pause(300);
      await sendTerm({ kind: "snapshot", data: `$ handoff\r\n${osc8(uri, "reportlink")}`, cols: 80, rows: 24 });
      await browser.waitUntil(async () => (await screenText()).includes("reportlink"), { timeoutMsg: "the screen never showed" });
      const [relative, remoteHtml, linkOpen, browserOpen, popoutOpen] = await mocks({
        orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
        orca_remote_html_open: null,
        orca_link_open: null,
        orca_file_open_in_browser: null,
        orca_popout_open_file: null,
      });
      await clickOn("reportlink", { metaKey: true });
      expect(await waitForCalls(remoteHtml)).toEqual([{ path: "/Users/me/Desktop/report.html", environment: "Studio" }]);
      expect(await callsOf(relative)).toEqual([{ uri, path: WORKTREE }]);
      expect(await callsOf(linkOpen)).toEqual([]);
      expect(await callsOf(browserOpen)).toEqual([]);
      expect(await callsOf(popoutOpen)).toEqual([]);
    });

    it("opens plain-text HTML paths in the browser on ⌘+left-click (inside via orca_file_open_in_browser, outside via orca_remote_html_open)", async () => {
      const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: WORKTREE, stream: true, ended: false } });
      await openWindow(streamed);
      await waitForCalls("orca_stream_terminal");
      await browser.pause(300);
      await sendTerm({ kind: "snapshot", data: "$ open\r\ntmp/page.html /Users/me/Desktop/report.html src/main.rs", cols: 80, rows: 24 });
      await browser.waitUntil(async () => (await screenText()).includes("src/main.rs"), { timeoutMsg: "the screen never showed" });
      await mock("orca_term_path", [
        { kind: "inside", path: "tmp/page.html", html: true },
        { kind: "outside", path: "/Users/me/Desktop/report.html", html: true },
        { kind: "inside", path: "src/main.rs", html: false },
      ]);
      const [browserOpen, remoteHtml, popoutOpen] = await mocks({
        orca_file_open_in_browser: null,
        orca_remote_html_open: null,
        orca_popout_open_file: null,
      });
      await clickPathOn("src/main.rs", { metaKey: true });
      await browser.pause(200);
      expect(await callsOf(browserOpen)).toEqual([]);
      expect(await callsOf(remoteHtml)).toEqual([]);
      expect(await callsOf(popoutOpen)).toEqual([]);
      await clickPathOn("tmp/page.html", { metaKey: true });
      expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: "Studio" }]);
      await clickPathOn("report.html", { metaKey: true });
      expect(await waitForCalls(remoteHtml)).toEqual([{ path: "/Users/me/Desktop/report.html", environment: "Studio" }]);
    });

    describe("a picture path opens in a modal of the window (#2416)", () => {
      const SHOT = `data:image/png;base64,${PNG}`;
      const OUTSIDE = "/Users/me/notes/shot.png";
      const modalSrc = () => browser.execute(() => document.querySelector(".orca-image img")?.getAttribute("src") ?? null);

      it("opens a picture inside the worktree and one outside it on ⌘+left-click, one at a time, and reads each as the main window does", async () => {
        await openWindow(shell, { orca_terminal_read: ["$ shot", `tmp/shot.png ${OUTSIDE}`] });
        await browser.waitUntil(async () => (await screenText()).includes("shot.png"), { timeoutMsg: "the screen never showed" });
        await mock("orca_term_path", [
          { kind: "inside", path: "tmp/shot.png", html: false, image: true },
          { kind: "outside", path: OUTSIDE, html: false, image: true },
        ]);
        const [inside, outside, linkOpen] = await mocks({ orca_file_image: SHOT, orca_term_image: SHOT, orca_link_open: null });
        await clickPathOn("tmp/shot.png", { metaKey: true });
        expect(await waitForCalls(inside)).toEqual([{ path: WORKTREE, relative: "tmp/shot.png", environment: null }]);
        await expect($(".orca-image")).toBeDisplayed();
        await expect($(".orca-image-name")).toHaveText("shot.png");
        expect(await modalSrc()).toBe(SHOT);
        await clickPathOn("/Users/me/notes/shot.png", { metaKey: true });
        expect(await waitForCalls(outside)).toEqual([{ path: OUTSIDE, environment: null }]);
        expect(await count(".orca-image")).toBe(1);
        expect(await callsOf(linkOpen)).toEqual([]);
      });

      it("closes with the close button, with Escape and with a click outside the box", async () => {
        await openWindow(shell, { orca_terminal_read: ["$ shot", "tmp/shot.png"] });
        await browser.waitUntil(async () => (await screenText()).includes("shot.png"), { timeoutMsg: "the screen never showed" });
        await mock("orca_term_path", [{ kind: "inside", path: "tmp/shot.png", html: false, image: true }]);
        await mock("orca_file_image", SHOT);
        await clickPathOn("tmp/shot.png", { metaKey: true });
        await expect($(".orca-image")).toBeDisplayed();
        await $(".orca-image-box").click();
        await expect($(".orca-image")).toBeDisplayed();
        await $(".orca-image .icon-btn").click();
        await expect($(".orca-image")).not.toExist();
        await clickPathOn("tmp/shot.png", { metaKey: true });
        await expect($(".orca-image")).toBeDisplayed();
        await browser.keys("Escape");
        await expect($(".orca-image")).not.toExist();
        await clickPathOn("tmp/shot.png", { metaKey: true });
        await expect($(".orca-image")).toBeDisplayed();
        await browser.execute(() => document.querySelector<HTMLElement>(".orca-image")!.click());
        await expect($(".orca-image")).not.toExist();
      });

      it("offers the picture item from the right-click menu, before the editor item inside the worktree and with the default app outside it", async () => {
        await openWindow(shell, { orca_terminal_read: ["$ shot", `tmp/shot.png ${OUTSIDE}`] });
        await browser.waitUntil(async () => (await screenText()).includes("shot.png"), { timeoutMsg: "the screen never showed" });
        await mock("orca_term_path", [
          { kind: "inside", path: "tmp/shot.png", html: false, image: true },
          { kind: "outside", path: OUTSIDE, html: false, image: true },
        ]);
        const inside = await mock("orca_file_image", SHOT);
        await rightClickOn("tmp/shot.png");
        await expect($('.menu[role="menu"]')).toBeDisplayed();
        expect(await menuItems()).toEqual(["画像を見る", "エディタで開く"]);
        await $('.menu[role="menu"]').$("button=画像を見る").click();
        expect(await waitForCalls(inside)).toEqual([{ path: WORKTREE, relative: "tmp/shot.png", environment: null }]);
        await expect($(".orca-image")).toBeDisplayed();
        await $(".orca-image .icon-btn").click();
        await rightClickOn("/Users/me/notes/shot.png");
        await expect($('.menu[role="menu"]')).toBeDisplayed();
        expect(await menuItems()).toEqual(["画像を見る", "既定のアプリで開く"]);
      });

      it("reads a picture outside the worktree through the saved environment, and offers no default-app item there", async () => {
        const streamed = popoutTab("orca:term_a", "term_a", "zsh", { environment: "Studio", content: { kind: "terminal", handle: "term_a", path: WORKTREE, stream: true, ended: false } });
        await openWindow(streamed);
        await waitForCalls("orca_stream_terminal");
        await browser.pause(300);
        await sendTerm({ kind: "snapshot", data: `$ shot\r\n${OUTSIDE}`, cols: 80, rows: 24 });
        await browser.waitUntil(async () => (await screenText()).includes("shot.png"), { timeoutMsg: "the screen never showed" });
        await mock("orca_term_path", [{ kind: "outside", path: OUTSIDE, html: false, image: true }]);
        const [read, linkOpen] = await mocks({ orca_term_image: SHOT, orca_link_open: null });
        await clickPathOn("shot.png", { metaKey: true });
        expect(await waitForCalls(read)).toEqual([{ path: OUTSIDE, environment: "Studio" }]);
        await expect($(".orca-image")).toBeDisplayed();
        await $(".orca-image .icon-btn").click();
        await rightClickOn("shot.png");
        await expect($('.menu[role="menu"]')).toBeDisplayed();
        expect(await menuItems()).toEqual(["画像を見る"]);
        expect(await callsOf(linkOpen)).toEqual([]);
      });

      it("shows the refusal on a card and opens no modal when the picture cannot be read", async () => {
        await openWindow(shell, { orca_terminal_read: ["$ shot", OUTSIDE] });
        await browser.waitUntil(async () => (await screenText()).includes("shot.png"), { timeoutMsg: "the screen never showed" });
        await mock("orca_term_path", [{ kind: "outside", path: OUTSIDE, html: false, image: true }]);
        await mock("orca_term_image", rejects("画像が大きすぎます（4096 KiB。3072 KiB までに縮められませんでした）"));
        await clickPathOn("shot.png", { metaKey: true });
        await expect($(CARD)).toHaveText("画像が大きすぎます（4096 KiB。3072 KiB までに縮められませんでした）");
        await expect($(".orca-image")).not.toExist();
      });
    });
  });

  describe("a file", () => {
    const FILE = "file:7";
    const relative = "notes/memo.md";
    const memo = popoutTab(FILE, "", "memo.md", { label: "", content: { kind: "file", path: "/work/example-app", relative, server: null } });
    const text = (content: string, language = "plaintext"): OrcaFileText => ({ content, crlf: false, signature: "sig-1", language });
    const saved = (signature: string): OrcaSaved => ({ state: "saved", signature });
    const area = () => $(CONTENT);
    async function openFileWindow(tab: PopoutTab = memo, fixtures: Record<string, unknown> = {}, shown = "a note\n") {
      const label = await openWindow(tab, { orca_file_read: text("a note\n"), editor_settings: { autosaveMs: 100, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 }, ...fixtures });
      await waitForText(shown);
      return label;
    }
    async function typeX() {
      await typeIn("x");
    }

    it("draws the file's icon and name in the header, and the editor under it with the text of the disk, in place of a terminal", async () => {
      await openFileWindow();
      await expect($("#popout-name")).toHaveText("memo.md");
      expect(await count("#popout-icon .orca-file-tab-ic")).toBe(1);
      await expect($(".orca-edit-path")).toHaveText(relative);
      expect(await waitForCalls("orca_file_read")).toEqual([{ path: "/work/example-app", relative, environment: null }]);
      await expect($("#popout-term")).not.toBeDisplayed();
      await expect($("#popout-file")).toBeDisplayed();
      expect(await count(".orca-term")).toBe(0);
    });

    it("reads the file of a saved environment with its target", async () => {
      await openFileWindow({ ...memo, environment: "Studio" });
      expect(await waitForCalls("orca_file_read")).toEqual([{ path: "/work/example-app", relative, environment: "Studio" }]);
    });

    it("shows a file outside the worktree with a lock, read only, through the server that gave it", async () => {
      const gem = popoutTab("file:8", "", "rails.rb", { label: "", content: { kind: "file", path: "/work/example-app", relative: "/usr/local/bundle/gems/rails.rb", server: "ruby" } });
      await openWindow(gem, { lsp_read_outside: { path: "/usr/local/bundle/gems/rails.rb", text: "module Rails\nend\n", language: "ruby" } });
      await waitForText("module Rails\nend\n");
      expect(await count("#popout-icon .orca-ic[aria-label='読み取り専用']")).toBe(1);
      await expect(area()).toHaveAttribute("aria-readonly", "true");
      expect(await waitForCalls("lsp_read_outside")).toEqual([{ environment: null, project: "proj_example-app", worktree: "/work/example-app", server: "ruby", path: "/usr/local/bundle/gems/rails.rb" }]);
    });

    it("saves the typing by itself, with the signature of the read", async () => {
      await openFileWindow();
      const write = await mock("orca_file_write", saved("sig-2"));
      await typeX();
      expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative, content: "a note\nx", crlf: false, signature: "sig-1", environment: null }]);
    });

    it("keeps unsaved typing and writes to the new path without re-reading when the tab moves to a new relative path", async () => {
      await openFileWindow(memo, { editor_settings: { autosaveMs: 400, autosaveMin: 100, autosaveMax: 3000, autosaveStep: 100 } });
      const write = await mock("orca_file_write", saved("sig-2"));
      await typeX();
      await sendPopoutTab({ ...memo, title: "done.md", content: { kind: "file", path: "/work/example-app", relative: "notes/done.md", server: null } });
      await expect($("#popout-name")).toHaveText("done.md");
      await expect($(".orca-edit-path")).toHaveText("notes/done.md");
      expect(await waitForCalls(write)).toEqual([{ path: "/work/example-app", relative: "notes/done.md", content: "a note\nx", crlf: false, signature: "sig-1", environment: null }]);
      expect(await callsOf("orca_file_read")).toHaveLength(1);
      await waitForText("a note\nx");
      expect(await count(CARD)).toBe(0);
    });

    it("saves the typing and closes the file before it asks to put the tab back", async () => {
      await openFileWindow();
      const write = await mock("orca_file_write", saved("sig-2"));
      const restore = await mock("orca_popout_restore", null);
      await typeX();
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toEqual([null]);
      expect(await callsOf(write)).toHaveLength(1);
      await expect(area()).not.toExist();
    });

    it("keeps the file in the window, and shows the message, when the save before putting the tab back fails", async () => {
      await openFileWindow();
      await mock("orca_file_write", rejects("保存できませんでした"));
      const restore = await mock("orca_popout_restore", null);
      await typeX();
      await $("#popout-restore").click();
      await expect($(CARD)).toHaveText("保存できませんでした");
      expect(await callsOf(restore)).toEqual([]);
      await waitForText("a note\nx");
    });

    it("keeps the file in the window when the save before putting the tab back is refused", async () => {
      await openFileWindow();
      await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
      const restore = await mock("orca_popout_restore", null);
      await typeX();
      await $("#popout-restore").click();
      await expect($(".orca-edit-state")).toHaveText("ディスクのファイルが変わっています");
      expect(await callsOf(restore)).toEqual([]);
      await waitForText("a note\nx");
    });

    it("opens the file here again, with the message, when the tab could not be put back", async () => {
      await openFileWindow();
      await mock("orca_popout_restore", rejects("戻せませんでした"));
      await $("#popout-restore").click();
      await expect($(CARD)).toHaveText("戻せませんでした");
      await waitForText("a note\n");
      expect(await callsOf("orca_file_read")).toHaveLength(2);
    });

    it("closes the file as the × of a pane does when Rust tells the page of the red button, and then asks for the close", async () => {
      await openFileWindow();
      const write = await mock("orca_file_write", saved("sig-2"));
      const close = await mock("orca_popout_close", null);
      await typeX();
      await sendPopoutClose();
      expect(await waitForCalls(close)).toEqual([null]);
      expect(await callsOf(write)).toHaveLength(1);
      await expect(area()).not.toExist();
    });

    it("keeps the window when the save of the red button fails, with the message", async () => {
      await openFileWindow();
      await mock("orca_file_write", rejects("保存できませんでした"));
      const close = await mock("orca_popout_close", null);
      await typeX();
      await sendPopoutClose();
      await expect($(CARD)).toHaveText("保存できませんでした");
      expect(await callsOf(close)).toEqual([]);
      await waitForText("a note\nx");
    });

    it("closes a file that a refused save left, as the × of a pane does (the heading said it)", async () => {
      await openFileWindow();
      await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
      const close = await mock("orca_popout_close", null);
      await typeX();
      await sendPopoutClose();
      expect(await waitForCalls(close)).toEqual([null]);
    });

    it("reads the disk again by the clock when nothing was typed", async () => {
      await openFileWindow(memo, timers({ orcaClock: 500 }));
      await mock("orca_file_read", { ...text("a note, changed\n"), signature: "sig-2" });
      await waitForText("a note, changed\n");
    });

    it("does not read the disk again by the clock while the window is hidden, and reads it once when it is seen again", async () => {
      await openFileWindow(memo, timers({ orcaClock: 100 }));
      const hide = (hidden: boolean) =>
        browser.execute((h) => {
          Object.defineProperty(document, "hidden", { get: () => h, configurable: true });
          if (!h) document.dispatchEvent(new Event("visibilitychange"));
        }, hidden);
      await hide(true);
      await mock("orca_file_read", { ...text("a note, changed\n"), signature: "sig-2" });
      await browser.pause(300);
      expect(await callsOf("orca_file_read")).toEqual([]);
      await hide(false);
      await waitForText("a note, changed\n");
    });

    it("takes the font of the editor from the settings", async () => {
      await openFileWindow(memo, { font_settings: { app: { family: null, size: 14 }, mail: { family: null, size: 14 }, calendar: { family: null, size: 14 }, todoList: { family: null, size: 14 }, todoWork: { family: null, size: 14 }, slack: { family: null, size: 14 }, orcaList: { family: null, size: 14 }, orcaPane: { family: null, size: 14 }, orcaWork: { family: null, size: 13 }, editor: { family: "Menlo", size: 16 }, mono: { family: null, size: 14 } } });
      expect(await browser.execute(() => [document.documentElement.style.getPropertyValue("--editor-family"), document.documentElement.style.getPropertyValue("--editor-size")])).toEqual(['"Menlo", ui-monospace, Menlo, monospace', "16px"]);
    });

    it("asks for the definition of the name under the mouse with the Command key, from Rust, for the Orca screen to show", async () => {
      const source = "class A\n  def go\n    Rails.logger.info(x)\n  end\nend\n";
      const ruby = popoutTab(FILE, "", "a.rb", { label: "", content: { kind: "file", path: "/work/example-app", relative: "a.rb", server: null } });
      await openFileWindow(ruby, { orca_file_read: text(source, "ruby"), lsp_server_for: "ruby", lsp_word: "Rails" }, source);
      await waitForCalls("lsp_server_for");
      const asked = await mock("orca_popout_definition", null);
      // The server is found a moment after the text is shown: the press is made until the editor takes it.
      await browser.waitUntil(async () => {
        const [box] = await charBoxes(source.indexOf("Rails") + 2);
        if (box === null) return false;
        await browser.execute(
          (b, once) => {
            if (!window.__e2e_once__(once)) return;
            document.querySelector(".orca-edit-body .cm-content")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, metaKey: true, clientX: b!.left + b!.width / 2, clientY: b!.top + b!.height / 2 }));
          },
          box,
          onceId(),
        );
        return (await callsOf(asked)).length > 0;
      });
      // The question is the editor's own, with no tab: Rust knows the tab of the window.
      expect((await callsOf(asked))[0]).toEqual({ query: { target: null, project: "proj_example-app", path: "/work/example-app", server: "ruby", relative: "a.rb", text: source, line: 2, character: 6, word: "Rails" } });
    });
  });


  describe("a diff", () => {
    const diff: OrcaFileDiff = {
      oldLines: ["a", "b"],
      newLines: ["a", "c", "d"],
      side: [row("same", 1, 1), row("changed", 2, 2), row("added", null, 3)],
      inline: [row("same", 1, 1), row("removed", 2, null), row("added", null, 2), row("added", null, 3)],
      changes: [{ side: 1, inline: 1 }],
      language: "plaintext",
      highlight: null,
    };
    function row(kind: OrcaDiffRow["kind"], old: number | null, now: number | null): OrcaDiffRow {
      return { kind, old, new: now };
    }
    const work = popoutTab("diff:4", "", "a.rs", { label: "", content: { kind: "diff", path: "/work/example-app", relative: "a.rs", commit: null } });
    const rows = () => count(".orca-diff-rows .odf-row");

    it("draws the icon and the name of the tab in the header, and reads the difference from HEAD of the worktree and its target, in place of a terminal", async () => {
      await openWindow(work, { orca_file_diff: diff });
      await expect($("#popout-name")).toHaveText("a.rs");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      expect(await waitForCalls("orca_file_diff")).toEqual([{ path: "/work/example-app", relative: "a.rs", environment: null }]);
      await browser.waitUntil(async () => (await rows()) === 3, { timeoutMsg: "the rows never drew" });
      await expect($("#popout-term")).not.toBeDisplayed();
      await expect($("#popout-file .orca-diff")).toBeDisplayed();
      expect(await count(".orca-term")).toBe(0);
    });

    it("reads the difference of a file of a commit with the commit, its parent and the old path, and of a saved environment with its target", async () => {
      const commit = { id: "abc123def", shortId: "abc123d", parentId: "p0", oldRelative: "old.rs" };
      await openWindow({ ...work, environment: "Studio", content: { kind: "diff", path: "/work/example-app", relative: "a.rs", commit } }, { orca_commit_file_diff: diff });
      expect(await waitForCalls("orca_commit_file_diff")).toEqual([{ path: "/work/example-app", commitId: "abc123def", parentId: "p0", relative: "a.rs", oldRelative: "old.rs", environment: "Studio" }]);
      await expect($(".orca-diff-commit")).toHaveText("abc123d");
      expect(await callsOf("orca_file_diff")).toEqual([]);
    });

    it("reads the difference from HEAD again by the clock, and draws the rows that came", async () => {
      await openWindow(work, { orca_file_diff: diff, ...timers({ orcaClock: 500 }) });
      await browser.waitUntil(async () => (await rows()) === 3, { timeoutMsg: "the rows never drew" });
      await mock("orca_file_diff", { ...diff, newLines: [...diff.newLines, "e"], side: [...diff.side, row("added", null, 4)] });
      await browser.waitUntil(async () => (await rows()) === 4, { timeoutMsg: "the rows were never read again" });
    });

    it("does not read the difference again when the screen gives the same tab with another name", async () => {
      await openWindow(work, { orca_file_diff: diff });
      await waitForCalls("orca_file_diff");
      await sendPopoutTab({ ...work, title: "b.rs" });
      await expect($("#popout-name")).toHaveText("b.rs");
      expect(await callsOf("orca_file_diff")).toHaveLength(1);
    });
  });

  describe("a definition", () => {
    const query = { target: null, project: "proj_example-app", path: "/work/example-app", server: "ruby", relative: "a.rb", text: "Rails.logger\n", line: 0, character: 2, word: "Rails" };
    const asked = popoutTab("definition:1", "", "定義 ・ Rails", { label: "", content: { kind: "definition", ...query } });
    const answers = {
      lsp_definition: [{ path: "app/lib/rails_ext.rb", outside: false, line: 6, character: 2 }],
      lsp_places: [{ file: "rails_ext.rb", line: 7, place: "app/lib", outside: false, language: "ruby" }],
      orca_file_read: { content: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n", crlf: false, signature: "sig-1", language: "ruby" } satisfies OrcaFileText,
    };

    it("asks the server for the definition with the question of the tab, and draws its places", async () => {
      await openWindow(asked, answers);
      await expect($("#popout-name")).toHaveText("定義 ・ Rails");
      expect(await waitForCalls("lsp_definition")).toEqual([{ environment: null, worktree: "/work/example-app", server: "ruby", relative: "a.rb", text: "Rails.logger\n", line: 0, character: 2 }]);
      expect(await waitForCalls("lsp_places")).toEqual([{ locations: answers.lsp_definition }]);
      await waitForCount(".orca-definition .orca-def", 1);
      expect(await textsOf(".orca-definition-head > span")).toEqual(["Rails", "1 件"]);
      expect(await textsOf(".orca-definition .orca-def-file")).toEqual(["app/lib/rails_ext.rb:7"]);
      expect(await waitForCalls("orca_file_read")).toEqual([{ path: "/work/example-app", relative: "app/lib/rails_ext.rb", environment: null }]);
    });

    it("asks the server of a saved environment with its target", async () => {
      await openWindow({ ...asked, environment: "Studio", content: { kind: "definition", ...query, target: "Studio" } }, answers);
      expect((await waitForCalls("lsp_definition"))[0]).toMatchObject({ environment: "Studio" });
    });

    it("tells Rust the place of the row when its open button is pressed, and opens nothing here", async () => {
      await openWindow(asked, { ...answers, orca_popout_place: null });
      await waitForCount(".orca-definition .orca-def", 1);
      await $(".orca-definition .orca-def-open").click();
      expect(await waitForCalls("orca_popout_place")).toEqual([{ path: "app/lib/rails_ext.rb", outside: false, line: 6, character: 2 }]);
      expect(await count(".cm-content")).toBe(0);
    });

    it("asks again with the new question when the screen gives the tab with one", async () => {
      await openWindow(asked, answers);
      await waitForCount(".orca-definition .orca-def", 1);
      await sendPopoutTab({ ...asked, title: "定義 ・ Logger", content: { kind: "definition", ...query, word: "Logger", character: 8 } });
      await expect($("#popout-name")).toHaveText("定義 ・ Logger");
      await browser.waitUntil(async () => (await callsOf("lsp_definition")).length === 2, { timeoutMsg: "the server was never asked again" });
      expect((await callsOf("lsp_definition")).at(-1)).toMatchObject({ character: 8 });
      expect(await textsOf(".orca-definition-head > span")).toEqual(["Logger", "1 件"]);
    });
  });

  describe("a task", () => {
    const work = popoutTab("todo:k1", "", "Write report", { project: "todo", label: "", files: null, content: { kind: "todo", id: "k1" } });
    const nameOfDetail = () => browser.execute(() => (document.querySelector("#todo-detail .name") as HTMLTextAreaElement | null)?.value ?? null);
    const later = (...names: string[]) => browser.waitUntil(async () => names.includes((await nameOfDetail()) ?? ""), { timeoutMsg: `the detail never showed ${names.join()}` });

    it("draws the icon of Todo and the name of the task in the header, and the detail of the task under it in place of a terminal, reading the tasks with the completed ones", async () => {
      await openWindow(work, { todoist_load: todoData() });
      await expect($("#popout-name")).toHaveText("Write report");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      expect(await waitForCalls("todoist_load")).toEqual([{ withDone: true }]);
      await later("Write report");
      await expect($("#popout-todo")).toBeDisplayed();
      await expect($("#popout-term")).not.toBeDisplayed();
      await expect($("#popout-file")).not.toBeDisplayed();
      expect(await count(".orca-term, .orca-diff")).toBe(0);
      expect(await textsOf("#todo-detail .field-label")).toEqual(["プロジェクト", "日付", "優先度", "ラベル", "リマインダー"]);
      expect(await count("#popout-head button")).toBe(2);
    });

    it("writes through the commands of the screen: a task completed here is written with todoist_set_done, and the window asks for its close when the task is gone", async () => {
      await openWindow(work, { todoist_load: todoData(), todoist_set_done: true });
      await later("Write report");
      await mock("todoist_set_done", true);
      await mock("orca_popout_close", null);
      await $("#todo-detail .head .check").click();
      expect(await waitForCalls("todoist_set_done")).toEqual([{ id: "k1", done: true }]);
      expect(await waitForCalls("orca_popout_close")).toHaveLength(1);
    });

    it("draws the subtasks of the task and opens nothing from them, and shows no grip", async () => {
      await openWindow({ ...work, tab: "todo:k2", title: "Plan trip", content: { kind: "todo", id: "k2" } }, { todoist_load: todoData() });
      await later("Plan trip");
      await waitForCount("#todo-detail .subs li.task", 1);
      expect(await count("#todo-detail .subs .grip")).toBe(0);
      await $("#todo-detail .subs li.task").click();
      expect(await nameOfDetail()).toBe("Plan trip");
    });

    it("reads what the screen's read kept when the screen has read the tasks, and draws what changed, with no call to Todoist", async () => {
      await openWindow(work, { todoist_load: todoData() });
      await later("Write report");
      const data = todoData();
      const kept = await mock("todoist_cached", { ...data, tasks: data.tasks.map((t) => (t.id === "k1" ? { ...t, content: "Write the report" } : t)) });
      await sendPopoutTodoRead();
      expect(await waitForCalls(kept)).toHaveLength(1);
      await later("Write the report");
      await expect($("#popout-name")).toHaveText("Write the report");
      expect(await callsOf("todoist_load")).toHaveLength(1);
    });

    it("asks for the close when the tasks the screen kept no longer have the task", async () => {
      await openWindow(work, { todoist_load: todoData() });
      await later("Write report");
      await mock("orca_popout_close", null);
      const data = todoData();
      await mock("todoist_cached", { ...data, tasks: data.tasks.filter((t) => t.id !== "k1") });
      await sendPopoutTodoRead();
      expect(await waitForCalls("orca_popout_close")).toHaveLength(1);
      expect(await callsOf("todoist_load")).toHaveLength(1);
    });

    it("draws the name the screen gives, and keeps the detail it holds when nothing was kept", async () => {
      await openWindow(work, { todoist_load: todoData() });
      await later("Write report");
      const kept = await mock("todoist_cached", null);
      await sendPopoutTab({ ...work, title: "Write the report" });
      expect(await waitForCalls(kept)).toHaveLength(1);
      await expect($("#popout-name")).toHaveText("Write the report");
      expect(await nameOfDetail()).toBe("Write report");
      expect(await callsOf("todoist_load")).toHaveLength(1);
    });

    it("asks the screen to put the tab back when the button at the right end is pressed", async () => {
      await openWindow(work, { todoist_load: todoData() });
      await later("Write report");
      await $("#popout-restore").click();
      expect(await waitForCalls("orca_popout_restore")).toHaveLength(1);
    });

    it("shows the failure of the read as a card with ログを見る, and keeps the window (#2480)", async () => {
      await openWindow(work, { todoist_load: rejects("Todoist に接続できません") });
      await expect($(CARD)).toHaveText(expect.stringContaining("Todoist に接続できません"));
      await expect($(".error-card-log")).toHaveText("ログを見る");
      const openFolder = await mock("log_open_folder", null);
      await $(".error-card-log").click();
      expect(await waitForCalls(openFolder)).toHaveLength(1);
    });

    it("is refused by Rust for a task id that Todoist does not make, or a tab that is not the task's own", async () => {
      await browser.switchToWindow("main");
      expect(await real("orca_popout_open", { tab: { ...work, tab: "todo:a-b", content: { kind: "todo", id: "a-b" } } })).toEqual({ refused: "タスクが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...work, project: "proj_example-app" } })).toEqual({ refused: "タスクのタブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...work, files: { path: "/work/example-app", label: "example-app ・ main", branch: "main" } } })).toEqual({ refused: "タスクのタブが正しくありません" });
    });
  });

  describe("a Todo feature tab (#2302)", () => {
    const feat = popoutTab("feat:todo", "", "Todo", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "todo" } });

    it("draws the Todo screen with the left project sidebar and splitter, switches views by project, keeps a single #todo-detail, and omits the popout more menu in the modal (#2472)", async () => {
      await openWindow(feat, { todoist_load: todoData(), todoist_comments: [] });
      await expect($("#popout-name")).toHaveText("Todo");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#popout-feature")).toBeDisplayed();
      await expect($("#popout-todo")).not.toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      await expect($("#todo-nav")).toBeDisplayed();
      await expect($("#todo-nav-split")).toBeDisplayed();
      expect(await count("#todo-side, #todo-tabs, #todo-split")).toBe(0);
      expect(await count("#todo-detail")).toBe(1);
      await expect($("#todo-search")).toBeDisplayed();
      await expect($("#todo-add-open")).toBeDisplayed();
      await waitForCount("#todo-list li.task", 1);
      expect(await textsOf("#todo-list li.task .tname")).toEqual(["Write report"]);

      // Clicking a project in the left sidebar switches the view as on the main screen.
      await $('#todo-projects .proj[data-view="p1"]').click();
      await expect($("#todo-title")).toHaveText("Work");
      await expect($('#todo-projects .proj[data-view="p1"]')).toHaveAttribute("aria-current", "true");
      await waitForCount("#todo-list li.task", 2);
      expect(await textsOf("#todo-list li.task .tname")).toEqual(["Write report", "Plan trip"]);

      // Clicking a task row opens the task detail modal without the ••• popout menu (a popout window cannot spawn another popout).
      await $('#todo-list li.task[data-id="k1"]').click();
      await expect($(".detail-modal-scrim")).toBeDisplayed();
      await expect($(".detail-modal-context")).toHaveText("Work");
      await expect($("#todo-detail")).toBeDisplayed();
      expect(await count(".detail-modal-more")).toBe(0);
      const detailName = await browser.execute(() => (document.querySelector("#todo-detail .name") as HTMLTextAreaElement | null)?.value ?? null);
      expect(detailName).toBe("Write report");
    });

    it("supports search, add, and todoRead refreshes via todoist_cached", async () => {
      await openWindow(feat, {
        todoist_load: todoData(),
        todoist_search: [{ taskId: "k2", content: [{ text: "Plan trip", hit: true }], description: null }],
        todoist_add: true,
      });
      await waitForCount("#todo-list li.task", 1);

      // Search
      await $("#todo-search-input").setValue("Plan");
      await browser.waitUntil(async () => (await textsOf("#todo-list li.task .tname")).includes("Plan trip"));
      await $("#todo-search-clear").click();
      await browser.waitUntil(async () => JSON.stringify(await textsOf("#todo-list li.task .tname")) === JSON.stringify(["Write report"]));

      // Add
      await $("#todo-add-open").click();
      await $("#todo-add-input").setValue("Buy milk");
      await $("#todo-add-button").click();
      expect(await waitForCalls("todoist_add", 1)).toEqual([{ text: "Buy milk", projectId: "p0", due: isoDate(new Date()) }]);

      // todoRead refreshes from todoist_cached without calling todoist_load again
      const beforeLoads = (await callsOf("todoist_load")).length;
      const data = todoData();
      const kept = await mock("todoist_cached", { ...data, tasks: data.tasks.map((t) => (t.id === "k1" ? { ...t, content: "Write final report" } : t)) });
      await sendPopoutTodoRead();
      expect(await waitForCalls(kept, 1)).toHaveLength(1);
      await browser.waitUntil(async () => JSON.stringify(await textsOf("#todo-list li.task .tname")) === JSON.stringify(["Write final report"]));
      expect((await callsOf("todoist_load")).length).toBe(beforeLoads);
    });

    it("is refused by Rust for invalid feature tab fields", async () => {
      await browser.switchToWindow("main");
      expect(await real("orca_popout_open", { tab: { ...feat, tab: "feat:mail" } })).toEqual({ refused: "機能タブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...feat, project: "todo" } })).toEqual({ refused: "機能タブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...feat, files: { path: "/work/example-app", label: "example-app ・ main", branch: "main" } } })).toEqual({ refused: "機能タブが正しくありません" });
    });
  });

  describe("right pane", () => {
    const rootDir = {
      entries: [
        { name: "src", path: "src", isDirectory: true, ignored: false, icon: null },
        { name: "README.md", path: "README.md", isDirectory: false, ignored: false, icon: "markdown" },
      ],
      total: 2,
    };

    it("toggles the 4 icons on the right rail, lists files, opens file/diff in main, deletes and takes file drops", async () => {
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        orca_files_list: rootDir,
        orca_files_ignored: [],
        orca_files_changes: [],
      });
      await expect($("#orca-rail")).toBeDisplayed();
      await expect($("#orca-files")).not.toBeDisplayed();

      await $("#orca-rail-mode-files").click();
      await expect($("#orca-files")).toBeDisplayed();
      await expect($("#orca-files-split")).toBeDisplayed();
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "true");
      await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
      await waitForCount('#orca-files-tree .orca-file[data-path="README.md"]', 1);

      const openFile = await mock("orca_popout_open_file", null);
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('#orca-files-tree .orca-file[data-path="README.md"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
      expect(await waitForCalls(openFile)).toEqual([{ path: "/work/example-app", relative: "README.md" }]);

      const openDiff = await mock("orca_popout_open_diff", null);
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('#orca-files-tree .orca-file[data-path="README.md"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await $(".menu").$("button=差分を表示").click();
      expect(await waitForCalls(openDiff)).toEqual([{ path: "/work/example-app", relative: "README.md", commit: null }]);

      const taken = await mock("orca_drop_taken", []);
      const dropped = await mock("orca_drop_file", "notes.txt");
      expect(await fire("dragover", "#orca-files-tree", [note])).toBe(true);
      expect(await fire("drop", "#orca-files-tree", [note])).toBe(true);
      expect(await waitForCalls(taken)).toEqual([{ path: "/work/example-app", dir: "", names: ["notes.txt"], environment: null }]);
      expect(await waitForCalls(dropped)).toEqual([{ path: "/work/example-app", dir: "", name: "notes.txt", data: btoa("hello"), onTaken: "copy", environment: null }]);

      await mock("orca_files_delete", { deleted: [{ relative: "README.md", folder: false }], error: null });
      const deleted = await mock("orca_popout_files_deleted", null);
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('#orca-files-tree .orca-file[data-path="README.md"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await $(".menu").$("button=削除").click();
      await $(".pop").$("button=削除").click();
      expect(await waitForCalls(deleted)).toEqual([{ path: "/work/example-app", deleted: [{ relative: "README.md", folder: false }] }]);

      await $("#orca-rail-mode-files").click();
      await expect($("#orca-files")).not.toBeDisplayed();
      await expect($("#orca-files-split")).not.toBeDisplayed();
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "false");
    });

    it("loads saved rail zones from orca_selection_get and splits top and bottom tool slots (#2192)", async () => {
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        orca_selection_get: {
          kind: "project",
          environment: null,
          projectKey: "proj_example-app",
          openProjects: [],
          railTop: ["files", "server", "sessions"],
          railBottom: ["history"],
        },
        orca_files_list: rootDir,
        orca_files_ignored: [],
        orca_files_changes: [],
        orca_git_history: { commits: [], hasMore: false, historyToken: "tok1" },
      });
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-rail-bottom button")].map((b) => (b as HTMLElement).dataset.mode))).toEqual(["history"]);
      await $("#orca-rail-mode-files").click();
      await $("#orca-rail-mode-history").click();
      await expect($("#orca-files-top")).toBeDisplayed();
      await expect($("#orca-files-bottom")).toBeDisplayed();
      await expect($("#orca-files-vsplit")).toBeDisplayed();
      await expect($("#orca-files-title")).toHaveText("example-app ・ feat/a");
      await expect($("#orca-files-bottom-title")).toHaveText("example-app ・ feat/a");
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "true");
      await expect($("#orca-rail-mode-history")).toHaveAttribute("aria-pressed", "true");
    });

    it("switches branch and picks worktree from the heading, notifying the main window", async () => {
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        orca_files_list: rootDir,
        orca_files_ignored: [],
        orca_files_changes: [],
        orca_local_branches: [
          { name: "feat/a", current: true, inUse: false },
          { name: "feat/x", current: false, inUse: false },
        ],
        orca_remote_branches: [],
        orca_git_worktrees: [
          { path: "/work/example-app", name: "feat/a", gitBranch: "feat/a" },
          { path: "/work/example-app-b", name: "feat/b", gitBranch: "feat/b" },
        ],
        orca_switch_branch: { branch: "feat/x", warning: null },
      });
      await $("#orca-rail-mode-files").click();
      await expect($(".orca-branch-btn")).toBeDisplayed();

      const switched = await mock("orca_popout_branch_switched", null);
      await $(".orca-branch-btn").click();
      await $('.orca-dest-pop .orca-branch-row[data-kind="local"][data-name="feat/x"]').click();
      expect(await waitForCalls(switched)).toEqual([{ path: "/work/example-app", branch: "feat/x" }]);

      const picked = await mock("orca_popout_worktree_picked", null);
      await $(".orca-branch-btn").click();
      await $('.orca-dest-pop .orca-branch-row[data-kind="worktree"][data-name="feat/b"]').click();
      expect(await waitForCalls(picked)).toEqual([{ path: "/work/example-app-b", name: "feat/b", gitBranch: "feat/b" }]);
      await expect($("#orca-files-title")).toHaveText("example-app ・ feat/b");
    });

    it("loads history and opens a commit diff in the main window, and loads language server cards", async () => {
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        orca_git_history: {
          commits: [{ id: "abc123456", shortId: "abc1234", subject: "Initial", author: "Me", timeMs: Date.now() }],
          hasMore: false,
          historyToken: "tok1",
        },
        orca_commit_files: {
          parentId: "def987654",
          files: [{ path: "src/main.rs", oldPath: null, status: "modified", added: 3, removed: 1 }],
        },
        lsp_settings: {
          environment: null,
          project: "proj_example-app",
          sshHost: null,
          servers: [{ language: "rust", name: "rust-analyzer", autoStart: true, command: null, mount: null, service: null }],
        },
        lsp_language_looks: [{ language: "rust", title: "Rust", icon: "rust" }],
        lsp_status: { state: "running", reason: null, message: null },
        lsp_detect: [],
        lsp_launches: [{ method: "host", service: null, command: "rust-analyzer", mount: null, candidates: [] }],
      });

      await $("#orca-rail-mode-history").click();
      await expect($("#orca-history")).toBeDisplayed();
      await waitForCount("#orca-history-list .orca-commit", 1);
      await $("#orca-history-list .orca-commit").click();
      await waitForCount('#orca-history-files .orca-hfile[data-path="src/main.rs"]', 1);
      const openDiff = await mock("orca_popout_open_diff", null);
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('#orca-history-files .orca-hfile[data-path="src/main.rs"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
      expect(await waitForCalls(openDiff)).toEqual([
        {
          path: "/work/example-app",
          relative: "src/main.rs",
          commit: { id: "abc123456", shortId: "abc1234", parentId: "def987654", oldRelative: null },
        },
      ]);

      await $("#orca-rail-mode-server").click();
      await expect($("#orca-server")).toBeDisplayed();
      await waitForCount('.orca-lsp-card[data-name="rust"]', 1);
      await expect($('.orca-lsp-card[data-name="rust"] .orca-lsp-state')).toHaveText("動作中");
    });

    it("notifies the main window when language server settings change or Claude setup starts (A-46, A-34)", async () => {
      const rustServer = { language: "rust", name: "rust-analyzer", autoStart: true, command: null, mount: null, service: null };
      const rubyServer = { language: "ruby", name: "ruby-lsp", autoStart: true, command: null, mount: null, service: null };
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        lsp_settings: {
          environment: null,
          project: "proj_example-app",
          sshHost: null,
          servers: [rustServer],
        },
        lsp_language_looks: [
          { language: "rust", title: "Rust", icon: "rust" },
          { language: "ruby", title: "Ruby", icon: "ruby" },
        ],
        lsp_status: { state: "running", reason: null, message: null },
        lsp_detect: [
          { language: "ruby", name: "ruby-lsp", command: "bundle exec ruby-lsp", place: { kind: "host" }, mount: "/work/example-app", state: "found" },
        ],
        lsp_launches: [{ method: "host", service: null, command: "rust-analyzer", mount: null, candidates: [] }],
        lsp_settings_set: {
          environment: null,
          project: "proj_example-app",
          sshHost: null,
          servers: [rustServer, rubyServer],
        },
        lsp_claude_start: { paneKey: "p9:l9", handle: "term_lsp" },
      });

      await $("#orca-rail-mode-server").click();
      await waitForCount('.orca-lsp-card[data-name="ruby"] .orca-lsp-use', 1);

      const lspChanged = await mock("orca_popout_lsp_changed", null);
      await $('.orca-lsp-card[data-name="ruby"] .orca-lsp-use').click();
      expect(await waitForCalls(lspChanged)).toEqual([{ target: null, project: "proj_example-app" }]);

      const lspStarted = await mock("orca_popout_lsp_started", null);
      await $("#orca-lsp-ask").click();
      expect(await waitForCalls(lspStarted)).toEqual([{ paneKey: "p9:l9", handle: "term_lsp", target: null }]);
    });

    it("refreshes git change marks without re-listing folders on the 10s clock in files mode, and re-lists on focus (#1684)", async () => {
      await openWindow(shell, {
        orca_terminal_read: ["$"],
        orca_files_list: rootDir,
        orca_files_ignored: [],
        orca_files_changes: [],
        ...timers({ orcaClock: 500 }),
      });

      await $("#orca-rail-mode-files").click();
      await waitForCount('#orca-files-tree .orca-file[data-path="README.md"]', 1);
      await waitForCalls("orca_files_changes");

      const list = await mock("orca_files_list", rootDir);
      const changes = await mock("orca_files_changes", [{ path: "README.md", mark: "changed" }] satisfies OrcaGitChange[]);
      await waitForCalls(changes);
      await browser.waitUntil(
        async () => (await browser.execute(() => document.querySelector<HTMLElement>('#orca-files-tree .orca-file[data-path="README.md"]')?.dataset.change ?? null)) === "changed",
        { timeoutMsg: "the clock never updated the change mark" },
      );
      expect(await callsOf(list)).toEqual([]);

      await browser.execute(() => window.dispatchEvent(new Event("focus")));
      expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    });
  });

  it("shows the message when the tab cannot be taken from Rust", async () => {
    await openWindow(shell, { orca_popout_attach: rejects("このウィンドウにタブがありません") });
    await expect($(CARD)).toHaveText("このウィンドウにタブがありません");
  });

  it("is made by Rust for the tab it was asked for: the page that attaches gets the tab as it was given, the window can be pinned, and a tab that has its window is not given a second", async () => {
    const label = await openWindow(shell, { orca_terminal_read: ["$"] });
    const attached = await real("orca_popout_attach", {}, true);
    expect(attached).toEqual(shell);
    expect(await real("orca_popout_pinned", {})).toBe(false);
    expect(await real("orca_popout_pin", { pinned: true })).toBeNull();
    expect(await real("orca_popout_pinned", {})).toBe(true);
    expect(await real("orca_popout_pin", { pinned: false })).toBeNull();
    expect(await real("orca_popout_pinned", {})).toBe(false);
    const refused = { refused: "本体の画面だけが使えます" };
    expect(await real("orca_popout_end", { tab: shell.tab })).toEqual(refused);
    expect(await real("orca_popout_focus", { tab: shell.tab })).toEqual(refused);
    expect(await real("orca_popout_update", { was: shell.tab, tab: shell })).toEqual(refused);
    expect(await real("orca_popout_open", { tab: popoutTab("orca:term_b", "term_b", "bash") })).toEqual(refused);
    const asked = await real("orca_popout_main", {}, true);
    expect(asked).toEqual(refused);
    await browser.switchToWindow("main");
    expect(await real("orca_popout_open", { tab: shell })).toBe(label);
    expect(await browser.getWindowHandles()).toEqual(expect.arrayContaining(["main", label]));
    expect((await browser.getWindowHandles()).length).toBe(2);
  });

  describe("a mail feature tab (#2303, #2470, #2473)", () => {
    const feat = popoutTab("feat:mail", "", "メール", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "mail" } });
    const fixtures = () => ({ inbox: inbox(), thread: threadDetail("First unread", "Hello in the window", true), set_read: true, claude_status: claudeReady });
    const syncRound = () =>
      browser.execute((id) => {
        if (!window.__e2e_once__(id)) return;
        document.dispatchEvent(new Event("visibilitychange"));
      }, onceId());

    it("draws the same mail screen with compose and mark-all-read, no left sidebar or right tool rail, and does not touch the Dock badge", async () => {
      await openWindow(feat, { ...fixtures(), set_badge: null });
      await expect($("#popout-name")).toHaveText("メール");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#popout-feature")).toBeDisplayed();
      await expect($("#popout-mail")).not.toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      expect(await count("#left-nav")).toBe(0);
      await waitForCount("#unread-threads li", 2);
      expect(await textsOf("#unread-threads li .subject")).toEqual([expect.stringContaining("First unread"), expect.stringContaining("Second unread")]);
      expect(await count("#read-threads li")).toBe(1);
      await expect($("#unread-count")).toHaveText("2");
      await expect($("#mail-compose")).toBeDisplayed();
      await expect($("#mail-mark-all")).toBeDisplayed();
      await expect($("#mail-side")).not.toBeDisplayed();
      expect(await count("#mail-split")).toBe(0);
      expect(await count("#thread")).toBe(1);
      expect(await callsOf("set_badge")).toHaveLength(0);
    });

    it("opens the thread in the detail modal when a row is pressed, marks it read, and keeps the modal open on sync", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      await rowOf("unread-threads", "First unread").click();
      await expect($(".detail-modal-scrim.mail-detail-modal")).toBeDisplayed();
      expect(await count(".detail-modal-more")).toBe(0);
      await expect($(".detail-modal-context")).toHaveText(account);
      await threadLoaded();
      await expect($("#thread-subject")).toHaveText("First unread");
      await expect($("#messages .plain")).toHaveText("Hello in the window");
      expect(await waitForCalls("set_read")).toEqual([{ account, id: "t1", read: true }]);
      await waitForCount("#unread-threads li", 1);
      expect(await count("#read-threads li")).toBe(2);
      await expect($("#unread-count")).toHaveText("1");
      const synced = await mock("sync", { kind: "changed", threads: [], removed: [], historyId: "101" });
      await syncRound();
      await waitForCalls(synced);
      await expect($(".detail-modal-scrim.mail-detail-modal")).toBeDisplayed();
    });

    it("offers no row menu on right click (M-15)", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      const prevented = await browser.execute(() => {
        const li = document.querySelector("#unread-threads > li")!;
        return !li.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 120 }));
      });
      expect(prevented).toBe(false);
      expect(await count('.menu[role="menu"]')).toBe(0);
    });

    it("turns the read mark of a row without opening the modal, and marks all read with #mail-mark-all", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      await rowOf("unread-threads", "Second unread").$(".read-box").click();
      expect(await waitForCalls("set_read")).toEqual([{ account, id: "t2", read: true }]);
      await waitForCount("#unread-threads li", 1);
      await expect($(".detail-modal-scrim.mail-detail-modal")).not.toExist();
      await $("#mail-mark-all").click();
      await waitForCount("#unread-threads li", 0);
      expect(await count("#read-threads li")).toBe(3);
    });

    it("opens new-mail compose with the Claude pane and returns to the inbox on discard", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      await $("#mail-compose").click();
      await expect($("#new-mail")).toBeDisplayed();
      await expect($("#mail-side")).toBeDisplayed();
      await expect($("#mail-claude")).toBeDisplayed();
      await expect($("#new-mail-from-text")).toHaveText(account);
      await $("#new-mail-discard").click();
      await expect($("#new-mail")).not.toBeDisplayed();
      await expect($("#threads")).toBeDisplayed();
      await expect($("#mail-side")).not.toBeDisplayed();
    });

    it("takes the row out of the list and closes the modal when archived or trashed from the detail, and keeps the window", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      await rowOf("unread-threads", "First unread").click();
      await threadLoaded();
      const archived = await mock("archive", true);
      const closed = await mock("orca_popout_close", null);
      await $("#archive").click();
      expect(await waitForCalls(archived)).toEqual([{ account, id: "t1" }]);
      await waitForCount("#unread-threads li", 1);
      await expect($(".detail-modal-scrim.mail-detail-modal")).not.toExist();
      expect(await callsOf(closed)).toHaveLength(0);

      await rowOf("unread-threads", "Second unread").click();
      await threadLoaded();
      const trashed = await mock("trash", true);
      await $("#trash").click();
      expect(await waitForCalls(trashed)).toEqual([{ account, id: "t2" }]);
      await waitForCount("#unread-threads li", 0);
      await expect($(".detail-modal-scrim.mail-detail-modal")).not.toExist();
      expect(await callsOf(closed)).toHaveLength(0);
    });

    it("asks the screen to put the tab back when the button at the right end is pressed", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#unread-threads li", 2);
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });
  });

  describe("a calendar feature tab (#2303)", () => {
    const feat = popoutTab("feat:calendar", "", "カレンダー", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "calendar" } });
    const fixtures = () => ({ calendar_week: weekOfToday(), calendar_choices: calendarChoices(), calendar_first_day: 0 });

    it("draws the week with the Claude button and no left sidebar or right tool rail", async () => {
      await openWindow(feat, fixtures());
      await expect($("#popout-name")).toHaveText("カレンダー");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#popout-feature")).toBeDisplayed();
      await expect($("#calendar")).toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      expect(await count("#left-nav")).toBe(0);
      await expect($("#cal-bar-claude")).toBeDisplayed();
      await expect($("#cal-bar-claude")).toHaveAttribute("aria-pressed", "false");
      await expect($("#cal-claude")).not.toBeDisplayed();
      await expect($("#cal-split")).not.toBeDisplayed();
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      await expect($("#cal-allday .cal-chip")).toHaveText("Holiday");
    });

    it("opens and closes the Claude pane when the Claude button is pressed (#2474)", async () => {
      await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      const close = await mock("claude_code_close", null);
      await $("#cal-bar-claude").click();
      const [start] = await waitForCalls("claude_code_start");
      expect(start).toMatchObject({ id: "calendar-claude", builtinTools: false, permissionMode: "auto" });
      await expect($("#cal-bar-claude")).toHaveAttribute("aria-pressed", "true");
      await expect($("#cal-claude")).toBeDisplayed();
      await expect($("#cal-split")).toBeDisplayed();
      await $("#cal-bar-claude").click();
      await waitForCalls(close);
      await expect($("#cal-bar-claude")).toHaveAttribute("aria-pressed", "false");
      await expect($("#cal-claude")).not.toBeDisplayed();
      await expect($("#cal-split")).not.toBeDisplayed();
    });

    it("lists the calendars at the left of the week, and reads the next week when the arrow is pressed", async () => {
      await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      await waitForCount("#cal-side-feed .cal-side-item", 2);
      await $("#cal-next").click();
      const calls = (await waitForCalls("calendar_week", 2)) as { date: string }[];
      expect(new Set(calls.map((c) => c.date)).size).toBeGreaterThan(1);
    });

    it("opens the detail of an event beside it", async () => {
      await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      await $('//button[contains(@class, "cal-event")][contains(., "Team sync")]').click();
      await expect($(".cal-pop h2")).toHaveText("Team sync");
      await expect($(".cal-pop .cal-pop-when")).toHaveText("11月2日（月）10:00 - 11:00");
    });

    it("opens the form of a new event when an empty place of a day is pressed", async () => {
      await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      // The day after today, or the day before on a Saturday: the week has its "Holiday" chip on today.
      const emptyDay = new Date().getDay() === 6 ? 5 : new Date().getDay() + 1;
      await browser.action("pointer").move({ origin: $(`#cal-allday > :nth-child(${emptyDay + 2})`), x: 0, y: 8 }).down().up().perform();
      await expect($(".cal-pop.cal-create")).toBeDisplayed();
    });

    it("answers screen-bridge-ask for calendar targets, ignores non-owned targets, and reloads on screen-bridge-changed", async () => {
      const label = await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      await $("#cal-bar-claude").click();
      await waitForCalls("claude_code_start");
      // `tab-*` windows have `core:event:allow-listen` only, so Tauri events are emitted from `main`.
      await browser.switchToWindow("main");
      await emitEvent("screen-bridge-ask", { id: 1001, op: "read", target: "calendar-slots", fields: {} });
      await emitEvent("screen-bridge-ask", { id: 1002, op: "read", target: "mail-draft", fields: {} });
      await emitEvent("screen-bridge-changed", "calendar");
      await browser.switchToWindow(label);
      let answered: { id: number; answer: unknown } | undefined;
      await browser.waitUntil(
        async () => {
          answered = ((await callsOf("screen_bridge_answer")) as { id: number; answer: unknown }[]).find((c) => c.id === 1001);
          return answered !== undefined;
        },
        { timeoutMsg: "screen_bridge_answer was not called for id 1001" },
      );
      expect(answered!.answer).toEqual({ ok: true, fields: {} });
      await settle();
      expect(((await callsOf("screen_bridge_answer")) as { id: number }[]).some((c) => c.id === 1002)).toBe(false);
      await waitForCalls("calendar_week", 2);
    });

    it("asks the screen to put the tab back when the button at the right end is pressed", async () => {
      await openWindow(feat, fixtures());
      await waitForTextOf("#cal-body .cal-name", "Team sync");
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });
  });

  describe("a Slack feature tab (#2304)", () => {
    const feat = popoutTab("feat:slack", "", "Slack", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "slack" } });
    const root = slackTs(60, 1);
    const reply = slackTs(50, 2);
    const messages = () => [timelineMessage(root, "Alice Example", "dev", "Please review the deploy notes.", { replyCount: 1 }), timelineMessage(slackTs(30, 2), "Bob Example", "general", "Lunch at noon.", { channel: "C2" })];
    const fixtures = () => ({
      slack_load: slackLoad,
      slack_timeline: timeline(messages(), { side: [sideWorkspace([sideChannel("C0123ABCD", "dev"), sideChannel("C2", "general")])] }),
      slack_thread: slackThread([threadMessage(root, "Alice Example", "Please review the deploy notes."), threadMessage(reply, "Bob Example", "Looks fine to me.")]),
    });

    it("draws the list with the side menu, hidden-channels button and Claude pane of the screen, and no left sidebar or right tool rail (#2475)", async () => {
      await openWindow(feat, fixtures());
      await expect($("#popout-name")).toHaveText("Slack");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#popout-feature")).toBeDisplayed();
      await expect($("#slack-list")).toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      expect(await count("#left-nav")).toBe(0);
      await expect($("#slack-hidden-open")).toBeDisplayed();
      expect(await count("#st-claude")).toBe(1);
      expect(await count("#reply-chat")).toBe(1);
      await waitForCount("#slack-feed .feed-row", 2);
      await waitForCount('#slack-side .slack-side-btn[data-key^="T1/"]', 2);
    });

    it("opens the thread of a pressed row in place of the list with the Claude button, and shows the list again with the back button", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#slack-feed .feed-row", 2);
      await $$("#slack-feed .feed-open")[0].click();
      await expect($("#slack-thread")).toBeDisplayed();
      await expect($("#slack-list")).not.toBeDisplayed();
      await expect($("#st-claude")).toBeDisplayed();
      await waitForCount("#st-msgs .st-msg", 2);
      await $("#st-back").click();
      await expect($("#slack-list")).toBeDisplayed();
      await expect($("#slack-thread")).not.toBeDisplayed();
    });

    it("shows the history of a channel that is pressed in the side menu", async () => {
      await openWindow(feat, fixtures());
      await waitForCount('#slack-side .slack-side-btn[data-key^="T1/"]', 2);
      const history = await mock("slack_channel_history", []);
      await $('#slack-side [data-key="T1/C0123ABCD"]').click();
      expect(await waitForCalls(history)).toHaveLength(1);
      await expect($("#slack-channel")).toBeDisplayed();
      await expect($("#slack-list")).not.toBeDisplayed();
    });

    it("keeps reading the list from the main window with no cached read while the tab is in a window of its own, so that Rust alone cuts the double read (#2418)", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#slack-feed .feed-row", 2);
      await browser.switchToWindow("main");
      await boot({ inbox: inbox(), ...fixtures(), slack_timeline: timeline(messages(), { refreshSecs: 1 }), claude_status: claudeReady });
      const reads = await waitForCalls("slack_timeline", 2);
      expect(reads.filter((args) => (args as { cached?: boolean } | undefined)?.cached === true)).toEqual([]);
    });

    it("asks the screen to put the tab back when the button at the right end is pressed", async () => {
      await openWindow(feat, fixtures());
      await waitForCount("#slack-feed .feed-row", 2);
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });
  });

  describe("a database feature tab (#2304)", () => {
    const feat = popoutTab("feat:database", "", "データベース", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "database" } });
    const profiles = [databaseProfile("p1", "Example direct"), databaseProfile("p2", "Example tunnel")];
    const users = databaseRecords(["id", "name"], [[databaseCell("1"), databaseCell("Alice")]], { key: ["id"], edits: [{ canChange: true, cells: [true, true] }] });
    const row = (key: string) => $(`#database-side-feed [data-key="${key}"]`);
    async function openUsers() {
      await openWindow(feat, { database_profiles: profiles, ...timers({ databaseProfiles: 600000 }) });
      await waitForCount("#database-side-feed .database-item", 2);
      await mock("database_connect", ["shop"]);
      await mock("database_tables", [databaseTable("users")]);
      await row("p1").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
      await row("p1/d/shop").click();
      await waitForCount('#database-side-feed [data-key^="p1/d/shop/t/"]', 1);
      const records = await mock("database_records", users);
      await row("p1/d/shop/t/users").click();
      await waitForCalls(records);
      await expect($("#database-work .database-range")).toHaveText(users.summary);
    }

    it("draws the connections with no left sidebar and no right tool rail, and opens one on a press", async () => {
      await openWindow(feat, { database_profiles: profiles, ...timers({ databaseProfiles: 600000 }) });
      await expect($("#popout-name")).toHaveText("データベース");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#database")).toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      expect(await count("#left-nav")).toBe(0);
      await expect($("#database-terminal-toggle")).toBeDisplayed();
      await expect($("#database-terminal")).not.toBeDisplayed();
      await waitForCount("#database-side-feed .database-item", 2);
      const connect = await mock("database_connect", ["shop"]);
      await row("p1").click();
      expect(await waitForCalls(connect)).toEqual([{ id: "p1" }]);
      await waitForCount('#database-side-feed [data-key^="p1/d/"]', 1);
    });

    it("opens the terminal pane with Claude Code when the terminal button is pressed (#2476)", async () => {
      await openWindow(feat, { database_profiles: profiles, ...timers({ databaseProfiles: 600000 }) });
      await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "false");
      await expect($("#database-terminal")).not.toBeDisplayed();
      await expect($("#database-terminal-split")).not.toBeDisplayed();
      await $("#database-terminal-toggle").click();
      await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "true");
      await expect($("#database-terminal")).toBeDisplayed();
      await expect($("#database-terminal-split")).toBeDisplayed();
      await expect($("#database-claude-tab")).toBeDisplayed();
      await expect($("#database-claude-tab")).toHaveAttribute("aria-selected", "true");
      const started = await waitForCalls("claude_code_start");
      expect(started[0]).toMatchObject({ id: "database-claude", builtinTools: true });
      await $("#database-terminal-toggle").click();
      await expect($("#database-terminal-toggle")).toHaveAttribute("aria-pressed", "false");
      await expect($("#database-terminal")).not.toBeDisplayed();
      await expect($("#database-terminal-split")).not.toBeDisplayed();
    });

    it("reads the records of a table that is pressed in the tree and draws them in the work pane", async () => {
      await openUsers();
      await expect($("#database-work .database-grid")).toBeDisplayed();
    });

    it("asks before the tab is put back while a change of the records is gathered, and asks the screen only after it is agreed to be dropped", async () => {
      await openUsers();
      const restore = await mock("orca_popout_restore", null);
      await $('#database-work [data-key="add"]').click();
      await $("#popout-restore").click();
      await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
      expect(await callsOf(restore)).toHaveLength(0);
      await $('.pop[role="alertdialog"] .text-btn.danger').click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });

    it("asks the screen to put the tab back at once when nothing is gathered", async () => {
      await openUsers();
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });

    it("asks before restoring when the main window sends PopoutPage::Restore while a change is gathered (#2621)", async () => {
      await openUsers();
      const restore = await mock("orca_popout_restore", null);
      await $('#database-work [data-key="add"]').click();
      await sendPopoutRestore();
      await expect($('.pop[role="alertdialog"]')).toBeDisplayed();
      expect(await callsOf(restore)).toHaveLength(0);
      await $('.pop[role="alertdialog"] .text-btn.danger').click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });
  });

  describe("a Jira feature tab (#2621)", () => {
    const feat = popoutTab("feat:jira", "", "Jira", { project: "__feature__", label: "", files: null, content: { kind: "feature", feature: "jira" } });

    it("draws the Jira screen in #popout-feature with both local and saved-environment projects and asks to restore", async () => {
      await openWindow(feat, {
        orca_overview: {
          state: "ready",
          message: "",
          target: "remote-pc",
          environments: ["remote-pc"],
          rows: [],
          worktrees: [],
          projects: [{ key: "p-remote", name: "RemoteApp", status: "idle", sessions: 0, atMs: 200, environment: "remote-pc" }],
          terminals: [],
          known: true,
          local: {
            state: "ready",
            message: "",
            rows: [],
            worktrees: [],
            projects: [{ key: "p-local", name: "LocalApp", status: "idle", sessions: 0, atMs: 100 }],
            terminals: [],
          },
        },
      });
      await expect($("#popout-name")).toHaveText("Jira");
      await expect($("#popout-feature #jira")).toBeDisplayed();
      await expect($("#jira-project")).toBeDisplayed();
      await browser.waitUntil(async () => (await count("#jira-project option")) === 2);
      expect(await textsOf("#jira-project option")).toEqual(["RemoteApp (remote-pc)", "LocalApp"]);
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });
  });

  describe("a mail thread (M-15)", () => {
    const mailTab = (id = "t1", title = "First unread"): PopoutTab => ({
      tab: `mail:${account}/${id}`,
      project: "mail",
      title,
      status: "done",
      label: "",
      environment: null,
      files: null,
      content: { kind: "mail", account, id },
    });

    it("draws the mail icon, subject, thread body, marks unread read, and has no right pane", async () => {
      await openWindow(mailTab("t1", "First unread"), {
        thread: threadDetail("First unread", "Hello in popout", true),
        set_read: true,
        claude_status: claudeReady,
      });
      await expect($("#popout-mail")).toBeDisplayed();
      await expect($("#popout-term")).not.toBeDisplayed();
      await expect($("#popout-file")).not.toBeDisplayed();
      await expect($("#popout-todo")).not.toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      await expect($("#orca-files")).not.toBeDisplayed();
      await expect($("#popout-name")).toHaveText("First unread");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await threadLoaded();
      await expect($("#thread-subject")).toHaveText("First unread");
      await expect($("#messages .plain")).toHaveText("Hello in popout");
      expect(await waitForCalls("set_read")).toEqual([{ account, id: "t1", read: true }]);
    });

    it("runs AI summary, reply, restore, and closes on trash or archive", async () => {
      await openWindow(mailTab("t1", "First unread"), {
        thread: threadDetail("First unread", "Hello in popout", false),
        claude_status: claudeReady,
        claude_summarize_mail: { points: ["Point 1", "Point 2"] },
        send_mail: true,
      });
      await threadLoaded();

      await expect($("#thread-summary")).toBeDisplayed();
      await $("#thread-summary").click();
      await waitForCount("#mail-summary li", 2);
      expect(await textsOf("#mail-summary li")).toEqual(["Point 1", "Point 2"]);

      await $("#mail-reply-open").click();
      await expect($("#mail-reply")).toBeDisplayed();
      const editor = $("#mail-reply-body .ProseMirror");
      await editor.waitForDisplayed();
      await editor.click();
      await browser.keys(["Reply from popout"]);
      await browser.waitUntil(async () => !(await $("#mail-reply-send").getAttribute("disabled")));
      await $("#mail-reply-send").click();
      const sent = await waitForCalls("send_mail");
      expect(sent).toHaveLength(1);

      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);

      const trashed = await mock("trash", true);
      const closed = await mock("orca_popout_close", null);
      await $("#trash").click();
      expect(await waitForCalls(trashed)).toEqual([{ account, id: "t1" }]);
      expect(await waitForCalls(closed)).toHaveLength(1);

      const archived = await mock("archive", true);
      await $("#archive").click();
      expect(await waitForCalls(archived)).toEqual([{ account, id: "t1" }]);
      expect(await waitForCalls(closed, 2)).toHaveLength(2);
    });

    it("rejects invalid mail popout inputs in Rust", async () => {
      await browser.switchToWindow("main");
      expect(await real("orca_popout_open", { tab: { ...mailTab("t1"), content: { kind: "mail", account: "bad", id: "t1" }, tab: "mail:bad/t1" } })).toEqual({ refused: "アカウントが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...mailTab("../t1"), content: { kind: "mail", account, id: "../t1" }, tab: `mail:${account}/../t1` } })).toEqual({ refused: "メールが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...mailTab("t1"), environment: "env1" } })).toEqual({ refused: "メールのタブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...mailTab("t1"), files: { path: "/work/a", label: "a", branch: null } } })).toEqual({ refused: "メールのタブが正しくありません" });
    });
  });

  describe("an event of the calendar (C-2, A-46, #2513)", () => {
    const eventTab = (title = "Team sync"): PopoutTab => ({
      tab: `cal:${account}/work/ev1`,
      project: "calendar",
      title,
      status: "done",
      label: "",
      environment: null,
      files: null,
      content: { kind: "calendarEvent", account, calendarId: "work", eventId: "ev1", date: isoDate(new Date()) },
    });
    const weekWith = (patch: Partial<ReturnType<typeof weekOfToday>["timed"][number]> = {}) => {
      const week = weekOfToday();
      week.timed[0] = { ...week.timed[0], calendarId: "work", eventId: "ev1", editable: true, ...patch };
      return week;
    };
    const sendRead = () =>
      browser.execute(
        (once) => {
          if (!window.__e2e_once__(once)) return;
          const calls = (window as unknown as { __e2e_calls__: Record<string, { channel: { onmessage: (event: unknown) => void } }[]> }).__e2e_calls__.orca_popout_attach;
          calls.at(-1)!.channel.onmessage({ kind: "calendarRead" } satisfies PopoutPage);
        },
        onceId(),
      );
    const heading = () => browser.execute(() => document.querySelector("#popout-calendar-event h2")?.textContent ?? null);
    const later = (text: string) => browser.waitUntil(async () => (await heading()) === text, { timeoutMsg: `the detail never showed ${text}` });

    it("draws the icon of the calendar and the name of the event in the header, and the detail of the popover under it with no edit, delete or right pane", async () => {
      await openWindow(eventTab(), { calendar_week: weekWith(), calendar_first_day: 0 });
      await expect($("#popout-name")).toHaveText("Team sync");
      expect(await count("#popout-icon .orca-file-tab-ic svg")).toBe(1);
      await expect($("#popout-calendar-event")).toBeDisplayed();
      for (const id of ["popout-term", "popout-file", "popout-todo", "popout-mail", "popout-group", "popout-feature"]) await expect($(`#${id}`)).not.toBeDisplayed();
      await expect($("#orca-rail")).not.toBeDisplayed();
      await later("Team sync");
      const detail = $("#popout-calendar-event");
      await expect(detail.$(".cal-pop-when")).toHaveText("11月2日（月）10:00 - 11:00");
      await expect(detail.$(".meet-join")).toHaveText("Meet に参加");
      await expect(detail.$(".cal-pop-url span")).toHaveText("meet.google.com/abc-defg-hij");
      await expect(detail).toHaveText(expect.stringContaining("Room B"));
      await expect(detail.$(".cal-pop-desc a")).toHaveAttribute("href", "https://example.com/plan");
      await expect(detail).toHaveText(expect.stringContaining("参加者 6人（承諾 4）"));
      await expect(detail.$(".cal-pop-cal")).toHaveText("Work ・ me@example.com");
      await expect(detail.$(".status.ok")).toHaveText("承諾");
      expect(await count('#popout-calendar-event [aria-label="編集"], #popout-calendar-event [aria-label="削除"], #popout-calendar-event [aria-label="閉じる"]')).toBe(0);
    });

    it("reads the week that holds the event with no refresh when no kept week has its day, and has no button that puts the tab back", async () => {
      await openWindow(eventTab(), { calendar_week: weekWith(), calendar_first_day: 1 });
      await later("Team sync");
      expect(await waitForCalls("calendar_week")).toEqual([{ date: isoDate(new Date()), firstDay: 1, refresh: false }]);
      await expect($("#popout-restore")).not.toBeDisplayed();
      expect(await browser.execute(() => [...document.querySelectorAll("#popout-head > button")].map((b) => b.id))).toEqual(["popout-pin", "popout-restore"]);
    });

    it("reads the week again when the screen has read it, and draws only what changed", async () => {
      await openWindow(eventTab(), { calendar_week: weekWith(), calendar_first_day: 0 });
      await later("Team sync");
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector<HTMLElement>("#popout-calendar-event .cal-pop")!.setAttribute("data-kept", "yes"), onceId());
      const same = await mock("calendar_week", weekWith());
      await sendRead();
      expect(await waitForCalls(same)).toEqual([{ date: isoDate(new Date()), firstDay: 0, refresh: false }]);
      await settle();
      expect(await count('#popout-calendar-event .cal-pop[data-kept="yes"]')).toBe(1);
      await mock("calendar_week", weekWith({ summary: "Team sync (moved)", location: "Room C" }));
      await sendRead();
      await later("Team sync (moved)");
      await expect($("#popout-name")).toHaveText("Team sync (moved)");
      await expect($("#popout-calendar-event")).toHaveText(expect.stringContaining("Room C"));
      expect(await count('#popout-calendar-event .cal-pop[data-kept="yes"]')).toBe(0);
    });

    it("reads the weeks the screen kept and never asks for the week while one holds the day of the event", async () => {
      await openWindow(eventTab(), { calendar_cached: [weekWith()], calendar_week: rejects("must not be read"), calendar_first_day: 0 });
      await later("Team sync");
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector<HTMLElement>("#popout-calendar-event .cal-pop")!.setAttribute("data-kept", "yes"), onceId());
      const kept = await mock("calendar_cached", [weekWith()]);
      await sendRead();
      expect(await waitForCalls(kept)).toHaveLength(1);
      await settle();
      expect(await count('#popout-calendar-event .cal-pop[data-kept="yes"]')).toBe(1);
      await mock("calendar_cached", [weekWith({ summary: "Team sync (moved)" })]);
      await sendRead();
      await later("Team sync (moved)");
      expect(await callsOf("calendar_week")).toEqual([]);
    });

    it("asks for the close of its window when the week no longer has the event", async () => {
      await openWindow(eventTab(), { calendar_week: weekWith(), calendar_first_day: 0 });
      await later("Team sync");
      const closed = await mock("orca_popout_close", null);
      await mock("calendar_week", weekWith({ eventId: "other" }));
      await sendRead();
      expect(await waitForCalls(closed)).toHaveLength(1);
    });

    it("keeps its window when the week could not be read for the account of the event", async () => {
      await openWindow(eventTab(), { calendar_week: weekWith(), calendar_first_day: 0 });
      await later("Team sync");
      const closed = await mock("orca_popout_close", null);
      const weeks = await mock("calendar_week", { ...weekWith({ eventId: "other" }), failed: { [account]: "boom" } });
      await sendRead();
      await waitForCalls(weeks);
      await settle();
      expect(await callsOf(closed)).toEqual([]);
      expect(await heading()).toBe("Team sync");
    });

    it("shows the failure of the read as a card with ログを見る, and keeps the window", async () => {
      await openWindow(eventTab(), { calendar_week: rejects("カレンダーに接続できません"), calendar_first_day: 0 });
      await expect($(CARD)).toHaveText(expect.stringContaining("カレンダーに接続できません"));
      await expect($(".error-card-log")).toHaveText("ログを見る");
    });

    it("is refused by Rust for an event that Google does not make, or a tab that is not the event's own, and only the main window may tell the windows that the week was read", async () => {
      await browser.switchToWindow("main");
      const tab = eventTab();
      const content = (patch: object) => ({ ...tab, content: { ...tab.content, ...patch } });
      expect(await real("orca_popout_open", { tab: content({ date: "2026-13-01" }) })).toEqual({ refused: "日付が正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...content({ account: "bad" }), tab: "cal:bad/work/ev1" } })).toEqual({ refused: "アカウントが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...content({ calendarId: "a/b" }), tab: `cal:${account}/a/b/ev1` } })).toEqual({ refused: "カレンダーが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...content({ eventId: "" }), tab: `cal:${account}/work/` } })).toEqual({ refused: "予定が正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...tab, tab: `cal:${account}/work/ev2` } })).toEqual({ refused: "予定のタブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...tab, project: "proj_example-app" } })).toEqual({ refused: "予定のタブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...tab, environment: "env1" } })).toEqual({ refused: "予定のタブが正しくありません" });
      expect(await real("orca_popout_open", { tab: { ...tab, files: { path: "/work/a", label: "a", branch: null } } })).toEqual({ refused: "予定のタブが正しくありません" });
      expect(await real("orca_popout_calendar_read")).toBeNull();
      await openWindow(tab, { calendar_week: weekWith(), calendar_first_day: 0 });
      await later("Team sync");
      expect(await real("orca_popout_calendar_read")).toEqual({ refused: "本体の画面だけが使えます" });
    });
  });

  describe("group popout window (#1974)", () => {
    const groupPopout = (overrides: Partial<PopoutTab> = {}): PopoutTab => ({
      tab: "group:feature-dev",
      project: "group:feature-dev",
      title: "feature-dev",
      status: "working",
      label: "作業中",
      environment: null,
      files: { path: "/work/example-app", label: "example-app ・ main", branch: "main" },
      content: {
        kind: "group",
        groupId: "group:feature-dev",
        groupName: "feature-dev",
        color: "green",
        projects: [{ environment: null, projectKey: "proj_example-app" }],
        streamed: [],
      },
      ...overrides,
    });
    const groupWith = (streamed: (string | null)[]): PopoutTab => {
      const base = groupPopout();
      return { ...base, content: { ...(base.content as Extract<PopoutTab["content"], { kind: "group" }>), streamed } };
    };
    const claudeFixtures = () => ({
      orca_overview: orcaOverview([orcaRow("example-app", "main", "Build feature", { paneKey: "pane_1", handle: "term_1" })], [orcaWorktree("example-app", "main")]),
      orca_panes: { root: { kind: "pane", id: "p1", tabs: ["claude:pane_1"], selected: "claude:pane_1" }, focus: "p1" },
      orca_terminal_read: ["$ ready"],
      jira_connection_get: null,
    });

    it("renders the group work-pane tree with tabs, Row 3 pane tools, header rail tools, pin, and restore", async () => {
      const ov = orcaOverview(
        [orcaRow("example-app", "main", "Build feature", { paneKey: "pane_1", handle: "term_1" })],
        [orcaWorktree("example-app", "main")],
        { terminals: [orcaTerminal("example-app", "zsh", { handle: "term_2" })] },
      );
      await openWindow(groupPopout(), {
        orca_overview: ov,
        orca_panes: { root: { kind: "pane", id: "p1", tabs: ["claude:pane_1", "orca:term_2"], selected: "claude:pane_1" }, focus: "p1" },
        orca_terminal_read: ["$ ready"],
        jira_connection_get: null,
      });
      await expect($("#popout-group")).toBeDisplayed();
      await expect($("#popout-term")).not.toBeDisplayed();
      await expect($("#popout-file")).not.toBeDisplayed();
      await expect($("#popout-name")).toHaveText("feature-dev");
      expect(await browser.execute(() => [...document.querySelectorAll("#orca-rail-top button")].map((b) => (b as HTMLElement).dataset.mode))).toEqual(["files", "history", "server", "sessions"]);
      await waitForCount("#popout-group .orca-tab", 2);
      expect(await textsOf("#popout-group .orca-tab-proj")).toEqual(["example-app", "example-app"]);
      expect(await count("#popout-group .orca-tab-title")).toBe(0);
      expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#popout-group .orca-tab-btn")].map((b) => b.title))).toEqual(["Build feature", "zsh"]);
      await expect($("#popout-group .orca-pane-tools .orca-pane-title")).toHaveText("Build feature");
      expect(await count("#popout-group .orca-plus")).toBe(1);
      expect(await count("#popout-group .orca-pane-tools button")).toBe(0);
      await $("#orca-rail-mode-files").click();
      await expect($("#orca-files")).toBeDisplayed();
      await expect($("#orca-rail-mode-files")).toHaveAttribute("aria-pressed", "true");
      const pin = await mock("orca_popout_pin", null);
      await $("#popout-pin").click();
      expect(await waitForCalls(pin)).toEqual([{ pinned: true }]);
      const restore = await mock("orca_popout_restore", null);
      await $("#popout-restore").click();
      expect(await waitForCalls(restore)).toHaveLength(1);
    });

    describe("the panel of a bot (A-65)", () => {
      const HOME = "/home/example/.orca/bots/mail-sorter";
      const OTHER_HOME = "/home/example/.orca/bots/reviewer";
      // Orca gives every bot's home the project of its group of bots, so the key is shared and says nothing of the bot.
      const KEY = "folder-workspace:g1";
      const bot: OrcaBot = { id: "b1", name: "mail-sorter", avatar: null, environment: null, folder: "mail-sorter", folderWorkspaceId: "u1", paused: false, agent: null, age: null, lastSay: null, chats: [] };
      const other: OrcaBot = { ...bot, id: "b2", name: "reviewer", folder: "reviewer", folderWorkspaceId: "u2" };
      const homeWindow = (): PopoutTab => ({
        ...groupPopout(),
        tab: `solo:${KEY}`,
        project: KEY,
        title: "bots",
        files: { path: HOME, label: "bots", branch: null },
        content: { kind: "group", groupId: `solo:${KEY}`, groupName: null, color: null, projects: [{ environment: null, projectKey: KEY }], streamed: [] },
      });
      const homeFixtures = (selected = "orca:term_bot") => ({
        orca_overview: orcaOverview([], [orcaWorktree("bots", "mail-sorter", { path: HOME, projectKey: KEY }), orcaWorktree("bots", "reviewer", { path: OTHER_HOME, projectKey: KEY })], {
          terminals: [orcaTerminal("bots", "claude", { handle: "term_bot", projectKey: KEY, path: HOME }), orcaTerminal("bots", "claude", { handle: "term_other", projectKey: KEY, path: OTHER_HOME })],
        }),
        orca_panes: { root: { kind: "pane", id: "p1", tabs: ["orca:term_bot", "orca:term_other"], selected }, focus: "p1" },
        orca_terminal_read: ["$ ready"],
        orca_bots_list: [bot, other],
        orca_files_list: { entries: [{ name: "README.md", path: "README.md", isDirectory: false, ignored: false, icon: "markdown" }], total: 1 },
        orca_files_ignored: [],
        jira_connection_get: null,
      });

      it("shows the panel of the bot at the right of the window of its home, in the place of the rail", async () => {
        await openWindow(homeWindow(), homeFixtures());
        await expect($("#orca-bot-panel")).toBeDisplayed();
        await expect($("#orca-rail")).not.toBeDisplayed();
        await expect($("#orca-bot-tab-home")).toHaveAttribute("aria-selected", "true");
        expect(await waitForCalls("orca_bot_panel")).toEqual([{ environment: null, botId: "b1" }]);
      });

      it("shows the bot of the selected tab when two bots are in the project of the window", async () => {
        await openWindow(homeWindow(), homeFixtures("orca:term_other"));
        await expect($("#orca-bot-panel")).toBeDisplayed();
        expect((await waitForCalls("orca_bot_panel")).map((c) => (c as { botId: string }).botId)).toEqual(["b2"]);
      });

      it("shows the panel of the bot in the window of its Claude Code tab, in the place of the rail", async () => {
        const session = popoutTab("claude:term_bot", "term_bot", "mail-sorter", {
          project: KEY,
          files: { path: HOME, label: "bots", branch: null },
          content: { kind: "claude", handle: "term_bot", path: HOME, stream: false, ended: false },
        });
        await openWindow(session, { ...homeFixtures(), orca_terminal_read: ["$ claude"] });
        await expect($("#orca-bot-panel")).toBeDisplayed();
        await expect($("#orca-rail")).not.toBeDisplayed();
        expect(await waitForCalls("orca_bot_panel")).toEqual([{ environment: null, botId: "b1" }]);
      });

      it("keeps the rail in the window of a tab whose folder only looks like a bot's home", async () => {
        const session = popoutTab("claude:term_c", "term_c", "reviewer", {
          files: { path: "/home/example/work/bots/reviewer", label: "reviewer", branch: null },
          content: { kind: "claude", handle: "term_c", path: "/home/example/work/bots/reviewer", stream: false, ended: false },
        });
        await openWindow(session, { ...homeFixtures(), orca_terminal_read: ["$ claude"] });
        await expect($("#orca-rail")).toBeDisplayed();
        await expect($("#orca-bot-panel")).not.toBeDisplayed();
      });

      it("reads the files of the bot's folder workspace on the files tab of the panel", async () => {
        await openWindow(homeWindow(), homeFixtures());
        await $("#orca-bot-tab-files").click();
        await expect($("#orca-bot-files")).toBeDisplayed();
        await waitForCount('#orca-files-tree .orca-file[data-path="README.md"]', 1);
        expect((await callsOf("orca_files_list")).map((c) => (c as { path: string }).path)).toContain("folder:u1");
      });

      it("keeps the rail and shows no panel in the window of a project that is no bot's home", async () => {
        await openWindow(groupPopout(), { ...claudeFixtures(), orca_bots_list: [bot] });
        await expect($("#orca-rail")).toBeDisplayed();
        await expect($("#orca-bot-panel")).not.toBeDisplayed();
      });
    });

    it("renders group tabs with role=presentation, close labels, disabled close on handleless Claude tab, and file attributes matching the main window (#2479)", async () => {
      const ov = orcaOverview(
        [
          orcaRow("example-app", "main", "Build feature", { paneKey: "pane_1", handle: "term_1" }),
          orcaRow("example-app", "main", "No handle", { paneKey: "pane_2", handle: null }),
        ],
        [orcaWorktree("example-app", "main")],
      );
      await openWindow(groupPopout(), {
        orca_overview: ov,
        orca_terminal_read: ["$ ready"],
        orca_files_list: {
          entries: [{ name: "README.md", path: "README.md", isDirectory: false, ignored: false, icon: "markdown" }],
          total: 1,
        },
        orca_files_ignored: [],
        orca_files_changes: [],
        orca_file_read: { content: "hello\n", crlf: false, signature: "sig-1", language: "markdown" } satisfies OrcaFileText,
        jira_connection_get: null,
      });
      await waitForCount("#popout-group .orca-tab", 2);
      const initialTabs = await browser.execute(() =>
        [...document.querySelectorAll<HTMLElement>("#popout-group .orca-tab")].map((el) => {
          const close = el.querySelector<HTMLButtonElement>(".orca-tab-close");
          return {
            tab: el.dataset.tab ?? null,
            role: el.getAttribute("role"),
            closeLabel: close?.getAttribute("aria-label") ?? null,
            closeDisabled: close?.disabled ?? null,
          };
        }),
      );
      expect(initialTabs).toEqual([
        { tab: "claude:pane_1", role: "presentation", closeLabel: "Build featureを閉じる", closeDisabled: false },
        { tab: "claude:pane_2", role: "presentation", closeLabel: "No handleを閉じる", closeDisabled: true },
      ]);

      await $("#orca-rail-mode-files").click();
      await waitForCount('#orca-files-tree .orca-file[data-path="README.md"]', 1);
      await browser.execute((once) => window.__e2e_once__(once) && document.querySelector('#orca-files-tree .orca-file[data-path="README.md"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })), onceId());
      await waitForCount("#popout-group .orca-tab", 3);
      const fileTab = await browser.execute(() => {
        const el = document.querySelector<HTMLElement>('#popout-group .orca-tab[data-file="true"]');
        if (!el) return null;
        const close = el.querySelector<HTMLButtonElement>(".orca-tab-close");
        return {
          role: el.getAttribute("role"),
          hasFileIcon: el.querySelector(".orca-file-tab-ic") !== null,
          closeLabel: close?.getAttribute("aria-label") ?? null,
          closeDisabled: close?.disabled ?? null,
        };
      });
      expect(fileTab).toEqual({ role: "presentation", hasFileIcon: true, closeLabel: "README.mdを閉じる", closeDisabled: false });
    });

    describe("the red button (A-46, #2261)", () => {
      const DIALOG = '[role="alertdialog"]';
      const openDialog = async (tab: PopoutTab = groupPopout()) => {
        await openWindow(tab, claudeFixtures());
        await expect($("#popout-name")).toHaveText(tab.title);
        await sendPopoutClose();
        await expect($(DIALOG)).toBeDisplayed();
      };

      it("asks before it ends the group, with the name, the projects and the three answers, and calls nothing yet", async () => {
        const close = await mock("orca_popout_close", null);
        const restore = await mock("orca_popout_restore", null);
        await openDialog();
        await expect($(`${DIALOG} h3`)).toHaveText("feature-dev を終了しますか？");
        expect(await textsOf(`${DIALOG} li`)).toEqual(["example-app"]);
        expect(await textsOf(`${DIALOG} button`)).toEqual(["キャンセル", "本体に戻す", "終了"]);
        await expect($(`${DIALOG} .group-end-confirm`)).toHaveElementClass("danger");
        await expect($(DIALOG)).toHaveAttribute("aria-modal", "true");
        expect(await callsOf(close)).toEqual([]);
        expect(await callsOf(restore)).toEqual([]);
      });

      it("shows no second dialog when the red button is pressed while one is open", async () => {
        await openDialog();
        await sendPopoutClose();
        await sendPopoutClose();
        expect(await count(DIALOG)).toBe(1);
      });

      it("keeps the window and calls nothing on キャンセル", async () => {
        const close = await mock("orca_popout_close", null);
        const restore = await mock("orca_popout_restore", null);
        await openDialog();
        await $(`${DIALOG} .group-end-cancel`).click();
        await expect($(DIALOG)).not.toExist();
        expect(await callsOf(close)).toEqual([]);
        expect(await callsOf(restore)).toEqual([]);
      });

      it("keeps the window and calls nothing on Escape", async () => {
        const close = await mock("orca_popout_close", null);
        const restore = await mock("orca_popout_restore", null);
        await openDialog();
        await browser.execute(() => {
          document.querySelector('[role="alertdialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
        });
        await expect($(DIALOG)).toBeDisplayed();
        await browser.keys("Escape");
        await expect($(DIALOG)).not.toExist();
        expect(await callsOf(close)).toEqual([]);
        expect(await callsOf(restore)).toEqual([]);
      });

      it("puts the tab back on 本体に戻す, as the button of the header does", async () => {
        const close = await mock("orca_popout_close", null);
        const restore = await mock("orca_popout_restore", null);
        await openDialog();
        await $(`${DIALOG} .group-end-restore`).click();
        expect(await waitForCalls(restore)).toHaveLength(1);
        await expect($(DIALOG)).not.toExist();
        expect(await callsOf(close)).toEqual([]);
      });

      it("asks the screen to end the group on 終了", async () => {
        const close = await mock("orca_popout_close", null);
        const restore = await mock("orca_popout_restore", null);
        await openDialog();
        await $(`${DIALOG} .group-end-confirm`).click();
        expect(await waitForCalls(close)).toEqual([null]);
        expect(await callsOf(restore)).toEqual([]);
      });

      it("asks the same way in the window of a single project, with the name of its tab", async () => {
        const id = "solo:proj_example-app";
        const close = await mock("orca_popout_close", null);
        await openDialog({ ...groupPopout(), tab: id, project: "proj_example-app", title: "example-app", content: { kind: "group", groupId: id, groupName: null, color: null, projects: [{ environment: null, projectKey: "proj_example-app" }], streamed: [] } });
        await expect($(`${DIALOG} h3`)).toHaveText("example-app を終了しますか？");
        await $(`${DIALOG} .group-end-confirm`).click();
        expect(await waitForCalls(close)).toEqual([null]);
      });
    });

    describe("the title of the window (A-46, #2159)", () => {
      const dispatchOnTitle = (type: string) =>
        browser.execute((once, t) => window.__e2e_once__(once) && document.getElementById("popout-title")!.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: t === "contextmenu" ? 2 : 0 })), onceId(), type);
      const dotOf = () =>
        browser.execute(() => {
          const dot = document.getElementById("popout-dot")!;
          return { hidden: dot.hidden, color: dot.dataset.groupColor ?? null, before: dot.nextElementSibling!.id, background: getComputedStyle(dot).backgroundColor };
        });

      it("draws the dot of the group's color before the title", async () => {
        await openWindow(groupPopout(), claudeFixtures());
        expect(await dotOf()).toEqual({ hidden: false, color: "green", before: "popout-icon", background: "rgb(22, 163, 74)" });
      });

      it("draws a dot with no color for a single project's window", async () => {
        const id = "solo:proj_example-app";
        await openWindow({ ...groupPopout(), tab: id, project: "proj_example-app", title: "example-app", content: { kind: "group", groupId: id, groupName: null, color: null, projects: [{ environment: null, projectKey: "proj_example-app" }], streamed: [] } }, claudeFixtures());
        expect(await dotOf()).toMatchObject({ hidden: false, color: null, before: "popout-icon" });
      });

      it("opens the edit of the group by a double click on the title and asks the screen to save the name and the color", async () => {
        await openWindow(groupPopout(), claudeFixtures());
        const edit = await mock("orca_popout_group_edit", null);
        await dispatchOnTitle("dblclick");
        await expect($(".project-group-pop")).toBeDisplayed();
        await expect($(".project-group-input")).toHaveValue("feature-dev");
        await expect($('.project-group-swatch[data-group-color="green"]')).toHaveAttribute("aria-pressed", "true");
        await $('.project-group-swatch[data-group-color="teal"]').click();
        await $(".project-group-input").setValue("renamed-dev");
        await browser.keys("Enter");
        await expect($(".project-group-pop")).not.toExist();
        expect(await waitForCalls(edit)).toEqual([{ name: "renamed-dev", color: "teal" }]);
      });

      it("opens the same edit from 「グループを編集」 of the right-click menu of the title", async () => {
        await openWindow(groupPopout(), claudeFixtures());
        await dispatchOnTitle("contextmenu");
        expect(await menuItems()).toEqual(["グループを編集"]);
        await pickItem("グループを編集");
        await expect($(".project-group-pop")).toBeDisplayed();
        await browser.keys("Escape");
        await expect($(".project-group-pop")).not.toExist();
      });

      it("shows the refusal of the command on a card of the window and keeps the edit open", async () => {
        await openWindow(groupPopout(), claudeFixtures());
        const edit = await mock("orca_popout_group_edit", rejects("本体の画面につながっていません"));
        await dispatchOnTitle("dblclick");
        await $(".project-group-actions .primary").click();
        await expect($(CARD)).toHaveText("本体の画面につながっていません");
        await expect($(".project-group-pop")).toBeDisplayed();
        expect(await callsOf(edit)).toEqual([{ name: "feature-dev", color: "green" }]);
      });

      it("refuses, in Rust, a name or a color that is no group's, and a window that shows no group", async () => {
        await openWindow(groupPopout(), claudeFixtures());
        expect(await real("orca_popout_group_edit", { name: "", color: "blue" })).toEqual({ refused: "グループ名が正しくありません" });
        expect(await real("orca_popout_group_edit", { name: "a".repeat(65), color: "blue" })).toEqual({ refused: "グループ名が正しくありません" });
        expect(await real("orca_popout_group_edit", { name: "renamed", color: "pink" })).toEqual({ refused: "色が正しくありません（blue、purple、green、orange、red、teal）" });
        expect(await real("orca_popout_group_edit", { name: "renamed", color: "blue" })).toEqual({ refused: "本体の画面につながっていません" });
      });
    });

    it("names the session above its project in a group tab when the row has a conversation name (A-57)", async () => {
      await openWindow(groupPopout(), {
        ...claudeFixtures(),
        orca_overview: orcaOverview([orcaRow("example-app", "main", "Build feature", { paneKey: "pane_1", handle: "term_1", conversation: "impl-api-server" })], [orcaWorktree("example-app", "main")]),
      });
      await waitForCount("#popout-group .orca-tab", 1);
      expect(await textsOf("#popout-group .orca-tab[data-named] .orca-tab-name")).toEqual(["impl-api-server"]);
      expect(await textsOf("#popout-group .orca-tab[data-named] .orca-tab-sub")).toEqual(["example-app"]);
      expect(await count("#popout-group .orca-tab-proj")).toBe(0);
      await expect($("#popout-group .orca-tab-btn")).toHaveAttribute("title", "Build feature");
    });

    it("streams the terminal of a place that streams, as the work pane does (#2004)", async () => {
      await openWindow(groupWith([null]), claudeFixtures());
      const [shown] = (await waitForCalls("orca_stream_terminal")) as { environment: string | null; handle: string }[];
      expect(shown).toMatchObject({ environment: null, handle: "term_1" });
      expect(await callsOf("orca_terminal_read")).toEqual([]);
    });

    it("mirrors the terminal of a place that does not stream (#2004)", async () => {
      await openWindow(groupWith([]), claudeFixtures());
      expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_1" });
      expect(await callsOf("orca_stream_terminal")).toEqual([]);
    });

    it("renders the terminal of a non-Claude agent row and skips a non-Claude row without a handle (#2291)", async () => {
      const agRow = orcaRow("example-app", "main", "Antigravity task", { agent: "antigravity", paneKey: "pane_ag", handle: "term_ag" });
      const detachedRow = orcaRow("example-app", "main", "Detached agent", { agent: "antigravity", paneKey: "pane_detached", handle: null });
      await openWindow(groupPopout(), {
        orca_overview: orcaOverview([agRow, detachedRow], [orcaWorktree("example-app", "main")]),
        orca_panes: { root: { kind: "pane", id: "p1", tabs: ["orca:term_ag"], selected: "orca:term_ag" }, focus: "p1" },
        orca_terminal_read: ["$ antigravity ready"],
        jira_connection_get: null,
      });
      await waitForCount("#popout-group .orca-tab", 1);
      expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>("#popout-group .orca-tab")].map((el) => el.dataset.tab))).toEqual(["orca:term_ag"]);
      await expect($("#popout-group .orca-term")).toBeDisplayed();
      expect((await waitForCalls("orca_terminal_read"))[0]).toEqual({ handle: "term_ag" });
      await browser.waitUntil(
        async () => (await $("#popout-group .orca-term .orca-term-box:not([hidden]) .xterm-rows").getText()).includes("antigravity ready"),
        { timeoutMsg: "the non-Claude agent terminal never showed" },
      );
    });

    it("does not render a blank pane when a group only has a non-Claude row with no handle (#2291)", async () => {
      const detachedRow = orcaRow("example-app", "main", "Detached agent", { agent: "antigravity", paneKey: "pane_detached", handle: null });
      await openWindow(groupPopout(), {
        orca_overview: orcaOverview([detachedRow], [orcaWorktree("example-app", "main")]),
        orca_panes: { root: { kind: "pane", id: "p1", tabs: [], selected: null }, focus: "p1" },
        jira_connection_get: null,
      });
      await expect($("#popout-group .orca-empty")).toBeDisplayed();
      await expect($("#popout-group .orca-empty")).toHaveText("セッションがありません");
      expect(await count("#popout-group .orca-tab")).toBe(0);
    });

    describe("the plus menu (A-16, #2068)", () => {
      const PLUS = "#popout-group .orca-plus";
      const APP_TAB = "claude:tab_example-app:leaf_1";
      const APP = [{ environment: null, projectKey: "proj_example-app" }];
      const layout = (...tabs: string[]) => ({ root: { kind: "pane", id: "p1", tabs, selected: tabs[0] }, focus: "p1" });
      const worktrees = () => [orcaWorktree("example-app", "main"), orcaWorktree("example-api", "main")];
      const appRow = () => orcaRow("example-app", "main", "Build feature");
      const base = (extra: Record<string, unknown> = {}) => ({
        orca_overview: orcaOverview([appRow()], worktrees()),
        orca_panes: layout(APP_TAB),
        orca_terminal_read: ["$ ready"],
        jira_connection_get: null,
        ...extra,
      });
      const groupOf = (projects: { environment: string | null; projectKey: string }[], groupName: string | null = "feature-dev"): PopoutTab => {
        const id = groupName === null ? "solo:proj_example-app" : "group:feature-dev";
        return { ...groupPopout(), tab: id, project: id, title: groupName ?? "example-app", content: { kind: "group", groupId: id, groupName, color: groupName === null ? null : "blue", projects, streamed: [] } };
      };
      async function switchTo(repo: string) {
        await $(".orca-start-project").click();
        await expect($(".project-picker")).toBeDisplayed();
        await $(".project-picker input").setValue(repo.replace("example-", ""));
        await $(`.project-picker .orca-project[data-key="proj_${repo}"]`).click();
        await expect($(".orca-start-project-name")).toHaveText(repo);
      }
      const panesSelected = async (tab: string) => ((await callsOf("orca_panes")) as { op: { kind: string; tab?: string } | null }[]).some((c) => c.op?.kind === "select" && c.op.tab === tab);
      const stamp = (d: Date) => {
        const pad = (n: number) => String(n).padStart(2, "0");
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      };

      it("opens the menu of A-16 for the project of the active tab: the icons, then the AI CLIs of its place, read once", async () => {
        await openWindow(groupOf(APP), base({ orca_agents_installed: [claudeAgent, antigravity] }));
        await waitForCount("#popout-group .orca-tab", 1);
        await expect($(PLUS)).toBeEnabled();
        await pressPlus(PLUS);
        await expect($(".orca-start-project")).toHaveText("example-app");
        expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, ANTIGRAVITY]);
        expect(await count('.menu[role="menu"] > .orca-start-project + [role="separator"] + .menu-icons + [role="separator"] + button')).toBe(1);
        expect(await count('.menu[role="menu"] button:disabled')).toBe(0);
        expect(await callsOf("orca_agents_installed")).toEqual([{ environment: null }]);
      });

      it("reads the AI CLIs of each place of the group's projects, and a menu is the one of its project's place", async () => {
        const tab = groupOf([
          { environment: null, projectKey: "proj_example-app" },
          { environment: "Studio", projectKey: "proj_example-api" },
        ]);
        const studioRead = orcaOverview([orcaRow("example-api", "main", "Fix the parser")], [orcaWorktree("example-api", "main")], { target: "Studio", environments: ["Studio"], local: beside([appRow()], [orcaWorktree("example-app", "main")]) });
        await openWindow(tab, base({ orca_overview: studioRead, orca_panes: layout(APP_TAB, "claude:tab_example-api:leaf_1"), orca_agents_installed: holds }));
        const reads = (await waitForCalls("orca_agents_installed", 2)) as { environment: string | null }[];
        expect(reads.map((r) => r.environment).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual([null, "Studio"]);
        for (const read of reads) await release("orca_agents_installed", read.environment === null ? [claudeAgent] : [claudeAgent, antigravity]);
        await waitForCount("#popout-group .orca-tab", 2);
        await expect($(PLUS)).toBeEnabled();
        await pressPlus(PLUS);
        await expect($(".orca-start-project")).toHaveText("example-app");
        expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE]);
        await switchTo("example-api");
        expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE, ANTIGRAVITY]);
        expect(await callsOf("orca_agents_installed")).toHaveLength(2);
      });

      it("has no AI CLI row for a place whose list could not be read, and the reason is on a card", async () => {
        const tab = groupOf([
          { environment: null, projectKey: "proj_example-app" },
          { environment: "Studio", projectKey: "proj_example-api" },
        ]);
        const studioRead = orcaOverview([orcaRow("example-api", "main", "Fix the parser")], [orcaWorktree("example-api", "main")], { target: "Studio", environments: ["Studio"], local: beside([appRow()], [orcaWorktree("example-app", "main")]) });
        await openWindow(tab, base({ orca_overview: studioRead, orca_panes: layout(APP_TAB, "claude:tab_example-api:leaf_1"), orca_agents_installed: holds }));
        const reads = (await waitForCalls("orca_agents_installed", 2)) as { environment: string | null }[];
        for (const read of reads) await release("orca_agents_installed", read.environment === null ? [claudeAgent] : rejects("読めませんでした"));
        await expect($(CARD)).toHaveText("読めませんでした");
        await waitForCount("#popout-group .orca-tab", 2);
        await expect($(PLUS)).toBeEnabled();
        await pressPlus(PLUS);
        expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE]);
        await switchTo("example-api");
        expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD]);
        expect(await count('.menu[role="menu"] > .menu-icons + [role="separator"]')).toBe(0);
        expect(await count(CARD)).toBe(1);
      });

      it("starts Claude in the only worktree at once, keeps the plus off while it waits for the tab, and selects the tab when the list holds it", async () => {
        await openWindow(groupOf(APP), base(timers({ orcaClock: 300 })));
        await expect($(PLUS)).toBeEnabled();
        const start = await mock("orca_start", { paneKey: "pane_new", handle: "term_new" });
        await pressPlus(PLUS);
        await pickItem(CLAUDE);
        expect(await waitForCalls(start)).toEqual([{ path: "/work/example-app", environment: null }]);
        expect(await count(".orca-dest-pop")).toBe(0);
        await expect($(PLUS)).toBeDisabled();
        await mock("orca_panes", layout(APP_TAB, "claude:pane_new"));
        await mock("orca_overview", orcaOverview([appRow(), orcaRow("example-app", "main", "New session", { paneKey: "pane_new", handle: "term_new" })], worktrees()));
        await browser.waitUntil(() => panesSelected("claude:pane_new"), { timeoutMsg: "the new tab was never selected" });
        await expect($(PLUS)).toBeEnabled();
      });

      it("starts another AI CLI and a terminal in the worktree, as the Orca screen does", async () => {
        await openWindow(groupOf(APP), base({ orca_agents_installed: [claudeAgent, antigravity] }));
        await expect($(PLUS)).toBeEnabled();
        const agent = await mock("orca_agent_launch", noPane);
        const terminal = await mock("orca_terminal_create", noPane);
        await pressPlus(PLUS);
        await pickItem(ANTIGRAVITY);
        expect(await waitForCalls(agent)).toEqual([{ path: "/work/example-app", agent: "antigravity", environment: null }]);
        await expect($(PLUS)).toBeEnabled();
        await pressPlus(PLUS);
        await pickItem(TERMINAL);
        expect(await waitForCalls(terminal)).toEqual([{ path: "/work/example-app", environment: null }]);
      });

      it("asks in the dialog of the worktrees when the project has two, and starts in the one picked", async () => {
        const two = [orcaWorktree("example-app", "main"), orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" })];
        await openWindow(groupOf(APP), base({ orca_overview: orcaOverview([appRow()], two) }));
        await expect($(PLUS)).toBeEnabled();
        const start = await mock("orca_start", noPane);
        await pressPlus(PLUS);
        await pickItem(CLAUDE);
        await expect($('.orca-dest-pop[role="dialog"]')).toBeDisplayed();
        expect(await browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-dest-pop button")].map((b) => b.dataset.path))).toEqual(["/work/example-app", "/work/example-app-b"]);
        expect(await callsOf(start)).toEqual([]);
        await $('.orca-dest-pop button[data-path="/work/example-app-b"]').click();
        expect(await waitForCalls(start)).toEqual([{ path: "/work/example-app-b", environment: null }]);
      });

      it("says so in the dialog when the project has no worktree, and starts nothing", async () => {
        await openWindow(groupOf(APP), base({ orca_overview: orcaOverview([appRow(), orcaRow("example-lib", "main", "Idle")], worktrees()) }));
        await expect($(PLUS)).toBeEnabled();
        const terminal = await mock("orca_terminal_create", noPane);
        await pressPlus(PLUS);
        await switchTo("example-lib");
        await pickItem(TERMINAL);
        await expect($(".orca-dest-pop .empty")).toHaveText("該当する worktree がありません");
        expect(await callsOf(terminal)).toEqual([]);
      });

      it("asks for the name of a scratchpad file, makes it and opens it as a tab of the group", async () => {
        await openWindow(groupOf(APP), base());
        await expect($(PLUS)).toBeEnabled();
        const create = await mock("orca_scratchpad_create", { relative: ".orca/scratchpad/notes.md", existed: false });
        const read = await mock("orca_file_read", { content: "a note\n", crlf: false, signature: "sig-s", language: "plaintext" } satisfies OrcaFileText);
        await mock("orca_panes", layout(APP_TAB, "file:1"));
        await pressPlus(PLUS);
        await pickItem(SCRATCHPAD);
        await expect($('.orca-scratch-pop[role="dialog"]')).toBeDisplayed();
        await browser.keys("notes");
        await browser.keys("Enter");
        expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", name: "notes.md", environment: null }]);
        expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: ".orca/scratchpad/notes.md", environment: null }]);
        await expect($('#popout-group .orca-tab[data-tab="file:1"] .orca-tab-title')).toHaveText("notes.md");
        await browser.waitUntil(() => panesSelected("file:1"), { timeoutMsg: "the file was never selected" });
      });

      it("adds a project outside the saved group to it, and selects the new tab once the window has the project", async () => {
        await openWindow(groupOf(APP), base(timers({ orcaClock: 300 })));
        await expect($(PLUS)).toBeEnabled();
        const create = await mock("orca_terminal_create", { paneKey: null, handle: "term_api" });
        const add = await mock("project_group_add_project", []);
        await pressPlus(PLUS);
        await switchTo("example-api");
        await pickItem(TERMINAL);
        expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
        expect(await waitForCalls(add)).toEqual([{ name: "feature-dev", project: { environment: null, path: "/work/example-api" } }]);
        await expect($(PLUS)).toBeDisabled();
        await mock("orca_overview", orcaOverview([appRow()], worktrees(), { terminals: [orcaTerminal("example-api", "zsh", { handle: "term_api" })] }));
        await mock("orca_panes", layout(APP_TAB, "orca:term_api"));
        await sendPopoutTab(
          groupOf([
            { environment: null, projectKey: "proj_example-app" },
            { environment: null, projectKey: "proj_example-api" },
          ]),
        );
        await browser.waitUntil(() => panesSelected("orca:term_api"), { timeoutMsg: "the new tab was never selected" });
        await expect($(PLUS)).toBeEnabled();
      });

      it("makes a group of a single project's window and the project started in, and selects the new tab once the window is the group's (#2069)", async () => {
        await openWindow(groupOf(APP, null), base(timers({ orcaClock: 300 })));
        await expect($(PLUS)).toBeEnabled();
        const create = await mock("orca_terminal_create", { paneKey: null, handle: "term_api" });
        const made = await mock("project_group_create", []);
        const add = await mock("project_group_add_project", []);
        await pressPlus(PLUS);
        await switchTo("example-api");
        await pickItem(TERMINAL);
        expect(await waitForCalls(create)).toEqual([{ path: "/work/example-api", environment: null }]);
        expect(await waitForCalls(made)).toEqual([
          {
            name: "example-app",
            color: null,
            projects: [
              { environment: null, path: "/work/example-app" },
              { environment: null, path: "/work/example-api" },
            ],
          },
        ]);
        expect(await callsOf(add)).toEqual([]);
        await expect($(PLUS)).toBeDisabled();
        await mock("orca_overview", orcaOverview([appRow()], worktrees(), { terminals: [orcaTerminal("example-api", "zsh", { handle: "term_api" })] }));
        await mock("orca_panes", layout(APP_TAB, "orca:term_api"));
        const members = [
          { environment: null, projectKey: "proj_example-app" },
          { environment: null, projectKey: "proj_example-api" },
        ];
        await sendPopoutTab({ ...groupOf(members), tab: "group:example-app", project: "group:example-app", title: "example-app", content: { kind: "group", groupId: "group:example-app", groupName: "example-app", color: "blue", projects: members, streamed: [] } });
        await browser.waitUntil(() => panesSelected("orca:term_api"), { timeoutMsg: "the new tab was never selected" });
        await expect($(PLUS)).toBeEnabled();
      });

      it("shows the failure and waits for no tab when the group of a single project's window cannot be made (#2069)", async () => {
        await openWindow(groupOf(APP, null), base());
        await expect($(PLUS)).toBeEnabled();
        await mock("orca_terminal_create", { paneKey: null, handle: "term_api" });
        await mock("project_group_create", rejects("グループ名「example-app」はすでに使われています"));
        await pressPlus(PLUS);
        await switchTo("example-api");
        await pickItem(TERMINAL);
        await expect($(CARD)).toHaveText("グループ名「example-app」はすでに使われています");
        await expect($(PLUS)).toBeEnabled();
      });

      it("drops the wait for the tab after 30 seconds", async () => {
        await openWindow(groupOf(APP), base(timers({ orcaClock: 300 })));
        await expect($(PLUS)).toBeEnabled();
        const start = await mock("orca_start", { paneKey: "pane_gone", handle: "term_gone" });
        await pressPlus(PLUS);
        await pickItem(CLAUDE);
        await waitForCalls(start);
        await expect($(PLUS)).toBeDisabled();
        await setClock(stamp(new Date(Date.now() + 31_000)));
        await expect($(PLUS)).toBeEnabled();
        expect(await panesSelected("claude:pane_gone")).toBe(false);
      });

      it("drops the wait when another tab is selected, and leaves that selection", async () => {
        const two = base({ orca_overview: orcaOverview([appRow()], worktrees(), { terminals: [orcaTerminal("example-app", "zsh", { handle: "term_2" })] }), orca_panes: layout(APP_TAB, "orca:term_2") });
        await openWindow(groupOf(APP), two);
        await waitForCount("#popout-group .orca-tab", 2);
        await expect($(PLUS)).toBeEnabled();
        const start = await mock("orca_start", { paneKey: "pane_gone", handle: "term_gone" });
        await pressPlus(PLUS);
        await pickItem(CLAUDE);
        await waitForCalls(start);
        await expect($(PLUS)).toBeDisabled();
        await $('#popout-group .orca-tab[data-tab="orca:term_2"] .orca-tab-btn').click();
        await expect($(PLUS)).toBeEnabled();
      });

      it("shows recent projects when the plus menu project switcher opens empty and records the picked project (#2432)", async () => {
        const recent = [
          { environment: null, projectKey: "proj_example-api" },
          { environment: null, projectKey: "proj_example-app" },
        ];
        await openWindow(groupOf(APP), base({ orca_project_recent_get: recent }));
        await expect($(PLUS)).toBeEnabled();
        const recorded = await mock("orca_project_recent_record", recent);
        await pressPlus(PLUS);
        await $(".orca-start-project").click();
        await expect($(".project-picker")).toBeDisplayed();
        await expect($(".project-picker .picker-sec-head")).toHaveText("最近よく使うプロジェクト");
        expect(await textsOf(".project-picker .orca-project-name")).toEqual(["example-api", "example-app"]);
        await $('.project-picker .orca-project[data-key="proj_example-api"]').click();
        await expect($('.menu[role="menu"]')).toBeDisplayed();
        await expect($(".orca-start-project-name")).toHaveText("example-api");
        expect(await waitForCalls(recorded)).toEqual([{ environment: null, projectKey: "proj_example-api" }]);
      });
    });

    it("turns the window of a single project into the window of the group the project joined, and keeps the group out of the strip of the main window (#2069)", async () => {
      await browser.switchToWindow("main");
      await openOrca(orcaOverview(sample(), ["example-app", "example-api", "example-web"].map((repo) => orcaWorktree(repo, "main"))), { project_groups: [] });
      await selectProject("example-web");
      await selectProject("example-app");
      await mock("orca_popout_open", "tab-1");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-app"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => (await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).join() === "example-web");
      const update = await mock("orca_popout_update", null);
      await mock("project_groups", [
        {
          name: "example-app",
          color: "blue",
          projects: [
            { environment: null, path: "/work/example-app" },
            { environment: null, path: "/work/example-api" },
          ],
        },
      ]);
      await emitEvent("screen-bridge-changed", "project-groups");
      const [sent] = (await waitForCalls(update)) as { was: string; tab: PopoutTab }[];
      expect(sent.was).toBe("solo:/proj_example-app");
      expect(sent.tab).toMatchObject({
        tab: "group:example-app",
        project: "group:example-app",
        title: "example-app",
        environment: null,
        content: {
          kind: "group",
          groupId: "group:example-app",
          groupName: "example-app",
          color: "blue",
          projects: [
            { environment: null, projectKey: "proj_example-app" },
            { environment: null, projectKey: "proj_example-api" },
          ],
          streamed: [],
        },
      });
      expect(await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).toEqual(["example-web"]);
      expect(await callsOf(update)).toHaveLength(1);
    });

    it("leaves the window of a single project as it is when the group it joined has a window already, so no two windows share a tab (#2069)", async () => {
      await browser.switchToWindow("main");
      await openOrca(orcaOverview(sample(), ["example-app", "example-api", "example-web"].map((repo) => orcaWorktree(repo, "main"))), { project_groups: [] });
      await mock("orca_popout_open", "tab-1");
      for (const repo of ["example-web", "example-app"]) await selectProject(repo);
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-app"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => (await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).join() === "example-web");
      await selectProject("example-api");
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-api"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => (await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).join() === "example-web");
      const update = await mock("orca_popout_update", null);
      await mock("project_groups", [
        {
          name: "example-app",
          color: "blue",
          projects: [
            { environment: null, path: "/work/example-app" },
            { environment: null, path: "/work/example-api" },
          ],
        },
      ]);
      await emitEvent("screen-bridge-changed", "project-groups");
      const [sent] = (await waitForCalls(update)) as { was: string; tab: PopoutTab }[];
      expect(sent.was).toBe("solo:/proj_example-app");
      expect(sent.tab.tab).toBe("group:example-app");
      expect(await callsOf(update)).toHaveLength(1);
    });

    it("moves the selection of the main window to the tab beside it when a single project's window takes the group tab that was selected there (#2069)", async () => {
      await browser.switchToWindow("main");
      await openOrca(orcaOverview(sample(), ["example-app", "example-api", "example-web"].map((repo) => orcaWorktree(repo, "main"))), { project_groups: [] });
      await mock("orca_popout_open", "tab-1");
      for (const repo of ["example-web", "example-app"]) await selectProject(repo);
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-project="proj_example-app"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => (await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).join() === "example-web");
      await selectProject("example-api");
      await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-api");
      const update = await mock("orca_popout_update", null);
      await mock("project_groups", [
        {
          name: "example-app",
          color: "blue",
          projects: [
            { environment: null, path: "/work/example-app" },
            { environment: null, path: "/work/example-api" },
          ],
        },
      ]);
      await emitEvent("screen-bridge-changed", "project-groups");
      await waitForCalls(update);
      await expect($('#orca-ptabs [role="tab"][aria-selected="true"] .orca-ptab-title')).toHaveText("example-web");
      expect(await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).toEqual(["example-web"]);
    });

    it("rejects invalid group popout inputs in Rust", async () => {
      await browser.switchToWindow("main");
      expect(await real("orca_popout_open", { tab: groupPopout({ content: { kind: "group", groupId: "group:feature-dev", groupName: "feature-dev", color: null, projects: [], streamed: [] } }) })).toEqual({ refused: "グループのプロジェクトが正しくありません" });
      expect(await real("orca_popout_open", { tab: groupPopout({ content: { kind: "group", groupId: "group:feature-dev", groupName: "feature-dev", color: "pink", projects: [{ environment: null, projectKey: "proj_example-app" }], streamed: [] } }) })).toEqual({ refused: "色が正しくありません（blue、purple、green、orange、red、teal）" });
      expect(await real("orca_popout_open", { tab: groupPopout({ tab: "group:mismatch" }) })).toEqual({ refused: "グループのタブが正しくありません" });
    });

    it("sends preview_open to the group popout window and opens no tab in the main window when the project's group is popped out (#2449)", async () => {
      await browser.switchToWindow("main");
      await openOrca(orcaOverview(sample(), [orcaWorktree("example-app", "main"), orcaWorktree("example-web", "main")]), {
        project_groups: [{ name: "feature-dev", color: "green", projects: [{ environment: null, path: "/work/example-app" }] }],
        orca_preview_check: null,
      });
      await mock("orca_popout_open", "tab-1");
      const openPreview = await mock("orca_popout_open_preview", null);
      const focus = await mock("orca_popout_focus", null);
      const read = await mock("orca_file_read", { content: "<h1>hi</h1>\n", crlf: false, signature: "sig-1", language: "html" } satisfies OrcaFileText);
      for (const repo of ["example-web", "example-app"]) await selectProject(repo);
      await browser.execute((id) => window.__e2e_once__(id) && document.querySelector('.orca-ptab[data-group-tab="group:feature-dev"] .orca-ptab-btn')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })), onceId());
      await pickItem("別ウィンドウで開く");
      await browser.waitUntil(async () => (await textsOf("#orca-ptabs .orca-ptab:not([data-feature]) .orca-ptab-title")).join() === "example-web");

      expect(await askScreen("write", "preview-open", { path: "/work/example-app", relative: "tmp/report.html", terminal: "term_abc" })).toEqual({ ok: true });
      expect(await waitForCalls(openPreview)).toEqual([{ tab: "group:feature-dev", environment: null, project: "proj_example-app", path: "/work/example-app", relative: "tmp/report.html", replyTerminal: "term_abc" }]);
      expect(await waitForCalls(focus)).toEqual([{ tab: "group:feature-dev" }]);
      expect(await callsOf(read)).toEqual([]);
      expect(await tabTitles()).not.toContain("report.html");
    });

    it("opens a preview tab in the group popout window on openPreview, and reloads with the new reply terminal on resend (#2449)", async () => {
      const sendOpenPreview = (page: Extract<PopoutPage, { kind: "openPreview" }>) =>
        browser.execute(
          (id, event) => {
            if (!window.__e2e_once__(id)) return;
            const calls = (window as unknown as { __e2e_calls__: Record<string, { channel: { onmessage: (e: unknown) => void } }[]> }).__e2e_calls__.orca_popout_attach;
            calls.at(-1)!.channel.onmessage(event);
          },
          onceId(),
          page,
        );
      const PREVIEW_URL = "http://127.0.0.1:12345/tok/tmp/report.html";
      await openWindow(groupPopout(), {
        ...claudeFixtures(),
        orca_file_read: { content: "<h1>v1</h1>\n", crlf: false, signature: "sig-1", language: "html" } satisfies OrcaFileText,
        orca_file_preview_url: PREVIEW_URL,
      });
      await waitForCount("#popout-group .orca-tab", 1);

      await mock("orca_panes", { root: { kind: "pane", id: "p1", tabs: ["claude:pane_1", "file:1"], selected: "file:1" }, focus: "p1" });
      await sendOpenPreview({ kind: "openPreview", environment: null, project: "proj_example-app", path: "/work/example-app", relative: "tmp/report.html", replyTerminal: "term_first" });
      await waitForCount("#popout-group .orca-tab", 2);
      await waitForCalls("orca_file_preview_url", 1);
      expect(await $("#popout-group .orca-edit-preview iframe").getAttribute("src")).toBe(PREVIEW_URL);

      const urls = await mock("orca_file_preview_url", `${PREVIEW_URL}?v=2`);
      const replyMock = await mock("orca_preview_reply", null);
      await sendOpenPreview({ kind: "openPreview", environment: null, project: "proj_example-app", path: "/work/example-app", relative: "tmp/report.html", replyTerminal: "term_next" });
      await waitForCalls(urls, 1);
      expect(await count("#popout-group .orca-tab")).toBe(2);
      expect(await $("#popout-group .orca-edit-preview iframe").getAttribute("src")).toBe(`${PREVIEW_URL}?v=2`);

      await browser.execute(() => {
        const iframe = document.querySelector<HTMLIFrameElement>("#popout-group .orca-edit-preview iframe");
        window.dispatchEvent(new MessageEvent("message", { data: { type: "tsunagiai:reply", text: "ok", keepOpen: true }, origin: "null", source: iframe?.contentWindow ?? null }));
      });
      await expect($(".preview-reply-dialog")).toBeDisplayed();
      await $(".preview-reply-send").click();
      expect(await waitForCalls(replyMock, 1)).toEqual([{ environment: null, terminal: "term_next", text: "ok" }]);
    });

    it("renders the per-pane session bar for a bound terminal tab and hides it for an unbound tab (#2465)", async () => {
      const boundSession = {
        id: "local:claude:sess-group-1",
        machine: "local",
        environment: null,
        agent: "claude",
        nativeId: "sess-group-1",
        profile: null,
        cwd: "/work/example-app",
        branch: "main",
        title: "Group session",
        startedAt: 1_700_000_000_000,
        endedAt: 1_700_000_120_000,
        truncated: false,
        nPrompt: 1,
        nRead: 2,
        nEdit: 1,
        nCmd: 1,
        nCmdFail: 0,
        nExternal: 0,
        nHookReject: 0,
        nUserReject: 0,
        nLinks: 2,
        tokIn: 1000,
        tokOut: 500,
        tokCacheRead: 0,
        tokCacheWrite: 0,
        subTokTotal: 0,
        activeMs: 10_000,
        terminal: "term_1",
        lastSyncedAt: 1_700_000_120_000,
      };
      const ov = orcaOverview(
        [orcaRow("example-app", "main", "Build feature", { paneKey: "pane_1", handle: "term_1" })],
        [orcaWorktree("example-app", "main")],
        { terminals: [orcaTerminal("example-app", "zsh", { handle: "term_2" })] },
      );
      await openWindow(groupPopout(), {
        orca_overview: ov,
        orca_panes: { root: { kind: "pane", id: "p1", tabs: ["claude:pane_1", "orca:term_2"], selected: "claude:pane_1" }, focus: "p1" },
        orca_terminal_read: ["$ ready"],
        jira_connection_get: null,
        session_list: [boundSession],
        session_live_bindings: [{ environment: null, terminal: "term_1", paneKey: null, agent: "claude", nativeId: "sess-group-1", sessionId: "local:claude:sess-group-1" }],
      });
      await waitForCalls("session_list", 1);
      await waitForCalls("session_live_bindings", 1);
      await waitForCount("#popout-group .orca-tab", 2);

      await expect($("#popout-group .orca-pane-sbar")).toBeDisplayed();
      await expect($("#popout-group .orca-pane-sbar .orca-sbar-links")).toHaveText("2");
      await expect($("#popout-group .orca-pane-sbar .orca-sbar-stats")).toBeDisplayed();
      expect(await count("#popout-group .orca-pane-sbar .orca-sbar-btn")).toBe(2);

      await mock("orca_panes", { root: { kind: "pane", id: "p1", tabs: ["claude:pane_1", "orca:term_2"], selected: "orca:term_2" }, focus: "p1" });
      await $('#popout-group .orca-tab[data-tab="orca:term_2"] .orca-tab-btn').click();
      await expect($("#popout-group .orca-pane-sbar")).not.toBeDisplayed();
    });
  });
});

describe("orca: a file of a window opened again from a terminal link (A-46)", () => {
  const WORKTREE = "/work/example-app";
  const FILE = "src/main.rs";
  const tab = "file:1";
  const osc8 = (uri: string, word: string) => `\x1b]8;;${uri}\x1b\\${word}\x1b]8;;\x1b\\`;
  const page: OrcaFileText = { content: "fn main() {}\n", crlf: false, signature: "sig-1", language: "rust" };
  const shownBox = ".orca-term .orca-term-box:not([hidden])";
  const screenOf = () => $(`${shownBox} .xterm-rows`).getText();
  const aim = (needle: string) =>
    browser.execute(
      (selector, text) => {
        const walker = document.createTreeWalker(document.querySelector(`${selector} .xterm-rows`)!, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent!.indexOf(text);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          const box = range.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
        throw new Error(`no "${text}" on the screen`);
      },
      shownBox,
      needle,
    );
  const mouse = (type: "mousemove" | "mousedown" | "mouseup", at: { x: number; y: number }, init: MouseEventInit) =>
    browser.execute(
      (selector, t, point, extra) => {
        document.querySelector(`${selector} .xterm-screen`)!.dispatchEvent(new MouseEvent(t, { clientX: point.x, clientY: point.y, button: 0, bubbles: true, cancelable: true, ...extra }));
      },
      shownBox,
      type,
      at,
      init,
    );
  async function clickOn(needle: string, init: MouseEventInit = {}) {
    const at = await aim(needle);
    await mouse("mousemove", at, init);
    await browser.waitUntil(async () => (await browser.execute((selector) => document.querySelector(selector)!.getAttribute("title") ?? "", shownBox)) !== "", { timeoutMsg: "the link was never found" });
    await mouse("mousedown", at, init);
    await mouse("mouseup", at, init);
  }
  const rightClick = (id: string) =>
    browser.execute(
      (target, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`[data-tab="${target}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      },
      id,
      onceId(),
    );

  async function inWindow() {
    await openOrca(orcaOverview(sample(), worktrees()), { orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [], orca_file_read: page, orca_file_preview_url: "http://127.0.0.1:12345/tok/src/main.rs", orca_preview_check: null });
    await mock("orca_terminal_read", ["$ open", osc8(`file://${WORKTREE}/${FILE}`, "mainlink")]);
    await selectProject("example-app");
    expect(await askScreen("write", "preview-open", { path: WORKTREE, relative: FILE, terminal: "term_abc" })).toEqual({ ok: true });
    await browser.waitUntil(async () => (await tabTitles()).includes("main.rs"), { timeoutMsg: "the file tab never appeared" });
    await rightClick(tab);
    await pickItem("別ウィンドウで開く");
    await waitForCalls("orca_popout_open");
    await browser.waitUntil(async () => !(await tabTitles()).includes("main.rs"), { timeoutMsg: "the tab never left the strip" });
  }

  it("brings the window to the front and leaves its reply terminal alone when the file: link of the file is ⌘+clicked in a terminal", async () => {
    await inWindow();
    await browser.waitUntil(async () => (await screenOf()).includes("mainlink"), { timeoutMsg: "the screen never showed" });
    await mock("orca_link_relative", FILE);
    await clickOn("mainlink", { metaKey: true });
    expect(await waitForCalls("orca_popout_focus")).toEqual([{ tab }]);
    expect(await callsOf("orca_popout_reload_preview")).toEqual([]);
    expect(await callsOf("orca_popout_open")).toHaveLength(1);
    expect(await tabTitles()).not.toContain("main.rs");
  });

  it("updates the reply terminal of the window, reloads the preview and brings it to the front when preview_open names a terminal (#1541)", async () => {
    await inWindow();
    expect(await askScreen("write", "preview-open", { path: WORKTREE, relative: FILE, terminal: "term_next" })).toEqual({ ok: true });
    expect(await waitForCalls("orca_popout_reload_preview")).toEqual([{ tab, replyTerminal: "term_next" }]);
    expect(await waitForCalls("orca_popout_focus")).toEqual([{ tab }]);
  });
});
