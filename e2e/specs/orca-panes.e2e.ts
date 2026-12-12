import type { OrcaDir } from "../../ts/bindings/OrcaDir";
import type { OrcaFileText } from "../../ts/bindings/OrcaFileText";
import type { OrcaSaved } from "../../ts/bindings/OrcaSaved";
import type { PaneLayout } from "../../ts/bindings/PaneLayout";
import type { PaneNode } from "../../ts/bindings/PaneNode";
import { askScreen, callsOf, count, fire, holds, image, logged, mock, mocks, onceId, orcaRow, orcaTerminal, orcaWorktree, PNG, popoutTab, rejects, release, sendPopout, sendStream, sendTerm, settle, textsOf, timers, todoData, waitForCalls, waitForCard, waitForCount, CARD, CARDS } from "../support";
import { beside, CLAUDE, claudeTab, CONTENT, dragDivider, expectCount, filesToggle, finished, focusWindow, marked, menuItems, noPane, onThisMachine, openOrca, orcaOverview, type OrcaTestRow as Row, PANE, pickItem, pickProject, plus, plusIn, pressPlus, projectTab, reply, sample, SCRATCHPAD, screenText, selectedTab, selectProject, showAgain, STOPPED_AT, streamList, studio, tabOf, tabTitles, TERMINAL, twoWorktrees, typeIn, waitForText, working, worktrees } from "../orca-support";

describe("orca: links in a terminal (A-8, A-12)", () => {
  const lines = ["$ open", "docs: https://example.com/docs。続きを読む", "see (https://example.org/a)."];
  // The DOM renderer draws a space as U+00A0, so the link is named by one word.
  const osc8 = (uri: string, word: string) => `\x1b]8;;${uri}\x1b\\${word}\x1b]8;;\x1b\\`;
  const WORKTREE = "/work/example-app";
  const FILE_URI = `file://${WORKTREE}/tmp/page.html`;
  const PREVIEW_URL = "http://127.0.0.1:12345/tok/tmp/page.html";
  const text: OrcaFileText = { content: "fn main() {}\n", crlf: false, signature: "sig-1", language: "rust" };
  const opened = { orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [], orca_file_read: text, orca_file_preview_url: PREVIEW_URL };
  const shownBox = ".orca-term .orca-term-box:not([hidden])";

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
  // The pointer comes first, so xterm.js finds the link under it.
  async function clickOn(needle: string, init: MouseEventInit = {}) {
    const at = await aim(needle);
    await mouse("mousemove", at, init);
    await browser.pause(100);
    await mouse("mousedown", at, init);
    await mouse("mouseup", at, init);
  }
  async function rightClickOn(needle: string) {
    const at = await aim(needle);
    await mouse("mousemove", at, {});
    await browser.pause(250);
    await mouse("contextmenu", at, { button: 2 });
  }
  // Waits past the 120 ms debounce of `registerLinkProvider` for plain-text paths.
  async function clickPathOn(needle: string, init: MouseEventInit = {}) {
    const at = await aim(needle);
    await mouse("mousemove", at, init);
    await browser.pause(250);
    await mouse("mousedown", at, init);
    await mouse("mouseup", at, init);
  }
  const titleOf = () => browser.execute((selector) => document.querySelector(selector)!.getAttribute("title") ?? "", shownBox);

  async function openMirror() {
    await openOrca(orcaOverview(sample(), worktrees()));
    await mock("orca_terminal_read", lines);
    await selectProject("example-app");
    await browser.waitUntil(async () => (await screenText()).includes("example.org"), { timeoutMsg: "the screen never showed" });
  }
  async function openMirrorWith(text: string[], shows: string) {
    await openOrca(orcaOverview(sample(), worktrees()), opened);
    await mock("orca_terminal_read", text);
    await selectProject("example-app");
    await browser.waitUntil(async () => (await screenText()).includes(shows), { timeoutMsg: "the screen never showed" });
  }
  // `shows` is a word, not a phrase: the DOM renderer draws a space as U+00A0.
  async function openStream(text: string, shows: string) {
    await openOrca(orcaOverview([], [], { target: "Studio", environments: ["Studio"] }), opened);
    await waitForCalls("orca_stream_open");
    await sendStream(streamList(sample(), worktrees()));
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    // Showing the pane makes the terminal fit it once more (the ResizeObserver, then FIT_DELAY_MS of ts/orca-terminal.ts). Let that fit pass, or it moves the text under the pointer.
    await browser.pause(300);
    await sendTerm({ kind: "snapshot", data: text, cols: 80, rows: 24 });
    await browser.waitUntil(async () => (await screenText()).includes(shows), { timeoutMsg: "the screen never showed" });
  }

  it("opens the URL of a link ⌘+clicked in the mirror of this machine, cut where the Japanese sentence goes on and before the closing bracket", async () => {
    await openMirror();
    const open = await mock("orca_open_url", null);
    await clickOn("example.com", { metaKey: true });
    expect(await waitForCalls(open)).toEqual([{ url: "https://example.com/docs" }]);
    await clickOn("example.org", { metaKey: true });
    expect(await waitForCalls(open, 2)).toEqual([{ url: "https://example.com/docs" }, { url: "https://example.org/a" }]);
  });

  it("opens nothing for a click without ⌘, with Ctrl or Alt held, or with another button", async () => {
    await openMirror();
    const open = await mock("orca_open_url", null);
    await clickOn("example.com");
    await clickOn("example.com", { metaKey: true, ctrlKey: true });
    await clickOn("example.com", { metaKey: true, altKey: true });
    await clickOn("example.com", { metaKey: true, button: 2 });
    await browser.pause(300);
    expect(await callsOf(open)).toEqual([]);
    await clickOn("example.com", { metaKey: true });
    expect(await waitForCalls(open)).toEqual([{ url: "https://example.com/docs" }]);
  });

  it("shows the URL as the title while the pointer is over a link, and takes it away when the pointer leaves", async () => {
    await openMirror();
    await mock("orca_open_url", null);
    await mouse("mousemove", await aim("example.com"), {});
    await browser.waitUntil(async () => (await titleOf()) === "https://example.com/docs", { timeoutMsg: "the title never showed the URL" });
    await mouse("mousemove", await aim("$ open"), {});
    await browser.waitUntil(async () => (await titleOf()) === "", { timeoutMsg: "the title stayed" });
  });

  it("opens the URL of a link ⌘+clicked in the terminal streamed from a saved environment", async () => {
    await openStream("$ claude\r\ndocs: https://example.com/docs", "example.com");
    const open = await mock("orca_open_url", null);
    await clickOn("example.com");
    await browser.pause(300);
    expect(await callsOf(open)).toEqual([]);
    await clickOn("example.com", { metaKey: true });
    expect(await waitForCalls(open)).toEqual([{ url: "https://example.com/docs" }]);
  });

  it("opens a link that a program set with OSC 8 the same way, and shows the message when Rust refuses its URL", async () => {
    await openStream(`$ cat\r\n${osc8("ftp://example.com/hosts", "hosts")}`, "hosts");
    const open = await mock("orca_open_url", rejects("開けるのは http か https の URL だけです"));
    const relative = await mock("orca_link_relative", "unused");
    await clickOn("hosts", { metaKey: true });
    expect(await waitForCalls(open)).toEqual([{ url: "ftp://example.com/hosts" }]);
    await expect($(CARD)).toHaveText("開けるのは http か https の URL だけです");
    expect(await callsOf(relative)).toEqual([]);
  });

  it("opens an HTML file of this machine in the browser when its file: link is ⌘+clicked, and nothing without ⌘", async () => {
    await openMirrorWith(["$ open", osc8(FILE_URI, "pagelink")], "pagelink");
    const [relative, browserOpen, open] = await mocks({ orca_link_relative: "tmp/page.html", orca_file_open_in_browser: null, orca_open_url: null });
    await clickOn("pagelink");
    await browser.pause(300);
    expect(await callsOf(relative)).toEqual([]);
    await clickOn("pagelink", { metaKey: true });
    expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: null }]);
    expect(await callsOf(relative)).toEqual([{ uri: FILE_URI, path: WORKTREE }]);
    expect(await callsOf(open)).toEqual([]);
    expect(await callsOf("orca_file_preview_url")).toEqual([]);
  });

  it("opens a file that is not HTML as an editor tab of the project, on this machine", async () => {
    await openMirrorWith(["$ open", osc8(`file://${WORKTREE}/src/main.rs`, "mainlink")], "mainlink");
    await mock("orca_link_relative", "src/main.rs");
    const browserOpen = await mock("orca_file_open_in_browser", null);
    await clickOn("mainlink", { metaKey: true });
    expect(await waitForCalls("orca_file_read")).toEqual([{ path: WORKTREE, relative: "src/main.rs", environment: null }]);
    await browser.waitUntil(async () => (await tabTitles()).includes("main.rs"), { timeoutMsg: "the editor tab never opened" });
    expect(await callsOf(browserOpen)).toEqual([]);
  });

  it("opens an .htm file of this machine in the browser, whatever the case", async () => {
    const uri = `file://${WORKTREE}/tmp/OLD.HTM`;
    await openMirrorWith(["$ open", osc8(uri, "oldlink")], "oldlink");
    await mock("orca_link_relative", "tmp/OLD.HTM");
    const browserOpen = await mock("orca_file_open_in_browser", null);
    await clickOn("oldlink", { metaKey: true });
    expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/OLD.HTM", environment: null }]);
    expect(await callsOf("orca_file_read")).toEqual([]);
  });

  it("opens an HTML file of a saved environment in the browser with its environment, and not as a preview tab", async () => {
    await openStream(`$ cat\r\n${osc8(FILE_URI, "pagelink")}`, "pagelink");
    const relative = await mock("orca_link_relative", "tmp/page.html");
    const browserOpen = await mock("orca_file_open_in_browser", null);
    await clickOn("pagelink", { metaKey: true });
    expect(await waitForCalls(relative)).toEqual([{ uri: FILE_URI, path: WORKTREE }]);
    expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: "Studio" }]);
    expect(await callsOf("orca_file_preview_url")).toEqual([]);
    expect(await callsOf("orca_file_read")).toEqual([]);
  });

  it("opens an .htm file of a saved environment in the browser", async () => {
    const uri = `file://${WORKTREE}/tmp/old.htm`;
    await openStream(`$ cat\r\n${osc8(uri, "oldlink")}`, "oldlink");
    await mock("orca_link_relative", "tmp/old.htm");
    const browserOpen = await mock("orca_file_open_in_browser", null);
    await clickOn("oldlink", { metaKey: true });
    expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/old.htm", environment: "Studio" }]);
  });

  it("opens a file that is not HTML of a saved environment as an editor tab", async () => {
    await openStream(`$ cat\r\n${osc8(`file://${WORKTREE}/src/main.rs`, "mainlink")}`, "mainlink");
    await mock("orca_link_relative", "src/main.rs");
    await clickOn("mainlink", { metaKey: true });
    expect(await waitForCalls("orca_file_read")).toEqual([{ path: WORKTREE, relative: "src/main.rs", environment: "Studio" }]);
    await browser.waitUntil(async () => (await tabTitles()).includes("main.rs"), { timeoutMsg: "the editor tab never opened" });
    expect(await callsOf("orca_file_preview_url")).toEqual([]);
  });

  it("opens nothing for a file: link that Rust says is outside the worktree, and shows its message", async () => {
    await openStream(`$ cat\r\n${osc8("file:///etc/hosts", "hosts")}`, "hosts");
    const [relative, browserOpen, remoteHtml, open, zed] = await mocks({
      orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
      orca_file_open_in_browser: null,
      orca_remote_html_open: null,
      orca_open_url: null,
      orca_link_open: null,
    });
    await clickOn("hosts", { metaKey: true });
    expect(await waitForCalls(relative)).toEqual([{ uri: "file:///etc/hosts", path: WORKTREE }]);
    await expect($(CARD)).toHaveText("開けるのはワークツリーの中のファイルだけです");
    expect(await callsOf(browserOpen)).toEqual([]);
    expect(await callsOf(remoteHtml)).toEqual([]);
    expect(await callsOf(open)).toEqual([]);
    expect(await callsOf(zed)).toEqual([]);
    expect(await callsOf("orca_file_read")).toEqual([]);
    expect(await tabTitles()).not.toContain("hosts");
  });

  it("opens an outside-worktree HTML file: link in a saved environment via orca_remote_html_open with decoded path", async () => {
    const uri = "file:///Users/me/Desktop/my%20report.html";
    await openStream(`$ handoff\r\n${osc8(uri, "reportlink")}`, "reportlink");
    const [relative, remoteHtml, browserOpen, zed] = await mocks({
      orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
      orca_remote_html_open: null,
      orca_file_open_in_browser: null,
      orca_link_open: null,
    });
    await clickOn("reportlink", { metaKey: true });
    expect(await waitForCalls(remoteHtml)).toEqual([{ path: "/Users/me/Desktop/my report.html", environment: "Studio" }]);
    expect(await callsOf(relative)).toEqual([{ uri, path: WORKTREE }]);
    expect(await callsOf(browserOpen)).toEqual([]);
    expect(await callsOf(zed)).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("opens a file: link outside the worktree on this machine with orca_link_open, and nothing else", async () => {
    const uri = "file:///Users/me/notes/proposal.html";
    await openMirrorWith(["$ open", osc8(uri, "outlink")], "outlink");
    const [relative, zed, browserOpen, open] = await mocks({
      orca_link_relative: rejects("開けるのはワークツリーの中のファイルだけです"),
      orca_link_open: null,
      orca_file_open_in_browser: null,
      orca_open_url: null,
    });
    await clickOn("outlink");
    await browser.pause(300);
    expect(await callsOf(zed)).toEqual([]);
    await clickOn("outlink", { metaKey: true });
    expect(await waitForCalls(zed)).toEqual([{ uri }]);
    expect(await callsOf(relative)).toEqual([{ uri, path: WORKTREE }]);
    expect(await callsOf(browserOpen)).toEqual([]);
    expect(await callsOf(open)).toEqual([]);
    expect(await callsOf("orca_file_read")).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("shows the message on a card when the file of a link outside the worktree cannot be opened", async () => {
    const uri = "file:///Users/me/notes/missing.md";
    await openMirrorWith(["$ open", osc8(uri, "outlink")], "outlink");
    await mock("orca_link_relative", rejects("開けるのはワークツリーの中のファイルだけです"));
    const zed = await mock("orca_link_open", rejects("ファイルがありません: /Users/me/notes/missing.md"));
    await clickOn("outlink", { metaKey: true });
    expect(await waitForCalls(zed)).toEqual([{ uri }]);
    await expect($(CARD)).toHaveText("ファイルがありません: /Users/me/notes/missing.md");
  });

  it("does not call orca_link_open for a file of this machine when the link is inside the worktree", async () => {
    await openMirrorWith(["$ open", osc8(FILE_URI, "pagelink")], "pagelink");
    const [, , zed] = await mocks({ orca_link_relative: "tmp/page.html", orca_file_open_in_browser: null, orca_link_open: null });
    await clickOn("pagelink", { metaKey: true });
    await waitForCalls("orca_file_open_in_browser");
    expect(await callsOf(zed)).toEqual([]);
  });

  it("shows preview and editor items on right-click of an HTML path inside the worktree, and preview opens a popout window", async () => {
    await openMirrorWith(["$ build", "ファイル: 「tmp/page.html」"], "tmp/page.html");
    const check = await mock("orca_term_path", [{ kind: "inside", path: "tmp/page.html", html: true }]);
    const popout = await mock("orca_popout_open", "tab-1");
    await rightClickOn("tmp/page.html");
    expect(await waitForCalls(check)).toEqual([{ texts: ["tmp/page.html"], path: WORKTREE, environment: null }]);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await menuItems()).toEqual(["プレビューで開く", "エディタで開く"]);
    await $('.menu[role="menu"]').$("button=プレビューで開く").click();
    expect(await waitForCalls(popout)).toEqual([
      { tab: popoutTab("file:1", "", "page.html", { label: "", files: { path: WORKTREE, label: "example-app ・ feat/a", branch: "feat/a" }, content: { kind: "file", path: WORKTREE, relative: "tmp/page.html", server: null } }) },
    ]);
  });

  it("opens an HTML path inside the worktree as an editor tab when editor is picked from the right-click menu", async () => {
    await openMirrorWith(["$ build", "tmp/page.html"], "tmp/page.html");
    await mock("orca_term_path", [{ kind: "inside", path: "tmp/page.html", html: true }]);
    const popout = await mock("orca_popout_open", "tab-1");
    await rightClickOn("tmp/page.html");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    await $('.menu[role="menu"]').$("button=エディタで開く").click();
    expect(await waitForCalls("orca_file_read")).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: null }]);
    await browser.waitUntil(async () => (await tabTitles()).includes("page.html"), { timeoutMsg: "the editor tab never opened" });
    expect(await callsOf(popout)).toEqual([]);
  });

  it("shows only the editor item for a non-HTML path inside the worktree", async () => {
    await openMirrorWith(["$ rg", "src/main.rs:42"], "src/main.rs");
    const check = await mock("orca_term_path", [{ kind: "inside", path: "src/main.rs", html: false }]);
    await rightClickOn("src/main.rs");
    expect(await waitForCalls(check)).toEqual([{ texts: ["src/main.rs"], path: WORKTREE, environment: null }]);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await menuItems()).toEqual(["エディタで開く"]);
    await $('.menu[role="menu"]').$("button=エディタで開く").click();
    expect(await waitForCalls("orca_file_read")).toEqual([{ path: WORKTREE, relative: "src/main.rs", environment: null }]);
    await browser.waitUntil(async () => (await tabTitles()).includes("main.rs"), { timeoutMsg: "the editor tab never opened" });
  });

  it("shows default-app item for a non-HTML path outside the worktree on this machine and calls orca_link_open", async () => {
    await openMirrorWith(["$ handoff", "ファイル: /Users/me/notes/memo.md"], "memo.md");
    const check = await mock("orca_term_path", [{ kind: "outside", path: "/Users/me/notes/memo.md", html: false }]);
    const open = await mock("orca_link_open", null);
    await rightClickOn("memo.md");
    expect(await waitForCalls(check)).toEqual([{ texts: ["/Users/me/notes/memo.md"], path: WORKTREE, environment: null }]);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await menuItems()).toEqual(["既定のアプリで開く"]);
    await $('.menu[role="menu"]').$("button=既定のアプリで開く").click();
    expect(await waitForCalls(open)).toEqual([{ uri: "file:///Users/me/notes/memo.md" }]);
  });

  it("opens an HTML path inside the worktree in the browser, and a picture in a modal, on ⌘+left-click, and ignores plain click or non-HTML ⌘+click (#2416)", async () => {
    await openMirrorWith(["$ open", "tmp/page.html src/main.rs https://example.com/docs tmp/shot.png"], "example.com");
    await mock("orca_term_path", [
      { kind: "inside", path: "tmp/page.html", html: true, image: false },
      { kind: "inside", path: "src/main.rs", html: false, image: false },
      { kind: "inside", path: "tmp/shot.png", html: false, image: true },
    ]);
    const shot = `data:image/png;base64,${PNG}`;
    const [browserOpen, open, popout, picture] = await mocks({ orca_file_open_in_browser: null, orca_open_url: null, orca_popout_open: "tab-1", orca_file_image: shot });
    await clickPathOn("tmp/page.html");
    await clickPathOn("src/main.rs", { metaKey: true });
    await browser.pause(200);
    expect(await callsOf(browserOpen)).toEqual([]);
    expect(await callsOf(open)).toEqual([]);
    expect(await callsOf(popout)).toEqual([]);
    expect(await callsOf("orca_file_read")).toEqual([]);
    await clickPathOn("tmp/page.html", { metaKey: true });
    expect(await waitForCalls(browserOpen)).toEqual([{ path: WORKTREE, relative: "tmp/page.html", environment: null }]);
    await clickOn("example.com", { metaKey: true });
    expect(await waitForCalls(open)).toEqual([{ url: "https://example.com/docs" }]);
    await clickPathOn("tmp/shot.png");
    await browser.pause(200);
    expect(await callsOf(picture)).toEqual([]);
    await expect($(".orca-image")).not.toExist();
    await clickPathOn("tmp/shot.png", { metaKey: true });
    expect(await waitForCalls(picture)).toEqual([{ path: WORKTREE, relative: "tmp/shot.png", environment: null }]);
    await expect($(".orca-image-name")).toHaveText("shot.png");
    expect(await browser.execute(() => document.querySelector(".orca-image img")!.getAttribute("src"))).toBe(shot);
    await $(".orca-image .icon-btn").click();
    await expect($(".orca-image")).not.toExist();
  });

  it("opens an HTML path outside the worktree via orca_remote_html_open on ⌘+left-click and right-click in a saved environment", async () => {
    await openStream("$ handoff\r\nファイル: /Users/me/Desktop/report.html", "report.html");
    const check = await mock("orca_term_path", [{ kind: "outside", path: "/Users/me/Desktop/report.html", html: true }]);
    const remoteHtml = await mock("orca_remote_html_open", null);
    await clickPathOn("report.html", { metaKey: true });
    expect(await waitForCalls(remoteHtml)).toEqual([{ path: "/Users/me/Desktop/report.html", environment: "Studio" }]);
    expect(await callsOf(check)).toEqual([{ texts: ["/Users/me/Desktop/report.html"], path: WORKTREE, environment: "Studio" }]);
    await rightClickOn("report.html");
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await menuItems()).toEqual(["既定のアプリで開く"]);
    await $('.menu[role="menu"]').$("button=既定のアプリで開く").click();
    expect(await waitForCalls(remoteHtml, 2)).toEqual([
      { path: "/Users/me/Desktop/report.html", environment: "Studio" },
      { path: "/Users/me/Desktop/report.html", environment: "Studio" },
    ]);
  });

  it("shows no menu for a path outside the worktree in a saved environment when orca_term_path returns null", async () => {
    await openStream("$ cat\r\n/etc/hosts", "/etc/hosts");
    const check = await mock("orca_term_path", [null]);
    await rightClickOn("/etc/hosts");
    expect(await waitForCalls(check)).toEqual([{ texts: ["/etc/hosts"], path: WORKTREE, environment: "Studio" }]);
    await expect($('.menu[role="menu"]')).not.toExist();
  });

  it("shows no menu on right-click of plain text that is not a path", async () => {
    await openMirrorWith(["$ echo hello", "ただのテキスト"], "ただのテキスト");
    const check = await mock("orca_term_path", [{ kind: "inside", path: "unused", html: false }]);
    await rightClickOn("ただのテキスト");
    await expect($('.menu[role="menu"]')).not.toExist();
    expect(await callsOf(check)).toEqual([]);
  });

  it("opens an HTML path that a program wrapped with a newline and an indent of its own, from either row (#1929)", async () => {
    await openStream("$ handoff\r\n  ファイル: /Users/alice/Desktop/reports/sample-projec\r\n  t-123/index.html", "index.html");
    const full = "/Users/alice/Desktop/reports/sample-project-123/index.html";
    const check = await mock("orca_term_path", [null, { kind: "outside", path: full, html: true }]);
    const remoteHtml = await mock("orca_remote_html_open", null);
    await clickPathOn("sample-projec", { metaKey: true });
    expect(await waitForCalls(remoteHtml)).toEqual([{ path: full, environment: "Studio" }]);
    expect(await callsOf(check)).toEqual([{ texts: ["/Users/alice/Desktop/reports/sample-projec", full], path: WORKTREE, environment: "Studio" }]);
    await clickPathOn("index.html", { metaKey: true });
    expect(await waitForCalls(remoteHtml, 2)).toEqual([
      { path: full, environment: "Studio" },
      { path: full, environment: "Studio" },
    ]);
  });

  it("keeps two paths on two indented rows as two paths, and opens neither as one joined path (#1929)", async () => {
    await openStream("$ ls\r\n  /Users/alice/a/one.html\r\n  /Users/alice/b/two.html", "two.html");
    const one = "/Users/alice/a/one.html";
    const two = "/Users/alice/b/two.html";
    await mock("orca_term_path", [{ kind: "outside", path: one, html: true }, null]);
    const remoteHtml = await mock("orca_remote_html_open", null);
    await clickPathOn("one.html", { metaKey: true });
    expect(await waitForCalls(remoteHtml)).toEqual([{ path: one, environment: "Studio" }]);
    await mock("orca_term_path", [{ kind: "outside", path: two, html: true }]);
    await mock("orca_remote_html_open", null);
    await clickPathOn("two.html", { metaKey: true });
    expect(await waitForCalls(remoteHtml)).toEqual([{ path: two, environment: "Studio" }]);
  });
});

describe("orca: split panes (A-17)", () => {
  const claude = claudeTab("example-app");
  const zsh = "orca:term_example-app_zsh";
  const bash = "orca:term_example-app_bash";
  const apiTab = claudeTab("example-api");
  const pane = (id: string, tabs: string[], selected = tabs[0]): PaneNode => ({ kind: "pane", id, tabs, selected });
  const split = (direction: "row" | "column", children: PaneNode[], sizes = children.map(() => 1 / children.length)): PaneNode => ({ kind: "split", direction, children, sizes });
  const row = (...children: PaneNode[]) => split("row", children);
  const column = (...children: PaneNode[]) => split("column", children);
  const layout = (root: PaneNode, focus: string): PaneLayout => ({ root, focus });
  const handles = { [claude]: "term_example-app", [zsh]: "term_example-app_zsh", [bash]: "term_example-app_bash" };
  const overview = () => orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash")] });
  const saved = () => layout(row(pane("p1", [claude, bash]), pane("p2", [zsh])), "p1");
  const paneTabs = (id: string) => browser.execute((p) => [...document.querySelectorAll<HTMLElement>(`.orca-pane[data-pane="${p}"] .orca-tab-btn`)].map((b) => b.querySelector(".orca-tab-title")?.textContent ?? b.title), id);
  const moves = async () => (await callsOf("orca_panes")).filter((c) => (c as { op: { kind: string } | null }).op?.kind === "move");

  const rightClick = (tab: string) =>
    browser.execute(
      (id, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`[data-tab="${id}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      },
      tab,
      onceId(),
    );

  // The driver's click on a terminal sends no pointer event.
  const pressPane = (id: string) =>
    browser.execute(
      (paneId, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`.orca-pane[data-pane="${paneId}"] .orca-term .xterm-screen`)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
      },
      id,
      onceId(),
    );

  const drag = (tab: string, to: string, at: [number, number], hold = false) =>
    browser.execute(
      (id, once, paneId, [fx, fy], stay) => {
        if (!window.__e2e_once__(once)) return;
        const fire = (target: EventTarget, type: string, x: number, y: number) =>
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 3, isPrimary: true }));
        const button = document.querySelector(`[data-tab="${id}"] .orca-tab-btn`)!.getBoundingClientRect();
        const target = document.querySelector(`.orca-pane[data-pane="${paneId}"]`)!;
        const box = target.getBoundingClientRect();
        const bar = target.querySelector(".orca-tabbar")!.getBoundingClientRect();
        const bodyTop = (target.querySelector(".orca-pane-tools") ?? target.querySelector(".orca-tabbar"))!.getBoundingClientRect().bottom;
        const x = box.left + box.width * fx;
        const y = fy < 0 ? bar.top + bar.height / 2 : bodyTop + (box.bottom - bodyTop) * fy;
        fire(document.querySelector(`[data-tab="${id}"] .orca-tab-btn`)!, "pointerdown", button.left + 5, button.top + 5);
        fire(document, "pointermove", x, y);
        if (!stay) fire(document, "pointerup", x, y);
      },
      tab,
      onceId(),
      to,
      at,
      hold,
    );

  const leaves = (node: PaneNode | null): number => (node === null ? 0 : node.kind === "pane" ? 1 : node.children.reduce((n, c) => n + leaves(c), 0));
  async function openSplit(value = overview(), answer: PaneLayout = saved(), fixtures: Record<string, unknown> = {}) {
    await openOrca(value, { orca_panes: answer, orca_terminal_read: ["$"], ...fixtures });
    await selectProject("example-app");
    await waitForCount(".orca-pane", leaves(answer.root));
  }
  const focusedOn = (focus: string, selected = claude) => layout(row(pane("p1", [claude, bash], selected), pane("p2", [zsh])), focus);

  it("asks Rust for the layout of the project with its tabs, and draws the panes it answers, each with its tab strip and its plus", async () => {
    await openSplit();
    const [first] = await callsOf("orca_panes");
    expect(first).toEqual({ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: {}, op: null });
    expect(await paneTabs("p1")).toEqual(["Write the docs", "bash"]);
    expect(await paneTabs("p2")).toEqual(["zsh"]);
    expect(await count(".orca-plus")).toBe(2);
    expect(await count(".orca-tabs")).toBe(2);
    expect(await browser.execute(() => document.querySelector(".orca-split-node")!.getAttribute("data-direction"))).toBe("row");
    const [left, right] = await browser.execute(() => [...document.querySelectorAll(".orca-pane")].map((e) => e.getBoundingClientRect().left));
    expect(left).toBeLessThan(right);
    await expect($('.orca-pane[data-pane="p1"] [aria-selected="true"]')).toHaveAttribute("title", expect.stringContaining("Write the docs"));
  });

  it("draws a column split with its panes one above the other, and a split in a split", async () => {
    await openSplit(overview(), layout(column(pane("p1", [claude, bash]), row(pane("p2", [zsh]), pane("p3", [apiTab]))), "p1"));
    expect(await browser.execute(() => [...document.querySelectorAll(".orca-split-node")].map((e) => e.getAttribute("data-direction")))).toEqual(["column", "row"]);
    const [top, bottom] = await browser.execute(() => ["p1", "p2"].map((id) => document.querySelector(`.orca-pane[data-pane="${id}"]`)!.getBoundingClientRect().top));
    expect(top).toBeLessThan(bottom);
  });

  const onDivider = (index: number, by: number, steps: ("pointerdown" | "pointermove" | "pointerup" | "pointercancel")[]) =>
    browser.execute(
      (i, once, share, types) => {
        if (!window.__e2e_once__(once)) return;
        const bar = document.querySelectorAll<HTMLElement>(".orca-divider")[i];
        const along = bar.parentElement!.dataset.direction === "row";
        const a = bar.previousElementSibling!.getBoundingClientRect();
        const b = bar.nextElementSibling!.getBoundingClientRect();
        const box = bar.getBoundingClientRect();
        const far = (along ? a.width + b.width : a.height + b.height) * share;
        for (const type of types) {
          const d = type === "pointerdown" ? 0 : far;
          const init = { bubbles: true, cancelable: true, clientX: box.left + box.width / 2 + (along ? d : 0), clientY: box.top + box.height / 2 + (along ? 0 : d), button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 9, isPrimary: true };
          (type === "pointerdown" ? bar : document).dispatchEvent(new PointerEvent(type, init));
        }
      },
      index,
      onceId(),
      by,
      steps,
    );
  const sizesOf = (...ids: string[]) =>
    browser.execute((names) => names.map((id) => document.querySelector(`.orca-pane[data-pane="${id}"]`)!.getBoundingClientRect()).map((r) => [r.width, r.height] as [number, number]), ids);
  const three = (sizes?: number[]) => layout(split("row", [pane("p1", [claude]), pane("p2", [zsh]), pane("p3", [bash])], sizes), "p1");

  it("gives each pane of a split its share of the size, with a divider between two panes", async () => {
    await openSplit(overview(), three([0.5, 0.2, 0.3]));
    expect(await count(".orca-divider")).toBe(2);
    for (const divider of await $$(".orca-divider")) {
      await expect(divider).toHaveAttribute("role", "separator");
      await expect(divider).toHaveAttribute("aria-orientation", "vertical");
    }
    const [[a], [b], [c]] = await sizesOf("p1", "p2", "p3");
    expect(a / (a + b + c)).toBeCloseTo(0.5, 2);
    expect(b / (a + b + c)).toBeCloseTo(0.2, 2);
    expect(c / (a + b + c)).toBeCloseTo(0.3, 2);
  });

  it("changes the two panes beside a dragged divider and no other, asks for the ratio at the release, and draws the sizes of the answer", async () => {
    await openSplit(overview(), three());
    const [[a], [b], [c]] = await sizesOf("p1", "p2", "p3");
    await onDivider(0, 0.25, ["pointerdown", "pointermove"]);
    await browser.waitUntil(async () => (await sizesOf("p1"))[0][0] > a + 1, { timeoutMsg: "the pane never followed the pointer" });
    const [[held], [next], [other]] = await sizesOf("p1", "p2", "p3");
    expect(held / (a + b)).toBeCloseTo(0.75, 2);
    expect(held + next).toBeCloseTo(a + b, 0);
    expect(other).toBeCloseTo(c, 0);
    expect((await callsOf("orca_panes")).filter((call) => (call as { op: unknown }).op !== null)).toEqual([]);
    const panes = await mock("orca_panes", three([0.5, 1 / 6, 1 / 3]));
    await onDivider(0, 0.25, ["pointerup"]);
    const [call] = (await waitForCalls(panes)) as { op: { share: number } }[];
    expect(call).toMatchObject({ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: handles, op: { kind: "resize", before: "p1", after: "p2" } });
    expect(call.op.share).toBeCloseTo(0.75, 2);
    await browser.waitUntil(
      async () => {
        const [[first], [second], [third]] = await sizesOf("p1", "p2", "p3");
        return Math.abs(first / (first + second + third) - 0.5) < 0.01;
      },
      { timeoutMsg: "the answer's sizes never drew" },
    );
  });

  it("leaves a pane its least share under a dragged divider, puts the sizes back at a cancel, and moves the divider of a column up and down", async () => {
    await openSplit(overview(), layout(column(pane("p1", [claude, bash]), pane("p2", [zsh])), "p1"));
    await expect($(".orca-divider")).toHaveAttribute("aria-orientation", "horizontal");
    const [[, a], [, b]] = await sizesOf("p1", "p2");
    await onDivider(0, -0.9, ["pointerdown", "pointermove"]);
    await browser.waitUntil(async () => (await sizesOf("p1"))[0][1] < a - 1, { timeoutMsg: "the pane never followed the pointer" });
    expect((await sizesOf("p1"))[0][1] / (a + b)).toBeCloseTo(0.1, 2);
    await onDivider(0, -0.9, ["pointercancel"]);
    await browser.waitUntil(async () => Math.abs((await sizesOf("p1"))[0][1] - a) < 1, { timeoutMsg: "the sizes never came back" });
    const panes = await mock("orca_panes", layout(split("column", [pane("p1", [claude, bash]), pane("p2", [zsh])], [0.1, 0.9]), "p1"));
    await onDivider(0, -0.9, ["pointerdown", "pointermove", "pointerup"]);
    const [call] = (await waitForCalls(panes)) as { op: { share: number } }[];
    expect(call).toMatchObject({ op: { kind: "resize", before: "p1", after: "p2" } });
    expect(call.op.share).toBeCloseTo(0.1, 5);
  });

  it("splits by the right-click menu of a tab: 「右に分割」 and 「下に分割」 ask for the tab at the right and at the bottom of its pane", async () => {
    await openOrca(overview(), { orca_terminal_read: ["$"] });
    await selectProject("example-app");
    await waitForCalls("orca_panes");
    const panes = await mock("orca_panes", layout(row(pane("p1", [claude, bash]), pane("p2", [zsh])), "p2"));
    await rightClick(zsh);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く"]);
    expect(await count('.menu[role="menu"] button svg')).toBe(3);
    expect(await count('.menu[role="menu"] .pdot')).toBe(0);
    expect(await count('.menu[role="menu"] > [role="separator"]')).toBe(0);
    await pickItem("右に分割");
    expect(await waitForCalls(panes)).toEqual([{ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: handles, op: { kind: "move", tab: zsh, pane: "p1", edge: "right" } }]);
    await waitForCount(".orca-pane", 2);
    expect(await paneTabs("p2")).toEqual(["zsh"]);
    const below = await mock("orca_panes", layout(column(pane("p1", [claude, zsh]), pane("p2", [bash])), "p2"));
    await rightClick(bash);
    await pickItem("下に分割");
    expect(await waitForCalls(below)).toEqual([{ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: handles, op: { kind: "move", tab: bash, pane: "p1", edge: "bottom" } }]);
    await browser.waitUntil(async () => (await browser.execute(() => document.querySelector(".orca-split-node")?.getAttribute("data-direction"))) === "column", { timeoutMsg: "the column never drew" });
  });

  it("shows the list toggle only in #orca-ptabbar when the list is closed, never in split pane tab bars (A-23)", async () => {
    await openSplit();
    await $("#orca-list-toggle").click();
    await expect($("#orca-ptab-list-toggle")).toBeDisplayed();
    expect(await count(".orca-pane .list-toggle")).toBe(0);
    await $("#orca-ptab-list-toggle").click();
    await expect($("#orca-list")).toBeDisplayed();
    await expect($("#orca-ptab-list-toggle")).not.toBeDisplayed();
    await openSplit(overview(), layout(column(pane("p1", [claude, bash]), row(pane("p2", [zsh]), pane("p3", [apiTab]))), "p1"));
    await $("#orca-list-toggle").click();
    await expect($("#orca-ptab-list-toggle")).toBeDisplayed();
    expect(await count(".orca-pane .list-toggle")).toBe(0);
  });

  it("names only the project in a session tab, and draws the message of each pane's selected tab in the row under its strip (A-57, #2005)", async () => {
    await openSplit();
    const titleOf = (id: string) => $(`.orca-pane[data-pane="${id}"] .orca-pane-tools .orca-pane-title`);
    await expect(titleOf("p1")).toHaveText("Write the docs");
    await expect(titleOf("p2")).toHaveText("zsh");
    expect(await count(".orca-pane .orca-tab-title")).toBe(0);
    expect(await textsOf(".orca-pane .orca-tab-proj")).toEqual(["example-app", "example-app", "example-app"]);
    await expect(tabOf(bash).$(".orca-tab-btn")).toHaveAttribute("title", "bash");
    await mock("orca_panes", focusedOn("p1", bash));
    await tabOf(bash).$(".orca-tab-btn").click();
    await expect(titleOf("p1")).toHaveText("bash");
    await expect(titleOf("p2")).toHaveText("zsh");
  });

  it("names a session above its project when its row has a conversation name, and keeps the badge alone for a tab with none (A-57)", async () => {
    const named = orcaOverview(
      sample().map((r, i) => (i === 0 ? { ...r, conversation: "impl-api-server" } : r)),
      worktrees(),
      { terminals: [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash")] },
    );
    await openSplit(named);
    expect(await textsOf(".orca-tab[data-named] .orca-tab-name")).toEqual(["impl-api-server"]);
    expect(await textsOf(".orca-tab[data-named] .orca-tab-sub")).toEqual(["example-app"]);
    expect(await count(".orca-tab[data-named]")).toBe(1);
    expect(await textsOf(".orca-pane .orca-tab-proj")).toEqual(["example-app", "example-app"]);
    expect(await count(".orca-pane .orca-tab-title")).toBe(0);
    await expect(tabOf(claude).$(".orca-tab-btn")).toHaveAttribute("title", "Write the docs");
    await expect($('.orca-pane[data-pane="p1"] .orca-pane-title')).toHaveText("Write the docs");
  });

  it("has only 「別ウィンドウで開く」 (A-46) in the menu of a tab that is alone in its pane: it cannot be split", async () => {
    await openSplit();
    await rightClick(zsh);
    await expect($('.menu[role="menu"]')).toBeDisplayed();
    expect(await textsOf('.menu[role="menu"] button')).toEqual(["別ウィンドウで開く"]);
  });

  it("splits by dragging a tab to an edge of another pane, joins it by dragging it to the strip or the middle, and asks nothing for a drop that changes nothing", async () => {
    await openSplit();
    await drag(bash, "p2", [0.5, 0.95], true);
    await expect($(".orca-drop")).toBeDisplayed();
    await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await waitForCount(".orca-drop", 0);
    expect(await moves()).toEqual([]);
    for (const [at, edge] of [[[0.5, 0.95], "bottom"], [[0.03, 0.5], "left"], [[0.5, 0.5], "center"], [[0.5, -1], "center"], [[0.97, 0.5], "right"], [[0.5, 0.03], "top"]] as [[number, number], string][]) {
      const before = (await moves()).length;
      await drag(bash, "p2", at);
      await browser.waitUntil(async () => (await moves()).length === before + 1, { timeoutMsg: `no move for ${edge}` });
      expect((await moves()).at(-1)).toEqual({ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: handles, op: { kind: "move", tab: bash, pane: "p2", edge } });
    }
    expect(await count(".orca-drop")).toBe(0);
    const before = (await moves()).length;
    await drag(bash, "p1", [0.97, 0.5]);
    await browser.waitUntil(async () => (await moves()).length === before + 1, { timeoutMsg: "no move on its own pane" });
    expect((await moves()).at(-1)).toMatchObject({ op: { tab: bash, pane: "p1", edge: "right" } });
    await drag(bash, "p1", [0.5, 0.5]);
    await drag(bash, "p1", [0.5, -1]);
    await drag(zsh, "p2", [0.97, 0.5]);
    await drag(zsh, "p2", [0.5, 0.5]);
    await browser.pause(300);
    expect((await moves()).length).toBe(before + 1);
    expect(await count(".orca-drop")).toBe(0);
  });

  it("splits at a pointermove whose primary button is up, and a pointerup that follows asks nothing more (#2363)", async () => {
    await openSplit();
    await drag(bash, "p2", [0.5, 0.95], true);
    await expect($(".orca-drop")).toBeDisplayed();
    const release = (type: "pointermove" | "pointerup") =>
      browser.execute(
        (kind, once) => {
          if (!window.__e2e_once__(once)) return;
          const target = document.querySelector('.orca-pane[data-pane="p2"]')!;
          const box = target.getBoundingClientRect();
          const bodyTop = (target.querySelector(".orca-pane-tools") ?? target.querySelector(".orca-tabbar"))!.getBoundingClientRect().bottom;
          document.dispatchEvent(
            new PointerEvent(kind, { bubbles: true, cancelable: true, clientX: box.left + box.width * 0.5, clientY: bodyTop + (box.bottom - bodyTop) * 0.95, button: 0, buttons: 0, pointerId: 3, isPrimary: true }),
          );
        },
        type,
        onceId(),
      );
    await release("pointermove");
    await browser.waitUntil(async () => (await moves()).length === 1, { timeoutMsg: "no move for the pointermove with the button up" });
    expect((await moves()).at(-1)).toMatchObject({ op: { kind: "move", tab: bash, pane: "p2", edge: "bottom" } });
    expect(await count(".orca-drop")).toBe(0);
    await release("pointerup");
    await browser.pause(300);
    expect((await moves()).length).toBe(1);
  });

  it("does not select the dragged tab by the click that follows the real pointerup of a drop made on a pointermove with the primary button up, and selects it by the next click (#2382)", async () => {
    await openSplit();
    const panes = await mock("orca_panes", saved());
    await drag(bash, "p2", [0.5, 0.95], true);
    await expect($(".orca-drop")).toBeDisplayed();
    // A release is one input: its click follows the pointerup with no task between them, so `pointerup` and `click` go in one execute (a timer of the drop cannot run in between).
    const fire = (...types: ("pointermove" | "pointerup" | "click")[]) =>
      browser.execute(
        (kinds, once, tab) => {
          if (!window.__e2e_once__(once)) return;
          const target = document.querySelector('.orca-pane[data-pane="p2"]')!;
          const box = target.getBoundingClientRect();
          const bodyTop = (target.querySelector(".orca-pane-tools") ?? target.querySelector(".orca-tabbar"))!.getBoundingClientRect().bottom;
          for (const kind of kinds) {
            if (kind === "click") {
              document.querySelector(`[data-tab="${tab}"] .orca-tab-btn`)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
              continue;
            }
            document.dispatchEvent(
              new PointerEvent(kind, { bubbles: true, cancelable: true, clientX: box.left + box.width * 0.5, clientY: bodyTop + (box.bottom - bodyTop) * 0.95, button: 0, buttons: 0, pointerId: 3, isPrimary: true }),
            );
          }
        },
        types,
        onceId(),
        bash,
      );
    const selects = async () => (await callsOf(panes)).filter((c) => (c as { op: { kind: string } | null }).op?.kind === "select");
    await fire("pointermove");
    await waitForCount(".orca-drop", 0);
    // A task of its own between the two events, as a real release has: a timer of the drop would run here.
    await browser.pause(300);
    await fire("pointerup", "click");
    await browser.pause(300);
    expect(await selects()).toEqual([]);
    await fire("click");
    await browser.waitUntil(async () => (await selects()).length === 1, { timeoutMsg: "the click after the swallowed one did not select the tab" });
  });

  it("does not select the tab that was dragged", async () => {
    await openSplit();
    const panes = await mock("orca_panes", saved());
    await drag(bash, "p2", [0.5, 0.5]);
    await browser.pause(300);
    expect((await callsOf(panes)).filter((c) => (c as { op: { kind: string } | null }).op?.kind === "select")).toEqual([]);
  });

  it("makes the iframe of an HTML preview take no pointer while a tab or a divider is dragged, and again when the drag ends", async () => {
    const page: OrcaFileText = { content: "<h1>見出し</h1>\n", crlf: false, signature: "sig-1", language: "html" };
    const preview = "file:1";
    await openSplit(overview(), layout(row(pane("p1", [claude, bash, preview], preview), pane("p2", [zsh])), "p1"), {
      orca_files_list: { entries: [], total: 0 },
      orca_files_ignored: [],
      orca_file_read: page,
      orca_file_preview_url: "http://127.0.0.1:12345/tok/page.html",
      orca_scratchpad_create: { relative: ".orca/scratchpad/page.html", existed: false },
    });
    await plus("example-app", SCRATCHPAD);
    await browser.keys("Enter");
    await waitForCount(".orca-edit-preview iframe", 1);
    const pointer = () => browser.execute(() => getComputedStyle(document.querySelector(".orca-edit-preview iframe")!).pointerEvents);
    expect(await pointer()).toBe("auto");
    // A tab held over another pane: the page in the frame is of another origin, so a release over it would never reach this document.
    await drag(preview, "p2", [0.5, 0.5], true);
    await expect($(".orca-drop")).toBeDisplayed();
    expect(await pointer()).toBe("none");
    await browser.execute(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await waitForCount(".orca-drop", 0);
    expect(await pointer()).toBe("auto");
    await onDivider(0, 0.1, ["pointerdown", "pointermove"]);
    expect(await pointer()).toBe("none");
    await onDivider(0, 0.1, ["pointercancel"]);
    expect(await pointer()).toBe("auto");
    await onDivider(0, 0.1, ["pointerdown", "pointermove", "pointerup"]);
    expect(await pointer()).toBe("auto");
  });

  it("selects a tab of a pane by pressing it, and gives a pane the focus by pressing it", async () => {
    await openSplit();
    const panes = await mock("orca_panes", focusedOn("p1", bash));
    await tabOf(bash).$(".orca-tab-btn").click();
    expect(await waitForCalls(panes)).toMatchObject([{ op: { kind: "select", tab: bash } }]);
    await mock("orca_panes", focusedOn("p2", bash));
    await pressPane("p2");
    await browser.waitUntil(async () => (await callsOf("orca_panes")).some((c) => (c as { op: { kind: string } | null }).op?.kind === "focus"), { timeoutMsg: "no focus" });
    expect((await callsOf("orca_panes")).at(-1)).toMatchObject({ op: { kind: "focus", pane: "p2" } });
  });

  it("draws the focused pane's bar marked, and the selected tab of each pane", async () => {
    await openSplit(overview(), layout(row(pane("p1", [claude, bash], bash), pane("p2", [zsh])), "p2"));
    expect(await browser.execute(() => document.querySelector(".orca-pane[data-focused='true']")!.getAttribute("data-pane"))).toBe("p2");
    await expect($('.orca-pane[data-pane="p1"] [aria-selected="true"]')).toHaveAttribute("title", expect.stringContaining("bash"));
    await expect($('.orca-pane[data-pane="p2"] [aria-selected="true"]')).toHaveAttribute("title", expect.stringContaining("zsh"));
  });

  it("draws the line of the focused pane down its whole left edge, and none on the other pane or with one pane", async () => {
    await openSplit(overview(), layout(row(pane("p1", [claude, bash], bash), pane("p2", [zsh])), "p2"));
    const line = (id: string) =>
      browser.execute((paneId) => {
        const pane = document.querySelector(`.orca-pane[data-pane="${paneId}"]`)!;
        const after = getComputedStyle(pane, "::after");
        return { content: after.content, width: after.width, height: parseFloat(after.height), paneHeight: pane.getBoundingClientRect().height, left: after.left, pointerEvents: after.pointerEvents };
      }, id);
    const focused = await line("p2");
    expect(focused).toMatchObject({ content: '""', width: "3px", left: "0px", pointerEvents: "none" });
    expect(focused.height).toBeCloseTo(focused.paneHeight, 0);
    expect((await line("p1")).content).toBe("none");
    await mock("orca_panes", layout(pane("p1", [claude, bash]), "p1"));
    await tabOf(bash).$(".orca-tab-btn").click();
    await waitForCount(".orca-pane", 1);
    expect((await line("p1")).content).toBe("none");
  });

  it("mirrors the terminal selected in each pane, each in its own pane", async () => {
    await openSplit();
    await browser.waitUntil(async () => new Set((await callsOf("orca_terminal_read")).map((c) => (c as { handle: string }).handle)).size === 2, { timeoutMsg: "the two terminals were not both read" });
    expect(new Set((await callsOf("orca_terminal_read")).map((c) => (c as { handle: string }).handle))).toEqual(new Set(["term_example-app", "term_example-app_zsh"]));
    expect(await count(".orca-term:not([hidden])")).toBe(2);
    expect(await count(".orca-pane[data-pane='p1'] .orca-term .orca-term-box:not([hidden])")).toBe(1);
    expect(await count(".orca-pane[data-pane='p2'] .orca-term .orca-term-box:not([hidden])")).toBe(1);
    await mock("orca_panes", focusedOn("p1", bash));
    await tabOf(bash).$(".orca-tab-btn").click();
    await browser.waitUntil(async () => (await callsOf("orca_terminal_read")).some((c) => (c as { handle: string }).handle === "term_example-app_bash"), { timeoutMsg: "bash was never read" });
  });

  it("sends the keys typed in a pane to the terminal of that pane", async () => {
    await openSplit();
    const input = await mock("orca_terminal_input", null);
    await mock("orca_panes", focusedOn("p2"));
    await pressPane("p2");
    await browser.keys(["c", "d"]);
    await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "cd", { timeoutMsg: "the keys were not sent" });
    expect((await callsOf(input)).every((c) => (c as { handle: string }).handle === "term_example-app_zsh")).toBe(true);
  });

  it("asks again, with the tabs now listed, when a tab leaves, and draws the layout without its pane", async () => {
    await openSplit(overview(), saved(), timers({ orcaMirror: 250, orcaClock: 1000 }));
    const panes = await mock("orca_panes", layout(pane("p1", [claude, bash]), "p1"));
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "bash")] }));
    expect(await waitForCalls(panes)).toEqual([{ environment: null, project: "proj_example-app", tabs: [claude, bash], away: [], handles: { [claude]: handles[claude], [bash]: handles[bash] }, was: handles, op: null }]);
    await waitForCount(".orca-pane", 1);
    expect(await count(".orca-split-node")).toBe(0);
    expect(await paneTabs("p1")).toEqual(["Write the docs", "bash"]);
    await mock("orca_terminal_read", ["$"]);
    await browser.pause(300);
    expect((await callsOf("orca_terminal_read")).every((c) => (c as { handle: string }).handle !== "term_example-app_zsh")).toBe(true);
  });

  it("keeps the split, the place and the selection of a terminal, and its screen, when Claude starts in a plain terminal and when it ends there again", async () => {
    await openSplit(overview(), saved(), timers({ orcaClock: 1000 }));
    await browser.waitUntil(async () => (await count(".orca-pane[data-pane='p2'] .orca-term .orca-term-box:not([hidden])")) === 1, { timeoutMsg: "the right pane showed no terminal" });
    await browser.execute(() => document.querySelector(".orca-pane[data-pane='p2'] .orca-term .orca-term-box")!.setAttribute("data-mark", "same"));
    const zshClaude = "claude:tab_example-app_zsh:leaf_1";
    const started = await mock("orca_panes", layout(row(pane("p1", [claude, bash]), pane("p2", [zshClaude])), "p2"));
    const sessions = [...sample(), orcaRow("example-app", "feat/a", "Run the tests", { paneKey: "tab_example-app_zsh:leaf_1", handle: "term_example-app_zsh" })];
    await mock("orca_overview", orcaOverview(sessions, worktrees(), { terminals: [orcaTerminal("example-app", "bash")] }));
    expect(await waitForCalls(started)).toEqual([
      { environment: null, project: "proj_example-app", tabs: [claude, zshClaude, bash], away: [], handles: { [claude]: handles[claude], [zshClaude]: handles[zsh], [bash]: handles[bash] }, was: handles, op: null },
    ]);
    await browser.waitUntil(async () => (await paneTabs("p2")).join() === "Run the tests", { timeoutMsg: "the right pane did not draw the Claude tab" });
    expect(await count(".orca-pane")).toBe(2);
    expect(await paneTabs("p1")).toEqual(["Write the docs", "bash"]);
    await expect($('.orca-pane[data-pane="p2"] [aria-selected="true"]')).toHaveAttribute("title", expect.stringContaining("Run the tests"));
    await expect($('.orca-pane[data-pane="p2"] .orca-term .orca-term-box[data-mark="same"]')).toBeDisplayed();
    const ended = await mock("orca_panes", saved());
    await mock("orca_overview", overview());
    expect(await waitForCalls(ended)).toEqual([
      { environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [], handles, was: { [claude]: handles[claude], [zshClaude]: handles[zsh], [bash]: handles[bash] }, op: null },
    ]);
    await browser.waitUntil(async () => (await paneTabs("p2")).join() === "zsh", { timeoutMsg: "the right pane did not draw the plain tab" });
    expect(await count(".orca-pane")).toBe(2);
    await expect($('.orca-pane[data-pane="p2"] .orca-term .orca-term-box[data-mark="same"]')).toBeDisplayed();
  });

  it("keeps the terminal of a pane shown, and its screen, while Rust's answer to a read where the terminal changed kind has not come", async () => {
    await openSplit(overview(), saved(), timers({ orcaClock: 1000 }));
    await browser.waitUntil(async () => (await count(".orca-pane[data-pane='p2'] .orca-term .orca-term-box:not([hidden])")) === 1, { timeoutMsg: "the right pane showed no terminal" });
    await browser.execute(() => document.querySelector(".orca-pane[data-pane='p2'] .orca-term .orca-term-box")!.setAttribute("data-mark", "same"));
    const old = await mock("orca_panes", saved());
    const sessions = [...sample(), orcaRow("example-app", "feat/a", "Run the tests", { paneKey: "tab_example-app_zsh:leaf_1", handle: "term_example-app_zsh" })];
    await mock("orca_overview", orcaOverview(sessions, worktrees(), { terminals: [orcaTerminal("example-app", "bash")] }));
    await waitForCalls(old);
    await browser.waitUntil(async () => (await paneTabs("p2")).join() === "Run the tests", { timeoutMsg: "the right pane did not draw the Claude tab" });
    await expect($('.orca-pane[data-pane="p2"] [aria-selected="true"]')).toHaveAttribute("title", expect.stringContaining("Run the tests"));
    await expect($('.orca-pane[data-pane="p2"] .orca-term .orca-term-box[data-mark="same"]')).toBeDisplayed();
  });

  it("gives the plus of a pane the focus first and starts the session in the project", async () => {
    await openSplit();
    const panes = await mock("orca_panes", saved());
    const create = await mock("orca_terminal_create", { paneKey: null, handle: "term_new" });
    await pressPlus('.orca-pane[data-pane="p2"] .orca-plus');
    await pickItem("ターミナルを開く");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", environment: null }]);
    expect(await callsOf(panes)).toMatchObject([{ op: { kind: "focus", pane: "p2" } }]);
  });

  it("keeps working with one pane of all the tabs when Rust cannot answer, and shows the message", async () => {
    await openOrca(overview(), { orca_panes: rejects("orca-panes.json を書けません"), orca_terminal_read: ["$"] });
    await selectProject("example-app");
    await expect($(CARD)).toHaveText("orca-panes.json を書けません");
    await waitForCount(".orca-pane", 1);
    expect(await paneTabs("p1")).toEqual(["Write the docs", "zsh", "bash"]);
  });

  describe("on a saved environment", () => {
    const studioOnly = { target: "Studio", environments: ["Studio"] };
    const viewportOf = (call: unknown) => (call as { viewport: { cols: number; rows: number } }).viewport;
    async function openStudioSplit() {
      await openOrca(orcaOverview([], [], studioOnly));
      await waitForCalls("orca_stream_open");
      await mock("orca_panes", saved());
      await sendStream(streamList(sample(), worktrees(), [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash")]));
      await selectProject("example-app");
      await waitForCount(".orca-pane", 2);
    }

    it("streams the terminal of each pane at its pane's size, and draws each one's events in its own pane", async () => {
      await openStudioSplit();
      const calls = await waitForCalls("orca_stream_terminal", 2);
      expect(calls.map((c) => (c as { handle: string }).handle).sort()).toEqual(["term_example-app", "term_example-app_zsh"]);
      for (const call of calls) {
        expect(viewportOf(call).cols).toBeGreaterThan(20);
        expect(viewportOf(call).rows).toBeGreaterThan(8);
      }
      const nth = (handle: string) => calls.findIndex((c) => (c as { handle: string }).handle === handle);
      await sendTerm({ kind: "snapshot", data: "left screen", cols: 80, rows: 24 }, nth("term_example-app"));
      await sendTerm({ kind: "snapshot", data: "right screen", cols: 80, rows: 24 }, nth("term_example-app_zsh"));
      await browser.waitUntil(async () => (await $('.orca-pane[data-pane="p1"] .xterm-rows').getText()).includes("left screen"), { timeoutMsg: "the left screen never showed" });
      await browser.waitUntil(async () => (await $('.orca-pane[data-pane="p2"] .xterm-rows').getText()).includes("right screen"), { timeoutMsg: "the right screen never showed" });
      expect(await $('.orca-pane[data-pane="p1"] .xterm-rows').getText()).not.toContain("right screen");
      const input = await mock("orca_stream_input", null);
      await mock("orca_panes", focusedOn("p2"));
      await pressPane("p2");
      await browser.keys(["1"]);
      await browser.waitUntil(async () => (await callsOf(input)).map((c) => (c as { text: string }).text).join("") === "1", { timeoutMsg: "the keys were not sent" });
      expect(await callsOf(input)).toEqual([{ environment: "Studio", handle: "term_example-app_zsh", text: "1", viewport: PANE }]);
    });

    it("ends the stream of a terminal that leaves its pane's view, and no other", async () => {
      await openStudioSplit();
      await waitForCalls("orca_stream_terminal", 2);
      const close = await mock("orca_stream_terminal_close", null);
      await mock("orca_panes", focusedOn("p1", bash));
      await tabOf(bash).$(".orca-tab-btn").click();
      expect(await waitForCalls(close)).toEqual([{ environment: "Studio", handle: "term_example-app", generation: expect.any(Number) }]);
      await browser.pause(500);
      expect(await callsOf(close)).toEqual([{ environment: "Studio", handle: "term_example-app", generation: expect.any(Number) }]);
    });

    it("keeps the split layout and puts a new tab in the focused pane when a later call for the layout fails, and shows the message", async () => {
      await openStudioSplit();
      await mock("orca_panes", rejects("orca-panes.json を書けません"));
      await sendStream(streamList(sample(), worktrees(), [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash"), orcaTerminal("example-app", "fish")]));
      await expect($(CARD)).toHaveText("orca-panes.json を書けません");
      await browser.waitUntil(async () => (await paneTabs("p1")).includes("fish"), { timeoutMsg: "the new tab never joined the focused pane" });
      expect(await count(".orca-pane")).toBe(2);
      expect(await paneTabs("p1")).toEqual(["Write the docs", "bash", "fish"]);
      expect(await paneTabs("p2")).toEqual(["zsh"]);
    });

    it("sends the new size of the pane whose width changed", async () => {
      await openStudioSplit();
      const calls = await waitForCalls("orca_stream_terminal", 2);
      await focusWindow();
      const viewport = await mock("orca_stream_viewport", null);
      await dragDivider(0.15);
      const sent = await waitForCalls(viewport, 2);
      expect(sent.map((c) => (c as { handle: string }).handle).sort()).toEqual(["term_example-app", "term_example-app_zsh"]);
      expect(viewportOf(sent[0]).cols).toBeGreaterThan(viewportOf(calls[0]).cols);
    });

    it("keeps split panes, tab placement and size ratios when returning from Todo or Mail even if orca_overview returns a partial or empty list (#1808)", async () => {
      await openOrca(orcaOverview([], [], studioOnly), { todoist_tasks: todoData() });
      await waitForCalls("orca_stream_open");
      await mock("orca_panes", layout(split("row", [pane("p1", [claude, bash]), pane("p2", [zsh])], [0.3, 0.7]), "p1"));
      await sendStream(streamList(sample(), worktrees(), [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash")]));
      await selectProject("example-app");
      await waitForCount(".orca-pane", 2);
      const grows = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".orca-pane")].map((p) => Number(p.style.flexGrow)));
      expect(await grows()).toEqual([30, 70]);

      const panes = await mock("orca_panes", saved());
      const partial = await mock("orca_overview", orcaOverview(sample(), worktrees(), studioOnly));
      await $("#nav-todo").click();
      await expect($("#todo")).toBeDisplayed();
      await $("#nav-orca").click();
      await expect($("#orca")).toBeDisplayed();
      await waitForCalls(partial);
      await browser.pause(150);
      expect(await callsOf(panes)).toEqual([]);
      expect(await count(".orca-split-node")).toBe(1);
      expect(await count(".orca-pane")).toBe(2);
      expect(await paneTabs("p1")).toEqual(["Write the docs", "bash"]);
      expect(await paneTabs("p2")).toEqual(["zsh"]);
      expect(await grows()).toEqual([30, 70]);

      const empty = await mock("orca_overview", orcaOverview([], [], studioOnly));
      await $("#nav-mail").click();
      await expect($("#orca-work")).not.toBeDisplayed();
      await $("#nav-orca").click();
      await expect($("#orca")).toBeDisplayed();
      await waitForCalls(empty);
      await browser.pause(150);
      expect(await callsOf(panes)).toEqual([]);
      expect(await count(".orca-split-node")).toBe(1);
      expect(await count(".orca-pane")).toBe(2);
      expect(await paneTabs("p1")).toEqual(["Write the docs", "bash"]);
      expect(await paneTabs("p2")).toEqual(["zsh"]);
      expect(await grows()).toEqual([30, 70]);
    });
  });
});

describe("orca: a tab in a window of its own (A-46)", () => {
  const claude = claudeTab("example-app");
  const zsh = "orca:term_example-app_zsh";
  const bash = "orca:term_example-app_bash";
  const handles = { [claude]: "term_example-app", [zsh]: "term_example-app_zsh", [bash]: "term_example-app_bash" };
  const overview = (rows = sample()) => orcaOverview(rows, worktrees(), { terminals: [orcaTerminal("example-app", "zsh"), orcaTerminal("example-app", "bash")] });
  const shell = popoutTab(zsh, "term_example-app_zsh", "zsh");
  const session = popoutTab(claude, "term_example-app", "Write the docs", { status: "working", label: "作業中", content: { kind: "claude", handle: "term_example-app", path: "/work/example-app", stream: false, ended: false } });

  const rightClick = (tab: string) =>
    browser.execute(
      (id, once) => {
        if (!window.__e2e_once__(once)) return;
        document.querySelector(`[data-tab="${id}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
      },
      tab,
      onceId(),
    );
  async function open(fixtures: Record<string, unknown> = {}) {
    await openOrca(overview(), { orca_terminal_read: ["$"], ...fixtures });
    await selectProject("example-app");
    await waitForCalls("orca_panes");
  }
  async function popOut(tab: string) {
    await rightClick(tab);
    await pickItem("別ウィンドウで開く");
  }
  const away = async () => ((await callsOf("orca_panes")).at(-1) as { away: string[] }).away;
  const awayIs = (want: string[]) => browser.waitUntil(async () => JSON.stringify(await away()) === JSON.stringify(want), { timeoutMsg: `the tabs in a window never became ${want.join()}` });

  it("opens a shell in a window: it asks `orca_popout_open` for the tab, sends it to `orca_panes` as away, and the strip no longer has it", async () => {
    await open();
    expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
    await popOut(zsh);
    expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: shell }]);
    await awayIs([zsh]);
    expect((await callsOf("orca_panes")).at(-1)).toEqual({ environment: null, project: "proj_example-app", tabs: [claude, zsh, bash], away: [zsh], handles, was: handles, op: null });
    expect(await tabTitles()).toEqual(["Write the docs", "bash"]);
  });

  it("opens a Claude session in a window with its status and its name", async () => {
    await open();
    await popOut(claude);
    expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: session }]);
    await awayIs([claude]);
    expect(await tabTitles()).toEqual(["zsh", "bash"]);
  });

  it("keeps the tab in its pane, and shows the message, when the window cannot be made", async () => {
    await open();
    const opened = await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
    await popOut(zsh);
    await waitForCalls(opened);
    await expect($(CARD)).toHaveText("別ウィンドウを開けませんでした: test");
    await awayIs([]);
    expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
  });

  it("brings the window to the front when a session of the list that is in it is pressed, and selects nothing", async () => {
    await open();
    await popOut(claude);
    await awayIs([claude]);
    const focused = await mock("orca_popout_focus", null);
    await $(`#orca-feed .orca-active[data-session="${claude}"]`).click();
    expect(await waitForCalls(focused)).toEqual([{ tab: claude }]);
    expect((await callsOf("orca_panes")).filter((c) => (c as { op: { kind: string } | null }).op?.kind === "select")).toEqual([]);
  });

  it("puts the tab back in its pane when the owner presses the button of its window, and ends the window", async () => {
    await open();
    await popOut(zsh);
    await awayIs([zsh]);
    await sendPopout({ kind: "restore", tab: zsh });
    expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: zsh }]);
    await awayIs([]);
    expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
  });

  it("closes the terminal as the × of its pane does when the owner presses the red button of its window, then ends the window", async () => {
    await open();
    await popOut(zsh);
    await awayIs([zsh]);
    const closed = await mock("orca_close", null);
    await sendPopout({ kind: "close", tab: zsh });
    expect(await waitForCalls(closed)).toEqual([{ handle: "term_example-app_zsh", environment: null }]);
    expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: zsh }]);
  });

  it("keeps the window and shows the message when the terminal cannot be closed", async () => {
    await open();
    await popOut(zsh);
    await awayIs([zsh]);
    const closed = await mock("orca_close", rejects("閉じられませんでした"));
    await sendPopout({ kind: "close", tab: zsh });
    await waitForCalls(closed);
    await expect($(CARD)).toHaveText("閉じられませんでした");
    expect(await callsOf("orca_popout_end")).toEqual([]);
    expect(await away()).toEqual([zsh]);
  });

  it("ends the window of a tab that the list no longer has", async () => {
    await open(timers({ orcaClock: 1000 }));
    await popOut(zsh);
    await awayIs([zsh]);
    await mock("orca_overview", orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "bash")] }));
    expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: zsh }]);
  });

  it("gives its window the name the list says now", async () => {
    await open(timers({ orcaClock: 1000 }));
    await popOut(claude);
    await awayIs([claude]);
    const updated = await mock("orca_popout_update", null);
    await mock("orca_overview", overview([orcaRow("example-app", "feat/a", "Read the page", { minutes: 2 }), ...sample().slice(1)]));
    const [call] = (await waitForCalls(updated)) as { was: string; tab: { title: string } }[];
    expect(call).toEqual({ was: claude, tab: { ...session, title: "Read the page" } });
  });

  it("makes no notice for a session that stops while its tab is in a window, as for one the screen shows", async () => {
    await open(timers({ orcaClock: 1000 }));
    await $(`.orca-tabs [data-tab="${bash}"] [role="tab"]`).click();
    await popOut(claude);
    await awayIs([claude]);
    await expectCount(1);
    const updated = await mock("orca_popout_update", null);
    await mock("orca_overview", overview([orcaRow("example-app", "feat/a", "Write the docs", { group: "done", atMs: STOPPED_AT }), ...sample().slice(1)]));
    const [call] = (await waitForCalls(updated)) as { tab: { status: string } }[];
    expect(call.tab.status).toBe("done");
    await expectCount(1);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件、作業中 1 件）");
  });

  it("asks for the layout only after Rust answered which windows it holds, so the first call already says the restored window is away (#1895)", async () => {
    await openOrca(overview(), { orca_terminal_read: ["$"], orca_popout_main: holds });
    await waitForCalls("orca_popout_main");
    await selectProject("example-app");
    await browser.pause(300);
    expect(await callsOf("orca_panes")).toEqual([]);
    await release("orca_popout_main", [shell]);
    await waitForCalls("orca_panes");
    expect(((await callsOf("orca_panes"))[0] as { away: string[] }).away).toEqual([zsh]);
    await awayIs([zsh]);
  });

  it("lays the layout out again with no window when Rust could not answer which windows it holds", async () => {
    await openOrca(overview(), { orca_terminal_read: ["$"], orca_popout_main: rejects("窓を読めませんでした") });
    await selectProject("example-app");
    await waitForCalls("orca_panes");
    await expect($(CARD)).toHaveText("窓を読めませんでした");
    expect(((await callsOf("orca_panes"))[0] as { away: string[] }).away).toEqual([]);
  });

  it("takes the windows that are open back from Rust when the page is loaded again: their tabs stay out of the panes", async () => {
    await open({ orca_popout_main: [shell] });
    await awayIs([zsh]);
    expect(await tabTitles()).toEqual(["Write the docs", "bash"]);
  });

  it("opens a file and a diff in the main work pane when a popout window's right pane asks for them, and reacts to delete, move and branch switch", async () => {
    await open({ orca_popout_main: [shell] });
    await awayIs([zsh]);
    await mock("orca_file_read", { content: "fn main() {}\n", crlf: false, signature: "s1", language: "rust" });
    await sendPopout({ kind: "openFile", tab: zsh, path: "/work/example-app", relative: "src/main.rs" });
    await browser.waitUntil(async () => (await tabTitles()).includes("main.rs"), { timeoutMsg: "file tab never opened" });

    await sendPopout({ kind: "fileMoved", tab: zsh, path: "/work/example-app", from: "src/main.rs", to: "src/app.rs" });
    await browser.waitUntil(async () => (await tabTitles()).includes("app.rs"), { timeoutMsg: "moved file tab never updated" });
    expect(await tabTitles()).not.toContain("main.rs");

    await sendPopout({ kind: "filesDeleted", tab: zsh, path: "/work/example-app", deleted: [{ relative: "src/app.rs", folder: false }] });
    await browser.waitUntil(async () => !(await tabTitles()).includes("app.rs"), { timeoutMsg: "deleted file tab never closed" });

    await mock("orca_file_diff", { rows: [], missing: false, binary: false });
    await sendPopout({ kind: "openDiff", tab: zsh, path: "/work/example-app", relative: "src/lib.rs", commit: null });
    await browser.waitUntil(async () => (await tabTitles()).includes("lib.rs"), { timeoutMsg: "diff tab never opened" });

    await mock("orca_commit_file_diff", { rows: [], missing: false, binary: false });
    await sendPopout({
      kind: "openDiff",
      tab: zsh,
      path: "/work/example-app",
      relative: "src/lib.rs",
      commit: { id: "abc123", shortId: "abc", parentId: "def456", oldRelative: null },
    });
    await browser.waitUntil(async () => (await tabTitles()).includes("lib.rs abc"), { timeoutMsg: "commit diff tab never opened" });

    const reread = await mock("orca_overview", overview());
    await sendPopout({ kind: "branchSwitched", tab: zsh, path: "/work/example-app", branch: "feat/x" });
    await waitForCalls(reread);
  });

  it("re-resolves language servers and follows a started Claude tab when a popout window's language server pane reports them", async () => {
    await open({
      orca_popout_main: [shell],
      orca_file_read: { content: "class A; end\n", crlf: false, signature: "s1", language: "ruby" },
      lsp_server_for: null,
    });
    await awayIs([zsh]);

    await sendPopout({ kind: "openFile", tab: zsh, path: "/work/example-app", relative: "app.rb" });
    await browser.waitUntil(async () => (await tabTitles()).includes("app.rb"), { timeoutMsg: "ruby file tab never opened" });
    await waitForCalls("lsp_server_for");

    const serverFor = await mock("lsp_server_for", "ruby");
    await sendPopout({ kind: "lspChanged", tab: zsh, target: null, project: "proj_example-app" });
    expect(await waitForCalls(serverFor)).toEqual([{ environment: null, project: "proj_example-app", language: "ruby" }]);

    const lspRow = orcaRow("example-app", "feat/a", "LSP setup", { paneKey: "p9:l9", handle: "term_lsp" });
    const reread = await mock("orca_overview", overview([...sample(), lspRow]));
    await sendPopout({ kind: "lspStarted", tab: zsh, launched: { paneKey: "p9:l9", handle: "term_lsp" }, target: null });
    await waitForCalls(reread);
    await browser.waitUntil(async () => (await tabTitles()).includes("LSP setup"), { timeoutMsg: "started LSP Claude tab never appeared" });
    await expect($('.orca-tabs [data-tab="claude:p9:l9"] [role="tab"]')).toHaveAttribute("aria-selected", "true");
  });

  // The editor of a tab is held by the page that shows it, so the tab is saved and closed here before the window opens it again.
  describe("a file", () => {
    const memo = { relative: ".orca/scratchpad/memo.md", existed: false };
    const fileText = (content: string): OrcaFileText => ({ content, crlf: false, signature: "sig-1", language: "plaintext" });
    const FILE = "file:1";
    const inWindow = popoutTab(FILE, "", "memo.md", { label: "", content: { kind: "file", path: "/work/example-app", relative: memo.relative, server: null } });
    const area = () => $(CONTENT);
    async function openMemo(fixtures: Record<string, unknown> = {}) {
      await open({ editor_settings: { autosaveMs: 100 }, ...fixtures });
      await mock("orca_scratchpad_create", memo);
      await mock("orca_file_read", fileText("a note\n"));
      await plus("example-app", SCRATCHPAD);
      await browser.keys("Enter");
      await waitForText("a note\n");
      await expect(tabOf(FILE)).toBeDisplayed();
    }
    // The autosave of 100 ms is not waited for: the close of the tab saves it.
    async function typeX() {
      await typeIn("x");
    }
    const saved = (signature: string): OrcaSaved => ({ state: "saved", signature });

    it("has the row 「別ウィンドウで開く」 before the two copies of the path, with a line between", async () => {
      await openMemo();
      await rightClick(FILE);
      expect(await textsOf('.menu[role="menu"] [role="menuitem"]')).toEqual(["右に分割", "下に分割", "別ウィンドウで開く", "パスのコピー", "相対パスをコピー"]);
      expect(await count('.menu[role="menu"] [role="separator"]')).toBe(1);
    });

    it("saves what was typed, then asks `orca_popout_open` for the file, and the strip no longer has it", async () => {
      await openMemo();
      const write = await mock("orca_file_write", saved("sig-2"));
      await typeX();
      await popOut(FILE);
      expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: inWindow }]);
      expect(await callsOf(write)).toEqual([{ path: "/work/example-app", relative: memo.relative, content: "a note\nx", crlf: false, signature: "sig-1", environment: null }]);
      await awayIs([FILE]);
      expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
      await expect(area()).not.toExist();
    });

    it("saves nothing when nothing was typed", async () => {
      await openMemo();
      const write = await mock("orca_file_write", saved("sig-2"));
      await popOut(FILE);
      expect(await waitForCalls("orca_popout_open")).toEqual([{ tab: inWindow }]);
      expect(await callsOf(write)).toEqual([]);
    });

    it("keeps the tab in its pane, and the typing in it, when the save fails", async () => {
      await openMemo();
      await mock("orca_file_write", rejects("保存できませんでした"));
      await typeX();
      await popOut(FILE);
      await expect($(CARD)).toHaveText("保存できませんでした");
      expect(await callsOf("orca_popout_open")).toEqual([]);
      expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash", "memo.md"]);
      await waitForText("a note\nx");
      expect(await away()).toEqual([]);
    });

    it("keeps the tab in its pane when the save is refused because the disk changed", async () => {
      await openMemo();
      await mock("orca_file_write", { state: "changed", signature: "sig-1" } satisfies OrcaSaved);
      await typeX();
      await popOut(FILE);
      await expect($(".orca-edit-state")).toHaveText("ディスクのファイルが変わっています");
      expect(await callsOf("orca_popout_open")).toEqual([]);
      expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash", "memo.md"]);
      await waitForText("a note\nx");
    });

    it("opens the file in its pane again, with the id it had and the disk's text, when the window is made no more", async () => {
      await openMemo();
      await mock("orca_popout_open", rejects("別ウィンドウを開けませんでした: test"));
      await popOut(FILE);
      await expect($(CARD)).toHaveText("別ウィンドウを開けませんでした: test");
      await expect(tabOf(FILE)).toBeDisplayed();
      await waitForText("a note\n");
      expect(await callsOf("orca_file_read")).toHaveLength(2);
      await awayIs([]);
    });

    it("puts the file back in its pane, read again from the disk, when the owner presses the button of its window", async () => {
      await openMemo();
      await popOut(FILE);
      await awayIs([FILE]);
      await mock("orca_file_read", fileText("a note, changed\n"));
      await sendPopout({ kind: "restore", tab: FILE });
      expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: FILE }]);
      await awayIs([]);
      await expect(tabOf(FILE)).toBeDisplayed();
      await waitForText("a note, changed\n");
    });

    it("ends the window, and asks nothing of Orca, when the page of a file window asked for the close", async () => {
      await openMemo();
      await popOut(FILE);
      await awayIs([FILE]);
      const closed = await mock("orca_close", null);
      await sendPopout({ kind: "close", tab: FILE });
      expect(await waitForCalls("orca_popout_end")).toEqual([{ tab: FILE }]);
      expect(await callsOf(closed)).toEqual([]);
      await awayIs([]);
      expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash"]);
    });

    it("shows the definition that the editor of the window asked for as a tab of its own pane, and asks the server as the editor of a pane does", async () => {
      await openMemo();
      await popOut(FILE);
      await awayIs([FILE]);
      const asked = await mock("lsp_definition", []);
      await mock("lsp_places", []);
      const query = { target: null, project: "proj_example-app", path: "/work/example-app", server: "ruby", relative: memo.relative, text: "Rails.logger", line: 0, character: 2, word: "Rails" };
      await sendPopout({ kind: "definition", tab: FILE, query });
      expect(await waitForCalls(asked)).toEqual([{ environment: null, worktree: "/work/example-app", server: "ruby", relative: memo.relative, text: "Rails.logger", line: 0, character: 2 }]);
      await browser.waitUntil(async () => (await tabTitles()).includes("定義 ・ Rails"), { timeoutMsg: "the definition tab never opened" });
      expect(await away()).toEqual([FILE]);
    });

    it("brings the window to the front, and opens no second editor, when the same file is opened again", async () => {
      await openMemo();
      await popOut(FILE);
      await awayIs([FILE]);
      const [focused, , read] = await mocks({
        orca_popout_focus: null,
        orca_scratchpad_create: { ...memo, existed: true },
        orca_file_read: fileText("a note\n"),
      });
      await plus("example-app", SCRATCHPAD);
      await browser.keys("Enter");
      expect(await waitForCalls(focused)).toEqual([{ tab: FILE }]);
      expect(await callsOf(read)).toEqual([]);
      await expect(area()).not.toExist();
    });

    it("takes a file window back from Rust when the page is loaded again: its tab stays out of the panes and the next file does not take its id", async () => {
      await open({ orca_popout_main: [inWindow], editor_settings: { autosaveMs: 100 } });
      await awayIs([FILE]);
      await mock("orca_scratchpad_create", { relative: ".orca/scratchpad/other.md", existed: false });
      await mock("orca_file_read", fileText("a note\n"));
      await plus("example-app", SCRATCHPAD);
      await browser.keys("Enter");
      await expect(tabOf("file:2")).toBeDisplayed();
      expect(await tabTitles()).toEqual(["Write the docs", "zsh", "bash", "other.md"]);
      expect(await away()).toEqual([FILE]);
    });

    it("leaves its window as it is when the list is read again: a file is no row of the list", async () => {
      await openMemo(timers({ orcaClock: 250 }));
      await popOut(FILE);
      await awayIs([FILE]);
      const [updated, ended, read] = await mocks({
        orca_popout_update: null,
        orca_popout_end: null,
        orca_overview: overview([orcaRow("example-app", "feat/a", "Read the page", { minutes: 2 }), ...sample().slice(1)]),
      });
      await waitForCalls(read);
      await settle();
      expect(await callsOf(updated)).toEqual([]);
      expect(await callsOf(ended)).toEqual([]);
      expect(await away()).toEqual([FILE]);
    });

    it("updates a popped-out file's path and title when moved, pushes orca_popout_update, and restores at the new path", async () => {
      await openMemo();
      await popOut(FILE);
      await awayIs([FILE]);
      const updated = await mock("orca_popout_update", null);
      await sendPopout({ kind: "fileMoved", tab: FILE, path: "/work/example-app", from: memo.relative, to: ".orca/scratchpad/done.md" });
      expect(await waitForCalls(updated)).toEqual([
        {
          was: FILE,
          tab: { ...inWindow, title: "done.md", content: { kind: "file", path: "/work/example-app", relative: ".orca/scratchpad/done.md", server: null } },
        },
      ]);
      const read = await mock("orca_file_read", fileText("moved note\n"));
      await sendPopout({ kind: "restore", tab: FILE });
      await awayIs([]);
      await browser.waitUntil(async () => (await tabTitles()).includes("done.md"), { timeoutMsg: "restored tab did not use the moved name" });
      expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: ".orca/scratchpad/done.md", environment: null }]);
    });
  });
});

describe("orca: scratchpad (A-29)", () => {
  const MADE = { relative: ".orca/scratchpad/memo.md", existed: false };
  const fileText = (content: string): OrcaFileText => ({ content, crlf: false, signature: "sig-s", language: "plaintext" });
  const pop = () => $('.orca-scratch-pop[role="dialog"]');
  const field = () => $('.orca-scratch-pop input[aria-label="ファイル名"]');
  const primary = () => $(".orca-scratch-actions .text-btn.primary");
  async function ask(repo = "example-app") {
    await plus(repo, SCRATCHPAD);
    await expect(pop()).toBeDisplayed();
  }
  const selection = () =>
    browser.execute(() => {
      const input = document.querySelector<HTMLInputElement>(".orca-scratch-pop input")!;
      return [input.selectionStart, input.selectionEnd, input.value];
    });

  it("is the second icon of the plus, with a line icon, and is enabled for a project's row", async () => {
    await openOrca();
    await pickProject("example-app");
    await pressPlus();
    expect(await menuItems()).toEqual([TERMINAL, SCRATCHPAD, CLAUDE]);
    expect(await count('.menu-icons button[aria-label="スクラッチパッド"] svg')).toBe(1);
    expect(await count('.menu[role="menu"] button:disabled')).toBe(0);
  });

  it("opens a popover under the plus with the fixed folder, the name memo.md with memo selected, and the keys in it", async () => {
    await openOrca();
    await ask();
    await expect($('.menu[role="menu"]')).not.toExist();
    await expect($(".orca-scratch-prefix")).toHaveText(".orca/scratchpad/");
    expect(await selection()).toEqual([0, 4, "memo.md"]);
    await expect(field()).toBeFocused();
    expect(await textsOf(".orca-scratch-actions button")).toEqual(["やめる", "作って開く"]);
    expect(await count(".orca-scratch-pop input[placeholder]")).toBe(0);
    const where = await browser.execute(() => {
      const p = document.querySelector(".orca-scratch-pop")!.getBoundingClientRect();
      const b = document.querySelector(".orca-plus")!.getBoundingClientRect();
      return { belowPlus: p.top >= b.bottom, inside: p.right <= innerWidth && p.left >= 0 };
    });
    expect(where).toEqual({ belowPlus: true, inside: true });
    expect(await callsOf("orca_scratchpad_create")).toHaveLength(0);
  });

  it("makes the file on Enter with the name typed in place of memo, and opens it in the editor", async () => {
    await openOrca();
    const create = await mock("orca_scratchpad_create", { relative: ".orca/scratchpad/notes.md", existed: false });
    const read = await mock("orca_file_read", fileText("a note\n"));
    await ask();
    await browser.keys("notes");
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", name: "notes.md", environment: null }]);
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: ".orca/scratchpad/notes.md", environment: null }]);
    await waitForText("a note\n");
    await expect(pop()).not.toExist();
    await expect(selectedTab()).toHaveText(expect.stringContaining("notes.md"));
    await expect($(CARDS)).not.toExist();
  });

  it("makes the file with the target the screen shows when the button 「作って開く」 is pressed", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    const create = await mock("orca_scratchpad_create", MADE);
    await mock("orca_file_read", fileText(""));
    await ask();
    await primary().click();
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app", name: "memo.md", environment: "Studio" }]);
    await expect(pop()).not.toExist();
    await expect($(CONTENT)).toBeDisplayed();
  });

  it("opens the file that is there already when the name is taken, with no error", async () => {
    await openOrca();
    const create = await mock("orca_scratchpad_create", { ...MADE, existed: true });
    const read = await mock("orca_file_read", fileText("old memo\n"));
    await ask();
    await browser.keys("Enter");
    await waitForCalls(create);
    expect(await waitForCalls(read)).toEqual([{ path: "/work/example-app", relative: ".orca/scratchpad/memo.md", environment: null }]);
    await waitForText("old memo\n");
    await expect(pop()).not.toExist();
    await expect($(CARDS)).not.toExist();
  });

  it("closes on Escape, on 「やめる」 and on a press outside, and makes nothing", async () => {
    await openOrca();
    const create = await mock("orca_scratchpad_create", MADE);
    await ask();
    await browser.keys("Escape");
    await expect(pop()).not.toExist();
    await ask();
    await $(".orca-scratch-actions .text-btn:not(.primary)").click();
    await expect(pop()).not.toExist();
    await ask();
    // WebDriver's element click sends no pointerdown, which is what closes a popup: the page's own press elsewhere.
    await browser.execute(
      (once) => {
        if (!window.__e2e_once__(once)) return;
        document.getElementById("orca-header")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 5, isPrimary: true }));
      },
      onceId(),
    );
    await expect(pop()).not.toExist();
    await browser.pause(200);
    expect(await callsOf(create)).toEqual([]);
    await expect($(CONTENT)).not.toExist();
  });

  it("does nothing for a blank name and keeps the popover open", async () => {
    await openOrca();
    const create = await mock("orca_scratchpad_create", MADE);
    await ask();
    await field().setValue("   ");
    await browser.keys("Enter");
    await primary().click();
    await browser.pause(300);
    expect(await callsOf(create)).toEqual([]);
    await expect(pop()).toBeDisplayed();
  });

  it("shows the message when the file cannot be made, and keeps the popover open with the text so that it can be pressed again", async () => {
    await openOrca();
    const create = await mock("orca_scratchpad_create", rejects("名前が正しくありません"));
    await mock("orca_file_read", fileText("x"));
    await ask();
    await field().setValue("a/b.md");
    await browser.keys("Enter");
    await waitForCalls(create);
    await expect($(CARD)).toHaveText("名前が正しくありません");
    await expect(pop()).toBeDisplayed();
    await expect(field()).toHaveValue("a/b.md");
    await expect(primary()).toBeEnabled();
    await expect($(CONTENT)).not.toExist();
    await mock("orca_scratchpad_create", { relative: ".orca/scratchpad/b.md", existed: false });
    await field().setValue("b.md");
    await browser.keys("Enter");
    await expect($(CONTENT)).toBeDisplayed();
    await expect(pop()).not.toExist();
  });

  it("asks which worktree when the project has several, then opens the popover for the one picked", async () => {
    await openOrca(orcaOverview(sample(), twoWorktrees()));
    const create = await mock("orca_scratchpad_create", MADE);
    await mock("orca_file_read", fileText(""));
    await plusIn("example-app", SCRATCHPAD, "/work/example-app-b");
    await expect(pop()).toBeDisplayed();
    await expect($(".orca-dest-pop")).not.toExist();
    expect(await callsOf(create)).toEqual([]);
    await browser.keys("Enter");
    expect(await waitForCalls(create)).toEqual([{ path: "/work/example-app-b", name: "memo.md", environment: null }]);
  });

  it("reads again the folders of the file pane that hold the new file when the pane shows that worktree", async () => {
    const entries = (...names: string[]): OrcaDir => ({ entries: names.map((name) => ({ name, path: name, isDirectory: true, ignored: false, icon: null })), total: names.length });
    await openOrca(orcaOverview(sample(), worktrees()), { orca_files_list: entries("src"), orca_files_ignored: [] });
    await pickProject("example-app");
    await filesToggle().click();
    await waitForCount("#orca-files-tree .orca-file", 1);
    const [list] = await mocks({ orca_files_list: entries(".orca", "src"), orca_scratchpad_create: MADE, orca_file_read: fileText("") });
    await ask();
    await browser.keys("Enter");
    expect(await waitForCalls(list)).toEqual([{ path: "/work/example-app", dir: "", ignored: false, environment: null }]);
    await waitForCount("#orca-files-tree .orca-file", 2);
  });
});

describe("orca: an operation goes to the place of its row", () => {
  const studioOnly = { target: "Studio", environments: ["Studio"] };
  const mixed = (extra: Parameters<typeof orcaOverview>[2] = {}) =>
    onThisMachine(
      orcaOverview(
        [orcaRow("example-app", "feat/a", "Studio task"), orcaRow("example-api", "main", "Mac task")],
        [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-api", "main")],
        { ...studioOnly, terminals: [orcaTerminal("example-app", "zsh"), orcaTerminal("example-api", "zsh")], ...extra },
      ),
      "example-api",
    );
  const shown = ".orca-term-box:not([hidden]) .xterm-helper-textarea";

  it("closes a terminal in the environment of its row, and with null when the row is this machine's", async () => {
    await openOrca(mixed());
    const close = await mock("orca_close", null);
    await selectProject("example-app");
    await tabOf("orca:term_example-app_zsh").$(".orca-tab-close").click();
    await selectProject("example-api");
    await tabOf("orca:term_example-api_zsh").$(".orca-tab-close").click();
    expect(await waitForCalls(close, 2)).toEqual([
      { handle: "term_example-app_zsh", environment: "Studio" },
      { handle: "term_example-api_zsh", environment: null },
    ]);
  });

  it("starts Claude and a terminal in the environment of the worktree's row, and with null when it is this machine's", async () => {
    await openOrca(mixed());
    const start = await mock("orca_start", noPane);
    const create = await mock("orca_terminal_create", noPane);
    const startIn = async (repo: string, label: string, command: string, calls: number) => {
      await plus(repo, label);
      await waitForCalls(command, calls);
      await expect($(".orca-plus")).toBeEnabled();
    };
    await startIn("example-app", CLAUDE, start, 1);
    await startIn("example-api", TERMINAL, create, 1);
    await startIn("example-api", CLAUDE, start, 2);
    await startIn("example-app", TERMINAL, create, 2);
    expect(await waitForCalls(start, 2)).toEqual([
      { path: "/work/example-app", environment: "Studio" },
      { path: "/work/example-api", environment: null },
    ]);
    expect(await waitForCalls(create, 2)).toEqual([
      { path: "/work/example-api", environment: null },
      { path: "/work/example-app", environment: "Studio" },
    ]);
  });

  it("asks for the layout of each project under the place of its row", async () => {
    await openOrca(mixed());
    await selectProject("example-app");
    await selectProject("example-api");
    await waitForCalls("orca_panes", 2);
    const calls = (await callsOf("orca_panes")) as { project: string; environment: string | null }[];
    expect([...new Set(calls.map((c) => `${c.project} ${c.environment}`))].sort()).toEqual(["proj_example-api null", "proj_example-app Studio"]);
  });

  it("reads the files of a worktree in the environment of its row, and with null when it is this machine's", async () => {
    await openOrca(mixed(), { orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [] });
    await pickProject("example-app");
    await filesToggle().click();
    await pickProject("example-api");
    await waitForCalls("orca_files_list", 2);
    const calls = (await callsOf("orca_files_list")) as { path: string; environment: string | null }[];
    expect(calls.map((c) => [c.path, c.environment])).toEqual([
      ["/work/example-app", "Studio"],
      ["/work/example-api", null],
    ]);
  });

  describe("on a terminal mirrored", () => {
    const mirrored = () => mixed({ environments: [] });
    const type = async (repo: string) => {
      await selectProject(repo);
      await tabOf(`orca:term_${repo}_zsh`).$(".orca-tab-btn").click();
      await $(".orca-term .orca-term-box:not([hidden]) .xterm-screen").click();
      // Not a letter from p to {, whose key code xterm.js reads as a function key (the driver gives "x" the code 120, which it sends as F9).
      await browser.keys(["c"]);
    };

    it("reads the screen and types the keys through the environment of its row", async () => {
      await openOrca(mirrored(), { orca_terminal_read: ["$"] });
      const input = await mock("orca_terminal_input", null);
      await type("example-app");
      await type("example-api");
      expect(await waitForCalls(input, 2)).toEqual([
        { handle: "term_example-app_zsh", text: "c", environment: "Studio" },
        { handle: "term_example-api_zsh", text: "c" },
      ]);
      const reads = (await callsOf("orca_terminal_read")) as { handle: string; environment?: string }[];
      expect(reads.filter((r) => r.handle === "term_example-app_zsh").every((r) => r.environment === "Studio")).toBe(true);
      expect(reads.filter((r) => r.handle === "term_example-api_zsh").every((r) => !("environment" in r))).toBe(true);
    });
  });

  it("puts a pasted image in the worktree of the row's environment, and with null when it is this machine's", async () => {
    await openOrca(mixed(), { orca_terminal_read: ["$"] });
    await waitForCalls("orca_stream_open");
    const [attach] = await mocks({
      orca_attach_file: { text: "/work/example/.orca/drops/shot.png ", bracketed: true },
      orca_stream_input: null,
      orca_terminal_input: null,
    });
    await selectProject("example-app");
    await waitForCalls("orca_stream_terminal");
    expect(await fire("paste", shown, [image()])).toBe(true);
    await selectProject("example-api");
    await waitForCalls("orca_terminal_read");
    expect(await fire("paste", shown, [image()])).toBe(true);
    expect(await waitForCalls(attach, 2)).toEqual([
      { path: "/work/example-app", name: "shot.png", data: PNG, environment: "Studio" },
      { path: "/work/example-api", name: "shot.png", data: PNG, environment: null },
    ]);
  });
});

describe("orca: this machine and a saved environment in one list (A-33)", () => {
  const studioOnly = { target: "Studio", environments: ["Studio"] };
  const studioRows = () => [finished("studio-1"), finished("studio-2")];
  const studioTrees = () => [orcaWorktree("studio-1", "main"), orcaWorktree("studio-2", "main")];
  const macRows = () => [finished("mac-1"), finished("mac-2")];
  const macTrees = () => [orcaWorktree("mac-1", "main"), orcaWorktree("mac-2", "main")];
  const activity = <T extends { name: string; atMs: number }>(projects: T[], at: Record<string, number>): T[] => projects.map((p) => ({ ...p, atMs: at[p.name] ?? p.atMs }));
  const ACTIVITY = { "studio-1": 4000, "mac-1": 3000, "studio-2": 2000, "mac-2": 1000 };
  const mac = (rows = macRows(), trees = macTrees()) => {
    const local = beside(rows, trees);
    return { ...local, projects: activity(local.projects, ACTIVITY) };
  };
  const mixed = (extra: Parameters<typeof orcaOverview>[2] = {}) => {
    const read = orcaOverview(studioRows(), studioTrees(), { ...studioOnly, local: mac(), ...extra });
    return { ...read, projects: activity(read.projects, ACTIVITY) };
  };
  const pickerChips = async () => {
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("-");
    const rows = await browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".project-picker .orca-project")].map((row) => [row.querySelector(".orca-project-name")!.textContent, row.querySelector(".orca-env")?.textContent ?? null]),
    );
    await browser.keys("\u{E00C}");
    await expect($(".project-picker")).not.toExist();
    return rows;
  };
  const activeProjects = () => textsOf("#orca-feed .orca-active-project");
  const failedRead = (message: string) => orcaOverview([], [], { state: "failed", message, known: false });

  it("draws the projects of both in one list, newest first, with the name of Studio on the rows of Studio and none on this machine's", async () => {
    await openOrca(mixed());
    await waitForCount("#orca-feed .orca-active", 4);
    expect(await pickerChips()).toEqual([
      ["studio-1", "Studio"],
      ["mac-1", null],
      ["studio-2", "Studio"],
      ["mac-2", null],
    ]);
  });

  it("puts the chip at the right end of the project row, after the name, and draws no number of sessions on any row", async () => {
    await openOrca(mixed());
    await waitForCount("#orca-feed .orca-active", 4);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("studio");
    const box = await browser.execute(() => {
      const row = document.querySelector<HTMLElement>('.project-picker .orca-project[data-key="proj_studio-1"]') ?? [...document.querySelectorAll<HTMLElement>(".project-picker .orca-project")].find((r) => r.querySelector(".orca-env"))!;
      const r = (e: Element) => e.getBoundingClientRect();
      const chip = row.querySelector(".orca-env")!;
      return { chipLeft: r(chip).left, chipRight: r(chip).right, nameRight: r(row.querySelector(".orca-project-name")!).right, rowRight: r(row).right, padding: parseFloat(getComputedStyle(row).paddingRight) };
    });
    expect(box.chipLeft).toBeGreaterThanOrEqual(box.nameRight);
    expect(box.chipRight).toBeLessThanOrEqual(box.rowRight);
    expect(box.rowRight - box.padding - box.chipRight).toBeLessThan(2);
    expect(await count(".project-picker .orca-n")).toBe(0);
  });

  it("draws the chip of the saved environment on a project picked, on the right of the picker", async () => {
    await openOrca(mixed());
    await waitForCount("#orca-feed .orca-active", 4);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue("-1");
    await $('.project-picker .orca-project[data-key="proj_studio-1"]').click();
    await $('.project-picker .orca-project[data-key="proj_mac-1"]').click();
    expect(await textsOf(".project-picker .picker-chosen-row .picker-chosen-name")).toEqual(["studio-1", "mac-1"]);
    expect(await textsOf(".project-picker .picker-chosen-row .orca-env")).toEqual(["Studio"]);
  });

  it("puts no chip on the active rows of Studio or of this machine, and on no tab", async () => {
    await openOrca(mixed());
    await waitForCount("#orca-feed .orca-active", 4);
    expect(await count("#orca-feed .orca-env")).toBe(0);
    await selectProject("studio-1");
    expect(await count(".orca-tabs .orca-env")).toBe(0);
  });

  it("shows no chip when this machine is the target", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    await waitForCount("#orca-feed .orca-active", 3);
    expect((await pickerChips()).every(([, chip]) => chip === null)).toBe(true);
  });

  it("counts only the sessions of the target: a session of this machine that waits does not reach the button", async () => {
    await openOrca(mixed({ local: beside([orcaRow("mac-1", "main", "Mac task", { group: "waiting" })], [orcaWorktree("mac-1", "main")]) }));
    await waitForCount("#orca-feed .orca-active", 3);
    await expectCount(0);
    await sendStream(streamList([finished("studio-1"), orcaRow("studio-2", "main", "Studio task", { group: "waiting" })], studioTrees()));
    await expectCount(1);
  });

  it("marks the icon for a session of this machine that works, and counts it nowhere else (#1266)", async () => {
    await openOrca(mixed({ local: beside([working("mac-1"), orcaRow("mac-2", "main", "Mac task", { group: "waiting" })], macTrees()) }));
    await waitForCount("#orca-feed .orca-active", 4);
    expect(await marked()).toBe(true);
    await expectCount(0);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 1 件）");
    await sendStream(streamList([working("studio-1"), finished("studio-2")], studioTrees()));
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 2 件）");
    await sendStream(streamList([finished("studio-1"), finished("studio-2")], studioTrees()));
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件、作業中 1 件）");
    await expectCount(1);
    expect(await marked()).toBe(true);
  });

  it("starts Claude in a project of this machine and follows the session when the read of this machine holds it", async () => {
    await openOrca(mixed(), timers({ orcaClock: 60_000 }));
    await waitForCalls("orca_stream_open");
    const start = await mock("orca_start", reply);
    const destination = await mock("orca_destination", orcaOverview([...macRows(), orcaRow("mac-1", "main", "New session", { paneKey: "tab_new:leaf_1", handle: "term_new" })], macTrees(), { known: false }));
    await plus("mac-1", CLAUDE);
    expect(await waitForCalls(start)).toEqual([{ path: "/work/mac-1", environment: null }]);
    expect(await waitForCalls(destination)).toEqual([{ environment: null, force: false }]);
    await expect(selectedTab()).toHaveAttribute("title", expect.stringContaining("New session"));
    await expect($(".toast")).not.toBeDisplayed();
  });

  describe("while the target is streamed", () => {
    it("reads this machine's list every period, and not the target's, and shows what it finds", async () => {
      await openOrca(mixed(), timers({ orcaClock: 1000 }));
      await waitForCalls("orca_stream_open");
      await waitForCount("#orca-feed .orca-active", 4);
      const overview = await mock("orca_overview", mixed());
      const destination = await mock("orca_destination", orcaOverview([...macRows(), finished("mac-3")], [...macTrees(), orcaWorktree("mac-3", "main")], { known: false }));
      await waitForCalls(destination);
      await waitForCount("#orca-feed .orca-active", 5);
      expect(((await callsOf(destination)) as { environment: string | null; force: boolean }[])[0]).toEqual({ environment: null, force: false });
      expect(await callsOf(overview)).toEqual([]);
      expect((await pickerChips()).filter(([, chip]) => chip === null).map(([name]) => name).sort()).toEqual(["mac-1", "mac-2", "mac-3"]);
    });

    it("keeps this machine's projects and says its failure in a line that names it, and the target's too", async () => {
      await openOrca(mixed(), timers({ orcaClock: 1000 }));
      await waitForCalls("orca_stream_open");
      await waitForCount("#orca-feed .orca-active", 4);
      const destination = await mock("orca_destination", failedRead("Orca is busy"));
      await waitForCalls(destination);
      await browser.pause(300);
      expect((await activeProjects()).sort()).toEqual(["mac-1", "mac-2", "studio-1", "studio-2"]);
      expect(await textsOf(CARD)).toEqual(["このマシン を読み込めませんでした: Orca is busy"]);
      expect(await count(CARDS)).toBe(1);
      await sendStream(streamList([finished("studio-1")], [orcaWorktree("studio-1", "main")]));
      await waitForCount("#orca-feed .orca-active", 3);
      expect((await activeProjects()).sort()).toEqual(["mac-1", "mac-2", "studio-1"]);
    });

    it("keeps Studio's projects beside this machine's when the connection is lost, and says it in the notice", async () => {
      await openOrca(mixed());
      await waitForCalls("orca_stream_open");
      await sendStream({ kind: "status", live: false, message: "Studio is unreachable" });
      await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Studio is unreachable");
      expect(await count("#orca-feed .orca-active")).toBe(4);
      expect((await pickerChips()).filter(([, chip]) => chip === "Studio")).toHaveLength(2);
    });

    it("opens an uncached project of Studio after the stream connection is lost (#1798)", async () => {
      await openOrca(mixed());
      await waitForCalls("orca_stream_open");
      await sendStream({ kind: "status", live: false, message: "Studio is unreachable" });
      await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Studio is unreachable");
      await selectProject("studio-2");
      const [call] = await waitForCalls("orca_panes");
      expect(call).toMatchObject({ environment: "Studio", project: "proj_studio-2" });
      await waitForCount("#orca-panes .orca-tab", 1);
    });
  });

  it("shows this machine's projects alone when the first read of Studio fails, with the failure said as before", async () => {
    await openOrca(orcaOverview([], [], { state: "failed", message: "Studio is unreachable", ...studioOnly, local: mac() }));
    await waitForCount("#orca-feed .orca-active", 2);
    expect(await pickerChips()).toEqual([
      ["mac-1", null],
      ["mac-2", null],
    ]);
    await expect($(CARD)).toHaveText("Studio を読み込めませんでした: Studio is unreachable");
  });

  it("opens a project of this machine when the first read of Studio failed (#1798)", async () => {
    await openOrca(orcaOverview([], [], { state: "failed", message: "Studio is unreachable", ...studioOnly, local: mac() }), { orca_terminal_read: ["$"] });
    await waitForCount("#orca-feed .orca-active", 2);
    await selectProject("mac-1");
    const [call] = await waitForCalls("orca_panes");
    expect(call).toMatchObject({ environment: null, project: "proj_mac-1" });
    await waitForCount("#orca-panes .orca-tab", 1);
  });

  it("keeps the window of this machine's tab while the first read of this machine failed and Studio's was read well (#1895)", async () => {
    const macShell = popoutTab("orca:term_mac-1_zsh", "term_mac-1_zsh", "zsh", {
      project: "proj_mac-1",
      files: null,
      content: { kind: "terminal", handle: "term_mac-1_zsh", path: "/work/mac-1", stream: false, ended: false },
    });
    await openOrca(mixed({ local: { ...beside([], []), state: "failed", message: "Orca is busy" } }), { orca_popout_main: [macShell] });
    await waitForCount("#orca-feed .orca-active", 2);
    await waitForCalls("orca_stream_open");
    await browser.pause(300);
    expect(await callsOf("orca_popout_end")).toEqual([]);
  });

  it("shows Studio's projects alone when the first read of this machine fails", async () => {
    await openOrca(mixed({ local: { ...beside([], []), state: "failed", message: "Orca is busy" } }));
    await waitForCount("#orca-feed .orca-active", 2);
    expect(await pickerChips()).toEqual([
      ["studio-1", "Studio"],
      ["studio-2", "Studio"],
    ]);
    expect(await textsOf(CARD)).toEqual(["このマシン を読み込めませんでした: Orca is busy"]);
  });

  it("says both reads on two cards, the newest on top, and keeps the rows that were read", async () => {
    await openOrca(mixed({ local: { ...beside([], []), state: "failed", message: "Orca is busy" } }));
    await waitForCalls("orca_stream_open");
    await sendStream({ kind: "status", live: false, message: "Studio is unreachable" });
    await waitForCount(CARDS, 2);
    expect(await textsOf(CARD)).toEqual(["Studio を読み込めませんでした: Studio is unreachable", "このマシン を読み込めませんでした: Orca is busy"]);
    expect(await count(`${CARDS}.warn-card`)).toBe(0);
    await sendStream({ kind: "status", live: false, message: "Studio is gone" });
    await browser.waitUntil(async () => (await textsOf(CARD))[0] === "Studio を読み込めませんでした: Studio is gone", { timeoutMsg: "the card never changed its text" });
    expect(await count(CARDS)).toBe(2);
    expect(await count("#orca-feed .orca-active")).toBe(2);
  });

  it("takes the card of a place off when it is read well again, and leaves the other's", async () => {
    await openOrca(mixed({ local: { ...beside([], []), state: "failed", message: "Orca is busy" } }), timers({ orcaClock: 1000 }));
    await waitForCalls("orca_stream_open");
    await mock("orca_destination", failedRead("Orca is busy"));
    await sendStream({ kind: "status", live: false, message: "Studio is unreachable" });
    await waitForCount(CARDS, 2);
    await mock("orca_destination", orcaOverview(macRows(), macTrees(), { known: false }));
    await waitForCount(CARDS, 1);
    expect(await textsOf(CARD)).toEqual(["Studio を読み込めませんでした: Studio is unreachable"]);
    await waitForCount("#orca-feed .orca-active", 4);
    await sendStream(streamList(studioRows(), studioTrees()));
    await waitForCount(CARDS, 0);
  });

  describe("while this machine is paired too", () => {
    const pairing = { orca_pairing_status: { paired: true } };
    const channelCalls = (command: string) =>
      browser.execute((c) => ((window as unknown as { __e2e_calls__: Record<string, { environment: string | null; channel?: unknown }[]> }).__e2e_calls__[c] ?? []).map((call) => ({ ...call, channel: !!call.channel })), command);
    async function streamOf(environment: string | null) {
      await waitForCalls("orca_stream_open", 2);
      return (await channelCalls("orca_stream_open")).findIndex((call) => call.environment === environment);
    }
    async function openBoth(fixtures: Record<string, unknown> = {}) {
      await openOrca(mixed(), { ...pairing, ...fixtures });
      await sendStream(streamList(studioRows(), studioTrees()), await streamOf("Studio"));
      await sendStream(streamList(macRows(), macTrees(), [], null), await streamOf(null));
      await waitForCount("#orca-feed .orca-active", 4);
    }
    const lost = async () => (await logged()).filter((l) => l.level === "error" && l.source === "orca" && l.message.startsWith("このマシンの Orca のストリームが落ちました")).map((l) => l.message);

    it("opens the stream of Studio and the stream of this machine, side by side", async () => {
      await openOrca(mixed(), pairing);
      await waitForCalls("orca_stream_open", 2);
      expect(await channelCalls("orca_stream_open")).toEqual(expect.arrayContaining([{ environment: "Studio", channel: true }, { environment: null, channel: true }]));
      expect(await callsOf("orca_stream_open")).toHaveLength(2);
    });

    it("draws each list from the stream of its place, and reads this machine's by the clock no more", async () => {
      await openOrca(mixed(), { ...pairing, ...timers({ orcaClock: 250 }) });
      await sendStream(streamList(studioRows(), studioTrees()), await streamOf("Studio"));
      await sendStream(streamList([...macRows(), finished("mac-3")], [...macTrees(), orcaWorktree("mac-3", "main")], [], null), await streamOf(null));
      await waitForCount("#orca-feed .orca-active", 5);
      expect((await pickerChips()).filter(([, chip]) => chip === null).map(([name]) => name).sort()).toEqual(["mac-1", "mac-2", "mac-3"]);
      const destination = await mock("orca_destination", orcaOverview(macRows(), macTrees(), { known: false }));
      const overview = await mock("orca_overview", mixed());
      await browser.pause(300);
      expect(await callsOf(destination)).toEqual([]);
      expect(await callsOf(overview)).toEqual([]);
    });

    it("streams the terminal of a tab of this machine from its stream and that of a tab of Studio from Studio's, with the keys and the size to the same one", async () => {
      await openBoth();
      await selectProject("mac-1");
      expect(await waitForCalls("orca_stream_terminal")).toMatchObject([{ environment: null, handle: "term_mac-1" }]);
      await selectProject("studio-1");
      expect(await waitForCalls("orca_stream_terminal", 2)).toMatchObject([{ environment: null }, { environment: "Studio", handle: "term_studio-1" }]);
      expect(await callsOf("orca_terminal_read")).toEqual([]);
      const input = await mock("orca_stream_input", null);
      await $(`#orca-feed .orca-active[data-session="${claudeTab("mac-1")}"]`).click();
      expect((await waitForCalls("orca_stream_terminal", 3))[2]).toMatchObject({ environment: null, handle: "term_mac-1" });
      await focusWindow();
      const termScreen = $(".orca-term .orca-term-box:not([hidden]) .xterm-screen");
      await termScreen.waitForDisplayed();
      await termScreen.click();
      await browser.keys(["1"]);
      expect(await waitForCalls(input)).toEqual([{ environment: null, handle: "term_mac-1", text: "1", viewport: PANE }]);
      const viewport = await mock("orca_stream_viewport", null);
      await dragDivider(0.15);
      const sent = await waitForCalls(viewport);
      expect(sent.every((c) => (c as { environment: string | null; handle: string }).environment === null && (c as { handle: string }).handle === "term_mac-1")).toBe(true);
    });

    it("says the loss of this machine's stream in the log, reads its list by the clock and mirrors its terminals, leaves Studio's stream, and streams again with the next list", async () => {
      await openBoth(timers({ orcaClock: 1000 }));
      await selectProject("mac-1");
      await waitForCalls("orca_stream_terminal");
      const [destination, read, overview] = await mocks({
        orca_destination: orcaOverview([...macRows(), finished("mac-3")], [...macTrees(), orcaWorktree("mac-3", "main")], { known: false }),
        orca_terminal_read: ["$ pwd", "/work/mac-1"],
        orca_overview: mixed(),
      });
      await sendStream({ kind: "status", live: false, message: "接続先につながっていません" }, await streamOf(null));
      await waitForCalls(destination);
      await waitForCount("#orca-feed .orca-active", 5);
      expect(await waitForCalls(read)).toMatchObject([{ handle: "term_mac-1" }]);
      expect(await lost()).toEqual(["このマシンの Orca のストリームが落ちました: 接続先につながっていません"]);
      await expect($(CARDS)).not.toExist();
      expect(await callsOf(overview)).toEqual([]);
      expect(await callsOf("orca_stream_close")).toEqual([]);
      await sendStream(streamList(macRows(), macTrees(), [], null), await streamOf(null));
      await waitForCalls("orca_stream_terminal", 2);
      expect(await callsOf("orca_stream_open")).toHaveLength(2);
    });

    it("does not say the loss of the stream of this machine twice for one drop", async () => {
      await openBoth();
      const here = await streamOf(null);
      await sendStream({ kind: "status", live: false, message: "a" }, here);
      await sendStream({ kind: "status", live: false, message: "b" }, here);
      await browser.waitUntil(async () => (await lost()).length > 0, { timeoutMsg: "the loss was never logged" });
      await browser.pause(300);
      expect(await lost()).toEqual(["このマシンの Orca のストリームが落ちました: a"]);
    });

    it("ends only the stream of this machine when the pairing is revoked, mirrors its terminals again and leaves Studio's stream", async () => {
      await openBoth();
      await selectProject("mac-1");
      await waitForCalls("orca_stream_terminal");
      await $("#nav-settings").click();
      await $("#settings-tab-orca").click();
      await mock("orca_pairing_revoke", { paired: false });
      await mock("orca_pairing_status", { paired: false });
      await $('#orca-pairing-items [aria-label="ペアリングを取り消す"]').click();
      expect(await waitForCalls("orca_stream_close")).toEqual([{ environment: null }]);
      const read = await mock("orca_terminal_read", ["$ ls"]);
      await $("#nav-orca").click();
      expect(await waitForCalls(read)).toMatchObject([{ handle: "term_mac-1" }]);
      await selectProject("studio-1");
      expect(await waitForCalls("orca_stream_terminal", 2)).toMatchObject([{ environment: null }, { environment: "Studio", handle: "term_studio-1" }]);
      expect(await callsOf("orca_stream_close")).toHaveLength(1);
    });
  });

  it("drops this machine's projects when a read names it as the target", async () => {
    await openOrca(mixed({ environments: ["Studio", "Lab"] }));
    await waitForCount("#orca-feed .orca-active", 4);
    await mock("orca_overview", orcaOverview(macRows(), macTrees(), { environments: ["Studio", "Lab"] }));
    await showAgain();
    await waitForCount("#orca-feed .orca-active", 2);
    expect((await pickerChips()).every(([, chip]) => chip === null)).toBe(true);
  });
});

describe("orca: the label of a project (A-56)", () => {
  const labelOf = (repo: string, environment: string | null = null) => ({ environment, project: `proj_${repo}`, text: "本番", color: "orange" });
  const idleOverview = () => orcaOverview([], [orcaWorktree("example-app", "feat/a"), orcaWorktree("example-api", "main"), orcaWorktree("example-web", "dev"), orcaWorktree("example-lib", "feature/x")]);
  const openPicker = async (overview = idleOverview(), fixtures: Record<string, unknown> = {}, expected = 4, query = "example") => {
    await openOrca(overview, fixtures);
    await $("#orca-ptabbar .orca-pplus").click();
    await expect($(".project-picker")).toBeDisplayed();
    await $(".project-picker input").setValue(query);
    await waitForCount(".project-picker .orca-project", expected);
  };
  const editButton = (repo: string) => $(`.project-picker .orca-label-edit[data-label-project="proj_${repo}"]`);
  const POP = ".project-label-pop";
  const marks = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>(".project-picker .orca-project")].map((row) => [
        row.querySelector(".orca-project-name")!.textContent,
        row.querySelector<HTMLElement>(".project-label")?.textContent ?? null,
        row.querySelector<HTMLElement>(".project-label")?.dataset.color ?? null,
        [...row.querySelector(".orca-project-main")!.children].map((c) => c.className.split(" ")[0]),
      ]),
    );
  // Opens the popup of a project. The E2E app has no pointer, so the button that the pointer shows is pressed in the page.
  const openEdit = async (repo: string) => {
    await browser.execute((key) => document.querySelector<HTMLElement>(`.project-picker .orca-label-edit[data-label-project="${key}"]`)!.click(), `proj_${repo}`);
    await expect($(POP)).toBeDisplayed();
  };
  const lines = () => browser.execute(() => [...document.querySelectorAll<HTMLElement>(".project-picker .orca-project-name")].map((n) => n.textContent));

  it("draws the label after the name, a sibling of it, in its color, and nothing on a project with none", async () => {
    await openPicker(idleOverview(), { project_labels: [labelOf("example-app")] });
    const drawn = await marks();
    const app = drawn.find((m) => m[0] === "example-app")!;
    expect(app).toEqual(["example-app", "本番", "orange", ["picker-check", "orca-project-name", "project-label"]]);
    expect(drawn.filter((m) => m[1] !== null)).toHaveLength(1);
    expect(await lines()).toContain("example-app");
  });

  it("draws the label before the chip of the environment, and the chip is unchanged", async () => {
    await openPicker(orcaOverview([], [orcaWorktree("studio-1", "main")], { target: "Studio", environments: ["Studio"], local: beside([], []) }), { project_labels: [labelOf("studio-1", "Studio")] }, 1, "studio");
    expect(await marks()).toEqual([["studio-1", "本番", "orange", ["picker-check", "orca-project-name", "project-label", "orca-env"]]]);
    await expect($(".project-picker .orca-env")).toHaveText("Studio");
  });

  it("draws no label of another place or of another project key", async () => {
    await openPicker(idleOverview(), { project_labels: [labelOf("example-app", "Studio"), labelOf("other")] });
    expect((await marks()).filter((m) => m[1] !== null)).toEqual([]);
  });

  it("writes a failed read to the log and draws no label", async () => {
    await openPicker(idleOverview(), { project_labels: rejects("project-labels.json を読めません") });
    expect((await marks()).filter((m) => m[1] !== null)).toEqual([]);
    expect(await logged()).toContainEqual({ level: "error", source: "orca", message: "project-labels.json を読めません" });
  });

  it("keeps the button out of the row's button, hidden until the pointer is on the row, and a press on it selects nothing", async () => {
    await openPicker();
    expect(await count(".project-picker .orca-project .orca-label-edit")).toBe(0);
    expect(await browser.execute(() => getComputedStyle(document.querySelector(".project-picker .orca-label-edit")!).visibility)).toBe("hidden");
    const shown = await browser.execute(() => {
      const found: string[] = [];
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && rule.selectorText.includes(".orca-label-edit") && rule.style.visibility === "visible") found.push(rule.selectorText);
      return found.join(" | ");
    });
    for (const part of [".orca-project:is(:hover, :focus-visible) + .orca-label-edit", ".orca-label-edit:is(:hover, :focus-visible)", '.orca-label-edit[aria-expanded="true"]']) expect(shown).toContain(part);
    const roomed = await browser.execute(() => {
      const found: string[] = [];
      for (const sheet of document.styleSheets)
        for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && rule.selectorText.includes(".orca-label-edit") && rule.style.paddingRight === "34px") found.push(rule.selectorText);
      return found.join(" | ");
    });
    for (const part of [":hover", ":focus-visible", 'aria-expanded="true"']) expect(roomed).toContain(part);
    await expect(editButton("example-app")).toHaveAttribute("aria-label", "ラベルを編集");
    await openEdit("example-app");
    await expect($('.project-picker .orca-project[data-key="proj_example-app"]')).toHaveAttribute("aria-checked", "false");
  });

  it("keeps the chip at the right end of the row while the button is hidden, and clear of the button while it is shown", async () => {
    await openPicker(orcaOverview([], [orcaWorktree("studio-1", "main")], { target: "Studio", environments: ["Studio"], local: beside([], []) }), {}, 1, "studio");
    const box = () =>
      browser.execute(() => {
        const r = (e: Element) => e.getBoundingClientRect();
        return { rowRight: r(document.querySelector(".project-picker .orca-project")!).right, chipRight: r(document.querySelector(".project-picker .orca-env")!).right, buttonLeft: r(document.querySelector(".project-picker .orca-label-edit")!).left };
      });
    const hidden = await box();
    expect(hidden.rowRight - hidden.chipRight).toBeLessThan(16);
    expect(hidden.chipRight).toBeGreaterThan(hidden.buttonLeft);
    await openEdit("studio-1");
    const shown = await box();
    expect(shown.chipRight).toBeLessThanOrEqual(shown.buttonLeft);
  });

  it("cuts the name and then the label when the list is narrow, so that the label, the chip and the button lie on none of one another and leave no row", async () => {
    const place = "Studio-production-pc";
    const long = { ...labelOf("studio-1", place), text: "あいうえおかきくけこさしすせそたちつてと" };
    await openPicker(orcaOverview([], [orcaWorktree("studio-1", "main")], { target: place, environments: [place], local: beside([], []) }), { project_labels: [long] }, 1, "studio");
    await browser.execute(() => (document.querySelector<HTMLElement>(".project-picker")!.style.width = "520px"));
    const box = () =>
      browser.execute(() => {
        const r = (s: string) => document.querySelector(`.project-picker ${s}`)!.getBoundingClientRect();
        return { rowRight: r(".orca-project").right, nameRight: r(".orca-project-name").right, labelLeft: r(".project-label").left, labelRight: r(".project-label").right, chipLeft: r(".orca-env").left, chipRight: r(".orca-env").right, buttonLeft: r(".orca-label-edit").left };
      });
    const hidden = await box();
    expect(hidden.nameRight).toBeLessThanOrEqual(hidden.labelLeft);
    expect(hidden.labelRight).toBeLessThanOrEqual(hidden.chipLeft);
    expect(hidden.chipRight).toBeLessThanOrEqual(hidden.rowRight);
    await openEdit("studio-1");
    const shown = await box();
    expect(shown.labelRight).toBeLessThanOrEqual(shown.chipLeft);
    expect(shown.chipRight).toBeLessThanOrEqual(shown.buttonLeft);
  });

  it("saves the text and the color with the project's place and key, draws the label and closes the popup", async () => {
    await openPicker();
    const set = await mock("project_label_set", [labelOf("example-app")]);
    await openEdit("example-app");
    await expect($(`${POP} input`)).toHaveValue("");
    await $(`${POP} input`).setValue("本番");
    await $(`${POP} .project-label-swatch[data-color="orange"]`).click();
    await $(`${POP} .text-btn.primary`).click();
    expect(await waitForCalls(set)).toEqual([{ environment: null, project: "proj_example-app", text: "本番", color: "orange" }]);
    await waitForCount(POP, 0);
    await expect($(".project-picker")).toBeDisplayed();
    expect((await marks()).find((m) => m[0] === "example-app")).toEqual(["example-app", "本番", "orange", ["picker-check", "orca-project-name", "project-label"]]);
  });

  it("saves with Enter, and keeps the chosen color pressed", async () => {
    await openPicker();
    const set = await mock("project_label_set", [{ ...labelOf("example-api"), color: "blue" }]);
    await openEdit("example-api");
    await $(`${POP} .project-label-swatch[data-color="blue"]`).click();
    await expect($(`${POP} .project-label-swatch[data-color="blue"]`)).toHaveAttribute("aria-pressed", "true");
    await expect($(`${POP} .project-label-swatch[data-color="green"]`)).toHaveAttribute("aria-pressed", "false");
    await $(`${POP} input`).setValue("検証用");
    await browser.keys("Enter");
    expect(await waitForCalls(set)).toEqual([{ environment: null, project: "proj_example-api", text: "検証用", color: "blue" }]);
    await waitForCount(POP, 0);
  });

  it("opens with the label's own text and color, and takes it away with the clear button", async () => {
    await openPicker(idleOverview(), { project_labels: [labelOf("example-app")] });
    const set = await mock("project_label_set", []);
    await openEdit("example-app");
    await expect($(`${POP} input`)).toHaveValue("本番");
    await expect($(`${POP} .project-label-swatch[data-color="orange"]`)).toHaveAttribute("aria-pressed", "true");
    await $(`${POP} .text-btn.danger`).click();
    expect(await waitForCalls(set)).toEqual([{ environment: null, project: "proj_example-app", text: "", color: "orange" }]);
    await waitForCount(POP, 0);
    expect((await marks()).filter((m) => m[1] !== null)).toEqual([]);
  });

  it("offers no clear button for a project with no label", async () => {
    await openPicker();
    await openEdit("example-app");
    await expect($(`${POP} .text-btn.danger`)).toBeDisabled();
  });

  it("shows a failed save as a card, and keeps the popup and what was typed", async () => {
    await openPicker();
    const set = await mock("project_label_set", rejects("ラベルが正しくありません"));
    await openEdit("example-app");
    await $(`${POP} input`).setValue("あいう");
    await $(`${POP} .text-btn.primary`).click();
    await waitForCalls(set);
    await waitForCard("ラベルが正しくありません");
    await expect($(POP)).toBeDisplayed();
    await expect($(`${POP} input`)).toHaveValue("あいう");
    await expect($(`${POP} .text-btn.primary`)).toBeEnabled();
    expect((await marks()).filter((m) => m[1] !== null)).toEqual([]);
  });

  it("closes only the label popup on Escape, keeps the picker open, and closes on a press elsewhere without writing", async () => {
    await openPicker();
    const set = await mock("project_label_set", []);
    await openEdit("example-app");
    await browser.keys("Escape");
    await waitForCount(POP, 0);
    await expect($(".project-picker")).toBeDisplayed();
    await openEdit("example-app");
    // WebDriver's element click sends no pointerdown, which is what closes a popup: the page's own press elsewhere.
    await browser.execute(() => document.querySelector(".project-picker .picker-chosen-head")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })));
    await waitForCount(POP, 0);
    await expect($(".project-picker")).toBeDisplayed();
    expect(await callsOf(set)).toEqual([]);
  });

  it("closes when another screen is shown by a click that sends no press, and writes nothing", async () => {
    await openPicker();
    const set = await mock("project_label_set", []);
    await openEdit("example-app");
    // The sidebar's button is activated by the page itself, as Enter on it does: no pointerdown reaches the page (WebDriver's keys do not activate a focused button in this WebView).
    await browser.execute((once) => window.__e2e_once__(once) && document.getElementById("nav-todo")!.click(), onceId());
    await expect($("#todo")).toBeDisplayed();
    await waitForCount(POP, 0);
    expect(await callsOf(set)).toEqual([]);
  });

  describe("under a list that is drawn again", () => {
    const studioOnly = { target: "Studio", environments: ["Studio"], local: beside([], []) };
    const trees = () => [orcaWorktree("studio-1", "main"), orcaWorktree("studio-2", "main")];

    it("keeps the popup and what was typed under the project's new button, and closes it when its row is gone", async () => {
      await openPicker(orcaOverview([], trees(), studioOnly), {}, 2, "studio");
      await openEdit("studio-1");
      await $(`${POP} input`).setValue("途中");
      await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>(".project-picker input")!;
        input.value = "studio-1";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCount(".project-picker .orca-project", 1);
      await expect(editButton("studio-1")).toHaveAttribute("aria-expanded", "true");
      await expect($(POP)).toBeDisplayed();
      await expect($(`${POP} input`)).toHaveValue("途中");
      await expect($(`${POP} input`)).toBeFocused();
      await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>(".project-picker input")!;
        input.value = "studio-2";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await waitForCount(".project-picker .orca-project", 1);
      await waitForCount(POP, 0);
    });

    it("puts the focus on a project's new edit button when the list is drawn again", async () => {
      await openPicker(orcaOverview([], trees(), studioOnly), {}, 2, "studio");
      // The E2E app has no window focus, so :focus-visible does not apply and the button would be hidden (and lose the focus) once the inline visibility is gone: keep the old button visible while it holds the focus, and record the calls of focus() of the page.
      await browser.execute(() => {
        const w = window as unknown as { __oldButton: HTMLElement; __focusCalls: { project: string | null; connected: boolean; replaced: boolean; inline: string }[]; __focus: HTMLElement["focus"] };
        const button = document.querySelector<HTMLElement>('.project-picker .orca-label-edit[data-label-project="proj_studio-2"]')!;
        button.style.visibility = "visible";
        button.focus();
        w.__oldButton = button;
        w.__focusCalls = [];
        w.__focus = HTMLElement.prototype.focus;
        const original = w.__focus;
        HTMLElement.prototype.focus = function (this: HTMLElement, ...args: Parameters<HTMLElement["focus"]>) {
          w.__focusCalls.push({ project: this.dataset.labelProject ?? null, connected: this.isConnected, replaced: this !== w.__oldButton, inline: this.style.visibility });
          return original.apply(this, args);
        };
      });
      try {
        await browser.execute(() => {
          const input = document.querySelector<HTMLInputElement>(".project-picker input")!;
          input.value = "studio-2";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await waitForCount(".project-picker .orca-project", 1);
        const result = await browser.execute(() => {
          const w = window as unknown as { __focusCalls: { project: string | null; connected: boolean; replaced: boolean; inline: string }[] };
          const button = document.querySelector<HTMLElement>('.project-picker .orca-label-edit[data-label-project="proj_studio-2"]')!;
          return { calls: w.__focusCalls.filter((c) => c.project === "proj_studio-2" && c.connected && c.replaced), inline: button.style.visibility };
        });
        expect(result.calls).toEqual([{ project: "proj_studio-2", connected: true, replaced: true, inline: "visible" }]);
        expect(result.inline).toBe("");
      } finally {
        await browser.execute(() => {
          const w = window as unknown as { __focus: HTMLElement["focus"] };
          HTMLElement.prototype.focus = w.__focus;
        });
      }
    });

    it("draws a label again when the labels change", async () => {
      await openPicker(orcaOverview([], trees(), studioOnly), {}, 2, "studio");
      await mock("project_label_set", [labelOf("studio-2", "Studio")]);
      await openEdit("studio-2");
      await $(`${POP} input`).setValue("本番");
      await $(`${POP} .text-btn.primary`).click();
      await waitForCount(".project-picker .project-label", 1);
      expect((await marks()).map((m) => m[1])).toEqual([null, "本番"]);
    });
  });
});

describe("orca: the label of a project in the work (A-56)", () => {
  const labelOf = (repo: string, environment: string | null = null) => ({ environment, project: `proj_${repo}`, text: "本番", color: "orange" });
  const work = () => orcaOverview([orcaRow("example-app", "main", "Write the docs", { minutes: 3 }), orcaRow("example-api", "feat/x", "Fix the parser", { group: "waiting", minutes: 8 })], [orcaWorktree("example-app", "main"), orcaWorktree("example-api", "feat/x")]);
  const foots = () =>
    browser.execute(() =>
      [...document.querySelectorAll<HTMLElement>("#orca-feed .orca-active")].map((r) => {
        const mark = r.querySelector<HTMLElement>(".orca-active-foot .project-label");
        return [r.querySelector(".orca-active-project")!.textContent, mark?.textContent ?? null, mark?.dataset.color ?? null, [...r.querySelector(".orca-active-foot")!.children].map((c) => c.className.split(" ")[0])];
      }),
    );

  it("draws the label after the name of the project, before the branch, and nothing for a project with none", async () => {
    await openOrca(work(), { project_labels: [labelOf("example-app")] });
    await waitForCount("#orca-feed .orca-active", 2);
    const rows = await foots();
    expect(rows.find((r) => r[0] === "example-app")).toEqual(["example-app", "本番", "orange", ["orca-worktree-agent", "orca-active-project", "project-label", "orca-active-branch"]]);
    expect(rows.find((r) => r[0] === "example-api")).toEqual(["example-api", null, null, ["orca-worktree-agent", "orca-active-project", "orca-active-branch"]]);
  });

  it("draws no label of another place or of another project key", async () => {
    await openOrca(work(), { project_labels: [labelOf("example-app", "Studio"), labelOf("other")] });
    await waitForCount("#orca-feed .orca-active", 2);
    expect((await foots()).map((r) => r[1])).toEqual([null, null]);
  });
});

describe("orca: add a project (A-38)", () => {
  const HERE = "orca_project_add_here";
  const plus = () => $("#orca-ptabbar .orca-pplus");
  const pop = () => $('.orca-add-pop[role="dialog"]');
  const pick = () => $(".orca-add-pop .orca-add-pick");
  async function press() {
    await plus().click();
    await expect($(".project-picker")).toBeDisplayed();
    await browser.execute(
      (id) => {
        if (window.__e2e_once__(id)) document.querySelector<HTMLElement>(".project-picker-add")!.click();
      },
      onceId(),
    );
    await expect(pop()).toBeDisplayed();
  }
  const choosePlace = (label: string) =>
    browser.execute(
      (id, text) => {
        if (!window.__e2e_once__(id)) return;
        const select = document.querySelector<HTMLSelectElement>(".orca-add-pop select")!;
        select.selectedIndex = [...select.options].findIndex((o) => o.textContent === text);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      },
      onceId(),
      label,
    );
  const withNew = () => orcaOverview(sample(), [...worktrees(), orcaWorktree("example-new", "main")]);

  it("opens the popup from .project-picker-add inside the project picker, anchored to .orca-pplus", async () => {
    await openOrca();
    await expect($("#orca-add")).not.toExist();
    await expect(pop()).not.toExist();
    await press();
    await expect($(".project-picker")).not.toExist();
    await expect(pop()).toHaveAttribute("aria-label", "プロジェクトを追加");
    await expect(plus()).toHaveAttribute("aria-expanded", "true");
    const where = await browser.execute(() => {
      const p = document.querySelector(".orca-add-pop")!.getBoundingClientRect();
      const b = document.querySelector("#orca-ptabbar .orca-pplus")!.getBoundingClientRect();
      return { belowButton: p.top >= b.bottom, inside: p.right <= innerWidth && p.left >= 0 };
    });
    expect(where).toEqual({ belowButton: true, inside: true });
    expect(await count(".orca-add-pop select")).toBe(1);
    expect(await textsOf(".orca-add-pop button")).toEqual(["フォルダを選ぶ…"]);
    expect(await count(".orca-add-pop [placeholder]")).toBe(0);
    expect(await callsOf(HERE)).toEqual([]);
  });

  it("lists this Mac first, then the target when it is a saved environment, and starts on this Mac", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), studio));
    await press();
    // Lab is saved too, but the list reads only this Mac and the target, so a project added to Lab would not show.
    expect(await textsOf(".orca-add-pop select option")).toEqual(["この Mac", "Studio"]);
    await expect($(".orca-add-pop select")).toHaveAttribute("aria-label", "場所");
    expect(await browser.execute(() => document.querySelector<HTMLSelectElement>(".orca-add-pop select")!.selectedIndex)).toBe(0);
  });

  it("has only this Mac when no environment is saved", async () => {
    await openOrca();
    await press();
    expect(await textsOf(".orca-add-pop select option")).toEqual(["この Mac"]);
  });

  it("has only this Mac when this Mac is the target, although environments are saved", async () => {
    await openOrca(orcaOverview(sample(), worktrees(), { environments: ["Studio", "Lab"] }));
    await press();
    expect(await textsOf(".orca-add-pop select option")).toEqual(["この Mac"]);
  });

  it("asks Rust to pick and add a folder of this Mac, and reads the list again", async () => {
    await openOrca();
    await waitForCount("#orca-feed .orca-active", 3);
    const here = await mock(HERE, true);
    const read = await mock("orca_overview", withNew());
    await press();
    await pick().click();
    expect(await waitForCalls(here)).toEqual([null]);
    expect(await callsOf(here)).toHaveLength(1);
    await expect(pop()).not.toExist();
    expect((await waitForCalls(read))[0]).toMatchObject({ scope: "full" });
    await plus().click();
    await $(".project-picker input").setValue("example-new");
    await expect($('.project-picker .orca-project[data-key="proj_example-new"]')).toBeDisplayed();
    await browser.keys("Escape");
    await expect($(CARDS)).not.toExist();
  });

  it("reads nothing again when the folder dialog is cancelled", async () => {
    await openOrca();
    const here = await mock(HERE, false);
    const read = await mock("orca_overview", withNew());
    await press();
    await pick().click();
    await waitForCalls(here);
    await expect(pop()).not.toExist();
    await browser.pause(300);
    expect(await callsOf(read)).toEqual([]);
    expect(await count("#orca-feed .orca-active")).toBe(3);
    await expect($(CARDS)).not.toExist();
  });

  it("shows the failure of the add on a card and does not read the list again", async () => {
    await openOrca();
    await waitForCount("#orca-feed .orca-active", 3);
    const here = await mock(HERE, rejects("Orca が時間内に応答しませんでした"));
    const read = await mock("orca_overview", withNew());
    await press();
    await pick().click();
    await waitForCalls(here);
    await expect($(CARD)).toHaveText("Orca が時間内に応答しませんでした");
    await browser.pause(300);
    expect(await callsOf(read)).toEqual([]);
    expect(await count("#orca-feed .orca-active")).toBe(3);
  });

  const BROWSE = "orca_browse_dir";
  const ADD = "orca_project_add";
  const dialog = () => $('.orca-browse[role="dialog"]');
  const filter = () => $(".orca-browse-filter");
  const rows = () => textsOf(".orca-browse-row .orca-browse-name");
  const trail = () => textsOf(".orca-browse-trail .orca-browse-crumb, .orca-browse-trail .orca-browse-here");
  const pathText = async () => (await textsOf(".orca-browse-path"))[0];
  const rowOf = (name: string) => $(`//div[contains(@class,"orca-browse-list")]//button[.//span[@class="orca-browse-name"][. = "${name}"]]`);
  const crumbOf = (name: string) => $(`//div[contains(@class,"orca-browse-trail")]//button[. = "${name}"]`);
  const pickFolder = () => $(".orca-browse-buttons .text-btn.primary");
  const waitForRows = (names: string[]) => browser.waitUntil(async () => JSON.stringify(await rows()) === JSON.stringify(names), { timeoutMsg: `the rows never were ${names.join(", ")}` });
  const waitForPath = (path: string) => browser.waitUntil(async () => (await pathText()) === path, { timeoutMsg: `the path never was ${path}` });
  const cursorOn = () => browser.execute(() => document.querySelector('.orca-browse-row[data-cursor="true"] .orca-browse-name')?.textContent ?? null);
  async function openDialog() {
    await press();
    await choosePlace("Studio");
    await pick().click();
    await expect(dialog()).toBeDisplayed();
    await waitForRows([".config", "Documents", "workspace"]);
  }
  const openOnStudio = () => openOrca(orcaOverview(sample(), worktrees(), studio));

  it("opens the dialog for a saved environment, with its home folder read, and calls neither command of this Mac", async () => {
    await openOnStudio();
    const here = await mock(HERE, true);
    const added = await mock(ADD, null);
    await openDialog();
    await expect(pop()).not.toExist();
    await expect(dialog()).toHaveAttribute("aria-label", "Studio のフォルダを選ぶ");
    await expect(dialog()).toHaveAttribute("aria-modal", "true");
    expect(await textsOf(".orca-browse-head h2")).toEqual(["Studio のフォルダを選ぶ"]);
    expect(await callsOf(BROWSE)).toEqual([{ environment: "Studio", path: "" }]);
    expect(await trail()).toEqual(["/", "home", "dev"]);
    expect(await textsOf(".orca-browse-trail .orca-browse-here")).toEqual(["dev"]);
    expect(await pathText()).toBe("/home/dev");
    expect(await textsOf(".orca-browse-buttons button")).toEqual(["キャンセル", "フォルダを選ぶ"]);
    await expect($('.orca-browse [aria-label="上のフォルダ"]')).toBeEnabled();
    await expect($('.orca-browse [aria-label="ホーム"]')).toBeEnabled();
    await expect(filter()).toHaveAttribute("aria-label", "フォルダを絞り込む");
    await expect(filter()).toBeFocused();
    expect(await count(".orca-browse [placeholder]")).toBe(0);
    expect(await count(".orca-browse-note")).toBe(0);
    await browser.pause(300);
    expect(await callsOf(here)).toEqual([]);
    expect(await callsOf(added)).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("goes into a folder on a press of its row, and back by up, the trail and home", async () => {
    await openOnStudio();
    await openDialog();
    await rowOf("workspace").click();
    await waitForRows(["api", "app", "web"]);
    expect(await callsOf(BROWSE)).toEqual([
      { environment: "Studio", path: "" },
      { environment: "Studio", path: "/home/dev/workspace" },
    ]);
    expect(await trail()).toEqual(["/", "home", "dev", "workspace"]);
    expect(await pathText()).toBe("/home/dev/workspace");
    await $('.orca-browse [aria-label="上のフォルダ"]').click();
    await waitForRows([".config", "Documents", "workspace"]);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/home/dev" });
    expect(await pathText()).toBe("/home/dev");
    await crumbOf("home").click();
    await waitForRows(["dev"]);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/home" });
    expect(await trail()).toEqual(["/", "home"]);
    await crumbOf("/").click();
    await waitForRows(["home", "srv"]);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/" });
    await expect($('.orca-browse [aria-label="上のフォルダ"]')).toBeDisabled();
    expect(await trail()).toEqual(["/"]);
    expect(await pathText()).toBe("/");
    await $('.orca-browse [aria-label="ホーム"]').click();
    await waitForRows([".config", "Documents", "workspace"]);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "" });
    expect(await pathText()).toBe("/home/dev");
  });

  it("narrows the folders by the name typed, and goes to a path that starts with a slash", async () => {
    await openOnStudio();
    await openDialog();
    await filter().setValue("DOC");
    await waitForRows(["Documents"]);
    await filter().setValue("xyz");
    await waitForRows([]);
    await expect($(".orca-browse-note")).toHaveText("フォルダがありません");
    await filter().setValue(".con");
    await waitForRows([".config"]);
    await filter().setValue("/srv");
    await waitForRows([".config", "Documents", "workspace"]);
    expect(await callsOf(BROWSE)).toHaveLength(1);
    await browser.keys("Enter");
    await waitForPath("/srv");
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/srv" });
    expect(await trail()).toEqual(["/", "srv"]);
    expect(await rows()).toEqual([]);
    expect(await $(".orca-browse-filter").getValue()).toBe("");
  });

  it("keeps the folder shown and says so when the path typed cannot be read", async () => {
    await openOnStudio();
    await openDialog();
    await filter().setValue("/nowhere");
    await browser.keys("Enter");
    await waitForCard("Orca のフォルダの一覧を読めません");
    expect(await count(CARDS)).toBe(1);
    expect(await count(".orca-browse-note")).toBe(0);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/nowhere" });
    expect(await trail()).toEqual(["/", "home", "dev"]);
    expect(await rows()).toEqual([]);
    expect(await pathText()).toBe("");
    await expect(pickFolder()).toBeDisabled();
    await expect($('.orca-browse [aria-label="上のフォルダ"]')).toBeEnabled();
    await crumbOf("home").click();
    await waitForRows(["dev"]);
    await expect($(CARDS)).not.toExist();
    await expect(pickFolder()).toBeEnabled();
    expect(await pathText()).toBe("/home");
  });

  it("shows the words of a failed first read, with nothing to add", async () => {
    await openOnStudio();
    await mock(BROWSE, rejects("Orca のフォルダの一覧を読めません"));
    await press();
    await choosePlace("Studio");
    await pick().click();
    await expect(dialog()).toBeDisplayed();
    await waitForCard("Orca のフォルダの一覧を読めません");
    expect(await count(".orca-browse-note")).toBe(0);
    expect(await count(".orca-browse-row")).toBe(0);
    expect(await trail()).toEqual([]);
    expect(await pathText()).toBe("");
    await expect(pickFolder()).toBeDisabled();
    await expect($('.orca-browse [aria-label="上のフォルダ"]')).toBeDisabled();
    await mock(BROWSE, { resolvedPath: "/home/dev", folders: ["workspace"] });
    await $('.orca-browse [aria-label="ホーム"]').click();
    await waitForRows(["workspace"]);
    await expect(pickFolder()).toBeEnabled();
    expect(await pathText()).toBe("/home/dev");
  });

  it("draws a folder name as text, and a name with a special character keeps its row", async () => {
    await openOnStudio();
    await mock(BROWSE, { resolvedPath: "/home/dev", folders: ["<b>bold</b>", "a b"] });
    await press();
    await choosePlace("Studio");
    await pick().click();
    await waitForRows(["<b>bold</b>", "a b"]);
    expect(await count(".orca-browse-list b")).toBe(0);
  });

  it("marks a row with the arrow keys, which the path follows, and goes into it with Enter", async () => {
    await openOnStudio();
    await openDialog();
    expect(await cursorOn()).toBeNull();
    await browser.keys("ArrowDown");
    expect(await cursorOn()).toBe(".config");
    expect(await pathText()).toBe("/home/dev/.config");
    await browser.keys(["ArrowDown", "ArrowDown", "ArrowDown"]);
    expect(await cursorOn()).toBe("workspace");
    await browser.keys("ArrowUp");
    expect(await cursorOn()).toBe("Documents");
    expect(await pathText()).toBe("/home/dev/Documents");
    await filter().setValue("w");
    expect(await cursorOn()).toBeNull();
    expect(await pathText()).toBe("/home/dev");
    await browser.keys("ArrowUp");
    expect(await cursorOn()).toBe("workspace");
    await browser.keys("Enter");
    await waitForRows(["api", "app", "web"]);
    expect((await callsOf(BROWSE)).at(-1)).toEqual({ environment: "Studio", path: "/home/dev/workspace" });
    expect(await cursorOn()).toBeNull();
    expect(await pathText()).toBe("/home/dev/workspace");
  });

  it("adds the folder shown as a project of the environment, and reads the list again", async () => {
    await openOnStudio();
    await openDialog();
    await rowOf("workspace").click();
    await waitForRows(["api", "app", "web"]);
    const added = await mock(ADD, null);
    const read = await mock("orca_overview", orcaOverview(sample(), [...worktrees(), orcaWorktree("example-new", "main")], studio));
    await pickFolder().click();
    expect(await waitForCalls(added)).toEqual([{ path: "/home/dev/workspace", environment: "Studio" }]);
    await expect(dialog()).not.toExist();
    expect((await waitForCalls(read))[0]).toMatchObject({ scope: "full" });
    await expect($(CARDS)).not.toExist();
  });

  it("adds the folder the keys are on, in place of the one shown", async () => {
    await openOnStudio();
    await openDialog();
    const added = await mock(ADD, null);
    await browser.keys("ArrowDown");
    await pickFolder().click();
    expect(await waitForCalls(added)).toEqual([{ path: "/home/dev/.config", environment: "Studio" }]);
    expect(await callsOf(added)).toHaveLength(1);
    await expect(dialog()).not.toExist();
  });

  it("shows the failure of the add on a card, and reads the list no more", async () => {
    await openOnStudio();
    await openDialog();
    const added = await mock(ADD, rejects("そのフォルダは追加できません"));
    const read = await mock("orca_overview", orcaOverview(sample(), [...worktrees(), orcaWorktree("example-new", "main")], studio));
    await pickFolder().click();
    await waitForCalls(added);
    await expect($(CARD)).toHaveText("そのフォルダは追加できません");
    await expect(dialog()).not.toExist();
    await browser.pause(300);
    expect(await callsOf(read)).toEqual([]);
  });

  it("closes the dialog with キャンセル, the cross, Escape and a press outside, adds nothing, and gives the focus back", async () => {
    await openOnStudio();
    const added = await mock(ADD, null);
    const ways: (() => Promise<unknown>)[] = [
      () => $(".orca-browse-buttons .text-btn:not(.primary)").click(),
      () => $('.orca-browse-head [aria-label="閉じる"]').click(),
      () => browser.keys("Escape"),
      () =>
        browser.execute(() => {
          document.querySelector(".orca-browse-scrim")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        }),
    ];
    for (const close of ways) {
      await openDialog();
      expect(await browser.execute(() => (document.getElementById("content") as HTMLElement).inert)).toBe(true);
      await close();
      await expect(dialog()).not.toExist();
      expect(await browser.execute(() => (document.getElementById("content") as HTMLElement).inert)).toBe(false);
      expect(await browser.execute(() => document.activeElement?.classList.contains("orca-pplus") ?? false)).toBe(true);
    }
    expect(await callsOf(added)).toEqual([]);
    await expect($(CARDS)).not.toExist();
  });

  it("closes on Escape and adds nothing", async () => {
    await openOrca();
    const here = await mock(HERE, true);
    await press();
    await browser.keys("Escape");
    await expect(pop()).not.toExist();
    expect(await callsOf(here)).toEqual([]);
  });
});

describe("orca: Claude Code opens an HTML preview (A-45)", () => {
  const request = { path: "/work/example-app", relative: "docs/page.html" };
  const PREVIEW_URL = "http://127.0.0.1:12345/tok/docs/page.html";
  const page: OrcaFileText = { content: "<h1>見出し</h1>\n", crlf: false, signature: "sig-1", language: "html" };
  const checkArgs = { ...request, environment: null };
  const ready = () => openOrca(orcaOverview(sample(), worktrees()), { orca_files_list: { entries: [], total: 0 }, orca_files_ignored: [], orca_file_read: page, orca_file_preview_url: PREVIEW_URL, orca_preview_check: null });
  const read = () => callsOf("orca_file_read");
  const tab = "file:1";
  const inPane = () => browser.waitUntil(async () => (await tabTitles()).includes("page.html"), { timeoutMsg: "the preview tab never appeared in its pane" });

  it("opens the file as a preview tab in the project's work pane, after the check of Rust again, with no popout window", async () => {
    await ready();
    await pickProject("example-app");
    expect(await askScreen("write", "preview-open", { ...request, terminal: "term_abc" })).toEqual({ ok: true });
    expect(await callsOf("orca_preview_check")).toEqual([checkArgs]);
    await inPane();
    expect(await callsOf("orca_popout_open")).toEqual([]);
    expect(await callsOf("orca_file_read")).toHaveLength(1);
    await expect($(".orca-edit-preview iframe")).toBeDisplayed();
    expect(await $(".orca-edit-preview iframe").getAttribute("src")).toBe(PREVIEW_URL);
  });

  it("reloads the preview tab, and opens no second tab, when the same file is asked again", async () => {
    await ready();
    await pickProject("example-app");
    expect(await askScreen("write", "preview-open", request)).toEqual({ ok: true });
    await inPane();
    await waitForCalls("orca_file_preview_url", 1);
    const urls = await mock("orca_file_preview_url", `${PREVIEW_URL}?v=2`);
    expect(await askScreen("write", "preview-open", { ...request, terminal: "term_next" })).toEqual({ ok: true });
    await waitForCalls(urls, 1);
    expect((await tabTitles()).filter((t) => t === "page.html")).toHaveLength(1);
    expect(await $(".orca-edit-preview iframe").getAttribute("src")).toBe(`${PREVIEW_URL}?v=2`);
  });

  it("takes the environment of a request as it is for the check, and does not open a worktree that the list lacks", async () => {
    await ready();
    await pickProject("example-app");
    const answer = await askScreen("write", "preview-open", { ...request, environment: "Studio" });
    expect(answer).toEqual({ ok: true });
    await expect($(CARD)).toHaveText("そのフォルダは、一覧のプロジェクトにありません");
    expect(await callsOf("orca_preview_check")).toEqual([{ ...checkArgs, environment: "Studio" }]);
    expect(await tabTitles()).not.toContain("page.html");
    expect(await read()).toEqual([]);
  });

  it("opens nothing for a worktree that is not in the list, after it read the list once more", async () => {
    await ready();
    await pickProject("example-app");
    const overview = await mock("orca_overview", orcaOverview(sample(), worktrees()));
    const answer = await askScreen("write", "preview-open", { path: "/work/elsewhere", relative: "page.html" });
    expect(answer).toEqual({ ok: true });
    await expect($(CARD)).toHaveText("そのフォルダは、一覧のプロジェクトにありません");
    expect(await callsOf(overview)).toHaveLength(1);
    expect(await tabTitles()).not.toContain("page.html");
    expect(await read()).toEqual([]);
  });

  it("answers once the check has passed, while the read of the list for a worktree it lacks is still waiting, and opens the tab after it", async () => {
    await ready();
    await pickProject("example-app");
    const made = orcaWorktree("example-app", "feat/b", { path: "/work/example-app-b" });
    const overview = await mock("orca_overview", holds);
    const answer = await askScreen("write", "preview-open", { path: "/work/example-app-b", relative: "page.html" });
    expect(answer).toEqual({ ok: true });
    expect(await callsOf(overview)).toHaveLength(1);
    expect(await callsOf("orca_file_read")).toEqual([]);
    await release(overview, orcaOverview(sample(), [...worktrees(), made]));
    await inPane();
    expect(await callsOf("orca_popout_open")).toEqual([]);
  });

  it("opens nothing when the check of Rust refuses, and the answer holds its reason", async () => {
    await ready();
    await pickProject("example-app");
    await mock("orca_preview_check", rejects("HTML のファイルだけをプレビューで開けます"));
    const answer = await askScreen("write", "preview-open", { path: "/work/example-app", relative: "notes.md" });
    expect(answer).toEqual({ ok: false, error: "HTML のファイルだけをプレビューで開けます" });
    expect(await tabTitles()).not.toContain("notes.md");
    expect(await read()).toEqual([]);
    expect(await callsOf("orca_file_preview_url")).toEqual([]);
  });

  it("opens the tab in a project that is not selected, without switching the selected project", async () => {
    await ready();
    await pickProject("example-api");
    expect(await askScreen("write", "preview-open", request)).toEqual({ ok: true });
    await waitForCalls("orca_file_read", 1);
    expect(await callsOf("orca_popout_open")).toEqual([]);
    await expect(projectTab("example-api")).toHaveAttribute("aria-selected", "true");
    await pickProject("example-app");
    await inPane();
    expect(tab).toBe("file:1");
  });

  it("opens the tab while the screen is not shown, without switching the screen", async () => {
    await ready();
    await pickProject("example-app");
    await $("#nav-mail").click();
    await expect($("#orca-work")).not.toBeDisplayed();
    expect(await askScreen("write", "preview-open", request)).toEqual({ ok: true });
    await waitForCalls("orca_file_read", 1);
    expect(await callsOf("orca_popout_open")).toEqual([]);
    await expect($("#orca-work")).not.toBeDisplayed();
  });

  it("refuses a write of a field that the screen does not have", async () => {
    await ready();
    expect(await askScreen("write", "preview-open", { path: "/work/example-app", relative: "page.html", other: "x" })).toMatchObject({ ok: false });
  });

  it("confirms tsunagiai:reply on the host before invoking orca_preview_reply and auto-closes the tab unless keepOpen is true", async () => {
    await ready();
    await pickProject("example-app");
    const replyMock = await mock("orca_preview_reply", null);
    expect(await askScreen("write", "preview-open", { ...request, terminal: "term_bridge1" })).toEqual({ ok: true });
    await inPane();
    await waitForCalls("orca_file_preview_url", 1);

    // Non-opaque origin is ignored (iframe runs with sandbox="allow-scripts", opaque "null" origin).
    await browser.execute(() => {
      const iframe = document.querySelector<HTMLIFrameElement>(".orca-edit-preview iframe");
      window.dispatchEvent(new MessageEvent("message", { data: { type: "tsunagiai:reply", text: "ignored" }, origin: "http://127.0.0.1:12345", source: iframe?.contentWindow ?? null }));
    });
    expect(await count(".preview-reply-dialog")).toBe(0);
    expect(await callsOf(replyMock)).toEqual([]);

    await browser.execute(() => {
      const iframe = document.querySelector<HTMLIFrameElement>(".orca-edit-preview iframe");
      window.dispatchEvent(new MessageEvent("message", { data: { type: "tsunagiai:reply", text: "cancel me" }, origin: "null", source: iframe?.contentWindow ?? null }));
    });
    await expect($(".preview-reply-dialog")).toBeDisplayed();
    await expect($(".preview-reply-dialog")).toHaveAttribute("aria-modal", "true");
    await browser.execute(() => {
      document.querySelector(".preview-reply-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect($(".preview-reply-dialog")).toBeDisplayed();
    expect(await $(".preview-reply-text").getText()).toBe("cancel me");
    await $(".preview-reply-cancel").click();
    await expect($(".preview-reply-dialog")).not.toExist();
    expect(await callsOf(replyMock)).toEqual([]);

    await browser.execute(() => {
      const iframe = document.querySelector<HTMLIFrameElement>(".orca-edit-preview iframe");
      window.dispatchEvent(new MessageEvent("message", { data: { type: "tsunagiai:reply", text: "keep reply", keepOpen: true }, origin: "null", source: iframe?.contentWindow ?? null }));
    });
    await expect($(".preview-reply-dialog")).toBeDisplayed();
    await $(".preview-reply-send").click();
    expect(await waitForCalls(replyMock, 1)).toEqual([{ environment: null, terminal: "term_bridge1", text: "keep reply" }]);
    expect(await tabTitles()).toContain("page.html");

    await browser.execute(() => {
      const iframe = document.querySelector<HTMLIFrameElement>(".orca-edit-preview iframe");
      window.dispatchEvent(new MessageEvent("message", { data: { type: "tsunagiai:reply", text: "final reply" }, origin: "null", source: iframe?.contentWindow ?? null }));
    });
    await expect($(".preview-reply-dialog")).toBeDisplayed();
    await $(".preview-reply-send").click();
    expect(await waitForCalls(replyMock, 2)).toEqual([
      { environment: null, terminal: "term_bridge1", text: "keep reply" },
      { environment: null, terminal: "term_bridge1", text: "final reply" },
    ]);
    await browser.waitUntil(async () => !(await tabTitles()).includes("page.html"), { timeoutMsg: "the preview tab never auto-closed after reply" });
  });
});

describe("orca: AI opens an aws login terminal in a popout window (A-60)", () => {
  const path = "/work/example-app";
  const command = "aws login --profile dev --remote";
  const handle = "term_aws";
  const created = { paneKey: null, handle };
  const withCreated = () => orcaOverview(sample(), worktrees(), { terminals: [orcaTerminal("example-app", "zsh", { handle })] });

  it("creates the terminal, pops it out, and sends the command in order (retrying orca_terminal_input once)", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    await pickProject("example-app");
    const [create, overview, popout, input] = await mocks({
      orca_terminal_create: holds,
      orca_overview: withCreated(),
      orca_popout_open: holds,
      orca_terminal_input: holds,
    });

    expect(await askScreen("write", "terminal-open", { path, command })).toEqual({ ok: true });

    expect(await waitForCalls(create, 1)).toEqual([{ path, environment: null }]);
    expect(await callsOf(popout)).toEqual([]);
    expect(await callsOf(input)).toEqual([]);

    await release(create, created);
    const popoutCalls = await waitForCalls(popout, 1);
    expect(popoutCalls).toMatchObject([{ tab: { tab: `orca:${handle}`, project: "proj_example-app", environment: null, content: { kind: "terminal", handle, path } } }]);
    expect(await callsOf(input)).toEqual([]);

    await release(popout, "tab-1");
    expect(await waitForCalls(input, 1)).toEqual([{ handle, text: `${command}\r` }]);

    await release(input, rejects("まだ準備できていません"));
    expect(await waitForCalls(input, 2)).toEqual([
      { handle, text: `${command}\r` },
      { handle, text: `${command}\r` },
    ]);
    await release(input, null);
    await settle();
    expect((await callsOf(overview)).length).toBeGreaterThanOrEqual(1);
    expect(await count(CARD)).toBe(0);
  });

  it("refuses a disallowed command without calling create, popout, or input", async () => {
    await openOrca(orcaOverview(sample(), worktrees()));
    await pickProject("example-app");
    const [create, popout, input] = await mocks({
      orca_terminal_create: created,
      orca_popout_open: "tab-1",
      orca_terminal_input: null,
    });

    expect(await askScreen("write", "terminal-open", { path, command: "rm -rf /" })).toEqual({ ok: false, error: "このコマンドは実行できません" });
    expect(await askScreen("write", "terminal-open", { path, command: "aws login --profile dev; whoami --remote" })).toEqual({ ok: false, error: "このコマンドは実行できません" });
    expect(await askScreen("write", "terminal-open", { path, command: "aws login --profile -dev --remote" })).toEqual({ ok: false, error: "このコマンドは実行できません" });
    expect(await callsOf(create)).toEqual([]);
    expect(await callsOf(popout)).toEqual([]);
    expect(await callsOf(input)).toEqual([]);
  });
});

describe("orca: AI opens the terminal of the release in the group of its session (A-60, #2550, #2588)", () => {
  const checkout = "/work/example-app";
  const command = "git fetch origin main && git merge --ff-only origin/main && mise exec -- scripts/release-local.sh";
  const handle = "term_release";
  const caller = "term_example-api";
  const api = { environment: null, path: "/work/example-api" };
  const app = { environment: null, path: checkout };
  const group = (name: string, ...projects: { environment: null; path: string }[]) => ({ name, color: "green", projects });
  const withCreated = () => orcaOverview([], worktrees(), { terminals: [orcaTerminal("example-app", "zsh", { handle })] });
  const without = () => orcaOverview([], worktrees());
  const NONE = "リリースするチェックアウトが一覧にありません";
  const GROUP_TAB = '.orca-ptab[data-group="feature-dev"] .orca-ptab-btn';

  // The group that Rust answers for the caller, and the answer of the add that the screen asks for.
  async function stage(groups: ReturnType<typeof group>[], answer: string | null = "feature-dev", added: ReturnType<typeof group>[] = [group("feature-dev", api, app)]) {
    await openOrca(without(), { ...timers({ orcaClock: 1000 }), project_groups: groups });
    await mocks({
      orca_release_checkout: checkout,
      orca_release_group: answer,
      project_group_add_project: added,
      project_group_remove_project: [group("feature-dev", api)],
      orca_terminal_create: { paneKey: null, handle },
      orca_popout_open: "tab-1",
      orca_terminal_input: null,
      orca_overview: withCreated(),
    });
  }
  // The terminal is gone from Orca's list: the clock reads it.
  async function ends() {
    await mock("orca_overview", without());
    await waitForCalls("orca_overview", 1);
    await settle();
  }

  it("opens the terminal as a tab of the group of the session that asked, adds the checkout to that group, sends the command with the exit after it, and opens no window", async () => {
    await stage([group("feature-dev", api)]);

    expect(await askScreen("write", "release-open", { terminal: caller })).toEqual({ ok: true });

    expect(await waitForCalls("orca_terminal_input", 1)).toEqual([{ handle, text: `${command} && exit\r` }]);
    expect(await callsOf("orca_release_group")).toEqual([{ terminal: caller, environment: null }]);
    expect(await callsOf("project_group_add_project")).toEqual([{ name: "feature-dev", project: app }]);
    expect(await callsOf("orca_terminal_create")).toEqual([{ path: checkout, environment: null }]);
    expect(await callsOf("orca_popout_open")).toEqual([]);
    await expect($(GROUP_TAB)).toHaveAttribute("aria-selected", "true");
    expect(await count(CARD)).toBe(0);
  });

  it("takes the checkout out of the group when the terminal has left the list, and not before", async () => {
    await stage([group("feature-dev", api)]);
    await askScreen("write", "release-open", { terminal: caller });
    await waitForCalls("orca_terminal_input", 1);
    await mock("orca_overview", withCreated());
    await waitForCalls("orca_overview", 1);
    await settle();
    expect(await callsOf("project_group_remove_project")).toEqual([]);

    await ends();

    expect(await waitForCalls("project_group_remove_project", 1)).toEqual([{ name: "feature-dev", project: app }]);
    // The only add is the one that put the checkout in the group: it has no group to go back to.
    expect(await callsOf("project_group_add_project")).toEqual([{ name: "feature-dev", project: app }]);
  });

  it("leaves the checkout in its group while a terminal that ended is still in the list", async () => {
    await stage([group("feature-dev", api)]);
    await askScreen("write", "release-open", { terminal: caller });
    await waitForCalls("orca_terminal_input", 1);
    await mock("orca_overview", orcaOverview([], worktrees(), { terminals: [orcaTerminal("example-app", "zsh", { handle, ended: true })] }));
    await waitForCalls("orca_overview", 2);
    await settle();
    expect(await callsOf("project_group_remove_project")).toEqual([]);
  });

  it("leaves a checkout that another tab still holds in the group", async () => {
    await stage([group("feature-dev", api)]);
    await askScreen("write", "release-open", { terminal: caller });
    await waitForCalls("orca_terminal_input", 1);
    await mock("orca_overview", orcaOverview([orcaRow("example-app", "main", "Write the docs")], worktrees()));
    await waitForCalls("orca_overview", 1);
    await settle();
    expect(await callsOf("project_group_remove_project")).toEqual([]);
  });

  it("adds nothing and removes nothing when the checkout is in the group already", async () => {
    await stage([group("feature-dev", api, app)]);

    await askScreen("write", "release-open", { terminal: caller });

    expect(await waitForCalls("orca_terminal_input", 1)).toEqual([{ handle, text: `${command} && exit\r` }]);
    await ends();
    expect(await callsOf("project_group_add_project")).toEqual([]);
    expect(await callsOf("project_group_remove_project")).toEqual([]);
    expect(await callsOf("orca_popout_open")).toEqual([]);
  });

  it("puts the checkout back in the group it was in before, when the terminal has left the list", async () => {
    await stage([group("feature-dev", api), group("releases", app, { environment: null, path: "/work/example-web" })]);
    await askScreen("write", "release-open", { terminal: caller });
    await waitForCalls("orca_terminal_input", 1);
    expect(await callsOf("project_group_add_project")).toEqual([{ name: "feature-dev", project: app }]);

    await ends();

    expect(await waitForCalls("project_group_add_project", 2)).toEqual([
      { name: "feature-dev", project: app },
      { name: "releases", project: app },
    ]);
    expect(await callsOf("project_group_remove_project")).toEqual([]);
  });

  it("gives the group it puts the checkout back in the color it had, when the move had dissolved the group and the add made it again with another color", async () => {
    await stage([group("feature-dev", api), { name: "releases", color: "red", projects: [app] }]);
    await askScreen("write", "release-open", { terminal: caller });
    await waitForCalls("orca_terminal_input", 1);
    // The move took the checkout out of "releases", its only member, so that the group was dissolved; the add makes it again in the color that Rust picks.
    await mocks({
      project_group_add_project: [group("feature-dev", api), { name: "releases", color: "blue", projects: [app] }],
      project_group_update: [group("feature-dev", api), { name: "releases", color: "red", projects: [app] }],
    });

    await ends();

    expect(await waitForCalls("project_group_update", 1)).toEqual([{ name: "releases", newName: "releases", color: "red" }]);
  });

  it("opens a window of its own and makes no group when the session that asked is in no group or in one that is gone", async () => {
    for (const answer of [null, "vanished"]) {
      await stage([group("feature-dev", api)], answer);

      await askScreen("write", "release-open", { terminal: caller });

      expect(await waitForCalls("orca_terminal_input", 1)).toEqual([{ handle, text: `${command}\r` }]);
      expect(await callsOf("orca_popout_open")).toHaveLength(1);
      expect(await callsOf("project_group_add_project")).toEqual([]);
    }
  });

  it("opens a window of its own and does not ask for a group when the request has no terminal", async () => {
    await stage([group("feature-dev", api)]);

    expect(await askScreen("write", "release-open", {})).toEqual({ ok: true });

    expect(await waitForCalls("orca_terminal_input", 1)).toEqual([{ handle, text: `${command}\r` }]);
    expect(await callsOf("orca_release_group")).toEqual([]);
    expect(await callsOf("orca_popout_open")).toHaveLength(1);
    const asked = (await callsOf("orca_release_checkout")) as { paths: string[] }[];
    expect(asked).toHaveLength(1);
    expect([...asked[0].paths].sort()).toEqual(["/work/example-api", "/work/example-app"]);
    expect(await callsOf("orca_terminal_create")).toEqual([{ path: checkout, environment: null }]);
    expect(await count(CARD)).toBe(0);
  });

  it("refuses a request with a field it does not have and calls nothing", async () => {
    await stage([group("feature-dev", api)]);

    expect(await askScreen("write", "release-open", { command: "rm -rf /" })).toEqual({ ok: false, error: "欄 command はありません（terminal、environment）" });
    await settle();
    for (const name of ["orca_release_checkout", "orca_release_group", "orca_terminal_create", "orca_popout_open", "orca_terminal_input"]) expect(await callsOf(name)).toEqual([]);
  });

  it("shows a card and opens no terminal when no checkout of the list is this repository's", async () => {
    await stage([group("feature-dev", api)]);
    await mock("orca_release_checkout", null);

    expect(await askScreen("write", "release-open", { terminal: caller })).toEqual({ ok: true });

    await waitForCard(NONE);
    expect(await callsOf("orca_release_checkout")).toHaveLength(1);
    for (const name of ["orca_release_group", "orca_terminal_create", "orca_popout_open", "orca_terminal_input"]) expect(await callsOf(name)).toEqual([]);
  });

  it("shows a card without asking which checkout when the list has no main worktree of this Mac", async () => {
    await openOrca(orcaOverview([], [orcaWorktree("example-app", "feat/a", { path: "/work/example-app-feat", isMain: false })]));
    await mocks({ orca_release_checkout: checkout, orca_terminal_create: { paneKey: null, handle } });

    expect(await askScreen("write", "release-open", { terminal: caller })).toEqual({ ok: true });

    await waitForCard(NONE);
    expect(await callsOf("orca_release_checkout")).toEqual([]);
    expect(await callsOf("orca_terminal_create")).toEqual([]);
  });

  it("writes diagnostic details to orca-terminal-open log without command text and closes the leaked handle when the opened terminal does not appear (#2661, #2667)", async () => {
    await openOrca(without(), { ...timers({ orcaClock: 30 }), project_groups: [], orca_release_checkout: checkout, orca_terminal_create: { paneKey: null, handle }, orca_overview: without(), orca_close: null });
    const logWrite = await mock("log_write", null);

    expect(await askScreen("write", "release-open", {})).toEqual({ ok: true });

    await waitForCard("開いたターミナルが一覧に現れませんでした");
    expect(await callsOf("orca_close")).toEqual([{ handle, environment: null }]);
    const entries = (await callsOf(logWrite)) as { level: string; source: string; message: string }[];
    const timeout = entries.find((e) => e.source === "orca-terminal-open" && e.level === "error" && e.message.startsWith("step=timeout "));
    expect(timeout).toBeDefined();
    expect(timeout!.message).toContain(`handle=${handle}`);
    expect(timeout!.message).toContain("project=proj_example-app");
    expect(timeout!.message).toContain("terminalMatch=-");
    expect(timeout!.message).not.toContain("release-local.sh");
    expect(timeout!.message).not.toContain(checkout);
  });

  it("reads orca_destination while local streaming is active so openCheckedTerminal finds the new terminal (#2667)", async () => {
    const studioRow = orcaRow("example-api", "main", "Studio session", { path: "/work/example-api", handle: caller, paneKey: "tab_api:leaf_1", environment: "Studio" });
    const studioTree = orcaWorktree("example-api", "main", { path: "/work/example-api", environment: "Studio" });
    const localTree = orcaWorktree("example-app", "main", { path: checkout });
    const localWithTerm = orcaOverview([], [localTree], { terminals: [orcaTerminal("example-app", "zsh", { handle })], known: false });
    await openOrca(
      orcaOverview([studioRow], [studioTree], { target: "Studio", environments: ["Studio"], known: true, local: beside([], [localTree]) }),
      {
        orca_pairing_status: { paired: true },
        project_groups: [],
        orca_release_checkout: checkout,
        orca_terminal_create: { paneKey: null, handle },
        orca_destination: localWithTerm,
        orca_popout_open: "tab-1",
        orca_terminal_input: null,
        orca_close: null,
      },
    );
    await waitForCalls("orca_stream_open", 2);
    const streamCalls = await browser.execute(() => (window as unknown as { __e2e_calls__: Record<string, { environment: string | null }[]> }).__e2e_calls__.orca_stream_open ?? []);
    await sendStream(streamList([studioRow], [studioTree]), streamCalls.findIndex((c) => c.environment === "Studio"));
    await sendStream(streamList([], [localTree], [], null), streamCalls.findIndex((c) => c.environment === null));
    await waitForCount("#orca-feed .orca-active", 1);

    expect(await askScreen("write", "release-open", {})).toEqual({ ok: true });

    expect(await waitForCalls("orca_terminal_input")).toEqual([{ handle, text: `${command}\r` }]);
    expect(await callsOf("orca_destination")).toEqual(expect.arrayContaining([{ environment: null, force: false }]));
    expect(await callsOf("orca_close")).toEqual([]);
  });
});

describe("orca: the state of a dispatched child", () => {
  const CHILD_PATH = "/work/child-a";
  const OWN_PATH = "/work/example-app";
  const own = () => orcaRow("example-app", "main", "Own session", { group: "done", atMs: STOPPED_AT, path: OWN_PATH, handle: "term_own", paneKey: "tab_own:leaf_1" });
  const child = (extra: Partial<Row> = {}) => orcaRow("example-app", "child-a", "Child session", { path: CHILD_PATH, handle: "term_child", paneKey: "tab_child:leaf_1", ...extra });
  const overview = (rows: Row[]) => {
    const read = orcaOverview(rows, [orcaWorktree("example-app", "main", { status: "done" }), orcaWorktree("example-app", "child-a", { path: CHILD_PATH })]);
    return { ...read, projects: read.projects.map((p) => ({ ...p, status: "done" as const })) };
  };
  const openScreen = async (rows: Row[]) => {
    await openOrca(overview(rows));
  };

  it("counts a child that waits in the sidebar button, and lists both sessions in the work list", async () => {
    await openScreen([own(), child({ group: "waiting" })]);
    await expect($("#nav-orca .nav-count")).toHaveText("1");
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
    expect(await count("#orca-feed .orca-active")).toBe(2);
  });

  it("marks the button while a child works, and counts the child's stop as a notice", async () => {
    await openScreen([own(), child()]);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（作業中 1 件）");
    expect(await marked()).toBe(true);
    const overviewCall = await mock("orca_overview", overview([own(), child({ group: "done", atMs: Date.now() })]));
    await showAgain();
    await waitForCalls(overviewCall);
    await expect($("#nav-orca")).toHaveAttribute("aria-label", "開発（確認待ち 1 件）");
    expect(await marked()).toBe(false);
  });
});
